<!-- profile-agent:readme:start -->
🇨🇳 [中文](README.md) · 🇺🇸 [English](README.en.md)

**Pulse** is a WeCom self-built app running on Vercel: every day it turns GitHub Trending into a Chinese digest, supports natural-language search in WeChat, favorites plus GitHub star sync, and uses the same data to power the H5 panel, the email digest and "relevant but unknown" opportunity recommendations.
<!-- profile-agent:readme:end -->

<p align="center">
  <img src="docs/assets/icon.svg" width="88" height="88" alt="Pulse">
</p>

<h1 align="center">Pulse · GitHub Trending Agent</h1>

<p align="center">Scrape and translate once; WeCom and email share the same daily snapshot.</p>
<p align="center">📊 <a href="Pulse-Intro.pptx"><b>Project intro deck (PPT)</b></a> · 12 slides for presenting the product and system design (with speaker notes)</p>

## Table of Contents

- [What it is](#what)
- [Quick start](#quick-start)
- [Architecture](#architecture)
- [Logic maps (extracted from code)](#logic)
  - [1. Scrape → snapshot](#flow-snapshot)
  - [2. Daily WeCom push](#flow-push)
  - [3. Side content flows](#flow-side)
  - [4. WeCom inbound routing and multi-turn state](#flow-router)
  - [5. Search, parsing and the tool loop](#flow-search)
  - [6. Opportunities (associative recommendations)](#flow-association)
  - [7. H5 panel access and new-device verification](#flow-panel)
  - [8. Favorites and star backfill](#flow-favorites)
  - [9. Email: subscribe, confirm, push, unsubscribe](#flow-email)
- [Edge cases worth checking when reading the maps (current behavior)](#edge-notes)
- [Configuration](#config)
- [Observability, evals and development](#dev)

<a id="what"></a>
## What it is

Pulse is designed for personal WeChat (no WeCom app install needed): join the enterprise, enable the "WeCom plugin", and chat with the app like a contact. Four main paths:

1. **Daily digest**: every day at 08:30 it scrapes GitHub Trending and multi-source boards, builds one daily snapshot, and WeCom and email each send at their own times against the same snapshot and model summaries.
2. **Chat in WeChat**: natural-language search over trending (rules first; ordinary search only calls a model when the user brings their own key), plus commands for subscription, favorites, long-term memory, repo tracking and more.
3. **Favorites and opportunities**: after GitHub OAuth (`public_repo` only), favorite repos in WeChat or the H5 panel and sync GitHub stars; clicks and favorites become attention, used to find "relevant but unknown" repos.
4. **H5 panel**: `我的面板` generates a 7-day private link with four tabs: opportunities / trending / favorites / me; a new device must be confirmed with a WeCom verification code from the owner.

| Capability | User entry point | Main code |
| --- | --- | --- |
| Daily digest | Scheduled push, `今日简报`, `更多` | `api/cron-push-digest.ts`, `src/agent/digest.ts` |
| Conversational search | Any non-command text | `src/wecom/reply.ts`, `src/wecom/route-decision.ts` |
| Favorite sync | `绑定`, `收藏 N`, `取消收藏 N`, `我的收藏`, panel | `src/github/oauth.ts`, `src/github/stars.ts` |
| Opportunity recommendations | `机会`, panel "Opportunity" tab | `src/agent/association.ts`, `src/agent/association-command.ts` |
| Subscription preferences | `订阅`, `退订`, `推送时间`, `条数`, `每 N 天` | `src/wecom/onboarding.ts`, `src/wecom/subscription.ts` |
| H5 panel | `我的面板` | `api/panel.ts`, `api/join.ts` |
| Email digest | `/api/join` → `/api/subscribe` | `api/subscribe.ts`, `api/email-*.ts` |
| Observability | Admin endpoints | `api/trace.ts`, `api/metrics.ts` |

<a id="quick-start"></a>
## Quick start

### In WeCom

Your first message or entering the app auto-enables the subscription and sends the welcome message + today's digest + panel entry card. Common phrases:

| What you want | What to send | Notes |
| --- | --- | --- |
| Search trending | `本周 rust 的 ai 项目` | When rules miss, parsed into language/keywords/period/min stars/sort; top 8 shown as news cards |
| Favorite / unfavorite / list | `绑定` → `收藏 2`, `取消收藏 2`, `我的收藏` | `绑定` runs GitHub OAuth; favorite and unfavorite sync the GitHub star |
| Opportunities | `机会` | "Relevant but unknown" based on clicks and favorites; asks for a direction when there is no signal |
| Open the panel | `我的面板` | 7-day H5 link; a new device needs a WeCom verification code |
| Subscription settings | `订阅 python,ai`, `我的订阅`, `取消订阅 <word>` | Bare `订阅` asks for one keyword (reply within 5 minutes) |
| Unsubscribe / resume | `退订` → `确认退订`; resume with `订阅 …` | Unsubscribe does not delete GitHub binding or favorites |
| Push preferences | `推送时间 09:30` (or `每天 9 点`), `条数 6`, `每 2 天` | Half-hour slots 09:00–23:30; count 1–8; interval 1–30 days |
| Model and tools | `设置模型`, `我的模型`, `清除模型`, `深挖 owner/repo`, `这个项目靠不靠谱` | Interactive models use the user's own key; no key means zero model calls |
| Memory and tracking | `记住 …`, `我的记忆`, `忘掉 …`; `追踪 owner/repo`, `我的追踪`, `取消追踪` | Memory only shapes wording, never ranking or whether to push |
| More / help | `更多`, `帮助` | `更多` is limited to 3 batches per day; `帮助 全部` shows full usage |

<img src="docs/assets/wecom-chat.svg" width="680" alt="Chat mockup in personal WeChat: welcome message, daily digest, natural-language question">

### Local development

Requires Node.js >= 22.

```bash
npm install
npm run dev          # Vercel local functions
npm run dev:panel    # local panel harness (scripts/dev-panel.ts)
npm test             # Vitest
npm run eval:ci      # deterministic eval gate (offline, no secrets)
```

For environment variables, Neon, Resend, Cloudflare Worker and Vercel deployment steps see [docs/deploy.md](docs/deploy.md); **never commit `.env`**.

<a id="architecture"></a>
## Architecture

```mermaid
flowchart LR
  subgraph T["Triggers"]
    CF["Cloudflare Worker Cron<br/>every 30 minutes"]
    VC["Vercel Cron<br/>09:00 / 10:00 Beijing"]
    GA["GitHub Actions daily<br/>08:30 scrape + enrich + sources<br/>+ opportunity pool + prewarm"]
    GC["GitHub Actions cleanup<br/>daily cleanup"]
    WC["WeCom callback<br/>POST /api/wecom-callback"]
    HP["H5 panel and landing page<br/>/api/panel · /api/join"]
    EM["Email entry<br/>/api/subscribe etc."]
  end

  subgraph C["Vercel functions and core modules (12 functions)"]
    ING["Ingest into DB<br/>run-scraper · run-enrich · run-sources"]
    PIP["Snapshot and push<br/>digest-snapshot · pushDigests · pushEmailDigests"]
    ROUTE["WeCom routing and Agent<br/>wecom/router · agent/*"]
    ASSOC["Associative recommendations<br/>association · opportunity"]
    PANEL["Panel / access / favorites<br/>panel · join · stars · oauth"]
    OBS["Observability and metrics<br/>/api/trace · /api/metrics"]
  end

  subgraph X["External dependencies"]
    GH["GitHub Trending / API / OAuth"]
    SRC["HF / GitHub Search / HN / Lobsters"]
    LLM["Model chain<br/>operator or user-supplied key"]
    RES["Resend email"]
    WCAPI["WeCom app message API"]
  end

  DB[("Neon Postgres<br/>business tables + kv_cache")]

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

### Triggers and responsibilities

| Trigger | Frequency | Responsibility |
| --- | --- | --- |
| Cloudflare Worker Cron Trigger | Every 30 minutes | Primary push tick: `POST /api/cron-push-digest` (Bearer `CRON_SECRET`, otherwise 401) |
| Vercel Cron | 09:00 / 10:00 Beijing daily | On-time fallback for the same endpoint |
| GitHub Actions `daily.yml` | 08:30 Beijing daily + manual | Cleanup (30/90 days) → scrape Trending → enrich topics → multi-source scrape → opportunity facts/pool → trigger one fallback digest → `task=prewarm&scope=all` prewarm; failures alert the admin |
| GitHub Actions `digest-hourly.yml` | Manually disabled | Only `workflow_dispatch` remains; production's primary trigger is the Cloudflare Worker |
| WeCom callback | Real time | Inbound messages/events; any text from an existing subscriber triggers `catchUpDigestIfDue` to catch up a missed digest |
| Manual tasks | Ops | `?task=opportunity` (legacy opportunity pool), `?task=prewarm` (prewarm the next window) |
| `db:cleanup` | Daily | Deletes `agent_runs`/`tool_calls` older than 30 days and `repo_clicks` older than 90 days |

### Four design constraints

- **All 12 Vercel functions are used**: short links, pixel images, device verification, the opportunity pool and prewarm all reuse `api/panel.ts` / `api/join.ts` / `api/cron-push-digest.ts`; no new functions are added.
- **Shared snapshot**: the daily `digest-snapshot:<date>` is built once (scraping and summary generation run once) and read by both WeCom and email; personalization filters in memory and never calls a model per user.
- **Rules first, models optional**: commands and intents go through rules first; interactive replies do not spend operator model budget by default (the user must bring a key); every LLM failure has a rule/cache/template fallback.
- **Storage does two jobs**: business data uses Drizzle-managed Neon Postgres tables; locks, short-lived state, caches and pending flows live in `kv_cache` (with TTLs).

<a id="logic"></a>
## Logic maps (extracted from code)

> Legend: rectangle = processing; diamond = conditional; cylinder = persisted/data; **dashed line = failure or degradation path**. Every threshold and branch comes from the current code; the files are listed under each map.

<a id="flow-snapshot"></a>
### 1. Scrape → snapshot

Code: `src/scraper/run-scraper.ts`, `src/scraper/trending.ts`, `src/github/run-enrich.ts`, `src/github/enrich.ts`, `src/sources/run-sources.ts`, `src/agent/digest-snapshot.ts`, `src/agent/repo-summary.ts`, `src/agent/llm.ts`

```mermaid
flowchart TD
  A["GitHub Actions daily: 08:30 Beijing"] --> B["run-scraper<br/>GitHub Trending daily: all + 19 language boards"]
  B --> C{"Page fetch/parse OK?"}
  C -->|"No: error / non-2xx / 0 items parsed"| D["warn, skip this page"]
  C -->|"Yes"| E["repos upsert (description/language keep old values via coalesce)<br/>trending_entries upsert"]
  D --> F{"At least one page OK?"}
  E --> F
  F -->|"No"| G["exit code 1"]
  F -->|"Yes"| H["run-enrich: only repos with empty topics"]
  H --> I{"GITHUB_TOKEN configured?"}
  I -->|"No"| J["warn and exit normally"]
  I -->|"Yes"| K["GitHub API: max 3 attempts per repo<br/>backoff 1s / 2s"]
  K --> L{"Response"}
  L -->|"404 / other failure"| M["failure: warn and skip repo<br/>404: silent skip"]
  L -->|"403/429 with remaining rate limit 0"| N["warn and break: stop this enrichment round"]
  L -->|"200"| O["Fill only empty fields: topics / description / language / stars"]
  H --> P["run-sources: HF models/spaces · GitHub Search · HN · Lobsters<br/>per-source isolation, fetch timeout 12s"]
  O --> P
  P --> Q{"All sources failed or total items 0?"}
  Q -->|"Yes"| R["exit code 1"]
  Q -->|"No"| S["source_items upsert"]
  S --> T["getDailySnapshot called by cron / push / welcome / more / today digest / prewarm"]
  T --> U["Candidate SQL: trending_entries join repos from last 7 days<br/>max starsDelta per repo; compute global_rank / language_rank"]
  U --> V{"Cached snapshot exists and dataDate equals this dataDate?"}
  V -->|"Yes"| Z["Return cached snapshot"]
  V -->|"No"| W{"tryClaimBuild lock acquired?<br/>errors fail-open (treated as acquired)"}
  W -->|"No"| X["Poll cache every 2s, up to 45 times (≤90s)<br/>return once same dataDate is found"]
  W -->|"Yes"| Y["selectSnapshotPool<br/>global Top20 + per-language Top20 (deduped)"]
  X -->|"same dataDate snapshot found"| Z
  X -->|"not ready within 90s / timeout"| Y
  Y --> Y1["Chinese summaries batch=40: failed batches dropped<br/>missing ones can be retried (batch≤10)"]
  Y1 --> Y2["Short line ≤30 items + long summary/fit ≤24 items (parallel)<br/>retry only when circuit closed and ≥20s before deadline<br/>skip retry if round 1 all failed and missing >10"]
  Y2 --> Y3["Abstract: read abstracts from previous 2 days' snapshots<br/>LLM sub-budget 40s"]
  Y3 --> Y4["Still no summary and no description<br/>write '<language> 项目，暂无简介' (actual stored text)"]
  Y4 --> Y5{"items empty?"}
  Y5 -->|"Yes"| Y6["Return empty snapshot, do not cache"]
  Y5 -->|"No"| Y7["Write digest-snapshot:<date> (24h TTL)<br/>release build lock"]
  Y1 -.->|"DB error / 150s total budget exhausted / uncaught error"| ERR["getDailySnapshot returns null"]
  Y2 -.-> ERR
  Y3 -.-> ERR
  Z --> OK["Return snapshot"]
  Y7 --> OK
  ERR -.-> FB["Caller degradation:<br/>WeCom per-user fallback buildDigestWithEntries<br/>email skips the whole round<br/>welcome / more / prewarm each have their own fallback"]
```

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Fetch error, non-2xx, 0 parsed items | Skip that page; exit code 1 when every page fails. Per-repo `description`/`language` use `coalesce` so empty values do not overwrite old ones |
| `run-enrich` no `GITHUB_TOKEN`, 404, rate limit, other failure | No token: warn and exit normally; 404: silent skip; 403/429 with `x-ratelimit-remaining=0`: warn and break the whole round; other failures skip; retry 3 times with 1s/2s backoff |
| Multi-source single failure or 0 total | Per-source isolation (12s timeout); exit code 1 only when all sources fail or total is 0; one failed source does not take down the main path |
| Snapshot cache reuse / build lock | Cache `digest-snapshot:<date>` TTL 24h; only reused when `dataDate` matches this run's candidates. Lock TTL 5 minutes; atomically takes over stale locks, then `onConflictDoNothing`; lock DB errors fail-open; if the lock is not won, poll every 2s up to 45 times (≤90s), then build locally |
| Snapshot total budget and model budget | 150s starting from entry to `getDailySnapshot` (including lock wait); Abstract sub-budget 40s; once the circuit is open, later generations in the same round return null immediately; candidates with no `summary` and no `description` get the default text |
| Summary/short/long retry rules | Summary batch 40 (retry batch ≤10); short lines ≤30 items, long summary/fit ≤24 items; retries require circuit closed, ≥20s left before deadline, and not "round 1 all failed and missing >10" |
| Snapshot exception / empty `items` | Return an empty snapshot and do not cache (can rebuild after data arrives); any DB/uncaught exception → returns `null`; WeCom falls back per user to the old builder, email skips the whole round |
| `REPO_SUMMARY_MODE=off` | Disables model generation of short/long summaries and "fit" (cached values still readable); with no summary it degrades to a truncated description; the daily Abstract still makes one call |

<a id="flow-push"></a>
### 2. Daily WeCom push (`pushDigests`)

Code: `src/agent/digest.ts`, `src/agent/digest-filter.ts`, `src/agent/taste.ts`, `src/agent/push-history.ts`, `api/cron-push-digest.ts`

```mermaid
flowchart TD
  A["cron tick / 今日简报 / inbound catch-up"] --> B["Take one snapshot (options can inject)<br/>then pushDigests over active subscribers"]
  B --> D{"Before next subscriber: elapsed > budgetMs?<br/>default 240s; cron passes max(30s, min(240s, 285s-elapsed))"}
  D -->|"Yes"| E["Remaining subscribers counted skipped, stop this round"]
  D -->|"No"| F["Take one subscriber"]
  F --> G{"pushTime reached?<br/>(skipped when ignorePushTime)"}
  G -->|"No"| H["skipped"]
  G -->|"Yes"| I{"eligible: last_digest_at is null or<br/>Beijing calendar-day diff ≥ intervalDays?"}
  I -->|"No"| H
  I -->|"Yes"| J{"Atomic claim: conditional UPDATE last_digest_at succeeds?"}
  J -->|"No"| H
  J -->|"Yes"| K["Read signals and history:<br/>favorites/taste loadUserSignalsStrict + Web stars + push history"]
  K -->|"Favorites read throws"| Y["Throw into catch"]
  K --> Q0{"snapshot available?"}
  Q0 -->|"No"| F1["buildDigestWithEntries: last 7 days Top20<br/>SQL language filter → keyword boost → accept → digestCount<br/>Summary/Abstract failures do not block the text"]
  Q0 -->|"Yes"| M["Hard filters → taste stable sort<br/>Exclude favorited/starred, pushed in 7 days, suppressed languages"]
  M --> N["Optional opportunities: baseUrl and userid exist and opportunityCount>0<br/>buildAssociations(limit 3), keep first opportunityCount<br/>errors caught, degrade to no opportunities"]
  N --> O["Shared selection selectEntriesForPreferences(snapshot, prefs, 8, accept)<br/>language filter → direction filter (fall back to unfiltered when nothing matches) → keywords only boost order → accept → slice"]
  F1 --> P{"entries empty?"}
  O --> P
  P -->|"Yes"| Q{"lastSentAt not null and ≥3 days since last push?"}
  Q -->|"Yes"| R["Send quiet note; sent+1; recordPush([])<br/>claim is not rolled back"]
  Q -->|"No / never sent"| S["Silent skipped; claim kept"]
  P -->|"No"| T{"snapshot exists and news built?"}
  T -->|"Yes"| U["News cards ≤8: opportunities first + trending fill + panel entry at the end<br/>links go through /api/panel?view=go"]
  U -->|"sendWeComNews fails"| W["Build plain text from the same entries (≤1900B)<br/>trim items from the tail and add truncation note"]
  U -->|"Success"| V["Sent: sent+1<br/>recordPush (7-day dedup, keep 60 rows / 60-day TTL)<br/>digest stub · recent results; saveRecentResults failure only invalidates cache"]
  W --> X{"Text non-empty and sent?"}
  X -->|"No"| Y
  X -->|"Yes"| V
  T -->|"No: text only"| W
  V --> Z{"Growth-qualifying candidates remain<br/>and '更多' hint not shown this week?"}
  Z -->|"Yes"| Z1["Send a one-line 'reply 更多' hint"]
  Z -->|"No"| NEXT["Continue to next subscriber"]
  Z1 --> NEXT
  Y --> AA["failed+1; if claimed → rollbackClaim<br/>set last_digest_at to null, retry next tick"]
  NEXT --> D
  D -->|"All subscribers done"| RET["Return sent / skipped / failed"]
```

**Shared selection layer `selectEntriesForPreferences` (WeCom and email)**

1. Language: only filters by `lower(language)` when preference languages are non-empty; items with empty/missing language are excluded.
2. Directions: match topic words against `fullName/description/topics/summary/short`; **when nothing matches, fall back to the unfiltered list** (never send an empty digest because of direction filtering).
3. Keywords: items matching any keyword are stably moved ahead; **items are never dropped**.
4. `accept` predicate (differs per channel); finally `normalizeCount` slices to `digestCount` (general range 1–20; WeCom preference 1–8; email choices 5/10/15/20).

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Time budget | Before each iteration check `clock()-startedAt > budgetMs`; on timeout all remaining are skipped until the next tick. If the function is hard-killed mid-run the claim cannot be rolled back (waits until the next interval) |
| Send gates | `pushTime` (default 09:00, half-hour slots 09:00–23:30); `eligibleForPush` compares Beijing calendar-day diff ≥ `intervalDays` (default 1, 1–30, not exact 24h); `claimDigest` takes a conditional UPDATE; losing the claim means skipped |
| Signals and hard filters | `loadUserSignalsStrict`: favorites read failure throws → rollback claim, nothing sent; feedback read failure fail-open; Web star names only merge into the "do not push" set. `applyHardFilters` excludes favorited/starred, pushed within 7 days (`DEDUP_DAYS=7`), suppressed languages (boost ≤ -2); `rankByTaste` stably sorts by language weight + topic weight (±2) |
| Growth gate | `passesGrowth`: `isNew` or `starsDelta >= 100`; non-qualifying items do not enter `accept` |
| Personalized opportunities | Default `opportunityCount=3` (0–3); only when `>0` and `baseUrl+wecomUserid` exist does it call `buildAssociations(limit 3)` and slice; errors are caught and degrade to no opportunities. When `<8` entries and a personalization object exists, a fixed H5 panel entry card is appended; with `opportunityCount=0` the model is not called but the entry card can stay |
| Empty result | Do not write `search_caches`; if ≥3 days since last send (`QUIET_NOTE_AFTER_DAYS=3`), send a quiet note and `recordPush([])`, otherwise stay silent. Neither case rolls back the claim |
| news failure | Build plain text from the same selection; when over 1900 UTF-8 bytes, trim from the tail and add truncation note; if the fallback text is empty or sending fails, treat as an exception |
| Final exception | `failed += 1`; if claimed, `rollbackClaim` sets `last_digest_at` to null and the next tick retries; if any send succeeded this round, `invalidateDueState()` |
| Legacy builder when snapshot is null | `buildDigestWithEntries`: SQL last 7 days Top20 → SQL language filter → keyword stable boost → `accept` → `digestCount` → summary/Abstract failures non-blocking → plain text (no news cards) |
| 今日简报 / 更多 | `今日简报` directly reuses `pushDigests(onlyUserId, ignorePushTime, budget 90s)`; `更多` uses `buildExtraDigest` (same hard filters + growth gate, excludes what was shown today; max 3 batches per day, batch TTL 2 days) |

<a id="flow-side"></a>
### 3. Side content flows: observation / worth reading this week / more / tracking

Code: `src/agent/observation.ts`, `src/panel/mobile-data.ts`, `src/wecom/more-digest.ts`, `src/agent/digest-batch.ts`, `src/agent/tracking-check.ts`, `src/agent/tracking.ts`

```mermaid
flowchart LR
  subgraph OBS["Today's observation (generated and archived only, never pushed)"]
    O1["In cron: snapshot OK and cron elapsed <30s"] --> O2["Read last 7 days of observation history; read failure → do not generate (fail-closed)"]
    O2 --> O4["Candidates: repos ≤6 + themes ≤4 (both require historyDepth≥2)<br/>+ multi-source ≤3 (HF models/spaces, GitHub Search)"]
    O4 --> O5["LLM writes 2–3 claims; validate numbers/repo allowlist/≤80 chars/dedup<br/>multi-source shift keeps at most 1"]
    O5 --> O6["Signature/evidence dedup against the past 7 days"]
    O6 --> O7{"Valid lines ≥2 and message ≤800B?"}
    O7 -->|"No"| O9["No candidates / empty model output / validation failed → not sent"]
    O7 -->|"Yes"| O8["Write observation (8d) + archive (30d)<br/>panel trending page only reads the latest issue from the last 3 days"]
  end

  subgraph WEEK["Worth reading this week (panel only)"]
    W1["source_items: HN + Lobsters last 7 days"] --> W2["Aggregate max score and days seen per source:sourceId"]
    W2 --> W3["Quota HN Top3 + Lobsters Top2<br/>fill to 5 by score"]
    W3 --> W4["Title/summary translation cached 180 days; fall back to source text"]
  end

  subgraph MORE["More batches"]
    M1["Subscriber; limit 1..8"] --> M2["Same snapshot + hard filters + taste + growth gate<br/>exclude what this batch already showed (batch)"]
    M2 --> M3{"Candidates?"}
    M3 -->|"Yes"| M4["Send news; record batch; max 3 batches per day"]
    M3 -->|"No"| M5["End-of-list text"]
  end

  subgraph TRACK["Tracked repo check"]
    T1["09:00–10:00 ticks; 20h per-user interval<br/>6s per-user budget"] --> T2["GitHub read repo/releases<br/>first run with no cursor only records baseline"]
    T2 --> T3{"Change: new stable release / star surge<br/>max(50, round(stars×0.05)) / newly archived?"}
    T3 -->|"Yes"| T4["Send one WeCom message; marker 48h"]
    T3 -->|"No"| T5["Skip"]
  end
```

| Module | Key conditions / fallbacks |
| --- | --- |
| Today's observation | Generated only in cron when snapshot succeeded and cron elapsed <30s; history read failure → not generated (fail-closed to avoid duplicates); repo/theme candidates also require `historyDepth ≥2`; multi-source read failure drops only the multi-source part; no candidates, empty LLM, <2 valid lines or rendered message >800B → not sent; writes `observation:v1` for 8 days + `archive:v1` for 30 days; panel trending page reads the latest `message` archived within 3 days without calling a model |
| Worth reading this week | Reads only `source_items` from HN/Lobsters (last 7 days); dedup by `source:sourceId`, keep max score; HN 3 + Lobsters 2, fill to 5 by score; translations cached 180 days, failure shows source text; query errors return `[]` |
| More | Reuses the same §2 selection and growth gate; excludes today's batch; empty candidates return end-of-list text; max 3 batches (`digest-batch:v1` TTL 2 days); returns `null` when subscription missing/inactive or when today's snapshot is missing |
| Tracking | Runs only in 09:00–10:00 ticks; missing `GITHUB_TOKEN` skips the whole round; 20h per-user interval + 6s per-user budget; first run only records baseline; no change only advances `last_checked_at`; marker written first (at-most-once, 48h/one per user per day), send failure keeps the old cursor for retry next tick; rejected news falls back to text; does not write push history (does not affect daily dedup) |

<a id="flow-router"></a>
### 4. WeCom inbound routing and multi-turn state

Code: `api/wecom-callback.ts`, `src/wecom/router.ts`, `src/wecom/route-decision.ts`, `src/agent/rate-limit.ts`, `src/agent/pending.ts`

```mermaid
flowchart TD
  A["POST /api/wecom-callback"] --> B{"Decrypt/verify signature OK?"}
  B -->|"No"| C["401"]
  B -->|"Yes"| D["Parse XML; immediately reply 200 + encrypted ack (text takes first 20 codepoints)<br/>async waitUntil(routeMessage)"]
  D --> E{"msgType"}
  E -->|"event"| F{"Event"}
  F -->|"enter_agent"| G["ensureSubscriber; new user → sendWelcomeFlow<br/>existing user → no-op; errors swallowed"]
  F -->|"template_card_event"| H["Admin model-chain card actions"]
  F -->|"other"| I["Ignore"]
  E -->|"non-text"| I
  E -->|"text"| J{"Rate limit: ≤20/min and ≤200/day?<br/>bucket read error fail-open"}
  J -->|"No"| K["Reply with rate-limit text, do not dispatch handlers"]
  J -->|"Yes"| L["ensureSubscriber (DB error fail-open)<br/>new user → sendWelcomeFlow; existing → catchUpDigestIfDue (errors only warn)"]
  L --> M{"Exact hit: 今日简报 / 更多?"}
  M -->|"Yes"| M1["handleTodayDigest / handleMoreDigest"]
  M -->|"No"| N{"Admin and route is search?<br/>handleAdminChainIntent"}
  N -->|"Hit"| N1["Server-side model-chain commands"]
  N -->|"Miss / failed"| O{"Pending exists? (TTL 5 minutes, single slot)"}
  O -->|"profile-suggestion"| O1{"Confirmation word matches?"}
  O1 -->|"Yes"| O2["Consume: remember / reject"]
  O1 -->|"No"| P["Clear pending, continue with the new message"]
  O -->|"unsubscribe-confirm"| O3{"Whole sentence equals '确认退订'?"}
  O3 -->|"Yes"| O4["Execute unsubscribe"]
  O3 -->|"No"| P
  O -->|"interest"| O5{"Route is search?"}
  O5 -->|"Yes"| O6["Treat whole sentence as an interest direction, clear pending, answer"]
  O5 -->|"No"| P
  O -->|"subscribe-keyword"| O7{"Route is search, not a confirmation word,<br/>and keyword valid (no whitespace, ≤40 codepoints)?"}
  O7 -->|"Yes"| O8["Consume as subscription keyword"]
  O7 -->|"No"| P
  O -->|"None"| Q{"Whole sentence '确认退订'?"}
  P --> Q
  Q -->|"Yes"| Q1["Tell user to send 退订 first"]
  Q -->|"No"| R{"decideTextRoute result?"}
  R -->|"usage (likely command typo)"| R1["Reply with usage hint"]
  R -->|"handler=subscribe and whole sentence is '订阅'"| R2["setPending(subscribe-keyword) and ask"]
  R -->|"other handler"| S["dispatchSafely(handlers[handler])"]
  S --> T{"Handler threw?"}
  T -->|"No"| U["Done"]
  T -->|"Yes"| V["Log + traceError<br/>reply one HANDLER_FAILURE_REPLY; no retry, no recursion"]
```

**Rule routing priority (`decideTextRoute`, first match wins)**

```text
允许/拒绝 [编号]（full-width digits converted to ASCII first）→ 帮助 → 取消收藏 N → 收藏 N → 我的收藏 → 我的订阅
→ 我的记忆 → 我的面板/面板/打开面板 → 机会/下一步/我能做什么/有什么可以做的
→ 我的追踪/追踪列表/跟踪列表 → 取消追踪/取消跟踪/取消关注… → 追踪/跟踪/关注 <repo>
→ 记住…/忘掉… → 不感兴趣… → 感兴趣… → 绑定 → 订阅… → 取消订阅 …（后接空白或句末）
→ 退订 → 条数… → 每天/推送时间… → 每 N 天… → 设置模型 → 我的模型 → 清除模型
→ 疑似命令用法提示 → everything else goes to search
```

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Callback verification / crypto | GET checks `msg_signature` and returns echostr, 401 on failure; POST decrypt failure 401; encrypted ack within 5 seconds (empty 200 for non-text), real work async via `waitUntil` |
| Rate limit | 20 messages/minute, 200/day (Beijing-time buckets); bucket read errors fail-open; rejection only sends `RATE_LIMIT_REPLY`, no dispatch, no `search_caches` write |
| New users and welcome | First text or `enter_agent` creates the subscriber row; welcome failure is non-blocking; panel card failure falls back to link text; first-day digest prefers the snapshot, falls back to `buildDigestWithEntries`; only on send success does it write recent results and update `last_digest_at` (failure leaves it to scheduled push) |
| Multi-turn pending | Single slot, 5 minutes; mismatch clears and processes the new message; `profile-suggestion` only consumes confirm/reject words; `unsubscribe-confirm` only accepts '确认退订'; `interest` only consumed when route=search; `subscribe-keyword` must be a non-confirmation word, no whitespace, ≤40 codepoints |
| Command numbers | Chinese/Arabic numerals share `parseCnNumber`: favorite index max 25, unfavorite max 999, tracking index max 10; out-of-range replies with usage/not-found text |
| Command typo fallback | Starts with a command word but invalid format → `suspectedCommandUsage` returns a usage hint instead of falling into search |
| Handler exception | `dispatchSafely` catches once and sends a fixed failure line; send failure only logs, never recurses |

<a id="flow-search"></a>
### 5. Search, parsing and the tool loop

Code: `src/wecom/reply.ts`, `src/wecom/tool-route.ts`, `src/wecom/agent-route.ts`, `src/agent/tools.ts`, `src/agent/parse-query.ts`, `src/agent/search.ts`, `src/agent/llm-budget.ts`

```mermaid
flowchart TD
  S0["handleSearch (non-command text)"] --> S1{"classifyByRules: about / off_topic?"}
  S1 -->|"Hit"| S2["Fixed text, no search, no cache write"]
  S1 -->|"Miss"| S3["loadUserLlm: read user-supplied key"]
  S3 --> S4{"User key exists and consumeLlmBudget allows?<br/>default 50/day, 1–500; no key does not count"}
  S4 -->|"No key / over budget"| S5["choice=none; over-budget notice once per day<br/>do not read parse cache, do not call model"]
  S4 -->|"Key present and allowed"| S6["choice=user"]
  S5 --> S7["lastRepo = repo last mentioned within 30 minutes"]
  S6 --> S7
  S7 --> S8{"handleUserSettingsIntent:<br/>user key + settings word + model intent not search?"}
  S8 -->|"Hit"| S9["Turn into subscribe/pushTime/count/tracking commands"]
  S8 -->|"Miss/failed"| S10["routeToTools: command/repo reference/health/deep dive → tools, else search"]
  S10 -->|"search but text starts with '深挖'"| S11["Ask for owner/repo"]
  S10 -->|"tools"| S12{"User key present?"}
  S12 -->|"No"| S13["Skip tools, fall back to search"]
  S12 -->|"Yes"| S14["runToolLoopSafe: max 3 steps, 15s total timeout, maxRetries=0<br/>tools: search_trending / deep_dive_repo / repo_health / manage_subscription"]
  S14 -->|"Non-empty result"| S15["Send reply (optionally with numbered list, ≤1900B); done"]
  S14 -->|"Empty / error / no key"| S13
  S13 --> S16{"choice=none?"}
  S16 -->|"Yes"| S17["fallbackParse: rule parsing, no cache read, no model call"]
  S16 -->|"No"| S18{"Shared parse cache parse:v1 hit?<br/>key=sha1(normalized text), TTL 30 days"}
  S18 -->|"Hit"| S19["Use cached parse"]
  S18 -->|"Miss"| S20["LLM structured parse (user key, 8s timeout, single call)<br/>failure → fallbackParse + onUserLlmFailure"]
  S20 --> S19
  S17 --> S21["searchTrending: writes this search_caches"]
  S19 --> S21
  S21 --> S22{"Parsed intent is about / off_topic?"}
  S22 -->|"Yes"| S2
  S22 -->|"No"| S23{"items empty and keywords non-empty?"}
  S23 -->|"Yes"| S24["Query again without keywords; still empty → empty-result text<br/>(may include key-failure hint)"]
  S23 -->|"No"| S25["Load Chinese summaries/short lines (failure degrades to none)"]
  S24 --> S26{"items empty?"}
  S26 -->|"Yes"| S27["Send empty-result text; done"]
  S26 -->|"No"| S25
  S25 --> S28{"retriedKeywords is false and shown>0?"}
  S28 -->|"Yes"| S29["First 8 items as news cards (links via short link)<br/>save recent results = actual shown count"]
  S29 -->|"Send succeeded"| S30["Append over-budget hint; no key and not over budget → key hint; done"]
  S29 -->|"Send failed/error"| S31["Fall back to numbered plain text (≤1900B)<br/>trim from tail; still failing → error text"]
  S28 -->|"No"| S31
  S31 --> S30
  S30 --> S32["Any uncaught exception → ERROR_REPLY<br/>(send failure only logs)"]
```

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Zero-model rule intent | `classifyByRules` only blocks obvious about / off_topic; text over 30 characters or containing domain words passes through; `about`/`off_topic` do not search or write `search_caches` |
| User key and daily budget | Interactive LLM always uses the user's own key; no key → `choice=none`; default 50 calls per user per day (settable 1–500); over budget sends one notice and falls back to rules/cache |
| Tool routing | `routeToTools` recognizes `管理订阅`, repo references, health questions, deep-dive/intro questions; tool loop max 3 steps, 15s timeout; no user key / loop failure / empty result → ordinary search; `深挖` without a repo asks directly |
| Query parsing | `parse-query` fields: `intent/languages/keywords/period/minStars/sortBy/topN`; period `today/week/month/all` → 1/7/30 days/unbounded; `topN` clamped 1–25, default 10; negative `minStars` becomes 0; Chinese domain words map to English keywords; LLM results normalized before cache write; expired/bad values/DB errors all count as cache miss |
| Search SQL | Each keyword does ILIKE over `full_name/description/topics` (escapes `%_\`); multiple keywords are AND across keywords, OR across fields; languages `lower(language) IN (...)`; `minStars` filter; sort `stars_delta` / `stars` / `new` (`is_new desc, rank asc`); `distinct on (full_name)` + `limit topN`; results overwrite `search_caches` so `收藏 N` matches the current list |
| Empty-result fallback | Empty and keywords present → query once more without keywords and explicitly say "没找到 X，先看本周总榜"; still empty → `EMPTY_RESULT_REPLY`; retry path does not use news cards, only numbered text |
| Cards / text / key hints | news ≤8 items, `sendWeComNews` failure auto-falls back to numbered text; text cap 1900 UTF-8 bytes trimmed from the tail; no key with `wantsModel` and under budget → one key hint (7-day cooldown); user-key parse failure → failure hint (24h cooldown) |
| Any exception | Returns fixed `ERROR_REPLY`; send failure only logs, never throws or recurses |

<a id="flow-association"></a>
### 6. Opportunities (associative recommendations)

Code: `src/agent/association.ts`, `src/agent/attention.ts`, `src/agent/association-cache.ts`, `src/agent/association-archive.ts`, `src/agent/association-command.ts`, `src/wecom/opportunity.ts`, `src/panel/opportunity-shuffle.ts`

```mermaid
flowchart TD
  A["WeCom 机会 / 下一步 etc."] --> B["handleAssociation: buildAssociations(limit 3)"]
  B -->|"Throws"| FB["Return false → legacy opportunity pool handleOpportunities"]
  B --> C{"No extraThemes and no exclude?"}
  C -->|"Yes"| D{"association cache hit?<br/>user × Beijing day"}
  D -->|"Yes"| E["Return first limit cached items"]
  D -->|"No"| F
  C -->|"No"| F["Load attention + subscriptions (when no extra)<br/>attention read failure → throw to degrade to legacy pool"]
  F --> G["Build themes: attention repo name tokens + saved directions (when no extra) + extraThemes<br/>filter length<3 / stop words / weight 2; no themes → []"]
  G --> H["Candidate SQL: repos.full_name/description ILIKE themes (no star pre-cut)"]
  H --> I["Per-item filters: attention seen/favorited, exclude, shown in archives on other days<br/>theme miss, suppressed language → skip"]
  I --> J["Score: theme.weight × starFactor + clamp(tasteWeight, ±3)<br/>star >200k → 0.7; <1k → 0.85; else 1"]
  J --> K["Co-occurrence expansion: attention seeds on the same day's board, neighbor repos score=0.6<br/>exclude seen/candidates/cross-day shown"]
  K --> L["Sort by score desc; empty → []"]
  L --> M{"skipLlm or ranked.length ≤ limit<br/>or top ≥ item[limit+1] × 1.5?"}
  M -->|"Yes"| N["Rule top limit items; add rule reason + Chinese summary (cache first)"]
  M -->|"No"| O["Rule Top20 (descriptions cut to 60 chars) to LLM semantic rerank<br/>input also includes seen repos/user profile/suppressed directions"]
  O -->|"LLM failed/empty"| N
  O -->|"Selection returned"| P["LLM choices + fill to limit with rule results<br/>empty slots use rule reasons"]
  N --> Q["persist: no extraThemes and no exclude writes today's cache<br/>no extraThemes writes 14-day archive"]
  P --> Q
  Q --> R{"Result empty?"}
  R -->|"Yes"| S["WeCom asks for an interest direction and setPending(interest)"]
  R -->|"No"| T["Send 机会 news card"]
  U["User answers interest direction (pending interest)"] --> V["parseInterest; failure → ask to rephrase<br/>success → buildAssociations(extraThemes) → send card"]
  W["H5 shuffle"] --> X{"shuffle gate: 2s cooldown, max 3/day<br/>DB read error fail-open"}
  X -->|"Rejected"| X1["429 / limit text"]
  X -->|"Allowed"| Y["Read 14-day archive, exclude all; buildAssociations(skipLlm=true)<br/>empty → do not consume a count; success → takeShuffle"]
```

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Entry degradation | `handleAssociation` returns `false` to the legacy opportunity pool only when it **throws**; empty candidates are a normal result and instead ask for an interest direction with `pending kind=interest` |
| Cache | Read only when there are no extraThemes and no exclude; key is "user × Beijing day"; bad values/expired/read error count as miss; `shuffle` uses exclude so it neither reads today's cache nor writes it, but does write the archive |
| Attention and themes | Attention merges clicks + favorites (`0.5^(days/30)` decay, clicks carry a session boost; weights computed on read, not stored); seen/favorited repos, exclude, and repos shown in archives on other days are excluded; themes come from repo-name tokens (length ≥3, stop words removed) + saved directions (weight 2) + explicit answer directions |
| Scoring and co-occurrence | Theme words scan the whole table with `full_name`/`description` ILIKE (no star pre-cut); star factor >200k→0.7, <1k→0.85, else 1; taste weight clamped to ±3; co-occurring repos score=0.6 with matchedTheme="共现" |
| Semantic rerank gate | `skipLlm`, candidates ≤ limit, or top score ≥ item[limit+1] × 1.5 → return rule results directly; otherwise only Top20 (description cut to 60 chars) goes to the LLM; LLM failure/empty falls back to rule results; if the model picks fewer than limit, rule results fill the rest |
| Summaries | Final items get Chinese summaries; `shuffle` uses `summaryChoice=none` and only reads the 180-day cache, never waiting on a model round-trip |
| Legacy opportunity pool | Old `opportunity-pool` is only a fallback when association throws (reads last 2 days; scoring/quota/filtering kept); not the main path |
| Shuffle | Panel `shuffle` first passes the gate (2s cooldown, 3/day, read failure fail-open), reads 14-day archive and excludes all, with `skipLlm=true`; empty result does not consume a count; only success calls `takeShuffle` |
| H5 opportunity page | Reads 14-day archive (today first, history after; cross-day dedup by fullName keeping the latest archive; today's block folds top 3); three tarot cards on top; growth card and "My tarot" live on the "Me" page; no archive shows newcomer guide + top 3 trending |

<a id="flow-panel"></a>
### 7. H5 panel access and new-device verification

Code: `api/panel.ts`, `api/join.ts`, `src/panel/access.ts`, `src/panel/session.ts`, `src/panel/approval.ts`, `src/panel/token.ts`

```mermaid
flowchart TD
  A["/api/panel request"] --> B{"Method GET / POST?"}
  B -->|"No"| B1["405"]
  B -->|"Yes"| C["Set security headers: XFO DENY / CSP frame-ancestors none<br/>private no-store / no-referrer; resolve language"]
  C --> D{"view=og-pixel or view=go?"}
  D -->|"Yes"| D1["Public branch: signature check → avatar pixelation / identicon fallback / transparent PNG<br/>or signed 302 to github.com, async click record; failures each fall back"]
  D -->|"No"| E{"Panel token signature/expiry/version?"}
  E -->|"Invalid"| E1["302 /api/join?from=panel (promo page)"]
  E -->|"Valid"| F["view=approval-status runs before version check<br/>no cookie → none; read state → pending/approved/denied/expired<br/>DB error → 503"]
  F --> G{"getPanelVersion equals token.v?"}
  G -->|"No"| E1
  G -->|"Yes"| H["checkPanelAccess:<br/>1 device already bound to this token (token binding includes sidHash) → allow<br/>2 device confirmed within 90 days → bind this token (max 8 devices) → allow or full<br/>3 non-navigation request → promo (send no messages)<br/>4 navigation request → waiting"]
  H -->|"allow / full / promo / unavailable"| H1["allow sets 90-day session cookie<br/>full → 409 device limit; promo → promo page; unavailable → 503"]
  H -->|"waiting"| I["302 /api/join?t=token"]
  I --> J{"GET without verify=1?"}
  J -->|"Yes"| J1["Public Join page + owner-only verification entry<br/>private no-store; no verification code sent"]
  J -->|"No: verify=1 or POST"| K["handleVerify: validate token + version; invalid/expired version falls back to normal Join page"]
  K --> L{"Action"}
  L -->|"GET verify=1"| L1["Render verify page and read this device's state only<br/>already approved → allowDevice; never auto-send code"]
  L -->|"POST action=resend"| L2{"Within 60s throttle?"}
  L2 -->|"Yes"| L3["Reply wait, send no message"]
  L2 -->|"No"| L4["beginApproval: existing approved/denied/waiting handled by state<br/>otherwise generate 6-digit code, write pending (3 min) + latest<br/>send WeCom verification code; send failure cancelApproval"]
  L -->|"POST default: submit 6-digit code"| M{"Has pulse_pending cookie<br/>and input is 6 digits?"}
  M -->|"No"| M1["Format / session-expired hint"]
  M -->|"Yes"| M2["verifyApprovalCode: wrong increments attempts<br/>5 wrong → invalidate pending+code; correct → approved"]
  M2 -->|"approved"| N["allowDevice:<br/>addPanelBinding max 8 devices; rememberPanelDevice 90 days<br/>set pulse_panel cookie; 302 /api/panel?t=token"]
  M2 -->|"wrong / too_many / denied / expired"| M3["Verify page shows remaining attempts or asks to get a new code"]
  K -->|"Exception"| O["POST → 503 page; GET → continue trying to fall back to Join page"]
```

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Panel token | 7-day TTL, HMAC-signed; payload has userid/expiry/version; if `getPanelVersion(userid)` does not match → redirect to promo page (resetting links invalidates old ones immediately) |
| Device admission | Device already bound to this token is allowed immediately; a device confirmed within 90 days auto-binds the new token (max 8 devices per token), full → 409; non-navigation requests (`sec-fetch-mode != navigate` and not UA+Accept) → promo, no rendering and no messages; DB error → 503 (fail-closed) |
| First open on a new device | `waiting` 302 to `/api/join?t=…`; a Join GET with a valid token shows the public join page + "我是链接主人，验证这台设备" entry, response headers `private, no-store` + `no-referrer`; no code sent |
| Verification code | Only GET `verify=1` renders the verify page; only POST `action=resend` sends the WeCom 6-digit code; 60s throttle per user; pending 3 minutes; max 5 wrong attempts per pending; code bound to tokenHash+sidHash so entering it from another device fails |
| Device binding success | `addPanelBinding` max 8 devices; `rememberPanelDevice` 90 days; sets `pulse_panel` HttpOnly/Secure/SameSite=Lax cookie (Path=/api/panel, 90 days); 302 back to panel |
| Panel pages and legacy paths | Legacy view GET 301 to the matching mobile tab (overview/opportunities→opportunity, history→trending, favorites→favorites, memory/settings/tracking/checkup→account); unknown tab → opportunity |
| Page data fallbacks | Trending: if today's snapshot is missing, look back up to 2 days and label the date, still none → empty state; observation/worth-reading only read cache, read failure hides without error; opportunity archive/tarot read failures degrade to empty or newcomer guide; favorites and stars in the next section |

<a id="flow-favorites"></a>
### 8. Favorites and star backfill

Code: `src/panel/mobile-data.ts`, `src/panel/mobile-view.ts`, `api/panel.ts`, `src/github/stars.ts`, `src/github/oauth.ts`, `src/github/token.ts`, `api/oauth-github.ts`

```mermaid
flowchart TD
  A["Open panel Favorites tab"] --> B["mobileFavorites: favorites leftJoin repos<br/>matched by lower(fullName), newest first, 20 per page"]
  B --> C["Local fallback first: today's snapshot Chinese summary → repo-zh → repos row<br/>stars = row stars ?? snapshot stars ?? 0"]
  C --> D{"loadBindingAuth"}
  D -->|"unbound / expired"| D1["Generate bind link (returnPath=current favorites page)<br/>empty state: prompt to bind; non-empty: top bind-note + rebind button"]
  D -->|"ok"| D2["userToken usable<br/>(auto-refresh with refresh_token within 5 min of expiry, conditional write-back)"]
  D1 --> E
  D2 --> E["needStars = items on this page with stars ≤ 0"]
  E --> F{"needStars empty?"}
  F -->|"Yes"| K
  F -->|"No"| G["backfillFavoriteMeta: first up to 20 repos"]
  G --> H{"Has userToken or operator GITHUB_TOKEN?"}
  H -->|"No"| I["Skip GraphQL → anonymous REST backfill"]
  H -->|"Yes"| J["One GraphQL query (2.5s): user token first, operator token otherwise"]
  J -->|"401/403"| J1["Mark rejected; REST candidates = operator token (if different) + anonymous"]
  J -->|"Other non-2xx / exception"| J2["Mark needRest; REST candidates = original token + operator + anonymous"]
  J -->|"200"| J3["Parse nameWithOwner/description/stars/language/url<br/>write in-memory result and queue upsert"]
  J1 --> I
  J2 --> I
  I --> J4["REST concurrency 4, 2.5s per repo:<br/>401/403 → try next candidate; 404/other failure → stop; success → parse and queue upsert"]
  J3 --> K
  J4 --> K["Merge metadata: fill stars only when stars≤0; write back to repos rows"]
  K --> L["At most 6 items still with stars≤0<br/>waitUntil ensureRepoMeta (skip if description exists; token order user→operator→anonymous)"]
  L --> M["Render: showZeroStars only when backfill explicitly returned meta for that repo<br/>otherwise never show unknown stars as 0"]
```

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Favorites page DB failure | `mobileFavorites` returns an empty page (total 0, page 1, pages 1) and does not throw |
| Binding state | `loadBindingAuth` resolves through `resolveGithubToken` into unbound / expired / ok: a v2 envelope auto-refreshes when ≤5 min from expiry and writes back conditionally; if refresh fails while the access token is still valid it keeps using the old token; concurrent refreshes claim via a conditional UPDATE on the old ciphertext, and a loser re-reads the winner's ciphertext; historical raw-token ciphertext stays legacy-compatible; both empty and expired states show clickable bind links; decryption/refresh failures never echo ciphertext |
| GraphQL backfill | Max first 20 repos; user token first, then operator `GITHUB_TOKEN`; 2.5s timeout; 401/403 → skip rejected token, try operator (if different) + anonymous; other failure/exception → fall back to REST |
| REST backfill | Concurrency 4; token candidate order built from failure type, 401/403 moves to next candidate, 404/other non-2xx stops; 2.5s per repo; success parses and writes `repos`, failure keeps whatever was obtained |
| Favorite/unfavorite API | `favorite`/`unfavorite` require a valid `owner/repo`; unbound/expired → 400 + `needBind` + auth URL (return to current tab); 10s per-repo cooldown; already-synced favorite returns 200 without external request; `favoriteRepo` writes local first then stars GitHub: `auth_failed` keeps local + 200 success text + bind entry, `sync_failed` keeps local + notice; `unfavorite` failure/auth_failed both 400, `auth_failed` attaches bind entry; success returns remaining count and pages (stats failure may be empty) |
| OAuth binding | `绑定` generates a 10-minute state (16-byte random nonce stored as `oauth_state_<nonce>`; only same-site returnPath accepted) → GitHub authorize (scope `public_repo` only); callback missing params/invalid or expired state → 400 with zero writes; the first callback atomically claims via a conditional UPDATE (`status is null` + not expired) to `processing`, so duplicate/concurrent callbacks never exchange twice: completed states (30-minute completion marker) return the success page directly, in-flight ones poll for the completion marker and return 409 on timeout; exchange failure, missing subscriber or DB write failure releases the claim back to no status (keeping the original state expiry), and error branches `console.warn` the actual message without ever printing code/token/state; success writes `githubTokenEnc` (AES-256-GCM encrypted v2 JSON envelope: access/refresh token + expiry timestamps) and `githubLogin`, then the completion marker, and tries importing up to 100 starred repos (import failure does not affect binding) |
| Star display | When a favorite row has no `repos` metadata, fall back to "snapshot Chinese summary → repo-zh → repos row"; only a real GraphQL/REST result allows showing an explicit 0★ (`showZeroStars`); unknown stars are never shown as 0; remaining ≤6 items run `ensureRepoMeta` asynchronously once more |

<a id="flow-email"></a>
### 9. Email: subscribe, confirm, push, unsubscribe

Code: `api/subscribe.ts`, `api/email-confirm.ts`, `api/email-settings.ts`, `api/email-unsubscribe.ts`, `src/email/push.ts`, `src/email/send.ts`, `src/email/preferences.ts`

**9.1 Subscription and confirmation**

```mermaid
flowchart TD
  A["GET /api/subscribe"] --> A1["Subscription form"]
  A1 --> B["POST email"]
  B --> C{"emailConfigured?<br/>RESEND_API_KEY + EMAIL_FROM"}
  C -->|"No"| C1["503 not available yet"]
  C -->|"Yes"| D{"Valid email format?"}
  D -->|"No"| D1["400"]
  D -->|"Yes"| E{"Same email within 10-minute cooldown?"}
  E -->|"Yes"| E1["Neutral 200 page, no email sent"]
  E -->|"No"| F{"Daily confirmation email quota (50) full?"}
  F -->|"Yes"| F1["429"]
  F -->|"No"| G{"Existing record state"}
  G -->|"confirmed + active"| G1["Send management email (settings + unsubscribe links)"]
  G -->|"confirmed + inactive"| G2["New confirmToken, send resume-confirmation email (48h)"]
  G -->|"New email / unconfirmed"| G3["Insert or update confirmToken + confirmSentAt, send confirmation email (48h)"]
  G1 --> H["invalidateDueState; neutral 200"]
  G2 --> H
  G3 --> H
  G1 -.->|"Send fails"| I["Roll back confirmToken/confirmSentAt; release quota; 502"]
  G2 -.-> I
  G3 -.-> I
  J["GET /api/email-confirm?t=token"] --> K{"token exists, unused, and confirmSentAt within 48h?"}
  K -->|"No"| K1["404 invalid/used or 400 expired"]
  K -->|"Yes"| L["Atomic UPDATE confirmed=true + active=true + confirmToken=null<br/>0 rows returned → 404"]
  L --> M["invalidateDueState; try sending one digest email immediately<br/>(only when snapshot exists and selection non-empty; failure only logged)"]
  M --> N["On success set lastSentAt to today's 00:00 Beijing"]
```

**9.2 Email push `pushEmailDigests` and settings/unsubscribe**

```mermaid
flowchart TD
  P0["pushEmailDigests called when cron is due"] --> P1{"emailConfigured?"}
  P1 -->|"No"| P2["Return 0/0/0"]
  P1 -->|"Yes"| P3["Take active + confirmed email subscribers"]
  P3 --> P4{"Current Beijing time outside 09:00–18:00?"}
  P4 -->|"Yes"| P5["Skip whole round, all skipped"]
  P4 -->|"No"| P6{"snapshot available?<br/>passed by caller or getDailySnapshot"}
  P6 -->|"No"| P5
  P6 -->|"Yes"| P7["dailyCap 300; runCap 50; iterate rows"]
  P7 --> P8{"Remaining daily quota or this-run quota ≤0?"}
  P8 -->|"Yes"| P9["Skip rest of this round"]
  P8 -->|"No"| P10["Preferences: pushTime (09:00–17:00 hourly)<br/>intervalDays (1/2/3/7)"]
  P10 --> P11{"now ≥ pushTime and calendar-day eligible?"}
  P11 -->|"No"| P9
  P11 -->|"Yes"| P12{"Atomic claim (active, confirmed, due) succeeds?"}
  P12 -->|"No"| P9
  P12 -->|"Yes"| P13["Read this email's push history; select via selectEntriesForPreferences<br/>filter by dedup into fresh"]
  P13 --> P14{"fresh empty?"}
  P14 -->|"Yes"| P15["Select again without dedup (rather repeat than send empty)"]
  P14 -->|"No"| P16
  P15 --> P16{"items still empty?"}
  P16 -->|"Yes"| P17["rollbackClaim (failed=false); skipped"]
  P16 -->|"No"| P18["renderDigestEmail + sendEmail (Resend)<br/>List-Unsubscribe + One-Click headers"]
  P18 --> P19{"Send succeeded?"}
  P19 -->|"Yes"| P20["sent+1; recordEmailPush; bumpDailySent; reset consecutive failures"]
  P19 -->|"No / exception"| P21["failed+1; rollbackClaim (failed=true)<br/>consecutive failures +1; 5th → active=false; restore lastSentAt"]
  P20 --> P22["Wait 250ms gap, next"]
  P21 --> P22
  P9 --> P22
  P22 --> P7
  Q["/api/email-settings?t=unsubToken"] --> Q1["GET/POST validate token; update preferences; invalidateDueState"]
  R["/api/email-unsubscribe?t=unsubToken"] --> R1["GET: active → confirmation page; inactive → done page<br/>POST: active=false + invalidateDueState; RFC8058 one-click returns 200 even with unknown token"]
```

| Condition / threshold | Behavior and fallback |
| --- | --- |
| Subscription entry | 10-minute cooldown per email; max 50 confirmation/management emails per day; neutral page whether it succeeds or fails, to avoid revealing whether an email exists; send failure rolls back token and quota and returns 502; missing email configuration → 503 |
| Confirmation link | Valid 48 hours; `confirm` uses a conditional UPDATE to prevent concurrent duplicate confirmation; after confirming it tries to send one today digest immediately, digest failure does not affect confirmation; `confirmed+inactive` users resubscribing get a "resume confirmation email" |
| Push master switches | Not `emailConfigured` returns immediately; only `active+confirmed`; outside 09:00–18:00 Beijing skips the whole round; **snapshot null skips the whole round (email has no per-user legacy builder fallback like WeCom)**; daily cap 300, max 50 per run, 250ms between emails |
| Email personalization | Preferences: pushTime 09:00–17:00 hourly (send window 09:00–18:00), intervalDays 1/2/3/7, digestCount 5/10/15/20 (default 15), languages/keywords/topics; only the shared selection layer + 7-day push history dedup; if everything is deduped → **select again without dedup**; still empty → roll back claim and skip; does not apply WeCom's growth/favorite/suppressed-taste hard filters |
| Delivery and failure | `sendEmail` retries network errors and 5xx/429 once (250ms); on success records push history, daily counter, resets consecutive failures (each swallows its own write error); exceptions before/during send roll back claim, increment consecutive failures, 5 in a row auto `active=false` (restores previous `lastSentAt`) |
| Settings and unsubscribe | Settings page accepts only whitelist values; invalid fields 400; unsubscribe GET active shows confirmation page, inactive shows done page; POST idempotently sets `active=false` and invalidates due cache; RFC 8058 one-click POST returns 200 even with unknown token |
| Email rendering/links | Pixel-style inline HTML; includes settings, unsubscribe and join links; when default `PUBLIC_BASE_URL` cannot be resolved falls back to request host; legacy `weeklyOpportunities` in preferences is only kept for stored data and no longer attaches opportunity cards |

<a id="edge-notes"></a>
## Edge cases worth checking when reading the maps (current behavior)

These are branches that **actually exist in the code and are easy to assume are already handled** — useful as the next gap-checking list:

- **WeCom and email filter differently**: email only applies the shared selection layer + 7-day dedup, not WeCom's growth gate (new or Δ≥100), favorited/starred exclusion, or suppressed languages; and when all email candidates are deduped it falls back to "un-deduped selection", while WeCom may stay silent or send a quiet note.
- **Claim retention**: WeCom with empty `entries` (whether silent or ≥3-day quiet note) does not roll back `last_digest_at`; only exceptions/send failures do. If the function is hard-killed by the runtime the claim also cannot be rolled back until the next interval.
- **Snapshot build lock is fail-open**: lock DB errors and the 90s wait timeout both build locally; this may duplicate model spending; empty `items` are not cached, so the next request tries to build again.
- **Direction filter never empties a digest**: when no direction matches, `selectEntriesForPreferences` falls back to the original list; keywords only change order, never drop items.
- **Today's observation is fail-closed**: history read failure returns immediately (no generation, no cache write); cron elapsed ≥30s skips; repo/theme candidates require `historyDepth ≥2`, multi-source requires source history depth ≥2; empty model output, <2 valid lines or message >800B are not sent; panel only reads the archive and never triggers generation.
- **Empty association is not an exception**: empty candidates ask for an interest direction and wait on `pending interest`; only `buildAssociations` throwing falls back to the legacy opportunity pool. Explicitly answered directions are not written to the archive; `shuffle` does not write today's cache but does write the archive.
- **Panel new device**: GET verify page never auto-sends codes; non-navigation requests go straight to promo; the code is bound to `tokenHash + sidHash`, so the same code on another device fails; 5 wrong attempts invalidate the pending, 60s resend throttle, 3-minute expiry.
- **Favorite stars**: unknown stars are kept distinct from a real 0★ (`showZeroStars` only when backfill actually returned metadata); after a GraphQL 401/403 the rejected token is not reused for REST — it tries the operator token then anonymous; `ensureRepoMeta` only fetches when description is empty.
- **Email snapshot missing skips the whole round**: `pushEmailDigests` has no per-user `buildDigestWithEntries` fallback like WeCom; when today's snapshot is null all email subscribers skip this round until a tick can build the snapshot.
- **Global parse cache for user keys**: users without a key go straight to `fallbackParse` and do not read the shared `parse:v1` cache; only users with a key read/write the cache; after exceeding the budget (default 50/day) they also fall back to rules and get a notice only on the first time that day.
- **`REPO_SUMMARY_MODE=off` is not zero-model**: short/long summaries and fit are disabled, but the daily Abstract still calls the operator model once; cached values remain readable.
- **GitHub binding and renewal**: reloading the same callback link returns the success page within the 30-minute completion marker; concurrent duplicate callbacks wait for the completion marker (about 10×150ms, 409 on timeout) and never exchange twice. Refresh happens 5 minutes early with a conditional UPDATE claiming on the old ciphertext; a loser re-reads the new ciphertext and uses the winner's token. A failed refresh still uses the old access token while it is valid, and asks for rebinding only after expiry; releasing a claim only applies while status is `processing`.
- **Legacy GitHub bindings**: raw-token ciphertext from before the upgrade is read-only legacy-compatible and has no refresh credential, so after the access token expires (8 hours when Token expiration is enabled on the GitHub OAuth App) or returns 401 the user must still send `绑定` again; only new bindings write the v2 envelope.
- **repos.topics conflict update**: `repos.topics` is `jsonb`; both star import and panel metadata backfill use `jsonb_array_length` (not `cardinality`).

<a id="config"></a>
## Configuration

### Two kinds of GitHub tokens

| Purpose | Who provides | Where configured | Notes |
| --- | --- | --- | --- |
| Server-side topics enrichment / public API (`src/github/run-enrich.ts`, `src/github/enrich.ts`, tracking baseline, etc.) | Deployer | `GITHUB_TOKEN` in Vercel/Actions (optional) | Only affects GitHub API rate limits; runs without it too (Actions may fall back to its injected token); also the fallback for favorite metadata backfill when the user token is missing |
| End-user favorite star sync | The user, no manual token entry | No env var: `绑定` → GitHub OAuth (scope `public_repo` only) | After callback, AES-256-GCM encrypts a v2 JSON envelope (access/refresh token + expiry timestamps) into `subscribers.github_token_enc`; the access token auto-refreshes with its refresh_token within 5 minutes of expiry and writes back conditionally; used to read/change stars, browse favorites, tool-call fallback; historical raw-token ciphertext stays compatible; changing `TOKEN_ENCRYPT_KEY` invalidates all old ciphertext and requires rebinding |

Users should never paste their own token into chat. For GitHub OAuth callback idempotency (atomic claim + 30-minute completion marker), automatic token renewal, state expiry/failure handling and compatibility with Token expiration off, see [docs/deploy.md](docs/deploy.md) and `src/github/token.ts`.

### Models

- **Operator model** is used for the daily snapshot, observations, association rerank, weekly review and other background jobs. The active chain prefers the admin-switched chain in DB (`llm:chain:v1`, max 5 entries), else the explicit `LLM_PROFILE` chain, else the default free chain (keeping only free profiles that have keys: `zhipu-flash → zhipu-lite` with `ZHIPU_API_KEY`, models `glm-4.7-flash` / `glm-4.5-flash`; and `openrouter-nemotron-super → openrouter-nemotron-nano` with `OPENROUTER_API_KEY`). When the chain is empty it falls back to the legacy single-model `LLM_PROVIDER/LLM_MODEL/LLM_API_KEY` path; within a chain failures try the next entry. Before an admin switch is saved, a 1-token probe request is sent; on failure the write is skipped and the old chain stays.
- **User interactive model** uses the user's own key (`设置模型`, stored AES-256-GCM encrypted); without a key there are zero model calls, only rule parsing + search; interactive limit defaults to 50 calls/day (settable 1–500), and exceeding it sends a notice once that day.
- Without a user key, ordinary search uses `fallbackParse`; only with a key does it read/write the shared parse cache `parse:v1`; the tool loop only runs with a user key (max 3 steps, 15s).
- After switching provider/model look for logs `[llm] provider=… model=… input_tokens=… output_tokens=…`; failure diagnostics write `llm:last-error` in `kv_cache` (6-hour TTL, sensitive strings redacted).
- `REPO_SUMMARY_MODE=off` disables model generation of short summaries, long summaries and "fit" (cached values still readable; Abstract still runs).

```bash
LLM_PROVIDER=zhipu          # or set LLM_PROFILE to choose a profile chain
LLM_API_KEY=...
LLM_MODEL=glm-4.7-flash
# LLM_PROFILE accepts a chain (max 5 entries), e.g.:
# LLM_PROFILE=zhipu-flash,deepseek-chat,anthropic-sonnet
# Built-in profiles live in src/agent/llm-profiles.ts (e.g. zhipu-flash=glm-4.7-flash,
# zhipu-lite=glm-4.5-flash, openrouter-nemotron-super/nano,
# deepseek-chat=deepseek-flash, vercel=deepseek/deepseek-v4.1-flash, anthropic-sonnet=claude-sonnet-4-6)
# Default free chain: ZHIPU_API_KEY -> zhipu-flash/zhipu-lite
# With OPENROUTER_API_KEY, two OpenRouter free backups are appended at the end
```

Built-in `LLM_PROVIDER` values (15, including `custom`):

| LLM_PROVIDER | Protocol / built-in endpoint (`LLM_BASE_URL` overrides any of them) |
| --- | --- |
| `anthropic` | Anthropic SDK (official default) |
| `openai` | OpenAI-compatible `.chatModel()` (default `https://api.openai.com/v1`) |
| `deepseek` | OpenAI-compatible `.chatModel()` (default `https://api.deepseek.com`) |
| `ali` | OpenAI-compatible `.chatModel()` (default international endpoint `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`; mainland accounts point `LLM_BASE_URL` at the same-region endpoint) |
| `mimo` | Anthropic-compatible `https://api.xiaomimimo.com/anthropic` |
| `vercel` | OpenAI-compatible `https://ai-gateway.vercel.sh/v1` (Vercel AI Gateway / Token Pass) |
| `zhipu` | `https://open.bigmodel.cn/api/paas/v4` |
| `moonshot` | `https://api.moonshot.cn/v1` |
| `doubao` | `https://ark.cn-beijing.volces.com/api/v3` |
| `siliconflow` | `https://api.siliconflow.cn/v1` |
| `openrouter` | `https://openrouter.ai/api/v1` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `ollama` | `http://localhost:11434/v1` |
| `opencode` | OpenAI-compatible `https://opencode.ai/inference/go/openai/v1` (with the `x-opencode-session` header) |
| `custom` | No built-in endpoint; `LLM_BASE_URL` is required (OpenAI-compatible) |

Provider names are case-insensitive and trimmed; `LLM_BASE_URL` overrides the built-in endpoint (`custom` requires it). The legacy `LLM_PROVIDER` path is now just a "synthetic profile" looked up in `LEGACY_PROVIDERS`: except `anthropic`/`mimo` (Anthropic SDK), everything goes through `@ai-sdk/openai-compatible` `.chatModel()` — the same `buildProfileModel` adapter as the profile chain; `aliases` / `headers` / `keyEnvs` (read directly from env, no `config.ts` edit needed) are data too. `vercel` uses a Vercel AI Gateway key (`AI_GATEWAY_API_KEY`, `vck_` prefix; Token Pass featured models such as `deepseek/deepseek-v4.1-flash` draw on the subscription allowance at list price; that gateway only supports chat/completions, and the code pins `.chatModel()`).

### Other environment variables and deployment

For full environment variables, Neon, Resend, Cloudflare Worker, Vercel Cron and domain setup see [docs/deploy.md](docs/deploy.md). This repo never commits `.env*` or any keys; the Cloudflare Worker primary trigger calls `/api/cron-push-digest` every 30 minutes (Bearer `CRON_SECRET`), and `vercel.json` keeps two extra Vercel Crons at 09:00/10:00.

<a id="dev"></a>
## Observability, evals and development

### Observability

Two read-only endpoints, authenticated with `CRON_SECRET` (`?secret=` or `Authorization: Bearer`):

- `GET /api/trace`: which path each message took, latency and tool steps; writes `agent_runs`, falling back to `kv_cache` (7-day TTL) when the migration is missing or writes fail.
- `GET /api/metrics?days=7`: message volume, success rate, p50/p95, route mix, parse source, independent users and tool error rate; `&format=html` gives a phone-friendly page.
- Tool calls also write `tool_calls` (only tool name, argument hash, status and latency); metrics and trace are not on the business read path and only log write failures.

### Evaluation gate

The 122 golden cases in `evals/golden/` (routing 80, parsing 34, tools 7, answers 1) reuse production functions directly — no second implementation:

- `npm run eval:ci`: offline deterministic metrics (routing/tools/groundedness 1.0, rule false-positive 0, parse ≥0.95, regressions 0), exits non-zero if any fails; CI has no secrets, no network, no model calls.
- `npm run eval:llm`: local subjective model scoring, not part of CI.
- Whenever you change the inducing prompt in `parse-query.ts`, bump the `parse:v1` cache prefix; details in [docs/evals.md](docs/evals.md).

### Directory overview

```text
api/                  12 Vercel functions (panel, WeCom callback, cron, join, subscribe/email, oauth, metrics, trace)
src/agent/            Core outside routing: digest, digest-snapshot, parse-query, search, llm, association, tools…
src/wecom/            WeCom callback crypto, router, onboarding, reply, commands and cards
src/panel/            H5 panel access control, sessions, approvals, mobile data/views, pixel rendering
src/email/            Resend sending, preferences, rendering, push
src/github/           GitHub API / OAuth / stars / enrich
src/sources/          HF / GitHub Search / HN / Lobsters multi-source
src/opportunities/    Legacy opportunity pool (fallback when association errors)
src/scraper/          GitHub Trending scraper
src/observability     trace / metrics / tool call instrumentation
evals/                Golden cases and deterministic evals
tests/                Vitest unit tests (incl. failure/degradation and boundaries)
docs/                 deploy / evals / ADR (12 design trade-offs)
```

### Docs and ADRs

- Deployment and integration: [docs/deploy.md](docs/deploy.md)
- Project intro deck: [Pulse-Intro.pptx](Pulse-Intro.pptx) (12 slides, with speaker notes)
- Eval guide: [docs/evals.md](docs/evals.md)
- Design trade-offs (12 ADRs): [docs/adr/README.md](docs/adr/README.md); a good starting point is [0012 attention-driven associative recommendations](docs/adr/0012-attention-driven-association.md) (full numbering in the ADR directory)
- Generated static diagram: `npm run docs:architecture`, outputs `docs/assets/architecture.svg` and `docs/assets/architecture.png`

---

<p align="center"><sub>Built on WeCom, Neon, Vercel and the open-source model ecosystem. ⭐ If Pulse is useful to you, a Star is welcome.</sub></p>
