# 干净源码仓库抽取记录（CLEAN-REPO-MANIFEST）

> 本文记录 `Socratopia-clean` 的抽取规则、排除清单、安全扫描与校验结果，供复核与后续维护使用。
> 生成时间：2026-12-08　｜　源仓库：`E:\huanjing\sogeladi\Socratopia`（全程只读）　｜　目标仓库：`E:\huanjing\sogeladi\Socratopia-clean`

## 1. 结果摘要

| 项目 | 结果 |
|---|---|
| 文件数 | **614**（含本文件；不含 `.git/`） |
| 总大小 | **约 9.0 MB（9.03 MB）** |
| 最大单文件 | `main.js` 1.33 MB（1,389,602 B，Electron 主进程工作副本） |
| 超过 10 MB 的文件 | **0** |
| 超过 50 MB 的文件 | **0** |
| 真实凭证 | **0**（详见 §5；测试 mock / canary 共 23 处，均非凭证） |
| 与源仓库字节一致的文件 | **605 / 605**（SHA-256 全量比对；9 个本次生成或重写的文件除外） |
| `.git` 历史 | 未复制；重新初始化后按“首提交 → 发布记录 → 补全”分次提交 |

## 2. 抽取方式

1. **两轮白名单**：第一轮以源仓库 `git ls-files` 的跟踪清单为输入（12,639 个跟踪文件中筛选）；第二轮（发布后复核）补入工作区中**未跟踪、但被 `server.js` 或文档直接引用的文本源码**——`lib/` 新子系统（`gemini-native-compat`、`classroom/citation-normalizer`、`classroom/citation-stream`、`classroom/turn-state-v3`、`model-switcher`、`provider-switch`、`tts-cache-janitor`、`post-class-notes/v4` 等）、`public/` 注入脚本、`docs/collab/`、`docs/reviews/`、`tools/` 新脚本与根 `use-*.cmd`，共 98 个文件。`.next/`、`.qctl/`（运行时状态）、`.superpowers/`（协作草稿）、二进制与真实配置仍未进入。
2. **扩展名过滤**：只保留文本源码/配置/文档（`.js` `.mjs` `.json` `.md` `.py` `.ps1` 等）；剔除模型权重、可执行文件、媒体、压缩包、数据库。
3. **路径过滤**：剔除 `.next/`（webpack 编译产物）、`node_modules/`、`release/`、`deps.zip`、`release-runtime-manifest.json`（其哈希钉住的文件不在快照内，保留会误导）、OCR 二进制与模型、头像素材、数据集、世界设定取证档案、角色素材。
4. **原仓库零改动**：所有操作只读取源路径、只写入新目录；未执行删除、移动、`git` 历史改写。

## 3. 保留清单

| 路径 | 文件数 | 大小 | 说明 |
|---|---:|---:|---|
| `main.js`、`preload.js` | 2 | 1.36 MB | Electron 主进程 / 预加载脚本（工作副本，esbuild 产物但按手写源码维护） |
| 根目录 `*.md`、`package.json`、`opencode.json` | 29 | 0.71 MB | 27 份技术报告/方案/契约 + acorn 声明与 opencode 配置 |
| 根 `use-*.cmd` | 3 | 1 KB | 切换模型配置的薄封装（调用 `tools/switch-llm.js`） |
| `docs/` | 84 | 1.49 MB | `MASTER.md`、`project-reconstruction/`、`collab/`、`reviews/`、`superpowers/`、`external/` |
| `resources/server/server.js` | 1 | 0.10 MB | 服务端入口（1,508 行） |
| `resources/server/lib/` | 366 | 4.32 MB | 手写子系统：adaptive / assets / classroom / close-reading / companion-continuity / knowledge / markdown / math-speech / ocr / post-class-notes / practice / progress / reading / reasoning / resume + 顶层模块与冒烟测试 |
| `resources/server/public/` | 10 | 0.41 MB | 注入脚本、`voice-catalog.json`、`book-index.json`、课后笔记 v4 前端资源 |
| `resources/server/*-smoke-test.js`、`smoke-test-utils.js` | 10 | 0.26 MB | 顶层冒烟测试与共享工具 |
| `resources/server/package.json` | 1 | 2 KB | 依赖清单（`scripts/` 不可运行） |
| `resources/rules/` | 3 | 64 KB | 课堂提示词规则（中/英） |
| `resources/bundled-content/**/*.md` | 33 | 94 KB | 世界种子内容（仅 Markdown，图片已剔除） |
| `resources/settings.example.json`、`set.example.json` | 2 | 4 KB | 脱敏配置样例（占位符） |
| `tools/` | 56 | 0.38 MB | 冒烟矩阵、ASAR 完整性、发布暂存、协作出包、课堂验证脚本 |
| `PROJECT_MATH_SPEECH_DOSSIER/` | 8 | 38 KB | 数学公式语义化项目档案 |
| `samples/` | 3 | 3 KB | 会话与教学进度的脱敏极简样例 |
| 根 `.gitignore`、`.gitattributes`、`README.md` | 3 | 12 KB | 本次生成 |

> `resources/server/lib/ocr/rapidocr-v5/` 仅保留 `LICENSE`、`README.md`、`THIRD_PARTY_NOTICES.md`（第三方许可证与说明）；其可执行文件与 ONNX 模型（约 39 MB）已剔除。

## 4. 排除清单

| 路径 / 模式 | 源仓库体积 | 原因 |
|---|---:|---|
| `.git/` | 464.2 MB | 旧的大体积提交历史，按要求彻底丢弃 |
| `tmp/` | 2,468.6 MB | 会话临时产物、协作包、回收站 |
| `outputs/` | 168.0 MB | 试验输出与快照 |
| `release/` | 543.4 MB | 可再生的发布树 |
| `resources/server/node_modules/` | 595.9 MB | 依赖 |
| `resources/server/.next/` | 116.2 MB（跟踪 11.4 MB） | webpack 编译产物，非源码 |
| `resources/server/deps.zip` | 35.2 MB | 运行时依赖压缩包 |
| `rapidocr-v5` 二进制/模型 | 39.4 MB | `.exe` + `.onnx` 模型权重 |
| `resources/server/public/avatars/` | 13.9 MB | 角色头像素材 |
| `agent-task-datasets/` | 144.1 MB | Agent 评测数据集（含 LFS 大对话档） |
| `角色/` | 107.0 MB | 32 个角色的设定与立绘 |
| `资料/` | 66.3 MB | 世界设定取证档案（HTML/文本/SHA-256 清单） |
| `*.pt` `*.pth` `*.bin` `*.safetensors` `*.ckpt` `*.onnx` `*.gguf`、`models/`、`checkpoints/` | — | 模型权重与缓存 |
| `*.zip` `*.tar.gz` `*.parquet` `*.db` `*.sqlite`、`logs/`、`*.log`、`*.jsonl` | — | 数据集、日志、归档 |
| `venv/` `.venv/` `env/` `__pycache__/` `dist/` `build/` | — | 依赖与编译产物 |
| `.env` `*.key` `*.pem` `*credentials*.json` `*service-account*.json` | — | 敏感凭证 |
| 根 `UI升级报告.html`、`docs/**/*.png`、`resources/bundled-content/**/*.png` | — | 单页 HTML 与截图素材，非源码 |
| `resources/settings.json`、`resources/set.json` | — | **未跟踪的真实配置，含活密钥，从未复制** |

## 5. 敏感信息扫描

对全部 611 个文本文件（`.js/.mjs/.cjs/.json/.md/.txt/.html/.css/.ps1/.py/.cmd`）做正则扫描：

| 模式 | 结果 |
|---|---|
| `AIza[0-9A-Za-z_-]{35}`（Google API key） | 0 |
| `sk-[A-Za-z0-9_-]{16,}`（OpenAI 风格 key） | 0 |
| `ghp_` / `gho_` / `github_pat_`（GitHub token） | 0 |
| `AQ.[A-Za-z0-9_-]{20,}`（Google OAuth） | 0 |
| `xox[baprs]-`（Slack token）、`AKIA[0-9A-Z]{16}`（AWS） | 0 |
| `-----BEGIN ... PRIVATE KEY-----` | 0 |
| `password/passwd/pwd = "..."`、`api_key/secret = "..."` | 23 处，**均为测试 mock / canary，非凭证** |

23 处全部位于冒烟测试、`smoke-test-utils.js` 或本文的示例代码中，取值形如 `mock-key`、`test-only`、`ds-test-key`、`gem-test-key`、`CANARY_MUST_NOT_REACH_PDF_WORKER`。代表性两处：

- `resources/server/lib/pdf-ocr-coordinator-hardening-smoke-test.js:11` 的 canary 用于断言 API key 不会泄漏给 PDF worker 子进程；替换会破坏测试语义，故保留。
- `resources/server/lib/model-switcher-smoke-test.js:143-146` 的 `ds-test-key` / `gem-test-key` 是模型切换测试的夹具值，不对应任何真实账号。

处置说明：
- 真实 `resources/settings.json` / `set.json` 未复制；新仓库只含 `*.example.json`，密钥字段全部为 `YOUR_API_KEY` / `YOUR_MODEL_ID`。
- `.gitignore` 已显式忽略 `resources/settings.json`、`resources/set.json`、`.env*`、`*.key`、`*.pem`、`*credentials*.json`、`*service-account*.json`，并保留 `!*.example.json`。

## 6. 体积与完整性校验

- 总大小 9.03 MB，最大单文件 1.33 MB；**无任何文件超过 10 MB**。
- 对 605 个从源仓库复制的文件逐一比对 SHA-256：**605 identical / 0 changed / 0 missing**（第二轮补入的 98 个文件也全部逐字节一致）。
- 生成/重写文件共 9 个：`README.md`、`.gitignore`、`.gitattributes`、`resources/settings.example.json`、`resources/set.example.json`、`samples/`（3 个）、本文件。
- `git add -A` 后共 614 个文件；`git status --ignored` 无输出 —— 没有被误忽略的应跟踪文件。

## 7. 已知限制

1. **不可直接启动**：缺少 `.next/` 编译产物、`node_modules/`、`resources/app.asar` 与发行版 EXE。本仓库是阅读/检索/二次开发底稿，不是可运行发行版。
2. **部分冒烟测试不可跑**：依赖 `.next/node_modules` 的测试会失败或以退出码 2 跳过；纯 Node 测试（如 `lib/csp-smoke-test.js`）可运行。
3. **文档存在少量死链**：`docs/` 与 `CLAUDE.md` 中指向 `agent-task-datasets/`、`资料/`、`角色/` 等未随快照保留的路径仍会 404；`docs/collab/`、`tools/build-collab-pack.js`、`tools/trash.js` 等本轮已补齐。
4. **前端无源码**：React 前端只以 `.next/static/chunks/` 编译产物存在，按要求未纳入，因此前端行为只能从文档与 `public/` 注入脚本推断。

## 8. 发布记录（2026-12-08）

已发布到 `https://github.com/sun-niming/Socratopia.git`，默认分支 `main`，首提交 `0fc2b84`（516 文件 / 7.50 MB 检出体积 / 最大单文件 `main.js` 1.29 MB）。

首次强推后，旧仓库仍有 110 个 LFS 对象（258.3 MB）留在远端并计入配额，另有 6 个旧分支和 2 个 tag 指向旧历史。按 GitHub 官方文档，LFS 对象无法单独删除，唯一自助方式是删除仓库后重建；因此当天将仓库**删除后同名重建**并重新推送。重建后仓库只保留 `main` 一个分支，无 tag、无 LFS 对象——用旧 OID 查询 LFS batch API 返回 `404 Object does not exist on the server`。代价是原仓库 3 个 star 归零；简介与 7 个 topics 已恢复。

2026-12-08 22:40 复核补全：首轮白名单只取 `git ls-files`，漏掉了工作区中未跟踪但正在使用的源文件——`server.js` 启动即 `require('./lib/gemini-native-compat.js')`，该文件当时不在快照内。第二轮补入 98 个文本源文件（提交 `049450d`），补全后仓库为 **614 文件 / 9.03 MB**；新增文件均小于 1.4 MB，不产生新的 LFS 对象。本文 §1/§3/§5/§6 的计数已同步。

```powershell
# 重建后推送（已完成，留档）
git remote add origin https://github.com/sun-niming/Socratopia.git
git push -u origin main
```

## 9. 回滚

- 本快照完全独立：删除 `E:\huanjing\sogeladi\Socratopia-clean` 即可回到操作前状态。
- 源仓库 `E:\huanjing\sogeladi\Socratopia` 未被修改；其 `git status` / `git log` 不受本次操作影响。
