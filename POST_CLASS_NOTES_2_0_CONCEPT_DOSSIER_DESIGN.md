# 课后笔记 2.0：概念档案式笔记设计与实施方案

| 项目 | 内容 |
|---|---|
| 文档编号 | SOC-NOTES-2.0-DESIGN |
| 版本 | v0.2（提案，含前端 UI/PDF 交互规格） |
| 日期 | 2026-11-21 |
| 变更 | 2026-11-21 补 §8：折叠概念卡、复习 1～4 自评、partial 黄条与「补充这一节」、PDF 分页；附外部研究依据 |
| 适用代码 | `resources/server/lib/post-class-notes/` 下一版 |
| 关联文档 | `POST_CLASS_NOTES_QUALITY_RELIABILITY_DEVELOPMENT_PLAN.md`（v1.2，可靠性基线）、`AGENTS.md`、`CLAUDE.md` |
| 结论 | 用「证据驱动的概念档案」替代「主题覆盖清单」；少而深、可追溯、可自测、失败可见 |

---

## 0. 一页结论

**一句话：不再让模型把 7 个 chunk 的 54 个主题压成 54 张单句卡；先建证据账本，再选 6～10 个核心概念，逐个写档案，最后组装成一节课的笔记和复习题。**

真实样本已经把问题暴露得很清楚：

| 指标 | 当前值 | 含义 |
|---|---:|---|
| 概念卡数量 | 54 | 与证据主题数 54 完全相等，说明是「一主题一卡」的降级装配 |
| 概念正文合计 | 5,192 字 | 平均每卡约 96 字，绝大多数只有一句定义 |
| `explanationCoverage` | **0.0185** | 54 张卡中只有 1 张达到「有解释」的最低 predicate |
| `topicCoverage` | 1.0 | 因为每个主题都变成了一张卡，覆盖率自然满分 |
| 综合质量分 | 0.8406 | 一个「空洞但覆盖全」的产物仍被算作高分 |
| 复习题 | 2 道 | 目标是 3～5 道，且只覆盖前两个主题 |
| 生成耗时 | 约 2 分 29 秒 | 不是模型慢，是合并与降级路径把时间花在了错误的地方 |

真正的问题不是「模型不会写」，而是流水线把笔记定义成了**主题覆盖清单**：证据层其实有 4～7 条 facts、1～5 条 examples、6 条 learnerEvidence、5 条 keyInsights，但合并阶段必须把 54 个主题塞进 10～16 个概念、4,000～5,000 字，模型选择「每个主题保一张卡」；降级装配又把这件事确定性地做了一遍，并且不再检查深度。

**2.0 的三个根本改变：**

1. **生成单位改变**：从「一节课一次大合并」改成「一个核心概念一次小型综合」。概念少而深，避免全局 reduce 的覆盖压力。
2. **证据地位改变**：先抽出带逐字引用的 typed evidence atoms，再写档案；每个断言必须能回到某条消息或教材页，没有证据就留 `null` + `gap`，不编造。
3. **质量门禁改变**：以 depth、fidelity、key-evidence utilization 为主，`topicCoverage` 不再是主权重；降级产物不能再以 `ready` 发布，只能以 `partial` 明示「待补充」。

**默认成本**：标准模式约 19 次模型调用、5～6 分钟、按 `MiniMax-M3.1-Flash` 公开价粗算约 ¥0.25/篇，约为 v3 的 1.6～1.9 倍；快速模式约 13 次调用、3～4 分钟；深度模式约 22 次调用、8～10 分钟。具体预算与降级策略见 §6。

---

## 1. 问题定义

### 1.1 用户反馈

用户的原话是：

> 课后笔记的整理方案太过粗糙，忽略大量关键内容，只是空洞整理少量概念，甚至对概念解析甚少，虽然初期有一部分是为了时间成本和模型代价成本的考量，但经过长期使用后，这种笔记已经不适合复习了。

这句话可以拆成四个独立问题：

1. **覆盖问题**：大量课堂内容没有进入笔记，或者只留下一个名字。
2. **深度问题**：概念只有定义，没有机制、例子、对比、误区。
3. **结构问题**：笔记是主题清单，不是可复习的知识结构。
4. **信任问题**：用户无法判断哪些内容是课堂真的讲过、哪些是模型补的、哪些被漏掉了。

### 1.2 真实样本

截图中的《LLM应用工程 原文全文汇编》对应真实笔记：

`C:\Users\ASUS\AppData\Roaming\socratopia\project-data\accounts\local\profiles\uolmzgq8\worlds\KU\concept-summaries\tdiXvGl4lp73neZtWz01B.json`

| 字段 | 值 |
|---|---|
| conversationId | `tdiXvGl4lp73neZtWz01B` |
| 教材 | LLM应用工程 原文全文汇编 |
| 伙伴 | 风堇 |
| 消息数 | 99 |
| 实质学习者回合 | 49 |
| 估算 tokens | 23,187 |
| 分片数 | 7 |
| 模型调用 | 9 |
| 模式 | chunked |
| pipelineVersion | post-class-v3 |
| 生成耗时 | 约 2 分 29 秒（06:58:32 → 07:01:01 UTC） |
| 最终状态 | `degraded`，`degradedReason=quality_rejected` |

各 section 的实际体量：

| section | 数量 / 字数 | 观察 |
|---|---:|---|
| `tldr` | 74 字 | 只是「本节课围绕『使用 as 捕获子模式』展开」+ 一句定义 |
| `concepts` | 54 条 / 5,192 字 | 平均 96 字/条，基本是一句定义 |
| `notes` | 2,630 字 | 把 learnerEvidence 逐条列出，像流水账，不是笔记 |
| `key-insight` | 89 字 | 只有一句「p2 表示 Point(x2,y2) 匹配到的结果」 |
| `open-question` | 80 字 | 只有一条，且不是真正的未决问题 |
| `review-questions` | 2 题 | 只覆盖 `as` 与 `RED/Color.RED`，后面 90% 的内容没有复习题 |

三张典型概念卡：

```text
使用 as 捕获子模式
- as 将已经匹配成功的子模式整体绑定给一个名字。            （26 字）

字面量与命名常量模式
- 大多数字面量按相等比较。                                  （14 字）

函数的文档字符串（docstring）
- 函数体的第一条语句可以是字符串字面量。                    （21 字）
```

而同一节课的原始对话里，`as` 这一段至少有：

- 教材第 59 页原文与译文；
- `case (Point(x1, y1), Point(x2, y2) as p2):` 的代码；
- 「内层 `x2`、`y2` 各自捕获属性，`as` 捕获整个对象」的机制；
- 「输入必须是两个点组成的序列，`as` 才有东西可绑」的条件；
- 学习者自己的回答：「表示 Point(x2, y2) 匹配到的结果」；
- 与「裸名字是捕获变量」「`Color.RED` 是命名常量」的对比；
- 一张解释绑定范围的图；
- 一道可以立即自测的题。

这些内容在笔记里只剩下一句 26 字的定义。**证据层不贫瘠，贫瘠发生在成品层。**

### 1.3 失败链路

`tdiXvGl4lp73neZtWz01B` 的 trace 还原：

| 阶段 | 实际发生 | 结果 |
|---|---|---|
| partition | 99 条消息 → 7 个 chunk | 正常 |
| map × 7 | 每个 chunk 抽 topics / facts / examples / learnerEvidence | topics 数 5、8、8、11、10、6、6，合计 54；证据丰富 |
| reduce #1 | 19,411 prompt tokens → 6,196 completion tokens | 13,637 字符；`topicCoverage=0.278`，`lengthChars=7,360`，score **0.5621**，decision=`remerge` |
| reduce #2 | 同一 prompt 再跑一次 | 12,413 字符；没有产生更高的合格分，仍未替换 |
| degrade | `assembleDegraded` 把 54 个主题全部铺成概念卡 | 5,223 字符；`topicCoverage=1`、`explanationCoverage=0.0185` |
| validate | 对降级产物重新评分 | score **0.8406**，但仍记为 `degraded` |
| persist | 写入 `concept-summaries/<id>.json` | 用户看到的就是这 54 张单句卡 |

关键点：**降级装配后的产物反而比两次 reduce 的分数更高**。因为 `topicCoverage` 的权重是 0.30，而降级装配天然让「证据主题数 = 概念卡数」，覆盖率直接满分；`explanationCoverage` 只有 0.15，且 predicate 很弱（正文 ≥60 字且含冒号/换行/「例」），54 张卡里只有 1 张勉强通过。长度只扣了 0.0446。于是「空洞但覆盖全」拿到了 0.84。

这不是模型能力问题，是**目标函数问题**。

### 1.4 根因

| 编号 | 根因 | 具体表现 | 后果 |
|---|---|---|---|
| R1 | 输出契约是「主题卡」 | `concepts` 的每一项只有 name + body；body 没有机制、例子、对比、误区等槽位 | 模型只能写定义；写得深反而超长 |
| R2 | 单次全局 reduce | 7 个 chunk、54 个主题、19K prompt tokens 一次性合并成 10～16 个概念 | 覆盖压力大；模型选择「每主题一张卡」；remerge 只是重复同一件事 |
| R3 | 质量函数奖励覆盖 | `topicCoverage` 0.30；`explanationCoverage` 0.15 且 predicate 弱；降级产物自动 coverage=1 | 空洞笔记得高分；深度没有激励 |
| R4 | 降级路径直接发布 | `degradeAndPersist` 只做 schema 校验，不再检查 depth / duplication | 用户看到的是灾备产物，却当成正式笔记 |
| R5 | 概念没有稳定身份 | 概念名是自由文本；`docstring` 出现 3 次、字典构造出现 3 次、符号表出现多次 | 无法去重、无法跨课累计、无法接入概念图谱 |
| R6 | 没有复习层 | 笔记是一次性阅读材料；复习题只是 section 的附属物 | 不符合间隔重复、主动 recall、自我解释等复习规律 |

### 1.5 设计目标与非目标

**目标：**

| 编号 | 目标 | 可验证标准 |
|---|---|---|
| G1 | 少而深 | 一节 40～60 回合的课，核心概念 6～10 个；每个核心概念正文 250～500 字 |
| G2 | 每个核心概念可回答 8 个问题 | 是什么 / 为什么重要 / 怎么运作 / 例子 / 和什么容易混 / 我错在哪 / 我当时怎么说的 / 怎么自测 |
| G3 | 关键内容不丢 | 高显著性证据原子的利用率 ≥ 0.85；未进入核心概念的进 supporting 或 open questions |
| G4 | 可追溯 | 每条学习者原话、教材引文都能回到 messageId / page；引用逐字匹配 |
| G5 | 可复习 | 每个核心概念至少 1 道自测题；题目类型覆盖 recall / explain / apply / discriminate / transfer |
| G6 | 失败可见 | 缺证据的概念标记 `gap` 和 `partial`，不静默发布「单句卡」 |
| G7 | 成本可控 | 标准模式 ≤ 2 倍 v3 成本、≤ 8 分钟 p95；快速模式 ≤ 1.2 倍、≤ 4 分钟 |
| G8 | 向后兼容 | v3 笔记仍按原样渲染；旧 API 字段不破坏；PDF 导出不回归 |

**非目标：**

- 不做「更长的课堂摘要」。长度不是目标，结构才是。
- 不替代教材或课堂教学；笔记只承载「这节课实际发生过」的内容。
- 不在本期做完整的知识图谱研究；复用已有的 concept graph 与 KB queue。
- 不在本期改课堂教学行为、prompt 规则或对话协议。
- 不追求「每句话都生成卡片」；未进入核心概念的细节保留在证据账本和 supporting 索引里，而不是硬塞进正文。

---

## 2. 设计主张

### 2.1 从「课堂摘要」到「概念档案」

复习时的最小单位不是「这节课讲了什么」，而是「这个概念我能不能讲清楚」。

所以 2.0 的基本单位是 **Concept Dossier（概念档案）**：一个概念一份档案，档案里不是一段 summary，而是八个固定槽位。笔记页只是把这些档案按先修顺序排好，再加一个课程级的故事线和复习入口。

这带来三个直接变化：

1. **概念数下降，单概念信息量上升**：54 张单句卡 → 8～10 份档案 + 一个 supporting 索引。
2. **生成方式从 reduce 变成 per-concept synthesis**：每个概念只看与自己相关的证据，不受其他 50 个主题的覆盖压力。
3. **质量判断从「覆盖了多少主题」变成「每个档案是否讲透、是否可追溯」**。

### 2.2 五条原则

| 原则 | 含义 | 在实现中的体现 |
|---|---|---|
| 少而深 | 核心概念 6～10 个；每个 250～500 字 | concept plan 先选核心，再写档案；不支持的概念进 supporting |
| 证据先行 | 先抽原子，再写档案；引用逐字 | `EvidenceAtom.quote` 必须精确匹配消息；`learnerVoice` / `textbookAnchor` 逐字校验 |
| 学者视角 | 笔记要写「学习者当时怎么想、错在哪、后来怎么改」 | `misconception` + `learnerVoice` 槽位；只用真实出现过的学习者原话 |
| 可自测 | 每个概念至少一道能立即回答的题 | `checks` 槽位；review builder 生成 5 类题 |
| 失败可见 | 没有证据就留空，不编造；缺槽位标记 gap | `gaps[]` + `status=partial`；UI 显示「待补充」而不是假装完整 |

补充一条工程原则：**复用课程结构，而不是每节课从零聚类**。运行时已经有 concept graph（`conceptId`、`title`、`aliases`、`prerequisites`、`commonMisconceptions`、`questions`）和 KB queue（`cardId`、`conceptId`、`title`、`sourcePages`）。新笔记应优先对齐这些 ID；对齐不上的才创建 provisional concept。

### 2.3 信息架构

```text
CourseNotebook（P3，课程级）
  └── LessonNote（一节课）
        ├── LessonHeader（标题、一句话、故事线、心智地图）
        ├── ConceptDossier × 6～10（核心概念档案）
        ├── SupportingIndex（5～15 条一句话索引）
        ├── OpenQuestions（2～3 条未决问题）
        ├── LearnerProfile（本节强项 / 误区 / 下一步）
        └── ReviewPack（题目 + 间隔复习状态）
```

四层的职责：

| 层 | 回答的问题 | 是否本期 |
|---|---|---|
| `LessonNote` | 这节课整体解决了什么？先看哪几个概念？ | 是 |
| `ConceptDossier` | 这个概念到底是什么、怎么运作、我哪里错了？ | 是（核心） |
| `ReviewItem` | 我能不能不看笔记把它讲出来 / 用出来？ | 是（标准模式） |
| `CourseNotebook` | 这几节课之间是什么关系？我哪些概念还没掌握？ | P3 |

### 2.4 与现有系统的关系

| 现有资产 | 2.0 中的用途 | 备注 |
|---|---|---|
| `lib/post-class-notes/` v3 | 保留为回滚路径与快速模式 | 不删除；v4 独立目录 |
| `lib/adaptive/concept-graph-builder.js` | 概念骨架、别名、先修、常见误区、题库 | 优先按 `conceptId` 对齐 |
| `lib/progress/kb-progress.js` 的 KB queue | 教材卡片 → 概念 → 页码 → 教学顺序 | 用于 `textbookAnchor` 和概念排序 |
| `flashcards/` / `practice/` | 复习项可能的落点 | 优先复用；字段不兼容时新增轻量 review 存储 |
| `concept-summaries/<id>.json` | 笔记持久化入口 | v4 在同一文件加 `schemaVersion:4` 与 `note`，并投影 `sections` |
| 现有 UI / PDF renderer | 兼容渲染 | `render-adapter` 把 v4 投影成 8 类 legacy sections |

---

## 3. 目标产物与数据契约

### 3.1 `LessonNoteV4` 顶层结构

```json
{
  "schemaVersion": 4,
  "conversationId": "tdiXvGl4lp73neZtWz01B",
  "textbook": { "id": "KUnc", "title": "LLM应用工程 原文全文汇编" },
  "lesson": {
    "title": "模式匹配、函数对象与名称查找",
    "oneLine": "这节课把「模式怎么绑定名字」和「函数怎么绑定名字」连成了同一条符号表线索。",
    "narrative": "三段式故事线，250～400 字，必须引用真实 messageId。",
    "mentalModel": [
      { "conceptId": "pattern-capture", "relation": "先分清 as 捕获整块、裸名字捕获变量" },
      { "conceptId": "name-lookup", "relation": "再把「名字在哪里被查找」推广到函数调用" }
    ],
    "durationMin": 152,
    "teachingTurns": 49
  },
  "concepts": [],
  "supporting": [],
  "openQuestions": [],
  "learnerProfile": {
    "strengths": [],
    "misconceptions": [],
    "nextSteps": []
  },
  "review": { "items": [], "schedule": [] },
  "gaps": [],
  "quality": {},
  "provenance": {
    "sourceHash": "sha256:…",
    "messageCount": 99,
    "generatedAt": 1795158061675,
    "promptVersion": "post-class-v4.0",
    "model": "…"
  }
}
```

### 3.2 `ConceptDossier` 槽位

| 字段 | 回答的问题 | 核心必填 | 证据要求 | 建议长度 |
|---|---|---|---|---|
| `conceptId` | 它是谁？ | 是 | 对齐 concept graph / KB；否则 `prov:<slug>` | — |
| `title` | 叫什么？ | 是 | 课堂或教材中的叫法 | ≤ 30 字 |
| `aliases` | 还叫什么？ | 否 | 课堂出现过的同义说法 | 0～4 个 |
| `oneLine` | 一句话是什么？ | 是 | 必须能被证据支持 | 30～80 字 |
| `why` | 为什么重要 / 解决什么问题？ | 是 | 来自课堂的动机、对比或学习者卡点 | 60～150 字 |
| `mechanism` | 怎么运作？ | 是（或 example） | `steps[]` 每步至少 1 个 evidenceId；条件单列 | 2～5 步 |
| `workedExample` | 长什么样？ | 核心至少 1 个 example/contrast | 代码必须来自课堂/教材，不生成新代码 | 代码 ≤ 20 行 |
| `contrast` | 和什么容易混？ | 核心至少 1 个 | 必须点名课堂里出现过的相邻概念 | 1～3 组 |
| `misconception` | 学习者错在哪？ | 有则必填 | `learnerBelief` 逐字引用；`correction` 有证据 | 80～200 字 |
| `learnerVoice` | 学习者当时怎么说的？ | 有则必填 | `quote` 逐字；`messageId` 有效 | 1～3 条 |
| `textbookAnchor` | 教材哪一页？ | 有则必填 | `page` + 逐字原文 + 译文 | 1 条 |
| `checks` | 怎么自测？ | 是，≥1 | 答案必须能从档案推出；不能是 yes/no | 1～2 题 |
| `sources` | 依据是什么？ | 是 | messageId + 逐字 quote | 3～8 条 |
| `gaps` | 缺了什么？ | 否 | 缺槽位名 + 原因 | 0～4 项 |
| `confidence` | 有多确定？ | 是 | 0～1；低于 0.6 进 partial | — |

**核心概念的最低组合**：`oneLine` + `why` + (`mechanism` 或 `workedExample`) + (`workedExample` 或 `contrast` 或 `misconception`) + `checks` + `sources`。少于这个组合的，不能标 `core`，只能进 `supporting`。

### 3.3 `EvidenceAtom`

```json
{
  "atomId": "ev_000123",
  "type": "definition | mechanism | example | code | analogy | contrast | misconception | correction | learner_question | learner_explanation | open_question | textbook_quote",
  "conceptHints": ["pattern-capture"],
  "quote": "原文逐字，≤200 字",
  "paraphrase": "可选，模型概括，不参与逐字校验",
  "messageId": "m00012",
  "speaker": "tutor | learner | textbook",
  "page": 59,
  "turnIndex": 12,
  "salience": 1,
  "confidence": 0.95
}
```

规则：

- `quote` 必须是消息正文的精确子串（空白规范化后）；`paraphrase` 不能替代 `quote`。
- `messageId` 必须能在会话中找到；教材引文若来自 tutor 转述，`speaker=tutor`、`sourceType=classroom_quote`，不能伪装成教材原文。
- `salience` 1～5：5 = 核心机制/学习者误区/关键代码；3 = 一般例子；1 = 一带而过的名词。
- 每个 chunk 最多 40 个 atom；同一 `quote` 只保留一条。

### 3.4 `ReviewItem`

```json
{
  "itemId": "rv_pattern-capture_01",
  "conceptId": "pattern-capture",
  "type": "recall | explain | apply | discriminate | transfer",
  "prompt": "不看笔记，写出 case (Point(x1,y1), Point(x2,y2) as p2) 中 p2、x2、y2 各自绑定什么。",
  "answer": "p2 绑定第二个 Point 对象本身；x2、y2 绑定它的两个属性。",
  "rubric": "三点全对为掌握；漏掉「对象本身」为半掌握。",
  "difficulty": 2,
  "sourceMessageIds": ["m00001", "m00002", "m00003"]
}
```

复习项不是「把笔记再问一遍」。五类题的分工：

| 类型 | 考什么 | 例子 |
|---|---|---|
| `recall` | 能不能记住边界 | `as` 绑定的是整块还是属性？ |
| `explain` | 能不能讲机制 | 为什么 `case RED:` 和 `case Color.RED:` 行为不同？ |
| `apply` | 能不能预测结果 | 给定输入，`p2` / `x2` / `y2` 分别是什么？ |
| `discriminate` | 能不能区分易混 | `append` vs `=`；`+=` vs `=`；`is` vs `==` |
| `transfer` | 能不能迁移 | 三层嵌套时 `as` 绑定哪一层？ |

### 3.5 示例：`as` 从一句话到一份档案

**当前（v3 降级产物）**

```text
使用 as 捕获子模式
- as 将已经匹配成功的子模式整体绑定给一个名字。
sources: [1, 2, 3]
```

**2.0 目标（示意，非最终文案）**

| 槽位 | 内容 |
|---|---|
| `oneLine` | `as` 把一个已经匹配成功的子模式整体绑定给一个名字；它不取代内层捕获，而是在整块上再加一个名字。 |
| `why` | 当你要同时拿到「整个对象」和「对象里的字段」时，裸名字只能捕获其中一个；`as` 让你两者都要。 |
| `mechanism` | ① 输入先按外层模式匹配；② 内层 `x2`、`y2` 各自捕获第二个 `Point` 的属性；③ `as p2` 在整块匹配成功后，把第二个 `Point` 对象本身绑定给 `p2`；④ 输入必须是两个点组成的序列，否则整块不成立，`p2` 没有可绑定的对象。 |
| `workedExample` | `case (Point(x1, y1), Point(x2, y2) as p2): ...`；`p2` 是第二个 `Point`，`x2`/`y2` 是它的字段。 |
| `contrast` | 裸名字 `p2` 是捕获变量，永远成功；`Color.RED` 是命名常量，按值比较；`as` 是「整块命名」，不是「常量比较」。 |
| `misconception` | 学习者最初可能以为 `as` 会覆盖内层捕获，或以为 `p2` 拿到的是属性；实际是「整块对象 + 内层字段」并存。 |
| `learnerVoice` | 「表示 Point(x2, y2) 匹配到的结果」——说明他已经把 `p2` 理解成整块对象。 |
| `textbookAnchor` | 第 59 页：`Subpatterns may be captured using the as keyword:` |
| `checks` | ① 给定 `Point` 二元组，写出 `p2` / `x2` / `y2`；② 如果输入是三个点，`as` 还能绑定吗？为什么？ |

这才叫「对概念解析」。它不是更长，而是**每个句子都在回答一个不同的问题**。

### 3.6 同一节课的概念地图（示例）

49 个学习者回合、54 个证据主题，不应变成 54 张卡。按「证据密度 + 学习者信号 + 教材中心性 + 代码/例子 + 先修中心性」选核心，示例结果是 10 个：

| # | 核心概念 | 吸收的微主题（示例） | 为什么是核心 |
|---|---|---|---|
| 1 | 模式匹配：`as` 与捕获变量 / 命名常量 | `as`、字面量比较、`True/False/None` 单例、`RED` vs `Color.RED` | 本课起点；学习者在这里建立了「绑定范围」和「比较语义」两条线 |
| 2 | 函数对象与 docstring | `def`、`fib` vs `fib2`、docstring 用途与写法、注解 | 从「模式绑定名字」过渡到「函数绑定名字」 |
| 3 | 名称查找与作用域 | 局部符号表、查找链、`global` / `nonlocal`、默认值求值 | 本课最关键的机制线索；连接后续所有参数行为 |
| 4 | 参数传递与可变性 | call by object reference、`append` vs `=`、`+=` vs `=`、可变默认参数 | 学习者多次在这里修正直觉，是高价值误区 |
| 5 | 参数形态与调用规则 | 位置/关键字、`*args` / `**kwargs`、`/`、`*`、仅关键字 | 规则多但可用「槽位」统一解释 |
| 6 | lambda、闭包与函数式工具 | lambda、闭包 cell、引用计数、`sort(key=...)` | 把「函数是对象」推到「函数带环境」 |
| 7 | 列表：原地修改 vs 新建 | `sort` / `sorted`、原地方法返回 `None`、遍历时过滤、`del` / `pop` | 一组高频错误来源；适合用对比教学 |
| 8 | 推导式、解包与 `zip` | 嵌套推导式转置、`zip(*matrix)`、列表字面量解包、解包赋值 | 代码密度高，适合用例子和迁移题 |
| 9 | 元组、集合、字典 | 元组不可变/单元素逗号/可哈希键、`set()` 去重、字典构造与遍历 | 容器语义集中，适合做「边界条件」笔记 |
| 10 | 条件、比较与短路 | `in` / `is`、链式比较、`and/or` 短路、序列字典序、跨类型比较 | 收束本课的「判断依据」主题 |

supporting（不进档案，只留一句话 + 来源）：PEP 8 命名、模块命名空间、集合运算、`enumerate` / `reversed`、`dict.items()` 等。deferred（未决）：默认参数的更多陷阱、`global` / `nonlocal` 的完整章节（课堂明确说后面再讲）。

这个映射不是让模型自由发挥，而是 **concept aligner 的输出**；它必须给出每个核心概念的 `reason` 和被吸收的 atom 列表。

---

## 4. 生成流水线

### 4.1 总览

```text
messages + textbook cards + concept graph + KB queue
        │
        ▼
[0] normalize / segment
        │
        ▼
[1] evidence extraction（map，按 chunk）
        │  atoms: definition / mechanism / example / misconception / learnerVoice / …
        ▼
[2] concept alignment（deterministic first + 1 次 LLM adjudication）
        │  ConceptPlan: core 6～10 / supporting / deferred / merges
        ▼
[3] dossier synthesis（per concept，parallel 2）
        │  ConceptDossier × N
        ▼
[4] lesson composition（storyline / mental model / open questions）
        │
        ▼
[5] validation（hard gates + soft score + per-concept repair）
        │
        ▼
[6] review builder（items + schedule）
        │
        ▼
[7] persist / index / legacy projection
        │
        ▼
[8] course notebook rollup（P3，异步）
```

### 4.2 Stage 0：normalize / segment

输入：

- `conversations/<id>.json` 或 `chats/<id>.json` 的消息；
- 教材卡片 / KB queue（`cardId`、`conceptId`、`title`、`sourcePages`）；
- 现有 concept graph（`conceptId`、`aliases`、`prerequisites`、`commonMisconceptions`、`questions`）；
- 可选的 `lesson_summaries` / 教学状态（只用于确定课时边界，不把旧摘要当证据）。

输出 `NormalizedLesson`：

```js
{
  conversationId, textbookId, language, companionName,
  messages: [{ messageId, role, speaker, text, page, turnIndex, codeBlocks }],
  teachingTurns: [...],       // 以「学习者实质回答 + 伙伴回应」为一轮
  textbookCards: [...],       // 与本节课页码/概念重叠的卡片
  conceptGraph: {...},
  sourceHash
}
```

规则：

- 跳过错误消息（`402` / `529` / `request_deadline` / `conversation_persistence_failed` 等）和重复重试消息；这些不是教学内容。
- 保留代码 fence、公式、图片 anchor；`asset://` / `interactive://` 不进入 atom 正文，但保留在消息引用里。
- 页码以 tutor 消息中的「第 N 页」/教材引文为准；没有页码就不猜。
- 语言由世界/教材决定；中英混排时以主体语言为准。

### 4.3 Stage 1：evidence extraction

**目的**：把「课堂里实际发生过什么」抽成 typed atoms，而不是先总结成主题。

**调用形态**：

- 每个 chunk 一次；chunk 仍沿用 v3 的 `target 4200 tokens / max 5000 / 1 turn overlap`。
- 输入：带 `[m00012]` 编号的 transcript + 本 chunk 涉及的教材卡片摘要（可选）。
- 输出：`{ "atoms": [...] }`，最多 40 条。
- `maxTokens: 4096`；`temperature: 0.2`；`responseFormat: json_object`。

**Prompt 约束（关键句）：**

```text
你是课堂证据提取器，不是总结器。
只提取课堂中实际出现的内容；quote 必须是原消息的逐字子串，不得改写。
每条 atom 只做一件事：定义、机制、例子、代码、类比、对比、误区、纠正、
学习者提问、学习者解释、未决问题、教材引文。
不要把多个主题合并；不要写「本课讲了……」这种概括。
给每条 atom 标 salience 1-5：5=核心机制/关键误区/关键代码，3=一般例子，1=一带而过。
如果一段话只是过渡语、寒暄、错误提示，不要提取。
```

**确定性校验（不通过则重试该 chunk，最多 1 次）：**

| 检查 | 处理 |
|---|---|
| `quote` 不是消息子串 | 丢弃该 atom；若丢弃 >30%，重试 |
| `messageId` 不存在 | 丢弃 |
| `type` 不在枚举 | 丢弃或归为 `definition` |
| 同一 `quote` 重复 | 保留 salience 更高的一条 |
| atom 数 > 40 | 按 salience 截断 |
| `page` 超出教材范围 | 置 null |

**为什么不用 v3 的 topics 直接转 atom？** v3 的 `facts` / `examples` 已经是模型改写过的句子，丢失了逐字引用；而 2.0 的 `learnerVoice` / `textbookAnchor` 必须逐字。可以写一个 `adaptV3Evidence` 兼容层用于 P0 对比，但正式路径应使用新的 extractor。

### 4.4 Stage 2：concept alignment

**目的**：把 atoms 聚成「值得写档案的概念」，并给出核心/支持/延后的分层。

**Step 1：候选聚类（确定性优先）**

1. 用 concept graph 的 `conceptId` / `title` / `aliases` 做精确/别名匹配；
2. 用 KB queue 的 `cardId` / `conceptId` / `title` 做匹配；
3. 剩余的按 normalized title（去空格、标点、大小写）聚类；
4. 仍无法聚类的，按 atom 的 `conceptHints` + 相邻 turn 合并；
5. 不引入 embedding 依赖；如未来需要，作为可选增强，不作为 P0 必需。

**Step 2：salience 打分**

对每个候选概念：

```text
salience =
  0.30 * min(1, atomCount / 8)
+ 0.20 * learnerSignal        // 有 misconception/correction=1；有 learner_explanation=0.5；否则 0
+ 0.20 * textbookCentrality   // 命中 concept graph / KB card=1；仅页码重叠=0.5；否则 0
+ 0.15 * codeOrExample        // 有 code/example=1；仅 analogy/contrast=0.5；否则 0
+ 0.15 * prerequisiteCentrality // 被其他核心概念依赖=1；否则 0
```

**Step 3：选核心**

```text
T = 实质学习者回合数
N = clamp(ceil(sqrt(T)) + 2, 6, 10)      // 49 → 9；20 → 7；100 → 10
deep 模式：N = clamp(N + 2, 8, 12)
```

排序后取前 N，但必须做**先修闭包**：如果选中的概念依赖一个未选中的概念，把依赖项提升为 core（最多 +2）或放进 supporting 并在 `mentalModel` 中注明。

**Step 4：去重与合并**

- 同一 `conceptId` 的多个候选合并；
- 标题相似度 ≥0.8 且 `oneLine` 语义相同的合并；
- `docstring` / `docstring 的用途` / `docstring 写法` 这种应合并为一个概念，槽位里分「是什么 / 怎么用 / 怎么写」；
- 被合并的 atom 全部保留在新概念的 `sources` 里。

**Step 5：LLM adjudication（最多 1 次）**

只处理确定性阶段无法决定的 2～5 组候选（例如「符号表」和「名称查找」是不是一个概念）。输入候选 + atom 摘要，输出：

```json
{
  "merges": [{ "from": ["a", "b"], "to": "a", "reason": "同一机制的两个侧面" }],
  "core": [{ "conceptId": "name-lookup", "reason": "连接了 4 个后续概念" }],
  "supporting": ["pep8"],
  "deferred": ["global-nonlocal-full-chapter"]
}
```

输出 `ConceptPlan`：

```js
{
  core: [{ conceptId, title, aliases, salience, atomIds, reason, prerequisites }],
  supporting: [{ title, oneLine, atomIds }],
  deferred: [{ title, reason, atomIds }],
  merges: [...]
}
```

### 4.5 Stage 3：per-concept dossier synthesis

这是 2.0 的核心。**每个核心概念一次调用**，不再做全局 reduce。

**输入预算（每个概念）：**

| 内容 | 上限 |
|---|---|
| 概念身份 + aliases + 先修 | 300 tokens |
| 本概念的 atoms（按 salience 排序） | 30 条 / 4,000 tokens |
| 教材卡片摘要（可选） | 800 字 |
| 学习者相关证据（误区/纠正/原话） | 1,500 字 |
| 相邻概念的 `oneLine`（用于 contrast） | 5 条 |

**输出**：严格符合 §3.2 的 `ConceptDossier`；`maxTokens: 1800`；`temperature: 0.2`；`responseFormat: json_object`。

**Prompt 约束（关键句）：**

```text
你是一名课程笔记编辑，正在为一个核心概念写「复习档案」，不是写课堂摘要。
只使用给出的证据。每个机制步骤、例子、对比、误区都必须能指回 evidenceId。
没有证据的槽位填 null，并把槽位名写进 gaps；不要用「本概念很重要」这类空话填充。
oneLine 回答「是什么」；why 回答「为什么值得学」；mechanism 回答「怎么运作」；
workedExample 必须是课堂/教材里真实出现过的代码或例子，不得自己新写代码；
contrast 必须点名课堂里出现过的相邻概念；misconception 只写学习者真的说过的错误理解；
learnerVoice 必须逐字引用；checks 出 1-2 道能立即自测的题，答案要能从档案推出。
如果证据少于 3 条且没有教材卡片，只写 oneLine + gaps，不要编造。
```

**槽位写作规则：**

| 槽位 | 写法 | 反例 |
|---|---|---|
| `oneLine` | 「X 是……；它解决……；边界是……」 | 「X 很重要」 |
| `why` | 从课堂的卡点/对比/动机出发 | 「这是本章重点」 |
| `mechanism` | 编号步骤，每步一个动作；条件单列 | 把定义换个说法再写一遍 |
| `workedExample` | 代码 + 输出 + 一句解释 | 生成一段课堂没出现的代码 |
| `contrast` | 「A 与 B 的分界是……；相同点是……」 | 「A 和 B 不同」 |
| `misconception` | 「学习者原以为……；实际……；证据……」 | 编一个常见误区 |
| `learnerVoice` | 逐字引用 + 它说明了什么 | 改写学习者的话 |
| `checks` | 可回答、可判断、不是 yes/no | 「你理解了吗？」 |

**Thin dossier 规则：**

- 如果 atom < 3 且无教材卡片：输出 `oneLine` + `gaps: ["why","mechanism","workedExample","checks"]`，`confidence < 0.5`；不进入 core，降为 supporting。
- 如果 atom 足够但某个槽位缺失：保留 `null` + gap；不要用泛化句子补齐。
- 如果代码片段被截断：`workedExample` 置 null，gap 写 `code_truncated`，不要补全。

**修复：**

- schema 解析失败 / 引用校验失败 / 缺少必填槽位：只对该概念做 1 次 repair，把坏字段和错误原因回传给模型。
- 不做全局 remerge；不因为一个概念失败而重跑整篇。
- 修复后仍失败：`status=partial`，该概念保留 `oneLine` + gap，UI 显示「待补充」。

### 4.6 Stage 4：lesson composition

**输入**：`ConceptPlan` + 所有 dossier + `open_question` atoms。

**输出**：

- `lesson.oneLine`：一句话说明「这节课把什么推进到哪里」，不能是「围绕 X 展开」。
- `lesson.narrative`：三段式故事线，250～400 字：
  1. 起点：上节课停在哪 / 这节课从哪开始；
  2. 卡点：学习者在哪里犹豫、答错、修正；
  3. 收束：最后形成了什么区分 / 什么还没解决。
- `lesson.mentalModel`：按先修排序的概念链，每条一句话说明关系；可由 dossier 的 `prerequisites` + `contrast` 确定性生成，必要时 1 次 LLM 调用润色。
- `openQuestions`：从 `open_question` atoms 去重，最多 3 条；每条写「为什么还没解决」。
- `learnerProfile`：
  - `strengths`：学习者答对/自己说出机制的地方；
  - `misconceptions`：真实出现过的错误理解 + 是否已纠正；
  - `nextSteps`：2～3 个具体动作，绑定到 gap 或 review item。

**约束**：composition 不得引入 dossier 中没有的新概念；`narrative` 的每个转折都要有 messageId。

### 4.7 Stage 5：validation / publish gate

顺序：

1. **确定性校验**：schema、messageId、quote 子串、conceptId 对齐、重复度、槽位完整性。
2. **覆盖校验**：core 是否都有 dossier；高 salience atom 是否被引用；supporting 是否覆盖剩余主题。
3. **抽样 LLM judge**：只对 8～12 条 claim 做「是否被证据支持」判断；不做整篇重写。若 unsupported rate > 0.05，标记 partial 并列出可疑 claim。
4. **打分**：soft score 仅用于排序/监控，不替代 hard gates。
5. **发布**：`ready` / `partial` / `failed`；`partial` 必须带 `gaps` 和 `retryable`。

### 4.8 Stage 6：review builder

对每个 core dossier 生成 1～2 道题：

- 优先从 `checks` 取；不足时按类型补齐；
- `recall` 从 `oneLine` 出；`explain` 从 `why` / `mechanism` 出；`apply` 从 `workedExample` 出；`discriminate` 从 `contrast` / `misconception` 出；`transfer` 从 `mechanism` 的条件出；
- 每道题必须能由 dossier 回答；答案不能是「见笔记」；
- 题目难度 1～3；同一概念不重复同类型。

间隔复习：

```text
首次：课后 +1 天
之后：+3 天、+7 天、+21 天
自评 1（不会）→ 间隔减半；2（模糊）→ 保持；3（会）→ 正常；4（很熟）→ 加倍
```

复习状态存储建议：`review/<conversationId>.json`，或复用 `flashcards/`（若字段兼容）。P2 之前可以先只生成题目，不接调度。

### 4.9 Stage 7：persist / index

- canonical note：`concept-summaries/<conversationId>.json`，`schemaVersion: 4`，含 `note` + `sections`（legacy 投影）。
- checkpoint：`concept-summaries/.jobs/<conversationId>/<jobId>/`：
  - `job.json`
  - `evidence.json`
  - `plan.json`
  - `dossiers/<conceptId>.json`
  - `note.json`
  - `validation.json`
  - `trace.jsonl`
- 原子写：先写 `.tmp`，再 rename；保留上一版 `.bak`。
- 幂等键：`sha256(conversationId + lastMessageId + mode + promptVersion)`；同键已 `ready` 直接复用。
- 索引：`concept-summaries/index.json` 增加 `{conversationId: {schemaVersion, lessonTitle, conceptCount, status, generatedAt}}`，供列表页使用。

### 4.10 Stage 8：course notebook（P3）

- 每个 world/textbook 一份 `course-notebook.json`；
- 按 `conceptId` 汇总多节课的 dossier；
- 状态：`introduced` / `practicing` / `mastered`；
- 生成「先修图 + 未掌握概念 + 本周复习队列」；
- 不阻塞单课笔记生成，异步增量更新。

---

## 5. 质量模型 2.0

### 5.1 旧模型为什么失效

旧公式（`quality.js`）：

```text
score =
  0.30 * topicCoverage
+ 0.20 * learnerEvidenceCoverage
+ 0.15 * explanationCoverage
+ 0.10 * sourceIntegrity
+ 0.10 * reviewQuestionDiversity
+ 0.10 * structureValidity
+ 0.05 * lengthFitness
```

三个结构性问题：

1. **覆盖率可以被「一主题一卡」刷满**：降级装配天然让 `topicCoverage = 1`。
2. **深度 predicate 太弱**：`body.length >= 60` 且含冒号/换行/「例」就算有解释；一句定义加一个冒号就能过。
3. **降级产物没有二次门禁**：`degradeAndPersist` 只做 schema 校验，不再检查 depth / duplication / review 数量，于是 54 张单句卡以 `degraded` 状态发布。

### 5.2 Hard gates

`ready` 必须全部通过；任何一项失败 → `partial`（可发布但明示缺口）或 `failed`。

| Gate | 指标 | 阈值 | 检查方式 |
|---|---|---:|---|
| G1 | Schema 合法 | 100% | JSON schema + 类型校验 |
| G2 | 核心概念覆盖 | 1.0 | `coveredCore / plannedCore` |
| G3 | 核心槽位完整 | ≥0.8 | `oneLine` + `why` + (`mechanism` 或 `workedExample`) + (`workedExample` 或 `contrast` 或 `misconception`) + `checks` + `sources` |
| G4 | 引用保真 | 1.0 | `learnerVoice.quote` / `textbookAnchor.quote` 精确子串；messageId 可解析 |
| G5 | 关键证据利用 | ≥0.85 | salience ≥4 的 atom 被 dossier/supporting/openQuestion 引用 |
| G6 | 解释深度 | ≥0.8 | 有 ≥2 步 mechanism 或 why+example，且正文 ≥180 字 |
| G7 | 去重 | ≤0.08 | 概念对 title+oneLine 的 Jaccard；跨档案句子重复率 |
| G8 | 复习题有效 | ≥0.9 | 每题有答案、答案可由档案推出、非 yes/no；类型覆盖 ≥3 |
| G9 | 缺口诚实 | 100% | 空槽位必须出现在 `gaps`；禁用填充短语列表 |
| G10 | 不支持断言 | ≤0.05 | 抽样 8～12 条 claim 的 LLM judge + 词面支持 |

解释：

- **G2 的 `plannedCore` 是 concept plan 选出来的核心概念**，不是证据主题。这样不能通过「多生成卡」来刷覆盖率。
- **G5 是防遗漏的关键**：高 salience atom（核心机制、学习者误区、关键代码）必须至少被一个产物引用；不能因为没选进核心概念就消失。
- **G6 的新 predicate** 不是字符数，而是结构：至少 2 步 mechanism，或有 why + example；字符数只作为下限。
- **G9 的禁用短语**：`本概念很重要`、`这是本章重点`、`需要重点掌握`、`在实际开发中非常有用` 等；出现即视为 filler。
- **G10 的 judge 只抽样**，避免每篇多一次大调用；确定性词面支持作为兜底。

### 5.3 Soft score

仅用于排序、A/B、监控，不替代 hard gates：

```text
score =
  0.30 * depthScore
+ 0.20 * fidelityScore
+ 0.15 * coreCoverage
+ 0.10 * keyEvidenceUtilization
+ 0.10 * reviewScore
+ 0.08 * learnerSignalScore
+ 0.07 * readabilityScore
```

其中：

- `depthScore` = 0.30 槽位完整 + 0.25 机制步数 + 0.20 例子/代码 + 0.15 对比 + 0.10 误区；
- `fidelityScore` = 1 - unsupportedClaimRate（抽样）；
- `reviewScore` = 0.5 有效率 + 0.3 类型多样性 + 0.2 难度分布；
- `learnerSignalScore` = 有真实 learnerVoice / misconception 的核心概念占比；
- `readabilityScore` = 句长、段落、术语密度的启发式分。

### 5.4 反 gaming 规则

1. **先选核心，再写档案**：不能通过增加概念卡提高 coverage。
2. **深度看结构，不看字数**：mechanism steps、example、contrast 是硬条件。
3. **引用逐字**：`learnerVoice` / `textbookAnchor` 必须精确匹配；改写不算。
4. **去重跨档案**：`docstring` 三次出现会被合并；重复概念直接扣 G7。
5. **降级不再是「合格」**：`assembleDegraded` 只能生成 `partial`，不能生成 `ready`；UI 必须显示缺口。
6. **复习题不能是笔记标题的改写**：`reviewValidity` 检查答案是否可由档案推出，且不是 yes/no。

### 5.5 状态与 UI 映射

| 状态 | 含义 | UI |
|---|---|---|
| `ready` | 所有 hard gates 通过 | 正常笔记；顶部显示「核心概念 9 / 证据 87%」 |
| `partial` | schema 合法，但有 gap / 低置信 / 引用问题 | 黄色横幅「2 个概念缺少课堂证据」；每个 gap 有「补充」按钮 |
| `failed` | 无可用笔记 | 错误态 + 重试；不显示半成品 |
| `cancelled` | 用户取消 | 保留 checkpoint；可续跑 |

`degraded` 不再作为正式状态；旧客户端字段 `degraded: true` 仅映射到 `partial`，并在 `generationMeta` 里保留 `decision: "partial"`。

---

## 6. 成本、时延与预算

### 6.1 调用预算

以 49 回合、7 chunk 的样本为例：

| 模式 | 核心概念 | map | align | dossier | compose | validate | 总调用 | 预计墙钟 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| fast | 5 | 7 | 0（确定性） | 5 | 1（模板） | 0 | 13 | 3～4 min |
| standard | 9 | 7 | 1 | 9 | 1 | 1（抽样） | 19 | 5～6 min |
| deep | 12 | 7 | 1 | 12 | 1 | 1 | 22 | 8～10 min |

### 6.2 Token 与成本粗算

假设（仅用于量级判断）：

- map：7 × 4K prompt + 7 × 3K completion；
- dossier：每概念 5K prompt + 1.5K completion；
- align：4K + 2K；compose：8K + 2K；validate：6K + 1K；
- 单价按 `MiniMax-M3.1-Flash`：¥1 / M input，¥4 / M output。

| 模式 | Prompt tokens | Completion tokens | 估算成本 | 相对 v3 |
|---|---:|---:|---:|---:|
| v3 实际 | ~42K | ~25K | ~¥0.14 | 1.0× |
| fast | ~65K | ~25K | ~¥0.17 | ~1.2× |
| standard | ~91K | ~40K | ~¥0.25 | ~1.8× |
| deep | ~110K | ~45K | ~¥0.29 | ~2.1× |

说明：

- 这是按单一模型、无缓存、无重试的粗算；实际以路由模型和重试次数为准。
- 成本增加主要来自 per-concept dossier；但它换掉了 19K prompt 的全局 reduce，实际增量没有想象中大。
- 若使用更贵的强模型，成本按单价线性放大；标准模式建议走 `weak` / `kb` 档，deep 模式才升 `strong`。

### 6.3 时延与预算

| 项 | 值 |
|---|---|
| `softBudgetMs` | 480,000（8 min） |
| `hardBudgetMs` | 720,000（12 min） |
| `maxCallsPerJob` | 28 |
| `maxConcurrentDossiers` | 2 |
| `mapTimeoutMs` | 90,000 |
| `alignTimeoutMs` | 90,000 |
| `dossierTimeoutMs` | 120,000 |
| `composeTimeoutMs` | 120,000 |
| `validateTimeoutMs` | 90,000 |

策略：

- 到 soft budget：停止发起新 dossier，用已完成的 dossier 组装 `partial`；未完成的概念进 `gaps`，标注 `budget_exceeded`。
- 到 hard budget：立即持久化 `partial`，保留 checkpoint，允许 `retry` 续跑。
- 单个 dossier 超时：重试 1 次；仍失败则该概念 `gap`，不阻塞其他概念。
- 所有调用共享 `AbortController`；`cancel` 后不再发起新调用。

### 6.4 缓存与增量

| 缓存 | 键 | 失效条件 |
|---|---|---|
| evidence | `chunkHash + promptVersion` | chunk 文本变化 |
| dossier | `conversationId + conceptId + evidenceHash + promptVersion` | 证据或 prompt 变化 |
| lesson composition | `planHash + dossierHash` | 任一 dossier 变化 |
| legacy projection | `noteHash` | note 变化 |

增量场景：

- 用户只 retry 一个概念：只重跑该 dossier + composition + validation，不重跑 map。
- 同一节课追加消息：只重跑新增 chunk 的 evidence，再重新 align（可选）和受影响概念的 dossier。
- 跨课复用：同一 `conceptId` 的教材卡片/概念图可复用，但课堂证据必须来自本课。

### 6.5 成本护栏

- 默认 `standard`；`deep` 必须显式选择，不自动升级。
- 每次生成记录 `promptTokens / completionTokens / estimatedCost`，写入 `generationMeta` 与 trace。
- 单篇估算超过 ¥1 或批量超过 ¥20 时，按项目成本护栏先告知用户、取得确认。
- 不在失败重试里无限放大 `maxTokens`；v3 的 `tokenScaleOnShorten` 逻辑保留，但上限 1.5×。

---

## 7. 关键代码书写指导

> 本章只给模块边界、函数契约、数据流和关键规则，不展开逐行补丁；具体实现应按现有 `lib/post-class-notes/` 的风格（CommonJS、2-space、无新依赖）落地。

### 7.1 模块布局

建议新增：

```text
resources/server/lib/post-class-notes/v4/
  index.js                 // 对外导出：start/status/retry/cancel/latest
  orchestrator.js          // 状态机、预算、并发、checkpoint
  ingest.js                // 消息规范化、教学轮切分、教材卡片/KB 对齐
  evidence-extractor.js    // map -> EvidenceAtom[]
  concept-aligner.js       // atoms -> ConceptPlan
  dossier-writer.js        // per-concept -> ConceptDossier
  lesson-composer.js       // dossiers -> LessonNote 的 header/narrative/mentalModel
  review-builder.js        // dossiers -> ReviewItem[] + schedule
  validator.js             // hard gates + soft score
  schema.js                // v4 JSON schema / 宽松解析 / 类型守卫
  prompts.js               // prompt 模板与 PROMPT_VERSION
  store.js                 // 原子写、checkpoint、索引
  render-adapter.js        // v4 -> legacy sections / PDF 数据
```

保留 v3 目录不动，作为回滚与对照。`server.js` 只新增一个全局注入：

```js
global.__POST_CLASS_NOTES_V4__ = require("./lib/post-class-notes/v4/index.js");
```

不要替换现有 `__POST_CLASS_NOTES__`；路由按 feature flag 选择 v3/v4。

### 7.2 对外 API 与 orchestrator 签名

```js
/**
 * @param {{
 *   scope: {accountId:string, profileId:string, worldId:string, conversationId:string},
 *   mode?: "fast"|"standard"|"deep",
 *   language?: "chinese"|"english",
 *   force?: boolean,
 *   signal?: AbortSignal
 * }} input
 * @param {{
 *   callModel: (req:object)=>Promise<object>,
 *   loadLesson: (scope:object)=>Promise<object>,
 *   loadConceptGraph: (scope:object)=>Promise<object|null>,
 *   loadKbQueue: (scope:object)=>Promise<object|null>,
 *   store: object,
 *   now: ()=>number,
 *   logger: object
 * }} deps
 * @returns {Promise<JobView>}
 */
async function start(input, deps) {}
```

`JobView` 字段与 v3 对齐，新增：

```js
{
  jobId, traceId, status, stage, mode, schemaVersion: 4,
  completedConcepts, totalConcepts, progress,
  partial, gaps, reused, summary?, code?, errorDetail?
}
```

`start` 的主流程（伪代码）：

```js
async function start(input, deps) {
  const normalized = await ingest.load(input, deps);
  const job = await store.createJob(input, normalized);
  if (job.reused) return job.view;

  const atoms = await extractAll(job, normalized, deps);       // map, pool 2
  const plan = await align(job, atoms, normalized, deps);       // deterministic + 1 LLM
  const dossiers = await synthesizeAll(job, plan, atoms, deps); // per concept, pool 2
  const note = await compose(job, plan, dossiers, atoms, deps);
  const validation = await validate(job, note, atoms, plan, deps);

  if (validation.status === "ready") await store.persist(job, note);
  else await store.persistPartial(job, note, validation.gaps);
  return job.view;
}
```

### 7.3 状态机与 checkpoint

```text
created
  → extracting
  → aligning
  → synthesizing
  → composing
  → validating
  → ready | partial | failed | cancelled
```

规则：

- 每个 stage 完成即写 checkpoint；进程重启后从最后一个完成的 stage 续跑。
- `synthesizing` 阶段每完成一个 dossier 就写 `dossiers/<conceptId>.json`；不要求整批完成。
- `failed` 必须带 `code` 与 `stage`；`partial` 必须带 `gaps`。
- 状态转换只由 orchestrator 写；路由只读 `JobView`。
- 同一 `conversationId` 同时只允许一个 running job；重复 start 返回现有 job。

### 7.4 关键函数契约

```js
// ingest.js
async function loadLesson(scope, deps) {}
// -> { conversationId, messages, teachingTurns, textbookCards, conceptGraph, sourceHash }

// evidence-extractor.js
/**
 * @param {{chunkId:string, messages:object[], textbookCards:object[]}} chunk
 * @returns {Promise<{atoms: EvidenceAtom[]}>}
 */
async function extractChunk(chunk, ctx) {}

// concept-aligner.js
/**
 * @param {EvidenceAtom[]} atoms
 * @param {{conceptGraph:object|null, kbQueue:object|null, teachingTurns:number}} ctx
 * @returns {Promise<ConceptPlan>}
 */
async function alignConcepts(atoms, ctx) {}

// dossier-writer.js
/**
 * @param {ConceptPlanItem} concept
 * @param {EvidenceAtom[]} atoms
 * @param {{lesson:object, peers:object[], textbookCard:object|null}} ctx
 * @returns {Promise<ConceptDossier>}
 */
async function writeDossier(concept, atoms, ctx) {}

// lesson-composer.js
async function composeLesson(plan, dossiers, atoms, ctx) {}

// validator.js
/**
 * @returns {{status:"ready"|"partial", gates:object, score:number, gaps:object[]}}
 */
function validateNote(note, atoms, plan, ctx) {}

// render-adapter.js
function toLegacySections(note, options) {}
```

**类型守卫**：不引入 TypeScript 构建；用 JSDoc typedef + `schema.js` 的运行时校验。所有外部 JSON 先过 `parseJsonLoose`，再逐字段归一化；不要直接 `JSON.parse` 后信任结构。

### 7.5 Prompt 与 schema 规则

- `PROMPT_VERSION = "post-class-v4.0"`；每个 prompt 文件顶部注明版本，变更时递增。
- 所有 prompt 返回 `json_object`；system prompt 只放角色与硬规则，user content 放数据。
- 证据提取、dossier、alignment 三类 prompt 分开；不要用一个万能 prompt 做三件事。
- 每个 prompt 都要求「没有证据就 null + gap」；禁止「尽量补全」「可以合理推断」这类指令。
- 输出字段名与 §3 的数据契约完全一致；不要在 prompt 里用同义词。
- 对 `quote` 字段明确要求「逐字复制，不要改标点、不要省略号」；长度用「≤200 字」而不是「约 200 字」。

### 7.6 LLM 调用包装

复用 v3 的 `requestJson` 语义，但 v4 自己持有预算与 checkpoint：

```js
async function requestJson(job, request) {
  // 1. ensureBudget
  // 2. callModel({systemPrompt, userContent, maxTokens, responseFormat:"json_object", timeoutMs, signal})
  // 3. 文本优先读取；空 content 尝试 reasoning（仅完整 JSON）
  // 4. parseJsonLoose；失败返回 {ok:false, raw}
  // 5. 截断/空内容按 v3 的重试矩阵处理；parse 失败交给调用方做一次 repair
}
```

不要复制 `provider.js` 的传输层；`deps.callModel` 由路由注入，复用现有 provider 的 HTML/错误分类能力。

### 7.7 存储布局

```text
concept-summaries/
  <conversationId>.json              # canonical v4 note（含 legacy sections）
  index.json                         # 列表索引
  .jobs/
    <conversationId>/
      <jobId>/
        job.json
        evidence.json
        plan.json
        dossiers/<conceptId>.json
        note.json
        validation.json
        trace.jsonl
```

- `note.json` 与最终 `<conversationId>.json` 内容一致；前者是 checkpoint，后者是发布。
- 原子写：`write tmp` → `fsync`（可选）→ `rename`；失败保留 `.tmp` 供诊断。
- `trace.jsonl` 只写计数、阶段、状态、token、耗时；**不写课堂正文、不写 quote**。
- 清理：保留最近 5 个 job；`ready` 的 job 可只保留 `trace.jsonl` 与 `validation.json`。

### 7.8 API 路由改动

不新增路由，继续使用 `POST/GET /api/concept-summary`，避免改三份 manifest。

`POST`：

```json
{
  "conversationId": "…",
  "action": "start",
  "mode": "standard",
  "schemaVersion": 4
}
```

新增 action：

- `retryConcept`：`{conversationId, conceptId}`，只重跑该 dossier + composition + validation。
- `start` 的 `mode` 可为 `fast` / `standard` / `deep`；缺省 `standard`。
- `status` / `cancel` / `retry` 保持兼容。

`GET`：

- 单条：返回 `{summary}`；v4 note 额外带 `schemaVersion:4`、`note`、`gaps`、`quality`。
- `summary.sections` 仍由 `render-adapter` 生成，旧 UI 不改也能读。
- index 模式增加 `schemaVersion`、`lessonTitle`、`conceptCount`、`status`。

响应字段保持 v3 的 `respondPostClass` 形状，新增字段只增不改；`degraded` 字段保留但映射为 `partial`。

### 7.9 Legacy / PDF 投影

`render-adapter.js` 的映射：

| legacy section | v4 来源 |
|---|---|
| `tldr` | `lesson.oneLine` |
| `narrative` | `lesson.narrative`（可选） |
| `concepts` | core dossiers：`name=title`，`body` = oneLine + why + mechanism + example + contrast + misconception + learnerVoice + checks 的 Markdown 拼接 |
| `key-insight` | 最高 salience 的 learner insight，或 `learnerProfile.strengths[0]` |
| `open-question` | `openQuestions[0]` |
| `key-terms` | supporting 的前 10 条（name + oneLine） |
| `review-questions` | `review.items` 的前 5 条 |
| `notes` | `learnerProfile` + gaps + 生成说明 |

约束：

- `concepts[].body` 必须是合法 Markdown；代码 fence 完整；公式用 `$...$`。
- legacy body 可能比旧卡片长很多；PDF 渲染器要允许分页，不要截断。
- `sourceMessageIndexes` 仍写原始 message 索引，保持与 v3 一致。

### 7.10 Feature flag 与回滚

建议 `resources/set.json`：

```json
{
  "postClassNotes": {
    "version": 4,
    "mode": "standard",
    "shadow": false
  }
}
```

- `version:3` → 完全走 v3；`version:4` → v4；缺省 3，灰度后改 4。
- `shadow:true` → v4 在后台生成到 `.shadow/`，不替换正式笔记；用于 P0 对比。
- 环境变量 `SOCRATOPIA_POST_CLASS_NOTES_V4=0/1` 可强制覆盖，便于测试。
- 回滚：把 `version` 改回 3；v4 的 `<conversationId>.json` 保留，v3 读取时按 `schemaVersion` 分支。

### 7.11 日志与指标

统一前缀 `[post-class-v4]`，只写结构化字段：

```text
[post-class-v4] job=<id> stage=extracting chunks=7 atoms=128 elapsed=…
[post-class-v4] job=<id> stage=aligning core=9 supporting=12 merges=4
[post-class-v4] job=<id> stage=synthesizing concept=<id> status=ok tokens=…
[post-class-v4] job=<id> stage=validating gates=… score=… status=partial gaps=2
[post-class-v4] job=<id> done status=ready concepts=9 duration=…
```

指标：

- `post_class_v4_jobs_total{status}`
- `post_class_v4_duration_seconds`
- `post_class_v4_tokens_total{stage}`
- `post_class_v4_gate_failures_total{gate}`
- `post_class_v4_partial_ratio`
- `post_class_v4_cost_estimate`

不要记录消息正文、quote、学习者原话；这些只在笔记文件里。

### 7.12 错误处理规则

1. **不静默降级**：任何 gate 失败都要反映到 `status` / `gaps`；不允许「分数低但照常 ready」。
2. **不编造引用**：`quote` 校验失败时，丢弃该字段并记 gap；不要用 paraphrase 冒充 quote。
3. **不全局重跑**：单概念失败只 repair 该概念；避免一次坏输出烧掉整篇预算。
4. **不无限重试**：每个阶段最多 1 次 transport retry + 1 次 schema repair；超出则 partial。
5. **不阻塞**：dossier 并发 2；单个超时不拖垮整篇。
6. **不写正文到 trace**：保护隐私，也避免日志膨胀。
7. **不在 `.next/server/chunks/*.js` 里 `require("fs")`**：v4 是手写 `lib/`，不受此限，但若未来被编译进 chunk，仍需用 `global.__FS__`。

### 7.13 测试策略

新增 smoke tests，全部放在 `resources/server/lib/post-class-notes/v4/` 旁边：

| 测试 | 覆盖 |
|---|---|
| `schema-smoke-test.js` | v4 note/dossier/atom 的解析与类型守卫 |
| `evidence-extractor-smoke-test.js` | mock LLM 返回 quote；逐字校验；坏 atom 丢弃 |
| `concept-aligner-smoke-test.js` | 别名合并、核心选择、先修闭包、N 公式 |
| `dossier-writer-smoke-test.js` | 槽位完整性、thin dossier、repair |
| `validator-smoke-test.js` | 每个 hard gate 的通过/失败用例；反 gaming |
| `render-adapter-smoke-test.js` | v4 → legacy sections；空 section 过滤；PDF 数据 |
| `orchestrator-v4-smoke-test.js` | 状态机、checkpoint、预算、partial、cancel |
| `golden-note-smoke-test.js` | 用真实样本 fixture 生成稳定结构（不比对全文，只比对关键字段） |

测试原则：

- 不依赖真实 API；用 `MockLLM` 返回固定 JSON。
- 不依赖运行中的 app；直接调用模块。
- 每个 gate 至少一个负例；每个 repair 至少一个用例。
- 加一个「v3 笔记仍能渲染」的回归测试，防止 legacy 投影破坏旧数据。

---

## 8. UI / PDF 呈现

> 本章是前端交互规格，不是视觉稿。目标：6～10 份概念档案在 1200px 桌面和 360px 移动端都可读、可展开、可自测、可导出；所有交互都有键盘与无障碍路径。

### 8.1 研究依据与设计决策

这一版 UI 不是凭感觉排的。下表把外部研究与规范转成具体取舍；引用日期为 2026-11-21。

| 依据 | 关键结论 | 本方案采用 | 边界 / 不采用 |
|---|---|---|---|
| [NN/g: Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/) | 初始只展示少量最重要内容，把低频/高级内容放进下一层；必须让用户明显知道如何进入下一层 | 概念卡默认只显示 `oneLine`、`why`、第一道自测；机制/例子/对比/证据放在展开层 | 折叠只隐藏“解释”，不隐藏 partial、confidence、gaps 这类信任信号 |
| [W3C WAI-ARIA APG: Accordion](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/) | 标题按钮控制面板；Enter/Space 展开收起；按钮要 `aria-expanded` / `aria-controls`；标题放 heading 内 | 概念卡用真正的 button + heading；支持键盘与屏幕阅读器 | 不把整张卡做成可点击 div；不用纯图标按钮 |
| [NN/g: Accordions for Complex Content](https://www.nngroup.com/articles/accordions-complex-content/) | 折叠能减少滚动、充当 mini-IA，但会增加点击成本、隐藏内容、降低发现性；用户要读大部分内容或跨条比较时不该折叠 | 只有 6～10 个核心概念，数量可控；默认展开第一张；提供“展开全部”和概念目录 | 不做 54 张卡的长手风琴；不把“需要比较”的内容全部藏在折叠层 |
| [Anki Manual: Studying](https://docs.ankiweb.net/manual/studying) | 先显示问题，Space/Enter 显示答案；四个答案按钮 Again / Hard / Good / Easy；数字键 1～4 可直接选 | 复习模式严格分成“问题 → 显示答案 → 1～4 自评”两步；按钮带文字标签和数字键 | 不把“显示答案”和“评分”合成一个动作；不自动替用户评分 |
| [Material Design 2: Banners](https://m2.material.io/components/banners) | Banner 位于顶部、top app bar 下方；持久、非模态；同一时间只显示一个；文字按钮，最多两个 action | partial 用顶部持久 banner；一个主 action“补充这一节” + 一个文字链接“查看缺口” | 不用 toast 承载 partial；不自动消失；不堆多个 banner |
| [NN/g: Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) | 提示靠近错误来源；醒目且不只靠颜色；按严重程度选 banner/toast/modal；文案具体、可操作、不责备 | 缺口在卡片内联显示；banner 写清“缺什么、影响什么、下一步做什么” | 不写“生成失败/降级”这类内部术语；不让用户自己猜哪里缺 |
| [WCAG 2.2 SC 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) | 指针目标至少 24×24 CSS px；增强级建议 44×44 | 主要按钮高度 44px；自评按钮 44px；图标按钮加透明命中区 | 不把 1～4 自评做成四个小色块；不靠间距豁免来省空间 |
| [MDN: break-inside](https://developer.mozilla.org/en-US/docs/Web/CSS/break-inside) / [break-before](https://developer.mozilla.org/en-US/docs/Web/CSS/break-before) | `break-inside: avoid` 防止卡片/代码块被拆开；`break-before: page` 强制章节从新页开始；强制断点优先 | PDF 用 `break-before: page` 分章、`break-inside: avoid` 保卡片/代码/表格 | 不用“缩小字号硬塞”解决分页；不让标题落在页底 |

**一句话结论**：折叠是为了让 9 份档案不吓人，不是为了把内容藏起来；复习是为了让用户先回忆再判断，不是为了多点两下；partial 必须一直可见，不能伪装成完整笔记。

### 8.2 阅读态：页面结构与响应式

#### 桌面（≥ 1024px）

```text
┌──────────────────────────────────────────────────────────────┐
│ 课后笔记 · 模式匹配、函数对象与名称查找                       │
│ 一句话：……                                                    │
│ 核心概念 9 · 证据利用 87% · 2 个待补充        [开始复习] [导出] │
├──────────────────────────────────────────────────────────────┤
│ ⚠ 这节笔记还不完整：2 个概念证据不足        [查看缺口] [补充] │
├──────────────────────────────────────────────────────────────┤
│ 本课故事线（3 段）                                            │
│ 心智地图：① 模式绑定 → ② 函数对象 → ③ 名称查找              │
├───────────────────────────────────────┬──────────────────────┤
│ 核心概念 1  as 与捕获变量 / 命名常量   │ 概念目录             │
│   一句话 / 为什么 / 第一道自测         │ 01 as …              │
│   [展开机制与例子]                     │ 02 函数对象 …        │
│                                        │ 03 名称查找 …        │
│ 核心概念 2 …                           │ …                    │
│                                        │ [展开全部]           │
├───────────────────────────────────────┴──────────────────────┤
│ 还需要知道（supporting，默认折叠）                            │
│ 仍未解决（open questions）                                    │
│ 本节学习画像（强项 / 误区 / 下一步）                          │
└──────────────────────────────────────────────────────────────┘
```

- 页面最大宽度 1200px；正文列 720～780px；右侧目录 220px。正文不要拉满整屏，长行会显著降低阅读效率。
- 目录是“概念级”的，不列每个小节；点击滚动到对应卡片并展开。
- 目录在桌面 `position: sticky; top: 24px`；移动端收成顶部横向 chip 或底部“目录”按钮。
- 首屏必须出现：标题、`oneLine`、3 个指标、`开始复习`、`导出 PDF`、partial banner（如果有）。不要把“开始复习”放在页面最底部。

#### 移动端（360～640px）

- 单列；正文左右 16px；卡片之间 12px。
- 顶部只保留标题 + 一句话 + 两个按钮；指标折成一行小字。
- 目录改为底部抽屉；概念卡仍可折叠，但默认只展开第一张。
- 复习模式使用底部固定操作栏；按钮高度 ≥44px，考虑 `env(safe-area-inset-bottom)`。
- 不出现横向滚动；代码块在卡片内横向滚动，不撑破页面。

#### 阅读态 vs 复习态

- **阅读态**：可滚动、可跳转、可展开、可回看来源；目标是“看懂”。
- **复习态**：全屏专注，隐藏侧栏和目录；目标是“先回忆，再判断”。
- 两个态共享 `LessonNoteV4` 数据，但不共享滚动位置；退出复习回到原卡片锚点。

### 8.3 概念卡：折叠、展开与对比

#### 默认状态

- 第 1 张核心概念默认展开，作为“这张卡长什么样”的示例；其余折叠。
- 折叠时显示：序号、标题、`oneLine`、confidence 徽标、证据条数、partial/gap 徽标。
- 折叠时**不隐藏**：partial、gap、confidence。用户可以不知道机制，但必须知道“这张卡可不可信、缺什么”。
- 展开按钮文案用“展开机制与例子 / 收起”，不要只放一个 `+`。

#### 展开状态

按固定顺序显示，避免每张卡结构不同：

1. `why`：为什么重要 / 解决什么问题。
2. `mechanism`：编号步骤；每步可点到 evidence。
3. `workedExample`：代码 + 输出；代码块不超过 20 行。
4. `contrast`：2 列对比表；最多 3 组。
5. `misconception`：学习者原话（逐字）+ 纠正。
6. `learnerVoice`：1～3 条逐字引用。
7. `textbookAnchor`：页码 + 原文 + 译文。
8. `checks`：1～2 道自测；阅读态可“显示答案”，但不记分。
9. `sources`：messageId + 逐字 quote；点击回到原消息。
10. `gaps`：如果有，放在最底部，和“补充这一节”按钮同一行。

#### 交互规则

- 允许多张同时展开；不做“一次只能开一张”的强制手风琴。学习时经常需要对照两个概念。
- 提供“展开全部 / 收起全部”；展开全部只展开核心概念，不展开 supporting。
- 展开状态按 `noteId + conceptId` 记忆，写入 `localStorage`；刷新、从复习返回后保持。
- 支持深链 `#concept-<conceptId>`；打开时自动展开并滚动到该卡。
- 动画 150～200ms；`prefers-reduced-motion` 下直接切换。
- 移动端点击整个 header 可切换，但 header 内不能嵌套其他按钮；来源链接放在展开区。

#### 对比模式（P2，可选）

如果用户需要比较两个易混概念（例如 `append` vs `=`、`case RED:` vs `case Color.RED:`），提供“对比”动作：选中 2 张卡 → 底部/侧边抽屉并排显示 `oneLine / mechanism / contrast / workedExample`。这解决 NN/g 指出的“手风琴不利于跨条比较”的问题，但不把对比做成默认视图。

#### 打印

`@media print` 下强制展开所有核心概念，隐藏“展开/收起”和目录；分页规则见 8.8。

### 8.4 概念卡解剖

| 区域 | 默认折叠 | 展开后 | 数据字段 | 视觉要点 |
|---|---|---|---|---|
| Header | 显示 | 显示 | `title` / `oneLine` / `confidence` | 序号用弱色；标题 17～19px；confidence 用“高/中/低”文字 + 点，不只颜色 |
| 一句话 | 显示 | 显示 | `oneLine` | 1～2 行；不要加“定义：”这种冗余前缀 |
| 为什么 | 显示 | 显示 | `why` | 2～3 行；用“因为…所以…”而不是空泛重要性 |
| 机制 | 隐藏（只给“展开”） | 显示 | `mechanism.steps[]` | 编号步骤；每步右侧一个 evidence 小圆点 |
| 例子 | 隐藏 | 显示 | `workedExample` | 代码 + 输出分块；代码块带语言标签；不超过 20 行 |
| 易混 | 隐藏 | 显示 | `contrast[]` | 2 列表格；左“它”右“不是它”；给判断句 |
| 误区 | 隐藏 | 显示 | `misconception` | 学习者原话用引号；纠正用“实际是…”开头 |
| 你当时 | 隐藏 | 显示 | `learnerVoice[]` | 逐字引用 + messageId；不要改写成“学生认为” |
| 教材 | 隐藏 | 显示 | `textbookAnchor` | 页码 + 原文 + 译文；原文用等宽/引文样式 |
| 自测 | 只显示第一题题干 | 显示答案与 rubric | `checks[]` | 题干可点“显示答案”；不在这里记 1～4 |
| 证据 | 隐藏 | 显示 | `sources[]` | 每条：`m00012 · 伙伴` + quote 截断 2 行；点击回消息 |
| 缺口 | **始终显示** | 始终显示 | `gaps[]` | 黄色内联条 + “补充这一节”；不藏在折叠层 |

> 设计原则：**解释可以折叠，状态不能折叠。** 用户可以不看机制，但不能不知道这张卡只有 0.62 confidence、缺了例子。

### 8.5 复习模式：先回忆，再自评

#### 入口与设置

- 笔记页主按钮“开始复习”；点击后出现轻量设置层，不直接跳题。
- 范围：`本课全部`（默认）/ `薄弱概念`（confidence 低或有误区）/ `仅未掌握`（上次自评 ≤2）。
- 顺序：概念顺序（默认）/ 随机；题量显示“18 题 · 约 8 分钟”。
- 开始后进入全屏复习态；退出要确认“进度会保留，下次继续”。

#### 单题流程

```text
[进度 3 / 18]  as 与捕获变量              [退出]
┌──────────────────────────────────────────┐
│ 概念：as 与捕获变量 / 命名常量            │
│ 类型：apply                              │
│                                          │
│ 不看笔记，写出下面这段代码中 p2、x2、y2   │
│ 各自绑定什么：                            │
│ case (Point(x1,y1), Point(x2,y2) as p2): │
│                                          │
│              [显示答案]                   │
└──────────────────────────────────────────┘
```

- 第一阶段只显示题干；可以给一个“提示”链接，但提示会记录为“使用提示”。
- 点击“显示答案”后，答案区从下方展开；焦点移到答案标题，屏幕阅读器播报“答案已显示”。
- 答案区显示：标准答案、rubric、常见错误、来源链接。
- **评分只在答案显示后出现**；未显示答案时，1～4 按钮禁用。

#### 1～4 自评

| 键 | 标签 | 含义 | 默认下次复习 |
|---|---|---|---|
| 1 | 忘记了 | 完全没想起来，或答错 | 10 分钟后 / 本轮再来一次 |
| 2 | 很吃力 | 想起来了，但讲不清、要靠提示 | 明天 |
| 3 | 基本掌握 | 能复述要点，例子基本正确 | 3 天后 |
| 4 | 能讲清楚 | 能解释机制并迁移到新例子 | 7 天后 |

- 四个按钮必须同时有：数字、文字标签、颜色/图标。颜色不是唯一信号。
- 选择后显示“下次复习：明天”，再出现“下一题”；**不自动跳题**，避免误触后无法改。
- 键盘：`Space/Enter` 显示答案，`1～4` 选择，`Enter` 下一题，`Esc` 退出确认。
- 自评只用于安排复习，不作为成绩；系统另记“是否看答案、是否用提示、用时”。自评可能被高估，这是已知偏差，不能拿它当唯一掌握证据。
- 答错/自评 1～2 的题自动进“今天再看一次”队列；结束页可一键重练。
- 题目答错时提供“回到档案”链接，滚动到对应概念并展开；不要直接替用户讲一遍。

#### 结束页

- 本轮题数、自评分布、薄弱概念 top 3、下次复习时间。
- “再练薄弱项”“回到笔记”“导出错题”。
- 不显示“正确率”这种会鼓励猜答案的单一分数；显示“能讲清楚的比例”和“需要再看的卡片”。

#### 状态与持久化

- 会话状态：`stage = setup | question | answer | rated | summary`，`index`、`results[]`。
- 中途退出保存到 `localStorage`（按 `noteId + noteHash`）；刷新可恢复。
- 换设备不保证同步；P2 再接服务端复习记录。
- 复习记录不写回笔记 JSON，避免把“学习行为”混进“内容”。

#### 无障碍

- 题目区用 `fieldset/legend` 或 `role=group` + `aria-labelledby`；答案区 `aria-live="polite"`。
- 自评用 `radiogroup` 语义或一组 `aria-pressed` 按钮；选择后播报“已选择：基本掌握，下次复习 3 天后”。
- 焦点顺序：题干 → 显示答案 → 答案 → 1～4 → 下一题；不要抢焦点。
- 移动端底部操作栏不遮挡内容；按钮 44px 高，间距 ≥8px。

### 8.6 Partial 状态与「补充这一节」

#### 顶部 banner

位置：header 下方、故事线上方；滚动时固定（sticky）或随内容滚动二选一，建议桌面 sticky、移动端随内容滚动，避免占掉太多首屏。

```text
⚠ 这节笔记还不完整
   2 个核心概念缺少课堂证据：as 的机制、默认参数的例子。
   已保留现有内容，并标记为“待补充”。     [查看缺口]  [补充这一节]
```

- 语气是“信息 + 下一步”，不是“系统错误”；不用红色，不用“降级/degraded”。
- 只保留一个主按钮“补充这一节”和一个文字链接“查看缺口”；符合 Material banner 的“最多两个 action”。
- 不自动消失；用户不处理就一直在。可以“收起为一行”，但收起后仍显示黄色圆点和“2 个待补充”。
- 同一时间只显示一个 banner；如果同时有“生成中”和“partial”，生成中优先，完成后回到 partial banner。

#### 卡片内联缺口

- 每张有 `gaps` 的卡，在 header 下方显示一行：`缺少：机制 / 例子`。
- 展开后在底部显示 `gaps` 详情 + `[补充这一节]`。
- 折叠时这行也要可见；不能因为折叠就看不到缺口。
- 缺口文案用具体槽位名，不用“内容不足”这种空话。

#### 补充流程

```text
idle → retrying → ready（卡片原位替换）
                ↘ partial（仍有缺口，更新 banner）
                ↘ failed（保留旧内容，显示错误与重试）
```

- 点击“补充这一节”只重跑该 `conceptId` 的 dossier + composition + validation，不重跑整篇。
- 进行中：按钮变成“正在补充…”，禁用；卡片顶部显示细进度条；旧内容保持可读，不 skeleton 整卡。
- 成功：卡片原位替换，banner 计数减一；如果全部补齐，banner 变成绿色“已补齐”并 3 秒后淡出。
- 仍 partial：显示“还差：例子”，按钮保留；不要假装成功。
- 失败：卡片内联错误：“补充失败：模型返回超时。已保留原内容。[重试]”；同时提供“查看详情”。
- 整篇重新生成放在 overflow 菜单，标注“会重新生成全部 9 个概念，约 5～6 分钟”，需要确认。
- 补充请求走 `POST /api/concept-summary` 的 `retryConcept` action；返回 `JobView` + 更新后的 `summary`。前端用 `conceptId` 做乐观 pending map，不做整页刷新。

#### 文案与可访问性

- 文案模板：
  - `这节笔记还不完整：{n} 个概念缺少课堂证据。`
  - `缺少：{slotNames}。已保留现有内容。`
  - `补充这一节` / `正在补充…` / `补充失败，重试`
- banner `role="region"` + `aria-label="笔记完整性提示"`；计数变化用 `aria-live="polite"` 播报。
- 不用 toast 承载“补充成功/失败”；toast 可以用于“已复制链接”这类轻量反馈。
- 缺口状态不依赖颜色：有图标 + 文字 + 计数。

### 8.7 视觉、文案与可访问性

#### 视觉层级

- 页面背景用现有 `var(--surface)` / `var(--surface-raised)`；卡片 `var(--surface-raised)`，边框 `var(--border)`；不引入新主题。
- 概念卡圆角 12px，内边距 20～24px；卡片之间 12～16px；不要用重阴影，靠边框和留白分层。
- 正文 15～16px / 行高 1.7；`oneLine` 17～18px / 600；标题 20～24px；辅助文字 12～13px。
- 颜色语义：confidence 高=绿、中=琥珀、低=红；gap=琥珀；失败=红；但都必须带文字/图标。
- 代码块：等宽 13px，行高 1.55，浅色背景；长行横向滚动；不要自动换行破坏代码。
- 对比表：两列，列宽 50/50；移动端改为上下两组，不横向滚动。

#### 按钮与焦点

- 主按钮：填充色，44px 高；次按钮：描边；文字按钮：用于“查看缺口/回到档案”。
- 所有按钮 `:focus-visible` 2px 外圈，offset 2px；不要移除 outline。
- 禁用状态保留可读对比度；loading 用文字 + spinner，不只 spinner。
- 图标按钮必须有 `aria-label`；命中区 ≥44×44。

#### 文案

- 用“你”而不是“学习者”；用“这一节”而不是“该 dossier”。
- 不写内部术语：`partial`、`degraded`、`gate`、`atom`、`dossier` 都不出现在 UI。
- 不用“智能生成”“AI 为你总结”这类空话；直接说“这节讲了什么、缺什么、怎么练”。
- 所有新文案走 i18n，建议 key 前缀 `concept.review.v4.*`；中文/英文同时补齐，不硬编码。

#### 动效与性能

- 展开/收起 150～200ms ease-out；banner 出现 120ms；`prefers-reduced-motion` 下 0ms。
- 首屏只渲染折叠卡；展开时才渲染 markdown/KaTeX/代码高亮；9 张卡不需要虚拟列表。
- 图片/公式懒加载；代码高亮按需；避免展开一张卡时整页重排。

### 8.8 PDF 导出与分页

#### 目标

- A4，适合打印和 iPad 阅读；不靠缩小字号塞内容。
- 卡片、代码块、对比表不被拦腰截断；标题不落在页底。
- 有页码、有笔记标题、有 partial 提示；答案与题目分开。
- 旧 v3 笔记仍走旧模板；v4 用新模板，共用数据 adapter，避免两套内容。

#### 文档结构

```text
第 1 页：封面
  - 课程标题 / 伙伴 / 日期 / 教材页码
  - 一句话总结
  - 核心概念数、证据利用、待补充数
  - 如果 partial：黄色提示“2 个概念待补充”

第 2 页：课程概览
  - 故事线（3 段）
  - 概念地图（文字版，不做复杂 SVG）
  - 概念目录（只列标题，不标页码，避免二次排版）

第 3 页起：核心概念档案
  - 每个核心概念从新页开始
  - 顺序：一句话 → 为什么 → 机制 → 例子 → 易混 → 误区 → 你当时 → 教材 → 自测 → 来源
  - 超出 1 页的档案允许续页，但标题+一句话+为什么必须同页

之后：supporting / open questions / 学习画像
最后：复习题（题目页）→ 答案页（break-before: page）
```

#### CSS 规则

```css
@page {
  size: A4;
  margin: 16mm 14mm 18mm;
}

.pd-section--concepts,
.pd-section--review,
.pd-section--answers {
  break-before: page;
}

.pd-concept {
  break-inside: avoid;      /* 短档案整卡不拆 */
}

.pd-concept__header,
.pd-code,
.pd-compare,
.pd-check,
.pd-source-list {
  break-inside: avoid;
}

.pd-section__title,
.pd-concept__title,
.pd-subhead {
  break-after: avoid;       /* 标题不落页底 */
}

.pd-prose p {
  orphans: 3;
  widows: 3;
}
```

- 长档案超过 1 页时，不能整卡 `avoid` 导致大块空白；用 `break-inside: auto` 的容器 + 内部块 `avoid`。实现上用“卡片外壳允许分页，header/代码/表格不允许分页”。
- 代码块超过 20 行时，按逻辑行拆分，续页顶部加“（续）”；不要截断。
- 表格过宽时改成两列纵向对照，不横向缩放。
- 打印时强制展开所有概念，隐藏目录/按钮/折叠控件。

#### Electron `printToPDF`

现有 `main.js` 使用 A4、四边 0 margin。v4 导出建议：

```js
await win.webContents.printToPDF({
  printBackground: true,
  preferCSSPageSize: true,       // 让 @page 的 A4/margin 生效
  displayHeaderFooter: true,
  headerTemplate: `<div style="font-size:8px;width:100%;padding:0 14mm;color:#9ca3af;">
    <span class="title"></span>
  </div>`,
  footerTemplate: `<div style="font-size:8px;width:100%;padding:0 14mm;color:#9ca3af;
    display:flex;justify-content:space-between;">
    <span>${noteTitle}</span>
    <span><span class="pageNumber"></span> / <span class="totalPages"></span></span>
  </div>`,
  margins: { top: 0, bottom: 0, left: 0, right: 0 }
});
```

- 不要在 CSS 和 `printToPDF` 里同时设两套 margin；以 `@page` 为准，`margins` 归零。
- 页眉只放短标题，页脚放“标题 + 页码”；不要把长 URL 放页脚。
- `partial` 笔记在封面和页脚都标注“部分内容待补充”，不能静默导出完整样子。
- 导出文件名：`课后笔记-<lessonTitle>-<YYYYMMDD>.pdf`；非法字符替换，长度截断。
- 导出前可选“包含答案 / 包含来源”复选框；默认都包含。

#### PDF 验收

- 用 3 个样本（短/中/长）各导出一次，逐页检查：
  - 没有卡片被拦腰截断；
  - 没有标题单独留在页底；
  - 没有空白页；
  - 代码块字符完整、没有横向溢出；
  - 页码从 1 到 N 连续；
  - partial 提示出现在封面/页脚；
  - 答案页不与题目同页。
- 现有模板已经有 `.cs-concept { break-inside: avoid; }`、`.cs-section-label { break-after: avoid; }`，可作为 v3 基线；v4 新模板用 `pd-*` 类名，避免污染旧样式。

### 8.9 组件、状态与关键代码指导

#### 组件树

```text
PostClassNotePage
  NoteHeader
  PartialBanner
  NoteOutline
  Storyline
  ConceptList
    ConceptCard
      ConceptHeader
      DossierSection (why / mechanism / example / contrast / misconception / voice / textbook / checks)
      SourceList
      GapRow
  SupportingSection
  OpenQuestions
  LearnerProfile
  ReviewLauncher
ReviewSession
  ReviewSetup
  ReviewQuestion
  ReviewAnswer
  RatingBar
  ReviewSummary
PdfExportDialog
```

#### 关键组件契约

```js
// ConceptCard
// props: dossier, defaultOpen, open, onToggle, onRetry, retryState
// retryState: "idle" | "retrying" | "failed" | "ready"

// PartialBanner
// props: gaps, onOpenGapList, onRetryFirst, collapsed

// ReviewSession
// props: items, noteId, onExit, onRate
// internal state: stage, index, results, startedAt

// RatingBar
// props: value, onChange, disabled, nextDueLabel
```

#### Hooks / 状态

```js
useNote(conversationId)
// -> { status: "loading"|"ready"|"partial"|"failed", note, error, refresh }

useConceptExpansion(noteId)
// -> { isOpen(conceptId), toggle(conceptId), expandAll(), collapseAll() }
// localStorage key: `post-class-note:${noteId}:expanded`

useReviewSession(noteId, items)
// -> { stage, index, current, reveal(), rate(1..4), next(), exit(), summary }
// localStorage key: `post-class-note:${noteId}:review`

useRetryConcept()
// -> { retry(conceptId), stateByConcept }
// POST /api/concept-summary { action:"retryConcept", conversationId, conceptId, schemaVersion:4 }
```

- 展开/复习状态是**视图状态**，不要写回 `LessonNoteV4`；笔记内容保持不可变。
- `retryConcept` 成功后只替换 `note.concepts[conceptId]` 和 `note.gaps`，不要整页 refetch。
- `noteHash` 用 `provenance.sourceHash + generatedAt`；笔记重新生成后，旧展开/复习状态自动失效。
- 兼容：`schemaVersion:3` 走旧 renderer；`schemaVersion:4` 且 `note` 存在走新 UI；`note` 缺失回退 `sections`。旧客户端只读 `sections` 时不报错。
- 安全：所有 `quote`、`oneLine`、`body` 通过现有 markdown 渲染管线；禁止把模型输出直接塞进 `innerHTML`。来源链接只允许内部消息锚点，不允许 `javascript:`。
- 性能：折叠时不渲染 KaTeX/代码高亮；展开时按卡渲染；`React.memo` 按 `conceptId + updatedAt` 缓存。

#### 事件与埋点

- `note_view`：`{conversationId, conceptCount, partial, durationMs}`
- `concept_expand`：`{conceptId, source:"user"|"deep_link"|"review_return"}`
- `review_start` / `review_reveal` / `review_rate` / `review_complete`
- `partial_retry_start` / `partial_retry_success` / `partial_retry_fail`
- `pdf_export`：`{partial, includeAnswers, pages?}`
- 不记录 quote/正文；只记 id、计数、耗时、状态。

### 8.10 UI 验收标准

| 检查项 | 通过标准 |
|---|---|
| 首屏 | 1 秒内出现标题、一句话、开始复习、导出；无布局抖动 |
| 折叠 | 第一张默认展开；其余折叠；`aria-expanded`/`aria-controls` 正确；Enter/Space 可切换 |
| 信任信号 | partial、confidence、gaps 在折叠状态仍可见；不靠颜色单独表达 |
| 复习流程 | 未显示答案时 1～4 禁用；必须“显示答案 → 自评 → 下一题”；键盘可完成 |
| 自评按钮 | 44px 高；文字 + 数字 + 颜色；选择后显示下次复习时间；可修改 |
| partial banner | 持久、非模态、最多两个 action；文案说明缺什么；不自动消失 |
| 补充 | 只重跑单个概念；旧内容不消失；成功原位替换；失败可重试；不整页刷新 |
| PDF | 无卡片跨页、无孤立标题、无空白页；页码连续；partial 有提示；答案分开 |
| 移动端 | 360px 无横向滚动；按钮 ≥44px；底部操作栏不遮内容 |
| 无障碍 | 全键盘可达；焦点可见；屏幕阅读器播报展开/答案/评分；reduced motion 生效 |
| 安全 | 不输出 live HTML；来源链接只允许内部锚点；无 `javascript:` |

量化目标（P1 内测后校准）：

- 首屏到首次展开 ≤ 15 秒（中位数）；如果用户 30 秒内没有展开任何卡，说明折叠层没有吸引力。
- 复习完成率 ≥ 60%；自评分布中 3～4 占 50～75%（过低说明太难，过高说明自评虚高）。
- partial 笔记的“补充这一节”点击率 ≥ 40%；补充成功率 ≥ 90%。
- PDF 导出成功率 ≥ 99%；导出后 7 天内再次打开笔记的比例作为辅助指标。

---

## 9. 迁移与灰度

### 9.1 阶段

| 阶段 | 范围 | 产出 | 退出标准 |
|---|---|---|---|
| P0 影子 | v4 后台生成到 `.shadow/`，不替换正式笔记 | 50 篇对照样本；gate 报表 | 人工评审 ≥4/5 的样本 ≥60%；quote fidelity 100%；无 P0 崩溃 |
| P1 内测 | 打开 v4 新 UI，team 可用；正式笔记仍可回退 v3 | 内测反馈；性能/成本数据 | 连续 2 周无 P1 故障；partial 比例 <20%；p95 <8 min |
| P2 默认 | `version:4` 默认；v3 作为 fallback | 全量笔记 | 用户「愿意用于复习」≥80%；成本 ≤2.2×；无数据损坏 |
| P3 课程级 | course notebook + 间隔复习调度 | 课程地图 / 复习队列 | 跨课概念对齐 ≥85%；复习留存提升 |

### 9.2 数据迁移

- 旧笔记不强制重写；列表页显示 `v3` 标记。
- 用户打开旧笔记时，可按需「升级为 2.0」；升级是新建 job，不覆盖旧文件（保留 `.v3.bak`）。
- 新笔记写入同一路径，`schemaVersion:4`；旧客户端按字段回退。
- 不在启动时批量回填；避免一次性成本与失败面。

### 9.3 回滚

- 配置回滚：`postClassNotes.version` 改回 3。
- 数据回滚：保留 v3 文件副本；v4 文件不删除，只忽略。
- 代码回滚：v4 目录独立；路由 feature flag 关闭即可，不需要 revert 编译产物。
- 若 v4 生成失败：自动回退 v3（可配置），但 UI 必须提示「本次使用旧版笔记」。

---

## 10. 验收标准

### 10.1 Golden set

至少 12 节课：

- 4 节短课（<15 回合）；
- 4 节中等（15～40 回合）；
- 4 节长课（>40 回合）；
- 其中 2 节英文、2 节代码密集、2 节非代码（人文/理论）；
- 包含本节课 `tdiXvGl4lp73neZtWz01B` 作为回归样本。

每节课人工标注：

- 3～5 个「必须出现」的核心概念；
- 每个核心概念的 1～2 条关键证据；
- 1～2 个真实学习者误区；
- 1～2 个教材锚点。

### 10.2 人工评分

5 分制，至少 2 名评审：

| 维度 | 1 分 | 3 分 | 5 分 |
|---|---|---|---|
| 忠实性 | 有明显编造 | 基本忠实，少量泛化 | 每条都能回到证据 |
| 解释深度 | 只有定义 | 有机制但缺例子 | 机制 + 例子 + 对比 + 误区 |
| 结构 | 主题清单 | 有分组 | 有先修关系和心智地图 |
| 复习可用 | 看完仍不会 | 能回忆起部分 | 能自测、能讲出来 |
| 语言 | 生硬/模板化 | 可读 | 像一位懂学生的老师写的 |
| 缺口诚实 | 假装完整 | 少量标注 | 每个缺口都明示 |

目标：均值 ≥4.0；「愿意用于复习」≥80%。

### 10.3 量化指标

| 指标 | 目标 |
|---|---:|
| `coreConceptCoverage` | 1.0 |
| `keyEvidenceUtilization`（salience ≥4） | ≥0.85 |
| `quoteFidelity` | 1.0 |
| `explanationCoverage`（新 predicate） | ≥0.85 |
| 核心档案正文中位数 | 250～500 字 |
| `duplicateConceptRate` | ≤0.08 |
| `reviewItemValidity` | ≥0.9 |
| `unsupportedClaimRate` | ≤0.05 |
| `partial` 比例 | <20%（标准模式） |
| 标准模式 p95 时延 | ≤8 min |
| 标准模式成本 | ≤2.2× v3 |
| v3 笔记渲染回归 | 100% 通过 |

### 10.4 验收清单

- [ ] `node --check` 通过所有新增/修改文件。
- [ ] v4 smoke tests 全绿；v3 回归测试全绿。
- [ ] 真实样本 `tdiXvGl4lp73neZtWz01B` 生成结果：核心概念 6～10 个；`as` 档案包含机制、例子、对比、学习者原话、教材页、自测题。
- [ ] 旧笔记打开、旧 PDF 导出、列表页均正常。
- [ ] `partial` 笔记 UI 明示缺口；点击「补充」只重跑单个概念。
- [ ] 概念卡键盘可展开/收起；`aria-expanded` 正确；折叠时 partial/confidence 仍可见。
- [ ] 复习模式必须先显示答案再出现 1～4 自评；键盘可完成；自评后显示下次复习时间。
- [ ] partial banner 持久、非模态；补充失败保留旧内容并可重试。
- [ ] PDF 无卡片跨页、无孤立标题、无空白页；页码连续；partial 有提示。
- [ ] 360px 宽无横向滚动；主要按钮 ≥44px；颜色不是唯一状态信号。
- [ ] trace 不含正文；日志无 API key / 学习者隐私。
- [ ] 成本与耗时在预算内；失败可续跑。
- [ ] 回滚开关验证：`version:3` 立即恢复旧行为。

---

## 11. 风险与开放问题

### 11.1 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 模型在 dossier 里编造例子 | 笔记不可信 | 代码/例子必须来自证据；`workedExample` 逐字校验；无证据置 null |
| 概念对齐错误 | 核心概念选偏 | 确定性优先；LLM 只做 1 次 adjudication；保留 `reason` 可审计 |
| per-concept 调用成本上升 | 用户不愿用 | fast/standard/deep 三档；缓存；只对核心概念调用 |
| 档案太长，UI 难读 | 复习体验差 | 卡片默认折叠（§8.3）；只显示 oneLine/why/首题；partial/confidence/gaps 不折叠 |
| 旧数据/旧客户端不兼容 | 升级风险 | `schemaVersion` 分支；legacy adapter；不删旧字段 |
| 复习调度复杂 | 排期不准/体验差 | P1 先本地模拟 1～4 间隔（§8.5）；P2 接服务端复习记录；不做伪精确算法 |
| 评估主观 | 无法判断好坏 | golden set + 双人评分 + 量化 gate 双轨 |

### 11.2 开放问题

1. 笔记是否允许用户编辑/批注？如果允许，编辑后的内容是否参与复习调度？
2. 没有教材的纯对话课，`textbookAnchor` 置空后，`why` / `mechanism` 的证据门槛是否要调整？
3. 多语言课堂（中英混排）如何选择 `oneLine` 语言？按 UI 语言还是课堂主体语言？
4. 复习项是写入现有 `flashcards/`，还是新建 `review/`？需要先确认 flashcards 的 schema 与调度能力。
5. 是否需要在笔记里保留完整对话引用（可点击回原消息）？会增加 UI 复杂度，但对信任很关键。
6. 课程级 notebook 的 `mastered` 判定由谁做：自评、复习正确率，还是教师模型？
7. 是否允许「重新生成整篇」？建议只允许 per-concept retry + 全篇 regenerate（高成本，需确认）。

---

## 12. 附录

### A. `EvidenceAtom` schema（简版）

```json
{
  "type": "object",
  "required": ["atomId", "type", "quote", "messageId", "speaker", "salience"],
  "properties": {
    "atomId": { "type": "string" },
    "type": { "enum": ["definition", "mechanism", "example", "code", "analogy", "contrast", "misconception", "correction", "learner_question", "learner_explanation", "open_question", "textbook_quote"] },
    "conceptHints": { "type": "array", "items": { "type": "string" } },
    "quote": { "type": "string", "maxLength": 400 },
    "paraphrase": { "type": "string" },
    "messageId": { "type": "string" },
    "speaker": { "enum": ["tutor", "learner", "textbook"] },
    "page": { "type": ["integer", "null"] },
    "turnIndex": { "type": "integer" },
    "salience": { "type": "integer", "minimum": 1, "maximum": 5 },
    "confidence": { "type": "number", "minimum": 0, "maximum": 1 }
  }
}
```

### B. `ConceptDossier` schema（简版）

```json
{
  "type": "object",
  "required": ["conceptId", "title", "oneLine", "why", "checks", "sources", "confidence"],
  "properties": {
    "conceptId": { "type": "string" },
    "title": { "type": "string" },
    "aliases": { "type": "array", "items": { "type": "string" } },
    "oneLine": { "type": "string" },
    "why": { "type": "string" },
    "mechanism": {
      "type": ["object", "null"],
      "properties": {
        "summary": { "type": "string" },
        "steps": { "type": "array", "items": { "type": "object", "properties": { "text": { "type": "string" }, "evidenceIds": { "type": "array", "items": { "type": "string" } } } } },
        "conditions": { "type": "array", "items": { "type": "string" } }
      }
    },
    "workedExample": { "type": ["object", "null"] },
    "contrast": { "type": "array" },
    "misconception": { "type": ["object", "null"] },
    "learnerVoice": { "type": "array" },
    "textbookAnchor": { "type": ["object", "null"] },
    "checks": { "type": "array", "minItems": 1 },
    "sources": { "type": "array", "minItems": 1 },
    "gaps": { "type": "array", "items": { "type": "string" } },
    "confidence": { "type": "number" }
  }
}
```

### C. Prompt 骨架

**Evidence extractor（system）**

```text
你是课堂证据提取器。只提取课堂中实际出现的定义、机制、例子、代码、类比、
对比、误区、纠正、学习者提问/解释、未决问题和教材引文。
quote 必须逐字复制原消息，不得改写；messageId 必须来自输入编号。
每条 atom 只做一件事；不要合并主题；不要写概括；不要提取寒暄/错误提示。
没有把握的内容不要写；salience 按 1-5 标注。
只输出 JSON：{"atoms":[...]}。
```

**Concept aligner（system）**

```text
你负责把证据原子组织成一份「值得写档案」的概念计划。
优先使用给定的 concept graph / KB 概念 ID 和别名；不要发明新 ID。
核心概念控制在 6-10 个；其余放 supporting 或 deferred。
每个核心概念必须给出：conceptId、title、atomIds、reason、prerequisites。
合并同一概念的不同说法；不要为了覆盖而拆卡。
只输出 JSON。
```

**Dossier writer（system）**

```text
你在为一个核心概念写复习档案，不是课堂摘要。
只使用给出的证据；每个机制步骤/例子/对比/误区都必须能指回 evidenceId。
没有证据的槽位填 null 并写入 gaps；不要用空话填充。
workedExample 必须是课堂/教材真实出现过的代码或例子；不得新写代码。
learnerVoice 逐字引用；contrast 必须点名课堂出现过的相邻概念。
checks 出 1-2 道可自测题，答案要能从档案推出。
只输出 JSON。
```

### D. 样本指标对照

| 指标 | v3 实际 | 2.0 目标 |
|---|---:|---:|
| 核心概念数 | 54（全部） | 9 |
| 单概念正文中位数 | ~26 字 | 250～500 字 |
| `explanationCoverage` | 0.0185 | ≥0.85 |
| `keyEvidenceUtilization` | 未统计 | ≥0.85 |
| `quoteFidelity` | 仅 sourceIndexes | 1.0 |
| 复习题 | 2 | 9～12 |
| 降级产物发布 | 是（`degraded`） | 否（`partial` 明示） |
| 生成耗时 | ~2.5 min | 5～6 min（标准） |

### E. 参考

- ERIC ED658034, *Knowledge Graph of Micro-topics + Learning Pathways*：把微主题知识图谱用于 spaced retrieval、阅读与协作笔记。<https://eric.ed.gov/?id=ED658034>
- PMC10368606, *Using Evidence-Based Learning Strategies to Improve Medical Education*：retrieval practice、spaced repetition、elaborative interrogation、self-explanation、worked examples、desirable difficulties。<https://pmc.ncbi.nlm.nih.gov/articles/PMC10368606/>
- 现有实现：`resources/server/lib/post-class-notes/{orchestrator,quality,partitioner,prompts,schema}.js`；`resources/server/.next/server/app/api/concept-summary/route.js`。
- 现有概念图谱：`resources/server/lib/adaptive/concept-graph-builder.js`；KB 队列：`resources/server/lib/progress/kb-progress.js`。
- 旧方案：`POST_CLASS_NOTES_QUALITY_RELIABILITY_DEVELOPMENT_PLAN.md`（v1.2，可靠性基线，本方案不重复其超时/重试/断点设计）。

### F. 术语

| 术语 | 含义 |
|---|---|
| Evidence Atom | 带逐字引用和 messageId 的最小证据单元 |
| Concept Plan | 核心/支持/延后概念的分层计划 |
| Concept Dossier | 一个核心概念的八槽位复习档案 |
| Hard Gate | 决定 `ready` / `partial` 的硬性质量门禁 |
| Supporting | 不写档案、只留一句话和来源的概念索引 |
| Partial | 可发布但明示缺口的笔记状态 |
| Legacy Sections | 现有 UI/PDF 使用的 8 类 section 结构 |

---

**实施建议**：先做 P0 影子模式，用本样本 + 11 节 golden set 校准 concept selection 和 dossier prompt；不要一上来替换正式路径。等 `quoteFidelity`、`keyEvidenceUtilization`、人工评分稳定后，再开 P1/P2。这样既能验证「少而深」是否真的更适合复习，也不会在成本和质量尚未确定时影响现有用户。
