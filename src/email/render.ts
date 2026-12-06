import { BRAND, GITHUB_MARK_SVG } from '../brand.js';
import { escapeHtml } from '../http/html.js';
import { githubCatFooterEmail } from '../panel/github-cat.js';
import type { DigestSnapshotItem } from '../agent/digest-snapshot.js';
import type { OpportunityItem } from '../opportunities/types.js';
import {
  opportunityIssueLine,
  opportunityRepoLine,
  plainText,
} from '../opportunities/format.js';

/**
 * 品牌化每日简报邮件：内联样式 + table 布局 + 无外链图片/追踪像素。
 * 邮件展示订阅者条数设置内的全部条目（不套用企微的 1900 字节截断）。
 *
 * 视觉：浅灰纸面（浅灰底 + 同色系页眉 + 近黑正文 + 克制蓝强调），接近 ChatGPT 邮件的克制感。
 * 网页面板仍是深墨主题，这里刻意分开——邮件客户端普遍浅底，深色块在收件箱里突兀。
 * 邮件客户端不支持半透明与毛玻璃，所以全部用**实色**。声明 `color-scheme: light only`，
 * 避免系统深色模式把白底翻黑、导致近黑正文看不见。
 */

/**
 * 邮件专用浅色实色板。不复用网页的 `BRAND.dark`（深色半透明），
 * 强调色取 `BRAND.colors.accent` 的蓝——白底上对比度 5.2:1，青色在白底几乎不可见。
 */
const EMAIL = {
  /** 页面底：浅灰，让浅灰卡片浮出来；不要用纯白，收件箱里会和背景连成一片。 */
  page: '#E4E7EC',
  card: '#F5F6F8',
  cardBorder: '#D5D9E0',
  headerBg: '#F5F6F8',
  /** 页眉腰封：浅灰底 + 深色字，和正文同一张纸，不再用黑条把页眉切开。 */
  band: '#E9ECF1',
  bandText: '#18181B',
  bandMuted: '#5F6673',
  text: '#18181B',
  /** 条目简介：比标题暗一档，读起来有层次但不费劲。 */
  summary: '#52525B',
  muted: '#71717A',
  faint: '#A1A1AA',
  accent: BRAND.colors.accent,
  divider: '#DDE1E7',
  pillBg: '#FFFFFF',
  pillBorder: '#DDE1E7',
  pillText: '#52525B',
  growthBg: '#ECFDF5',
  growthText: '#047857',
  abstractBg: '#E9ECF1',
  abstractText: '#3F3F46',
} as const;

export interface DigestEmailInput {
  date: string;
  /** 北京时间整点（HH:MM）。 */
  pushTime: string;
  abstract: string | null;
  items: DigestSnapshotItem[];
  /** 当日候选池大小（筛出前）；用来解释「为什么只有这几条」。 */
  poolSize?: number;
  /** 站点根地址（无尾斜杠），用于设置/退订链接。 */
  baseUrl: string;
  unsubToken: string;
  /** 每天可选：今日机会（默认 3 条）。 */
  opportunities?: OpportunityItem[];
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

function formatNumber(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * 邮件主题：有行为的用户「Pulse · 为你精选」，新用户「Pulse · 今日 GitHub 热榜」。
 * 动态标题和内容分流保持一致——用户打开前就知道这封是不是专门为他挑的。
 * 无 emoji、无营销词（送达率考虑）。
 */
export function emailSubject(date: string, personalized = false): string {
  const parts = date.split('-');
  const monthDay = parts.length === 3 ? `${parts[1]}-${parts[2]}` : date;
  const lead = personalized ? '为你精选' : '今日 GitHub 热榜';
  return `${BRAND.name} · ${lead} · ${monthDay}`;
}

function settingsUrl(baseUrl: string, unsubToken: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/email-settings?t=${encodeURIComponent(unsubToken)}`;
}

function unsubscribeUrl(baseUrl: string, unsubToken: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/email-unsubscribe?t=${encodeURIComponent(unsubToken)}`;
}

/** 单条紧凑行：序号 + 仓库 + 星标/涨幅，最多两行简介；不再用卡片/涨幅条。 */
function renderItemHtml(
  index: number,
  item: DigestSnapshotItem,
  last: boolean,
): string {
  const url = item.htmlUrl || `https://github.com/${item.fullName}`;
  // 邮件正文和面板共用两句推荐；旧快照只有 28 字 summary 时照样能发。
  const summary = item.long?.trim() || item.summary?.trim();
  const fit = item.fit?.trim();
  const meta = [
    `★ ${formatNumber(item.stars)}`,
    item.starsDelta > 0 ? `+${formatNumber(item.starsDelta)}` : null,
    item.isNew ? '新' : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
  return `<tr>
  <td style="padding:8px 0;${last ? '' : `border-bottom:1px solid ${EMAIL.divider};`}">
    <div style="font-size:13px;line-height:1.5;">
      <span style="color:${EMAIL.faint};">${index}.</span>
      <a href="${escapeHtml(url)}" style="color:${EMAIL.accent};text-decoration:none;font-family:${BRAND.monoFontFamily};font-size:13px;font-weight:600;">${escapeHtml(item.fullName)}</a>
      <span style="color:${EMAIL.muted};font-size:11px;"> ${meta}</span>
    </div>
    ${summary ? `<div style="margin-top:2px;font-size:12px;line-height:1.55;color:${EMAIL.summary};">${escapeHtml(summary)}</div>` : ''}
    ${fit ? `<div style="margin-top:2px;font-size:11px;line-height:1.5;color:${EMAIL.muted};">适合：${escapeHtml(fit)}</div>` : ''}
  </td>
</tr>`;
}

/** 渲染邮件（HTML + 纯文本双版本）。 */
export function renderDigestEmail(input: DigestEmailInput): RenderedEmail {
  const { date, pushTime, abstract, items, baseUrl, unsubToken, poolSize, opportunities } = input;
  const subject = emailSubject(date, (opportunities?.length ?? 0) > 0);
  const settings = settingsUrl(baseUrl, unsubToken);
  const unsubscribe = unsubscribeUrl(baseUrl, unsubToken);

  const opportunityCount = opportunities?.length ?? 0;
  const preheaderText =
    items.length > 0
      ? `今天 ${items.length} 个项目${opportunityCount > 0 ? ` · ${opportunityCount} 个机会` : ''}：${items.slice(0, 3).map((item) => item.fullName).join('、')}`
      : '今日暂无热榜项目';

  const opportunitySection =
    opportunities && opportunities.length > 0
      ? `<tr><td style="padding:12px 20px 0;">
          <div style="border-top:1px solid ${EMAIL.divider};padding-top:10px;">
            <div style="font-size:12px;font-weight:700;color:${EMAIL.muted};">今日机会</div>
            ${opportunities
              .map(
                (item) => `<div style="margin-top:7px;">
              <a href="${escapeHtml(item.url)}" style="color:${EMAIL.accent};font-size:13px;font-weight:600;text-decoration:none;">${escapeHtml(opportunityRepoLine(item))}</a>
              <div style="margin-top:1px;font-size:12px;line-height:1.5;color:${EMAIL.text};">${escapeHtml(opportunityIssueLine(item))}</div>
              <div style="font-size:11px;line-height:1.5;color:${EMAIL.muted};">${escapeHtml(plainText(item.repo))}，issue ${item.issueNumber}</div>
            </div>`,
              )
              .join('')}
          </div>
        </td></tr>`
      : '';

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(subject)}</title>
</head>
<body bgcolor="${EMAIL.page}" style="margin:0;padding:0;background:${EMAIL.page};color:${EMAIL.text};font-family:${BRAND.fontFamily};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheaderText)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${EMAIL.page}" style="background:${EMAIL.page};padding:16px 10px;">
  <tr>
    <td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${BRAND.maxWidth}px;background:${EMAIL.card};border:1px solid ${EMAIL.cardBorder};border-radius:12px;">
        <tr>
          <td bgcolor="${EMAIL.band}" style="background:${EMAIL.band};border-radius:11px 11px 0 0;padding:14px 20px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size:16px;font-weight:700;letter-spacing:.2px;color:${EMAIL.bandText};white-space:nowrap;">${BRAND.name}</td>
                <td align="right" style="font-size:12px;color:${EMAIL.bandMuted};white-space:nowrap;">${escapeHtml(date)} · 北京时间 ${escapeHtml(pushTime)}</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:10px 20px 0;">
            <div style="font-size:13px;line-height:1.6;color:${EMAIL.muted};">今天 ${items.length} 个项目${opportunities && opportunities.length > 0 ? ` · ${opportunities.length} 个机会` : ''}${
              typeof poolSize === 'number' && poolSize > items.length
                ? `（从 ${poolSize} 个候选里筛出）`
                : ''
            }</div>
            ${
              abstract
                ? `<div style="margin-top:6px;font-size:13px;line-height:1.65;color:${EMAIL.abstractText};">${escapeHtml(abstract)}</div>`
                : ''
            }
          </td>
        </tr>
        <tr>
          <td style="padding:6px 20px 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              ${items.map((item, index) => renderItemHtml(index + 1, item, index === items.length - 1)).join('\n')}
            </table>
          </td>
        </tr>
        ${opportunitySection}
        ${githubCatFooterEmail(EMAIL.divider)}
        <tr>
          <td style="padding:14px 20px 18px;border-top:1px solid ${EMAIL.divider};color:${EMAIL.muted};font-size:11px;line-height:1.6;">
            <div>数据来源：GitHub Trending（近 7 天）</div>
            <div style="margin-top:3px;">
              <a href="${escapeHtml(settings)}" style="color:${EMAIL.accent};text-decoration:none;">调整设置</a>
              &nbsp;·&nbsp;
              <a href="${escapeHtml(unsubscribe)}" style="color:${EMAIL.muted};text-decoration:none;">退订</a>
              &nbsp;·&nbsp;
              <a href="${BRAND.repoUrl}" style="color:${EMAIL.muted};text-decoration:none;">GitHub 仓库</a>
            </div>
            <div style="margin-top:4px;color:${EMAIL.faint};">${BRAND.name} · 非 GitHub 官方产品</div>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  const textLines = [
    `${BRAND.name} · ${date} · 北京时间 ${pushTime}`,
    `今天 ${items.length} 个项目${opportunities && opportunities.length > 0 ? ` · ${opportunities.length} 个机会` : ''}${
      typeof poolSize === 'number' && poolSize > items.length
        ? `（从 ${poolSize} 个候选里筛出）`
        : ''
    }`,
    '',
    ...(abstract ? [abstract, ''] : []),
    ...items.flatMap((item, index) => {
      const meta = [
        `★ ${formatNumber(item.stars)}`,
        item.starsDelta > 0 ? `+${formatNumber(item.starsDelta)}` : null,
        item.isNew ? '新' : null,
      ]
        .filter((part): part is string => part !== null)
        .join(' · ');
      const summary = item.long?.trim() || item.summary?.trim();
      const fit = item.fit?.trim();
      return [
        `${index + 1}. ${item.fullName}（${meta}）`,
        item.htmlUrl || `https://github.com/${item.fullName}`,
        ...(summary ? [summary] : []),
        ...(fit ? [`适合：${fit}`] : []),
        '',
      ];
    }),
    ...(opportunities && opportunities.length > 0
      ? [
          '今日机会：',
          ...opportunities.flatMap((item, index) => [
            `${index + 1}. ${opportunityRepoLine(item)}`,
            opportunityIssueLine(item),
            `${plainText(item.repo)}，issue ${item.issueNumber}`,
            item.url,
            '',
          ]),
        ]
      : []),
    `调整设置：${settings}`,
    `退订：${unsubscribe}`,
    `GitHub 仓库：${BRAND.repoUrl}`,
    '',
    `${BRAND.name} · 非 GitHub 官方产品`,
  ];

  return { subject, text: textLines.join('\n'), html };
}

// ---------------------------------------------------------------------------
// 确认信 / 管理信：同一套 table + 内联样式纪律，不套网页页壳
// ---------------------------------------------------------------------------

/** 邮件里的主按钮：用 table 单元格包 <a>，Outlook 才不丢 padding。 */
function emailButton(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0 0;">
  <tr>
    <td style="background:${EMAIL.accent};border-radius:8px;">
      <a href="${escapeHtml(href)}" style="display:inline-block;padding:11px 20px;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;">${escapeHtml(label)}</a>
    </td>
  </tr>
</table>`;
}

/** 邮件页脚的纯图标仓库按钮：无文案，语义放在 aria-label / title。 */
function emailRepoButton(): string {
  // 邮件里 CSS 的 currentColor 不一定能继承，直接写死同一套 GitHub 灰。
  const mark = GITHUB_MARK_SVG.replace(
    'fill="currentColor"',
    `fill="${BRAND.repoButton.text}"`,
  );
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 0;">
  <tr>
    <td style="background:${BRAND.repoButton.background};border:1px solid ${BRAND.repoButton.border};border-radius:999px;">
      <a href="${escapeHtml(BRAND.repoUrl)}" target="_blank" rel="noopener" aria-label="GitHub 仓库" title="GitHub 仓库" style="display:inline-block;padding:9px;line-height:0;text-decoration:none;">${mark}</a>
    </td>
  </tr>
</table>`;
}

/** 邮件骨架：隐藏 preheader + table 布局 + 品牌头 + 页脚。 */
function renderEmailDocument(input: {
  title: string;
  preheader: string;
  subtitle: string;
  bodyHtml: string;
  footerHtml?: string;
}): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(input.title)}</title>
</head>
<body bgcolor="${EMAIL.page}" style="margin:0;padding:0;background:${EMAIL.page};color:${EMAIL.text};font-family:${BRAND.fontFamily};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${EMAIL.page}" style="background:${EMAIL.page};padding:16px 10px;">
  <tr>
    <td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${BRAND.maxWidth}px;background:${EMAIL.card};border:1px solid ${EMAIL.cardBorder};border-radius:14px;">
        <tr>
          <td style="background:${EMAIL.headerBg};border-radius:14px 14px 0 0;padding:12px 16px;">
            <div style="font-size:17px;font-weight:700;letter-spacing:.2px;">${BRAND.name}</div>
            <div style="margin-top:2px;font-size:12px;color:${EMAIL.muted};">${escapeHtml(input.subtitle)}</div>
          </td>
        </tr>
        <tr>
          <td style="padding:14px 16px 10px;">${input.bodyHtml}</td>
        </tr>
        <tr>
          <td style="padding:10px 16px 14px;border-top:1px solid ${EMAIL.divider};color:${EMAIL.muted};font-size:12px;line-height:1.6;">
            ${input.footerHtml ?? ''}
            ${emailRepoButton()}
            <div style="margin-top:8px;color:${EMAIL.faint};">${BRAND.name} · 非 GitHub 官方产品</div>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

/** 确认订阅 / 恢复订阅邮件。 */
export function renderConfirmEmail(input: {
  subject: string;
  lead: string;
  confirmUrl: string;
  actionLabel: string;
}): string {
  const body = `<div style="font-size:14px;line-height:1.65;">${escapeHtml(input.lead)}链接 48 小时内有效。</div>
${emailButton(input.confirmUrl, input.actionLabel)}
<div style="margin-top:14px;font-size:12px;color:${EMAIL.muted};line-height:1.6;">如果这不是你本人操作，忽略本邮件即可。</div>`;
  return renderEmailDocument({
    title: input.subject,
    preheader: input.subject,
    subtitle: '邮箱订阅',
    bodyHtml: body,
  });
}

/** 管理邮件：设置 / 退订链接（长期 token，只走邮件）。 */
export function renderManageEmail(input: {
  settingsUrl: string;
  unsubscribeUrl: string;
}): string {
  const body = `<div style="font-size:14px;line-height:1.65;">你好，这是你的 Pulse 简报订阅管理链接。</div>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:12px;">
  <tr>
    <td style="padding:0 0 8px;font-size:14px;">
      <a href="${escapeHtml(input.settingsUrl)}" style="color:${EMAIL.accent};text-decoration:none;">调整推送时间 / 频率</a>
    </td>
  </tr>
  <tr>
    <td style="font-size:14px;">
      <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:${EMAIL.muted};text-decoration:none;">退订</a>
    </td>
  </tr>
</table>
<div style="margin-top:14px;font-size:12px;color:${EMAIL.muted};line-height:1.6;">如果这不是你本人操作，忽略本邮件即可。</div>`;
  return renderEmailDocument({
    title: '订阅管理',
    preheader: '订阅管理链接',
    subtitle: '邮箱订阅',
    bodyHtml: body,
  });
}
