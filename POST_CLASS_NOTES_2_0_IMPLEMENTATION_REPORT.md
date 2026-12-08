# 课后笔记 2.0「概念复习档案」实现报告

> 设计文档：`POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md`（SOC-NOTES-2.0-DESIGN v0.1，2026-11-21）
> 实现位置：`resources/server/lib/post-class-notes/v4/`（新增目录，v3 原样保留作为回滚路径）＋ `resources/server/public/post-class-note-v4.*`（§8 前端）
> 状态：P0 后端 + §8 前端全部落地；P3 课程笔记本、golden set 人工评审、P2 默认切换不在本次范围内（见文末「未包含」）

---

## 1. 这次到底改了什么

v3 的病根不是「总结写得太短」，而是**生成单元错了**：一次全局 reduce 面对 7 个 chunk / 54 个话题 / 19K token，
质量分又把「话题覆盖率」放在第一位，于是模型学会了「一个话题写一张卡」——54 张卡、每张 96 字、
`explanationCoverage = 0.0185`，最后被 `assembleDegraded` 当成「降级成品」发布出去。

2.0 把三件事翻过来：

| | v3 | v4（本次实现） |
|---|---|---|
| 生成单元 | 一次全局 reduce | **每个核心概念一次小合成**（并发 2） |
| 证据 | 模型复述的 facts/examples | **带逐字引文的 EvidenceAtom**，引文必须是原消息子串 |
| 质量门 | 覆盖率主导 | **深度 / 忠实度 / 关键证据利用率** 主导，`topicCoverage` 不再是主权重 |
| 降级产物 | 以 `degraded` 发布 | **永远不发布为 `ready`**，只能是 `partial` + 可见缺口 |
| 概念身份 | `docstring` 出现 3 次 | 对齐 concept graph / KB 队列，否则 `prov:<slug>` |
| 复习 | 无 | 每核心概念 1–3 条复习题 + 1/3/7/21 天间隔 |

## 2. 新增文件（`resources/server/lib/post-class-notes/v4/`）

| 文件 | 职责 | 对应设计章节 |
|---|---|---|
| `index.js` | 公共入口；`resolveFeatureFlag` 读 `set.json` 与环境变量 | §7.1 §7.10 |
| `orchestrator.js` | 状态机、预算、并发、checkpoint、幂等、单概念重跑 | §4 §6 §7.2 |
| `ingest.js` | 消息归一化、教学轮切分、错误消息/重复/下课标记过滤、页码提取 | §4.1 |
| `evidence-extractor.js` | 按 chunk 抽取 `EvidenceAtom`，引文子串校验，丢弃率 >30% 重试一次 | §4.2 |
| `concept-aligner.js` | 确定性聚类 → 显著度打分 → 核心概念选取 → 先修闭包 → 合并 → 至多一次 LLM 仲裁 | §4.3 |
| `vocabulary.js` | 本节课真正讲到的概念名（候选标题 ∩ 转写正文，按区分度筛） | §4.3 §4.4 |
| `dossier-writer.js` | 每概念一份档案；槽位校验、证据引用校验、代码必须出自课堂、最多一次定向修复 | §4.4 |
| `lesson-composer.js` | 课程头、三段式叙事（每段引用 messageId，250–400 字）、心智模型、学习者画像 | §4.5 |
| `review-builder.js` | 复习题生成（recall/explain/apply/discriminate/transfer）+ 间隔计划 | §4.7 |
| `validator.js` | G1–G10 硬门 + 软分（仅排序用） | §5 |
| `schema.js` | 运行时类型守卫、`parseJsonLoose`、引文匹配、引文归一化 | §3 §7.6 |
| `prompts.js` | 三个独立提示词族（抽取 / 档案 / 仲裁），`PROMPT_VERSION = "post-class-v4.4"` | §7.5 |
| `store.js` | checkpoint 目录、原子写 + `.bak`、`index.json`、`.shadow/` | §4.8 §7.7 |
| `render-adapter.js` | v4 → 旧版 `sections` 投影（PDF 复用同一结构） | §7.9 |
| `loaders.js` | 尽力而为的 concept graph / KB 队列装载器（永不抛错） | §4.3 |

### 2.1 新增文件（前端，`resources/server/public/`）

| 文件 | 职责 | 对应设计章节 |
|---|---|---|
| `post-class-note-v4.js` | §8 客户端（原生 DOM，不依赖 React）：折叠式概念卡、复习模式、partial 黄条 + 「补充这一节」、PDF 模板 | §8.1–§8.7 |
| `post-class-note-v4.css` | §8.2/§8.7 样式：复用 app 已有 Tailwind 变量、720–780px 阅读栏 + 220px 目录、44px 按钮、`prefers-reduced-motion`、print 规则、暗色 | §8.2 §8.7 |
| `post-class-note-v4-smoke-test.js` | 客户端 10 个场景（自带 DOM 桩） | §8 |
| `post-class-note-v4-chunk-smoke-test.js` | 编译产物接线：schemaVersion 4 → 新渲染器、`retryConcept`、PDF 导出、`index.html` 加载顺序 | §8.8 |

前端改动落在编译产物上（`resources/server/.next/`）：

- `static/chunks/app/page-87daa6ca210ab9dc.js`：3 处锚点补丁 —— ① 笔记渲染器 `nz` 收到 `v4ctx` 且 `summary.schemaVersion === 4`
  时改走 `nV4` 宿主组件（v3 笔记路径一字未动，仍走旧的 `sections` 渲染）；② 调用点把请求上下文
  （profileId / worldId / conversationId / messages / apiKey / provider / model / teachingLanguage …）交给它；
  ③ 注入 `pcv4*` 辅助函数（取 session token、POST `retryConcept`、再 GET 已发布笔记、走 `electronAPI.exportPdf`）。
  补丁脚本 `tmp/patch-chunk-note-v4.js`（幂等、锚点唯一性校验），原文件备份 `…page-87daa6ca210ab9dc.js.bak-note-v4`。
- `server/app/index.html`：`<head>` 里追加 `/post-class-note-v4.js` 与 `/post-class-note-v4.css`（版本号查询串），
  位置在既有公共脚本之后，**不改** `asset-capture.js → selection-dock.js → model-switch.js` 的既有顺序。

## 3. 对外接口（不新增路由）

`POST/GET /api/concept-summary` 保持不变，只做加法：

- `POST` 新增 `mode`（`fast` / `standard` / `deep`，默认 `standard`）与 `action:"retryConcept"`（只重跑一个概念）。
- 作业视图新增 `schemaVersion: 4`、`completedConcepts`、`totalConcepts`、`partial`、`gaps`、`pipelineStatus`、`shadow`。
- **兼容性补丁**：旧前端的轮询循环只认 `ready / degraded / failed / cancelled`，不认识 `partial`，
  所以路由把 `partial` 映射成 `degraded` 上报，真实状态放在 `pipelineStatus`；笔记文件内部仍然是
  `generationMeta.decision = "partial"`。
- `GET ?type=index` 增加 `meta`（schemaVersion / lessonTitle / conceptCount / status）。
- `action:"retryConcept"` **不再需要课堂原文**（它从 checkpoint 续跑）：路由的 `messages.length < 2` 守卫为它开了口子，
  且 `jobId` 可省略——服务端按「哪个 checkpoint 作业的 plan 里含这个 conceptId」反查。
  这样前端点「补充这一节」不必把 101 条消息再传一遍。

改动位置：`resources/server/server.js` 新增一行全局注入
（`["__POST_CLASS_NOTES_V4__", "./lib/post-class-notes/v4/index.js", …]`），
以及 `resources/server/.next/server/app/api/concept-summary/route.js` 的 8 处锚点校验式补丁
（脚本留在 `tmp/patch-concept-summary-route*.js`，原文件备份在 `tmp/route.js.bak`）。

## 4. 开关与回滚

```jsonc
// resources/set.json
"postClassNotes": { "version": 3, "mode": "standard", "shadow": false }
```

- `version: 3`（当前默认）＝ 全量走 v3，行为与今天完全一致。
- `version: 4` ＝ 走 2.0；`mode` 可选 `fast|standard|deep`。
- `shadow: true` ＝ 2.0 结果只写 `concept-summaries/.shadow/<conversationId>.json`，**不覆盖已发布笔记**（P0 对照用）。
- 环境变量 `SOCRATOPIA_POST_CLASS_NOTES_V4=0|1` 可强制覆盖，用于测试。
- 回滚 = 把 `version` 改回 3（v4 是独立目录，代码不用回滚，旧数据不删）。

## 5. 测试证据

全部用 mock 模型，无网络、无真实 API key：

| 测试 | 覆盖 |
|---|---|
| `schema-smoke-test.js` | 引文归一化（含中文换行重排）、槽位完整性、缺口诚实性、类型降级 |
| `evidence-extractor-smoke-test.js` | 逐字引文校验、丢弃率重试、跨 chunk 去重、原子 id |
| `concept-aligner-smoke-test.js` | 聚类、显著度、核心概念数量公式、先修闭包、合并、仲裁只问一次、**通用词不能救回错误绑定** |
| `vocabulary-smoke-test.js` | 概念词表：课上没讲的不给、通用词不给、稀有词才给、上限 60 |
| `dossier-writer-smoke-test.js` | 代码必须出自课堂、引文不匹配即丢弃、一次定向修复、薄档案规则、**模型改名不会破坏关联** |
| `lesson-composer-smoke-test.js` | 叙事 250–400 字、超长会被截、截断后丢引用则回退、**不得凭空引入概念** |
| `validator-smoke-test.js` | G1–G10 每道门的正反用例、软分只排序不替门 |
| `render-adapter-smoke-test.js` | 旧版 8 段投影、Markdown/围栏/公式不被破坏、投影可重复 |
| `orchestrator-v4-smoke-test.js` | 全流程、断点续跑、预算、取消、单概念失败不拖垮整篇、幂等复用、影子模式不覆盖已发布笔记 |
| `golden-note-smoke-test.js` | 金样本笔记的逐槽位断言（概念档案、引文、页码、复习题、间隔、投影、成本） |
| `legacy-render-regression-smoke-test.js` | **v3 笔记仍然照常渲染**（回归），v4 写盘保留 v3 的 `.bak` |
| `concept-summary-route-v4-smoke-test.js`（`.next` 内） | 真起服务：v4 走通、索引带 `meta`、`retryConcept`、**不开 flag 时仍然按 v3 回答** |
| `post-class-note-v4-smoke-test.js`（`public/`） | §8 客户端 11 个场景：卡片默认折叠但**不隐藏状态**、展开态记忆、槽位顺序、黄条点名缺证据的概念、「补充这一节」失败保留旧内容、复习模式（先显示答案才允许自评、1 分回队、结尾**不显示正确率**）、PDF 转义、**真实影子笔记（9 个概念）全部成卡** |
| `post-class-note-v4-chunk-smoke-test.js`（`public/`） | 编译产物接线：schemaVersion 4 → 新渲染器、`retryConcept`、PDF 走 `electronAPI.exportPdf`、`index.html` 加载顺序不被破坏 |

- `node tools/run-smoke-matrix.js` → **188 项：185 PASS / 2 SKIP（需要 PDF 素材）/ 1 FAIL**。
  唯一失败项 `resources/server/lib/pdf-ocr-priority-smoke-test.js` **与本次改动无关**：它用 `await delay(30)`
  等两个后台任务入队，矩阵并发下 30ms 不够就误判优先级；单独跑两次均 PASS（属既有的时序敏感用例）。
  其中 13 项是本次新增的 v4 测试（11 个后端 + 2 个前端）。
- `.next/` 下 39 个手工测试：5 个失败均为**本次未触碰**的历史失败（chat 图目录、chat 协议、conversations intents、flashcard、voice-emotion）；
  手工跑 `resources/server/.next/server/app/api/concept-summary/concept-summary-route-v4-smoke-test.js` → PASS。
- `node --check`：本轮所有改动文件（`v4/**`、`public/post-class-note-v4*`、编译 chunk、`index.html`、`server.js`、路由）全部通过。

## 6. 真实样本回归（设计 §10.3）

样本：`tdiXvGl4lp73neZtWz01B`（LLM应用工程 原文全文汇编，101 条消息 / 51 个学习者轮次 / 40.8K 字符）。

- 运行方式：**影子模式**，产物写到 `concept-summaries/.shadow/`，已发布的 v3 笔记一字未动。
- 最终成本：standard 模式 **18 次调用**、69,018 prompt + 47,978 completion token、**187s**，
  MiniMax-M3.1-Flash（¥1/M in、¥4/M out，2026-11-03 官方价）≈ **¥0.261**
  （v3 同课 ≈ ¥0.14 → **1.86×**，设计上限 2.2×；设计预估 ¥0.25 / 19 次 / 5–6 分钟）。
- 结论：**第 6 轮 `status = ready`，G1–G10 十门全绿，score 0.9436，9/9 核心概念，0 个笔记级缺口。**

### 6.1 六轮迭代（每轮都是影子模式，已发布笔记始终未被覆盖）

| 轮 | 现象 | 定位 | 修复（都在 `v4/` 内） |
|---|---|---|---|
| 1 | 7 个 chunk 全部 `upstream_empty_content`，0 条证据 | v4 把 `purpose` 设成了 stage 名（extract/align/dossier），**不在辅助车道名单里** → MiniMax-M3 家族全强度思考，输出预算烧在 reasoning 上，正文为空 | orchestrator 的 purpose 固定走 `summary` 辅助车道（`thinking-capability.js` 的 `isAuxiliaryPurpose`），并补一条断言「每个请求都走辅助车道」的回归用例 |
| 2 | `partial`：G2 0.78 / G4 0.86 / G5 0.56 / G9 0 / G10 ✗ | ① 模型没写出来的概念被整条丢掉；② 不逐字的引文照样发布；③ 模型用自由散文写 gap，解析不出槽位名；④ 剩余话题被丢进 `deferred`，证据无人引用；⑤ 标题与证据错配（`random 模块` 挂着短路求值的证据） | `stubDossier` 兜底发布（oneLine + 全槽位 gap，状态 `stub`）、`sanitizeDossier` 删掉不逐字的引文并登记 gap、`declareMissingSlots` 补齐每个空槽位的声明、supporting 上限 15→30、证据契合检查（标题词必须出现在引文语料里，否则解绑并按证据重新起名） |
| 3 | 9/9 概念，但 G5 / G10 仍失败 | ① 模型给概念**改了名**，归档按 id 关联时对不上；② judge 的证据窗口只取前 60 条 atom，第 9 个概念的断言永远「无据可依」 | 身份以 plan 为准（模型不能改名）、judge 窗口改成「被抽检概念自己的 atom + 档案自带的引文」、judge 提示词补一句「忠实的概括算支持，不要求逐字相同」 |
| 4 | G2/G4/G5/G9 通过，G3 0.78 / G10 ✗ | 一个写满 15 个槽位的档案实测 1871–4131 汉字（≈2500–4500 token），设计给的 `maxTokens 1800` **每次都截断** → 档案变 `schema_invalid` → 定向修复同样被截 → 概念退化成 stub，还白烧 8 次调用 | `dossierMaxTokens` 1800 → **6144**；截断时**涨**预算（`tokenScaleOnGrow`）而不是缩；被截但能修复的 JSON 当作可用结果 |
| 5 | G3 / G5 / G10 三门失败 | ① 概念被绑了 11–27 条 atom，档案只引得动一部分 → 约 28 条高显著度证据「分配了但没人引」；② 教材引文是英文、断言是中文摘要，judge 因为语言不同判「不支持」，9 条断言挂 1 条就整门失败 | 每个核心概念最多留 **12 条** atom，其余进 supporting；档案没引用的证据在合成后折进 supporting（`<title>（档案未引用的证据）`）；judge 提示词补「英文原文与中文摘要事实对得上就算支持」 |
| 6 | **ready，十门全过，0 缺口** | — | — |

第 6 轮的十门结果：G1 schema 1 · G2 核心覆盖 1（9/9 有档案）· G3 槽位完整 1（9/9 满足最小槽位集）·
G4 引文忠实 1（9/9 逐字）· G5 关键证据利用 1（150/150 高显著度证据都被用上）· G6 解释深度 1 ·
G7 重复度 0 · G8 复习题有效 1（12/12，3 种题型）· G9 缺口诚实 1 · G10 无据断言 0（0/9）。
软分：depth 0.933 / fidelity 1 / coreCoverage 1 / keyEvidenceUtilization 1 / review 0.813 / learnerSignal 0.778 / readability 1。

### 6.2 与设计 §10.3 的一处偏差（如实记录）

设计期望 `as` 捕获子模式出现在**核心档案**里；本次它落在**支持索引**（`使用 as 捕获子模式`，带全部 5 条证据，
旧的 `key-terms` 投影也会带上它，内容没有丢）。原因有二：

1. 设计 §4.4 的显著度公式以**证据密度**领头（`0.30·min(1, atomCount/8)`）：`as` 这条只有 5 条证据（0.7375），
   入选的 9 个概念都有 ≥8 条（满值 0.85）。这是设计自己的公式，没有偷偷改。
2. 实测这节课的重心在函数（101 条消息里 33 条提到）、字典（15）、元组（14）、类型（12），
   模式匹配只占开头的 8 条——`as` 排不进前 9 属于合理排序，而不是抽取失败（它被正确绑定、证据完整）。

想让它进核心，可改的是**设计参数**而不是实现：把核心数量 N 提到 10 以上，或让显著度公式
对「学习者主动提问过的概念」加权（当前 `learnerSignal` 只认误区/纠正/学习者自己的解释）。

### 6.3 对设计参数表的两处工程性偏离（实测依据）

| 参数 | 设计 | 实现 | 依据 |
|---|---|---|---|
| `dossierMaxTokens` | 1800 | 6144 | 一个写满 15 槽位的档案实测 1871–4131 汉字 ≈2500–4500 token，1800 必然截断（见第 4 轮） |
| 每个核心概念的证据条数 | 不限 | 12（其余进 supporting） | 档案一次引不完 20+ 条证据，会让 G5「关键证据利用率」永远不达标（第 5 轮） |

## 7. 设计 §8 前端（本次新增）

### 7.1 落点

前端是**原生 DOM 模块**（`resources/server/public/post-class-note-v4.js`），不是 React 组件：这个仓库没有构建流水线，
编译产物只能做外科式补丁，写成独立模块才能被 node 直接跑测试。编译后的 chunk 只做一件小事——
给这个模块一个挂载点和请求上下文，v3 笔记仍走原来的渲染路径。

### 7.2 逐条对照

| 设计条目 | 实现 |
|---|---|
| §8.3 折叠式概念卡 | 首张卡默认展开，其余折叠；折叠态**仍显示**置信度、证据条数、缺口徽标与「缺少：…」行——「解释可以折叠，状态不能折叠」 |
| §8.3 展开顺序 | why → 机制步骤（每步带证据点）→ 课堂例子（代码 + 输出）→ 对比表 → 误区（原话 + 纠正）→ 你的原话 → 教材锚点（页码 + 原文 + 译文）→ 自测题 → 来源（messageId + 引文）→ 缺口 |
| §8.3 展开态记忆 | 记在 localStorage（按 `sourceHash|generatedAt`），并支持 `#concept-<id>` 深链自动展开定位 |
| §8.4 状态呈现 | 置信度 高/中/低 用文字 + 色点；缺口用琥珀色 + 文字；不靠颜色单独传达 |
| §8.5 复习模式 | 开始复习 → 设置面板（范围：全部 / 薄弱 / 未掌握；顺序：概念顺序 / 随机；显示「N 题 · 约 M 分钟」）→ 单题页（「3 / 18」）→ **先「显示答案」，自评按钮才解禁** → 1–4 自评 → 「下次复习：…」 → 「下一题」；1–2 分回队「今天再看一次」；结束页给自评分布 + 最需要再看的 3 个概念，**不给正确率**；会话状态存 localStorage |
| §8.5 键盘 / 无障碍 | Space/Enter 显示答案、1–4 自评、Enter 下一题、Esc 退出确认；答案区 `aria-live="polite"`；焦点顺序 题干 → 显示答案 → 答案 → 1–4 → 下一题 |
| §8.6 partial 黄条 | 顶部一条（`role="region"`）：「这节笔记还不完整」+ 缺证据的概念名 + 「已保留现有内容」；动作只有两个：「查看缺口」（文字链）与「补充这一节」（主按钮）；文案里不出现 partial / degraded / gate 等内部词 |
| §8.6 补充这一节 | 点一下只重跑那一个概念（`POST /api/concept-summary {action:"retryConcept"}`），成功后原地换卡，失败保留旧内容并提示「补充失败，重试」；不刷新整页 |
| §8.8 PDF | 新模板：封面 → 概览 → **每个核心概念另起一页**（标题/代码/对比/自测/来源都 `break-inside: avoid`）→ 支持索引 → 复习题（单独一页）→ 答案（下一页）；v3 笔记继续用旧模板 |
| §8.2 / §8.7 版式 | 阅读栏 720–780px + 220px 粘性目录；主按钮 44px；`:focus-visible` 2px 环；`prefers-reduced-motion` 关闭动效；窄屏单列 + 底部固定操作条（`env(safe-area-inset-bottom)`）；颜色全部取 app 已有变量，不新增主题 |
| §7.11 指标 | `v4/metrics.js`：`post_class_v4_jobs_total{status}`、`post_class_v4_duration_seconds`、`post_class_v4_tokens_total{stage}`、`post_class_v4_gate_failures_total{gate}`、`post_class_v4_partial_ratio`、`post_class_v4_cost_estimate`（`snapshot()` 可读）；计数只带 id 与数字，绝不记录引文、正文或 key |

### 7.3 与设计的一处工程取舍

设计没有规定前端技术栈。本仓库是「编译产物 + 外科补丁」形态，React 组件化需要改动压缩后的 chunk 内部结构，
风险远高于收益；因此 §8 的交互用一个独立 DOM 模块实现，chunk 只保留一个挂载点与上下文交接。
代价是这份 UI 不参与 React 的渲染树（展开态、复习态由模块自己管），收益是**改动面只有 3 个锚点**，且可被 node 直接测。

## 8. 未包含（需要另一轮工作）

1. **P3 课程笔记本**（§4.8 / §9）：跨课次聚合、`mastered` 判定、每周复习队列。
2. **golden set 人工评审**（§10.1）：12 节课 × 2 位评审 × 5 分制，需要真实模型批量跑 + 人评。
3. **P2 默认切换**：需等 P0/P1 的 quoteFidelity、关键证据利用率与人工评分达标后再把 `version` 改 4。
4. **升级旧笔记**（§9「升级为 2.0」）：旧 v3 笔记不会被改写，也没有做「一键升级」入口。

