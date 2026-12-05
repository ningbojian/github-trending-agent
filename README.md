<!-- profile-agent:readme:start -->
🇨🇳 [中文](README.md) · 🇺🇸 [English](README.en.md)
基于企业微信自建应用实现对话式 GitHub Trending 检索 Agent：GitHub Actions 每日抓取热榜并调用 GitHub 官方 API 补全 topics 标签，聊天窗口内支持自然语言检索、收藏与取消收藏（同步 star 到 GitHub 账号），以及用聊天指令管理长期记忆。

- **每日热榜抓取、补全与定时兜底**：`.github/workflows/daily.yml` 每天 UTC 00:30（北京时间 08:30）跑 `src/scraper/run-scraper.ts` 抓取 Trending 页面入库，随后 `src/github/run-enrich.ts` 调 GitHub 官方 API 补全 topics 标签（**先入库、后补全**）；推送侧主触发器是 Cloudflare Worker 的 Cron Trigger（每 30 分钟一轮，:03 / :33），Vercel Cron 每天北京时间 09:00 与 10:00 再准点兜底——GitHub Actions 的定时触发实测会整段漏跑，因此不依赖 Actions，其余时间由 30 分钟一轮的 tick 与自愈机制覆盖。
- **双模式交互、规则前置、查询解析缓存与今日简报**：被动定时推送 top10 简报（LLM 故障时降级为纯模板，仓库列表始终送达）；主动发送自然语言（如「本周 rust 的 ai 项目」）由 `src/agent/parse-query.ts` 解析查询条件进行多维度过滤；路由先用 `src/wecom/route-decision.ts` 与 `src/agent/intent.ts` 做零模型判定，只有「深挖 owner/repo」「这个项目靠不靠谱」等才进入工具循环（最多 3 步）；`src/agent/query-cache.ts` 对解析结果做 30 天缓存，key 带 `parse:v1:` 版本前缀，命中时不调用模型，过期、坏值或读库失败均按未命中处理；聊天中的「今日简报」复用 `pushDigests` 的统一推送与预算逻辑，未订阅先提示订阅、已退订提示恢复方式、今天已发则告知时间且不重复发送。
- **OAuth 收藏同步、最近检索缓存、长期记忆与每周复盘**：`src/github/oauth.ts` 完成 GitHub 授权（scope 仅 public_repo）后，可在聊天中「收藏 N / 取消收藏 N」，自动同步 star 到用户账号，并支持「我的收藏」列表；`src/agent/recent-results.ts` 抽出最近一次检索缓存，供「收藏 N」与「感兴趣/不感兴趣」共用，并区分「没搜过」与「搜过但结果为空」；`src/wecom/memory.ts` 解析并回执「记住 / 忘掉 / 我的记忆」，支持「忘掉 全部」清空，记忆最多 20 条、每条 100 字（180 天 TTL），只影响措辞，不参与排序或是否推送，写入与查看都是 kv 操作，不消耗模型额度，没配 Key 的用户也能用；每周一复盘会重放本周推送、收藏与反馈，并在有明确口味信号时询问是否记住。
- **企业微信接入完整、双触达渠道与 Pulse 面板**：产品统一品牌名 **Pulse**。`src/wecom/crypto.ts` 实现回调加解密，`src/wecom/router.ts` 分发指令（搜索、收藏、绑定、订阅偏好、退订、帮助、记忆），`src/wecom/onboarding.ts` 首条消息自动开通订阅，回一句说明 + 一张可直接点开的面板卡（命令都收进「帮助」，不在第一屏罗列）；用户在个人微信里启用「企业微信插件」即可每天收简报并直接提问（无需安装企业微信 App）；`/api/join` 落地页提供企微加入引导 + 邮箱备用入口（Resend，双重确认、不截断、可退订），已换成浅色像素风（硬边框 + 像素图标 + 克制的淡入动效，刻意无呼吸按钮）。`api/panel.ts?view=mobile` 是 H5 移动版面板：浅色像素主题 + 四 Tab（机会/热榜/收藏/我的）。机会页顶部只有**一块**可折叠面板：今天还没领时是「接金币」小游戏（奖品由服务端锁定，接住第一个就解锁），领完在同一位置原地换成植物成长条——种子→双叶苗→开花→小树→结果大树五档，连续天数直接数 `opp-claim` 的历史记录，跨档时旧形态退场、新形态长出（果实掉地弹跳后滚出画面）；往下是按日期分组的机会时间流、「换一批」（10 分钟冷却、每天 3 次）与「往期简报」。新用户没有 attention 信号时，机会页先给「今天先做三件事」：选方向（写入 `preferences.topics`，成为联想引擎的默认主题）、看一个当日热榜、收藏同步 star。热榜页顶部是今日观察（社区今天在集中解决什么，2–3 条判断），往下是「本周值得读」（HN/Lobsters 近 7 天聚合 5 条外链，不进推送），再往下才是榜单与最近几期真正推给你的简报；收藏页每页 20 条；我的页把口味压成一行摘要 + 「看看 / 重置」，改推送设置只覆盖提交的字段。卡片配图取仓库主人头像的 24 格像素化（`view=og-pixel`，带 HMAC 签名防「任意仓库名都替你拉图」，输出 120px 保证每格是整数个物理像素）。推送标题按行为动态化：有行为的用户是「Pulse · 为你精选」，新用户是「Pulse · 今日 GitHub 热榜」。展示层省略 owner（同名时保留），链接/收藏/点击仍用完整名。
- **注意力画像与联想推荐（「机会」命令的新逻辑）**：企微 news 卡片的仓库链接改走 `/api/panel?view=go` 短链（HMAC 签名绑定 userid + repo、7 天有效、`github.com` 域名写死防开放重定向），302 后用 `waitUntil` 异步把点击写进 `repo_clicks`；只存 HMAC-SHA256 的 userid 哈希（64 位十六进制、不可逆），不存 IP，UA 只认 `MicroMessenger` / `wxwork` 以滤掉链接预览与安全扫描。`src/agent/attention.ts` 把点击与收藏合成画像，权重 `0.5^(天数/30)`（30 天半衰期、90 天仅剩 12.5%，权重现场算、不落库），并给看过的仓库打 `seen` 做曝光去重；`src/agent/association.ts` 据此找「相关且未知」的仓库——停用词过滤 + 全表扫描 + 大路货降权（**领域邻接：同解法、不同解法都可以，相关且对用户有新信息即可**），先按「用户 × 北京日」缓存结果（重复提问零成本），规则层分数明显领先时直接出、不调模型，否则只把规则层 Top-20（描述截 60 字）交给 LLM 挑选并附一句中文理由，模型失败自动降级为规则排序。「机会」已改为联想优先，**旧机会池代码完整保留、仅在报错时兜底**；**邮件不接入点击采集**。
- **数据与工程化**：Drizzle ORM + SQL 迁移（`drizzle/`，0008 起新增 `repo_clicks` 点击流水）管理用户、订阅、搜索结果、收藏与运行日志；请求级 trace 与工具调用流水落 `agent_runs` / `tool_calls`，`/api/metrics` 报出成功率、延迟分位、路由分布与 token 用量；`npm run db:cleanup`（每日 Actions）按 30 天清理运行日志、90 天清理点击流水；`evals/` 122 条金标 + CI 回归门禁，规则改坏会让流水线变红；`tests/` 覆盖解析、检索、回调、加解密、查询缓存、最近检索、长期记忆、今日简报、点击短链、注意力衰减、联想引擎、本周值得读、方向引导、成长档位、像素签名、换一批冷却、简报存根、邮件浅色皮肤、Vercel 配置与面板样式等核心逻辑的 Vitest 用例（含一条用真 sharp 跑渲图的用例，专门挡「像素化退化成平滑缩略图」这类回归）
<!-- profile-agent:readme:end -->

<p align="center">
  <img src="docs/assets/icon.svg" width="88" height="88" alt="GitHub 热榜 · 每日简报">
</p>

基于企业微信自建应用的对话式 GitHub Trending Agent。GitHub Actions 每日抓取热榜并调用 GitHub 官方 API 补全 topics 标签；支持被动定时简报与自然语言主动检索（规则前置 + LLM 解析，模型只在规则未命中时参与）。用户授权后可在聊天窗口收藏仓库并同步 Star；支持查看、取消收藏，以及长期背景记忆、每周复盘与工具调用。热榜之外还有一条「联想」链路：从你点开过、收藏过的仓库出发，找**相关且你还不知道**的项目，而不是再推一份榜单。

---

## 架构一览

**系统结构**——外部服务、12 个 Vercel 函数、`src/agent` 业务核心、通道适配、Neon 存储与调度/CI（`npm run docs:architecture` 可从代码重生成这张图）：

![系统结构：外部服务 → 入口层 → 业务核心 → 通道适配 → 存储与调度](docs/assets/architecture.png)

**运行逻辑**——每日推送、微信互动、H5 面板三条链路，以及只在用户自己的 Key 下运行的 Agent 循环：

![运行逻辑：每日推送 / 微信互动 / H5 面板三条链路与 Agent 循环](docs/assets/runtime-flow.png)

**数据流**——定时抓取 → 入库 → 当日快照（一天一轮模型）→ 企微与邮箱双通道：

![数据流：定时抓取 → 入库 → 当日快照（一天一轮模型）→ 企微与邮箱双通道](docs/assets/flow.svg)

一句话：**抓取和翻译只做一次，两个渠道共用同一份当日快照**——企微按 1900 字节截断（文本上限 2048 字节）、邮箱不截断，个性化只是在内存里按偏好挑不同的行，不额外调用模型。

## 使用说明（企业微信）

**这是什么**：GitHub Actions 每日抓取 GitHub Trending 并补全 topics 标签；企业微信里既能被动接收每日简报，也能主动用自然语言检索热榜；用户授权 GitHub 后可直接在聊天中收藏仓库并同步 star 到自己的账号，支持查看与取消收藏。

在企业微信（或微信中的「企业微信插件」）里向应用发送：

- **自然语言搜索**：「本周 rust 的 ai 项目」→ 返回编号列表，末尾提示按序号收藏
- **收藏 N / 取消收藏 N**：「收藏 N」按最近一次搜索列表的序号收藏，「取消收藏 N」按「我的收藏」列表的序号取消，均同步 GitHub star（需先「绑定」）
- **我的收藏**：查看已收藏的编号列表
- **机会 / 联想**：给出 2–3 个「相关且未知」的仓库，从你点开过、收藏过的方向出发——同解法、不同解法都可以，只要领域相关；不是更大更热门的大路货，看过/收藏过的也不会再推（见下文「注意力信号与联想推荐」）；还没攒够信号时会提示先点几条推送、收藏几个仓库
- **绑定**：回复 GitHub 授权链接（scope 仅 public_repo），浏览器完成授权即绑定
- **订阅偏好**：如「订阅 python,ai」；只发「订阅」时会追问一个关键词（5 分钟内回一个词即可）
- **退订**：停止每日简报（GitHub 绑定与收藏不受影响；再次发「订阅 python,ai」即可恢复）
- **长期记忆**：「记住 我是做 Agent 开发的」让回答更贴合你；「我的记忆」查看、「忘掉 <词>」删除、「忘掉 全部」清空（只影响措辞，不参与推不推送）
- **工具调用**：发「深挖 owner/repo」「这个项目靠不靠谱」时，模型可自己调用仓库详情、项目健康度等工具；普通搜索**不进工具链**——没配 key 时完全不调模型，配了也只做一次查询解析
- **帮助**：查看用法说明

**每周复盘**：每周一 10:00 后，给这周有推送/收藏/反馈的用户发一条「收到多少、收藏多少、下周多推/少推什么」；有明确口味信号时会问一句「要我记住吗」，回「对」写入记忆、回「不」跳过。零动静的账号不发。

**今日观察**：每天生成 2–3 条判断（说明「社区今天在集中解决什么」），写入当日归档（TTL 30 天），**不在微信里单独推送**——在面板「热榜」页顶部回看：今天还没生成就往前找最近一期，并在脚注标出日期，不冒充今天。面板只读缓存、不触发生成，否则「看一页」就变成一次模型调用。事实由 7 天 `trending_entries` 与多源（HF / GitHub 搜索）计算（新上榜、加速、连续在榜、主题变化、跨源首次收录），模型只负责把事实写成完整的一句话；数字与仓库名都做白名单校验。与过去 7 天的观察做签名/证据去重；**模型写不出判断、或没有真正的新主题时当天不生成**，宁可安静也不发数字堆叠。

**数据源**：GitHub Trending（主榜）+ Hugging Face 模型/Space + GitHub 近 7 天新仓库；Hacker News / Lobsters 每日入库，按近 7 天在榜天数与分数取 5 条，在面板「热榜」页与首屏以「本周值得读」露出（只做外链，不进推送、不进今日观察）。

**控制面板**：微信里发「我的面板」获取一条 7 天有效的 H5 链接，四个 Tab——

- **机会**：今天还没领时顶部是金币小游戏，领完同一位置换成成长条（连续天数 + 档位 + 进度）；新用户没有信号时先显示「今天先做三件事」——选方向、看一个、收藏（方向写进 `preferences.topics`，第二天的机会按它找）；往下按日期倒序堆机会卡，末尾是「换一批」与「往期简报」。每张机会卡都能点「感兴趣 / 不感兴趣」：空心 → 红实心 / 灰裂心，再点一次撤销（两个按钮互斥）；点「不感兴趣」后卡片当场收成一行，点「展开」可以再看，展开只是看一眼，不撤销反馈
- **热榜**：顶部是今日观察（2–3 条判断，说明社区今天在集中解决什么；今天还没生成就显示最近一期并标日期），接着是「本周值得读」（HN/Lobsters 近 7 天聚合 5 条外链，不进推送），中间是当日榜单，往下是最近几期真正推给你的简报（按人按天存根，和全局快照分开）
- **收藏**：每页 20 条，可直接取消收藏（同步 GitHub star）
- **我的**：推送时间/条数/间隔/关键词/语言、追踪仓库增删、订阅开关、口味一行摘要（「看看」原地展开、「重置」两下清空）、自己的 AI Key

写操作与聊天命令共用同一套服务层（`mergePreferences`、`tracking-service`、`favoriteRepo`）；长期记忆只在聊天里看和删（「我的记忆」「忘掉」），面板不提供入口——「我的」页曾经有这一块，现在整块去掉了。面板是低频工具，只在需要时打开，重置链接会让旧链接立即失效。

**每日简报**：GitHub Actions 每天 UTC 00:30（北京时间 08:30）抓取热榜；推送由 **Cloudflare Worker 的 Cron Trigger 每 30 分钟**（:03 / :33）调用 `api/cron-push-digest`（主触发器），Vercel Cron 每天 09:00 / 10:00 再准点兜底两次；GitHub Actions 的 `digest-hourly.yml` 已手动停用，只保留 `workflow_dispatch` 手动触发。按每位订阅者的推送时间（默认 09:00）与间隔（默认每天）发送 **news 卡片**（一条最多 8 篇：首篇 GitHub OG 大图，其余为文字卡片——多张图微信会逐张慢慢抓、还会失败，所以不发；标题为 `🔥/🆕 序号. owner/repo ★星标 (+增量)｜≤18 字短简介`，🔥 按周增长率给最快的 1–2 条）；news 发送失败会自动回退纯文本，绝不重复发送。卡片里的仓库链接统一走点击短链（见下节），点一下就记成一次 attention 信号；**邮件刻意不接入**。给应用发首条消息即自动开通订阅。整轮推送有 240 秒时间预算（函数上限 300 秒）：超预算后不再抢占新的订阅者，剩余留给下一次 tick。它保证的是「不会一边快超时一边继续领人」，**不覆盖**函数在发送中途被硬杀的情况——那种情况下 claim 无法回滚，该订阅者要等到下一个间隔。

## 注意力信号与联想推荐

「机会」命令不再是通用机会池——**机会不靠近用户的 attention，做出来的就只是噪音**。现在它从「你真正点开过、收藏过什么」出发，找的是**相关且你还不知道**的项目——同解法、不同解法都可以；不是更大更热门的大路货，也不是把你已经装过的东西再推一遍。

**点击采集（最短链）**：每日简报与搜索结果的 news 卡片链接不再直连 GitHub，而是走 `/api/panel?view=go&t=…&to=…` 短链：

- token 用 HMAC-SHA256 签发，payload 绑定 `userid + owner/repo`，7 天有效；校验时 URL 里的 `to` 必须与 token 内的 repo 完全一致，目标域名写死 `https://github.com/${repo}`，杜绝开放重定向与伪造点击；
- 验签通过立刻返回 302，写库交给 `waitUntil` 异步完成——采集不影响跳转速度，写失败也只记日志；
- `repo_clicks` 只存 `user_hash`（HMAC-SHA256，64 位十六进制、不可逆）、`repo`、`source`、`ua`、`created_at`，**不存 IP、不存原始 userid**；UA 只认 `MicroMessenger` / `wxwork`，链接预览与安全扫描不算真人点击；
- 无生产域名、无 userid（邮件、本地预览）时回退裸 GitHub 链接，卡片永远点得开；**邮件刻意不接入点击采集**——只订阅邮箱的是普通用户，微信里能交互的才是高级用户，不把两者混为一谈。

**注意力画像**：`src/agent/attention.ts` 把点击与收藏合并成一张按 repo 聚合的权重表。收藏是主动表达的静态牌子，点击是带「我已了解」信息的动态水流；权重按 `0.5^(天数/30)` 衰减——30 天前仍贡献 50%，90 天前只剩 12.5%（3 个半衰期），不硬切断。权重**现场计算、不落库**；`npm run db:cleanup` 每天删掉 90 天前的点击流水（`agent_runs` / `tool_calls` 是 30 天）。所有看过的仓库都带 `seen` 标记，用于曝光去重——精准推荐最容易推出「你正好已有的东西」，这一层就是防这个。

**联想引擎**：`src/agent/association.ts` 三层——① `src/agent/association-cache.ts` 按「用户 × 北京日」缓存结果，同一天重复提问零成本；② 规则层做停用词过滤、全表扫描（不按 star 截断，否则中长尾里「正好合适」的仓库永远进不了池）、>200k★ 大路货降权、排除 `seen`，分数明显领先时**直接出结果、不发 LLM 请求**；③ 仅当分数接近时，把规则层 Top-20（描述截 60 字）交给 LLM 挑「相关且未知」的仓库并给一句中文理由——prompt 输入 token 较原先的 120 个 × 140 字砍掉约 82%。模型不可用或超时会**自动降级为规则排序**，功能不崩。`src/wecom/router.ts` 把「机会」注册为联想优先：只有报错才回退旧机会池，**旧代码完整保留不删**；没有 attention 信号时给引导文案，而不是塞一份通用榜单。

**口味进入排序**：`src/agent/taste.ts` 的语言/话题权重也接进了联想规则层——被「不感兴趣」压到屏蔽线的语言**直接不进候选**（不是降权），其余语言/话题权重把同一主题内的候选前后挪动，整体夹在 ±3（主题相关性仍然优先，口味只负责同一片领域里的先后）；重排 prompt 会带上用户明确说过「少看」的方向，没有负信号就不占一行。面板与微信里每记一次反馈都会清掉当天的联想缓存，下一次「机会」立即按新口味排，而不是等缓存过期。

**机会时间流**：`src/agent/association-archive.ts` 把每次联想结果额外写一份到 `assoc-archive:v1:<userid>:<date>`（TTL 14 天，幂等），H5 面板按日期倒序展示「今天在前、昨天在后」，往下滚即回看历史；显式主题（用户主动回答的关注方向）不入档，避免污染历史。

**取舍与代价**：Hobby 套餐 12 个 Vercel 函数已满，短链复用 `api/panel.ts` 的 `view=go` 分支而不是新增端点；点击只记原始流水，按 repo 聚合去重在画像层做，权重现场算、不落库，所以 90 天清理后不留需要重算的派生数据。代价是点击信号只覆盖微信渠道——邮箱用户不参与画像，冷启动只能靠收藏；`repo_clicks` 读不到时联想降级为「只用收藏」而不是报错。语义重排每次触发调一次运营方 key 的模型，失败即回退规则排序；旧机会池保留是为了可回退，代价是两份逻辑并存。完整约束、3/3 假设验证与放弃的方案见 [ADR 0012](docs/adr/0012-attention-driven-association.md)。

## 观测与度量

两个只读端点，鉴权复用 `CRON_SECRET`（`?secret=` 或 `Authorization: Bearer`）：

- **`/api/trace`**：每条消息走了哪条路、慢在哪一段。一次调用一行 `agent_runs`（步骤、总耗时、token、成功与否）；迁移未执行或写表失败时自动落到 `kv_cache`（7 天 TTL），页面合并两处数据源展示。
- **`/api/metrics`**：最近 N 天（`?days=7`，上限 30）的消息量、成功率、p50/p95、路由分布、解析来源（规则/缓存/模型）、独立用户数（userid 的 8 位哈希）与工具调用错误率。默认 JSON，`&format=html` 给一页可直接在手机上看的数据卡。

工具调用另记一行 `tool_calls`：只存工具名、参数哈希、状态与耗时——参数里可能带用户原话，排障要的是「同一个参数调了几次、慢在哪」，不是再抄一份内容。两张表都不参与业务读写，写失败只打日志。

## 评测与回归门禁

「凭什么说这版比上版好」不靠感觉：`evals/golden/` 有 122 条金标（路由 80、解析 34、工具 7、答案 1），适配器**直接复用生产代码**（`decideTextRoute`、`classifyByRules` + `parseSearchQuery`、`formatSearchReply`），不维护第二套实现——评测里跑的必须就是线上跑的那份逻辑。

- `npm run eval` 只跑**确定性指标**：路由准确率、规则误判率、解析 exact match、groundedness（回复里出现的仓库必须在结果集里）、工具路由与参数准确率、运行时错误数，并与入库基线逐条比较回归。
- 阈值写死在 `evals/thresholds.ts`：路由/工具/groundedness 必须 1.0、规则误判 0、解析 ≥0.95、回归 0；任一不过退出码非 0。
- `.github/workflows/eval.yml` 在干净 checkout 上跑 `npm run eval:ci`（无 secrets、不联网、不调模型）——**改坏一条规则，CI 就红**。
- 模型主观评分（`--llm`）只在本地跑，不进 CI：它不稳定，也不该让流水线依赖外部模型可用性。

细节与「改 `buildPrompt` 必须 bump `parse:v1`」的纪律见 [docs/evals.md](docs/evals.md)。

用户侧的实际观感（全程在个人微信里，不需要安装企业微信）：

![个人微信里的聊天示意：欢迎语、每日简报、自然语言提问](docs/assets/wecom-chat.svg)

## 两个触达渠道

- **企微成员 + 微信插件（主线）**：用户扫「加入企业」码成为企业成员，在微信里启用「企业微信插件」后发一句「你好」即自动开通；此后每天在个人微信里收简报，回复即对话。全程不需要安装企业微信 App。未认证企业成员名额约 100，企业认证（个体工商户可办）后按后台上限扩容；名额门控见 `WECOM_ACCEPTING` / `WECOM_MEMBER_LIMIT`。
- **邮箱（备用入口）**：`/api/join` 落地页的邮箱入口 → 双重确认 → 每天固定时间收到同一份简报（**不截断**、可转发、可退订/改频率）。适合不想加入企业或名额已满的人；只收简报，不能对话。邮件是**浅色纸面**（白底、近黑正文、克制蓝强调）+ 页眉一条深色「腰封」，并声明 `color-scheme: light only` 防止系统深色模式把白底翻黑；H5 移动面板同为浅色像素风，个别位置保留少量圆角只是邮件客户端的视觉惯例（与垃圾邮件判定无关）。**邮件不采集点击、不带联想卡片**。
- 门槛与 DNS 配置（Resend + 自有域名，免 ICP 备案）见 [docs/deploy.md](docs/deploy.md) 第 9 节。

落地页默认**先企微、后邮箱**，邮箱入口始终首屏可见；名额满（`WECOM_ACCEPTING=false` 或成员数到上限）时**两张卡会换位**——邮箱卡排到前面并标「推荐」，企微卡保留兜底文案：

![落地页示意：正常时企微卡在前；名额满时邮箱卡换到前面并标推荐](docs/assets/join-page.svg)

邮箱简报的样子（浅色纸面 + 页眉深色腰封、当日概览、条目卡片、页脚设置/退订链接）：

![邮箱简报示意：品牌头、今日概览、条目卡片与退订链接](docs/assets/email-digest.svg)

## 配置：GitHub token 与大模型

### GitHub token 有两种，别混

| 用途 | 谁提供 | 配置在哪 | 说明 |
| --- | --- | --- | --- |
| **服务端补全 topics**（`src/github/enrich.ts`） | 仓库所有者 / 运维 | Vercel + Actions 的 `GITHUB_TOKEN`（**可选**） | 只影响 GitHub API 限额；不配也能跑，Actions 里会退回 GitHub 自动注入的令牌 |
| **终端用户收藏同步 star** | 用户自己，**无需手填 token** | 无环境变量：用户发「绑定」→ 浏览器 OAuth 授权（scope 仅 `public_repo`） | 拿到的 token 用 `sha256(TOKEN_ENCRYPT_KEY)` 派生的 AES-256-GCM 加密后存 `subscribers.github_token_enc`；用于读该用户的 star（「我的收藏」、推送时排除已 star）与收藏/取消收藏，运营方没配 `GITHUB_TOKEN` 时还作为工具调用的兜底 token |

所以：**用户不需要、也不应该把自己的 token 贴进聊天窗口**——「绑定」走的是标准 OAuth 授权页，权限最小化，随时可在 GitHub 设置里撤销。更换 `TOKEN_ENCRYPT_KEY` 会让已入库密文全部失效，所有人需重新「绑定」（见 [docs/deploy.md](docs/deploy.md) 第 6 节）。

### 大模型：13 个内置提供商 + 任意 OpenAI 兼容网关

只配三个必填项即可：

```bash
LLM_PROVIDER=deepseek        # 见下表
LLM_API_KEY=sk-...           # 提供商的 key
LLM_MODEL=deepseek-chat      # 模型 ID
# LLM_BASE_URL=              # 可选：覆盖内置 endpoint，或接自建/中转网关
```

| `LLM_PROVIDER` | 内置 endpoint | 常见模型示例 |
| --- | --- | --- |
| `anthropic` | Anthropic 官方 | `claude-sonnet-4-5` |
| `openai` | `https://api.openai.com/v1` | `gpt-4o-mini` |
| `deepseek` | DeepSeek 官方 | `deepseek-chat` |
| `ali` | 阿里云百炼（`@ai-sdk/alibaba`） | `qwen-plus` |
| `mimo` | `https://api.xiaomimimo.com/anthropic` | `mimo-v2.6-flash` |
| `opencode` | OpenCode Go 订阅 `https://opencode.ai/inference/go/openai/v1`（chat/completions） | `deepseek-v4.1-flash`、`glm-5.3-flash` |
| `zhipu` | 智谱 `https://open.bigmodel.cn/api/paas/v4` | `glm-4.6` |
| `moonshot` | Kimi `https://api.moonshot.cn/v1` | `kimi-k2-0905-preview` |
| `doubao` | 火山方舟 `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-1-6`（或推理接入点 ID） |
| `siliconflow` | `https://api.siliconflow.cn/v1` | `Qwen/Qwen3-32B` |
| `openrouter` | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-4.5` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| `ollama` | `http://localhost:11434/v1`（本地/自托管） | `qwen3:8b` |
| `custom` | 由 `LLM_BASE_URL` 指定（**必填**） | 任何 OpenAI 兼容网关 |

- 提供商名不区分大小写、前后空格会被裁掉；填了 `LLM_BASE_URL` 会**覆盖**内置 endpoint（换中转/代理时不用改代码）。
- `opencode` 走 [OpenCode Console](https://opencode.ai/console/login) 的 key：订阅 Go（$10/月）时留空 `LLM_BASE_URL`；改用按量付费余额时把它设为 `https://opencode.ai/inference/openai/v1`。该网关只提供 chat/completions，代码固定用 `.chatModel()` 入口。
- **互动用用户自备 key**（`设置模型` 配置，AES-256-GCM 加密入库）：没配就**只走规则解析**（连共享解析缓存都不读），零模型调用；每日推送与当日快照仍走运营方 key，成本由部署方承担且不随互动量增长。
- 只用到结构化输出与短文本生成：换便宜模型完全够用；`REPO_SUMMARY_MODE=off` 只关闭**仓库简介**生成（简介退化为英文 description 截断）。每日快照里的 Abstract（一段 ≤320 字概览）仍会调用一次，所以是「一天一次」而不是零成本。
- 切换后看 Vercel 日志里的 `[llm] provider=… model=… input_tokens=… output_tokens=…`，出现即调用成功；互动与工具循环的 token 会累加到 `agent_runs.input_tokens / output_tokens`，`/api/metrics` 直接汇总。**当日快照的模型调用不在 trace 上下文里**（每日一次），因此不计入这两列——看板上的 token 数只代表互动量。LLM 任何失败都只降级不报错（搜索回退正则解析、简介省略）。

**部署与联调**：见 [docs/deploy.md](docs/deploy.md)。

**为什么这么做**：[docs/adr/](docs/adr/README.md) 记录了 5 秒应答、抢占式推送、共享快照、kv→正式表、规则前置、评测门禁等 12 项取舍——每篇写的是当时的约束与代价，不是结论本身。此前把「机会」从通用机会池改成 attention 驱动的联想，出发点是同一条：**机会不靠近用户的 attention，做出来的就只是噪音**；代价是点击信号只覆盖微信渠道，邮箱用户不参与画像，冷启动只能靠收藏。决策的约束、3/3 假设验证与放弃的方案见 [ADR 0012](docs/adr/0012-attention-driven-association.md)。
