# 架构决策记录（ADR）

这里的每篇都回答同一个问题：**当时面对什么约束、做了什么取舍、代价是什么。** 代码只体现结论，这些文件保留理由。

| 编号 | 决策 | 一句话 |
| --- | --- | --- |
| [0001](0001-wecom-5s-ack.md) | 企业微信 5 秒内应答 | 回调只验签解密并立即返回，业务交给 `waitUntil` |
| [0002](0002-claim-based-push.md) | 抢占式推送 | 条件 UPDATE 抢占 + 失败回滚，结构上避免重复推送 |
| [0003](0003-shared-daily-snapshot.md) | 共享当日快照 | 模型只跑一轮，两个渠道共用，个性化在内存里做 |
| [0004](0004-kv-cache-to-tables.md) | kv_cache 只放短命键值 | 运行日志进 `agent_runs` / `tool_calls`，kv 保留为降级 |
| [0005](0005-rule-first-routing.md) | 规则前置 | 常见指令零模型，模型只在拿不准时参与 |
| [0006](0006-eval-harness.md) | 金标评测与门禁 | 规则/提示词改动可回放，改坏会让 CI 红 |
| [0007](0007-wecom-news-digest.md) | 简报用 news 卡片 | 一条 8 篇封顶，首篇 OG、其余文字卡片，纯文本只做兜底 |
| [0008](0008-daily-observations.md) | 今日观察 | 事实由 SQL 算，7 天去重，没有新主题就不发 |
| [0009](0009-tracked-changes.md) | 跟踪只报值得看的变化 | 不做第二个 Watch：新 release/star 加速/归档才说话 |
| [0010](0010-thin-panel.md) | 薄 H5 控制面板 | 聊天做不了的事才上面板：跟踪、历史、收藏、设置 |
| [0011](0011-multi-source.md) | 多源内容 | 四个适配器都入库，观察先只吃 HF 与 GitHub 搜索 |
| [0012](0012-attention-driven-association.md) | 机会不靠近 attention 就是噪音 | 点击 + 收藏合成画像做联想，旧机会池保留兜底、邮件不接入 |
