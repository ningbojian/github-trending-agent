/**
 * Cloudflare Worker 定时器（Cron Trigger）CLI。
 *
 * 只调用官方 Schedules API，绝不上传代码、不改路由：
 *   GET /accounts/{account_id}/workers/scripts                    列出 Worker
 *   GET /accounts/{account_id}/workers/scripts/{name}/schedules   查看当前 cron
 *   PUT /accounts/{account_id}/workers/scripts/{name}/schedules   设置 cron
 *
 * 为什么不直接用 wrangler：这个 Worker 是在 Dashboard 里建的，仓库里没有它的
 * 代码。`wrangler deploy` 会用本地文件覆盖线上代码；`wrangler triggers deploy`
 * 还是 experimental，且可能连带重设 routes/domains。这里只碰定时器，最安全。
 *
 * 准备 API Token（一次性）：
 *   https://dash.cloudflare.com/profile/api-tokens
 *   模板选 Edit Cloudflare Workers，或自定义权限 Account → Workers Scripts → Edit。
 *
 * 用法（凭据默认从项目根目录的 .env.cf.local 读取，已 gitignore）：
 *   npx tsx scripts/cf-cron.ts --list
 *   npx tsx scripts/cf-cron.ts --name <worker> --get
 *   npx tsx scripts/cf-cron.ts --name <worker> --set "0,30 * * * *"
 *
 * 也可以直接用环境变量覆盖：CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * 自动读取项目根目录的 `.env.cf.local`（已被 .gitignore 的 `.env.*` 覆盖）。
 * 已存在的环境变量优先，方便临时覆盖。文件缺失时静默跳过。
 */
function loadLocalEnv(): void {
  let text: string;
  try {
    text = readFileSync(resolve(process.cwd(), '.env.cf.local'), 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (match === null) continue;
    const [, key, raw] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.replace(/^["']|["']$/g, '');
  }
}

interface ApiEnvelope<T> {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result: T;
}

interface WorkerScript {
  id: string;
  modified_on?: string;
}

interface Schedule {
  cron: string;
  created_on?: string;
  modified_on?: string;
}

function usage(): never {
  console.error(`用法（自动读取 .env.cf.local）：
  npx tsx scripts/cf-cron.ts --list
  npx tsx scripts/cf-cron.ts --name <worker> --get
  npx tsx scripts/cf-cron.ts --name <worker> --set "0,30 * * * *"

.env.cf.local（已 gitignore）：
  CLOUDFLARE_API_TOKEN   必填，Account → Workers Scripts → Edit
  CLOUDFLARE_ACCOUNT_ID  可选，只有一个账号时自动取`);
  process.exit(1);
}

function parseArgs(argv: string[]): { list: boolean; get: boolean; name?: string; set?: string } {
  const out: { list: boolean; get: boolean; name?: string; set?: string } = {
    list: false,
    get: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--list') out.list = true;
    else if (arg === '--get') out.get = true;
    else if (arg === '--name') out.name = argv[++i];
    else if (arg === '--set') out.set = argv[++i];
    else if (arg === '--help' || arg === '-h') usage();
    else usage();
  }
  return out;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) {
    console.error('缺少 CLOUDFLARE_API_TOKEN。先到 https://dash.cloudflare.com/profile/api-tokens 创建。');
    process.exit(1);
  }
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || !body.success) {
    const detail = (body.errors ?? [])
      .map((e) => `${e.code ?? '?'} ${e.message ?? ''}`.trim())
      .join('; ');
    throw new Error(`Cloudflare API ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return body.result;
}

async function resolveAccountId(): Promise<string> {
  const fromEnv = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (fromEnv) return fromEnv;

  const accounts = await api<Array<{ id: string; name: string }>>('/accounts');
  if (accounts.length === 1) return accounts[0].id;
  const names = accounts.map((a) => `${a.name} (${a.id})`).join('\n  ');
  throw new Error(
    `Token 能访问 ${accounts.length} 个账号，请用 CLOUDFLARE_ACCOUNT_ID 指定：\n  ${names}`,
  );
}

async function listWorkers(accountId: string): Promise<void> {
  const scripts = await api<WorkerScript[]>(
    `/accounts/${accountId}/workers/scripts?per_page=100`,
  );
  if (scripts.length === 0) {
    console.log('这个账号下没有 Worker。');
    return;
  }
  console.log(`共 ${scripts.length} 个 Worker：`);
  for (const script of scripts) {
    console.log(`  ${script.id}${script.modified_on ? `  (${script.modified_on})` : ''}`);
  }
}

async function getSchedules(accountId: string, name: string): Promise<Schedule[]> {
  const result = await api<{ schedules: Schedule[] }>(
    `/accounts/${accountId}/workers/scripts/${name}/schedules`,
  );
  return result.schedules ?? [];
}

function printSchedules(name: string, schedules: Schedule[]): void {
  if (schedules.length === 0) {
    console.log(`${name}: 当前没有 Cron Trigger。`);
    return;
  }
  console.log(`${name}: 当前 Cron Trigger`);
  for (const schedule of schedules) console.log(`  ${schedule.cron}`);
}

async function setSchedules(accountId: string, name: string, cron: string): Promise<void> {
  const result = await api<{ schedules: Schedule[] }>(
    `/accounts/${accountId}/workers/scripts/${name}/schedules`,
    { method: 'PUT', body: JSON.stringify([{ cron }]) },
  );
  printSchedules(name, result.schedules ?? []);
}

async function main(): Promise<void> {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));
  const accountId = await resolveAccountId();

  if (args.list) {
    await listWorkers(accountId);
    return;
  }
  if (!args.name) usage();
  if (args.set !== undefined) {
    await setSchedules(accountId, args.name, args.set);
    return;
  }
  if (args.get) {
    printSchedules(args.name, await getSchedules(accountId, args.name));
    return;
  }
  usage();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
