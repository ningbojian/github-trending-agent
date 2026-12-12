import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  renderConfirmEmail,
  renderDigestEmail,
  renderManageEmail,
} from '../src/email/render.js';
import type { DigestSnapshotItem } from '../src/agent/digest-snapshot.js';

/**
 * 邮件模板预览：不连网、不发信，把三封邮件写成 HTML 文件，直接用浏览器打开。
 *
 * 用法：npm run email:preview
 * 输出目录是系统临时目录；终端会打印三个绝对路径。
 */

const base = 'https://example.com';
const previewItem = (
  fullName: string,
  stars: number,
  delta: number,
  summary: string,
  fit: string,
): DigestSnapshotItem => ({
  fullName,
  description: null,
  topics: [],
  language: null,
  stars,
  starsDelta: delta,
  isNew: false,
  htmlUrl: `https://github.com/${fullName}`,
  summary,
  long: summary,
  fit,
});

const digest = renderDigestEmail({
  date: '2026-12-07',
  pushTime: '09:30',
  abstract: '今天的榜单集中在 AI 工具与开发效率，TypeScript 与 Rust 项目增长最明显。',
  items: [
    previewItem(
      'anthropics/claude-code',
      38200,
      2140,
      '在终端里直接读仓库、改代码，把指令变成可执行的 AI 编程代理。',
      '习惯在终端里写代码的工程师',
    ),
    previewItem(
      'microsoft/markitdown',
      61400,
      1876,
      '把 PDF、Word、PPT 一键转成 Markdown，喂给大模型更省 token。',
      '经常处理文档和知识库的人',
    ),
    previewItem(
      'astral-sh/uv',
      52800,
      932,
      '比 pip 快一个数量级的 Python 包管理器，一条命令管环境。',
      '被 Python 环境折腾过的开发者',
    ),
    previewItem(
      'langgenius/dify',
      97300,
      1231,
      '拖拽就能拼接知识库和工具调用的 AI 工作流。',
      '想快速落地 AI 应用的团队',
    ),
    previewItem(
      'ollama/ollama',
      149200,
      5315,
      '本地一条命令跑大模型，Mac / Windows / Linux 都能用。',
      '想离线跑模型、注重数据隐私的人',
    ),
    previewItem(
      'openai/openai-python',
      26700,
      415,
      'OpenAI 官方 Python SDK，把模型能力接进任何 Python 项目。',
      '用 Python 接 OpenAI 的开发者',
    ),
  ],
  baseUrl: base,
  unsubToken: 'preview-token',
});

const files: Array<[string, string]> = [
  [
    'email-confirm.html',
    renderConfirmEmail({
      subject: '确认订阅 GitHub 热榜简报',
      lead: '你好，点击下面的按钮确认订阅 GitHub 热榜简报。',
      confirmUrl: `${base}/api/email-confirm?t=preview-token`,
      actionLabel: '确认订阅',
    }),
  ],
  [
    'email-manage.html',
    renderManageEmail({
      settingsUrl: `${base}/api/email-settings?t=preview-token`,
      unsubscribeUrl: `${base}/api/email-unsubscribe?t=preview-token`,
    }),
  ],
  ['email-digest.html', digest.html],
];

for (const [name, html] of files) {
  const path = join(tmpdir(), name);
  writeFileSync(path, html, 'utf8');
  console.log(path);
}
