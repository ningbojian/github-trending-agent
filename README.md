<!-- profile-agent:readme:start -->
🇨🇳 [中文](README.md) · 🇺🇸 [English](README.en.md)

**Pulse** 是一个运行在 Vercel 上的企业微信自建应用：每天把 GitHub 热榜整理成中文简报，支持在微信里自然语言检索、收藏并同步 GitHub star，并通过同一份数据驱动 H5 面板、邮箱简报和「相关且未知」的机会推荐。
<!-- profile-agent:readme:end -->

<p align="center">
  <img src="docs/assets/icon.svg" width="88" height="88" alt="Pulse">
</p>

<h1 align="center">Pulse · GitHub Trending Agent</h1>

<p align="center">抓取与翻译只做一次，企微和邮箱共用同一份当日快照。</p>
<p align="center">📊 <a href="Pulse-Intro.pptx"><b>项目介绍 PPT</b></a> · 12 页，用于对外讲解产品与系统逻辑（含讲稿备注）</p>

## 目录

- [它是什么](#what)
- [快速开始](#quick-start)
- [系统架构](#architecture)
- [逻辑图（从代码抽取）](#logic)
  - [1. 抓取 → 快照](#flow-snapshot)
  - [2. 每日企微推送](#flow-push)
  - [3. 旁路内容流](#flow-side)
  - [4. 企微入站路由与多轮状态](#flow-router)
  - [5. 搜索、解析与工具循环](#flow-search)
  - [6. 机会（联想推荐）](#flow-association)
  - [7. H5 面板访问与新设备验证](#flow-panel)
  - [8. 收藏与星标兜底](#flow-favorites)
  - [9. 邮箱：订阅、确认、推送、退订](#flow-email)
- [读图时值得检查的边界（现行为）](#edge-notes)
- [配置](#config)
- [观测、评测与开发](#dev)

<a id="what"></a>
## 它是什么

Pulse 面向个人微信里的使用体验（不需要安装企业微信 App）：加入企业并启用「企业微信插件」后，把应用当成聊天对象即可。四条主链路：

1. **每日简报**：每天 08:30 抓取 GitHub Trending 与多源榜单，生成一份当日快照；企微和邮箱在各自时间发送，共用同一份快照与模型摘要。
2. **微信对话**：自然语言搜索热榜（规则前置；普通搜索只有用户自己配了 Key 才会调模型），以及订阅、收藏、长期记忆、仓库追踪等命令。
3. **收藏与机会**：GitHub OAuth（仅 `public_repo`）后，在微信或 H5 里收藏仓库并同步 GitHub star；点击与收藏沉淀成 attention，用来找「相关且未知」的仓库。
4. **H5 面板**：`我的面板` 生成 7 天有效的私人链接，四个 Tab：机会 / 热榜 / 收藏 / 我的；新设备需本人企微验证码确认。

| 能力 | 用户入口 | 主要代码 |
| --- | --- | --- |
| 每日简报 | 定时推送、`今日简报`、`更多` | `api/cron-push-digest.ts`、`src/agent/digest.ts` |
| 对话搜索 | 任意非命令文本 | `src/wecom/reply.ts`、`src/wecom/route-decision.ts` |
| 收藏同步 | `绑定`、`收藏 N`、`取消收藏 N`、`我的收藏`、面板 | `src/github/oauth.ts`、`src/github/stars.ts` |
| 机会推荐 | `机会`、面板「机会」Tab | `src/agent/association.ts`、`src/agent/association-command.ts` |
| 订阅偏好 | `订阅`、`退订`、`推送时间`、`条数`、`每 N 天` | `src/wecom/onboarding.ts`、`src/wecom/subscription.ts` |
| H5 面板 | `我的面板` | `api/panel.ts`、`api/join.ts` |
| 邮箱简报 | `/api/join` → `/api/subscribe` | `api/subscribe.ts`、`api/email-*.ts` |
| 观测 | 管理员接口 | `api/trace.ts`、`api/metrics.ts` |

<a id="quick-start"></a>
## 快速开始

### 在企微里

首条消息或进入应用会自动开通订阅，收到欢迎语 + 当日简报 + 面板入口卡。常用说法：

| 你想做什么 | 发什么 | 说明 |
| --- | --- | --- |
| 搜索热榜 | `本周 rust 的 ai 项目` | 规则未命中时解析成语言/关键词/时间/星数/排序；前 8 条以 news 卡片展示 |
| 收藏 / 取消 / 查看 | `绑定` → `收藏 2`、`取消收藏 2`、`我的收藏` | `绑定` 走 GitHub OAuth；收藏与取消会同步 star |
| 看机会 | `机会` | 基于点击与收藏的「相关且未知」；没有信号时会反问关注方向 |
| 打开面板 | `我的面板` | 7 天有效的 H5 链接；新设备需要企微验证码 |
| 订阅设置 | `订阅 python,ai`、`我的订阅`、`取消订阅 <词>` | 裸 `订阅` 会追问一个关键词（5 分钟内回复） |
| 退订 / 恢复 | `退订` → `确认退订`；恢复再发 `订阅 …` | 退订不删 GitHub 绑定与收藏 |
| 推送偏好 | `推送时间 09:30`（或 `每天 9 点`）、`条数 6`、`每 2 天` | 时间 09:00–23:30 的半小时刻度；条数 1–8；间隔 1–30 天 |
| 模型与工具 | `设置模型`、`我的模型`、`清除模型`、`深挖 owner/repo`、`这个项目靠不靠谱` | 互动模型用用户自己的 Key；没配 Key 时零模型调用 |
| 记忆与追踪 | `记住 …`、`我的记忆`、`忘掉 …`；`追踪 owner/repo`、`我的追踪`、`取消追踪` | 记忆只影响措辞，不参与排序/推不推 |
| 更多 / 帮助 | `更多`、`帮助` | `更多` 每天最多 3 批；`帮助 全部` 看完整用法 |

<img src="docs/assets/wecom-chat.svg" width="680" alt="个人微信里的聊天示意：欢迎语、每日简报、自然语言提问">

### 本地开发

要求 Node.js >= 22。

```bash
npm install
npm run dev          # Vercel 本地函数
npm run dev:panel    # 本地面板联调（scripts/dev-panel.ts）
npm test             # Vitest
npm run eval:ci      # 确定性评测门禁（离线、无需 secrets）
```

环境变量、Neon、Resend、Cloudflare Worker 和 Vercel 部署步骤见 [docs/deploy.md](docs/deploy.md)；**不要提交 `.env`**。

<a id="architecture"></a>
## 系统架构

```mermaid
flowchart LR
  subgraph T["触发"]
    CF["Cloudflare Worker Cron<br/>每 30 分钟"]
    VC["Vercel Cron<br/>09:00 / 10:00 北京"]
    GA["GitHub Actions daily<br/>08:30 抓取 + enrich + sources<br/>+ 机会池 + 预热"]
    GC["GitHub Actions cleanup<br/>每日清理"]
    WC["企微回调<br/>POST /api/wecom-callback"]
    HP["H5 面板与落地页<br/>/api/panel · /api/join"]
    EM["邮箱入口<br/>/api/subscribe 等"]
  end

  subgraph C["Vercel 函数与核心模块（12 个函数）"]
    ING["采集入库<br/>run-scraper · run-enrich · run-sources"]
    PIP["快照与推送<br/>digest-snapshot · pushDigests · pushEmailDigests"]
    ROUTE["企微路由与 Agent<br/>wecom/router · agent/*"]
    ASSOC["联想推荐<br/>association · opportunity"]
    PANEL["面板 / 权限 / 收藏<br/>panel · join · stars · oauth"]
    OBS["观测与指标<br/>/api/trace · /api/metrics"]
  end

  subgraph X["外部依赖"]
    GH["GitHub Trending / API / OAuth"]
    SRC["HF / GitHub Search / HN / Lobsters"]
    LLM["模型套餐链<br/>运营方或用户自带 Key"]
    RES["Resend 邮件"]
    WCAPI["企微应用消息 API"]
  end

  DB[("Neon Postgres<br/>业务表 + kv_cache")]

  CF --> PIP
  VC --> PIP
  GA --> ING
  GA --> PIP
  GA --> GC
  WC --> ROUTE
  HP --> PANEL
  EM --> PANEL
  ING --> GH
  ING --> SRC
  ING --> DB
  PIP --> DB
  PIP --> LLM
  PIP --> WCAPI
  PIP --> RES
  ROUTE --> DB
  ROUTE --> ASSOC --> DB
  ROUTE --> LLM
  ROUTE --> WCAPI
  PANEL --> DB
  PANEL --> GH
  PANEL --> WCAPI
  GC --> DB
  OBS --> DB
```

### 触发与职责

| 触发 | 频率 | 职责 |
| --- | --- | --- |
| Cloudflare Worker Cron Trigger | 每 30 分钟 | 主推送 tick：`POST /api/cron-push-digest`（Bearer `CRON_SECRET`，否则 401） |
| Vercel Cron | 每天 09:00 / 10:00 北京 | 同一端点的准点兜底 |
| GitHub Actions `daily.yml` | 每天 08:30 北京 + 可手动 | 清理（30/90 天）→ 抓 Trending → 补 topics → 多源抓取 → 机会事实/机会池 → 兜底触发一次简报 → `task=prewarm&scope=all` 预热；失败告警到管理员 |
| GitHub Actions `digest-hourly.yml` | 已手动停用 | 仅保留 `workflow_dispatch` 手动触发；生产主触发器是 Cloudflare Worker |
| 企微回调 | 实时 | 入站消息/事件；已有订阅者任意文本消息会触发 `catchUpDigestIfDue` 漏发补发 |
| 手动任务 | 运维 | `?task=opportunity`（旧机会池）、`?task=prewarm`（预热下一窗口） |
| `db:cleanup` | 每日 | 清理 30 天前的 `agent_runs`/`tool_calls` 与 90 天前的 `repo_clicks` |

### 四条设计约束

- **12 个 Vercel 函数已满**：短链、像素图、设备验证、机会池和预热全部复用 `api/panel.ts` / `api/join.ts` / `api/cron-push-digest.ts`，不新增函数。
- **共享快照**：每日只构建一次 `digest-snapshot:<date>`（抓取与简介生成只做一遍），企微和邮箱读同一份；个性化只在内存里筛选，不按人调模型。
- **规则优先、模型可降级**：命令与意图先走规则；用户互动默认不花运营方模型额度（必须自备 Key）；任何 LLM 失败都有规则/缓存/模板退路。
- **存储两用**：业务数据用 Drizzle 管理的 Neon Postgres 表；锁、短期状态、缓存和待确认流程放在 `kv_cache`（带 TTL）。

<a id="logic"></a>
## 逻辑图（从代码抽取）

> 图例：矩形 = 处理；菱形 = 条件判断；圆柱 = 持久化/数据；**虚线 = 失败或降级路径**。图里的阈值与分支均来自当前代码，节点下注明对应文件。

<a id="flow-snapshot"></a>
### 1. 抓取 → 快照

代码：`src/scraper/run-scraper.ts`、`src/scraper/trending.ts`、`src/github/run-enrich.ts`、`src/github/enrich.ts`、`src/sources/run-sources.ts`、`src/agent/digest-snapshot.ts`、`src/agent/repo-summary.ts`、`src/agent/llm.ts`

```mermaid
flowchart TD
  A["GitHub Actions daily：08:30 北京"] --> B["run-scraper<br/>GitHub Trending daily：all + 19 语言榜"]
  B --> C{"单页抓取/解析成功？"}
  C -->|"否：异常 / 非 2xx / 解析 0 条"| D["warn，跳过该页"]
  C -->|"是"| E["repos upsert（description/language 用 coalesce 保留旧值）<br/>trending_entries upsert"]
  D --> F{"至少一页成功？"}
  E --> F
  F -->|"否"| G["退出码 1"]
  F -->|"是"| H["run-enrich：仅补 topics 为空的仓库"]
  H --> I{"配了 GITHUB_TOKEN？"}
  I -->|"否"| J["warn 后正常结束"]
  I -->|"是"| K["GitHub API 单仓最多 3 次尝试<br/>退避 1s / 2s"]
  K --> L{"响应"}
  L -->|"404 / 其他失败"| M["失败：warn 跳过该仓<br/>404：静默跳过"]
  L -->|"403/429 且限流剩余为 0"| N["warn 并 break：停止本轮补全"]
  L -->|"200"| O["只填空字段：topics / description / language / stars"]
  H --> P["run-sources：HF models/spaces · GitHub Search · HN · Lobsters<br/>单源隔离，fetch 超时 12s"]
  O --> P
  P --> Q{"全部源失败或总条数为 0？"}
  Q -->|"是"| R["退出码 1"]
  Q -->|"否"| S["source_items upsert"]
  S --> T["getDailySnapshot 被 cron / 推送 / 欢迎 / 更多 / 今日简报 / 预热调用"]
  T --> U["候选 SQL：近 7 天 trending_entries join repos<br/>每仓取最大 starsDelta；计算 global_rank / language_rank"]
  U --> V{"缓存快照存在且 dataDate 等于本次 dataDate？"}
  V -->|"是"| Z["返回缓存快照"]
  V -->|"否"| W{"tryClaimBuild 抢到锁？<br/>异常按 fail-open 视为抢到"}
  W -->|"否"| X["每 2s 读缓存，最多 45 次（≤90s）<br/>读到相同 dataDate 即返回"]
  W -->|"是"| Y["selectSnapshotPool<br/>全局 Top20 + 各语言 Top20（去重）"]
  X -->|"读到相同 dataDate 快照"| Z
  X -->|"90s 内仍未拿到 / 超时"| Y
  Y --> Y1["中文摘要 batch=40：失败批次丢弃<br/>缺失可补跑（batch≤10）"]
  Y1 --> Y2["短句 ≤30 条 + 长简介/适合 ≤24 条（并行）<br/>未熔断、距 deadline ≥20s 才补跑<br/>首轮全失败且缺失>10 不补跑"]
  Y2 --> Y3["Abstract：读前 2 天快照 abstract<br/>LLM 子预算 40s"]
  Y3 --> Y4["仍无 summary 且无 description<br/>写入「语言项目，暂无简介」"]
  Y4 --> Y5{"items 为空？"}
  Y5 -->|"是"| Y6["返回空快照，不写缓存"]
  Y5 -->|"否"| Y7["写 digest-snapshot:<date>（24h TTL）<br/>释放构建锁"]
  Y1 -.->|"DB 异常 / 150s 总预算耗尽 / 未捕获错误"| ERR["getDailySnapshot 返回 null"]
  Y2 -.-> ERR
  Y3 -.-> ERR
  Z --> OK["返回快照"]
  Y7 --> OK
  ERR -.-> FB["调用方降级：<br/>企微每人回退 buildDigestWithEntries<br/>邮箱整轮跳过<br/>欢迎/更多/预热各自兜底"]
```

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 抓取单页异常、非 2xx、解析出 0 条 | 跳过该页；所有页都失败时 `run-scraper` 退出码 1。每仓 `description`/`language` 用 `coalesce`，空值不覆盖旧值 |
| `run-enrich` 无 `GITHUB_TOKEN`、404、限流、其他失败 | 无 token：warn 后正常结束；404：静默跳过；403/429 且 `x-ratelimit-remaining=0`：warn 并 break 整轮；其他失败跳过；重试 3 次，退避 1s/2s |
| 多源抓取单源异常或总条数 0 | 单源隔离（12s 超时）；全部失败或 0 条才退出码 1；单个源失败不拖垮主链路 |
| 快照缓存复用 / 重建锁 | 缓存 `digest-snapshot:<date>` TTL 24h；仅 `dataDate` 与本次候选一致才复用。锁 TTL 5 分钟，先原子接管过期锁，再 `onConflictDoNothing`；锁 DB 异常 fail-open；没抢到锁每 2s 轮询最多 45 次（≤90s），仍无结果则自建 |
| 快照总预算与模型预算 | 从进入 `getDailySnapshot` 起 150s（含等锁）；Abstract 子预算 40s；熔断器打开后同轮后续生成直接返回 null；每条候选缺 `summary` 且无 `description` 时写默认文案 |
| 摘要/短句/长摘要补跑条件 | 摘要 batch 40（缺失补跑 batch≤10）；短句最多 30 条、长简介/适合最多 24 条；补跑要求：熔断未开、距 deadline ≥20s、且不是「首轮全失败且缺失 >10」 |
| 快照异常 / `items` 为空 | 返回空快照且不写缓存（数据补齐后可重建）；任何 DB/未捕获异常 → 返回 `null`。企微逐人回退旧构建，邮箱整轮跳过 |
| `REPO_SUMMARY_MODE=off` | 关闭短/长简介与「适合」的模型生成（缓存仍可读）；无可用简介时退化为 description 截断；每日 Abstract 仍会调用一次 |

<a id="flow-push"></a>
### 2. 每日企微推送（`pushDigests`）

代码：`src/agent/digest.ts`、`src/agent/digest-filter.ts`、`src/agent/taste.ts`、`src/agent/push-history.ts`、`api/cron-push-digest.ts`

```mermaid
flowchart TD
  A["cron tick / 今日简报 / 入站自愈"] --> B["取一次 snapshot（options 可注入）<br/>然后 pushDigests：active 订阅者"]
  B --> D{"处理下一位前：已用时 > budgetMs？<br/>默认 240s，cron 传入 max(30s, min(240s, 285s-elapsed))"}
  D -->|"是"| E["剩余订阅者计 skipped，停止本轮"]
  D -->|"否"| F["取一位订阅者"]
  F --> G{"pushTime 已到？<br/>（ignorePushTime 时跳过）"}
  G -->|"否"| H["skipped"]
  G -->|"是"| I{"eligible：last_digest_at 为空，或<br/>北京日历日差 ≥ intervalDays？"}
  I -->|"否"| H
  I -->|"是"| J{"原子 claim：条件 UPDATE last_digest_at 成功？"}
  J -->|"否"| H
  J -->|"是"| K["读信号与历史：<br/>收藏/口味 loadUserSignalsStrict + Web star + push history"]
  K -->|"收藏读取抛错"| Y["抛错进入 catch"]
  K --> Q0{"snapshot 可用？"}
  Q0 -->|"否"| F1["buildDigestWithEntries：近 7 天 Top20<br/>SQL 语言过滤 → 关键词提升 → accept → 截取 digestCount<br/>摘要/Abstract 失败不阻断文本"]
  Q0 -->|"是"| M["硬过滤 → 口味稳定排序<br/>排除已收藏/star、7 天内推过、被屏蔽语言"]
  M --> N["可选机会：baseUrl 与 userid 存在且 opportunityCount>0<br/>buildAssociations(limit 3) 取前 opportunityCount 条<br/>异常捕获，降级为无机会"]
  N --> O["共用选择层 selectEntriesForPreferences(snapshot, prefs, 8, accept)<br/>语言过滤 → 方向过滤（全不中回退原列表）→ 关键词只提升排序 → accept → 截取"]
  F1 --> P{"entries 为空？"}
  O --> P
  P -->|"是"| Q{"lastSentAt 非空且距上次 ≥3 天？"}
  Q -->|"是"| R["发 quiet note；sent+1；recordPush([])<br/>claim 不回滚"]
  Q -->|"否 / 从未发过"| S["静默 skipped；claim 保留"]
  P -->|"否"| T{"有 snapshot 且组装出 news？"}
  T -->|"是"| U["news 卡片 ≤8 篇：机会在前 + 热榜补足 + 末尾面板入口<br/>链接走 /api/panel?view=go"]
  U -->|"sendWeComNews 失败"| W["用同一批条目生成纯文本（≤1900B）<br/>从尾部逐条裁剪并加截断标注"]
  U -->|"成功"| V["发送成功：sent+1<br/>recordPush（7 天去重，保留 60 条 / 60 天 TTL）<br/>往期存根 · recent results；saveRecentResults 失败只失效缓存"]
  W --> X{"文本有内容且发送成功？"}
  X -->|"否"| Y
  X -->|"是"| V
  T -->|"否：只有文本"| W
  V --> Z{"还有增长合格候选<br/>且本周未提示「更多」？"}
  Z -->|"是"| Z1["发一条「回复更多」提示"]
  Z -->|"否"| NEXT["继续下一位"]
  Z1 --> NEXT
  Y --> AA["failed+1；若已 claim → rollbackClaim<br/>last_digest_at 置空，下个 tick 重试"]
  NEXT --> D
  D -->|"所有订阅者跑完"| RET["返回 sent / skipped / failed"]
```

**共用选择层 `selectEntriesForPreferences`（企微与邮箱共用）**

1. 语言：偏好 languages 非空才按 `lower(language)` 过滤；条目语言为空/缺失会被排除。
2. 方向：按主题词匹配 `fullName/description/topics/summary/short`；**一个都没命中时退回未做方向过滤的列表**（绝不因方向筛选发空简报）。
3. 关键词：命中任一关键词的条目稳定排到前面，**不丢弃条目**。
4. `accept` 判定（不同渠道不同）；最后按 `normalizeCount` 截取 `digestCount`（通用范围 1–20；企微偏好 1–8；邮箱可选 5/10/15/20）。

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 时间预算 | 每次循环前检查 `clock()-startedAt > budgetMs`；超了剩余全部 skipped，等下个 tick。函数硬杀中途无法回滚 claim（等下一个间隔） |
| 发送门控 | `pushTime`（默认 09:00，09:00–23:30 半小时刻度）；`eligibleForPush` 按北京日历日差 ≥ `intervalDays`（默认 1，1–30，非精确 24h）；`claimDigest` 用条件 UPDATE 抢占，抢不到就 skipped |
| 信号与硬过滤 | `loadUserSignalsStrict`：收藏读取失败抛错 → 回滚 claim 不发送；反馈读取失败 fail-open；Web star 名单只并入「不推」集合。`applyHardFilters` 排除已收藏/已 star、7 天内推过（`DEDUP_DAYS=7`）、被屏蔽语言（boost ≤ -2）；`rankByTaste` 按语言权重 + 话题权重（±2）稳定排序 |
| 增长门槛 | `passesGrowth`：`isNew` 或 `starsDelta >= 100`；不满足的不进 `accept` |
| 个性化机会 | 默认 `opportunityCount=3`（0–3）；`>0` 且有 `baseUrl+wecomUserid` 才调 `buildAssociations(limit 3)` 并截取；调用失败被捕获，退化为无机会。`<8` 且有人格化对象时末尾固定留一张 H5 面板入口卡；opportunityCount=0 时不调模型但入口卡仍可保留 |
| 空结果 | 不写 `search_caches`；若距上次发送 ≥3 天（`QUIET_NOTE_AFTER_DAYS=3`）发 quiet note 并 `recordPush([])`，否则静默。两种情况都不回滚 claim |
| news 失败 | 用同一批选择生成纯文本；超过 1900 UTF-8 字节从尾部逐条裁剪并加截断标注；若回退构建为空或发送失败，按异常处理 |
| 最终异常 | `failed += 1`；若已 claim 则 `rollbackClaim` 把 `last_digest_at` 置空，下个 tick 重试；本轮有任意发送成功则 `invalidateDueState()` |
| snapshot 为 null 时的旧构建 | `buildDigestWithEntries`：SQL 近 7 天 Top20 → SQL 语言过滤 → 关键词稳定提升 → `accept` → `digestCount` → 摘要/Abstract 失败不阻断 → 纯文本（不走 news 卡片） |
| 今日简报 / 更多 | `今日简报` 直接复用 `pushDigests(onlyUserId, ignorePushTime, budget 90s)`；`更多` 用 `buildExtraDigest`（同硬过滤 + 增长门槛，排除今日已展示；每天最多 3 批，batch TTL 2 天） |

<a id="flow-side"></a>
### 3. 旁路内容流：观察 / 本周值得读 / 更多 / 追踪

代码：`src/agent/observation.ts`、`src/panel/mobile-data.ts`、`src/wecom/more-digest.ts`、`src/agent/digest-batch.ts`、`src/agent/tracking-check.ts`、`src/agent/tracking.ts`

```mermaid
flowchart LR
  subgraph OBS["今日观察（只生成并存档，不推送）"]
    O1["cron 中 snapshot 成功且 cron 已用时 <30s"] --> O2["读过去 7 天观察历史；读失败 → 不生成（fail-closed）"]
    O2 --> O4["候选：仓库≤6 + 主题≤4（均需 historyDepth≥2）<br/>+ 多源≤3（HF models/spaces、GitHub Search）"]
    O4 --> O5["LLM 写 2–3 条判断；校验数字/仓库白名单/≤80 字/去重<br/>多源 shift 最多保留 1 条"]
    O5 --> O6["与过去 7 天做签名/证据去重"]
    O6 --> O7{"有效行 ≥2 且消息 ≤800B？"}
    O7 -->|"否"| O9["无可用候选 / 模型空 / 校验不合格 → 不发送"]
    O7 -->|"是"| O8["写 observation（8d）+ archive（30d）<br/>面板热榜页只读最近 3 天归档的最新一期"]
  end

  subgraph WEEK["本周值得读（只进面板）"]
    W1["source_items：HN + Lobsters 近 7 天"] --> W2["按 source:sourceId 聚合最高分与出现天数"]
    W2 --> W3["配额 HN Top3 + Lobsters Top2<br/>不足 5 按分数补齐"]
    W3 --> W4["标题/摘要翻译缓存 180 天；失败用原文"]
  end

  subgraph MORE["更多批次"]
    M1["订阅者；limit 1..8"] --> M2["同快照 + 硬过滤 + 口味 + 增长门槛<br/>排除本批已展示（batch）"]
    M2 --> M3{"有候选？"}
    M3 -->|"是"| M4["发 news；记录 batch；每天最多 3 批"]
    M3 -->|"否"| M5["结束文案"]
  end

  subgraph TRACK["仓库追踪检查"]
    T1["09:00–10:00 tick；每用户间隔 20h<br/>单用户预算 6s"] --> T2["GitHub 读 repo/releases<br/>首次无 cursor 只建基线"]
    T2 --> T3{"变化：新稳定 release / star 激增<br/>max(50, round(stars×0.05)) / 新归档？"}
    T3 -->|"是"| T4["发一条企微消息；marker 48h"]
    T3 -->|"否"| T5["跳过"]
  end
```

| 模块 | 关键条件 / 兜底 |
| --- | --- |
| 今日观察 | 只在 cron 且 snapshot 成功、cron 已用时 <30s 时生成；历史读取失败不生成（fail-closed 避免重复）；仓库/主题候选还要求 `historyDepth ≥2`；多源读取失败只丢多源；无可用候选、LLM 空、校验后 <2 行或渲染 >800B 都不发送；写 `observation:v1` 8 天 + `archive:v1` 30 天；面板热榜页读最近 3 天归档的最新 `message`，不触发模型 |
| 本周值得读 | 只读 HN/Lobsters 的 `source_items`（近 7 天）；按 `source:sourceId` 去重取最高分；HN 3 + Lobsters 2，不足 5 按分数补齐；翻译有 180 天缓存，失败显示原文；查询异常返回 `[]` |
| 更多 | 复用同样的 §2 选择和增长门槛；排除今日 batch 已展示；空候选返回结束文案；最多 3 批（`digest-batch:v1` TTL 2 天）；订阅不存在/inactive 或当日快照缺失时返回 `null` |
| 追踪 | 只在 09:00–10:00 ticks 跑；无 `GITHUB_TOKEN` 整轮跳过；每用户 20 小时间隔 + 单用户 6s 预算；首次只记基线；无变化只推进 `last_checked_at`；marker 先写（at-most-once，48h/当日一人一条），发送失败保留旧 cursor 下 tick 重试；news 被拒回退文本；不写 push history（不影响每日去重） |

<a id="flow-router"></a>
### 4. 企微入站路由与多轮状态

代码：`api/wecom-callback.ts`、`src/wecom/router.ts`、`src/wecom/route-decision.ts`、`src/agent/rate-limit.ts`、`src/agent/pending.ts`

```mermaid
flowchart TD
  A["POST /api/wecom-callback"] --> B{"解密/验签成功？"}
  B -->|"否"| C["401"]
  B -->|"是"| D["解析 XML；立即回 200 + 加密 ack（文本取前 20 个码点）<br/>异步 waitUntil(routeMessage)"]
  D --> E{"msgType"}
  E -->|"event"| F{"事件"}
  F -->|"enter_agent"| G["ensureSubscriber；新用户 → sendWelcomeFlow<br/>其他用户 → 无操作；异常吞掉"]
  F -->|"template_card_event"| H["管理员模型链卡片动作"]
  F -->|"其他"| I["忽略"]
  E -->|"非 text"| I
  E -->|"text"| J{"限流：分钟 ≤20 且 日 ≤200？<br/>读桶异常 fail-open"}
  J -->|"否"| K["回限流文案，不分发 handler"]
  J -->|"是"| L["ensureSubscriber（DB 错 fail-open）<br/>新用户 → sendWelcomeFlow；老用户 → catchUpDigestIfDue（异常只 warn）"]
  L --> M{"精确命中：今日简报 / 更多？"}
  M -->|"是"| M1["handleTodayDigest / handleMoreDigest"]
  M -->|"否"| N{"管理员且路由是 search？<br/>handleAdminChainIntent"}
  N -->|"命中"| N1["服务端模型链命令"]
  N -->|"未命中 / 失败"| O{"有 pending？（TTL 5 分钟，单槽）"}
  O -->|"profile-suggestion"| O1{"确认词命中？"}
  O1 -->|"是"| O2["消费：记住/拒绝"]
  O1 -->|"否"| P["清 pending，按新消息继续"]
  O -->|"unsubscribe-confirm"| O3{"整句等于「确认退订」？"}
  O3 -->|"是"| O4["执行退订"]
  O3 -->|"否"| P
  O -->|"interest"| O5{"路由是 search？"}
  O5 -->|"是"| O6["把整句当关注方向，清 pending 并回答"]
  O5 -->|"否"| P
  O -->|"subscribe-keyword"| O7{"路由是 search 且非确认词<br/>且关键词合法（无空白 ≤40 码点）？"}
  O7 -->|"是"| O8["当订阅关键词消费"]
  O7 -->|"否"| P
  O -->|"否"| Q{"整句「确认退订」？"}
  P --> Q
  Q -->|"是"| Q1["提示先发「退订」"]
  Q -->|"否"| R{"decideTextRoute 结果？"}
  R -->|"usage（疑似命令错字）"| R1["回用法提示"]
  R -->|"handler=subscribe 且整句「订阅」"| R2["setPending(subscribe-keyword) 并追问"]
  R -->|"其他 handler"| S["dispatchSafely(handlers[handler])"]
  S --> T{"handler 抛错？"}
  T -->|"否"| U["完成"]
  T -->|"是"| V["记录日志 + traceError<br/>回一条 HANDLER_FAILURE_REPLY；不重试、不递归"]
```

**规则路由优先级（`decideTextRoute`，命中即停）**

```text
允许/拒绝 [编号]（全角数字先转半角）→ 帮助 → 取消收藏 N → 收藏 N → 我的收藏 → 我的订阅
→ 我的记忆 → 我的面板/面板/打开面板 → 机会/下一步/我能做什么/有什么可以做的
→ 我的追踪/追踪列表/跟踪列表 → 取消追踪/取消跟踪/取消关注… → 追踪/跟踪/关注 <repo>
→ 记住…/忘掉… → 不感兴趣… → 感兴趣… → 绑定 → 订阅… → 取消订阅 …（后接空白或句末）
→ 退订 → 条数… → 每天/推送时间… → 每 N 天… → 设置模型 → 我的模型 → 清除模型
→ 疑似命令用法提示 → 其余全部走 search
```

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 回调验证 / 加密 | GET 校验 `msg_signature` 返回 echostr，失败 401；POST 解密失败 401；5 秒内先回加密 ack（非文本回空 200），真实处理异步 `waitUntil` |
| 限流 | 分钟 20 条、日 200 条（北京时间桶）；读桶异常 fail-open；拒绝时只回 `RATE_LIMIT_REPLY`，不分发、不写 `search_caches` |
| 新用户与欢迎 | 首条文本或 `enter_agent` 建订阅者行；欢迎语失败不阻塞；面板卡失败回退链接文本；首日简报优先快照、失败回退 `buildDigestWithEntries`，发送成功才写 recent results、更新 last_digest_at（失败留给定时推送） |
| 多轮 pending | 单槽 5 分钟；不匹配就清空并按新消息处理；`profile-suggestion` 只有确认/拒绝词消费；`unsubscribe-confirm` 只认「确认退订」；`interest` 只在路由=search 时消费；`subscribe-keyword` 必须非确认词、无空白且 ≤40 码点 |
| 命令数字 | 中文/阿拉伯数字用同一 `parseCnNumber`：收藏序号上限 25，取消收藏上限 999，追踪序号上限 10；数字越界回用法/不存在提示 |
| 命令拼写兜底 | 以命令词开头但格式不合法 → `suspectedCommandUsage` 回用法提示，不让错字掉进搜索 |
| handler 异常 | `dispatchSafely` 捕获一次，发一条固定失败文案；发送失败只记日志，绝不递归重入 |

<a id="flow-search"></a>
### 5. 搜索、解析与工具循环

代码：`src/wecom/reply.ts`、`src/wecom/tool-route.ts`、`src/wecom/agent-route.ts`、`src/agent/tools.ts`、`src/agent/parse-query.ts`、`src/agent/search.ts`、`src/agent/llm-budget.ts`

```mermaid
flowchart TD
  S0["handleSearch（非命令文本）"] --> S1{"classifyByRules：about / off_topic？"}
  S1 -->|"命中"| S2["固定文案，不检索、不写缓存"]
  S1 -->|"未命中"| S3["loadUserLlm：读用户自备 Key"]
  S3 --> S4{"有用户 Key 且 consumeLlmBudget 允许？<br/>默认 50 次/日，1–500；无 Key 不计数"}
  S4 -->|"无 Key / 超额"| S5["choice=none；超额当天只提示一次<br/>不读解析缓存、不调模型"]
  S4 -->|"有且允许"| S6["choice=user"]
  S5 --> S7["lastRepo = 30 分钟内最后提到的仓库"]
  S6 --> S7
  S7 --> S8{"handleUserSettingsIntent：<br/>user Key + 设置词 + 模型意图非 search？"}
  S8 -->|"命中"| S9["转成订阅/推送时间/条数/追踪等命令"]
  S8 -->|"未命中/失败"| S10["routeToTools：命令/仓库引用/健康/深挖 → tools，否则 search"]
  S10 -->|"search 但文本以「深挖」开头"| S11["反问要 owner/repo"]
  S10 -->|"tools"| S12{"有用户 Key？"}
  S12 -->|"否"| S13["放弃工具，回落检索"]
  S12 -->|"是"| S14["runToolLoopSafe：最多 3 步、总超时 15s、maxRetries=0<br/>工具：search_trending / deep_dive_repo / repo_health / manage_subscription"]
  S14 -->|"返回非空结果"| S15["发送回复（可附编号列表，≤1900B）；结束"]
  S14 -->|"空 / 异常 / 无 Key"| S13
  S13 --> S16{"choice=none？"}
  S16 -->|"是"| S17["fallbackParse：规则解析，不读缓存、不调模型"]
  S16 -->|"否"| S18{"共享解析缓存 parse:v1 命中？<br/>key=sha1(归一化文本)，TTL 30 天"}
  S18 -->|"命中"| S19["使用缓存"]
  S18 -->|"未命中"| S20["LLM 结构化解析（用户 Key，8s 超时，单次）<br/>失败 → fallbackParse + onUserLlmFailure"]
  S20 --> S19
  S17 --> S21["搜索 searchTrending：写本次 search_caches"]
  S19 --> S21
  S21 --> S22{"解析结果 intent 是 about / off_topic？"}
  S22 -->|"是"| S2
  S22 -->|"否"| S23{"items 为空且 keywords 非空？"}
  S23 -->|"是"| S24["去掉 keywords 再查一次；仍空 → 空结果文案<br/>（可附带 Key 失败提示）"]
  S23 -->|"否"| S25["加载中文简介/短句（失败退化为无简介）"]
  S24 --> S26{"items 为空？"}
  S26 -->|"是"| S27["发送空结果文案；结束"]
  S26 -->|"否"| S25
  S25 --> S28{"retriedKeywords 为 false 且 shown>0？"}
  S28 -->|"是"| S29["前 8 条走 news 卡片（链接走短链）<br/>保存 recent results = 实际展示条数"]
  S29 -->|"发送成功"| S30["超额追加提示；无 Key 且未超预算 → Key 提示；结束"]
  S29 -->|"发送失败/异常"| S31["回退编号纯文本（≤1900B）<br/>尾部逐条裁剪；仍失败 → 错误文案"]
  S28 -->|"否"| S31
  S31 --> S30
  S30 --> S32["任何未捕获异常 → ERROR_REPLY<br/>（发送失败仅记日志）"]
```

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 零模型规则意图 | `classifyByRules` 只拦明显的 about / off_topic；文本超过 30 字或含领域词就放行；`about`/`off_topic` 不检索、不写 `search_caches` |
| 用户 Key 与日预算 | 互动 LLM 一律用用户自己的 Key；无 Key → `choice=none`；每用户每天默认 50 次（可设 1–500）；超额只发一次提示并退回规则/缓存路径 |
| 工具路由 | `routeToTools` 识别 `管理订阅`、仓库引用、健康问题、深挖/介绍类问题；工具循环最多 3 步、15s 超时；用户没 Key / 循环失败或返回空 → 回落普通搜索；`深挖` 无仓库直接反问 |
| 查询解析 | `parse-query` 字段：`intent/languages/keywords/period/minStars/sortBy/topN`；period `today/week/month/all` → 1/7/30 天/不限；`topN` clamp 1–25，默认 10；`minStars` 负数归零；关键词中文领域词映射英文；LLM 结果归一化后才写缓存；缓存过期/坏值/DB 错都当未命中 |
| 搜索 SQL | 每个 keyword 对 `full_name/description/topics` 做 ILIKE（转义 `%_\`）；多关键词 AND、字段间 OR；语言 `lower(language) IN (...)`；`minStars` 过滤；排序 `stars_delta` / `stars` / `new`（`is_new desc, rank asc`）；`distinct on (full_name)` + `limit topN`；结果覆盖写 `search_caches`，保证「收藏 N」对应当前列表 |
| 无结果回退 | 结果为空且有关键词 → 去掉关键词重查一次并明确说「没找到 X，先看本周总榜」；仍空 → `EMPTY_RESULT_REPLY`；重查路径不走 news 卡片，只走编号文本 |
| 卡片 / 文本 / Key 提示 | news ≤8 条，`sendWeComNews` 失败自动回退编号文本；文本上限 1900 UTF-8 字节并从尾部裁剪；无 Key 且 `wantsModel` 且未超预算给一次 Key 提示（7 天冷却）；用户 Key 解析失败给失败提示（24h 冷却） |
| 任何异常 | 返回固定 `ERROR_REPLY`；发送失败只记日志，不抛出、不递归 |

<a id="flow-association"></a>
### 6. 机会（联想推荐）

代码：`src/agent/association.ts`、`src/agent/attention.ts`、`src/agent/association-cache.ts`、`src/agent/association-archive.ts`、`src/agent/association-command.ts`、`src/wecom/opportunity.ts`、`src/panel/opportunity-shuffle.ts`

```mermaid
flowchart TD
  A["企微「机会」/「下一步」等"] --> B["handleAssociation：buildAssociations(limit 3)"]
  B -->|"抛错"| FB["返回 false → 旧机会池 handleOpportunities"]
  B --> C{"无 extraThemes 且无 exclude？"}
  C -->|"是"| D{"association cache 命中？<br/>user × 北京日"}
  D -->|"是"| E["返回缓存前 limit 条"]
  D -->|"否"| F
  C -->|"否"| F["加载 attention + 订阅（无 extra 时）<br/>attention 读失败 → 抛错降级旧池"]
  F --> G["生成 themes：attention 仓名拆词 + 保存的方向（无 extra 时）+ extraThemes<br/>过滤长度<3 / 停用词 / 权重 2；无 themes → []"]
  G --> H["候选 SQL：repos 表 full_name/description ILIKE 主题（不按 star 预截断）"]
  H --> I["逐条过滤：attention 已看/已收藏、exclude、跨天归档已展示<br/>主题未命中、被屏蔽语言 → 跳过"]
  I --> J["打分：theme.weight × starFactor + clamp(tasteWeight, ±3)<br/>star >200k → 0.7；<1k → 0.85；否则 1"]
  J --> K["共现扩展：attention 种子同日同榜邻近仓 score=0.6<br/>排除已见/已候选/跨天展示"]
  K --> L["按 score 降序；空 → []"]
  L --> M{"skipLlm 或 ranked.length ≤ limit<br/>或 top ≥ 第 limit+1 名 × 1.5？"}
  M -->|"是"| N["规则结果前 limit 条；补规则理由 + 中文摘要（缓存优先）"]
  M -->|"否"| O["取规则 Top20（描述截 60 字）交 LLM 语义重排<br/>输入另带看过仓库/用户画像/少看方向"]
  O -->|"LLM 失败/空"| N
  O -->|"有选择"| P["LLM 选择 + 用规则结果补足到 limit<br/>空槽走规则理由"]
  N --> Q["persist：无 extraThemes 且无 exclude 写当日 cache<br/>无 extraThemes 写 14 天归档"]
  P --> Q
  Q --> R{"结果为空？"}
  R -->|"是"| S["企微回关注方向追问并 setPending(interest)"]
  R -->|"否"| T["发「机会」news 卡片"]
  U["用户回答关注方向（pending interest）"] --> V["parseInterest；失败 → 换说法提示<br/>成功 → buildAssociations(extraThemes) → 推卡片"]
  W["H5 换一批"] --> X{"shuffle gate：冷却 2s、每天最多 3 次<br/>DB 读失败 fail-open"}
  X -->|"拒绝"| X1["429 / 限额提示"]
  X -->|"允许"| Y["读 14 天归档，全部 exclude；buildAssociations(skipLlm=true)<br/>空 → 不扣次数；成功 → takeShuffle 扣次数"]
```

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 入口降级 | `handleAssociation` 只有在**抛错**时返回 `false` 交给旧机会池；候选为空是正常结果，改为追问关注方向并设 `pending kind=interest` |
| 缓存 | 仅当无 extraThemes 且无 exclude 读取；key 为「用户 × 北京日」；坏值/过期/读失败当未命中；`换一批`使用 exclude，所以不吃缓存也不写当天缓存，但写入归档 |
| attention 与 themes | attention 由点击 + 收藏合成（`0.5^(天数/30)` 衰减，点击带会话增益；权重现场算不落库）；已看过/收藏过、exclude、非今日归档展示过的仓库排除；主题来自仓名拆词（长度≥3、去停用词）+ 已保存方向（权重 2）+ 显式回答方向 |
| 打分与共现 | 主题词对 `full_name`/`description` ILIKE 扫描全表（不按 star 预截断）；star 系数：>200k→0.7，<1k→0.85，其余 1；口味权重整体夹到 ±3；同现仓 score=0.6，matchedTheme=「共现」 |
| 语义重排门槛 | `skipLlm`、候选数 ≤ limit、或第一名分数 ≥ 第 `limit+1` 名 × 1.5 时直接规则结果；否则只把 Top20（描述截 60 字）交 LLM；LLM 失败/空返回自动退回规则结果；模型选不满时用规则结果补齐 |
| 摘要 | 最终条目补中文简介；`换一批` 的 `summaryChoice=none`，只读 180 天缓存，不等待模型往返 |
| 旧机会池 | 旧 `opportunity-pool` 仅作联想抛错兜底（读取最近 2 天、评分/配额/筛选逻辑保留）；不是正常流的主路径 |
| 换一批 | 面板 `shuffle` 先过 gate（2s 冷却、日 3 次，读失败 fail-open），读 14 天归档全部 exclude，`skipLlm=true`；空结果不扣次数；只有成功才 `takeShuffle` |
| H5 机会页 | 读 14 天归档（今日在前、历史在后，跨天按 fullName 去重取最新归档；今日块折叠头部 3 条）；顶部塔罗三张牌；成长卡与「我的塔罗」在「我的」页；无归档显示新手引导 + 热榜 3 条 |

<a id="flow-panel"></a>
### 7. H5 面板访问与新设备验证

代码：`api/panel.ts`、`api/join.ts`、`src/panel/access.ts`、`src/panel/session.ts`、`src/panel/approval.ts`、`src/panel/token.ts`

```mermaid
flowchart TD
  A["/api/panel 请求"] --> B{"方法 GET / POST？"}
  B -->|"否"| B1["405"]
  B -->|"是"| C["设置安全头：XFO DENY / CSP frame-ancestors none<br/>private no-store / no-referrer；解析语言"]
  C --> D{"view=og-pixel 或 view=go？"}
  D -->|"是"| D1["公开分支：签名校验 → 头像像素化/回退 identicon/透明 PNG<br/>或验签后 302 github.com，异步记点击；失败各自回退"]
  D -->|"否"| E{"面板 token 验签/过期/版本？"}
  E -->|"无效"| E1["302 /api/join?from=panel（推广页）"]
  E -->|"有效"| F["view=approval-status 先于版本检查<br/>无 cookie → none；读状态 → pending/approved/denied/expired<br/>DB 错 → 503"]
  F --> G{"getPanelVersion 与 token.v 相等？"}
  G -->|"否"| E1
  G -->|"是"| H["checkPanelAccess：<br/>1 已绑定此设备（token binding 含 sidHash）→ allow<br/>2 设备 90 天内已确认 → 绑定本 token（最多 8 台）→ allow 或 full<br/>3 非导航请求 → promo（不发任何消息）<br/>4 导航请求 → waiting"]
  H -->|"allow / full / promo / unavailable"| H1["allow 下发 90 天 session Cookie<br/>full → 409 设备满；promo → 推广页；unavailable → 503"]
  H -->|"waiting"| I["302 /api/join?t=token"]
  I --> J{"GET 且无 verify=1？"}
  J -->|"是"| J1["公开 Join 页 + 主人专属验证入口<br/>private no-store；不发验证码"]
  J -->|"否：verify=1 或 POST"| K["handleVerify：校验 token + version；无效/版本过期回落普通 Join 页"]
  K --> L{"动作"}
  L -->|"GET verify=1"| L1["只渲染验证页并读本机状态<br/>已 approved → allowDevice；绝不自动发码"]
  L -->|"POST action=resend"| L2{"60s 节流内？"}
  L2 -->|"是"| L3["提示等待，不发消息"]
  L2 -->|"否"| L4["beginApproval：已有 approved/denied/waiting → 按状态<br/>否则生成 6 位码、写 pending(3 分钟) + latest<br/>发送企微验证码；发送失败 cancelApproval"]
  L -->|"POST 默认输入 6 位码"| M{"有 pulse_pending Cookie<br/>且输入为 6 位数字？"}
  M -->|"否"| M1["格式/会话过期提示"]
  M -->|"是"| M2["verifyApprovalCode：错一次 attempts+1<br/>满 5 次作废 pending+code；正确 → approved"]
  M2 -->|"approved"| N["allowDevice：<br/>addPanelBinding 最多 8 台；rememberPanelDevice 90 天<br/>下发 pulse_panel Cookie；302 /api/panel?t=token"]
  M2 -->|"wrong / too_many / denied / expired"| M3["验证页提示剩余次数或重新获取"]
  K -->|"异常"| O["POST → 503 页面；GET → 继续尝试回落 Join 页"]
```

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 面板 token | 7 天 TTL，HMAC 验签；payload 含 userid/过期/版本；版本 `getPanelVersion(userid)` 不匹配 → 重定向推广页（重置链接可即时作废旧链接） |
| 设备准入 | 已绑定此 token 的设备直接放行；90 天内已确认的设备自动绑新 token（每 token 最多 8 台），满 8 台 → 409；非导航请求（`sec-fetch-mode != navigate` 且不满足 UA+Accept）→ promo，不渲染也不发消息；DB 异常 → 503（fail-closed） |
| 新设备首次打开 | `waiting` 302 到 `/api/join?t=…`；有有效 token 的 Join GET 显示公开加入页 + 「我是链接主人，验证这台设备」入口，响应头 `private, no-store` + `no-referrer`；不发验证码 |
| 验证码 | 仅 GET `verify=1` 展示验证页；只有 POST `action=resend` 才发送企微 6 位码；同一用户 60s 节流；pending 3 分钟；同一条 pending 最多输错 5 次；验证码与 tokenHash+sidHash 绑定，换设备输入无效 |
| 设备绑定成功 | `addPanelBinding` 最多 8 台；`rememberPanelDevice` 90 天；写 `pulse_panel` HttpOnly/Secure/SameSite=Lax Cookie（Path=/api/panel，90 天）；302 回面板 |
| 面板页面与历史路径 | 旧 view 的 GET 301 到 mobile 对应 Tab（overview/opportunities→opportunity，history→trending，favorites→favorites，memory/settings/tracking/checkup→account）；未知 Tab 回 opportunity |
| 页面数据兜底 | 热榜：当日快照缺失则向前找最多 2 天快照并标注日期，仍无 → 空态；观察/本周值得读只读缓存，读失败隐藏不报错；机会页归档/塔罗读取失败降级为空或新手引导；收藏与星标见下节 |

<a id="flow-favorites"></a>
### 8. 收藏与星标兜底

代码：`src/panel/mobile-data.ts`、`src/panel/mobile-view.ts`、`api/panel.ts`、`src/github/stars.ts`、`src/github/oauth.ts`、`src/github/token.ts`、`api/oauth-github.ts`

```mermaid
flowchart TD
  A["打开面板「收藏」Tab"] --> B["mobileFavorites：favorites leftJoin repos<br/>按 lower(fullName) 匹配、按时间倒序、每页 20"]
  B --> C["先用本地兜底：当日快照中文简介 → repo-zh → repos 行<br/>stars = 行 stars ?? 快照 stars ?? 0"]
  C --> D{"loadBindingAuth"}
  D -->|"unbound / expired"| D1["生成绑定链接（returnPath=当前收藏页）<br/>空态：提示先绑定；非空态：顶部 bind-note + 重新绑定按钮"]
  D -->|"ok"| D2["userToken 可用<br/>（到期前 5 分钟自动用 refresh_token 续期并条件写回）"]
  D1 --> E
  D2 --> E["needStars = 本页 stars ≤ 0 的条目"]
  E --> F{"needStars 为空？"}
  F -->|"是"| K
  F -->|"否"| G["backfillFavoriteMeta：最多前 20 个仓库"]
  G --> H{"有 userToken 或运营方 GITHUB_TOKEN？"}
  H -->|"否"| I["GraphQL 跳过 → REST 匿名补拉"]
  H -->|"是"| J["一次 GraphQL 查询（2.5s）：优先用户 token，否则运营方 token"]
  J -->|"401/403"| J1["标记 rejected，REST 候选 = 运营方 token（不同）+ 匿名"]
  J -->|"其他非 2xx / 异常"| J2["标记 needRest，REST 候选 = 原 token + 运营方 + 匿名"]
  J -->|"200"| J3["解析 nameWithOwner/description/stars/language/url<br/>写入内存结果并记待 upsert"]
  J1 --> I
  J2 --> I
  I --> J4["REST 并发 4、每仓 2.5s：<br/>401/403 → 换下一个候选；404/其他失败 → 停；成功 → 解析并记待 upsert"]
  J3 --> K
  J4 --> K["合并元数据：stars 仅补 stars≤0；写回 repos 行"]
  K --> L["仍 stars≤0 的最多 6 条<br/>waitUntil ensureRepoMeta（已有 description 直接跳过；token 顺序 用户→运营方→匿名）"]
  L --> M["渲染：showZeroStars 仅当 backfill 明确返回该仓 meta<br/>否则不把未知星数显示成 0"]
```

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 收藏页读库失败 | `mobileFavorites` 返回空页（total 0，page 1，pages 1），不抛错 |
| 绑定状态 | `loadBindingAuth` 经 `resolveGithubToken` 区分 unbound / expired / ok：v2 信封距过期 ≤5 分钟主动 refresh 并条件写回；刷新失败但 access token 仍有效则继续用旧 token；并发刷新按旧密文条件 UPDATE 抢占，落空则重读胜者密文；历史裸 token 密文按 legacy 兼容；空态和过期都在页面给出可点击的绑定链接；解密/刷新失败不回显密文 |
| GraphQL 补星 | 最多前 20 个；优先用户 token，其次运营方 `GITHUB_TOKEN`；超时 2.5s；401/403 → 跳过被拒 token，改试运营方（若不同）+ 匿名；其他失败/异常 → 退回 REST |
| REST 补星 | 并发 4；token 顺序按失败类型构造，遇 401/403 换下一个候选，404/其他非 2xx 停止；单仓超时 2.5s；成功解析写入 `repos`，失败保留已得部分 |
| 收藏/取消 API | `favorite`/`unfavorite` 要求 `owner/repo` 合法；unbound/expired → 400 + `needBind` + 授权 URL（回当前 Tab）；同仓库 10s 冷却；已同步收藏直接 200 不发外部请求；`favoriteRepo` 先落本地再 star GitHub：`auth_failed` 本地保留 + 200 成功文案 + 绑定入口，`sync_failed` 本地保留 + 提示；`unfavorite` 失败/auth_failed 均为 400，`auth_failed` 附绑定入口；成功返回剩余数与页数（统计失败可空） |
| OAuth 绑定 | 「绑定」生成 10 分钟 state（16 字节随机 nonce，存 `oauth_state_<nonce>`；仅接受同站 returnPath）→ GitHub 授权（scope 仅 `public_repo`）；回调缺参/state 无效过期 → 400 且零写入；首次回调以 `status is null + 未过期` 条件 UPDATE 原子抢占为 `processing`，重复/并发回调不会二次 exchange：已完成（30 分钟完成标记）直接回成功页，处理中则轮询完成标记，超时 409；exchange 失败、订阅者不存在或写库失败释放抢占回无状态（保留原 state 过期时间），错误分支 `console.warn` 实际 message 但不打印 code/token/state；成功写 `githubTokenEnc`（AES-256-GCM 加密的 v2 JSON 信封：access/refresh token + 过期时间）与 `githubLogin`，再写完成标记，并尝试导入最多 100 个已 star 仓库（导入失败不影响绑定） |
| 星数显示 | 收藏行缺失 `repos` 元数据时按「快照中文简介 → repo-zh → repos 行」回退；GraphQL/REST 补到才显示明确 0★（`showZeroStars`），拿不到不乱显示 0；剩余 ≤6 条异步 `ensureRepoMeta` 再补一次 |

<a id="flow-email"></a>
### 9. 邮箱：订阅、确认、推送、退订

代码：`api/subscribe.ts`、`api/email-confirm.ts`、`api/email-settings.ts`、`api/email-unsubscribe.ts`、`src/email/push.ts`、`src/email/send.ts`、`src/email/preferences.ts`

**9.1 订阅与确认**

```mermaid
flowchart TD
  A["GET /api/subscribe"] --> A1["订阅表单"]
  A1 --> B["POST email"]
  B --> C{"emailConfigured？<br/>RESEND_API_KEY + EMAIL_FROM"}
  C -->|"否"| C1["503 暂未开放"]
  C -->|"是"| D{"邮箱格式合法？"}
  D -->|"否"| D1["400"]
  D -->|"是"| E{"同邮箱 10 分钟冷却内？"}
  E -->|"是"| E1["中性 200 页面，不发信"]
  E -->|"否"| F{"当日确认信配额（50）满？"}
  F -->|"是"| F1["429"]
  F -->|"否"| G{"已有记录状态"}
  G -->|"confirmed + active"| G1["发管理信（设置 + 退订链接）"]
  G -->|"confirmed + inactive"| G2["换新 confirmToken，发恢复确认信（48h）"]
  G -->|"新邮箱 / 未确认"| G3["插入或更新 confirmToken + confirmSentAt，发确认信（48h）"]
  G1 --> H["invalidateDueState；中性 200"]
  G2 --> H
  G3 --> H
  G1 -.->|"发送失败"| I["回滚 confirmToken/confirmSentAt；释放配额；502"]
  G2 -.-> I
  G3 -.-> I
  J["GET /api/email-confirm?t=token"] --> K{"token 存在、未用过且 confirmSentAt 在 48h 内？"}
  K -->|"否"| K1["404 无效/已用 或 400 过期"]
  K -->|"是"| L["原子 UPDATE confirmed=true + active=true + confirmToken=null<br/>返回行数为 0 → 404"]
  L --> M["invalidateDueState；尝试立即发一封当日简报<br/>（有快照且选择非空才发；失败只记录）"]
  M --> N["成功则把 lastSentAt 设为北京今日 0 点"]
```

**9.2 邮箱推送 `pushEmailDigests` 与设置/退订**

```mermaid
flowchart TD
  P0["cron due 时调用 pushEmailDigests"] --> P1{"emailConfigured？"}
  P1 -->|"否"| P2["返回 0/0/0"]
  P1 -->|"是"| P3["取 active + confirmed 邮箱订阅者"]
  P3 --> P4{"当前北京时间在 09:00–18:00 外？"}
  P4 -->|"是"| P5["整轮 skip，全部跳过"]
  P4 -->|"否"| P6{"snapshot 可用？<br/>由调用方传入或 getDailySnapshot"}
  P6 -->|"否"| P5
  P6 -->|"是"| P7["dailyCap 300；runCap 50；逐行处理"]
  P7 --> P8{"剩余日配额或本轮配额 ≤0？"}
  P8 -->|"是"| P9["skip 本轮余下"]
  P8 -->|"否"| P10["偏好：pushTime（09:00–17:00 整点）<br/>intervalDays（1/2/3/7）"]
  P10 --> P11{"now ≥ pushTime 且日历日 eligible？"}
  P11 -->|"否"| P9
  P11 -->|"是"| P12{"原子 claim（active 且 confirmed 且到期）成功？"}
  P12 -->|"否"| P9
  P12 -->|"是"| P13["读该邮箱推送历史；按 selectEntriesForPreferences 选<br/>去重过滤 fresh"]
  P13 --> P14{"fresh 为空？"}
  P14 -->|"是"| P15["不带去重再选一次（宁可重复也别空）"]
  P14 -->|"否"| P16
  P15 --> P16{"items 仍为空？"}
  P16 -->|"是"| P17["rollbackClaim（failed=false）；skipped"]
  P16 -->|"否"| P18["renderDigestEmail + sendEmail（Resend）<br/>List-Unsubscribe + One-Click 头"]
  P18 --> P19{"发送成功？"}
  P19 -->|"是"| P20["sent+1；recordEmailPush；bumpDailySent；重置连续失败"]
  P19 -->|"否 / 异常"| P21["failed+1；rollbackClaim（failed=true）<br/>连续失败+1；满 5 次 active=false；恢复 lastSentAt"]
  P20 --> P22["gap 250ms 后下一位"]
  P21 --> P22
  P9 --> P22
  P22 --> P7
  Q["/api/email-settings?t=unsubToken"] --> Q1["GET/POST 校验 token；更新偏好；invalidateDueState"]
  R["/api/email-unsubscribe?t=unsubToken"] --> R1["GET：active → 确认页；inactive → 完成页<br/>POST：active=false + invalidateDueState；RFC8058 一次点击即使 token 未知也回 200"]
```

| 条件 / 阈值 | 行为与兜底 |
| --- | --- |
| 订阅入口 | 同邮箱 10 分钟冷却；每日最多 50 封确认/管理信；成功或失败都返回中性页面，避免暴露邮箱是否存在；发送失败回滚 token 与配额并 502；邮件配置缺失 → 503 |
| 确认链接 | 48 小时有效；`confirm` 使用条件 UPDATE 防止并发重复确认；确认后尝试立即发一封今日简报，简报发送失败不影响确认成功；`confirmed+inactive` 的用户重新订阅走「恢复确认信」 |
| 推送总闸 | 非 `emailConfigured` 直接返回；只取 `active+confirmed`；北京时间 09:00–18:00 之外整轮跳过；**snapshot 为空时整轮跳过（邮箱没有企微的逐人旧构建回退）**；日上限 300、单轮最多 50、每封间隔 250ms |
| 邮箱个性化 | 偏好：pushTime 09:00–17:00 整点（发送窗口 09:00–18:00）、intervalDays 1/2/3/7、digestCount 5/10/15/20（默认 15）、languages/keywords/topics；只走共享选择层 + 7 天推送历史去重；如果全部被去重 → **去掉去重再选一次**；仍空 → 回滚 claim 跳过；不走企微的增长/收藏/屏蔽口味硬过滤 |
| 发送与失败 | `sendEmail` 对网络错误与 5xx/429 重试一次（250ms）；发送成功后记推送历史、日计数、重置连续失败（三者各自吞掉写失败）；发送前/发送中的异常回滚 claim、累加连续失败，满 5 次自动 `active=false`（恢复旧 `lastSentAt`） |
| 设置与退订 | 设置页只接受白名单值；非法字段 400；退订 GET active 显示确认页、inactive 直接完成页；POST 幂等 `active=false` 并失效 due 缓存；RFC 8058 one-click POST 即使 token 未知也返回 200 |
| 邮件视觉/链接 | 邮件为像素风内联 HTML；含设置、退订、加入链接；默认 `PUBLIC_BASE_URL` 解析失败时用请求 host 兜底；偏好中的旧 `weeklyOpportunities` 仅兼容存量数据，不再附机会卡片 |

<a id="edge-notes"></a>
## 读图时值得检查的边界（现行为）

下面这些是代码里**真实存在、容易被误以为已处理**的分支，适合作为下一轮补漏清单：

- **企微与邮箱的筛选口径不同**：邮箱只做共享选择层 + 7 天去重，不套用企微的增长门槛（新或 Δ≥100）、已收藏/已 star 排除、屏蔽语言；且邮箱全部被去重时退回「未去重选择」，企微则可能静默或用 quiet note。
- **claim 保留**：企微 `entries` 为空（不论静默还是 ≥3 天 quiet note）不回滚 `last_digest_at`；只有抛异常/发送失败才回滚。函数被执行环境硬杀时 claim 也无法回滚，要等下一个间隔。
- **快照构建锁是 fail-open**：抢锁 DB 异常、等锁 90s 超时都会自建；可能重复烧模型；`items` 为空不写缓存，因此下一次请求会重新试图构建。
- **方向过滤不会导致空简报**：`selectEntriesForPreferences` 一个方向都没命中时退回原列表；关键词只改变排序，不删条目。
- **`今日观察` 是 fail-closed**：历史读取失败直接返回（不生成、不写缓存）；cron 处理已用时 ≥30s 会跳过；仓库/主题候选还要求 `historyDepth ≥2`，多源要求源历史深度 ≥2；模型空、校验 <2 行或消息 >800B 不发送；面板只读归档，不会触发生成。
- **联想「空」不是异常**：候选为空会给关注方向追问并等 `pending interest`；只有 `buildAssociations` 抛错才回到旧机会池。显式回答的方向不会写归档；`换一批` 不写当天缓存但会写归档。
- **面板新设备**：GET 验证页绝不自动发码；非导航请求直接 promo；验证码与 `tokenHash + sidHash` 绑定，换设备输入同一码无效；同一 pending 5 次错满作废，60s 重发节流，3 分钟过期。
- **收藏星数**：未知星数与真实 0★ 分开（`showZeroStars` 仅当补拉确实返回 meta）；GraphQL 被 401/403 拒绝后不会再用同一坏 token 打 REST，而是运营方 token 再匿名；`ensureRepoMeta` 只在 description 为空时拉取。
- **邮箱快照缺失是整轮跳过**：`pushEmailDigests` 没有企微的逐人 `buildDigestWithEntries` 回退；当日快照为 null 时所有邮箱订阅者本轮都 skipped，等下一次能构建快照的 tick。
- **用户 Key 的全局解析缓存**：无 Key 的用户直接 `fallbackParse` 且不读共享 `parse:v1` 缓存；有 Key 才读写缓存；超额（默认 50 次/日）后同样退回规则路径，仅当天首次发提示。
- **`REPO_SUMMARY_MODE=off` 不是零模型**：短/长简介与适合关闭，但每日 Abstract 仍调用一次运营方模型；缓存值仍可读。
- **GitHub 绑定与续期**：重复点击同一回调链接在 30 分钟完成标记内直接回成功页；并发的重复回调等待完成标记（约 10×150ms，超时 409），不重复 exchange。refresh 提前 5 分钟，条件 UPDATE 以旧密文相等为抢占条件，落空后重读新密文用胜者 token；刷新失败但 access token 未过期仍可用，过期才提示重新绑定；状态释放只在 `processing` 时生效。
- **历史 GitHub 绑定**：升级前的裸 token 密文按 legacy 只读兼容，没有 refresh 凭据，access token 过期（GitHub OAuth App 开启 Token expiration 后 8 小时）或 401 后仍需用户重新发「绑定」；新绑定才会写 v2 信封。
- **repos.topics 冲突更新**：`repos.topics` 是 `jsonb`，导入 star 与面板补元数据都使用 `jsonb_array_length`（不是 `cardinality`）。

<a id="config"></a>
## 配置

### 两种 GitHub token

| 用途 | 谁提供 | 配置位置 | 说明 |
| --- | --- | --- | --- |
| 服务端补全 topics / 公共 API（`src/github/run-enrich.ts`、`src/github/enrich.ts`、追踪基线等） | 部署方 | Vercel/Actions 的 `GITHUB_TOKEN`（可选） | 只影响 GitHub API 限额；不配也能运行（Actions 内可能回退自动注入的令牌）；也用于缺用户 token 时的收藏元数据补拉兜底 |
| 终端用户收藏同步 star | 用户自己，无需手填 token | 无环境变量：`绑定` → GitHub OAuth（scope 仅 `public_repo`） | 回调后以 AES-256-GCM 加密的是 v2 JSON 信封（access/refresh token + 到期时间）存入 `subscribers.github_token_enc`；access token 距过期 ≤5 分钟自动用 refresh_token 续期并条件写回；用于读/改 star、浏览收藏、工具调用兜底；历史裸 token 密文仍兼容；换 `TOKEN_ENCRYPT_KEY` 会让旧密文全部失效，需要重新绑定 |

用户不应把自己的 token 贴进聊天窗口。GitHub OAuth 回调幂等（原子抢占 + 30 分钟完成标记）、token 自动续期、state 过期/失败处理与关闭 Token expiration 的兼容性见 [docs/deploy.md](docs/deploy.md) 与 `src/github/token.ts`。

### 大模型

- **运营方模型**用于每日快照、观察、联想重排、每周复盘等后台任务；生效链优先取库里管理员切换的链（`llm:chain:v1`，最多 5 档），否则 `LLM_PROFILE` 显式链，否则默认免费链（只保留已配 Key 的免费套餐：`zhipu-flash → zhipu-lite`（`ZHIPU_API_KEY`，模型 `glm-4.7-flash` / `glm-4.5-flash`）与 `openrouter-nemotron-super → openrouter-nemotron-nano`（`OPENROUTER_API_KEY`））。链为空时回落旧 `LLM_PROVIDER/LLM_MODEL/LLM_API_KEY` 单模型路径；链内失败逐个换下一档。管理员切换前先发一条 1-token 试连，失败不落库、保留旧链。
- **用户互动模型**用用户自己的 Key（`设置模型`，AES-256-GCM 存库）；没配 Key 时零模型调用，仅规则解析 + 搜索；每日互动上限默认 50 次（1–500 可调），超限当天只提示一次。
- 没有用户 Key 时，普通搜索走 `fallbackParse`；有 Key 才读写共享解析缓存 `parse:v1`；工具循环只有用户 Key 才运行（最多 3 步、15s）。
- 切换服务商/模型后看日志 `[llm] provider=… model=… input_tokens=… output_tokens=…`；失败的诊断写入 `kv_cache` 的 `llm:last-error`（6 小时 TTL，敏感串脱敏）。
- `REPO_SUMMARY_MODE=off` 关闭短简介、长简介与「适合」的模型生成（已缓存仍可读；Abstract 仍会调用）。

```bash
LLM_PROVIDER=zhipu          # 或使用 LLM_PROFILE 直接选套餐链
LLM_API_KEY=...
LLM_MODEL=glm-4.7-flash
# LLM_PROFILE 可写套餐链（最多 5 档），例如：
# LLM_PROFILE=zhipu-flash,deepseek-chat,anthropic-sonnet
# 内置套餐见 src/agent/llm-profiles.ts（如 zhipu-flash=glm-4.7-flash、
# zhipu-lite=glm-4.5-flash、openrouter-nemotron-super/nano、
# deepseek-chat=deepseek-flash、vercel=deepseek/deepseek-v4.1-flash、anthropic-sonnet=claude-sonnet-4-6）
# 免费默认链：ZHIPU_API_KEY -> zhipu-flash/zhipu-lite
# 有 OPENROUTER_API_KEY 时在末尾追加两个 OpenRouter 免费备用档
```

支持的内置 `LLM_PROVIDER`（15 个，含 `custom`）：

| LLM_PROVIDER | 协议 / 内置 endpoint（`LLM_BASE_URL` 均可覆盖） |
| --- | --- |
| `anthropic` | Anthropic SDK（默认官方） |
| `openai` | OpenAI 兼容 `.chatModel()`（默认 `https://api.openai.com/v1`） |
| `deepseek` | OpenAI 兼容 `.chatModel()`（默认 `https://api.deepseek.com`） |
| `ali` | OpenAI 兼容 `.chatModel()`（默认国际端点 `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`，大陆账号用 `LLM_BASE_URL` 指到同区域） |
| `mimo` | Anthropic 兼容 `https://api.xiaomimimo.com/anthropic` |
| `vercel` | OpenAI 兼容 `https://ai-gateway.vercel.sh/v1`（Vercel AI Gateway / Token Pass） |
| `zhipu` | `https://open.bigmodel.cn/api/paas/v4` |
| `moonshot` | `https://api.moonshot.cn/v1` |
| `doubao` | `https://ark.cn-beijing.volces.com/api/v3` |
| `siliconflow` | `https://api.siliconflow.cn/v1` |
| `openrouter` | `https://openrouter.ai/api/v1` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `ollama` | `http://localhost:11434/v1` |
| `opencode` | OpenAI 兼容 `https://opencode.ai/inference/go/openai/v1`（附带 `x-opencode-session` 头） |
| `custom` | 无内置，必须配 `LLM_BASE_URL`（OpenAI 兼容） |

提供商名不区分大小写、首尾空格会裁掉；`LLM_BASE_URL` 会覆盖内置 endpoint（`custom` 必填）。旧 `LLM_PROVIDER` 路径现在只是 `LEGACY_PROVIDERS` 表拼出的「合成套餐」：除 `anthropic`/`mimo` 走 Anthropic SDK 外，其余全部走 `@ai-sdk/openai-compatible` 的 `.chatModel()`，与套餐链共用同一个 `buildProfileModel` 适配器；套餐表里的 `aliases` / `headers` / `keyEnvs`（直接读环境变量，不用改 `config.ts`）也都是数据。`vercel` 走 Vercel AI Gateway 的 Key（`AI_GATEWAY_API_KEY`，vck_ 开头；Token Pass 套餐的 featured 模型如 `deepseek/deepseek-v4.1-flash` 按官网价扣订阅额度；该网关只支持 chat/completions，代码固定用 `.chatModel()`）。

### 其他环境变量与部署

完整环境变量、Neon、Resend、Cloudflare Worker、Vercel Cron 与域名步骤见 [docs/deploy.md](docs/deploy.md)。本仓库不提交 `.env*` 与任何密钥；Cloudflare Worker 主触发每 30 分钟调用 `/api/cron-push-digest`（Bearer `CRON_SECRET`），`vercel.json` 里另保留 09:00/10:00 两个 Vercel Cron。

<a id="dev"></a>
## 观测、评测与开发

### 观测

两个只读端点，鉴权复用 `CRON_SECRET`（`?secret=` 或 `Authorization: Bearer`）：

- `GET /api/trace`：每条消息走了哪条路径、耗时与工具步骤；写 `agent_runs`，迁移缺失/写失败时回退 `kv_cache`（7 天 TTL）。
- `GET /api/metrics?days=7`：消息量、成功率、p50/p95、路由分布、解析来源、独立用户与工具错误率；`&format=html` 是可手机查看的页面。
- 工具调用另写 `tool_calls`（只存工具名、参数哈希、状态与耗时）；指标和 trace 不在业务读路径上，写失败只记日志。

### 评测门禁

`evals/golden/` 的 122 条金标（路由 80、解析 34、工具 7、答案 1）直接复用生产函数，不维护第二套实现：

- `npm run eval:ci`：离线确定性指标（路由/工具/groundedness 1.0、规则误判 0、解析 ≥0.95、回归 0），任一不达标退出非 0；CI 无 secrets、不联网、不调模型。
- `npm run eval:llm`：本地模型主观评分，不进入 CI。
- 改动 `parse-query.ts` 的诱导 prompt 时必须 bump `parse:v1` 缓存前缀；细节见 [docs/evals.md](docs/evals.md)。

### 目录速览

```text
api/                  12 个 Vercel 函数（面板、企微回调、cron、join、subscribe/email、oauth、metrics、trace）
src/agent/            路由之外的核心：digest、digest-snapshot、parse-query、search、llm、association、tools…
src/wecom/            企微回调解密、router、onboarding、reply、命令与卡片
src/panel/            H5 面板访问控制、会话、审批、mobile 数据/视图、像素渲染
src/email/            Resend 发送、偏好、渲染、推送
src/github/           GitHub API / OAuth / stars / enrich
src/sources/          HF / GitHub Search / HN / Lobsters 多源
src/opportunities/    旧机会池（联想错误时兜底）
src/scraper/          GitHub Trending 抓取
src/observability     trace / metrics / tool call 埋点
evals/                金标与确定性评测
tests/                Vitest 单测（含故障/降级与边界）
docs/                 deploy / evals / ADR（12 篇设计取舍）
```

### 文档与 ADR

- 部署与集成：[docs/deploy.md](docs/deploy.md)
- 项目介绍 PPT：[Pulse-Intro.pptx](Pulse-Intro.pptx)（12 页，含演讲备注）
- 评测说明：[docs/evals.md](docs/evals.md)
- 设计取舍（12 篇 ADR）：[docs/adr/README.md](docs/adr/README.md)；重点可先看 [0012 attention 驱动的联想推荐](docs/adr/0012-attention-driven-association.md)（完整编号见 ADR 目录）
- 线上静态图（由脚本生成）：`npm run docs:architecture`，产物在 `docs/assets/architecture.svg` 与 `docs/assets/architecture.png`

---

<p align="center"><sub>基于企业微信、Neon、Vercel 与开源模型生态构建。 ⭐ 如果 Pulse 对你有用，欢迎 Star。</sub></p>
