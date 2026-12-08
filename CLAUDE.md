# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 模型协作（把仓库交给别的模型时读这一节）

本仓库 2.6 GB / 5.5 万文件，是打包产物仓库，**不能整包交给外部模型**。协作端是 2 vCPU / 无 GPU / 可用内存 ~6.8 GiB / 磁盘 ~19 GB / 默认断网 / 单文件多模态硬顶 100 MB 的 Linux 非 root 沙箱，验不到 Windows 原生 GUI、真实 Key 联调、签名打包与付费接口实扣。

**规则正文在 `docs/collab/`**（`README.md` 是入口，`tiers.json` 是机器可读的分层定义）。本节的摘要必须与那边一致，改规则改那边。

### 分层

| 层 | 内容 | 上限 |
|---|---|---|
| L0 交接层 | `docs/collab/**`、任务书 | 40 文件 / 3 MB，恒随包 |
| L1 代码层 | `resources/server/{server.js,lib,.next,public}`、`resources/rules`、`tools/`、`docs/`、根 `main.js`/`preload.js` | 9 000 文件 / 120 MB |
| L2 运行时层 | 两处 `node_modules`，打 `runtime.tar` 后切片 | 900 MB |
| L3 资源层 | `资料` `角色` `bundled-content` `avatars` `T1/T3/T4`，可多选 | 12 000 文件 / 400 MB |

单文件硬顶 90 MB（运行时上限 100 MB，留 10 MB 余量）；一包总量 3 GB。

### 出包

```bash
node tools/build-collab-pack.js --tier l0,l1 --id <id>              # 预演，看门禁
node tools/build-collab-pack.js --tier l0,l1 --id <id> --write      # 过门禁出包
node tools/build-collab-pack.js --tier l0 --narrow --include <path> --id <id> --write
node tools/build-collab-pack.js --verify tmp/collab-packs/<id>      # 收包复验
```

- 输出固定在 `tmp/collab-packs/<id>/`（已 gitignore）。**子进程别往 `outputs/` 出**：`outputs/`、`docs/`、`tools/`、`resources/` 挂着显式 Medium 完整性标签，`node`/`pwsh` 的 token 是 Low IL，往里写直接 `EPERM`（是完整性标签问题，不是 ACL，见 `docs/reviews/2026-12-01-沙箱权限与outputs清理执行记录.md` §3）。要出到 `outputs/` 得 `--out` 指定并在完全权限会话里跑。DSH 的 `write`/`edit` 文件工具不走子进程，能正常写 `docs/`。仓库根的 `win-unpacked/` 曾同样带 Medium 标签，删/改名必须提权；该目录已于 2026-12-08 移入回收站。
- 工具**只读仓库、只写新目录**，从不移动/删除既有文件，可安全重跑（`--force` 覆盖同名 id）。
- `resources/settings.json` 与 `set.json` 不进包，替换为脱敏的 `settings.example.json` / `set.example.json`（`<REDACTED>`）；门禁另有 `sk-`/`AQ.`/`gh*`/`PRIVATE KEY` 明文扫描。

### 任务书与验收

用 `docs/collab/TASK-BRIEF.template.md`。验收**必须分两栏**：「协作端必须跑通的命令（含期望退出码，exit 2 = 跳过算过）」与「本机手工验收」，禁止用描述代替命令。防假通过要求贴命令原文与输出尾部，不贴截图。

### 并发

按**写域不相交**并发：不同 `lib/` 子树可以并行，同文件必须串行；每方独立出包、独立交 `out/`，合并时按包来源分别审，不合成一个大 diff。并行超过 3 方时先写写域分配表进任务书。

### 收包与留痕

收包四件事：`--verify` → 复跑全部验收 → 全量读 `git diff` → 写 `docs/reviews/<date>-<主题>执行记录.md`（含 `--verify` 结论、复跑结果、删除路径与 `node tools/trash.js --restore <batch>` 回滚命令）。留痕格式见 `docs/collab/EVIDENCE.md`。

### 危险操作

删、移动、覆盖既有文件、重写 git 历史、重打包 asar、批量改写发布树（`release/win-unpacked/`）、改配置、提权、联网装包、花钱调用——一律先停下上报，格式是「要做：<动作+绝对路径> / 因为：<原因> / 备选：<回滚>」，等答复再动。判定表见 `docs/collab/DANGER-PROTOCOL.md`。删除一律 `node tools/trash.js`。

### 协作端一定会踩的地形

- `resources/server/package.json` 的 `scripts/` **不可运行**（没有 `scripts/` 目录），只当依赖清单看。
- 断网时 `npm i` 装不了；依赖用根 `package.json` 的 devDependencies 前置声明（`acorn` 用于精确定位语法错误，仓库里已带）。
- `资料/**` 的行尾被 `.gitattributes` 关掉了转换（哈希按 LF 算），解压别让它变成 CRLF。
- `.next/**` 是生成代码不是缓存，删了应用起不来。

## What this repo is

A **packaged Windows build artifact** of Socratopia (Electron + Next.js Socratic-tutoring app). There is no source tree and no build pipeline: everything under `resources/server/.next/` is compiled webpack output and root `main.js` is esbuild output. Edits are surgical patches to generated code, validated with `node --check`/acorn plus a co-located smoke test.

Hand-written files that are safe to edit as ordinary source: **`resources/server/server.js`** and everything under **`resources/server/lib/`**.

- Source repo (macOS): `socralab-app/v2`
- Sibling working copy: `E:\huanjing\sogeladi\Socratopia_2.0\Socratopia` — diff against it before editing unfamiliar code
- `AGENTS.md` covers the same ground for other agents
- `资料/` — world-lore source archive (see `资料/README.md`); `docs/shared-world-continuity/` — the world-continuity design set, anchored on its `WORKSTATE.md`

## Architecture

### Three layers, three different edit/restart rules

1. **Electron main** — `dist-electron/main.js` + `preload.js` inside `resources/app.asar`. Spawns the server, owns native APIs (API keys, PDF export, device id), exposes them as `window.electronAPI`. Root `main.js`/`preload.js` are the working copies of the same files (see "two copies" below).
2. **Next.js server** — `resources/server/server.js`, forked as a child process on `127.0.0.1:<dynamic port>` with `cwd = resources/server/`.
3. **React frontend** — compiled bundles in `resources/server/.next/static/chunks/`, rendered in a BrowserWindow.

### Two copies of the runtime

The repo root is the live runtime — you edit and launch it (`./Socratopia.exe`).

**`win-unpacked/`（已提交的发布快照）于 2026-12-08 移入回收站**（542 MB / 3307 个文件，git 跟踪 548 个；备份 `node tools/trash.js --restore 20261208-151636-e5f9`）。理由是它从不自动同步、只会滞后，公开仓库里躺 542 MB 无人维护的旧发行版不划算——它也没有 shippable 价值，因为 `Socratopia.exe` + `resources/app.asar` 在移动时会拆散成互不自洽的一对。

现在**完整的发布树只有 `release/win-unpacked`**（gitignore、可再生）。`tools/stage-clean-win-release.js` 从根单向拷贝一份白名单树过去：`node tools/stage-clean-win-release.js stage [source] [destination]`（默认目的地 `<source>/release/win-unpacked`，目的地 basename 必须是 `win-unpacked`）；`verify` 模式与 `tools/verify-clean-win-release.js <target>` 复验。直接拿 `win-unpacked` 当目的地会被拒（`source must not be inside destination`）。

```bash
node tools/stage-clean-win-release.js stage . release/win-unpacked
node tools/stage-clean-win-release.js verify release/win-unpacked
```

- 想恢复成"仓库里带一份快照"的旧形态：`node tools/trash.js --restore 20261208-151636-e5f9` 然后手工镜像 `release/win-unpacked` 过去（`cp -r`），再补 `resources/settings.json`、`set.json`。
- **`resources/settings.json` 与 `set.json` 不会进 staging。** 它被刻意排除（`forbiddenReleasePath`），所以 staged 树不带活密钥——但打包后的 server 读 `CONTENT_ROOT/../settings.json`，严格镜像会让它记录 `Could not load … using defaults` 并跑在没有 provider key 的状态。复验用的 `forbiddenStagedPath` 正好容忍这两条，其余照旧拒绝。
- 已知滞后偏差：staged 树按当前根生成（3330 文件），旧快照是 3307 文件，多出的是 `model-switch` 路由、`classroom/*`、`post-class-notes/v4/*`、`tts-cache-janitor` 等新模块，少掉的 6 个是已下线的 `daimon-bridge`、`kimi-*-provider`、`knowledge-source/route.js`、`close-reading-skill-menu.js`。此外根上还有两个 `.bak-note-v4` 残留文件会一并进包。

### The global-injection contract

`server.js` loads config and modules onto `global.*` before Next starts; compiled bundles that cannot `require()` a module read it from there instead. The module table is `server.js:881-900` (via `__loadOptionalGlobal__`), plus the config blocks at the top of the file and `__SOCRATOPIA_ROUTE_AUTH__` / `__SOCRATOPIA_REQUEST_AUTH__` / `__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__` around `server.js:905-930`.

| Global | Source |
|---|---|
| `__SOCRATOPIA_SETTINGS__` | `resources/settings.json` (endpoint, apiKeys) |
| `__SOCRATOPIA_SET__` | `resources/set.json` — role→model: `strong`, `weak`, `kb`, `premium`, `vision`, `ocrVision` |
| `__FS__`, `__PATH__`, `__RULES_DIR__` | `require("fs")`/`require("path")` handles and `resources/rules/` |
| `__SOCRATOPIA_ROUTE_AUTH__`, `__SOCRATOPIA_REQUEST_AUTH__`, `__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__` | `lib/route-auth.js`, `lib/local-request-auth.js`, `lib/account-request-context.js` |
| `__MODEL_ROUTER__`, `__ADAPTIVE_TEACHING_RUNTIME__`, `__ADAPTIVE__`, `__ADAPTIVE_CONCEPT_GRAPH__`, `__ADAPTIVE_DIAGNOSTICIAN__`, `__PRACTICE__`, `__PRACTICE_SOURCE__`, `__PRACTICE_TUTOR__`, `__RESUME__`, `__MD_CURSOR__`, `__PROGRESS_GUARD__`, `__CLASSROOM_TASK__`, `__EXERCISE_CONTEXT__`, `__KB_PROGRESS__`, `__LONG_REASONING__`, `__KNOWLEDGE_SOURCE__`, `__CLOSE_READING__`, `__VOICE_CATALOG__`, `__VOICE_EMOTION__` | matching `lib/` subsystem (all in the `server.js` table) |
| `__KB_DISTILL__` / `__KB_DISTILL_PREFETCH__`, `__KB_BUILDER_COORDINATOR__`, `__AUTO_ADVANCE__`, `__COMPANION_CONTINUITY__`, `__PDF_OCR_COORDINATOR__`, `__OCR_VISION_BUDGET__` | installed inline by the corresponding installer block in `server.js` |
| `__ASSETS__`, `__ASSETS_INDEX__`, `__ASSETS_SERIALIZE__` (`figureOrderGuide`), `__ASSETS_INTENTS__` | `lib/assets/{store,index,serialize,intents}.js` — `intents.js` materializes ```svg and ```interaction fences into `asset://` / `interactive://` anchors on the conversation write path; interactive figures ship as self-contained HTML validated by `lib/assets/interactive-runtime.js` and rendered client-side in an opaque-origin iframe (`data:` URL + `sandbox="allow-scripts allow-same-origin"`, driven by postMessage). The `book://` PDF-crop order, the textbook-figure asset kind and the page prefetcher were retired in 2026-11 (`docs/reviews/2026-11-下线教材裁剪与截屏入口.md`). `figureOrderGuide` is injected every turn and is the **single source** for *when* to order a figure — `resources/rules/rules_zh*.md` / `rules_en_classroom_compact.md` only point at it |
| `__CHAT_TRASH__` | `lib/chat-trash.js` — `DELETE /api/conversations` moves the chat file into `chats/.trash/` instead of unlinking (soft delete; the old unlink stays as the fallback). Inspect with `GET /api/conversations?trash=1` |
| `__THINKING_CAPABILITY__` | `lib/thinking-capability.js` — one place that decides whether a model may think at all, whether thinking may be switched **off**, and which thinking intensity to send. Toggle family (`/^(?:deepseek\|gpt-5\.6)/i`) accepts `thinking:{type:"enabled"\|"disabled"}`; the MiniMax-M3 family (`/^minimax-m3/i`) must be left on adaptive thinking (`thinking:{type:"adaptive"}` — `disabled` is rejected with HTTP 400 2013 and `enabled` is invalid for `MiniMax-M3`). Intensity comes from env `SOCRATOPIA_REASONING_EFFORT` (`low`/`medium`/`high`/`xhigh`/`max` pins it for every model, `default` asks every model for the provider default); unset ⇒ per-family default (owner-verified in live sessions 2026-11-09): the MiniMax-M3 family runs at **`max`** (`low` measurably wrecks MiniMax teaching quality), the toggle family runs at **`low`** (does not meaningfully hurt DeepSeek-Flash quality). The Gemini-3 family (`/^gemini-3(?:\.\d+)?/i`, added 2026-12-06) rejects the `thinking` object outright (HTTP 400 `Unknown name "thinking"`) and carries both the switch and the intensity in `reasoning_effort` alone — `none` = off, `low`/`medium`/`high` accepted, `xhigh`/`max` clamped to `high`; its family default is **`low`** (probe: 42 vs 425 total tokens at medium; classroom quality still pending, so the env pin stays the escape hatch). Every payload builder in the compiled chunks reads it from this global and keeps the old inline predicate as a fallback |
| `global.fetch` | patched by `lib/responses-api-compat.js` |
| `__L2_WINDOW__`, `__TEACHING_LENGTH_BUDGET__` | `lib/adaptive/l2-window.js`, `lib/adaptive/teaching-length-budget.js` — the adaptive model family's teaching window (page anchor, class-end clipping, closing question) and its reply guidance + invisible length backstop (1500 prose chars, adaptive family only). Since 2026-11-17 the reply is never cut for the learner: the compiled chat route streams the provider text verbatim, the client renders it in full (the 2026-11-28 fold retirement), and the backstop only measures (`[reply-backstop] fired conv=… prose=… kept=…` plus a JSONL line in `<PROJECT_ROOT>/logs/reply-backstop.jsonl`). `lib/adaptive/reply-sanitizer.js` owns the geometry (fence-aware cut, protocol tail, closing question last); `lib/assets/intents.js` reuses the same `sanitizeReply` on the write path, which now stores the whole reply |

To add a module compiled code needs, add a row to that `server.js` table (or another `global.x =` installer) — a chunk cannot reach it otherwise.

### Runtime paths

- **Packaged:** `PROJECT_ROOT = %APPDATA%/socratopia/project-data`, `CONTENT_ROOT = resources/bundled-content`, `NODE_PATH = resources/server/.next/node_modules`. The server runs **in place** from `process.resourcesPath/server`; server changes need only an app restart.
- **Dev** (`app.isPackaged === false`): both roots resolve to the repo root and `main.js` skips launching the server entirely.
- The listen port is **dynamic** (chosen by main, `PORT` env, default 3000 otherwise); main publishes it to `<userData>/.server-port` and a PID to `.server-pid`, and binds `HOSTNAME=127.0.0.1` on purpose (avoids the IPv6 `::1` race). Don't assume port 3000.
- User data is account-scoped: `PROJECT_ROOT/accounts/<accountId>/profiles/<pid>/worlds/<wid>/{story.md,npc_*.md,textbooks/,chats/,diary/,practice/,lesson_summaries/}`; adaptive state lives in `PROJECT_ROOT/adaptive-teaching/`.
- `resources/bundled-content/{zh,en,zh-TW}/initial_world/` is read-only seed content (world presets, candidate avatars), never user data. `resources/rules/*.md` are classroom prompt rules consumed only by the `/api/chat` route.

### Auth model

Every API route except `/api/account/init` (`lib/route-auth.js:9`) requires a short-lived capability token (`Authorization: Socratopia <jwt>`) minted by Electron main via `adaptive:getCapability` and verified by `lib/local-request-auth.js`. The verified account id travels in AsyncLocalStorage via `lib/account-request-context.js`. The token is installed before Next starts so a request can never race a lazy route import and fall back to `X-Account-Id`. Raw `X-Account-Id` headers, query params, and body account ids are rejected with 403 by design — do not add fallbacks to them.

### LLM layer

`lib/model-router.js` resolves a task to a tier (`weak`/`kb`/`strong`/`premium`), defaults to the mini model, and escalates to premium at most once on *content* failures (bad JSON, schema gaps) — never on auth/quota/429/network errors. `lib/responses-api-compat.js` monkey-patches global fetch to rewrite `/chat/completions` → `/responses` for models that require the Responses API.

### The adaptive classroom window and the reply budget

The adaptive model family (`/^minimax-m3/i`) is taught through a hand-built L2 window, not through the raw history slice.

- `lib/adaptive/l2-window.js` (`global.__L2_WINDOW__`) resolves the live page anchor from `lib/adaptive/page-anchor.js` and then advances it with the conversation's page memory (`historyPageMemory`), so a queue-path turn cannot stall on a stale anchor left in the progress state file. An explicit "跳到第 N 页" from the learner always wins, and the memory never pushes the anchor past the pages the learner has actually loaded.
- **Anchor hard floor + lagging degradation (2026-11-30, P3/P1).** The reading-snapshot bridge now carries `lastTaughtPage` (kb-progress writes the old value before committing and overwrites with the committed one, so a rejected marker never breaks the bridge); both `buildTurn` and `buildPageOnlyTurn` clamp the anchor to `min(lastTaughtPage, loadedEnd)` from below — page memory may only advance the anchor, never drag it back behind server-verified progress (the 2026-11-30 re-teach incident: the frozen concept cursor pulled the model back to p.88 and page memory legalised the regression). An explicit learner jump is exempt. When the cursor card's first page lags the anchor by more than one page (`meta.anchor.laggingCard`), the frame degrades to page-mode for the turn: no concept pinning, no embedded closing question, no card key points — the frame says the queue is behind and forbids re-teaching old cards, so the model never gets to "obey the frozen cursor". Pinned by section 10 of `lib/adaptive/l2-window-smoke-test.js`; the full plan is `docs/reviews/2026-11-30-推进链路加固方案.html`.
- The window is clipped to `classEndPage` — the last page of *this* lesson; `classEndPage` never moves the anchor itself — and its length follows the teaching progress (anchor page + one page) instead of the knowledge-base buffer span. `lib/reading/auto-advance.js` already resumes the L1 window at the first untaught page.
- The frame the window injects ends with the closing question, and that question names the current concept title: `lib/progress/kb-progress.js` (`checkEvidence` / `endsWithCheckQuestion`) counts a concept check only when the reply's **final question** contains the concept id / card id / title. A reply whose last sentence is anything else silently fails to advance the queue.
- **The reply is never cut for the learner (2026-11-17).** The old visible clamp (`clampToBudget` plus the `…（回复过长，已截断）` notice) is retired: the compiled chat route streams the provider text verbatim, the saved message and the teaching-state blob keep the whole answer, and the prompt side asks for a compact shape instead of asking the tutor to delete its own words.
- **The renderer fold is retired too (2026-11-28).** Between 2026-11-17 and 2026-11-28 a long reply was *folded* client-side (`resources/server/.next/static/chunks/app/page-87daa6ca210ab9dc.js`): the first ~700 visible characters, a gradient and a "展开全文" button, expanded state remembered per message id. It was a defensive measure for MiniMax replies that ran far past the budget; once the prompt side solved the root cause the owner had it removed, so a reply now renders in full, in every language, with no per-message client state. `resources/server/lib/classroom-reply-collapse-smoke-test.js` pins the removal (no `SOCRATOPIA_CLASSROOM_COLLAPSE`, no fold labels, no `socratopia_classroom_expanded_msgs` key, the classroom bubble back to a single unwrapped `eQ` markdown call, the other 23 markdown call sites byte-identical).
- `lib/adaptive/teaching-length-budget.js` keeps an **invisible backstop** (1500 prose chars, env `SOCRATOPIA_TEACHING_BACKSTOP_CHARS`, adaptive family only — every other model keeps the byte-identical path). It only measures: it logs `[reply-backstop] fired conv=<id> prose=<n> kept=<n>` and appends a JSONL line (`time`, `conversationId`, `proseChars`, `keptChars`, `hasFigure`) to `<PROJECT_ROOT>/logs/reply-backstop.jsonl` (`SOCRATOPIA_LOGS_DIR` overrides the directory). It never edits the text.
- `lib/adaptive/reply-sanitizer.js` still owns the geometry that measurement uses: the cut never lands inside a ``` fence (an oversized fenced figure is kept whole and the cut only moves forward), `[下课]` and `asset://` / `interactive://` anchors and a whole citation triple (原文 + 译文 + 页码) are put back in one piece, and the closing question is preserved as the last sentence. `lib/assets/intents.js` reuses the same `sanitizeReply` on the write path — without an explicit `maxChars` it stores the whole reply.
- **Advance-chain hardening (2026-11-30, R0-1/R0-2/R1-1/R1-3 in `lib/progress/kb-progress.js`, R1-2 in `lib/companion-continuity/end-class-commit.js`; plan `docs/reviews/2026-11-30-推进链路加固方案.html`).** Four guards, all default-on with env kill switches. R0-2 derived marker (`SOCRATOPIA_DERIVED_MARKER=0`): a markerless reply gets a conservative page-only marker derived from the pages it cited (`第 N 页`, bare `N 页` since 2026-12-01 — the tutor usually writes 「教材 44 页」, or `p. N`; max in-window, no concept completions, and a cited page below the recorded `lastTaughtPage` derives nothing — the page cursor never walks back); commits carry `derivedMarker: true`. R0-1 question rail (`SOCRATOPIA_QUESTION_RAIL=0`): when the streamed reply's closing question does not name the active concept, the SSE tail (before `done`) appends `关于「<title>」，<qa_pairs[0].q>` from the concept card, and the same text joins `rawAssistant` so the bubble, the saved message and bookkeeping agree; suppressed on a lagging cursor (P1), when the model already named the concept, on `[下课]`, and in exercise mode. R1-1 answer channel (`SOCRATOPIA_ANSWER_CHANNEL=0`): `recordConceptCheck` also counts a check when the learner's substantive reply hits the card's `qa_pairs` answer keywords (two independent hits: latin identifiers ≥3 chars and/or CJK trigrams); the paid semantic-judge channel (~¥0.002/turn) is deliberately not implemented per the cost guardrail. R1-3 drift watchdog (`SOCRATOPIA_CURSOR_DRIFT=0`): after each commit one JSON row (`drift = lastTaughtPage − cursor first page`, commitReason, derivedMarker, questionRail) appends to `logs/cursor-drift.jsonl` via the reply-backstop telemetry channel; 3 consecutive lagging/failed turns per conversation ⇒ `console.warn` with the `tools/repair-concept-cursor.js` commands plus a `type:"watchdog"` row; a clean turn resets. R1-2 (`projectProgressMd`): the end-class `progress.md` header (page line + server-ledger line) is rendered from `progress_state.json`, the model's own page heading is stripped and its narrative kept, and a missing/broken state file falls back to the model text verbatim. Rejection feedback (`rejectionDirectiveLine`) carries a gag order in both languages since 2026-12-01: never mention the refusal, the marker, or any internal mechanism to the learner — the tutor once explained its own format rejection to the learner (KUaa). C3 stage 2 (`PAGE_LEVEL_WINDOW_COMPLETE_ENABLED`) flipped ON 2026-12-01: a page-only textbook that reports the last loaded page now commits `windowComplete`, so the next learner turn passes pendingAdvance verification and the next window loads; BUG-0017 (end+1 clamp needs an explicit claim), in-window/non-regression validation, auto-advance adjacency and the BUG-0018 taught-to-window-end gate still hold. Pinned by the new sections of `kb-progress-smoke-test.js`, `kb-progress-sse-smoke-test.js` and `end-class-commit-smoke-test.js`.

Guarded by `resources/server/lib/adaptive/{l2-window,reply-sanitizer,teaching-length-budget,page-anchor}-smoke-test.js`.

### The citation shape and the classroom communication layer

- **One canonical quote, two adjacent lines**: `原文（第 N 页）："逐字原文"` then `译文：中文`. The page number lives on the first line only, `**` may emphasise the quote but never replaces the label, and a `>` blockquote is not a shape of its own.
- `resources/server/lib/classroom/citation-normalizer.js` is the single parser and it works on **blocks**, not lines: a label line may stand alone as a heading (its page then belongs to the quote that follows), the quote may continue over the next lines, a `>` prefix is stripped, a trailing `（p.29）` / `第 N 页` is moved onto the label, and a `p.N` / `第 N-M 页` range is kept as `第 N-M 页` with `page` = the **start** page (the window check in `lib/classroom/turn-state-v3.js` reads `Number(citation.page)`).
- **A bare bold quote is not a citation.** `**"…**` without a label *and* without a matching `译文：` is a role-play line: it is left byte-identical, never relabelled as 原文. A bare quote only pairs with a `译文：` that follows within one blank line.
- `resources/server/lib/classroom/citation-stream.js` buffers a whole block while the answer streams (boundary: prose line, fence line, two blank lines, or 8 buffered lines), so a heading block is never split in half and no orphan `>` can reach the bubble. `resources/server/lib/progress/kb-progress.js` mounts it on the adaptive chat lane; `resources/server/lib/assets/intents.js` normalises the saved message.
- **Switches** (`resources/server/lib/classroom/features.js`, read live from the environment): `SOCRATOPIA_REPAIR_REWRITE` (write path, **on by default**, `=0` kills it), `SOCRATOPIA_CITATION_LIVE_REWRITE` (stream path, **on by default**, `=0` kills it), `SOCRATOPIA_CITATION_NORMALIZE` (validator, on by default), `SOCRATOPIA_TURN_STATE_V3` (**off by default** — the classroom keeps the six-field English marker; `=1` switches to the two-field `<!-- TURN_STATE: {...} -->` envelope), `SOCRATOPIA_AGREEMENT_ON_TURN` (off by default).
- **History migration**: `node tools/normalize-citation-history.js [--dry-run|--apply] [--restore --from <dir> [--force]] [--world=<id>] [--file=<name>] [--report=<json>] [--yes]`. Every rewritten message is verified (normalise again → unchanged, a readable page number survives, no inline layout, no new orphan translation); a message that fails is rolled back and the whole file is not written. Backups land in `<chats>/.citation-backup/<ISO>/`.
- **Concept-cursor repair**: `node tools/repair-concept-cursor.js [--world=<id>] [--textbook=<id>] [--profile=<id>] [--dir=<textbookDir>] [--lag=1] [--apply]` (2026-11-30, R0-3). Diagnoses a frozen concept cursor (cursor card's first page `< lastTaughtPage − lag`, same threshold as the l2-window `laggingCard` degradation) and advances it to the first uncompleted queue card whose first page `>= lastTaughtPage`. Dry-run by default; `--apply` backs `progress_state.json` up into `<textbookDir>/.repair-backup/<ISO>/`, writes via `Resume.writeState`, and re-reads to verify. It never touches `completedConceptIds` — cards taught but never checked are reported, not marked done. Test: `node tools/repair-concept-cursor-smoke-test.js`.
- Guarded by `resources/server/lib/classroom/{citation-normalizer,citation-stream,turn-state-v3}-smoke-test.js` and `resources/server/lib/adaptive/{classroom-contract,classroom-agreement-store}-smoke-test.js`. See `docs/reviews/2026-11-引文归一化修复执行记录.md`.

### Voice audio caches (2026-12-01)

- **Two layers.** Disk: `<PROJECT_ROOT>/tts-cache/*.wav` — group-chat synthesis output with content-addressed names (`c<hash>.wav` from text+voice), served read-only by `GET /api/tts-audio`. Renderer IndexedDB: `socratopia-voice-cache` (object store `audio`, key `${conversationId}:${trackId}`, values are recorded chunk arrays) — the classroom replay source. `audioCachedAt` on the assistant message marks a committed entry; it no longer gates the replay button (see below).
- **Disk janitor**: `resources/server/lib/tts-cache-janitor.js`, installed from `server.js` — deletes wav/mp3 older than the TTL (default 24h, `SOCRATOPIA_TTS_CACHE_TTL_HOURS`) once at startup and then hourly (`SOCRATOPIA_TTS_CACHE_SWEEP_MS`, floor 60s, interval `unref`'d, never throws). Kill switch `SOCRATOPIA_TTS_CACHE_JANITOR=0`. Test: `lib/tts-cache-janitor-smoke-test.js`. The Electron `before-quit` cleanup in `main.js` is dead code (`if (false)`) — do not rely on it; delete it on the next asar repack.
- **Persistent replay button + regenerate-on-empty (five bundles)**: the classroom replay button (`tp`) stays mounted without `audioCachedAt`; a click on an empty cache re-enters the normal synthesis chain via `regenerateVoiceForMessage` (defined beside `eY` in the chat component; refuses while `isStreaming` so it never steals the live track), which rebuilds the live track object, re-fragments with the same `__socratopiaSpeechFragments` regex, re-uses voice id / speed / emotion lookup, and commits chunks + `audioCachedAt` exactly like the live finalize. The five page bundles must stay byte-identical in the pinned voice regions — `voice-runtime-invariants-smoke-test.js` §5b pins the new contract.
- **Still no GC** on the IndexedDB layer beyond the per-conversation manual clear; conversation/world deletion does not cascade (audit G2–G5 unscheduled). Evidence: `docs/reviews/2026-12-01-音频缓存与退出清理审计.html`; execution record: `docs/reviews/2026-12-01-音频缓存清理与播放器常驻执行记录.md`.

### TTS 引擎选型基线（2026-12-02）

- **现役引擎是 GPT-SoVITS v2ProPlus，本地 `127.0.0.1:8000`，MIT。** 它同时被 CSP 的 `connect-src` 白名单写死（`resources/server/lib/csp.js`）——换端口或换引擎必须同步改那条策略和 `csp-smoke-test.js`，否则课堂语音流被 CSP 掐断。
- **已评估并否决：TCG-VoxCPM2。** 同参考音频、同批课程原文实测（RTX 4060 Laptop 8 GB）：显存增量 **6.42 GB / 峰值 7486 MB**（GPT-SoVITS 0.43 GB），RTF **5.31**（GPT-SoVITS 0.50），17 s 音频要等 71.7 s；唯一优势是首音延迟 0.91–1.12 s（GPT 4.55–4.77 s）。许可证 NTUITIVE **仅非商用**，商用发行不能随包分发权重。它挤出 GPT-SoVITS 的显存，两者不能同机共存。
- **可留用的部分**：文本内联 16 种非语言标签（`[laugh]`/`[sigh]` 等，经 `nv_tags.to_model_text` 转中文 token）可用，但属慢路径——标签句实测 211–950 s，且流式模式下内部 bad-case 重试被关闭。适合"预告短句/特效句"，不适合课堂主引擎。
- **测 RTF 必须先预热 GPU 时钟。** 本机是混合显卡，空闲时 dGPU 降到 210–255 MHz，冷起测会虚高 30–40%（TCG 误测成 5.85–6.46、GPT 误测成 0.096–0.245）。先跑 70 s 张量负载把 SM 顶到 2625 MHz 再测；GPU 预热只影响耗时，不改输出字节（已用 9/9 文件 MD5 验证）。
- 完整四维数据、方法与已知偏差：`docs/reviews/2026-12-02-TCG-VoxCPM2对比评估.html`（模型与环境已于 2026-12-02 删除，报告内含复现所需的三句原文与参考音频路径）。

## Critical constraints

- **No `require("fs")` inside `.next/server/chunks/*.js`** — webpack cannot resolve it there. Use `global.__FS__`. Route files (`app/api/*/route.js`) *may* use `require("fs")`.
- **Module `64092`** (LLM core: `mx` / `callLLM` / `$b`) has duplicate *definers* across 6 files — chunks `1576.js` and `4092.js`, plus routes `concept-summary`, `flashcard`, `companion/reconcile-persona`, `custom-companions/merge-persona` (the `chat` route has no inline definer; it loads 64092 from chunk `1576.js`). Changing LLM core behavior means editing every definer or the app diverges by route.
- **String escaping in minified bundles**: inside a long JS string literal, escape `'` → `\'`, `"` → `\"`, backtick → `` \` ``, and `${` → `\${`. A missed escape throws a syntax error far from the edit — locate it with acorn, not `node --check` output.
- **Keep the three route manifests consistent** when adding/removing routes: `.next/app-path-routes-manifest.json`, `.next/routes-manifest.json`, `.next/server/app-paths-manifest.json`.
- **`resources/server/release-runtime-manifest.json` is hash-pinned twice.** `main.js:35347` holds `RUNTIME_MANIFEST_SHA256`, checked on every launch; the manifest itself pins `deps.zip` plus every file under `.next/node_modules` (2677) and `lib/ocr/rapidocr-v5` (9). So: editing `lib/*.js` or `.next/**` is free, but touching rapidocr models, `.next/node_modules`, or `deps.zip` requires `node tools/generate-release-runtime-manifest.js` **and** pasting the new file hash into that `main.js` constant — the generator does not update it.
- **ASAR integrity is an EXE-embedded hash.** `Socratopia.exe` carries an `ELECTRONASAR` resource containing `sha256(asar header JSON)`. Repacking `resources/app.asar` without re-patching it bricks launch.
- **The renderer markdown pipeline must never emit live HTML.** The pipeline is remark-parse → remark-attention → remark-gfm → remark-rehype → rehype-katex → rehype-stringify. `remark-rehype` keeps `allowDangerousHtml: true` (raw HTML survives as a node); **`rehype-stringify` must stay `allowDangerousHtml: false`** so that raw HTML is escaped into visible text instead of becoming live DOM. Turning the remark-rehype stage off instead would silently delete the raw HTML, so flip the last stage only. Live surfaces: `resources/server/public/selection-dock.js` (its result goes into `target.innerHTML`) and all 5 retained `resources/server/.next/static/chunks/app/page-*.js` bundles (feed the PDF export template; all 5 are pinned by `markdown-render-safety-smoke-test.js`). `resources/server/lib/markdown-render-safety-smoke-test.js` pins this down. There is no `rehype-sanitize` and no `rehype-raw` in the bundle — do not add one casually to a compiled chunk.
- **Client-side asset degradation and the selection dock.** `resources/server/public/selection-dock.js` (the floating selection dock: highlight → ask / capture) keeps the chat column where it is (`appRoot` stays under `body`, the column's `scrollTop` survives a capture), and a broken or missing `asset://` image degrades to a `[图片: …]` placeholder in the live bubble (`resources/server/.next/static/chunks/app/page-87daa6ca210ab9dc.js`, the markdown `img` override) instead of a broken image box. Guarded by `resources/server/public/selection-dock-smoke-test.js` and `resources/server/.next/static/chunks/app/asset-capture-ui-smoke-test.js`.
- **Every response carries a Content-Security-Policy.** `resources/server/lib/csp.js` patches `setHeader`/`writeHead` and is installed from `resources/server/server.js`. The policy allows no remote host at all (`default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`); `connect-src`/`img-src` additionally allow the two loopback origins the renderer legitimately uses — `http://127.0.0.1:9` (the placeholder cloud API root baked into the bundle) and `http://127.0.0.1:8000` (the local speech service) — because dropping them breaks local TTS streaming and avatar images. `'unsafe-inline'` and `'unsafe-eval'` must stay for now: `.next/server/app/index.html` has one inline Next bootstrap script and the app chunks use `eval(`. `resources/server/lib/csp-smoke-test.js` pins the policy string; change it in one place only.

## Commands

| Action | Command |
|---|---|
| Syntax check | `node --check <file>` |
| Precise syntax error location | `node -e "require('acorn').parse(require('fs').readFileSync('<file>','utf8'),{ecmaVersion:2022})"` |
| Run one smoke test | `node <path-to-smoke-test.js>` |
| Run all smoke tests | `node tools/run-smoke-matrix.js` (add `--json <out>` for a report) |
| Extract ASAR | `npx asar extract resources/app.asar _asar_extracted/` |
| Repack ASAR | `npx asar pack _asar_extracted/ resources/app.asar` |
| Re-embed EXE integrity hash after repack | `node tools/patch-asar-integrity.js` (add `--check` to verify only) |
| Repack + re-embed in one step, aborting safely while the EXE is locked | `node tools/finish-asar-repack.js` (`--check` report only; `--copy` keeps the new asar and emits a patched `Socratopia.patched.exe`) |
| Stage a clean release tree | `node tools/stage-clean-win-release.js stage [src] [dst]` |
| Regenerate runtime manifest | `node tools/generate-release-runtime-manifest.js` |
| Launch app | `./Socratopia.exe` |

### Electron-layer change workflow

Root `main.js` is the working copy of the file that ships as `dist-electron/main.js` inside `app.asar`. The two are kept in sync by copying, never by re-typing — `electron-adaptive-capability-smoke-test.js` compares them byte-for-byte: 

```bash
# close the app first - a running Socratopia.exe is file-locked
npx asar extract resources/app.asar _asar_extracted/   # skip if already fresh
cp main.js _asar_extracted/dist-electron/main.js       # after editing root main.js
npx asar pack _asar_extracted/ resources/app.asar
```

Then re-embed the integrity hash — the old `fix-asar-integrity.js` was replaced by `tools/patch-asar-integrity.js`, which recomputes `sha256(asar header JSON)` and rewrites the EXE's `ELECTRONASAR` value in place:

```bash
node tools/patch-asar-integrity.js                     # defaults to Socratopia.exe + resources/app.asar
node tools/patch-asar-integrity.js --check             # verify only, exit 1 when out of sync
node tools/patch-asar-integrity.js <exe> <asar>        # e.g. the win-unpacked pair
```

Two traps it handles that a naive script gets wrong: the `ELECTRONASAR` resource *name* is UTF-16LE while its payload JSON is plain ASCII, and other embedded resources also contain `"value":"` — patch only the entry following this marker. `--check` reads the EXE, so it works even while the app is running; writing does not.

`tools/finish-asar-repack.js` wraps the whole sequence (copy root files into `_asar_extracted/`, pack, re-embed) with the failure mode that actually bites: `npx asar pack` succeeds while the EXE is locked, so an aborted run would leave a repacked asar against a stale hash. The tool always keeps a pre-run copy and restores it on EBUSY, so it is safe to run at any time; `--copy` instead keeps the new asar and writes a correctly paired `Socratopia.patched.exe` to launch in the meantime.

## Edit targets

| Change | Edit | Then |
|---|---|---|
| API route logic | `resources/server/.next/server/app/api/*/route.js` | `node --check`; sync the 3 manifests if the route set changed |
| Shared server logic | `resources/server/lib/*.js` (hand-written) or `.next/server/chunks/*.js` | no `require("fs")` in chunks |
| React frontend | `resources/server/.next/static/chunks/**/*.js` | `node --check` |
| Electron main/preload | root `main.js`/`preload.js` | repack ASAR + re-patch `ELECTRONASAR` (above) |

Server-layer edits need only an app restart; the ASAR is the runtime source for the Electron layer only.

## Smoke tests

`*-smoke-test.js` files sit beside the module they cover and run standalone (`node <path>`): no app, no network, no real API keys. The total drifts constantly as modules are added — re-derive it, don't trust a number in here.

- **`tools/run-smoke-matrix.js` only walks `resources/server/` minus `node_modules` and `.next`**, so the compiled-bundle tests are structurally out of reach:
  - **under `.next/` (39 today, 11 of them on the classroom chain)** — run by hand, e.g. `node resources/server/.next/server/app/api/chat/chat-end-class-integration-smoke-test.js` after touching `chat/route.js`, or let the gate run them: `node tools/smoke-matrix-gate.js <baseline.json> [current.json]` executes the `.next/` and `tools/` groups itself (120s cap each, exit code 2 = skip) and fails on an ok→fail regression or a test file that never ran.
  - **under `tools/` (9 today)** — `node tools/<name>-smoke-test.js`.

  So a clean matrix run is not proof your module is covered: check whether the thing you touched has a test inside one of those two trees.
- Exit code 2 from a smoke test means **"skipped here"** (missing fixture, an environment that cannot host a mock server) — the matrix and the gate both report it as SKIP, not as a failure. `resources/server/lib/adaptive/chat-reply-clamp-smoke-test.js` is the example: it boots a real HTTP mock server and turns ENOENT/EPERM/EACCES/EADDRINUSE into a skip.
- `resources/server/smoke-test-utils.js` supplies shared HTTP + `MockLLM` helpers; several tests boot a real server against a mock provider.
- **Two tests fail on environment drift, not logic** — check them first when they break out of nowhere:
  - `electron-adaptive-capability-smoke-test.js` asserts root `main.js` and `_asar_extracted/dist-electron/main.js` are byte-identical. Pure CRLF-vs-LF drift fails it (git has `core.autocrlf=true`), and the diff reads like an "adaptive protocol block" divergence. Copy the file, never re-type it — then re-run the repack workflow above.
  - `staged-ws-runtime-smoke-test.js` needs a *complete* release tree and **must first be given one**: resolve order is an explicit argument → `release/win-unpacked`; the committed-snapshot fallback `win-unpacked/` is gone since 2026-12-08. So on a cleaned clone run `node tools/stage-clean-win-release.js stage . release/win-unpacked` first, otherwise the test dies on its own precondition assert.
  - **Three of these tests cannot pass inside the sandbox at all** — `staged-ws-runtime-smoke-test.js`, `stage-clean-win-release-smoke-test.js`, `tools/patch-asar-integrity-smoke-test.js`: every *nested* `spawnSync` that captures output dies with `EPERM` under `workspace-write` (Low IL cannot open the pipe), so `probe.status` comes back `null` → `assert.strictEqual(..., 0)` fails. Isolated it is exactly `stdio: "pipe"`: `spawnSync(node, ["-e","console.log(1)"])` → `{status:null, error:{code:"EPERM"}}`, the same call with `stdio: "inherit"` → `status:0`. So the tests are fine and the shell is the problem. Run these three in a `danger-full-access` session, or expect a known red; `node tools/collab-pack-smoke-test.js` and `node tools/finish-asar-repack-smoke-test.js` do not spawn and pass (23 and 7 asserts).
- After any change: run the smoke test for the touched module plus `node --check` on every edited file.

## Python 工具环境（永久约定）

**不要往运行时/系统 python 里直接 `pip install`。** 所有临时工具与脚本用 conda 管环境：

- 用 `E:\Py\Miniconda\python.exe`；可复用已有 env（`base` / `Agent` / `Learn_Com` / `Wasi` / `Web`）或新建专用 env。
- 装包走该 conda：`E:\Py\Miniconda\Scripts\conda.exe run -n <env> python -m pip install <pkg>`。

原因：打包运行时 `D:\model_tts\GPT-SoVITS-1007-cu124\GPT-SoVITS-1007-cu124\runtime\python.exe` 是**部署环境**，不是开发环境。往里装包会连带升级 `numpy`，而 `numba`（`librosa` 依赖）硬性要求 `numpy <= 2.3`：2026-10-13 实测装 `opencv-python-headless` 把 numpy 顶到 2.4.6，`numba` 直接 `ImportError`，且 opencv 5.0 移除了 `cv2.CascadeClassifier`。真要在 runtime 里装就必须锁版本（`numpy==1.26.4` + `opencv-python-headless==4.10.0.84`）。

运行该 runtime 的脚本时仍要给它 `cwd=<TTS>` 与 `PYTHONPATH=<TTS>;<TTS>\GPT_SoVITS` —— 这只影响运行时，不改变装包位置。

## Never commit

`resources/settings.json` and `resources/set.json` (API keys, teaching-model config), `resources/app.asar`, `resources/rules/*` (except `rules_zh_classroom_compact.md`), or user data. See `.gitignore`.

Two trees are tracked on purpose and look like they shouldn't be:

- `resources/bundled-content/` — read-only seed content that ships with the app. It is also the publishing home for world-lore card bundles (`resources/bundled-content/<lang>/world-lore/<canon>/`); `getContentDir(name, language)` in `.next/server/chunks/829.js` resolves that language level with an `en/` fallback, which is why lore goes under a language directory rather than at the top.
- `资料/` — the world-lore evidence archive (44 curated sources, raw HTML + extracted Markdown + indexes). It is an **evidence** archive: runtime reads derived cards, never these pages directly. `资料/索引/下载清单.json` pins each source's `rawSha256`/`textSha256` computed over LF bytes, and the repo runs `core.autocrlf=true`, so `.gitattributes` disables line-ending conversion (`-text`) on `资料/来源原文/**` and `资料/可用文本/**`. Do not "fix" those line endings.

Caveat: the ignore rules only name the root paths. While the snapshot existed its own copies under `win-unpacked/resources/` needed their own explicit entries and carried an untracked-but-present live `settings.json`/`set.json`. After the 2026-12-08 removal, `.gitignore:23-24` still names those two paths (harmless, and correct again the moment anyone restores the snapshot). Ad-hoc copies at the repo root (`settings*.json`, `set*.json`) are covered by pattern for the same reason.

Two facts about publication and history, verified 2026-11-03 (see `docs/reviews/2026-11-仓库整理执行记录.md` §7): **the history is clean** — `git log --all -- resources/settings.json resources/set.json` is empty and a full object scan finds no key-shaped blob, so no key has to be scrubbed; and **this repo does have a remote and is already public** — `origin = https://github.com/sun-niming/Socratopia.git`, GitHub reports `"visibility":"public"` (created 2026-10-19). Treat every file on disk as potentially published: keep personal material out of the repo root, and remember that the tracked `win-unpacked/` snapshot can carry a hand-copied live `set.json` if you stage it carelessly.

## Working conventions

- **Write findings into the deliverable, not the chat box (owner, 2026-11-23).** Every explanation, recommendation, and open question meant for the owner goes into the report/document being built (appendices included); the chat reply is one line naming the file that changed. Apply this by default on every task, without being asked again.
- **Annotate terms, and make the annotation hoverable (owner, 2026-11-23).** Coverage is the *union* of three categories — technical terms, English identifiers, project-specific concepts — so a file, function, variable, event name, or log field counts even when it is not a "concept". Each entry carries three parts separated by `|` (origin/why it exists; what can act on it; the effect of getting it wrong) and the popover renders them as 背景/可做/作用 instead of a one-line definition. Reports and docs share one glossary (`GLOSSARY` map + a single delegated `mouseover`/`focusin` listener rendering a small popover below the term, flipping above near the viewport edge, `Esc` to close, `aria-describedby` for screen readers). Add terms to the map, not inline in prose; quoted code samples and generic English function words are the only exemptions.
- **Ask before escalating, and sweep your own throwaway byproducts (owner, 2026-12-06).** Anything that widens permissions (`danger-full-access` / 完全权限), deletes or overwrites a file this session did not create, or rewrites an existing config gets a one-line confirmation prompt first — name the path, the reason, and the alternative, and wait for a yes; never act first and report afterwards. The reverse is equally binding: one-off scripts, temp fixtures, and trial exports that *this task* produced are removed as soon as their use is over, as are installers and downloads that are obviously past use, and "you can delete it manually" is not an acceptable hand-off. **Every removal goes through `node tools/trash.js <path…>`**, which moves the item into the gitignored `tmp/.trash/<batch>/` with a manifest, so `node tools/trash.js --restore <batch>` brings it back — never `Remove-Item`, `del`, or `fs.unlinkSync` as the default. The Windows Recycle Bin is not usable here: both `SHFileOperation` and `Microsoft.VisualBasic.FileIO.FileSystem.SendToRecycleBin` fall through to a permanent delete in this workspace (verified 2026-12-06 — no `$I`/`$R` record appears on either volume), so the trash directory is the recoverable path. Every delivery report lists each removed path and its restore command; `--purge --yes` happens only when the owner asks, and anything the trash cannot take (a path outside the workspace) is a prompt, never a silent delete.
- Put scratch work in `tmp/` or `outputs/` — both gitignored.
- Match surrounding bundled style (CommonJS, 2-space indent); never reformat generated files.
- Name new tests `<module>-smoke-test.js` beside the module.
- Commit subjects: concise imperative describing shipped behavior (e.g. "Preserve reading projections across conversation transitions").
- Repo docs are a mix of Chinese and English. Ship-behavior detail lives in `TTS_OPTIMIZATION_CHANGELOG.md`, `PRACTICE_FEATURE_TECHNICAL_PLAN_AND_CLAUDE_PROMPTS.md`, `ADAPTIVE_TEACHING_MODE_TECHNICAL_REPORT.md`, and `MATH_SPEECH_CORE_DEVELOPMENT_SPEC.md`.
- `resources/server/package.json` and its `scripts/` are inherited from the source repo and are **not** runnable here (no `scripts/` dir); treat it as a dependency list, not a build config.
- **Cost guardrail for metered APIs**: before calling any pay-per-use generation endpoint (MiniMax video / voice / TTS / image, bulk LLM calls), compute the estimate (unit price × count × seconds), tell the user, and get explicit confirmation. Batches estimated above ¥20, or any single call above ¥1, must be confirmed first. Run 3–6 sample calls, report the actual spend, then scale up. Unit prices: <https://platform.minimax.cn/docs/pricing/overview> (state which price and date you used).
- **Never escalate tier or add a batch on your own**: switching to a pricier model tier (e.g. H3 → H3-Max), raising resolution/duration, or adding more clips are new money-spending actions — ask first. No "just adding a small ablation group" and no "start it running and mention it later".
- **Unknown price table = do not start**: fetch the official pricing page first (`platform.minimax.cn/docs/pricing/overview` — the `.cn` host only, `platform.minimaxi.com` redirects cross-origin), then put the exact unit prices you plan to use (with the date) in your reply before asking to run. Default bulk exploration to the cheapest tier (`MiniMax-H3-Lite` 480P, `image-01`, `MiniMax-M3.1-Flash`); pricier tiers only for a few final assets after the user says yes.
- **Tier the models instead of one size fits all**: L0 free (code-rendered SVG/HTML/Canvas, local ffmpeg) → L1 cheap bulk (Lite 480P / image-01 / M3.1-Flash) → L2 expensive final (H3 768P). Each tier-up needs its own cost estimate and its own confirmation. State a one-line cost estimate **before** each call, not after.
- MiniMax reference prices (2026-11-03 official pricing; re-verify against the doc before quoting): image-01 ¥0.025/image · H3-Lite 480P ¥0.16/s, 768P ¥0.26/s · H3-Highspeed 768P ¥0.40/s · H3 768P ¥0.50/s, 2K ¥0.80/s · H3-Max 768P ¥0.50/s (input image ¥0.50 each, first 2 free) · Context-IR ¥5.80/M in + ¥23.00/M out · M3.1-Flash ¥1/M in + ¥4/M out · M3 (standard, ≤512k, 50% off) ¥2.10/M in + ¥8.40/M out · TTS turbo ¥2.00 / hd ¥3.50 per 10k chars · API-vlm ¥0.025/call. Failed or moderation-rejected generations are not charged.
