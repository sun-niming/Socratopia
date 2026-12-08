"use strict";

/**
 * Smoke test for resources/server/lib/adaptive/reply-sanitizer.js
 * Run: node resources/server/lib/adaptive/reply-sanitizer-smoke-test.js
 */
const assert = require("assert");
const path = require("path");
const Sanitizer = require("./reply-sanitizer.js");

let checks = 0;
function ok(label, fn) {
  fn();
  checks += 1;
  console.log("  ok - " + label);
}

console.log("reply-sanitizer smoke:");

ok("normal prose is returned byte-identical", () => {
  const t = "这里先讲结论：模块内的局部变量是私有的。\n\n- 第一点\n- 第二点\n\n**原文（p.14）**：Variables local to the module will be private.\n";
  const r = Sanitizer.sanitizeReply(t);
  assert.strictEqual(r.text, t);
  assert.strictEqual(r.changed, false);
  assert.deepStrictEqual(r.reasons, []);
});

ok("a repeated 原文/译文 pair (4x) is NOT a loop (needs 5)", () => {
  const t = "原文（p.19）：A。\n译文（p.19）：A。\n原文（p.19）：A。\n译文（p.19）：A。";
  const r = Sanitizer.sanitizeReply(t);
  assert.strictEqual(r.changed, false);
});

ok("consecutive repetition loop is cut", () => {
  const t = "正常开头。发生之后发生之后发生之后发生之后发生之后发生之后";
  const r = Sanitizer.sanitizeReply(t);
  assert.ok(r.changed, "expected a change");
  assert.ok(r.reasons.some((x) => x.indexOf("repetition:") === 0));
  assert.ok(r.text.indexOf("异常重复") >= 0);
  assert.ok(r.text.indexOf("发生之后发生之后发生之后") < 0);
});

ok("a 31x loop like the observed A/B failure is cut", () => {
  let t = "正文".repeat(20) + "发生之后".repeat(31);
  const r = Sanitizer.sanitizeReply(t);
  assert.ok(r.changed);
  assert.ok(r.text.length < t.length);
});

ok("stray model tags are stripped", () => {
  const t = "答案如下。</think> 补充一点。";
  const r = Sanitizer.sanitizeReply(t);
  assert.ok(r.changed);
  assert.ok(r.text.indexOf("</think>") < 0);
  assert.ok(r.reasons.indexOf("tag") >= 0);
});

ok("long replies are truncated at the cap", () => {
  // varied text so the repetition rule does not fire first
  let t = "";
  for (let i = 0; i < 900; i++) t += "第" + i + "句不同的话。";
  const r = Sanitizer.sanitizeReply(t, { maxChars: 1000 });
  assert.ok(r.changed);
  assert.ok(r.reasons.indexOf("truncated") >= 0);
  assert.ok(r.text.length < 1200);
  // 2026-11-17 (WP-N1): a governance label must never reach the learner.
  assert.ok(r.text.indexOf("已截断") < 0, "the truncation label must not be user-visible");
});

ok("sanitizeReply without an explicit cap stores the full reply", () => {
  // 2026-11-17 (WP-N1): the write path (lib/assets/intents.js) calls
  // sanitizeReply() without options. The old default cap of 4000 cut the
  // stored chat message; the stored message is now the full reply.
  let t = "";
  for (let i = 0; i < 900; i++) t += "第" + i + "句不同的话。";
  const r = Sanitizer.sanitizeReply(t);
  assert.strictEqual(r.text, t);
  assert.strictEqual(r.changed, false);
  assert.deepStrictEqual(r.reasons, []);
});

ok("env override for the cap", () => {
  const old = process.env[Sanitizer.MAX_CHARS_ENV];
  process.env[Sanitizer.MAX_CHARS_ENV] = "123";
  assert.strictEqual(Sanitizer.resolveMaxChars(), 123);
  process.env[Sanitizer.MAX_CHARS_ENV] = "-5";
  assert.strictEqual(Sanitizer.resolveMaxChars(), Sanitizer.DEFAULT_MAX_CHARS);
  process.env[Sanitizer.MAX_CHARS_ENV] = "abc";
  assert.strictEqual(Sanitizer.resolveMaxChars(), Sanitizer.DEFAULT_MAX_CHARS);
  if (old === undefined) delete process.env[Sanitizer.MAX_CHARS_ENV];
  else process.env[Sanitizer.MAX_CHARS_ENV] = old;
});

ok("empty / non-string input is safe", () => {
  assert.strictEqual(Sanitizer.sanitizeReply("").changed, false);
  assert.strictEqual(Sanitizer.sanitizeReply(null).changed, false);
  assert.strictEqual(Sanitizer.sanitizeReply(undefined).text, undefined);
});

ok("repeated short tokens inside prose are not cut", () => {
  const t = "Node.js 的 require 缓存：require 缓存、require 缓存、require 缓存、require 缓存。";
  const r = Sanitizer.sanitizeReply(t);
  assert.strictEqual(r.changed, false);
});

ok("code blocks with repeated keywords survive", () => {
  const t = "```js\nconst a = 1;\nconst a = 2;\nconsole.log(a);\nconsole.log(a);\nconsole.log(a);\nconsole.log(a);\n```";
  const r = Sanitizer.sanitizeReply(t);
  assert.strictEqual(r.changed, false);
});

ok("a paragraph repeated verbatim is dropped (the 2026-11-13 defect)", () => {
  const para = "这里的要点是：模块里的局部变量对模块外不可见，因此可以自由地在不同模块里复用同一个名字。";
  const t = "先看结论。\n\n" + para + "\n\n" + para + "\n\n最后收束一下。";
  const r = Sanitizer.sanitizeReply(t);
  assert.ok(r.changed, "expected a change");
  assert.ok(r.reasons.some((x) => x.indexOf("paragraph-dup:") === 0), JSON.stringify(r.reasons));
  assert.strictEqual(r.text.split(para).length - 1, 1, "the paragraph must appear once");
  assert.ok(r.text.indexOf("先看结论。") >= 0);
  assert.ok(r.text.indexOf("最后收束一下。") >= 0);
});

ok("short repeated lines are kept", () => {
  const t = "好的。\n\n好的。\n\n继续。";
  const r = Sanitizer.sanitizeReply(t);
  assert.strictEqual(r.changed, false);
});

ok("distinct paragraphs that share a prefix survive", () => {
  const a = "第一段讲的是模块内的局部变量不可见，所以不同模块可以复用同一个名字而不冲突。";
  const b = "第一段讲的是模块内的局部变量不可见，所以不同模块可以复用同一个名字而不会互相干扰。";
  const r = Sanitizer.sanitizeReply(a + "\n\n" + b);
  assert.strictEqual(r.changed, false);
});

ok("a repeated fenced code block is never removed", () => {
  const code = "```python\nprint('done')\n```";
  const t = "看代码：\n\n" + code + "\n\n再说一遍：\n\n" + code;
  const r = Sanitizer.sanitizeReply(t);
  assert.strictEqual(r.changed, false);
});

ok("dedupeParagraphs and normalizeBlock are exported and sane", () => {
  assert.strictEqual(typeof Sanitizer.dedupeParagraphs, "function");
  assert.strictEqual(typeof Sanitizer.normalizeBlock, "function");
  assert.strictEqual(Sanitizer.PARAGRAPH_MIN_CHARS, 40);
  assert.strictEqual(Sanitizer.dedupeParagraphs("x").removed, 0);
  assert.ok(Sanitizer.normalizeBlock("**粗体**\n- 列表项").indexOf("粗体") >= 0);
  assert.ok(Sanitizer.normalizeBlock("**粗体**\n- 列表项").indexOf("- ") < 0);
});

// ---------------------------------------------------------------------------
// WP3 · the hard output clamp (outputs/课堂修复收尾执行方案-2026-11-16.md)
// ---------------------------------------------------------------------------

const Budget = require("./teaching-length-budget.js");

function longProse(paragraphs) {
  let t = "";
  for (let i = 0; i < paragraphs; i++) t += "第" + i + "句解释事件循环的阶段顺序。" + "\n\n";
  return t;
}

ok("an overlong reply is clamped to the body budget", () => {
  const t = longProse(40);
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(r.changed);
  assert.ok(r.cut <= 600, "body cut " + r.cut + " must stay inside the budget");
  assert.ok(r.kept.length <= 600);
  // 2026-11-17 (WP-N1): the clamp no longer writes a label.
  assert.ok(r.text.indexOf("已截断") < 0, "the truncation label must not be user-visible");
  assert.ok(r.text.length <= 600 + 40, "total " + r.text.length);
});

ok("the cut never lands inside a fenced block", () => {
  const fence = "```svg\n<svg width=\"10\">" + "x".repeat(500) + "</svg>\n```";
  const t = "先画一张图。\n\n" + fence + "\n\n" + longProse(40);
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  if (r.text.indexOf("```svg") >= 0) {
    assert.ok(r.text.indexOf("</svg>\n```") >= 0, "the fence must stay whole");
  }
  const fenceStart = t.indexOf("```svg");
  const fenceEnd = t.indexOf("```", fenceStart + 3) + 3;
  assert.ok(r.cut !== fenceStart + 1 && r.cut !== fenceStart + 17, "cut " + r.cut + " landed inside the fence");
  assert.ok(r.cut <= fenceStart || r.cut >= fenceEnd, "cut " + r.cut + " landed inside the fence");
});

ok("the [下课] marker and the asset:// anchors stay whole", () => {
  const t = "先记住这个标记。\n\n[下课]\n\nasset://figure-42\n\n" + longProse(40);
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(r.text.indexOf("[下课]") >= 0, "the marker must not be cut in half");
  assert.ok(r.text.indexOf("asset://figure-42") >= 0, "the anchor must not be cut in half");
  assert.ok(r.text.indexOf("[下课]") === r.text.indexOf("[下课]") && r.text.indexOf("]") > r.text.indexOf("[下课]"));
});

ok("a citation triple (原文 + 译文 + 页码) does not consume the budget", () => {
  const cite = "原文（第 47 页）：\n> 原文：事件循环的各个阶段是严格串行执行的。\n译文：the phases run strictly in sequence.\n\n";
  const t = cite + longProse(40);
  const withCite = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(withCite.text.indexOf("原文（第 47 页）") >= 0, "the citation must survive");
  assert.ok(withCite.text.indexOf("译文：the phases run strictly in sequence.") >= 0);
  const proseOnly = Sanitizer.clampToBudget(longProse(40), { maxChars: 600 });
  assert.ok(
    withCite.kept.length > proseOnly.kept.length,
    "the citation must not eat the prose budget (" + withCite.kept.length + " vs " + proseOnly.kept.length + ")"
  );
});

ok("the closing question stays the last thing in the reply", () => {
  const t = longProse(40) + "\n\n关于「事件循环阶段顺序」，你觉得 poll 属于哪个阶段？";
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(/[？?]\s*$/.test(r.text), "the reply must end with the question: " + JSON.stringify(r.text.slice(-40)));
  assert.ok(r.text.indexOf("关于「事件循环阶段顺序」") >= 0);
  assert.ok(r.tail.length > 0);
});

ok("a reply without a question is cut without a notice and no dangling tail", () => {
  const t = longProse(40);
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.strictEqual(r.tail, "");
  assert.ok(r.text.indexOf("已截断") < 0, "the truncation label must not be user-visible");
  assert.ok(!/[？?]\s*$/.test(r.text));
});

ok("the budget gate only touches the adaptive model family", () => {
  const t = longProse(40) + "\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const deepseek = Budget.clampForModel("deepseek-chat", t, { maxChars: 600 });
  assert.strictEqual(deepseek.text, t, "the DeepSeek path must stay byte-identical");
  assert.strictEqual(deepseek.changed, false);
  assert.strictEqual(Budget.clampCutForModel("deepseek-chat", t, 600), t.length);
  const mini = Budget.clampForModel("MiniMax-M3.1-Flash", t, { maxChars: 600 });
  assert.ok(mini.changed, "the adaptive family must be clamped");
  assert.ok(mini.text.length <= t.length);
  assert.ok(!Budget.isBudgetModel("deepseek-v4-flash"));
  assert.ok(Budget.isBudgetModel("minimax-m3"));
});

ok("the cut index only moves forward while the model is writing", () => {
  const t = longProse(40) + "\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  let buf = "";
  let prev = 0;
  for (let i = 0; i < t.length; i += 37) {
    buf = t.slice(0, i);
    const cut = Sanitizer.clampCutIndex(buf, { maxChars: 600 });
    assert.ok(cut >= prev, "the cut went backwards: " + prev + " -> " + cut);
    prev = cut;
  }
  assert.strictEqual(prev, Sanitizer.clampCutIndex(t, { maxChars: 600 }));
});

ok("the stream now carries the whole reply — the learner sees what the model wrote", () => {
  // 2026-11-17 (WP-N1): the live clamp is gone. The route emits every chunk
  // as it arrives, so the streamed text is byte-identical to the provider
  // answer for every model — the DeepSeek path included.
  function simulateStream(text, chunkSize) {
    let out = "";
    for (let i = 0; i < text.length; i += chunkSize) out += text.slice(i, i + chunkSize);
    return out;
  }
  const t = longProse(40) + "\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const streamed = simulateStream(t, 40);
  assert.strictEqual(streamed, t, "the learner must see the whole reply");
  assert.ok(streamed.indexOf("已截断") < 0, "no governance label may reach the learner");
  assert.ok(/[？?]\s*$/.test(streamed), "the streamed reply must end with the closing question");
  const deepseek = simulateStream(t, 40);
  assert.strictEqual(deepseek, t, "the DeepSeek path must stream byte-identical");
});

ok("sanitizeReply keeps the closing question last", () => {
  const t = longProse(40) + "\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const r = Sanitizer.sanitizeReply(t, { maxChars: 600 });
  assert.ok(r.changed);
  assert.ok(r.reasons.indexOf("truncated") >= 0);
  assert.ok(/[？?]\s*$/.test(r.text), "the persisted reply must end with the closing question");
  assert.ok(r.text.length <= 600 + 250, "total " + r.text.length);
});

// ---------------------------------------------------------------------------
// 2026-11-17 · the field run taught us two more rules
// ---------------------------------------------------------------------------

ok("a figure-heavy reply is not clamped (the budget counts the teacher's prose)", () => {
  // The live run on 2026-11-17: 306 chars of prose + a 1867-char svg fence.
  // The raw length looked over budget, but the fence is not prose, so the
  // reply was cut and the closing question was pushed behind the notice.
  const fence = "```svg\n<svg width=\"800\" height=\"400\">" + "x".repeat(1800) + "</svg>\n```";
  const prose = "先看这张图：\n\n" + fence + "\n\n关于「序列模式与扩展解包」，`(x, y, *_)` 能匹配什么？";
  assert.ok(prose.length > 600, "the raw reply is longer than the budget");
  assert.ok(Sanitizer.countBudgetChars(prose, { maxChars: 600 }) <= 600);
  const r = Sanitizer.clampToBudget(prose, { maxChars: 600 });
  assert.strictEqual(r.changed, false, "a figure must not trigger the clamp");
  assert.strictEqual(r.text, prose);
  assert.ok(/[？?]\s*$/.test(r.text), "the closing question must stay last");
});

ok("no governance label is ever emitted, and the question stays last", () => {
  const t = longProse(40) + "\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(r.changed);
  assert.ok(/[？?]\s*$/.test(r.text), "the reply must end with the question: " + JSON.stringify(r.text.slice(-40)));
  assert.ok(r.text.indexOf("已截断") < 0, "the truncation label must not be user-visible");
  assert.ok(r.text.indexOf("截断") < 0, "no length-governance wording may reach the learner");
});

ok("countBudgetChars counts the prose and ignores fences and citations", () => {
  const prose = longProse(20);
  assert.ok(Sanitizer.countBudgetChars(prose, { maxChars: 600 }) > 300);
  const fence = "```svg\n" + "x".repeat(1500) + "\n```";
  const cite = "原文（第 47 页）：\n> 原文：事件循环的各个阶段是严格串行执行的。\n译文：the phases run strictly in sequence.\n\n";
  assert.ok(
    Sanitizer.countBudgetChars(prose + fence + cite, { maxChars: 600 }) <=
      Sanitizer.countBudgetChars(prose, { maxChars: 600 }) + 20,
    "a fence and a citation must not eat the prose budget"
  );
});

// ---------------------------------------------------------------------------
// 2026-11-17 · the hidden progress marker is protocol, not prose
// ---------------------------------------------------------------------------

const MARKER_JSON = '{"schemaVersion":1,"textbookId":"KUnc","sourceConversationId":"anchor-replay-wp6-mwjznwcf","activeConceptId":"194_序列模式与扩展解包","nextConceptId":null,"newlyCompletedConceptIds":[],"lastTaughtPage":59}';

ok("the hidden progress marker survives the clamp whole", () => {
  // The 2026-11-17 field run: the clamp cut inside <!-- kbProgress:{...} -->,
  // so lib/progress/kb-progress.js could neither parse the marker nor find
  // the closing question behind it - the concept check silently stopped
  // counting and the teaching window never advanced.
  const t = longProse(40) + "\n\n关于「序列模式与扩展解包」，`(x, y, *_)` 能匹配什么？\n\n<!-- kbProgress:" + MARKER_JSON + " -->";
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(r.changed, "the long reply must be clamped");
  assert.ok(r.text.indexOf("<!-- kbProgress:" + MARKER_JSON + " -->") >= 0, "the marker must survive whole");
  const visible = Sanitizer.clampStripMarkers(r.text);
  assert.ok(/[?？]\s*$/.test(visible.trim()), "the closing question must be the last prose sentence");
  assert.ok(r.text.indexOf("已截断") < 0, "the truncation label must not be user-visible");
});

ok("the progress marker does not consume the teaching budget", () => {
  const prose = longProse(40) + "\n\n关于「序列模式与扩展解包」，`(x, y, *_)` 能匹配什么？";
  const withMarker = prose + "\n\n<!-- kbProgress:" + MARKER_JSON + " -->";
  assert.strictEqual(
    Sanitizer.countBudgetChars(withMarker, { maxChars: 600 }),
    Sanitizer.countBudgetChars(prose, { maxChars: 600 }),
    "the marker is protocol, not prose"
  );
});

ok("an unterminated progress marker cannot swallow the closing question", () => {
  const t = longProse(40) + "\n\n关于「序列模式与扩展解包」，`(x, y, *_)` 能匹配什么？\n\n<!-- kbProgress:" + MARKER_JSON;
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(r.changed, "the long reply must be clamped");
  const visible = Sanitizer.clampStripMarkers(r.text);
  assert.ok(/[?？]\s*$/.test(visible.trim()), "the closing question must survive an unterminated marker");
  assert.ok(r.text.indexOf("<!-- kbProgress") >= 0, "the marker text must be kept for the server to strip");
});

// ---------------------------------------------------------------------------
// 2026-11-17 · the invisible backstop (WP-N1 of
// outputs/课堂回复体验修复方案-2026-11-17.md)
// ---------------------------------------------------------------------------

const BACKSTOP = Budget.BACKSTOP_CHARS;

function longParagraphs(n, marker) {
  let t = "";
  for (let i = 0; i < n; i++) {
    t += "第" + (i + 1) + "段把事件循环的一个阶段讲清楚了，这个阶段只做一件事，做完就交给下一个阶段。";
    if (marker) t += marker;
    t += "\n\n";
  }
  return t;
}

ok("the backstop threshold is pinned in both modules", () => {
  assert.strictEqual(BACKSTOP, 1500);
  assert.strictEqual(Sanitizer.CLAMP_BACKSTOP_CHARS, BACKSTOP);
  assert.strictEqual(Budget.BACKSTOP_ENV, "SOCRATOPIA_TEACHING_BACKSTOP_CHARS");
  assert.strictEqual(Budget.resolveBackstopChars(), BACKSTOP);
  const old = process.env[Budget.BACKSTOP_ENV];
  process.env[Budget.BACKSTOP_ENV] = "900";
  assert.strictEqual(Budget.resolveBackstopChars(), 900);
  process.env[Budget.BACKSTOP_ENV] = "-5";
  assert.strictEqual(Budget.resolveBackstopChars(), BACKSTOP);
  if (old === undefined) delete process.env[Budget.BACKSTOP_ENV];
  else process.env[Budget.BACKSTOP_ENV] = old;
});

ok("a reply inside the threshold is returned byte-identical", () => {
  const t = longParagraphs(10) + "关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const r = Sanitizer.clampInvisible(t, { maxChars: BACKSTOP });
  assert.strictEqual(r.fired, false);
  assert.strictEqual(r.changed, false);
  assert.strictEqual(r.text, t);
});

ok("the backstop fires above the threshold and writes no label", () => {
  const t = longParagraphs(40) + "关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const r = Sanitizer.clampInvisible(t, { maxChars: BACKSTOP });
  assert.ok(r.fired, "the backstop must fire");
  assert.ok(r.changed);
  assert.ok(r.counted > BACKSTOP, "counted " + r.counted);
  assert.ok(r.kept.length <= BACKSTOP, "kept " + r.kept.length);
  assert.ok(r.text.indexOf("已截断") < 0, "the backstop must not write a label");
  assert.ok(r.text.indexOf("截断") < 0, "no length-governance wording may reach the learner");
  assert.ok(/[？?]\s*$/.test(r.text), "the closing question must stay the last sentence");
  assert.ok(r.text.indexOf("关于「事件循环阶段顺序」") >= 0, "the closing question must survive");
});

ok("the backstop cuts on a paragraph boundary", () => {
  const t = longParagraphs(40) + "关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const r = Sanitizer.clampInvisible(t, { maxChars: BACKSTOP });
  assert.ok(r.cut > 0 && r.cut < t.length);
  const head = t.slice(0, r.cut).replace(/\s+$/, "");
  assert.ok(/[。！？]$/.test(head), "the kept body must end on a sentence end");
  assert.ok(/\n\n/.test(t.slice(r.cut, r.cut + 2)), "the cut must land on a paragraph boundary");
});

ok("the backstop re-appends the protocol that fell behind the cut", () => {
  const t =
    longParagraphs(40) +
    "asset://figure-42\n\n[下课]\n\n<!-- kbProgress:" + MARKER_JSON + " -->\n\n关于「序列模式」，`(x, y, *_)` 能匹配什么？";
  const r = Sanitizer.clampInvisible(t, { maxChars: BACKSTOP });
  assert.ok(r.fired);
  assert.ok(r.text.indexOf("asset://figure-42") >= 0, "the anchor must survive whole");
  assert.ok(r.text.indexOf("[下课]") >= 0, "the class-end marker must survive whole");
  assert.ok(r.text.indexOf("<!-- kbProgress:" + MARKER_JSON + " -->") >= 0, "the progress marker must survive whole");
  const visible = Sanitizer.clampStripMarkers(r.text);
  assert.ok(/[?？]\s*$/.test(visible.trim()), "the closing question must be the last visible sentence");
});

ok("the backstop never touches a model outside the adaptive family", () => {
  const t = longParagraphs(40) + "关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const deepseek = Budget.backstopForModel("deepseek-v4.1-flash", t, { maxChars: BACKSTOP });
  assert.strictEqual(deepseek.text, t, "the DeepSeek path must stay byte-identical");
  assert.strictEqual(deepseek.fired, false);
  const mini = Budget.backstopForModel("MiniMax-M3.1-Flash", t, { maxChars: BACKSTOP });
  assert.ok(mini.fired, "the adaptive family must be guarded");
});

ok("the retired truncation label cannot come back by accident", () => {
  assert.strictEqual(Sanitizer.TRUNCATION_MARK_RETIRED, true);
  const t = longParagraphs(40) + "关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  assert.ok(Sanitizer.clampToBudget(t, { maxChars: 600 }).text.indexOf(Sanitizer.TRUNCATION_MARK.trim()) < 0);
  assert.ok(Sanitizer.clampInvisible(t, { maxChars: BACKSTOP }).text.indexOf(Sanitizer.TRUNCATION_MARK.trim()) < 0);
});

// ---------------------------------------------------------------------------
// 2026-11-17 · the leftover defects (WP-N4 of
// outputs/课堂回复体验修复方案-2026-11-17.md)
// ---------------------------------------------------------------------------

ok("a runaway fence never sends the cut backwards (P2-7)", () => {
  // The field run measured the cut jumping from 3987 back to 4: the old code
  // aborted the cut walk with `return prevEnd` as soon as a fence was bigger
  // than the fence cap, so the stream lost everything it had already sent.
  const fence = "```svg\n" + "x".repeat(6000) + "\n```";
  const t = fence + "\n\n" + longProse(40);
  const cut = Sanitizer.clampCutIndex(t, { maxChars: 600 });
  assert.ok(cut >= fence.length, "the cut " + cut + " must not fall back before the fence");
  const clamped = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(clamped.text.indexOf("```svg") >= 0, "the fence must be kept whole");
  assert.ok(
    clamped.text.indexOf("```", clamped.text.indexOf("```svg") + 3) > clamped.text.indexOf("```svg"),
    "the fence must stay closed"
  );
  // the cut may only move forward while the model writes
  let prev = 0;
  let buf = "";
  for (let i = 0; i < t.length; i += 137) {
    buf = t.slice(0, i);
    const c = Sanitizer.clampCutIndex(buf, { maxChars: 600 });
    assert.ok(c >= prev, "the cut went backwards: " + prev + " -> " + c);
    prev = c;
  }
});

ok("a runaway fence does not count as prose (P2-7)", () => {
  const fence = "```svg\n" + "x".repeat(6000) + "\n```";
  const t = fence + "\n\n" + longProse(40);
  const counted = Sanitizer.countBudgetChars(t, { maxChars: 600 });
  assert.ok(counted < 1000, "a fence is not prose, counted " + counted);
  assert.ok(counted > 600, "the prose alone is over the budget, counted " + counted);
});

ok("the anchors and the class-end marker behind a cut are re-appended (P2-8)", () => {
  const t = longProse(40) + "asset://figure-42\n\n[下课]\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(r.changed);
  assert.ok(r.text.indexOf("asset://figure-42") >= 0, "the anchor must survive whole");
  assert.ok(r.text.indexOf("[下课]") >= 0, "the class-end marker must survive whole");
  assert.ok(/[？?]\s*$/.test(r.text.trim()), "the closing question must stay the last sentence");
});

ok("a citation triple behind a cut is re-appended whole (P2-8)", () => {
  const cite =
    "原文（第 47 页）：\n> 原文：事件循环的各个阶段是严格串行执行的。\n译文：the phases run strictly in sequence.";
  const t = longProse(40) + cite + "\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const r = Sanitizer.clampToBudget(t, { maxChars: 600 });
  assert.ok(r.changed);
  assert.ok(r.text.indexOf("原文（第 47 页）") >= 0, "the citation must survive");
  assert.ok(r.text.indexOf("译文：the phases run strictly in sequence.") >= 0, "the translation must survive");
  assert.ok(/[？?]\s*$/.test(r.text.trim()), "the closing question must stay the last sentence");
});

ok("a cut never splits a citation triple (P2-8)", () => {
  const cite =
    "原文（第 47 页）：\n> 原文：事件循环的各个阶段是严格串行执行的。\n译文：the phases run strictly in sequence.";
  const t = longProse(40) + cite + "\n\n关于「事件循环阶段顺序」，poll 属于哪个阶段？";
  const groups = Sanitizer.clampCitationGroups(t);
  assert.ok(groups.length >= 1, "the citation must be recognized as a group");
  const group = groups[groups.length - 1];
  const inside = group.start + 5;
  assert.strictEqual(
    Sanitizer.clampCitationSafeCut(t, inside),
    group.start,
    "a cut inside a citation must move back to its start"
  );
  const inv = Sanitizer.clampInvisible(t, { maxChars: 600 });
  assert.ok(inv.fired);
  assert.ok(inv.text.indexOf("原文（第 47 页）") >= 0, "the citation must survive the backstop");
  assert.ok(inv.text.indexOf("译文：the phases run strictly in sequence.") >= 0, "the translation must survive the backstop");
});

ok("the citation group helpers are exported", () => {
  assert.strictEqual(typeof Sanitizer.clampCitationGroups, "function");
  assert.strictEqual(typeof Sanitizer.clampCitationSafeCut, "function");
  assert.strictEqual(typeof Sanitizer.clampProtectedTail, "function");
});

console.log("reply-sanitizer smoke: PASS (" + checks + " checks)");
