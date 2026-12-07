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
 * 品牌化邮件：内联样式 + table 布局 + 无外链图片/追踪像素。
 * 邮件展示订阅者条数设置内的全部条目（不套用企微的 1900 字节截断）。
 *
 * 视觉：每日简报用**像素风**（PIXEL：暖米纸面 + 深蓝墨线 + Win95 浅蓝标题栏，
 * 硬边框、等宽大写标签、色块印章）——邮件客户端没有像素字体，靠表格与色块实现。
 * 确认信 / 管理信仍用下面的克制浅灰实色板（EMAIL），不跟着改。
 * 声明 `color-scheme: light only`，避免系统深色模式把纸面翻黑、墨色正文看不见。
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

/**
 * 像素风邮件配色：暖米纸面 + 深蓝墨线 + Win95 浅蓝标题栏。
 *
 * 邮件客户端没有像素字体可用（外链字体被 Gmail 剥离、本地像素字体不保证存在），
 * 所以「像素感」靠硬边框、无圆角、等宽大写标签、色块印章和虚线分隔来做，
 * 不依赖任何图片或字体文件。确认信/管理信仍走上面的克制浅色板。
 */
const PIXEL = {
  /** 桌面底色：比纸面深一档，让「窗口」浮出来。 */
  desk: '#F1E8D4',
  paper: '#FBF4E4',
  ink: '#1E2A44',
  inkSoft: '#4A5570',
  muted: '#7A7566',
  dashed: '#C9BFA8',
  titleBar: '#BFE3EC',
  orange: '#D9552C',
  yellow: '#E8B33B',
  blue: '#3E7FA6',
  pinkBg: '#F7E3E4',
  pinkBar: '#F3D3D6',
  pinkInk: '#A33A46',
  // Courier New 没有中文字形；后面补无衬线中文，避免 Windows 客户端把「今日机会」
  // 回退成宋体、跟等宽英文混成两种字体。字体名一律用单引号，别写双引号。
  mono: "'Courier New', Courier, 'Microsoft YaHei', 'PingFang SC', monospace",
} as const;

/** 常见语言 → 角标（短、可大写、带色，但都保持深色墨线）。 */
const LANGUAGE_STAMPS: Record<string, { label: string; bg: string; ink: string }> = {
  typescript: { label: 'TS', bg: '#E3EEF9', ink: '#2F5D8A' },
  javascript: { label: 'JS', bg: '#FAF2D2', ink: '#8A6A1F' },
  python: { label: 'PY', bg: '#E6F0D8', ink: '#4F6B2A' },
  rust: { label: 'RS', bg: '#F6E0D4', ink: '#9C4A2A' },
  go: { label: 'GO', bg: '#DDF0F2', ink: '#2A6B70' },
  java: { label: 'JV', bg: '#F3E0DC', ink: '#8A3B2A' },
  'c++': { label: 'C++', bg: '#E8E1F2', ink: '#5A3F8A' },
  ruby: { label: 'RB', bg: '#F6DCDC', ink: '#8A2F3A' },
  php: { label: 'PHP', bg: '#E9E4F2', ink: '#4A3F7A' },
};

export interface DigestEmailInput {
  date: string;
  /** 北京时间整点（HH:MM）。 */
  pushTime: string;
  abstract: string | null;
  items: DigestSnapshotItem[];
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

/**
 * 等宽小印章：语言 / NEW / GOOD FIRST 共用。
 * 边框、底色、内边距都放在 td 上：Outlook 的 Word 引擎认 cell 的 border/bgcolor，
 * 对 table 上的 CSS 边框与 background 支持不稳。
 */
function pixelStamp(label: string, bg: string, ink: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0">
  <tr><td bgcolor="${bg}" style="border:1px solid ${ink};background:${bg};padding:1px 5px;font-family:${PIXEL.mono};font-size:9px;font-weight:700;letter-spacing:.5px;line-height:1.2;color:${ink};white-space:nowrap;">${escapeHtml(label)}</td></tr>
</table>`;
}

/** 排行小方框：像素窗口里的序号徽章。 */
function pixelRank(index: number): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0">
  <tr><td width="16" height="16" align="center" valign="middle" bgcolor="${PIXEL.paper}" style="width:16px;height:16px;border:1px solid ${PIXEL.ink};background:${PIXEL.paper};font-family:${PIXEL.mono};font-size:9px;font-weight:700;line-height:16px;color:${PIXEL.ink};">${index}</td></tr>
</table>`;
}

function languageStamp(
  language: string | null | undefined,
): { label: string; bg: string; ink: string } | null {
  const key = (language ?? '').trim().toLowerCase();
  if (key === '') return null;
  return (
    LANGUAGE_STAMPS[key] ?? {
      label: key.slice(0, 4).toUpperCase(),
      bg: '#EFE7D6',
      ink: PIXEL.inkSoft,
    }
  );
}

/** 单条紧凑行：序号方框 + 语言印章 + 仓库名 / 星标涨幅 / 两句简介 + 适合谁。 */
function renderItemHtml(
  index: number,
  item: DigestSnapshotItem,
  last: boolean,
): string {
  const url = item.htmlUrl || `https://github.com/${item.fullName}`;
  // 邮件正文和面板共用两句推荐；旧快照只有 28 字 summary 时照样能发。
  const summary = item.long?.trim() || item.summary?.trim();
  const fit = item.fit?.trim();
  const stamp = languageStamp(item.language);
  const newStamp = item.isNew
    ? `<div style="margin-top:3px;">${pixelStamp('NEW', PIXEL.pinkBg, PIXEL.pinkInk)}</div>`
    : '';
  return `<tr>
  <td style="padding:11px 0;${last ? '' : `border-bottom:1px dashed ${PIXEL.dashed};`}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td width="24" valign="top" style="width:24px;padding:1px 0 0;">${pixelRank(index)}</td>
        <td width="${stamp === null ? 4 : 44}" valign="top" style="width:${stamp === null ? 4 : 44}px;padding:1px 6px 0 0;">${stamp === null ? '' : pixelStamp(stamp.label, stamp.bg, stamp.ink)}</td>
        <td valign="top" style="font-size:13px;line-height:1.5;">
          <a href="${escapeHtml(url)}" style="font-family:${PIXEL.mono};font-size:13px;font-weight:700;color:${PIXEL.ink};text-decoration:none;">${escapeHtml(item.fullName)}</a>
          ${summary === undefined ? '' : `<div style="margin-top:3px;font-size:12px;line-height:1.7;color:${PIXEL.inkSoft};">${escapeHtml(summary)}</div>`}
          ${fit === undefined ? '' : `<div style="margin-top:2px;font-size:11px;color:${PIXEL.muted};">适合：${escapeHtml(fit)}</div>`}
        </td>
        <td align="right" valign="top" style="padding-left:8px;white-space:nowrap;font-family:${PIXEL.mono};font-size:10px;line-height:1.5;color:${PIXEL.ink};">
          <div>★ ${formatNumber(item.stars)}</div>
          ${item.starsDelta > 0 ? `<div style="color:${PIXEL.orange};">+${formatNumber(item.starsDelta)}</div>` : ''}
          ${newStamp}
        </td>
      </tr>
    </table>
  </td>
</tr>`;
}

/** 机会标签：优先反映 issue 自带标签，其次按类型兜底。 */
function opportunityStamp(item: OpportunityItem): { label: string; bg: string; ink: string } {
  const labels = (item.labels ?? []).map((label) => label.toLowerCase());
  if (labels.includes('good first issue')) {
    return { label: 'GOOD FIRST', bg: '#F6E3CE', ink: '#9C5A2A' };
  }
  if (labels.includes('help wanted')) {
    return { label: 'HELP WANTED', bg: '#F6D5D5', ink: PIXEL.pinkInk };
  }
  if (item.kind === 'contribute') {
    return { label: 'CONTRIBUTE', bg: '#E3EEF9', ink: '#2F5D8A' };
  }
  return { label: 'ISSUE', bg: '#EFE7D6', ink: PIXEL.inkSoft };
}

/** 渲染邮件（HTML + 纯文本双版本）。 */
export function renderDigestEmail(input: DigestEmailInput): RenderedEmail {
  const { date, pushTime, abstract, items, baseUrl, unsubToken, opportunities } = input;
  const subject = emailSubject(date, (opportunities?.length ?? 0) > 0);
  const settings = settingsUrl(baseUrl, unsubToken);
  const unsubscribe = unsubscribeUrl(baseUrl, unsubToken);

  const opportunityCount = opportunities?.length ?? 0;
  const opportunityTag =
    opportunityCount === 1
      ? 'ONE ISSUE WORTH A LOOK'
      : opportunityCount === 2
        ? 'TWO ISSUES WORTH A LOOK'
        : 'THREE ISSUES WORTH A LOOK';
  const preheaderText =
    items.length > 0
      ? `今天 ${items.length} 个项目${opportunityCount > 0 ? ` · ${opportunityCount} 个机会` : ''}：${items.slice(0, 3).map((item) => item.fullName).join('、')}`
      : '今日暂无热榜项目';

  const opportunitySection =
    opportunities && opportunities.length > 0
      ? `<tr><td style="padding:16px 20px 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PIXEL.ink}" style="background:${PIXEL.ink};">
            <tr><td style="padding:2px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PIXEL.pinkBg}" style="background:${PIXEL.pinkBg};">
            <tr>
              <td bgcolor="${PIXEL.pinkBar}" style="background:${PIXEL.pinkBar};border-bottom:2px solid ${PIXEL.ink};padding:6px 10px;font-family:${PIXEL.mono};font-size:9px;font-weight:700;letter-spacing:1px;color:${PIXEL.ink};">今日机会 · ${opportunityTag}</td>
            </tr>
            ${opportunities
              .map((item, index) => {
                const stamp = opportunityStamp(item);
                return `<tr>
              <td style="${index === 0 ? '' : `border-top:1px solid ${PIXEL.ink};`}padding:9px 10px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td width="92" valign="top" style="width:92px;padding-right:8px;border-right:1px solid ${PIXEL.ink};white-space:nowrap;">${pixelStamp(stamp.label, stamp.bg, stamp.ink)}</td>
                    <td valign="top" style="padding-left:10px;">
                      <a href="${escapeHtml(item.url)}" style="font-size:12px;font-weight:700;line-height:1.5;color:${PIXEL.ink};text-decoration:none;">${escapeHtml(opportunityRepoLine(item))}</a>
                      <div style="margin-top:2px;font-size:12px;line-height:1.6;color:${PIXEL.inkSoft};">${escapeHtml(opportunityIssueLine(item))}</div>
                      <div style="margin-top:1px;font-family:${PIXEL.mono};font-size:10px;line-height:1.5;color:${PIXEL.muted};">${escapeHtml(plainText(item.repo))}</div>
                    </td>
                    <td width="44" align="right" valign="top" style="width:44px;padding-left:8px;font-family:${PIXEL.mono};font-size:10px;line-height:1.5;color:${PIXEL.muted};white-space:nowrap;">#${escapeHtml(String(item.issueNumber))}</td>
                  </tr>
                </table>
              </td>
            </tr>`;
              })
              .join('')}
          </table>
            </td></tr>
          </table>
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
<body bgcolor="${PIXEL.desk}" style="margin:0;padding:0;background:${PIXEL.desk};color:${PIXEL.ink};font-family:${escapeHtml(BRAND.fontFamily)};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheaderText)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PIXEL.desk}" style="background:${PIXEL.desk};">
  <tr>
    <td align="center" style="padding:18px 10px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${BRAND.maxWidth}px;">
        <tr>
          <td align="left" style="padding:0 0 7px;">
            <table role="presentation" cellpadding="0" cellspacing="0">
              <tr>
                <td width="7" height="7" bgcolor="${PIXEL.orange}" style="width:7px;height:7px;background:${PIXEL.orange};font-size:0;line-height:0;">&nbsp;</td>
                <td width="8" style="width:8px;font-size:0;line-height:0;">&nbsp;</td>
                <td width="7" height="7" bgcolor="${PIXEL.yellow}" style="width:7px;height:7px;background:${PIXEL.yellow};font-size:0;line-height:0;">&nbsp;</td>
                <td width="8" style="width:8px;font-size:0;line-height:0;">&nbsp;</td>
                <td width="7" height="7" bgcolor="${PIXEL.blue}" style="width:7px;height:7px;background:${PIXEL.blue};font-size:0;line-height:0;">&nbsp;</td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PIXEL.ink}" style="max-width:${BRAND.maxWidth}px;background:${PIXEL.ink};">
        <tr>
          <td style="padding:2px 6px 6px 2px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PIXEL.paper}" style="background:${PIXEL.paper};">
              <tr>
                <td bgcolor="${PIXEL.titleBar}" style="background:${PIXEL.titleBar};border-bottom:2px solid ${PIXEL.ink};padding:7px 10px;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                    <tr>
                      <td style="font-family:${PIXEL.mono};font-size:11px;font-weight:700;letter-spacing:2px;color:${PIXEL.ink};white-space:nowrap;">▣&nbsp; PULSE MAIL</td>
                      <td align="right" style="font-family:${PIXEL.mono};font-size:11px;font-weight:700;letter-spacing:1px;color:${PIXEL.ink};white-space:nowrap;">—&nbsp;&nbsp;□</td>
                    </tr>
                  </table>
                </td>
              </tr>
              <tr>
                <td align="center" style="padding:24px 20px 6px;">
                  <div style="font-family:${PIXEL.mono};font-size:10px;font-weight:700;letter-spacing:4px;color:${PIXEL.muted};">DAILY GITHUB DIGEST</div>
                  <div style="margin-top:8px;font-family:${PIXEL.mono};font-size:32px;font-weight:700;letter-spacing:5px;line-height:1.15;color:${PIXEL.ink};">PULSE DAILY</div>
                  <div style="margin-top:8px;font-size:12px;line-height:1.6;color:${PIXEL.muted};">每天一份中文 GitHub 热榜 · 简介 + 适合谁</div>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 20px 0;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:2px solid ${PIXEL.ink};">
                    <tr>
                      <td style="padding-bottom:6px;font-family:${PIXEL.mono};font-size:10px;font-weight:700;letter-spacing:1px;color:${PIXEL.ink};">TODAY'S PICKS</td>
                      <td align="right" style="padding-bottom:6px;font-family:${PIXEL.mono};font-size:9px;color:${PIXEL.muted};white-space:nowrap;">${escapeHtml(date)} · 北京时间 ${escapeHtml(pushTime)}</td>
                    </tr>
                  </table>
                </td>
              </tr>
              <tr>
                <td style="padding:10px 20px 0;font-size:12px;line-height:1.7;color:${PIXEL.inkSoft};">
                  <div>今天 ${items.length} 个项目${opportunityCount > 0 ? ` · ${opportunityCount} 个机会` : ''}</div>
                  ${abstract ? `<div style="margin-top:4px;">${escapeHtml(abstract)}</div>` : ''}
                </td>
              </tr>
              <tr>
                <td style="padding:4px 20px 0;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                    ${items.map((item, index) => renderItemHtml(index + 1, item, index === items.length - 1)).join('\n')}
                  </table>
                </td>
              </tr>
              ${opportunitySection}
              ${githubCatFooterEmail(PIXEL.ink)}
              <tr>
                <td style="padding:14px 20px 18px;border-top:1px dashed ${PIXEL.dashed};color:${PIXEL.muted};font-family:${PIXEL.mono};font-size:10px;line-height:1.7;">
                  <div>
                    <a href="${escapeHtml(settings)}" style="color:${PIXEL.ink};text-decoration:underline;">调整设置</a>
                    &nbsp;·&nbsp;
                    <a href="${escapeHtml(unsubscribe)}" style="color:${PIXEL.inkSoft};text-decoration:underline;">退订</a>
                    &nbsp;·&nbsp;
                    <a href="${BRAND.repoUrl}" style="color:${PIXEL.inkSoft};text-decoration:underline;">GitHub 仓库</a>
                  </div>
                  <div style="margin-top:4px;color:${PIXEL.muted};">${BRAND.name} · 非 GitHub 官方产品</div>
                </td>
              </tr>
            </table>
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
    `今天 ${items.length} 个项目${opportunities && opportunities.length > 0 ? ` · ${opportunities.length} 个机会` : ''}`,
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
            `${plainText(item.repo)} · #${item.issueNumber}`,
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
<body bgcolor="${EMAIL.page}" style="margin:0;padding:0;background:${EMAIL.page};color:${EMAIL.text};font-family:${escapeHtml(BRAND.fontFamily)};-webkit-text-size-adjust:100%;">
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
