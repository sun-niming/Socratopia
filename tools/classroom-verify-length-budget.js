#!/usr/bin/env node
"use strict";

/**
 * classroom-verify-length-budget.js — 长度预算 / 隐形兜底闸门（17 项）。
 *
 * 验证 outputs/课堂回复体验修复方案-2026-11-17.md 的 WP-N1 承诺
 * （2026-11-17 起，可见硬截断下线，长度治理改成隐形兜底）：
 *   - 围栏感知：切点绝不落在 ``` 围栏内部（超大围栏整块保留，切点只前进，
 *     见 WP-N4 缺陷 P2-7：旧实现会让切点倒退 3987 -> 4）；
 *   - 协议完整：[下课] 标记与 asset:// / interactive:// 锚点不被破坏；
 *   - 引用豁免：引用三元组（原文 + 译文 + 页码）不计入预算；
 *   - 收尾问句留在最后一句，兜底不写任何提示语；
 *   - 段落 / 句子边界回退；
 *   - 兜底阈值：teaching-length-budget.js 的 resolveBackstopChars（默认 1500，
 *     环境变量 SOCRATOPIA_TEACHING_BACKSTOP_CHARS 可覆盖）；
 *   - 模型族中立：非 adaptive 家族（DeepSeek 等）提示词与输出逐字节不变；
 *   - 编译路由接线：route.js 不再夹取流式文本，隐形兜底走 backstopForModel；
 *   - 写路径复用：lib/assets/intents.js 的 sanitizeReply 复用同一套模块。
 *
 * 离线：零网络、零 LLM、零计费调用、零服务端。所有样本都是内存里的字符串。
 *
 * 17 条断言的编号（脚本自上而下）：
 *   1  模型闸门只对 /^minimax-m3/i 生效
 *   2  预算来源：resolveMaxChars 默认 600 字（env=SOCRATOPIA_TEACHING_MAX_CHARS）
 *   3  环境变量可覆盖（320 生效），非法值/负值回退 600
 *   4  非 adaptive 家族输出逐字节不变（backstopForModel 不触发）
 *   5  非 adaptive 家族提示词逐字节不变（guidanceFor 为空 + L2 窗口不改字节）
 *   6  围栏感知：切点绝不落在 ``` 围栏内部
 *   7  围栏感知：超过上限的围栏整块保留，切点只前进（WP-N4 / P2-7）
 *   8  协议完整：[下课] 标记与 asset:// / interactive:// 锚点不被破坏，锚点不消耗预算
 *   9  引用三元组（原文 + 译文 + 页码）不计入预算
 *   10 引用三元组在夹取后仍完整保留在正文里
 *   11 收尾问句留在最后一句
 *   12 兜底不写任何提示语（用户可见文本里没有"已截断"）
 *   13 段落边界回退（保留的都是完整段落）
 *   14 句子边界回退（切点落在句末）
 *   15 预算上限：正文 <= 600 字、问句 <= 200 字预留
 *   16 编译路由接线：可见夹取已下线 + 隐形兜底走 backstopForModel
 *   17 写路径复用：intents.js 的 sanitizeReply 与编译路由用同一个模块
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const SANITIZER_PATH = path.join(REPO, "resources", "server", "lib", "adaptive", "reply-sanitizer.js");
const BUDGET_PATH = path.join(REPO, "resources", "server", "lib", "adaptive", "teaching-length-budget.js");
const L2_PATH = path.join(REPO, "resources", "server", "lib", "adaptive", "l2-window.js");
const INTENTS_PATH = path.join(REPO, "resources", "server", "lib", "assets", "intents.js");
const ROUTE_PATH = path.join(REPO, "resources", "server", ".next", "server", "app", "api", "chat", "route.js");

const Sanitizer = require(SANITIZER_PATH);
const Budget = require(BUDGET_PATH);
const L2 = require(L2_PATH);

let checks = 0;
function ok(condition, label) {
  checks += 1;
  assert.ok(condition, "FAIL: " + label);
  console.log("  ok - " + label);
}

/* ------------------------------------------------------------------ *
 * 样本
 * ------------------------------------------------------------------ */
function longProse(paragraphs) {
  let text = "";
  for (let i = 0; i < paragraphs; i += 1) {
    text += "第" + i + "句解释事件循环的阶段顺序。" + "\n\n";
  }
  return text;
}
const PROSE = longProse(40);
const ONE_PARAGRAPH = (function () {
  let text = "";
  for (let i = 0; i < 60; i += 1) text += "第" + i + "句解释事件循环的阶段顺序。";
  return text;
})();
const CLOSING_QUESTION = "关于「事件循环阶段顺序」，你觉得 poll 属于哪个阶段？";
const CITATION =
  "原文（第 47 页）：事件循环的各个阶段是严格串行执行的。\n译文：the phases run strictly in sequence.";
const FENCE = "```svg\n<svg width=\"10\">" + "x".repeat(300) + "</svg>\n```";

/* ------------------------------------------------------------------ *
 * 1. 模型闸门：只有 adaptive 家族受预算约束
 * ------------------------------------------------------------------ */
ok(
  ["MiniMax-M3.1-Flash", "minimax-m3", "MiniMax-M3"].every((m) => Budget.isBudgetModel(m)) &&
    ["deepseek-v4.1-flash", "DeepSeek-V4.1-Flash", "gpt-5.6-sol", "qwen-max", "glm-4.6", ""].every(
      (m) => !Budget.isBudgetModel(m)
    ),
  "模型闸门只对 /^minimax-m3/i 生效（adaptive 家族受限，DeepSeek/GPT/qwen/glm 不受限）"
);

/* ------------------------------------------------------------------ *
 * 2. 预算来源：默认 600 + 环境变量可覆盖
 * ------------------------------------------------------------------ */
ok(
  Budget.DEFAULT_MAX_CHARS === 600 &&
    Budget.MAX_CHARS_ENV === "SOCRATOPIA_TEACHING_MAX_CHARS" &&
    Budget.resolveMaxChars() === 600 &&
    Budget.guidanceFor("MiniMax-M3.1-Flash").maxChars === 600 &&
    Budget.guidanceFor("MiniMax-M3.1-Flash").text.indexOf("600") >= 0,
  "预算来源：resolveMaxChars 默认 600 字（env=" + Budget.MAX_CHARS_ENV + "），提示词写明同一数字"
);

{
  const previous = process.env[Budget.MAX_CHARS_ENV];
  try {
    process.env[Budget.MAX_CHARS_ENV] = "320";
    const overridden = Budget.resolveMaxChars() === 320 && Budget.guidanceFor("MiniMax-M3").text.indexOf("320") >= 0;
    process.env[Budget.MAX_CHARS_ENV] = "not-a-number";
    const invalid = Budget.resolveMaxChars() === Budget.DEFAULT_MAX_CHARS;
    process.env[Budget.MAX_CHARS_ENV] = "-5";
    const negative = Budget.resolveMaxChars() === Budget.DEFAULT_MAX_CHARS;
    ok(
      overridden && invalid && negative,
      "环境变量 SOCRATOPIA_TEACHING_MAX_CHARS 可覆盖（320 生效），非法值/负值回退 600"
    );
  } finally {
    if (previous === undefined) delete process.env[Budget.MAX_CHARS_ENV];
    else process.env[Budget.MAX_CHARS_ENV] = previous;
  }
}

/* ------------------------------------------------------------------ *
 * 3. 非 adaptive 家族：提示词与输出逐字节不变
 * ------------------------------------------------------------------ */
const LONG_TEXT = PROSE + "\n\n" + CLOSING_QUESTION;
const deepSeekText = "DeepSeek-V4.1-Flash";
const deepSeekBackstop = Budget.backstopForModel(deepSeekText, LONG_TEXT, { maxChars: Budget.BACKSTOP_CHARS });
ok(
  deepSeekBackstop.text === LONG_TEXT &&
    deepSeekBackstop.fired === false &&
    deepSeekBackstop.changed === false,
  "非 adaptive 家族（DeepSeek）输出逐字节不变：backstopForModel 原样返回（fired=false）"
);

{
  const prompt = "## 当前教材内容\n--- 第 47 页 ---\n原文一句。";
  const guidance = Budget.guidanceFor(deepSeekText);
  const turn = L2.buildTurn({ model: deepSeekText, promptText: prompt, learnerText: "poll 阶段做什么？" });
  ok(
    guidance.text === "" &&
      guidance.maxChars === 0 &&
      turn.promptText === prompt &&
      turn.frameText === "",
    "非 adaptive 家族（DeepSeek）提示词逐字节不变：预算指引为空，L2 窗口不改一个字节"
  );
}

/* ------------------------------------------------------------------ *
 * 4. 围栏感知：截断点绝不落在围栏内部
 * ------------------------------------------------------------------ */
{
  // 围栏横跨 600 字预算边界：一个按字符切的实现会把围栏切成两半。
  const prefix = "结论：事件循环的阶段顺序是 timers、poll、check、close。".repeat(12);
  const text = prefix + "\n\n" + FENCE + "\n\n" + PROSE;
  const fenceStart = text.indexOf("```svg");
  const fenceEnd = text.indexOf("```", fenceStart + 3) + 3;
  const result = Sanitizer.clampToBudget(text, { maxChars: 600 });
  ok(
    (result.cut <= fenceStart || result.cut >= fenceEnd) &&
      result.text.indexOf("```svg") >= 0 &&
      result.text.indexOf("</svg>\n```") >= 0,
    "围栏感知：截断点绝不落在 ``` 围栏内部（cut=" + result.cut + "，围栏区间 " + fenceStart + "-" + fenceEnd + "），围栏完整保留"
  );
}

{
  // 2026-11-17 (WP-N4, defect P2-7): a pathological fence used to abort the
  // cut walk with `return prevEnd`, so the cut jumped BACKWARDS (3987 -> 4 in
  // the field run) and the stream lost everything it had already sent. A fence
  // is atomic and exempt, so it is kept whole and the cut only moves forward.
  const huge = "```svg\n" + "Y".repeat(5000) + "\n```";
  const text = "先画一张图。\n\n" + huge + "\n\n" + PROSE + "\n\n" + CLOSING_QUESTION;
  const fenceStart = text.indexOf("```svg");
  const fenceEnd = text.indexOf("```", fenceStart + 3) + 3;
  const result = Sanitizer.clampToBudget(text, { maxChars: 600 });
  ok(
    result.cut >= fenceEnd &&
      result.text.indexOf("```svg") >= 0 &&
      result.text.indexOf("YYYY") >= 0 &&
      result.text.indexOf("关于「事件循环阶段顺序」") >= 0,
    "围栏感知：超过上限的围栏整块保留、切点只前进（cut=" + result.cut + " >= 围栏终点 " + fenceEnd + "），收尾问句仍在"
  );
}

/* ------------------------------------------------------------------ *
 * 5. 协议完整：[下课] 标记与 asset:// / interactive:// 锚点
 * ------------------------------------------------------------------ */
{
  const text =
    "先记住这个标记。\n\n[下课]\n\nasset://figure-42\n\ninteractive://demo-7\n\n" + PROSE;
  const result = Sanitizer.clampToBudget(text, { maxChars: 600 });
  const anchorsFree =
    Sanitizer.countBudgetChars("asset://figure-42", { maxChars: 600 }) === 0 &&
    Sanitizer.countBudgetChars("interactive://demo-7", { maxChars: 600 }) === 0;
  ok(
    result.text.indexOf("[下课]") >= 0 &&
      result.text.indexOf("asset://figure-42") >= 0 &&
      result.text.indexOf("interactive://demo-7") >= 0 &&
      anchorsFree,
    "协议完整：[下课] 标记与 asset:// / interactive:// 锚点不被截断破坏，且锚点不消耗正文预算"
  );
}

/* ------------------------------------------------------------------ *
 * 6. 引用三元组不计入预算
 * ------------------------------------------------------------------ */
{
  const citationOnly = Sanitizer.countBudgetChars(CITATION, { maxChars: 600 });
  ok(
    citationOnly === 0,
    "引用三元组（原文 + 译文 + 页码）不计入预算：单独计数=" + citationOnly + " 字（引用长度 " +
      CITATION.length + " 字）"
  );
  const withCitation = Sanitizer.clampToBudget(CITATION + "\n\n" + PROSE, { maxChars: 600 });
  const proseOnly = Sanitizer.clampToBudget(PROSE, { maxChars: 600 });
  ok(
    withCitation.text.indexOf("原文（第 47 页）") >= 0 &&
      withCitation.text.indexOf("译文：the phases run strictly in sequence.") >= 0 &&
      withCitation.kept.length > proseOnly.kept.length,
    "引用三元组在夹取后仍完整保留在正文里（含原文 + 译文 + 页码）"
  );
}

/* ------------------------------------------------------------------ *
 * 7. 收尾问句留在最后一句，截断提示在问句之前
 * ------------------------------------------------------------------ */
{
  const text = PROSE + "\n\n" + CLOSING_QUESTION;
  const result = Sanitizer.clampToBudget(text, { maxChars: 600 });
  ok(
    /[？?]\s*$/.test(result.text) &&
      result.text.indexOf("关于「事件循环阶段顺序」") >= 0 &&
      result.tail.length > 0 &&
      result.tail.indexOf("关于「事件循环阶段顺序」") >= 0,
    "收尾问句留在最后一句（tail=" + JSON.stringify(result.tail) + "）"
  );
  ok(
    result.text.indexOf("已截断") < 0 &&
      result.text.indexOf("截断") < 0 &&
      /[？?]\s*$/.test(result.text),
    "兜底不写任何提示语：用户可见文本里没有「已截断」这类治理文案，收尾问句仍是最后一句"
  );
}

/* ------------------------------------------------------------------ *
 * 8. 段落 / 句子边界回退
 * ------------------------------------------------------------------ */
{
  const result = Sanitizer.clampToBudget(PROSE, { maxChars: 600 });
  const paragraphs = result.kept.trim().split(/\n{2,}/).filter(Boolean);
  ok(
    paragraphs.length > 0 &&
      paragraphs.every((block) => /[。！？]$/.test(block.trim())) &&
      PROSE.indexOf(paragraphs[0]) === 0,
    "段落边界回退：保留的每一段都是完整段落（没有半句），" + paragraphs.length + " 段"
  );
}
{
  const result = Sanitizer.clampToBudget(ONE_PARAGRAPH, { maxChars: 600 });
  ok(
    result.cut > 0 &&
      ONE_PARAGRAPH.charAt(result.cut - 1) === "。" &&
      /[。！？]$/.test(result.kept.trim()),
    "句子边界回退：截断点落在句末（cut=" + result.cut + "，前一个字符是句号），不切在句子中间"
  );
}

/* ------------------------------------------------------------------ *
 * 9. 预算上限：600 字正文 + 200 字问句预留
 * ------------------------------------------------------------------ */
{
  const text = PROSE + "\n\n" + CLOSING_QUESTION;
  const result = Sanitizer.clampToBudget(text, { maxChars: 600 });
  ok(
    result.kept.length <= 600 &&
      result.tail.length <= Sanitizer.CLAMP_TAIL_RESERVE &&
      result.text.length <= 600 + Sanitizer.CLAMP_TAIL_RESERVE + 64,
    "预算上限：正文 <= 600 字（" + result.kept.length + "），问句 <= " + Sanitizer.CLAMP_TAIL_RESERVE +
      " 字（" + result.tail.length + "），整条回复 " + result.text.length + " 字"
  );
}

/* ------------------------------------------------------------------ *
 * 10. 编译路由接线：流式与收尾两处都走夹取
 * ------------------------------------------------------------------ */
{
  const route = fs.readFileSync(ROUTE_PATH, "utf8");
  const backstopIdx = route.indexOf("backstopForModel(aj,");
  const guarded = (idx) =>
    idx >= 0 && route.slice(Math.max(0, idx - 200), idx).indexOf("_clampOn&&_clampMod") >= 0;
  ok(
    route.indexOf("global.__TEACHING_LENGTH_BUDGET__") >= 0 &&
      route.indexOf("isBudgetModel(aj)") >= 0 &&
      route.indexOf("clampCutForModel") < 0 &&
      route.indexOf("clampForModel") < 0 &&
      route.indexOf("[reply-backstop] fired conv=") >= 0 &&
      backstopIdx >= 0 &&
      guarded(backstopIdx),
    "编译路由接线：可见夹取已下线（clampCutForModel/clampForModel 0 命中），隐形兜底走 backstopForModel 且带日志"
  );
}

/* ------------------------------------------------------------------ *
 * 11. 写路径复用：lib/assets/intents.js 的 sanitizeReply 复用同一套夹取逻辑
 * ------------------------------------------------------------------ */
{
  const intentsSrc = fs.readFileSync(INTENTS_PATH, "utf8");
  const resolvedFromIntents = path.resolve(path.dirname(INTENTS_PATH), "..", "adaptive", "reply-sanitizer.js");
  const text = PROSE + "\n\n" + CLOSING_QUESTION;
  const viaSanitize = Sanitizer.sanitizeReply(text, { maxChars: 600 });
  const viaClamp = Sanitizer.clampToBudget(text, { maxChars: 600 });
  ok(
    /require\("\.\.\/adaptive\/reply-sanitizer\.js"\)/.test(intentsSrc) &&
      /ReplySanitizer\.sanitizeReply\(/.test(intentsSrc) &&
      resolvedFromIntents === path.resolve(SANITIZER_PATH) &&
      viaSanitize.text === viaClamp.text &&
      typeof Sanitizer.clampToBudget === "function",
    "写路径复用：intents.js 的 sanitizeReply 与编译路由用的是同一个 reply-sanitizer 模块（同一实现，输出逐字节一致）"
  );
}

assert.strictEqual(checks, 17, "FAIL: 断言数必须正好 17（实际 " + checks + "）");
console.log("classroom-verify-length-budget: PASS (" + checks + " checks)");
process.exit(0);
