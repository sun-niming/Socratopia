# AGENTS.md

A **packaged Windows build artifact** of Socratopia (Electron + Next.js Socratic-tutoring app). No build pipeline regenerates bundles from source — every edit is a surgical patch to compiled webpack/esbuild output, validated with `node --check`/acorn plus a co-located smoke test.

`CLAUDE.md` carries the full detail (architecture, global-injection contract, auth model, LLM layer). This file is the compact version for non-Claude agents; keep the two in sync when architecture changes.

## 模型协作（把仓库交给别的模型时先读这里）

本仓库 2.6 GB / 5.5 万文件，**不能整包丢给外部模型**。协作端是 2 vCPU / 无 GPU / 可用内存 ~6.8 GiB / 磁盘 ~19 GB / **默认断网** / 单文件多模态硬顶 100 MB 的 Linux 非 root 沙箱，并且验不到 Windows 原生 GUI 与真实 Key 联调。规则正文在 `docs/collab/`，摘要：

- **分层出包，只带这活要的**。L0 规则与任务书（恒随包）/ L1 代码面 / L2 运行时（node_modules 打 tar 切片）/ L3 资源（资料、角色、数据集）。上限 90 MB 单文件、L1 120 MB、L2 900 MB、L3 400 MB、总 3 GB。定义见 `docs/collab/tiers.json`。
- **出包用工具，不手搓**：`node tools/build-collab-pack.js --tier l0,l1 --id <id>` 先预演，门禁过了再 `--write`。它只读仓库、只写 `tmp/collab-packs/<id>/`，从不移动或删除既有文件。
- **子进程只往 `tmp/collab-packs/` 出包**。`outputs/`、`docs/`、`tools/`、`resources/` 带显式 Medium 完整性标签，而 `node`/`pwsh` 的 token 是 Low IL，往里写直接 `EPERM`。DSH 的 `write`/`edit` 文件工具不走子进程，能正常写 `docs/`。仓库根的 `win-unpacked/` 目录本身也被打了 Medium 标签，所以**删它、重命名它必须提权**（`danger-full-access`），`tmp/` 与 `release/` 是 Low，可直接写。
- **`settings.json` / `set.json` 不进包**，换成脱敏的 `*.example.json`，密钥位是 `<REDACTED>`；打包器另有明文密钥扫描门禁。
- **任务书用 `docs/collab/TASK-BRIEF.template.md`**，验收必须拆成「协作端必须跑通的命令」和「本机手工验收」两栏，禁止"看起来对"。
- **并发按写域不相交**：两个活改同一文件就串行；每方独立出包、独立交 `out/`，不合并成一个大 diff。
- **收包四件事**：`--verify`、复跑全部验收、全量读 `git diff`、写 `docs/reviews/` 执行记录。
- **危险操作先问**（删/移动/覆盖/重打包/改配置/提权/联网/花钱），格式见 `docs/collab/DANGER-PROTOCOL.md`；删除一律走 `node tools/trash.js`。
- 留痕格式见 `docs/collab/EVIDENCE.md`，术语见 `docs/collab/GLOSSARY.md`。

## Primary reference

- Source repo: `socralab-app/v2` (macOS). Sibling working copy: `E:\huanjing\sogeladi\Socratopia_2.0\Socratopia` — diff before editing unfamiliar code.
- Hand-written, safe to edit as source: `resources/server/server.js` and everything under `resources/server/lib/`. Everything else is generated.
- Repo root is the live runtime. The committed `win-unpacked/` snapshot was **removed on 2026-12-08** (542 MB, restore: `node tools/trash.js --restore 20261208-151636-e5f9`); a complete release tree now means `release/win-unpacked`, produced by `tools/stage-clean-win-release.js` and gitignored.

## Architecture (3 layers)

1. **Electron main** — `dist-electron/main.js` inside `resources/app.asar` (root `main.js` is its working copy). Starts Next.js, owns native APIs. Packaged as `window.electronAPI` via `preload.js`.
2. **Next.js server** — `resources/server/server.js`, forked as a child process with `cwd = resources/server/` on `127.0.0.1:<dynamic port>` (published to `<userData>/.server-port`; do not assume 3000).
3. **React frontend** — rendered in a BrowserWindow, IPC via `preload.js`.

`server.js` installs config and `global.*` module handles before Next starts (table at `server.js:881-910`); compiled chunks that cannot `require()` read from there. Adding a module compiled code needs means adding a row to that table.

**Thinking payload**: `lib/thinking-capability.js` (`global.__THINKING_CAPABILITY__`) is the single place that decides whether a model may think, whether thinking may be switched off, and which intensity to send. Toggle family (`/^(?:deepseek|gpt-5\.6)/i`) takes `thinking:{type:"enabled"|"disabled"}`; the MiniMax-M3 family (`/^minimax-m3/i`) must stay on adaptive thinking (`thinking:{type:"adaptive"}` — `disabled` ⇒ HTTP 400 2013, `enabled` invalid for `MiniMax-M3`). Intensity comes from env `SOCRATOPIA_REASONING_EFFORT` (`low`/`medium`/`high`/`xhigh`/`max` pins it for every model, `default` asks every model for the provider default); unset ⇒ per-family default (owner-verified in live sessions 2026-11-09): the MiniMax-M3 family runs at **`max`** (`low` measurably wrecks MiniMax teaching quality), the toggle family runs at **`low`** (does not meaningfully hurt DeepSeek-Flash quality). The Gemini-3 family (`/^gemini-3(?:\.\d+)?/i`) uses `reasoning_effort` (`"none"` = off, default `"low"`, clamped at `"high"`). `lib/thinking-capability.js` also exports `promptCachePayload(model, purpose)` so OpenAI `prompt_cache_key` / `prompt_cache_retention` are only sent to the OpenAI GPT-4.1/4o/5 family (never to DeepSeek/Gemini/MiniMax). Patch all 6 module-64092 definers together (locked by `lib/module-64092-parity-smoke-test.js`). Per-turn intensity escalation lives in `lib/turn-intensity.js` (`global.__TURN_INTENSITY__`), currently **shadow mode**: the chat lane logs `[turn-intensity] hint=… why=… applied=no` and changes nothing.

**Figure orders**: the tutor may order a figure inline with a ```svg fence (draw it) or a ```interaction fence (a scripted teaching animation). `lib/assets/intents.js` (`global.__ASSETS_INTENTS__`) materializes both into `asset://` / `interactive://` anchors on the `POST /api/conversations` write path; the client renders live fences through the markdown `pre` override, and an interactive figure becomes an opaque-origin iframe (`data:` URL + `sandbox="allow-scripts allow-same-origin"`, driven by postMessage). The `book://` PDF-crop order and the two floating capture buttons were retired in 2026-11 — see `docs/reviews/2026-11-下线教材裁剪与截屏入口.md`. Provenance shows as a corner badge driven by `GET /api/assets/<id>?meta=1`. **When** to order a figure (as opposed to the syntax) lives only in `figureOrderGuide`, which is injected every turn; the three `resources/rules/*` files just point at it — keep the policy in the guide, not duplicated into rules. See `IMAGE_ASSET_LAYER_T13_COMPLETION_REPORT.md` §13-§14, §16.

**Client-side assets and the selection dock**: `resources/server/public/selection-dock.js` is the floating selection dock (highlight → ask / capture); it never reparents the chat column (`appRoot` stays under `body`) and it restores the column's scroll position after a capture. A broken or missing `asset://` image degrades in the live bubble to a `[图片: …]` placeholder instead of a broken image box (`resources/server/.next/static/chunks/app/page-87daa6ca210ab9dc.js`, the markdown `img` override). Guarded by `resources/server/public/selection-dock-smoke-test.js` and `resources/server/.next/static/chunks/app/asset-capture-ui-smoke-test.js`.

**Adaptive classroom window and reply budget**: the adaptive model family (`/^minimax-m3/i`) is taught through a hand-built window in `lib/adaptive/l2-window.js` (`global.__L2_WINDOW__`): the live page anchor (resolved by `lib/adaptive/page-anchor.js`) advances with the conversation's page memory (never past the pages the learner has loaded — an explicit page jump always wins), **has a hard floor at the server-verified `lastTaughtPage` carried by the reading-snapshot bridge (2026-11-30 P3: memory may only advance the anchor, never drag it back; explicit jumps exempt), and degrades to page-mode when the concept cursor lags the anchor by >1 page (2026-11-30 P1 `laggingCard`: no concept pinning, no embedded closing question — pinned by section 10 of `l2-window-smoke-test.js`)**, the window is clipped to `classEndPage` (the last page of *this* lesson) and stays at the anchor page + one page instead of the knowledge-base buffer span. The injected frame ends with the closing question, which must name the current concept title — `lib/progress/kb-progress.js` counts a concept check only when the reply's *final question* contains the concept id / card id / title. **Nothing is cut off in front of the learner any more (2026-11-17):** the model writes what it writes, the reply is streamed and stored in full, and the prompt side asks for a compact shape instead of asking the tutor to delete its own words. **The renderer fold is retired (2026-11-28):** between 2026-11-17 and 2026-11-28 a long answer was folded client-side in `resources/server/.next/static/chunks/app/page-87daa6ca210ab9dc.js` (first ~700 visible characters, gradient + "展开全文", expanded state remembered per message id); it was a defensive measure for MiniMax replies that ran past the budget, and the owner retired it once the prompt side fixed the root cause. A reply now renders in full, and `resources/server/lib/classroom-reply-collapse-smoke-test.js` pins the removal (no `SOCRATOPIA_CLASSROOM_COLLAPSE`, no fold labels, the classroom bubble back to one unwrapped `eQ` markdown call, the other 23 call sites byte-identical). `lib/adaptive/teaching-length-budget.js` keeps an **invisible backstop** (1500 prose chars, env `SOCRATOPIA_TEACHING_BACKSTOP_CHARS`, adaptive family only): it only *measures* — it logs `[reply-backstop] fired conv=<id> prose=<n> kept=<n>` and appends a JSONL line to `<PROJECT_ROOT>/logs/reply-backstop.jsonl` (`SOCRATOPIA_LOGS_DIR` overrides the directory) — and never changes the text, so the live bubble, the saved message and the teaching-state blob always agree. `lib/adaptive/reply-sanitizer.js` still owns the geometry that measurement uses: the cut never lands inside a ``` fence (an oversized fenced figure is kept whole and the cut only moves forward), `[下课]` and `asset://` / `interactive://` anchors and a whole citation triple (原文+译文+页码) are put back in one piece, the closing question stays the last sentence, and the hidden `<!-- kbProgress -->` marker is always last.

**Citation shape (2026-11-21)**: one canonical textbook quote, two adjacent lines — `原文（第 N 页）："逐字原文"` then `译文：中文`. The page number lives on the first line only; `**` may emphasise the quote but never replaces the label; a `>` blockquote is not a shape of its own. `lib/classroom/citation-normalizer.js` is the single parser and it works on *blocks*: a label line may stand alone as a heading, the quote may follow on the next lines, a `>` prefix is stripped, a trailing `（p.29）` / `第 N 页` is moved onto the label, and a `p.N` / `第 N-M 页` range is kept as `第 N-M 页` (with `page` = the start page). A bare bold quote (`**"…**`) without a label **and** without a matching `译文：` is a role-play line — it is left exactly as the model wrote it, never relabelled as 原文. `lib/classroom/citation-stream.js` buffers whole blocks while streaming, so a heading block is never split in half and no orphan `>` can reach the bubble. Both rewrite paths are ON by default with kill switches `SOCRATOPIA_REPAIR_REWRITE=0` (write path) and `SOCRATOPIA_CITATION_LIVE_REWRITE=0` (stream path); `SOCRATOPIA_CITATION_NORMALIZE=0` turns the check off and `SOCRATOPIA_TURN_STATE_V3=1` switches the classroom to the two-field `TURN_STATE` envelope (default off — the old six-field marker stays in charge). Guarded by `lib/classroom/citation-normalizer-smoke-test.js`, `lib/classroom/citation-stream-smoke-test.js` and `lib/classroom/turn-state-v3-smoke-test.js`.

**Advance-chain hardening (2026-11-30, plan in `docs/reviews/2026-11-30-推进链路加固方案.html`)**: four guards in `lib/progress/kb-progress.js`, all default-on with env kill switches, all covered by `kb-progress-smoke-test.js` / `kb-progress-sse-smoke-test.js`. R0-2 derived marker: when the model forgets the hidden marker, `commitAssistantProgress` derives a conservative page-only marker from the pages the reply cited (`第 N 页`, bare `N 页` since 2026-12-01 — the tutor usually writes 「教材 44 页」, or `p. N`; max in-window, never a concept completion, and a cited page below the recorded `lastTaughtPage` derives *nothing* — the cursor never walks back); commits carry `derivedMarker: true`. Switch `SOCRATOPIA_DERIVED_MARKER=0`. R0-1 question rail: if the streamed reply's closing question does not name the active concept, the SSE tail (before `done`) appends `关于「<title>」，<qa_pairs[0].q>` from the concept card, and the same text joins `rawAssistant` so bubble, saved message and bookkeeping agree; suppressed when the cursor lags (P1), when the model already named the concept, on `[下课]`, and in exercise mode. Switch `SOCRATOPIA_QUESTION_RAIL=0`. R1-1 answer channel: `recordConceptCheck` also counts a check when the learner's substantive reply hits the card's `qa_pairs` answer keywords (two independent hits: latin identifiers ≥3 chars and/or CJK trigrams). Switch `SOCRATOPIA_ANSWER_CHANNEL=0`; the paid semantic-judge channel (~¥0.002/turn) is deliberately not implemented. R1-3 drift watchdog: after each commit, one JSON row (`drift = lastTaughtPage − cursor first page`, plus commitReason/derivedMarker/questionRail) appends to `logs/cursor-drift.jsonl` (same telemetry channel as reply-backstop); 3 consecutive lagging/failed turns per conversation ⇒ `console.warn` printing the `tools/repair-concept-cursor.js` diagnose/repair commands plus a `type:"watchdog"` row; a clean turn resets the streak. Switch `SOCRATOPIA_CURSOR_DRIFT=0`. Companion piece R1-2 lives in `lib/companion-continuity/end-class-commit.js` (`projectProgressMd`): the end-class `progress.md` header (page line + server-ledger line) is rendered from `progress_state.json`, the model's own page heading is stripped and its narrative kept, and a missing/broken state file falls back to the model text verbatim. Rejection feedback (`rejectionDirectiveLine`) carries a gag order in both languages since 2026-12-01: never mention the refusal, the marker, or any internal mechanism to the learner — the tutor once explained its own format rejection to the learner (KUaa). C3 stage 2 (`PAGE_LEVEL_WINDOW_COMPLETE_ENABLED` in `kb-progress.js`) flipped ON 2026-12-01: a page-only textbook that reports the last loaded page now commits `windowComplete`, so the next learner turn passes pendingAdvance verification and the next window loads — no manual page flip or 12-turn threshold wait. Defences unchanged: BUG-0017 clamps only an end+1 report with an explicit completion claim, in-window/non-regression validation still applies, and auto-advance adjacency plus the BUG-0018 taught-to-window-end gate still hold.

**Chat deletes are soft.** The only path that removes a conversation is the sidebar's confirm-free trash button → `DELETE /api/conversations`. That route now moves `chats/<id>.json` into `chats/.trash/` via `lib/chat-trash.js` (`global.__CHAT_TRASH__`, old unlink kept as fallback), so a misclick is recoverable; `GET /api/conversations?trash=1` lists the trash.

**Voice audio caches (2026-12-01)**: two layers — disk `<PROJECT_ROOT>/tts-cache/*.wav` (group-chat synthesis, content-addressed names, read-only via `GET /api/tts-audio`) and renderer IndexedDB `socratopia-voice-cache`/`audio` keyed `${conversationId}:${trackId}` (classroom replay). The disk layer is swept by `lib/tts-cache-janitor.js` (installed from `server.js`; TTL default 24h via `SOCRATOPIA_TTS_CACHE_TTL_HOURS`, startup + hourly via `SOCRATOPIA_TTS_CACHE_SWEEP_MS`, kill switch `SOCRATOPIA_TTS_CACHE_JANITOR=0`); the `before-quit` cleanup in `main.js` is dead code (`if (false)`) — do not rely on it, delete it on the next asar repack. The classroom replay button (`tp`) stays mounted without `audioCachedAt`, and an empty-cache click re-enters the normal synthesis chain (`regenerateVoiceForMessage` beside `eY` in the five page bundles, refuses while `isStreaming`); `voice-runtime-invariants-smoke-test.js` §5b pins the contract — keep the five bundles byte-identical. The IndexedDB layer still has no GC beyond the per-conversation manual clear, and conversation/world deletes do not cascade (audit G2–G5: `docs/reviews/2026-12-01-音频缓存与退出清理审计.html`; execution record: `docs/reviews/2026-12-01-音频缓存清理与播放器常驻执行记录.md`).

**TTS engine selection baseline (2026-12-02)**: the shipping engine is GPT-SoVITS v2ProPlus on local `127.0.0.1:8000` (MIT). That origin is also hard-coded in the CSP `connect-src` allowlist (`resources/server/lib/csp.js`) — changing engine or port means editing that policy plus `csp-smoke-test.js`, otherwise the classroom voice stream is blocked. **TCG-VoxCPM2 was evaluated and rejected** on the same reference audio and the same classroom sentences (RTX 4060 Laptop 8 GB): 6.42 GB VRAM delta / 7486 MB peak (GPT-SoVITS 0.43 GB), RTF **5.31** (GPT-SoVITS 0.50) — 71.7 s for 17 s of audio — with the only win being first-audio latency 0.91–1.12 s vs 4.55–4.77 s; its NTUITIVE licence is **non-commercial only**, so commercial builds cannot ship the weights in-package, and it evicts GPT-SoVITS from the card (they cannot coexist). Its inline 16 non-verbal tags (`[laugh]`/`[sigh]` via `nv_tags.to_model_text`) are usable but slow-path (211–950 s per tagged sentence, and streaming mode disables the internal bad-case retry) — fine for teaser lines, not for the main classroom engine. **Always warm the GPU clock before timing RTF**: this hybrid-graphics laptop drops the dGPU to 210–255 MHz and cold-run numbers read 30–40 % too high (TCG mis-measured as 5.85–6.46, GPT as 0.096–0.245); hold a ~70 s tensor load until the SM clock reaches 2625 MHz. Warming changes only wall time, not output bytes (verified 9/9 MD5-identical). Full data and method: `docs/reviews/2026-12-02-TCG-VoxCPM2对比评估.html` (model and env were deleted the same day; the report carries the verbatim sentences and reference-audio path needed to re-run).

## Critical constraints (miss these = breakage)

- **No `require("fs")` in `.next/server/chunks/*.js`** — webpack can't resolve it. Use `global.__FS__`. Route files (`app/api/*/route.js`) *can* use `require("fs")`.
- **Module `64092`** (LLM core: `mx`/`callLLM`/`$b`) is duplicated across **6 definer files** — chunks `1576.js` and `4092.js`, plus routes `concept-summary`, `flashcard`, `companion/reconcile-persona`, `custom-companions/merge-persona` (the `chat` route has no inline definer; it loads 64092 from chunk `1576.js`). Change all definers when editing LLM logic.
- **Safe string editing in minified bundles**: escape `'` → `\'`, `"` → `\"`, `` ` `` → `` \` ``, `${` → `\${`. Locate syntax errors with acorn: `node -e "require('acorn').parse(require('fs').readFileSync('<file>','utf-8'),{ecmaVersion:2022})"`
- **`release-runtime-manifest.json` is hash-pinned twice** — `main.js:35347` holds its sha256, and it pins `deps.zip` + `.next/node_modules` + `lib/ocr/rapidocr-v5`. Regenerate with `node tools/generate-release-runtime-manifest.js` *and* update that constant if you touch those.
- **Repacking `app.asar` requires re-embedding the `ELECTRONASAR` hash in `Socratopia.exe`.** `fix-asar-integrity.js` is gone — use `node tools/patch-asar-integrity.js` (`--check` to verify only), and close the app first.
- **The renderer markdown pipeline must never emit live HTML.** Pipeline: remark-parse → remark-attention → remark-gfm → remark-rehype → rehype-katex → rehype-stringify. Keep `allowDangerousHtml: true` on **remark-rehype** (otherwise raw HTML is deleted) and keep it **false on rehype-stringify** (otherwise raw HTML becomes live DOM in `target.innerHTML`). Live surfaces: `resources/server/public/selection-dock.js`, `resources/server/.next/static/chunks/app/page-87daa6ca210ab9dc.js`. No `rehype-sanitize` exists in the bundle. Guarded by `resources/server/lib/markdown-render-safety-smoke-test.js`.
- **Every response carries a Content-Security-Policy.** `resources/server/lib/csp.js` (installed from `resources/server/server.js`) patches `setHeader`/`writeHead`. No remote host is allowed (`default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`); `connect-src`/`img-src` also allow the two loopback origins the renderer really uses — `http://127.0.0.1:9` (placeholder cloud API root baked into the bundle) and `http://127.0.0.1:8000` (local speech service) — because dropping them breaks local TTS streaming and avatar images. `'unsafe-inline'`/`'unsafe-eval'` must stay until the inline Next bootstrap script gets a nonce. Guarded by `resources/server/lib/csp-smoke-test.js`.

## Exact commands

| Action | Command |
|--------|---------|
| Syntax check | `node --check <file>` |
| Launch app | `./Socratopia.exe` |
| ASAR extract / repack | `npx asar extract resources/app.asar _asar_extracted/` / `npx asar pack _asar_extracted/ resources/app.asar` |
| Re-embed EXE integrity hash | `node tools/patch-asar-integrity.js` (`--check` to verify only) |
| Repack + re-embed in one go, or safe-abort when the EXE is locked | `node tools/finish-asar-repack.js` (`--check` report only; `--copy` keeps the new asar and emits a patched `Socratopia.patched.exe`) |
| Stage a clean release tree | `node tools/stage-clean-win-release.js stage [src] [dst]` |
| Smoke test (any) | `node <path-to-smoke-test>` (self-contained, no deps, no running app) |
| All smoke tests | `node tools/run-smoke-matrix.js` |
| Gateway probe | `node tools/gateway-monitor/probe-agent-gw.js` (`--report` for stats) — permanent monitor for `agent-gw.kimi.com` (diagnoses `Model attempt execution lease expired`); see `tools/gateway-monitor/README.md`, do NOT delete in cleanups |
| Figure layer | ON by default; `assets.figureLayer: false` in set.json silences the per-turn guide + catalogue. `assets.boxMode` (`geometry` default, `vision`, `off`) only controls how a crop gets its rect |
| Figure adoption over N days | `node tools/figure-adoption-report.js [--days=7] [--since=ISO] [--world=KU]` — turns vs. replies that ordered a figure vs. dead `[图片: …]` leftovers; test: `node tools/figure-adoption-report-smoke-test.js` (the matrix skips `tools/`) |
| Citation history migration | `node tools/normalize-citation-history.js [--dry-run\|--apply] [--restore --from <dir> [--force]] [--world=<id>] [--file=<name>] [--report=<json>] [--yes]` — rewrites saved replies to the canonical quote shape; every rewritten message is verified (idempotent, page kept, no inline layout, no new orphan) and rolled back when it fails, so one bad message never reaches disk. Backups land in `<chats>/.citation-backup/<ISO>/` |
| Concept-cursor repair | `node tools/repair-concept-cursor.js [--world=<id>] [--textbook=<id>] [--dir=<textbookDir>] [--lag=1] [--apply]` — diagnoses a frozen concept cursor (cursor first page `< lastTaughtPage − lag`, same threshold as l2-window `laggingCard`) and advances it to the first uncompleted card with first page `>= lastTaughtPage`. Dry-run by default; `--apply` backs up to `<textbookDir>/.repair-backup/<ISO>/` first and re-reads to verify; never touches `completedConceptIds`. Test: `node tools/repair-concept-cursor-smoke-test.js` |
| Matrix gate | `node tools/smoke-matrix-gate.js <baseline.json> [current.json] [--skip-next] [--strict] [--json <out>]` — compares two matrix reports (ok→fail = regression, a test file that never ran = failure) and runs the `.next/` and `tools/` groups itself so every test on disk ends up with a status |

`tools/new-route.js` was removed; scaffold routes by hand and keep the 3 route manifests consistent.

## Edit targets per change type

| Change | Edit | Restart | Extra |
|--------|------|---------|-------|
| API route logic | `resources/server/.next/server/app/api/*/route.js` | app | `node --check`; include `*-manifest.json` in patches |
| Shared server logic | `resources/server/.next/server/chunks/*.js` | app | No `require("fs")`; edit all 64092 definers |
| React frontend | `resources/server/.next/static/chunks/**/*.js` | app | `node --check` |
| Electron main/preload | Root `main.js` + `preload.js` | app | Repack ASAR + re-patch `ELECTRONASAR` |

Server changes need only a restart (the server runs in place from `resources/server/`). The ASAR is the runtime source for the Electron layer.

## Smoke tests

Smoke tests are co-located with their module. `node tools/run-smoke-matrix.js` walks `resources/server/` minus `node_modules` and `.next`, so the compiled-bundle tests under `.next/` (39 files, 11 of them on the classroom chain) are **not** in the matrix — run them by hand after touching a compiled route (e.g. `node resources/server/.next/server/app/api/chat/chat-end-class-integration-smoke-test.js`) or let `node tools/smoke-matrix-gate.js <baseline.json> [current.json]` run them for you: the gate executes the `.next/` and `tools/` groups itself (120s cap each) and fails on an ok→fail regression or a test file that never ran. Exit code 2 from a test means "skipped here" (missing fixture, environment that cannot host a mock server) and is reported as SKIP, not as a failure. Always run the relevant test plus `node --check` on edited files.

## Python 工具环境（永久约定）

**不要往运行时/系统 python 里直接 `pip install`。** 所有临时工具与脚本用 conda 管环境：

- 用 `E:\Py\Miniconda\python.exe`；可复用已有 env（`base` / `Agent` / `Learn_Com` / `Wasi` / `Web`）或新建专用 env。
- 装包走该 conda：`E:\Py\Miniconda\Scripts\conda.exe run -n <env> python -m pip install <pkg>`。

原因：打包运行时 `D:\model_tts\GPT-SoVITS-1007-cu124\GPT-SoVITS-1007-cu124\runtime\python.exe` 是**部署环境**，不是开发环境。往里装包会连带升级 `numpy`，而 `numba`（`librosa` 依赖）硬性要求 `numpy <= 2.3`：2026-10-13 实测装 `opencv-python-headless` 把 numpy 顶到 2.4.6，`numba` 直接 `ImportError`，且 opencv 5.0 移除了 `cv2.CascadeClassifier`。真要在 runtime 里装就必须锁版本（`numpy==1.26.4` + `opencv-python-headless==4.10.0.84`）。

运行该 runtime 的脚本时仍要给它 `cwd=<TTS>` 与 `PYTHONPATH=<TTS>;<TTS>\GPT_SoVITS` —— 这只影响运行时，不改变装包位置。

## 成本护栏（按量付费接口）

- **先估算、再确认**：调用任何按量计费的生成接口（MiniMax 视频 / 语音 / TTS / 图像、批量 LLM 调用等）之前，必须先算出预计花费（单价 × 数量 × 时长/次数）并**明确告知用户、取得确认**再发起批量调用。预估总额 > ¥20，或单条调用 > ¥1 的批次，一律先问过用户。
- **先小样、再放量**：实验类批量调用先跑 3~6 条小样，汇报实际消耗与产出质量，用户认可后再扩到几十条。
- **跑完立刻对账**：一批调用结束后给出「预估 vs 实际」花费对照，便于用户校准预算。
- **不得擅自升级档位或加批次**：实验里换用更贵的模型档位（如 H3 → H3-Max）、加分辨率/加时长/加条数，都是**新的花钱动作**，必须单独问过用户；不允许"顺手加一组消融"或"先跑起来再说"。
- 单价以官方文档为准（MiniMax 视频定价：<https://platform.minimax.cn/docs/pricing/overview>），估算时注明所用单价与日期，不要用过时单价。

### 价格表未知时（硬性要求）

- **不知道单价 = 不许开跑**：动手前先抓取官方定价页（`.md` 后缀可直接 fetch；`platform.minimax.com` 会跨域跳转到 `platform.minimax.cn`，用 `.cn` 主机），把**当次会用到的那几行单价连同日期写进给用户的回复**，再问要不要跑。
- **默认走便宜档**：批量探索一律用最便宜档（视频 `MiniMax-H3-Lite 480P` ¥0.16/s、`image-01` ¥0.025/张、LLM `MiniMax-M3.1-Flash` ¥1/M in + ¥4/M out）；贵档（`MiniMax-H3`/`H3-Max` 768P ¥0.50/s）只在用户点头后用于少量成品。
- **分层用模型，而不是一刀切**：L0 免费层（代码渲染 SVG/HTML/Canvas、ffmpeg 本地合成）→ L1 便宜档批量（Lite 480P / image-01 / M3.1-Flash）→ L2 贵档成品（H3 768P），每升一层都要单独报成本、单独确认。
- **每次调用前一行成本预估**：不要等跑完才报费用；调用前就写"本次预计 ¥X"。

### MiniMax 常用单价速查（2026-11-03 官方定价，核对时以文档为准）

| 能力 | 模型 | 单价 |
|---|---|---|
| 图像 | `image-01` / `image-01-live` | ¥0.025/张 |
| 视频 480P | `MiniMax-H3-Lite` | ¥0.16/s |
| 视频 768P | `MiniMax-H3-Lite` | ¥0.26/s |
| 视频 768P | `MiniMax-H3-Highspeed` | ¥0.40/s |
| 视频 768P / 2K | `MiniMax-H3` | ¥0.50/s / ¥0.80/s |
| 视频 768P | `MiniMax-H3-Max` | ¥0.50/s（输入图片 ¥0.50/张，前 2 张免费） |
| 提示词增强 | `MiniMax-H3-Context-IR` | ¥5.80/M in + ¥23.00/M out |
| LLM | `MiniMax-M3.1-Flash` | ¥1/M in + ¥4/M out |
| LLM | `MiniMax-M3`（标准，≤512k，五折） | ¥2.10/M in + ¥8.40/M out |
| TTS | `speech-2.8-turbo` / `speech-2.8-hd` | ¥2.00 / ¥3.50 每万字符 |
| 视觉判定 | `API-vlm`（MCP） | ¥0.025/次 |

## Never commit

`resources/settings.json` (API keys), `resources/set.json` (teaching-model config), `resources/app.asar`, `resources/rules/*` (except `rules_zh_classroom_compact.md`), or user data.

Tracked on purpose: `resources/bundled-content/` (read-only seed content, and the publishing home for world-lore card bundles at `<lang>/world-lore/<canon>/`) and `资料/` (world-lore evidence archive). `.gitattributes` disables line-ending conversion under `资料/来源原文/**` and `资料/可用文本/**` because `资料/索引/下载清单.json` pins LF-based SHA-256 values and the repo runs `core.autocrlf=true`.

## Style

- **Write findings into the deliverable, not the chat box (owner, 2026-11-23).** Every explanation, recommendation, and open question that is meant for the owner goes into the report/document being built (appendices included); the chat reply is one line naming the file that changed. Do this by default on every task, without being asked again.
- **Annotate terms, and make the annotation hoverable (owner, 2026-11-23).** Coverage is the *union* of three categories — technical terms, English identifiers, project-specific concepts — so a file, function, variable, event name, or log field counts even when it is not a "concept". Each glossary entry carries three parts separated by `|`: origin/why it exists, what can act on it, and the effect of getting it wrong (the popover renders them as 背景/可做/作用, not a one-line definition). Reports and docs carry one shared glossary (`GLOSSARY` map + a single delegated `mouseover`/`focusin` listener that opens a small popover below the term, flipping above near the viewport edge, `Esc` to close, `aria-describedby` for screen readers). Add new terms to the map, never inline in prose; quoted code samples and generic English function words are the only exemptions.
- Match surrounding bundled code (CommonJS, 2-space indent, camelCase, PascalCase for models); never reformat generated files.
- Put temp work in `tmp/` or `outputs/`.
- New smoke tests: `<module>-smoke-test.js` beside the module.
- Commit subjects: concise imperative, focused on shipped behavior.
