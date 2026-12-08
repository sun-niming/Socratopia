#!/usr/bin/env node
"use strict";

/**
 * l2-window-smoke-test.js — L2 窗口（每轮真正进上下文的内容）的行为契约。
 *
 * 1) 模型闸门：非 adaptive 家族提示词逐字节不变。
 * 2) L1 内容离场：窗口外的页正文、非 L2 卡片的正文必须从提示词里消失。
 * 3) L2 原文不重复：原文只出现一次，且只在尾部的「## 本轮原文」小节里。
 * 4) 检索只在当前 phase 内：命中另一 phase 的自测题不得被选中。
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const L2 = require(path.join(__dirname, "l2-window.js"));

let checks = 0;
function ok(condition, label) {
  checks += 1;
  assert.ok(condition, "FAIL: " + label);
  console.log("  ok - " + label);
}

const PROMPT = [
  "## 当前教材内容（本节课已读取）",
  "",
  "--- 第 46 页 ---",
  "事件循环阶段顺序：timers、poll、check、close。",
  "",
  "--- 第 47 页 ---",
  "poll 阶段负责检查 I/O 事件。",
  "",
  "--- 第 48 页 ---",
  "check 阶段执行 setImmediate 回调。",
  "",
  "--- 第 49 页 ---",
  "close 阶段关闭句柄。",
  "",
  "### 阶段 1: 事件循环基础",
  "",
  "**[当前教学焦点 / 队列起点]** 目标: 讲清事件循环的阶段顺序",
  "",
  "#### 事件循环阶段顺序",
  "*[本轮可见队列 1/3 · concept_id: 002_事件循环阶段顺序]*",
  "定义: 事件循环按固定阶段推进。",
  "要点:",
  "- timers 阶段先跑",
  "- poll 阶段再跑",
  "自测:",
  "Q: 事件循环的阶段顺序是什么？",
  "A: timers → poll → check → close。",
  "",
  "#### poll 阶段",
  "*[本轮可见队列 2/3 · concept_id: 004_poll_阶段]*",
  "定义: poll 阶段检查 I/O 事件。",
  "自测:",
  "Q: poll 阶段做什么？",
  "A: 检查 I/O 事件。",
  "",
  "### 阶段 2: 事件循环的细节",
  "",
  "**[后续教学队列]**",
  "",
  "#### check 阶段",
  "*[本轮可见队列 3/3 · concept_id: 005_check_阶段与_setimmediate]*",
  "定义: check 阶段执行 setImmediate 回调。",
  "自测:",
  "Q: check 阶段做什么？",
  "A: 执行 setImmediate 回调。"
].join("\n");

/* --- 1. 模型闸门 --- */
for (const model of ["DeepSeek-V4.1-Flash", "deepseek-v4-flash", "deepseek-v4-pro", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-4o-mini", ""]) {
  const turn = L2.buildTurn({ model: model, promptText: PROMPT, learnerText: "poll 阶段做什么？" });
  ok(turn.promptText === PROMPT, "非 adaptive 模型提示词逐字节不变：" + (model || "(空名)"));
  ok(turn.frameText === "", "非 adaptive 模型不注入框架：" + (model || "(空名)"));
}

const turn = L2.buildTurn({
  model: "MiniMax-M3.1-Flash",
  promptText: PROMPT,
  learnerText: "poll 阶段做什么？"
});
ok(turn.frameText.indexOf("## 本轮教学框架") === 0, "MiniMax 拿到 L2 框架块");
ok(turn.meta.conceptId === "002_事件循环阶段顺序", "游标卡 = 焦点 phase 的第一张卡");
ok(turn.meta.l2Cards.length === 2, "L2 卡片 = 游标卡 + 本 phase 的下一张卡（" + turn.meta.l2Cards.length + "）");
ok(turn.meta.pages.length === 3, "L2 页数上限 3（" + turn.meta.pages.join(",") + "）");
ok(turn.meta.pages.indexOf(49) < 0, "第 49 页不在 L2 窗口内");

/* --- 2. L1 内容离场 --- */
ok(turn.promptText.indexOf("close 阶段关闭句柄") < 0, "窗口外的页正文必须离开提示词");
ok(turn.promptText.indexOf("定义: check 阶段执行 setImmediate 回调。") < 0, "非 L2 卡片的正文必须离开提示词");
ok(turn.promptText.indexOf("#### check 阶段") >= 0, "非 L2 卡片的标题仍然保留（队列可见）");
ok(turn.promptText.indexOf("*[本轮可见队列 3/3 · concept_id: 005_check_阶段与_setimmediate]*") >= 0, "队列标记仍然保留");
ok(turn.promptText.indexOf("定义: poll 阶段检查 I/O 事件。") >= 0, "L2 卡片正文保留在提示词里");
ok(turn.frameText.indexOf("第 49 页") >= 0, "窗口外的页码在框架里点名（本轮不要引用）");

/* --- 3. L2 原文只出现一次，且只在尾部 --- */
ok(turn.promptText.indexOf("事件循环阶段顺序：timers、poll、check、close。") < 0, "L2 页正文不在窗口小节里重复");
ok(turn.frameText.indexOf("## 本轮原文（只讲这几页）") >= 0, "尾部带「本轮原文」小节");
ok(turn.frameText.indexOf("事件循环阶段顺序：timers、poll、check、close。") >= 0, "尾部带第 46 页原文");
ok(turn.promptText.indexOf("本轮原文见本提示词末尾") >= 0, "窗口小节里留了指向尾部的指针");

/* --- 4. 检索只在当前 phase 内 --- */
const drift = L2.buildTurn({
  model: "MiniMax-M3.1-Flash",
  promptText: PROMPT,
  learnerText: "check 阶段做什么？setImmediate 什么时候执行？"
});
ok(drift.meta.question.indexOf("check 阶段做什么") < 0, "不得选中另一 phase 的自测题：" + drift.meta.question);
ok(drift.meta.question === "poll 阶段做什么？" || drift.meta.question === "事件循环的阶段顺序是什么？", "退回到本 phase 内的题：" + drift.meta.question);

/* --- 5. 解析器 --- */
const pages = L2.scanPages(PROMPT);
ok(pages.length === 4, "解析出 4 个页块（" + pages.length + "）");
ok(pages[0].page === 46 && pages[3].page === 49, "页码解析正确");
const queue = L2.scanQueue(PROMPT);
ok(queue.length === 3, "解析出 3 张队列卡（" + queue.length + "）");
ok(queue[0].hit.conceptId === "002_事件循环阶段顺序", "队列卡顺序正确");
const focus = L2.focusPhase(PROMPT, queue);
ok(focus.cards.length === 2, "焦点 phase 的卡 = 2 张（" + focus.cards.length + "）");

/* ==================================================================== *
 * 6. 页锚点（2026-11-15 修复：p.47 提问却答成 p.47 + p.49 + p.50）
 *
 * buildTurn 支持注入锚点：input.anchor = {page, pages?} 覆盖 resolveAnchor 的结果；
 * input.anchor = null 表示「显式没有锚点」（走保守兜底：最多两页、连续）。
 * ==================================================================== */
const FIXTURE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "l2-window-fixture-"));
fs.mkdirSync(path.join(FIXTURE_DIR, "knowledge_base"), { recursive: true });
fs.writeFileSync(
  path.join(FIXTURE_DIR, "knowledge_base", "index.json"),
  JSON.stringify({
    cards: [
      { concept_id: "002_事件循环阶段顺序", source_pages: [47] },
      { concept_id: "004_poll_阶段", source_pages: [49] },
      { concept_id: "005_check_阶段与_setimmediate", source_pages: [50] }
    ]
  }),
  "utf-8"
);

const ANCHORED_PROMPT = [
  "## 当前教材内容（本节课已读取）",
  "",
  "--- 第 47 页 ---",
  "poll 阶段负责检查 I/O 事件。",
  "",
  "--- 第 48 页 ---",
  "多行注释用三引号包裹。",
  "",
  "--- 第 49 页 ---",
  "close 阶段关闭句柄。",
  "",
  "--- 第 50 页 ---",
  "check 阶段执行 setImmediate 回调。",
  "",
  "--- 第 51 页 ---",
  "unref 与 ref 决定事件循环是否继续。",
  "",
  "### 阶段 1: 事件循环基础",
  "",
  "**[当前教学焦点 / 队列起点]** 目标: 讲清事件循环的阶段顺序",
  "",
  "#### 事件循环阶段顺序",
  "*[本轮可见队列 1/3 · concept_id: 002_事件循环阶段顺序]*",
  "定义: 事件循环按固定阶段推进。",
  "要点:",
  "- timers 阶段先跑",
  "- poll 阶段再跑",
  "自测:",
  "Q: 事件循环的阶段顺序是什么？",
  "A: timers → poll → check → close。",
  "",
  "#### poll 阶段",
  "*[本轮可见队列 2/3 · concept_id: 004_poll_阶段]*",
  "定义: poll 阶段检查 I/O 事件。",
  "自测:",
  "Q: poll 阶段做什么？",
  "A: 检查 I/O 事件。",
  "",
  "#### check 阶段",
  "*[本轮可见队列 3/3 · concept_id: 005_check_阶段与_setimmediate]*",
  "定义: check 阶段执行 setImmediate 回调。",
  "自测:",
  "Q: check 阶段做什么？",
  "A: 执行 setImmediate 回调。"
].join("\n");

const anchoredOptions = {
  model: "MiniMax-M3.1-Flash",
  promptText: ANCHORED_PROMPT,
  textbookDir: FIXTURE_DIR
};

/* --- 6a. 锚点在第 47 页：窗口不得超过第 48 页 --- */
const anchored = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47] }
}));
ok(anchored.meta.anchor.mode === "anchored", "识别为锚点模式");
ok(anchored.meta.anchor.page === 47, "锚点页 = 47");
ok(anchored.meta.pages.every((p) => p <= 48), "锚点 47 ⇒ 窗口页不超过 48：" + anchored.meta.pages.join(","));
ok(anchored.meta.pages.indexOf(49) < 0 && anchored.meta.pages.indexOf(50) < 0, "锚点之后的页（49/50）不进窗口");
ok(anchored.meta.pages.length <= 2, "锚点模式窗口最多 2 页（" + anchored.meta.pages.length + "）");
ok(anchored.frameText.indexOf("当前页锚点：第 47 页") >= 0, "尾部点名当前页锚点");
ok(anchored.frameText.indexOf("也不要引用锚点之后的页") >= 0, "尾部仍然声明锚点之后的页不得引用");
ok(anchored.frameText.indexOf("不得快进") < 0, "队列路径尾部不再用「不得快进」把模型钉死");
ok(anchored.frameText.indexOf("讲完这一页/这一张就往下推进") >= 0, "队列路径尾部要求讲完就往下推进");
ok(anchored.frameText.indexOf("本轮窗口之外的页不要引用") >= 0, "队列路径尾部只禁窗口外的页");
ok(anchored.frameText.indexOf("关于「事件循环阶段顺序」") >= 0, "队列路径收尾问句点名当前概念（进度层的概念检查才成立）");
ok(anchored.frameText.indexOf("收尾时原样问这一句") >= 0, "队列路径给出收尾问句");
ok(anchored.frameText.indexOf("输出结构") >= 0, "队列路径给出输出结构契约");
ok(anchored.frameText.indexOf("讲解最多 3 段，每段最多 2 句") >= 0, "输出结构契约限定讲解的段落长度");
ok(anchored.frameText.indexOf("最后一句只问上面那一个问题") >= 0, "输出结构契约要求收尾只问那一个问题");
ok(anchored.frameText.indexOf("只讲上面这一个知识点") >= 0, "队列路径仍然写明只讲上面这一个知识点");
ok(/必引页：第 (47|48)(、(47|48))? 页/.test(anchored.frameText), "必引页只在允许页内：" + (anchored.frameText.match(/必引页：.*/) || [""])[0]);
ok(anchored.meta.outOfWindowPages.indexOf(50) >= 0, "窗口外的页被点名（第 50 页）");
ok(anchored.promptText.indexOf("锚点之后的页本轮同样不得引用") >= 0, "提示词里的页外说明也带锚点纪律");
ok(anchored.promptText.indexOf("close 阶段关闭句柄。") < 0, "第 49 页正文离开提示词");
ok(anchored.promptText.indexOf("unref 与 ref 决定事件循环是否继续。") < 0, "第 51 页正文离开提示词");

/* --- 6b. 越界卡（只在第 50 页）⇒ 退回游标卡自测题 --- */
const outOfBounds = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "check 阶段做什么？setImmediate 什么时候执行？",
  anchor: { page: 47, pages: [47] }
}));
ok(outOfBounds.meta.anchor.outOfBoundsCard === true, "锚点之后的卡被判为越界");
ok(outOfBounds.meta.pages.indexOf(50) < 0, "越界卡的第 50 页不进窗口：" + outOfBounds.meta.pages.join(","));
ok(outOfBounds.meta.question === "事件循环的阶段顺序是什么？", "问题退回游标卡自测题：" + outOfBounds.meta.question);
ok(outOfBounds.meta.questionSource.indexOf("cursor-") === 0, "问题来源标记为游标卡：" + outOfBounds.meta.questionSource);
ok(outOfBounds.meta.conceptId === "002_事件循环阶段顺序", "教学目标仍是游标卡");

/* --- 6c. 学习者明确要求翻页 ⇒ 覆盖锚点 --- */
const jumped = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "请翻到第 50 页，讲讲 check 阶段",
  anchor: { page: 47, pages: [47] }
}));
ok(jumped.meta.anchor.jumpPage === 50, "识别出翻页意图：" + jumped.meta.anchor.jumpPage);
ok(jumped.meta.anchor.page === 50, "翻页覆盖锚点（47 → 50）");
ok(jumped.meta.pages.length >= 1 && jumped.meta.pages[0] === 50, "窗口跟随翻页：" + jumped.meta.pages.join(","));
ok(jumped.meta.pages.every((p) => p <= 51), "翻页后仍然不快进：" + jumped.meta.pages.join(","));
ok(jumped.frameText.indexOf("当前页锚点：第 50 页") >= 0, "尾部点名第 50 页");

/* --- 6d. 没有锚点 ⇒ 保守兜底（两页、连续） --- */
const noAnchor = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: null
}));
ok(noAnchor.meta.anchor.mode === "no-anchor", "识别为无锚点模式");
ok(noAnchor.meta.pages.length <= 2, "无锚点 ⇒ 窗口最多 2 页（" + noAnchor.meta.pages.length + "）");
ok(
  noAnchor.meta.pages.length === 2 && noAnchor.meta.pages[1] === noAnchor.meta.pages[0] + 1,
  "无锚点 ⇒ 两页连续：" + noAnchor.meta.pages.join(",")
);
ok(noAnchor.frameText.indexOf("当前页锚点未知") >= 0, "尾部明说锚点未知");
ok(noAnchor.frameText.indexOf("及其后一页") >= 0, "尾部说明只讲必引页与其后一页");
ok(noAnchor.promptText.indexOf("锚点之后的页本轮同样不得引用") < 0, "无锚点时不写锚点纪律");
ok(noAnchor.promptText.indexOf("本轮窗口之外") >= 0, "无锚点时仍有窗口外说明");

/* --- 6e. 翻页解析器 --- */
ok(L2.parseJumpPage("请翻到第 50 页") === 50, "解析「请翻到第 50 页」");
ok(L2.parseJumpPage("翻页到第 12 页") === 12, "解析「翻页到第 12 页」");
ok(L2.parseJumpPage("从第 8 页开始讲") === 8, "解析「从第 8 页开始讲」");
ok(L2.parseJumpPage("jump to page 33") === 33, "解析「jump to page 33」");
ok(L2.parseJumpPage("第 50 页讲了什么？") === null, "普通提到页码不算翻页");
ok(L2.parseJumpPage("多行注释怎么写？") === null, "没有页码就没有翻页意图");

/* --- 6g. 锚点页没有正文 ⇒ 退到最近的允许页 --- */
const NO47_PROMPT = ANCHORED_PROMPT.replace("--- 第 47 页 ---\npoll 阶段负责检查 I/O 事件。\n\n", "");
const noText = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47] },
  promptText: NO47_PROMPT
}));
ok(noText.meta.pages.length === 1 && noText.meta.pages[0] === 48, "锚点页无正文 ⇒ 退到最近的允许页：" + noText.meta.pages.join(","));
ok(noText.frameText.indexOf("当前页锚点：第 47 页") >= 0, "锚点页没有正文时仍点名锚点");

/* --- 6f. 锚点注入语义 --- */ok(L2.buildTurn(Object.assign({}, anchoredOptions, { learnerText: "poll 阶段做什么？", anchor: { page: 47 } })).meta.anchor.source === "injected",
  "注入的锚点标记为 injected");
ok(L2.buildTurn(Object.assign({}, anchoredOptions, { learnerText: "poll 阶段做什么？", anchor: null })).meta.anchor.ok === false,
  "anchor: null ⇒ 明确没有锚点");

/* ==================================================================== *
 * 7. page-only 模式（2026-11-15 现场失效修复）
 *
 * 现场事实：会话投影 current_reading.md 是纯页文本（KB 卡片正文只在 commitAdvance
 * 时写回），所以提示词里没有"本轮可见队列"标记 ⇒ 旧实现早退 "no-visible-queue"
 * ⇒ L2 完全失效，页面选取交给 route 的 12000 字符切片 ⇒ 一次看到 4~5 页 ⇒ 快进。
 * 现在：没有队列标记时改走 page-only —— 按页锚点裁窗 + 折叠窗口外页正文。
 * ==================================================================== */
const PAGE_ONLY_PROMPT = [
  "## 当前教材内容（本节课已读取）",
  "",
  "--- 第 46 页 ---",
  "事件循环阶段顺序：timers、poll、check、close。",
  "",
  "--- 第 47 页 ---",
  "Comments in Python start with the hash character, # .",
  "",
  "--- 第 48 页 ---",
  "poll 阶段负责检查 I/O 事件。",
  "",
  "--- 第 49 页 ---",
  "多行注释用三引号包裹。",
  "",
  "--- 第 50 页 ---",
  "Strings can be indexed, with the first character having index 0.",
  "",
  "--- 第 51 页 ---",
  "unref 与 ref 决定事件循环是否继续。",
  ""
].join("\n");

const pageOnly = L2.buildTurn({
  model: "MiniMax-M3.1-Flash",
  promptText: PAGE_ONLY_PROMPT,
  learnerText: "多行注释？",
  anchor: { page: 47, pages: [47] },
  textbookDir: FIXTURE_DIR
});
ok(pageOnly.meta.reason === "page-only", "没有队列标记时走 page-only 模式：" + pageOnly.meta.reason);
ok(pageOnly.frameText.length > 0, "page-only 仍然产出框架块");
ok(pageOnly.meta.pages.every((p) => p <= 48), "锚点 47 ⇒ page-only 窗口不超过 48：" + pageOnly.meta.pages.join(","));
ok(pageOnly.meta.pages.indexOf(49) < 0 && pageOnly.meta.pages.indexOf(50) < 0, "锚点之后的页（49/50）不进窗口");
ok(pageOnly.frameText.indexOf("当前页锚点：第 47 页") >= 0, "page-only 尾部点名当前页锚点");
ok(pageOnly.frameText.indexOf("讲完这一页/这一张就往下推进") >= 0, "page-only 尾部要求讲完就往下推进");
ok(pageOnly.frameText.indexOf("不得快进") < 0, "page-only 尾部不再用「不得快进」把模型钉死");
ok(pageOnly.frameText.indexOf("本轮窗口之外的页不要引用") >= 0, "page-only 尾部只禁窗口外的页");
ok(/必引页：第 (47|48)(、(47|48))? 页/.test(pageOnly.frameText), "page-only 必引页只在允许页内");
ok(pageOnly.promptText.indexOf("多行注释用三引号包裹。") < 0, "第 49 页正文离开提示词（page-only）");
ok(pageOnly.promptText.indexOf("Strings can be indexed") < 0, "第 50 页正文离开提示词（page-only）");
ok(pageOnly.promptText.indexOf("unref 与 ref 决定事件循环是否继续。") < 0, "第 51 页正文离开提示词（page-only）");
ok(pageOnly.promptText.indexOf("锚点之后的页本轮同样不得引用") >= 0, "page-only 的窗口外说明带锚点纪律");
ok(pageOnly.frameText.indexOf("## 本轮原文（只讲这几页）") >= 0, "page-only 尾部带「本轮原文」小节");
ok(pageOnly.frameText.indexOf("Comments in Python start with the hash character") >= 0, "page-only 尾部带锚点页原文");
ok(pageOnly.frameText.indexOf("学员问的内容若不在本轮窗口内") >= 0, "page-only 交代窗口外怎么答");
ok(pageOnly.frameText.indexOf("输出结构") >= 0, "page-only 给出输出结构契约");
ok(pageOnly.frameText.indexOf("讲解最多 3 段，每段最多 2 句") >= 0, "page-only 输出结构契约限定讲解的段落长度");
ok(pageOnly.frameText.indexOf("最后一句只问上面那一个问题") >= 0, "page-only 输出结构契约要求收尾只问那一个问题");
ok(pageOnly.frameText.indexOf("只讲本轮窗口里的页") >= 0, "page-only 仍然写明只讲本轮窗口里的页");

/* --- 7b. page-only 无锚点 ⇒ 只讲最靠前的一页 --- */
const pageOnlyNoAnchor = L2.buildTurn({
  model: "MiniMax-M3.1-Flash",
  promptText: PAGE_ONLY_PROMPT,
  learnerText: "多行注释？",
  anchor: null,
  textbookDir: FIXTURE_DIR
});
ok(pageOnlyNoAnchor.meta.pages.length === 1, "page-only 无锚点 ⇒ 只讲一页（" + pageOnlyNoAnchor.meta.pages.join(",") + "）");
ok(pageOnlyNoAnchor.meta.pages[0] === 46, "page-only 无锚点 ⇒ 取最靠前的一页");
ok(pageOnlyNoAnchor.frameText.indexOf("当前页锚点未知") >= 0, "page-only 无锚点时明说锚点未知");
ok(pageOnlyNoAnchor.promptText.indexOf("Strings can be indexed") < 0, "page-only 无锚点时后面的页仍然离开提示词");

/* --- 7c. 非 adaptive 模型仍然逐字节不变 --- */
for (const model of ["DeepSeek-V4.1-Flash", "gpt-5.6-sol"]) {
  const t = L2.buildTurn({ model: model, promptText: PAGE_ONLY_PROMPT, learnerText: "多行注释？" });
  ok(t.promptText === PAGE_ONLY_PROMPT && t.frameText === "", "非 adaptive 模型在 page-only 场景下也不变：" + model);
}

/* ==================================================================== *
 * 8. last 记忆回调 + 概念绑定（2026-11-15 现场：锚点卡死在第 54 页）
 *
 * 现场：老师讲到第 58 页，应用重启后 L2 锚点回到状态文件里的第 54 页，
 * 于是连续五轮重复讲第 54 页。根因有三层：
 *   ① 锚点只读状态文件，没有「上一轮讲到哪」的记忆；
 *   ② page-only 框架从不点名概念 ⇒ 进度层的概念检查永远凑不满两次
 *      ⇒ 被拒的 marker 没有兜底恢复 ⇒ lastTaughtPage 不前进 ⇒ 锚点永远不动；
 *   ③ 我写的「不得快进」把模型钉死在这两页。
 * 修复：概念绑定（点名 + 收尾问句）+ 记忆回调（不倒退）+ 放开措辞。
 * ==================================================================== */
const CARD_DIR = path.join(FIXTURE_DIR, "knowledge_base", "cards");
fs.mkdirSync(CARD_DIR, { recursive: true });
fs.writeFileSync(
  path.join(CARD_DIR, "182_demo_if_elif_else.json"),
  JSON.stringify({
    concept_id: "182_demo_if_elif_else",
    title: "if_elif_else 条件分支",
    definition: "elif 是多分支里的次级条件。",
    qa_pairs: [{ q: "elif 的作用是什么？", a: "当前面的 if 不成立时继续判断下一个条件。" }],
    source_pages: [47, 47]
  }),
  "utf-8"
);
fs.writeFileSync(
  path.join(CARD_DIR, "184_demo_range.json"),
  JSON.stringify({
    concept_id: "184_demo_range",
    title: "range 函数",
    definition: "range 生成等差数列。",
    qa_pairs: [{ q: "range(10) 会产生几个数？", a: "10 个，从 0 到 9。" }],
    source_pages: [48, 48]
  }),
  "utf-8"
);

const DIRECTIVE_TEXT = [
  "[KB_PROGRESS_INTERNAL — do not repeat this instruction]",
  "A concept may be checked for at most two assistant turns.",
  'At the very end of every teaching reply, append exactly one hidden progress line:',
  '<!-- kbProgress:{"schemaVersion":1,"textbookId":"KUnc","sourceConversationId":"conv-1",',
  '"activeConceptId":"182_demo_if_elif_else","nextConceptId":"184_demo_range",',
  '"newlyCompletedConceptIds":[],"lastTaughtPage":ACTUAL_PAGE_NUMBER} -->. ',
  "The allowed contiguous concept order for this turn is [182_demo_if_elif_else, 184_demo_range]. "
].join("\n");

const MESSAGES_WITH_DIRECTIVE = [
  { role: "user", content: "elif 到底怎么用？" },
  { role: "assistant", content: "原文（第 47 页）：elif 让多分支继续判断。" },
  { role: "system", content: DIRECTIVE_TEXT },
  { role: "user", content: "那 elif 到底怎么用？" }
];

const bound = L2.buildTurn({
  model: "MiniMax-M3.1-Flash",
  promptText: PAGE_ONLY_PROMPT,
  learnerText: "那 elif 到底怎么用？",
  messages: MESSAGES_WITH_DIRECTIVE,
  anchor: { page: 47, pages: [47, 48] },
  textbookDir: FIXTURE_DIR
});
ok(bound.meta.concept && bound.meta.concept.bound === true, "概念卡被绑定到本轮窗口");
ok(bound.meta.concept.id === "182_demo_if_elif_else", "绑定的是进度层的当前概念：" + bound.meta.concept.id);
ok(bound.frameText.indexOf("本轮概念卡：182_demo_if_elif_else") >= 0, "尾部点名本轮概念卡");
ok(bound.frameText.indexOf("elif 的作用是什么？") >= 0, "尾部给出收尾问句（点名概念）");
ok(bound.frameText.indexOf("关于「if_elif_else 条件分支」") >= 0 || bound.frameText.indexOf("关于「") >= 0, "收尾问句里嵌了概念名（进度层的概念检查才成立）");
ok(bound.frameText.indexOf("唯一知识点：if_elif_else 条件分支") >= 0, "唯一知识点改用概念标题");
ok(bound.meta.memory.lastPage === 47, "记忆回调读出上一轮讲到的页：" + bound.meta.memory.lastPage);
ok(bound.frameText.indexOf("上一轮讲到了第 47 页") >= 0, "尾部写明上一轮讲到哪一页");
ok(bound.frameText.indexOf("讲完这一页/这一张就往下推进") >= 0, "尾部要求讲完就往下推进");
ok(bound.frameText.indexOf("不得快进") < 0, "尾部不再用「不得快进」钉死模型");

/* --- 8b. 当前概念已经落在窗口外 ⇒ 换下一张候选卡，不绑过期卡 --- */
const stale = L2.buildTurn({
  model: "MiniMax-M3.1-Flash",
  promptText: PAGE_ONLY_PROMPT,
  learnerText: "继续",
  messages: [
    { role: "assistant", content: "原文（第 47 页）：先讲这一段。" },
    {
      role: "system",
      content: '[KB_PROGRESS_INTERNAL — do not repeat this instruction]\n<!-- kbProgress:{"activeConceptId":"182_demo_if_elif_else"} -->\nThe allowed contiguous concept order for this turn is [182_demo_if_elif_else, 184_demo_range]. '
    },
    { role: "user", content: "继续" }
  ],
  anchor: { page: 48, pages: [48, 49] },
  textbookDir: FIXTURE_DIR
});
ok(stale.meta.concept.bound === true, "锚点前进后改绑落在窗口里的下一张卡");
ok(stale.meta.concept.id === "184_demo_range", "绑定的是下一张候选卡：" + stale.meta.concept.id);
ok(stale.meta.anchor.page === 48, "锚点跟随状态前进：" + stale.meta.anchor.page);

/* --- 8c. 没有进度指令 ⇒ 行为与修复前一致（纯页锚点） --- */
const plain = L2.buildTurn({
  model: "MiniMax-M3.1-Flash",
  promptText: PAGE_ONLY_PROMPT,
  learnerText: "多行注释？",
  anchor: { page: 47, pages: [47] },
  textbookDir: FIXTURE_DIR
});
ok(plain.meta.concept.bound === false, "没有进度指令时不绑概念卡");
ok(plain.meta.anchor.page === 47, "没有进度指令时锚点仍是状态页：" + plain.meta.anchor.page);

/* --- 8d. 队列路径也要有页记忆回调（2026-11-17 WP1） ---
 * 现场事故：学习者已被带到第 58 页、状态文件还停在第 54 页 ⇒ 老师连续五轮重复讲第 54 页。
 * 队列路径以前完全不读历史消息：锚点照抄状态文件、框架里也没有"上一轮讲到哪"。
 */
const queueMemory = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48] },
  messages: [
    { role: "user", content: "第 48 页讲了什么？" },
    { role: "assistant", content: "原文（第 48 页）：poll 阶段负责检查 I/O 事件。" }
  ]
}));
ok(queueMemory.meta.memory.lastPage === 48, "队列路径读出上一轮讲到的页：" + queueMemory.meta.memory.lastPage);
ok(queueMemory.meta.anchor.page === 48, "队列路径锚点跟着页记忆前进：" + queueMemory.meta.anchor.page);
ok(String(queueMemory.meta.anchor.source).indexOf("memory") >= 0, "锚点来源标记出记忆回调：" + queueMemory.meta.anchor.source);
ok(queueMemory.frameText.indexOf("上一轮讲到了第 48 页") >= 0, "队列路径尾部写明上一轮讲到哪一页");
ok(queueMemory.frameText.indexOf("不得快进") < 0, "队列路径尾部不再用「不得快进」钉死模型");

/* --- 8e. 页记忆不许把锚点推出学习者已加载的窗口 --- */
const queueMemoryOut = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47] },
  messages: [
    { role: "assistant", content: "原文（第 49 页）：close 阶段关闭句柄。" }
  ]
}));
ok(queueMemoryOut.meta.anchor.page === 47, "页记忆不许把锚点推出已加载窗口：" + queueMemoryOut.meta.anchor.page);
ok(queueMemoryOut.frameText.indexOf("上一轮讲到了第 49 页") >= 0, "仍然如实写明上一轮讲到的页");

/* --- 8f. 学习者明确翻页时，页记忆不许压过翻页意图 --- */
const queueMemoryJump = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "请翻到第 50 页",
  anchor: { page: 47, pages: [47, 48] },
  messages: [
    { role: "assistant", content: "原文（第 48 页）：poll 阶段负责检查 I/O 事件。" }
  ]
}));
ok(queueMemoryJump.meta.anchor.page === 50, "翻页意图压过页记忆：" + queueMemoryJump.meta.anchor.page);

/* ==================================================================== *
 * 9. 选页硬约束（2026-11-17 WP2）
 *
 * 现场：L1 投影一次装进约 9 页、L2 窗口只留 2 页 ⇒「窗口末页领先锚点两页」。
 * 两个硬约束：
 *   ① 本节课结束页（classEndPage）是选页上界 —— 下课页之后的页属于下一节课，
 *      不许选进本轮窗口，也不许引用（并且这条约束要写进提示词，不只写在代码里）。
 *   ② 窗口长度只跟随教学进度（锚点页 + 下一页），不再被 KB 缓冲跨度拉大。
 * ==================================================================== */

/* --- 9a. classEndPage > 0 ⇒ 窗口/允许集合裁到下课页 --- */
const classEnded = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48, 49], classEndPage: 47 }
}));
ok(classEnded.meta.pages.length === 1 && classEnded.meta.pages[0] === 47, "下课页之外的页不进窗口：" + classEnded.meta.pages.join(","));
ok(classEnded.meta.anchor.allowedPages.every((p) => p <= 47), "允许引用集合裁到下课页：" + classEnded.meta.anchor.allowedPages.join(","));
ok(classEnded.frameText.indexOf("本节课到第 47 页为止") >= 0, "框架块写明本节课的下课页");
ok(classEnded.frameText.indexOf("属于下一节课") >= 0, "框架块把下课页写成硬约束");

/* --- 9b. 下课页在窗口之内时，窗口不受影响 --- */
const classEnd48 = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48, 49], classEndPage: 48 }
}));
ok(classEnd48.meta.pages.join(",") === "47,48", "下课页在窗口之内时窗口不受影响：" + classEnd48.meta.pages.join(","));
ok(classEnd48.meta.anchor.allowedPages.indexOf(49) < 0, "下课页之后的页不进允许集合");

/* --- 9c. 窗口长度跟随教学进度，不被 KB 缓冲跨度拉大 --- */
const wideSpan = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48, 49, 50, 51] }
}));
ok(wideSpan.meta.pages.join(",") === "47,48", "窗口 = 锚点页 + 下一页（不被缓冲跨度拉大）：" + wideSpan.meta.pages.join(","));
ok(wideSpan.meta.pages.length <= 2, "锚点模式窗口最多两页：" + wideSpan.meta.pages.length);

/* --- 9d. 锚点本来就落在下课页之后（权威进度状态，不是页记忆推的）⇒ 学习者已换课，下课页视为过期 --- */
const staleClassEnd = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 50, pages: [50], classEndPage: 47 }
}));
ok(staleClassEnd.meta.pages.join(",") === "50,51", "锚点本来就落在下课页之后（不是页记忆推的）⇒ 下课页过期，不裁剪窗口：" + staleClassEnd.meta.pages.join(","));
ok(staleClassEnd.frameText.indexOf("本节课到第") < 0, "下课页过期时不写下课页约束");

/* --- 9e. 锚点页与下一页都没有正文时，兜底也不许越出下课页 --- */
const noTextNear = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47], classEndPage: 47 },
  promptText: NO47_PROMPT
}));
ok(noTextNear.meta.pages.length === 0, "锚点页无正文且已到下课页 ⇒ 不越界取页：" + noTextNear.meta.pages.join(","));
// 旧写法 `meta.pages.every(p => p <= 47)` 在空窗口上恒真（vacuous，什么也没验）⇒ 换成
// 有判别力的断言：窗口为空时框架不许点名任何必引页（l2-window.js 只在 keptPages 非空时
// 才写「必引页：第 … 」这一行）。
ok(noTextNear.frameText.indexOf("必引页") < 0, "窗口为空时框架不许点名必引页");

/* --- 9f. page-only 路径同样受下课页约束 --- */
const pageOnlyEnded = L2.buildPageOnlyTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48], classEndPage: 47 },
  promptText: ANCHORED_PROMPT
}));
ok(pageOnlyEnded.meta.pages.join(",") === "47", "page-only 窗口裁到下课页：" + pageOnlyEnded.meta.pages.join(","));
ok(pageOnlyEnded.frameText.indexOf("本节课到第 47 页为止") >= 0, "page-only 框架块也写明下课页");

/* --- 9g. 页记忆把锚点推过下课页 ⇒ 下课页必须照样生效（2026-11-17 P0-2 回归） ---
 * 缺陷（P0-2）：页记忆是软信号，却能把锚点推进下课页之后；旧实现里"锚点越界"就把
 * classEndPage 整个作废 ⇒ allowed/forward 放开越界页（48/49/50）、框架里
 * 「本节课到第 N 页为止」整行消失 ⇒ 老师提前讲下一节课。
 * 修法①：下课页一旦声明就照常生效（锚点页本身也不许越界），只有学习者显式翻页越过
 * 下课页、或锚点本来就落在下课页之后且来自权威进度状态（不是页记忆推的）才算过期。
 */
const memoryBeyondClassEnd = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48, 49, 50], classEndPage: 47 },
  messages: [
    { role: "assistant", content: "原文（第 50 页）：check 阶段执行 setImmediate 回调。" }
  ]
}));
ok(memoryBeyondClassEnd.meta.anchor.page === 50, "页记忆把锚点推到第 50 页（越出下课页 47）：" + memoryBeyondClassEnd.meta.anchor.page);
ok(memoryBeyondClassEnd.meta.anchor.clippedToClassEnd === true, "锚点被标记为因下课页被裁剪");
ok(
  memoryBeyondClassEnd.meta.anchor.allowedPages.length > 0 &&
    memoryBeyondClassEnd.meta.anchor.allowedPages.every((p) => p <= 47),
  "允许引用集合每一项都 <= 下课页 47：" + memoryBeyondClassEnd.meta.anchor.allowedPages.join(",")
);
ok(
  memoryBeyondClassEnd.meta.pages.length >= 1 &&
    memoryBeyondClassEnd.meta.pages.every((p) => p <= 47),
  "窗口页每一项都 <= 下课页 47 且窗口不许为空：" + memoryBeyondClassEnd.meta.pages.join(",")
);
ok(memoryBeyondClassEnd.frameText.indexOf("本节课到第 47 页为止") >= 0, "框架块仍然写明本节课的下课页");
ok(memoryBeyondClassEnd.frameText.indexOf("超出本节课") >= 0, "框架块如实说明上一轮讲到的页已超出本节课");
ok(!/必引页：第 (48|49|50)/.test(memoryBeyondClassEnd.frameText), "框架里点名的必引页不越出本节课：" + ((memoryBeyondClassEnd.frameText.match(/必引页：.*/) || [""])[0]));

/* --- 9h. 学习者显式翻页越过分课页 ⇒ 下课页过期，不裁剪（修法①的例外 a） --- */
const jumpBeyondClassEnd = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "请翻到第 50 页",
  anchor: { page: 47, pages: [47, 48], classEndPage: 47 }
}));
ok(jumpBeyondClassEnd.meta.pages.join(",") === "50,51", "学习者显式翻页越过分课页 ⇒ 窗口跟随翻页，不裁剪：" + jumpBeyondClassEnd.meta.pages.join(","));
ok(jumpBeyondClassEnd.frameText.indexOf("本节课到第") < 0, "学习者显式翻页越过分课页 ⇒ 下课页视为过期，不写下课页约束");

/* ==================================================================== *
 * 10. 锚点硬下限 + 滞后降级（2026-11-30 P3/P1，回讲事故修复）
 *
 * 现场事故：概念队列整场冻结在 p.89 的旧卡上（13 轮 question_concept_unbound），
 * 异常章（88–95）讲完后模型服从冻结游标回讲 p.88，页记忆把锚点合法化到 88。
 *   P3：快照桥携带 lastTaughtPage（已验证教到页），锚点设硬下限 —— 页记忆只许前进；
 *       学习者显式翻页豁免。
 *   P1：概念游标落后锚点超过 1 页 ⇒ 本轮框架降级为按页推进（不钉概念、不要求点名）。
 * ==================================================================== */

/* --- 10a. 注入锚点带 taughtPage=49，页记忆引 47 ⇒ 锚点被下限托到 49 --- */
const floored = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48, 49, 50], taughtPage: 49 },
  messages: [
    { role: "assistant", content: "原文（第 47 页）：poll 阶段负责检查 I/O 事件。" }
  ]
}));
ok(floored.meta.anchor.page === 49, "已验证教到页把锚点托到 49（记忆引 47 不许倒退）：" + floored.meta.anchor.page);
ok(String(floored.meta.anchor.source).indexOf("floor") >= 0, "锚点来源标记出硬下限：" + floored.meta.anchor.source);
ok(floored.meta.anchor.taughtFloor === 49, "meta 上报生效的下限：" + floored.meta.anchor.taughtFloor);
ok(floored.meta.pages.every((p) => p >= 49), "窗口页不早于下限：" + floored.meta.pages.join(","));

/* --- 10b. 学习者显式翻页 ⇒ 下限豁免（翻页是学习者意志，永远优先） --- */
const floorJump = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "请翻到第 47 页",
  anchor: { page: 47, pages: [47, 48, 49, 50], taughtPage: 49 }
}));
ok(floorJump.meta.anchor.page === 47, "显式翻页豁免硬下限：" + floorJump.meta.anchor.page);
ok(floorJump.meta.anchor.taughtFloor === 0, "翻页时不上报下限");

/* --- 10c. taughtPage=47 + 记忆 49 ⇒ 记忆前进不受影响，下限不生效也不上报 --- */
const floorNoop = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48, 49, 50], taughtPage: 47 },
  messages: [
    { role: "assistant", content: "原文（第 49 页）：close 阶段关闭句柄。" }
  ]
}));
ok(floorNoop.meta.anchor.page === 49, "页记忆照常把锚点推进到 49：" + floorNoop.meta.anchor.page);
ok(floorNoop.meta.anchor.taughtFloor === 0, "下限未生效时 meta 不上报：" + floorNoop.meta.anchor.taughtFloor);

/* --- 10d. page-only 路径同样守硬下限 --- */
const floorPageOnly = L2.buildPageOnlyTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 47, pages: [47, 48, 49, 50, 51], taughtPage: 49 },
  promptText: ANCHORED_PROMPT,
  messages: [
    { role: "assistant", content: "原文（第 47 页）：poll 阶段负责检查 I/O 事件。" }
  ]
}));
ok(floorPageOnly.meta.anchor.page === 49, "page-only 锚点被下限托到 49：" + floorPageOnly.meta.anchor.page);
ok(String(floorPageOnly.meta.anchor.source).indexOf("floor") >= 0, "page-only 锚点来源标记出硬下限：" + floorPageOnly.meta.anchor.source);
ok(floorPageOnly.meta.pages.every((p) => p >= 49), "page-only 窗口页不早于下限：" + floorPageOnly.meta.pages.join(","));

/* --- 10e. P1：概念游标落后锚点超过 1 页 ⇒ 框架降级为按页推进 --- */
const lagging = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 49, pages: [47, 48, 49, 50] }
}));
ok(lagging.meta.anchor.laggingCard === true, "游标卡（p.47）落后锚点（p.49）超过 1 页 ⇒ 判为滞后");
ok(lagging.frameText.indexOf("概念队列落后于页码") >= 0, "滞后时框架明说降级原因");
ok(lagging.frameText.indexOf("不要回头讲概念队列里的旧卡") >= 0, "滞后时框架禁止回头讲旧卡");
ok(lagging.frameText.indexOf("收尾时原样问这一句") < 0, "滞后时不再钉概念问句（不把老师拽回旧页）");
ok(lagging.frameText.indexOf("本卡要点") < 0, "滞后时不给旧卡的要点");
ok(lagging.frameText.indexOf("只问一个关于本页内容的问题") >= 0, "滞后时收尾只问本页内容");
const notLagging = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  anchor: { page: 48, pages: [47, 48, 49, 50] }
}));
ok(notLagging.meta.anchor.laggingCard === false, "游标卡只落后 1 页 ⇒ 不判滞后（正常钉概念）");
ok(notLagging.frameText.indexOf("收尾时原样问这一句") >= 0, "不滞后时照常给概念问句");

/* --- 10f. 快照桥（global 缓存）携带 lastTaughtPage ⇒ 下一轮锚点守下限 --- */
global.__READING_SNAPSHOT_CACHE__ = global.__READING_SNAPSHOT_CACHE__ || { at: {} };
global.__READING_SNAPSHOT_CACHE__["conv-p3"] = { startPage: 47, endPage: 50, lastTaughtPage: 49, at: Date.now() };
global.__READING_SNAPSHOT_CACHE__.at["conv-p3"] = Date.now();
const bridged = L2.buildTurn(Object.assign({}, anchoredOptions, {
  learnerText: "多行注释怎么写？",
  conversationId: "conv-p3",
  messages: [
    { role: "assistant", content: "原文（第 47 页）：poll 阶段负责检查 I/O 事件。" }
  ]
}));
delete global.__READING_SNAPSHOT_CACHE__["conv-p3"];
delete global.__READING_SNAPSHOT_CACHE__.at["conv-p3"];
ok(bridged.meta.anchor.page === 49, "快照桥携带的已验证教到页把锚点托到 49：" + bridged.meta.anchor.page);
ok(String(bridged.meta.anchor.source).indexOf("floor") >= 0, "快照桥路径锚点来源标记出硬下限：" + bridged.meta.anchor.source);

fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });

console.log("l2-window-smoke-test: PASS (" + checks + " checks)");
