# Socratopia 总文档（MASTER）

> 本文是**导航 + 状态**，不复制专题细节：每个专题给出「一句话 + 去哪看原文」。
> 工作区：`E:\huanjing\sogeladi\Socratopia`　分支：`feat/ui-typography-p2`　HEAD：`b8cb0c6`（2026-11-23 15:41）　最近更新：2026-12-01
> 面向两类读者：**想了解全貌的人**（本文）；**要动手改代码的 agent**（[`../CLAUDE.md`](../CLAUDE.md) 与 [`../AGENTS.md`](../AGENTS.md) 是工作契约，不重复）。

---

## 0. 三分钟上手

| 你想知道的 | 去哪儿 |
|---|---|
| 这个仓库到底是什么形态、为什么这么怪 | [§1 仓库形态](#1-仓库形态) · [`../README.md`](../README.md) |
| 怎么启动、怎么改、怎么验证 | [§2 四张命令卡](#2-四张命令卡) · [`../AGENTS.md`](../AGENTS.md#exact-commands) |
| 某个功能做没做完、文档在哪 | [§3 功能专题索引](#3-功能专题索引) |
| 项目历史、22 个 BUG、技术债 | [§4 项目史与 BUG](#4-项目史与-bug-台账) |
| 素材、数据集、取证档案的边界 | [§5 数据与内容资产](#5-数据与内容资产) |
| 密钥会不会漏、仓库是不是公开的 | [§6 安全与密钥边界](#6-安全与密钥边界) |
| 临时文件往哪放、多久清一次 | [§7 仓库卫生](#7-仓库卫生) |
| 全部文档在哪、是什么状态 | [§8 文档地图](#8-文档地图) |
| 现在手上没做完的事 | [§9 当前工作状态](#9-当前工作状态) |
| **十月/十一月做了什么** | [`reviews/2026-10-11-编码回顾.md`](reviews/2026-10-11-编码回顾.md) |
| **十月/十一月有什么漏洞** | [`reviews/2026-11-漏洞筛查与点评.md`](reviews/2026-11-漏洞筛查与点评.md) |
| **仓库整理动了什么** | [`reviews/2026-11-仓库整理执行记录.md`](reviews/2026-11-仓库整理执行记录.md) · [`reviews/2026-12-01-沙箱权限与outputs清理执行记录.md`](reviews/2026-12-01-沙箱权限与outputs清理执行记录.md) |
| **评审出过什么事故** | [`reviews/2026-12-07-T4验收失职与更正记录.md`](reviews/2026-12-07-T4验收失职与更正记录.md)（三条扣分与实测相反 → V4 结算不予；含根因与强制复核规则） |

---

## 1. 仓库形态

**一句话**：这是 Socratopia 的**打包产物仓库**，不是可编译的源码树。

- 没有构建流水线会从源码重新生成 bundle；所有改动都是对编译产物（webpack/esbuild 输出）的**外科式补丁**，靠 `node --check` / acorn + 就地冒烟测试验证。
- 唯一可以当普通源码编辑的：`resources/server/server.js` 与 `resources/server/lib/**`（2026-12-01 实测：**111 个顶层文件**＝96 个模块 + 15 个子系统目录，冒烟测试全仓 220 支）。
- 根目录 `main.js` / `preload.js` 是 Electron 层的**工作副本**，运行时的真身在 `resources/app.asar` 里。
- 上游源码仓库是 macOS 的 `socralab-app/v2`；Windows 侧的工作副本在 `E:\huanjing\sogeladi\Socratopia_2.0\Socratopia`（改生代码前先 diff）。

### 三层架构

```mermaid
flowchart TB
  subgraph M["① Electron 主进程"]
    MAIN["main.js / preload.js<br/>（运行时在 resources/app.asar/dist-electron/）"]
  end
  subgraph S["② Next.js 服务（子进程，cwd=resources/server/）"]
    SRV["resources/server/server.js<br/>127.0.0.1:&lt;动态端口&gt;<br/>端口写入 &lt;userData&gt;/.server-port"]
    LIB["resources/server/lib/**<br/>手写子系统（global.* 注入）"]
    API["resources/server/.next/server/app/api/**<br/>编译后的路由"]
  end
  subgraph F["③ React 前端（BrowserWindow 内）"]
    CH["resources/server/.next/static/chunks/**"]
  end
  MAIN -->|"fork + 注入 global.*"| SRV
  MAIN -->|"contextBridge: window.electronAPI"| F
  SRV --> LIB
  SRV --> API
  API --> F
```

- `server.js:881-900` 的模块表把子系统挂到 `global.*`；编译产物无法 `require()` 的模块只能从那里取（新增模块要加一行表）。
- `.next/server/chunks/*.js` **不能** `require("fs")`，只能用 `global.__FS__`；路由文件 `app/api/*/route.js` 可以。
- 鉴权：除 `/api/account/init` 外，路由通过 `lib/route-auth.js` + `lib/local-request-auth.js` 的**能力令牌门面**（fail-closed）；受保护路由清单与实测口径见 [`reviews/2026-11-漏洞筛查与点评.md`](reviews/2026-11-漏洞筛查与点评.md) §3.5。

---

## 2. 四张命令卡

```powershell
# 启动
./Socratopia.exe

# 语法检查（改过任何 .js 都跑）
node --check <file>
node -e "require('acorn').parse(require('fs').readFileSync('<file>','utf8'),{ecmaVersion:2022})"   # 精确定位语法错

# 冒烟测试（自包含，无依赖、无需启动应用）
node <模块旁的 *-smoke-test.js>
node tools/run-smoke-matrix.js                       # 批量；注意它跳过 .next/ 与 tools/
node resources/server/.next/server/app/api/chat/chat-end-class-integration-smoke-test.js   # .next/ 里的要手跑

# 重打包（改了 Electron 层）
node tools/finish-asar-repack.js                     # 一条龙：同步→打包→重嵌 ELECTRONASAR
node tools/patch-asar-integrity.js --check           # 只校验
```

| 改什么 | 改哪里 | 之后要做什么 |
|---|---|---|
| API 路由逻辑 | `resources/server/.next/server/app/api/*/route.js` | `node --check`；改了路由集合要同步三份 manifest |
| 共享服务逻辑 | `resources/server/lib/*.js`（手写）或 `.next/server/chunks/*.js` | 同上；chunk 内禁用 `require("fs")`；改 LLM 核心要改全部 6 份 definer（模块 `64092`） |
| 前端 | `resources/server/.next/static/chunks/**/*.js` | `node --check` |
| Electron 主进程 / preload | 根 `main.js`、`preload.js` | 重新打包 ASAR + 重嵌完整性哈希（**EXE 被占用时会静默产出不匹配的一对**） |

---

## 2b. 模型协作出包

把活交给外部模型时按层出包，别整包给：

```powershell
node tools/build-collab-pack.js --tier l0,l1 --id <id>          # 预演
node tools/build-collab-pack.js --tier l0,l1 --id <id> --write  # 过门禁出包
node tools/build-collab-pack.js --verify tmp/collab-packs/<id>  # 收包复验
```

分层（L0 规则 / L1 代码 / L2 运行时 / L3 资源）与上限、任务书模板、两栏验收、危险操作上报、留痕格式全在 [`collab/README.md`](collab/README.md)。输出固定 `tmp/collab-packs/`（子进程 token 是 Low IL，`docs/`、`outputs/`、`tools/`、`resources/` 都是 Medium 标签，写不进；文件工具例外。`win-unpacked/` 已于 2026-12-08 删除）。

---

## 3. 功能专题索引

| 功能 | 状态 | 权威文档 | 主要代码位置 |
|---|---|---|---|
| 苏格拉底式课堂主链（问答、下课交接） | 已交付 | `docs/project-reconstruction/02-module-dossiers/classroom-main-chain.md` | `app/api/chat/`、模块 64092 |
| 自适应教学（诊断、知识图谱、练习编排） | 已交付 | `ADAPTIVE_TEACHING_MODE_TECHNICAL_REPORT.md`、`方案.md` | `lib/adaptive/`（52 文件） |
| 推进链路（L2 窗口、页锚点、派生标记、提问轨、漂移看门狗） | 已交付（2026-11-30 / 12-01，全部默认开启且有 env 开关） | [`reviews/2026-11-30-推进链路加固方案.html`](reviews/2026-11-30-推进链路加固方案.html) | `lib/adaptive/l2-window.js`、`lib/progress/kb-progress.js`、`lib/companion-continuity/end-class-commit.js` |
| 课堂沟通层（引文归一化、流式缓冲、回合状态） | 已交付 | [`reviews/2026-11-引文归一化修复执行记录.md`](reviews/2026-11-引文归一化修复执行记录.md) | `lib/classroom/{citation-normalizer,citation-stream,turn-state-v3}.js` |
| 知识源（知识库构建/发布/质量） | 已交付 | `docs/project-reconstruction/02-module-dossiers/knowledge-source-provider.md` | `lib/knowledge/`、`lib/kb-*.js` |
| 图像资产层 P0（落盘/索引/序列化/接口/截图） | 已交付并被复用 | `IMAGE_ASSET_LAYER_P0_COMPLETION_REPORT.md`、`IMAGE_ASSET_LAYER_P0_ACCEPTANCE_REVIEW.md` | `lib/assets/`（14 文件）、`public/asset-capture.js` |
| 图像资产层 T13（页渲染/下单契约） | **已收口**：原 640 行几何裁图休眠代码已于 `73ddad1` 物理删除；仅保留 AI 自绘 SVG 与交互动画；`book://` PDF 裁图与教材图资产已于 2026-11 退役 | `IMAGE_ASSET_LAYER_T13_COMPLETION_REPORT.md`（§13–§14、§16）、[`reviews/2026-11-下线教材裁剪与截屏入口.md`](reviews/2026-11-下线教材裁剪与截屏入口.md) | `lib/pdf-page-render.js`、`lib/assets/intents.js` |
| 选段朗读 + 教学节奏 | **已收口**（2026-11-03 跑通测试并提交；渲染管线已加固） | `docs/selection-dock-teaching-pace/DESIGN.md` | `public/selection-dock.js`、`lib/adaptive/teaching-pace.js`、`lib/textbook-text-index.js` |
| 渲染与内容安全（XSS 收口 + CSP 下发） | 已交付（2026-11-03） | `docs/reviews/2026-11-漏洞筛查与点评.md` §2.1 | `lib/csp.js`、`lib/markdown-render-safety-smoke-test.js`、`lib/csp-smoke-test.js`、`resources/server/server.js` |
| OCR 管线（教材页识别、质量判定、批量缓存） | 已交付 | `OCR_DEADLINE_LIVELOCK_AND_STREAM_LEAK_FIX.md` | `lib/ocr/`（24 文件）、`lib/pdf-ocr-coordinator.js` |
| 自动翻页（阅读窗口推进） | 已交付 | `AUTO_ADVANCE_WINDOW_REPAIR_CHANGELOG.md`、`AUTO_ADVANCE_PAGE_ONLY_STALL_FIX_PLAN.md` | `lib/adaptive/`、`lib/reading/` |
| 数学公式语义化朗读 | 已交付 | `MATH_SPEECH_CORE_{DEVELOPMENT_SPEC,ACCEPTANCE_SPEC,COMPLETION_REPORT}.md` | `lib/math-speech/`（34 文件） |
| TTS / 内联朗读协议 | 已交付 | `TTS_OPTIMIZATION_CHANGELOG.md`、`SAY_INLINE_SPEECH_PROTOCOL_CHANGELOG.md` | `lib/voice-*` |
| 语音音频缓存（磁盘 janitor + IndexedDB 回放 + 空缓存重生成） | 已交付（2026-12-01）；IndexedDB 层仍无 GC | [`reviews/2026-12-01-音频缓存与退出清理审计.html`](reviews/2026-12-01-音频缓存与退出清理审计.html)、[`reviews/2026-12-01-音频缓存清理与播放器常驻执行记录.md`](reviews/2026-12-01-音频缓存清理与播放器常驻执行记录.md) | `lib/tts-cache-janitor.js`、`server.js`、页面 chunk 的 `regenerateVoiceForMessage` |
| 课后笔记（保存可靠性/质量，现行 **v4.9 / UI v4.6 Tufte Scholar**） | 已交付（2026-12-07 合并 v4.9） | [`reviews/2026-12-07-课后笔记v4.9合并记录.md`](reviews/2026-12-07-课后笔记v4.9合并记录.md)、`POST_CLASS_NOTES_2_0_*` | `lib/post-class-notes/`、`public/post-class-note-v4.*` |
| 练习（practice） | 已交付 | `PRACTICE_FEATURE_TECHNICAL_PLAN_AND_CLAUDE_PROMPTS.md` | `lib/practice/`（13 文件） |
| 课堂上下文（DeepSeek V4 Flash） | 已交付 | `DEEPSEEK_V4_FLASH_CLASSROOM_{PLAN,IMPLEMENTATION_CHECKLIST,ACCEPTANCE}.md` | `lib/close-reading/`（15 文件） |
| LLM 成本与缓存治理 | 已交付（2026-10-22） | `docs/llm-cost-and-cache-optimization.md`、[`reviews/2026-11-09-缓存命中审查报告.md`](reviews/2026-11-09-缓存命中审查报告.md) | `lib/model-router.js`、`lib/llm-gateway.js`、`lib/responses-api-compat.js` |
| thinking 门控 | 已交付 | `LLM_THINKING_FIX_CHANGELOG.md` | `lib/reasoning/`（17 文件）、`lib/thinking-capability.js` |
| 聊天软删除（可恢复） | 已交付 | — | `lib/chat-trash.js` |
| Agent 评测任务包（T1/T3/T4） | 已交付 | `agent-task-datasets/`（含评分方锚点答案） | 数据集（LFS） |

---

## 4. 项目史与 BUG 台账

| 主题 | 位置 |
|---|---|
| 项目地图 | `docs/project-reconstruction/00-phase-a-project-map.md` |
| 产品愿景与演进 | `docs/project-reconstruction/01-product-vision-and-evolution.md` |
| 模块档案（9 篇） | `docs/project-reconstruction/02-module-dossiers/` |
| 时间线 | `docs/project-reconstruction/03-timeline.md` |
| **BUG 台账（22 个，含证据与复现）** | `docs/project-reconstruction/04-bug-ledger.md` |
| 技术债与风险 | `docs/project-reconstruction/05-tech-debt-and-risks.md` |
| 重构路线 | `docs/project-reconstruction/06-refactor-roadmap.md` |
| 旧文档分级 | `docs/project-reconstruction/07-legacy-docs-assessment.md` |
| 本分支 vs 本体边界 | `docs/project-reconstruction/09-original-vs-branch-boundary.md` |
| 验证基线 | `docs/project-reconstruction/10-verification-baseline.md` |
| 实机冒烟记录 | `docs/project-reconstruction/13-live-e2e-smoke.md` |
| 决策记录 / 证据 / 清单 / 开放问题 | `docs/project-reconstruction/{DECISIONS,EVIDENCE,INVENTORY,OPEN-QUESTIONS}.md` |
| **十月—十一月复盘** | `docs/reviews/2026-10-11-编码回顾.md` |

---

## 5. 数据与内容资产

| 资产 | 位置 | 约束 |
|---|---|---|
| 世界设定取证档案（44 个来源：原文 HTML + 抽取文本 + 索引） | `资料/` | `资料/索引/下载清单.json` 按 **LF 字节**钉死 SHA-256；`.gitattributes` 已对 `资料/来源原文/**`、`资料/可用文本/**` 关闭换行转换，**不要"修"行尾** |
| 角色设定、人设模板、立绘（32 个） | `角色/` | 入库 |
| 只读种子内容（世界预设、候选头像） | `resources/bundled-content/{zh,en,zh-TW}/initial_world/` | **只读**；世界 lore 卡片发布 home 在 `resources/bundled-content/<lang>/world-lore/<canon>/` |
| Agent 评测任务包 | `agent-task-datasets/` | `**/chats/*.json` 走 **Git LFS**（有两个 99 MB / 121 MB 的对话档，超 GitHub 单文件上限）；克隆前先装 `git lfs` |
| 数学语音项目档案 | `PROJECT_MATH_SPEECH_DOSSIER/` | 与 `MATH_SPEECH_CORE_*` 互链，不合并 |
| 发布快照 | `release/win-unpacked` | 2026-12-08 起**不再入库**（旧 `win-unpacked/` 已移入回收站，batch `20261208-151636-e5f9`）；用 `node tools/stage-clean-win-release.js stage . release/win-unpacked` 现场生成；`settings.json`/`set.json` 需手工回填 |
| 用户运行数据 | `%APPDATA%/socratopia/project-data` | 账号维度：`accounts/<accountId>/profiles/<pid>/worlds/<wid>/`；**永不入库** |

---

## 6. 安全与密钥边界

| 规则 | 状态（2026-11-03 取证） |
|---|---|
| `resources/settings.json`（端点 + API key）、`resources/set.json`（角色→模型）**绝不入库** | `.gitignore` 逐条实测覆盖（含 `settings*.json` / `set*.json` 模式与已删除的 `win-unpacked/` 副本（规则仍留着，恢复快照即复生效） |
| 历史里有没有密钥？ | **没有**。`git log --all -- resources/settings.json resources/set.json` 为 0 命中；全历史对象扫描只有 2 个无关 lore 卡片；`sk-*` 形态只命中测试夹具（`task-isolation-smoke-test` 等） |
| 这个仓库公开了吗？ | **公开**。`origin = https://github.com/sun-niming/Socratopia.git`，GitHub API 返回 `"private":false`（创建 2026-10-19，最近推送 2026-10-22） |
| `resources/rules/*`、用户数据、`app.asar` | 不入库（例外：`rules_zh_classroom_compact.md` 入库） |
| 能力令牌与账号域 | `lib/route-auth.js` + `lib/local-request-auth.js`：**fail-closed**（缺 verifier ⇒ 503 `auth_unavailable`；缺头 ⇒ 401 `auth_missing`），账号域由 `assertAccountScope` 校验 |
| 渲染层内容安全 | markdown 渲染管线的 `rehype-stringify` 端已固定为 `allowDangerousHtml:false`（原始 HTML 转义成可见文本，不落 DOM）；`lib/csp.js` 由 `resources/server/server.js` 统一给**所有**响应下发 CSP（`default-src 'self'` + `object-src/frame-ancestors 'none'`）。回归测试：`resources/server/lib/markdown-render-safety-smoke-test.js`、`resources/server/lib/csp-smoke-test.js` |
| 已知安全发现 | 见 [`reviews/2026-11-漏洞筛查与点评.md`](reviews/2026-11-漏洞筛查与点评.md)：**2 条高危已处理**（V-01 渲染层 XSS 已修；V-02 加了 CSP 兜底，但 preload 原生能力仍需"用户手势"收窄）、6 条中危、6 条低危/观察项 |

> 提醒：staged 的 `release/win-unpacked/resources/{settings,set}.json` 需要**手工回填**且含 live key，**整目录复制/打包时注意别带出去**。

---

## 7. 仓库卫生

| 约定 | 内容 |
|---|---|
| 临时产物放哪 | `tmp/`（工具与实验现场）或 `outputs/`（交付物与个人材料），两者都被 `.gitignore` 覆盖 |
| 大文件放哪 | `agent-task-datasets/`（LFS）或 `资料/`；单文件超 100 MB 会被 GitHub 拒收 |
| 清理节奏 | 每轮复盘先量 `du`，再按「可再生 → 唯一副本 → 用户数据」三档分级；**唯一副本先转移再删**（2026-11-03 的执行范例见 [`reviews/2026-11-仓库整理执行记录.md`](reviews/2026-11-仓库整理执行记录.md)） |
| 当前占用 | `outputs/` 8 850 MB 名义 / ≈ 4 687 MB 实占（2026-12-01 清理与去重前 12 470 MB；余下最大头是评测包 2 791 MB、交付产物 2 951 MB 与配置档备份 1 500 MB）、`resources/` 811 MB、`tmp/` 595 MB（另有 `tmp/.trash` 1 926 MB，其中旧快照占 542 MB）、`.git` 464 MB。**口径**：硬链接会被 `Get-ChildItem` 重复计数，名义值恒大于实占 |
| 去重手段 | 同一字节被多份投递/多份产物共用的，用 NTFS 硬链接归一并保留全部路径（2026-12-01 已对全仓 `outputs/` 的 24 组 113 个重复文件做完，回收 4 163 MB）。硬链接是同一数据的多个名字：就地改写会同时改到其它链接，拷到非 NTFS 卷会退化回独立副本 |
| 待处理 | `outputs/account-backups/`（1.5 GB 名义 / ≈ 1.2 GB 实占，可能是唯一副本）、个人求职材料、团队课程项目唯一副本 —— 均**待用户确认后移出仓库** |
| 已知阻塞 | `docs/`、`outputs/`、`tools/`、`resources/` 带显式 **Medium 完整性标签**，沙箱子进程以 Low 令牌运行 ⇒ 这些目录在子进程里只读（`tmp/` 是 Low，可写；文件工具也能写 `docs/`）。取证与可行修法见 [`reviews/2026-12-01-沙箱权限与outputs清理执行记录.md`](reviews/2026-12-01-沙箱权限与outputs清理执行记录.md) §3、§6 |
| 永久保留 | `tools/gateway-monitor/`（AGENTS.md 明令）、`资料/`、`角色/`、`agent-task-datasets/`、`docs/`、`resources/` |

---

## 8. 文档地图

### 8.1 根目录 28 份（专题权威原文）

| 分组 | 文件 | 状态 |
|---|---|---|
| 入门 | `README.md`、`CLAUDE.md`、`AGENTS.md` | 现行；`CLAUDE.md` 的远端/密钥两句已于 2026-11-03 修正 |
| 图像资产层 | `IMAGE_ASSET_LAYER_PLAN.md`、`_P0_COMPLETION_REPORT.md`、`_P0_ACCEPTANCE_REVIEW.md`、`_T13_PLAN.md`、`_T13_COMPLETION_REPORT.md` | 现行（T13 报告 52 KB 是最新权威） |
| 自适应教学 | `ADAPTIVE_TEACHING_MODE_TECHNICAL_REPORT.md`、`方案.md` | 历史资料 + 现行计划 |
| 数学语音 | `MATH_SPEECH_CORE_DEVELOPMENT_SPEC.md`、`_ACCEPTANCE_SPEC.md`、`_COMPLETION_REPORT.md` | 现行（模块文档最全） |
| 课堂上下文 | `DEEPSEEK_V4_FLASH_CLASSROOM_CONTEXT_PLAN.md`、`_IMPLEMENTATION_CHECKLIST.md`、`_ACCEPTANCE.md` | 现行（建议合并为一份带时间线的专题） |
| OCR | `OCR_DEADLINE_LIVELOCK_AND_STREAM_LEAK_FIX.md` | 现行 |
| 自动翻页 | `AUTO_ADVANCE_WINDOW_REPAIR_CHANGELOG.md`、`AUTO_ADVANCE_PAGE_ONLY_STALL_FIX_PLAN.md` | 现行 |
| TTS / 语音 | `TTS_OPTIMIZATION_CHANGELOG.md`、`SAY_INLINE_SPEECH_PROTOCOL_CHANGELOG.md`、`VOICE_MODEL_MAPPING_REPORT.md` | 前两份现行；`VOICE_MODEL_MAPPING_REPORT.md` 是 2026-06-05 的历史调查 |
| LLM | `LLM_THINKING_FIX_CHANGELOG.md` | 现行 |
| 课后笔记 | `POST_CLASS_SAVE_FIX_2026-09-13.md`、`POST_CLASS_NOTES_QUALITY_RELIABILITY_DEVELOPMENT_PLAN.md`、`POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md`、`POST_CLASS_NOTES_2_0_IMPLEMENTATION_REPORT.md` | 前两份现行；后两份是 2.0 概念档案设计与落地报告 |
| 练习 | `PRACTICE_FEATURE_TECHNICAL_PLAN_AND_CLAUDE_PROMPTS.md` | 历史 + 部分有效 |
| 已处置 | `上下文.md` | 与项目无关，疑似误放 —— **2026-11-03 已移至 [`docs/external/webserver-homework-context.md`](external/webserver-homework-context.md)**（见 [`docs/external/README.md`](external/README.md)） |

### 8.2 `docs/`（63 份）

| 位置 | 内容 |
|---|---|
| `docs/llm-cost-and-cache-optimization.md` | 账单反解与缓存命中率优化（2026-10-22） |
| `docs/project-reconstruction/` | 项目史与证据层：`00` 项目地图 → `19` 逐个 BUG 修复 → `DECISIONS/EVIDENCE/INVENTORY/OPEN-QUESTIONS/WORKSTATE/RESUME/README`，另有 `02-module-dossiers/`（9 篇）与 `recovered/`（历史找回） |
| `docs/selection-dock-teaching-pace/DESIGN.md` | 选段朗读 + 教学节奏设计（**当前未收口功能的设计文档**） |
| `docs/reviews/`（15 篇） | **2026-10～11 轮**：`2026-10-月度改动清单.md`、`2026-10-11-编码回顾.md`、`2026-11-漏洞筛查与点评.md`、`2026-11-仓库整理执行记录.md`、`仓库整理盘点与方案.md`、`2026-11-子代理失败根因.md`、`2026-11-09-缓存命中审查报告.md`、`2026-11-下线教材裁剪与截屏入口.md`、`2026-11-引文归一化修复执行记录.md`。**2026-11-30～12-01 轮**：`2026-11-30-回讲事故-概念队列死锁与页锚点互斥.html`、`2026-11-30-推进链路加固方案.html`、`2026-12-01-音频缓存与退出清理审计.html`、`2026-12-01-音频缓存清理与播放器常驻执行记录.md`、`2026-12-01-推导标记页码漏检与拒签话术外泄.html`、`2026-12-01-沙箱权限与outputs清理执行记录.md` |
| `docs/external/` | 与本项目无关但曾被误提交进仓库根的材料（`webserver-homework-context.md`），保留是为了不断掉证据台账的取证链；见该目录 README |
| `docs/collab/` | **模型协作规则集**：`README.md`（入口）、`tiers.json`（机器可读分层）、`PACKAGING.md`（出包与瘦身）、`SCOPE-BOUNDARIES.md`（环境硬边界）、`ACCEPTANCE.md`（两栏验收）、`DANGER-PROTOCOL.md`（危险操作上报）、`EVIDENCE.md`（留痕与回收）、`TASK-BRIEF.template.md`（任务书模板）、`GLOSSARY.md`（术语） |

---

## 9. 当前工作状态（2026-12-01）

### 9.1 2026-11-23 ~ 12-01 这一段的进展（相对 §9.2 那份 11-03 台账）

这一段时间线主要落在自适应课堂的**推进链路**与**音频缓存**两条线上，权威原文在 `docs/reviews/` 与 `CLAUDE.md`：

| 主题 | 落点 | 结论 |
|---|---|---|
| 推导标记的页码漏检 + 拒签话术外泄 | [`reviews/2026-12-01-推导标记页码漏检与拒签话术外泄.html`](reviews/2026-12-01-推导标记页码漏检与拒签话术外泄.html) | 裸 `N 页` 形态纳入派生标记；拒签反馈行加「不许向学习者解释机制」的禁口令 |
| 推进链路加固（R0-1/R0-2/R1-1/R1-3 + 页级窗口） | [`reviews/2026-11-30-推进链路加固方案.html`](reviews/2026-11-30-推进链路加固方案.html) | 四道默认开启的护栏（派生标记、提问轨、答案通道、漂移看门狗），各有环境变量开关；C3 阶段 2 于 12-01 打开 |
| 回讲事故（概念队列死锁 + 页锚点互斥） | [`reviews/2026-11-30-回讲事故-概念队列死锁与页锚点互斥.html`](reviews/2026-11-30-回讲事故-概念队列死锁与页锚点互斥.html) | 锚点加硬下限 + 滞后降级（`meta.anchor.laggingCard` ⇒ 本轮降为页模式） |
| 引文归一化与流式缓冲 | [`reviews/2026-11-引文归一化修复执行记录.md`](reviews/2026-11-引文归一化修复执行记录.md) | 归一半径改为按块；裸加粗引文不再被误标成原文 |
| 教材裁剪与截屏入口下线 | [`reviews/2026-11-下线教材裁剪与截屏入口.md`](reviews/2026-11-下线教材裁剪与截屏入口.md) | `book://` PDF 裁图、教材图资产、页预取一并退役 |
| 音频缓存：双层缓存审计 + 清理 + 播放器常驻 | [`reviews/2026-12-01-音频缓存与退出清理审计.html`](reviews/2026-12-01-音频缓存与退出清理审计.html)、[`reviews/2026-12-01-音频缓存清理与播放器常驻执行记录.md`](reviews/2026-12-01-音频缓存清理与播放器常驻执行记录.md) | 新增磁盘 janitor（默认 24h TTL）；回放按钮常驻并支持缓存空时重生成；IndexedDB 层仍无 GC |
| 缓存命中审查 | [`reviews/2026-11-09-缓存命中审查报告.md`](reviews/2026-11-09-缓存命中审查报告.md) | prompt 前缀稳定性与缓存命中率（对应 `docs/llm-cost-and-cache-optimization.md`） |
| 子代理失败根因 | [`reviews/2026-11-子代理失败根因.md`](reviews/2026-11-子代理失败根因.md) | 多代理编排的失败模式记录 |
| `outputs/` 清理与硬链接去重 | [`reviews/2026-12-01-沙箱权限与outputs清理执行记录.md`](reviews/2026-12-01-沙箱权限与outputs清理执行记录.md) | 回收 7 783 MB；全量枚举 20 282 ms → 1 495 ms；查清「根可写、子目录只读」是 Medium 完整性标签所致 |
| 众测 V4 评审事故（39257） | [`reviews/2026-12-07-T4验收失职与更正记录.md`](reviews/2026-12-07-T4验收失职与更正记录.md) | 三份验收报告的主要扣分与实测相反（解包路径含空格 + 验收器按参考实现写断言 + 未手工复现）→ 平台判「反馈不合格」、不予结算；已撤回原分数并补环境基线与扣分前置复现规则 |
| **模型协作规格化（2026-12-08）** | [`reviews/2026-12-08-模型协作分层与出包执行记录.md`](reviews/2026-12-08-模型协作分层与出包执行记录.md)、[`collab/`](collab/README.md) | 仓库从"整包 2.6 GB"改为按 L0/L1/L2/L3 出包，配门禁、脱敏、两栏验收、危险操作上报；新增 `tools/build-collab-pack.js` 与 `tools/verify-collab-pack.js` |

### 9.2 仍未收口（沿用 2026-11-03 台账，逐条复核过状态）

| # | 事项 | 体量 | 状态 | 优先级 |
|---|---|---|---|---|
| 1 | 渲染层 XSS 与其特权提权（V-01 / V-02） | — | **V-01 已全量闭环**（5 份页面 bundle + selection-dock 全部转义 + CSP 下发）；**V-02 已加主进程频率/路径约束**（涉及 `main.js` 需重打 ASAR 生效） | 中（待重打 ASAR） |
| 2 | 图层 640 行休眠机器的"复活 or 删除"判定 | 640 行 | **已结案**（commit `73ddad1` 已物理删除） | 已关闭 |
| 3 | 鉴权契约测试漏掉 chat / groupchat（V-05） | — | **已修复**（2026-12-08：`sensitive-api-auth-contract-smoke-test.js` 已解析异步路由并移除 SKIP） | 已关闭 |
| 4 | 资产层 SVG 两套校验标准 + 响应头（V-03/V-04） | — | **已修复**（2026-12-08：`store.js` 严格校验、`http.js` 独立 SVG CSP+`nosniff`、`GET ?audit=1` 只读、`POST action=repair` 写盘） | 已关闭 |
| 5 | 教材冷提取放大面（V-06） | — | **已修复**（2026-12-08：`textbook-text-index.js` 增加 in-flight 合并与单账号并发上限 2） | 已关闭 |
| 6 | 公开仓库的跟踪文件卫生（`ax.jpg`、`pelican-bicycle-animation.html`、`profiles/`、`上下文.md`） | 4 处 | **已取消跟踪/移位**；历史里的 blob 仍在，彻底清除需 `git filter-repo` + 强推（**待你点头**） | 中 |
| 7 | `outputs/` 用户备份 1.5 GB 名义 / ≈ 1.2 GB 实占 / 个人材料 / 团队课程唯一副本 | 2 GB+ | **待用户确认**（你已答「暂时都不动」）；2026-12-01 已回收 7 783 MB（实删 3 620 MB + 硬链接去重 4 163 MB），详见 [`reviews/2026-12-01-沙箱权限与outputs清理执行记录.md`](reviews/2026-12-01-沙箱权限与outputs清理执行记录.md) | 待定 |
| 8 | 提交与推送策略：改动整理为**本地**提交，**未推送** | — | 远端是公开仓库；V-01 已修，但 preload 提权面未收口 ⇒ 建议推送前先决定是否补"用户手势" | 中 |
| 9 | 5 个目录的 Medium 完整性标签 | `docs` `outputs` `tools` `resources`（`win-unpacked` 已删，只剩前四） | 未修；不切完全权限时这些目录对沙箱子进程只读（`tmp/` 是 Low，可写）。**2026-12-08 复核**：原记录的"`tmp/` 只读"已不成立，且文件工具可写 `docs/`。修法见清理记录 §6 | 中 |
| 10 | `outputs/` 里 11 份互不相同的 asar（1 090 MB） | 1.1 GB | 哈希已逐份比对确认 11 份全不同（各是一次交付快照），需确认 11-10 哪份是交付基线后才能只留一份；同名重复投递件**已用硬链接解决**（全量去重 4 163 MB） | 低 |

> 验证基线（2026-11-03，安全修复后）：`node tools/run-smoke-matrix.js` ⇒ **151 项 / 149 通过 / 0 失败 / 2 跳过**。2026-12-01 复核：全仓 `*-smoke-test.js` 已增至 **220 支**（其中 `.next/` 40 支、`tools/` 10 支与矩阵互不可见），该基线数字已不代表现状，重跑前请以 `tools/smoke-matrix-gate.js` 为准。

---

*本文档随每次复盘更新；细节以链接的专题原文为准。*
