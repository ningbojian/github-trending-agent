import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  renderConfirmEmail,
  renderDigestEmail,
  renderManageEmail,
} from '../src/email/render.js';
import type { DigestSnapshotItem } from '../src/agent/digest-snapshot.js';
import type { OpportunityItem } from '../src/opportunities/types.js';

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
  language: string,
  summary: string,
  fit: string,
  isNew = false,
): DigestSnapshotItem => ({
  fullName,
  description: null,
  topics: [],
  language,
  stars,
  starsDelta: delta,
  isNew,
  htmlUrl: `https://github.com/${fullName}`,
  summary,
  long: summary,
  fit,
});

const previewOpportunity = (
  id: string,
  repo: string,
  issueNumber: number,
  repoSummary: string,
  title: string,
  labels: string[],
): OpportunityItem => ({
  id,
  kind: 'contribute',
  repo,
  issueNumber,
  title,
  body: '示例 issue 正文。',
  url: `https://github.com/${repo}/issues/${issueNumber}`,
  language: 'rust',
  topics: ['lint'],
  stars: 42000,
  license: 'MIT',
  archived: false,
  pushedAt: '2026-11-10T00:00:00Z',
  labels,
  comments: 4,
  reactions: 6,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-16T00:00:00Z',
  maintainerEngaged: true,
  assigned: false,
  linkedPr: false,
  score: 86,
  why: '复现路径清晰，维护者刚回复过。',
  firstStep: '按 issue 里的步骤跑一遍，贴 log 并认领。',
  effort: '小',
  confidence: '高',
  evidence: [],
  repoSummary,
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
      'typescript',
      '在终端里直接读仓库、改代码，把指令变成可执行的 AI 编程代理。',
      '习惯在终端里写代码的工程师',
      true,
    ),
    previewItem(
      'microsoft/markitdown',
      61400,
      1876,
      'python',
      '把 PDF、Word、PPT 一键转成 Markdown，喂给大模型更省 token。',
      '经常处理文档和知识库的人',
    ),
    previewItem(
      'astral-sh/uv',
      52800,
      932,
      'rust',
      '比 pip 快一个数量级的 Python 包管理器，一条命令管环境。',
      '被 Python 环境折腾过的开发者',
    ),
    previewItem(
      'langgenius/dify',
      97300,
      1231,
      'typescript',
      '拖拽就能拼接知识库和工具调用的 AI 工作流。',
      '想快速落地 AI 应用的团队',
      true,
    ),
    previewItem(
      'ollama/ollama',
      149200,
      5315,
      'go',
      '本地一条命令跑大模型，Mac / Windows / Linux 都能用。',
      '想离线跑模型、注重数据隐私的人',
    ),
    previewItem(
      'openai/openai-python',
      26700,
      415,
      'python',
      'OpenAI 官方 Python SDK，把模型能力接进任何 Python 项目。',
      '用 Python 接 OpenAI 的开发者',
    ),
  ],
  opportunities: [
    previewOpportunity(
      'contribute:astral-sh/ruff#123',
      'astral-sh/ruff',
      123,
      '超快的 Python linter / formatter，Rust 写的。',
      'Windows 下路径大小写导致缓存失效',
      ['good first issue'],
    ),
    previewOpportunity(
      'contribute:langgenius/dify#456',
      'langgenius/dify',
      456,
      '可视化编排 AI 工作流。',
      '想给知识库检索加一个重排开关',
      ['help wanted'],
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
