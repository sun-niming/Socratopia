#!/usr/bin/env node
"use strict";

/**
 * Smoke test for lib/classroom/citation-normalizer.js (plan R4 / review G9).
 *
 * The tutor used to invent four quote shapes.  The canonical one is:
 *
 *   原文（第 80 页）："逐字原文"
 *   译文：中文
 *
 * The normalizer has to repair the worst shape (bold quote, label deleted, page
 * glued onto the translation line), stay idempotent, never invent a page number
 * and never touch prose lines.
 */

var assert = require("assert");
var Citation = require("./citation-normalizer.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

// The worst shape: no 原文 label, bold instead of a label, page on the wrong line.
var shape4 = "**\"against the compiled version to see if it's out of date and needs to be recompiled.\"**\n"
  + "译文：对照编译后的版本检查是否过期需要重新编译。（第 80 页）";

var once = Citation.normalize(shape4);
ok(once.indexOf("原文（第 80 页）") === 0, "shape ④ must become the canonical original line");
ok(once.indexOf("译文：") > 0, "the translation line survives");
ok(/译文：[^\\n]*第 80 页/.test(once) === false, "the page leaves the translation line");
ok(Citation.normalize(once) === once, "normalize must be idempotent");
ok(Citation.shapeIssues(shape4).length > 0, "the pre-repair shape must be reported");
ok(Citation.shapeIssues(once).length === 0, "the canonical shape has no shape issue");

// The canonical shape is already canonical.
var canonical = "原文（第 80 页）：\"模块只会被求值一次。\"\n译文：模块只会被求值一次。";
ok(Citation.normalize(canonical) === canonical, "the canonical shape stays untouched");

// Prose is never rewritten.
var prose = "先看一个例子。\n这句话不是引文，不该被动。";
ok(Citation.normalize(prose) === prose, "prose lines are never rewritten");

// A page number is never invented.
var noPage = "原文：\"没有页码的引文。\"\n译文：没有页码的引文。";
var noPageOut = Citation.normalize(noPage);
ok(noPageOut.indexOf("第") < 0, "no page number is invented");
ok(Citation.shapeIssues(noPage).indexOf("citation_shape_invalid") >= 0, "a missing page is reported");

// A translation without an original is an orphan.
ok(Citation.shapeIssues("译文：孤零零的译文。").indexOf("orphan_translation") >= 0, "an orphan translation is reported");

// The repaired block is parsed as the canonical shape.
var extracted = Citation.extractCitations(once);
ok(extracted.length === 1, "the citation block is found");
ok(extracted[0].page === "80", "the page is taken from the quote");
ok(extracted[0].labeled === true, "the repaired original line carries its label");
ok(extracted[0].canonical === true, "the repaired block is canonical");
ok(Citation.extractCitations(shape4)[0].canonical === false, "the raw shape ④ is not canonical");

// m01220: the translation never rides on the same line as the original.
var inline = "原文（第 12 页）：\"The interpreter raises a TypeError.\" 译文：解释器会抛出 TypeError。";
var inlineOut = Citation.normalize(inline);
ok(inlineOut === "原文（第 12 页）：\"The interpreter raises a TypeError.\"\n译文：解释器会抛出 TypeError。",
  "a one-line original+translation pair is split into two lines");
ok(Citation.shapeIssues(inline).indexOf("citation_layout_inline") >= 0, "the one-line layout is reported");
ok(Citation.shapeIssues(inlineOut).indexOf("citation_layout_inline") < 0, "the split layout is clean");

// m01220: emphasis is opt-in ("A"), and keeping it must stay idempotent.
var boldOn = Citation.normalize(shape4, { emphasis: "bold" });
ok(boldOn.indexOf('：**"') > 0, "emphasis=bold puts the quote in bold");
ok(Citation.normalize(boldOn, { emphasis: "bold" }) === boldOn, "bold normalization is idempotent");
ok(Citation.shapeIssues(boldOn).length === 0, "an emphasised quote is still canonical");
var plainOn = Citation.normalize(shape4, { emphasis: "plain" });
ok(plainOn.indexOf("**") < 0, "emphasis=plain strips a bold the model wrote");
ok(Citation.normalize(shape4).indexOf("**") > 0, "without an option the model's own bold is kept");

// Fenced text is never rewritten, even when it looks like a citation.
var fenced = "```\n原文（第 1 页）：\"x\" 译文：y\n```";
ok(Citation.normalize(fenced) === fenced, "a citation inside a fence is untouched");

// ---------------------------------------------------------------------------
// W2: the block parser (solution §5.5, twelve new cases)
// ---------------------------------------------------------------------------

// 1. "第 77 页" single line canonical.
var c77 = "原文（第 77 页）：\"逐字原文\"\n译文：中文";
ok(Citation.normalize(c77) === c77, "the 第 N 页 canonical shape stays untouched");
ok(Citation.extractCitations(c77)[0].page === "77", "第 77 页 is read as the page");
ok(Citation.extractCitations(c77)[0].canonical === true, "第 77 页 is canonical");

// 2. "p.32" label -> canonical.
var p32 = "原文（p.32）：\"逐字原文\"\n译文：中文";
ok(Citation.normalize(p32) === "原文（第 32 页）：\"逐字原文\"\n译文：中文", "p.32 becomes 第 32 页");
ok(Citation.extractCitations(p32)[0].page === "32", "p.32 is read as the page");

// 3. "p. 32", "P.32" and "（p.32）".
ok(Citation.normalize("原文（p. 32）：\"x\"\n译文：y") === "原文（第 32 页）：\"x\"\n译文：y", "p. 32 is read");
ok(Citation.normalize("原文（P.32）：\"x\"\n译文：y") === "原文（第 32 页）：\"x\"\n译文：y", "P.32 is read");
ok(Citation.normalize("原文（p.32）：\"x\"\n译文：y") === "原文（第 32 页）：\"x\"\n译文：y", "（p.32） is read");

// 4. A page range keeps the start page and remembers the end.
var range = "原文（第 19-20 页）：\"x\"\n译文：y";
var rangeOut = Citation.normalize(range);
ok(rangeOut === range, "a page range survives unchanged");
var rangeCite = Citation.extractCitations(rangeOut)[0];
ok(rangeCite.page === "19", "a range reports its start page");
ok(rangeCite.pageEnd === "20", "a range reports its end page");
ok(rangeCite.pageLabel === "19-20", "a range reports its label");

// 5. heading + inner label + blockquote (case A / F).
var headingA = "**原文**（p.25）：\n\n> 原文：*When main.js loads a.js.*\n>\n> 译文：当 main.js 加载 a.js。";
var headingAOut = Citation.normalize(headingA);
ok(headingAOut === "原文（第 25 页）：\"*When main.js loads a.js.*\"\n译文：当 main.js 加载 a.js。",
  "a heading with a blockquote pair is merged into the canonical shape");
ok(headingAOut.indexOf(">") < 0, "the blockquote markers are gone");
var headingF = "**教材原文**（p.20）：\n\n原文：\"逐字原文\"\n译文：中文";
ok(Citation.normalize(headingF) === "原文（第 20 页）：\"逐字原文\"\n译文：中文",
  "a heading with an inner label is merged into the canonical shape");
var headingRange = "**教材原文**（p.19-20）：\n\n> 原文：*When main.js loads a.js.*\n>\n> 译文：当 main.js 加载 a.js。";
ok(Citation.normalize(headingRange) === "原文（第 19-20 页）：\"*When main.js loads a.js.*\"\n译文：当 main.js 加载 a.js。",
  "a heading with a page range is merged into the canonical shape");

// 6. The page at the end of the quote body.
var tailPage = "原文：\"*逐字原文*（p.29）\"\n译文：中文";
var tailPageOut = Citation.normalize(tailPage);
ok(tailPageOut === "原文（第 29 页）：\"*逐字原文*\"\n译文：中文", "a tail page is lifted onto the original line");
ok(Citation.shapeIssues(tailPageOut).length === 0, "the lifted page is canonical");

// 7. A quote body that spans several lines.
var multiBody = "原文（第 77 页）：\n\"第一段\n第二段\"\n译文：中文";
var multiBodyOut = Citation.normalize(multiBody);
ok(multiBodyOut === "原文（第 77 页）：\"第一段 第二段\"\n译文：中文", "a multi-line body is merged into one line");

// 8. A lone bold quote is a role-play line: it must not get a label.
var loneQuote = "**\"有些人怕黑。\"**\n\n这句话不是引文。";
ok(Citation.normalize(loneQuote) === loneQuote, "a lone bold quote stays exactly as written");
ok(Citation.extractCitations(loneQuote).length === 0, "a lone bold quote is not a citation");
var loneBlockQuote = "> **\"把数据递过去\"**";
ok(Citation.normalize(loneBlockQuote) === loneBlockQuote, "a lone blockquoted bold quote stays as written");

// 9. A bold quote WITH a translation becomes a citation (but has no page).
var boldWithTr = "**\"逐字原文\"**\n译文：中文";
var boldWithTrOut = Citation.normalize(boldWithTr);
ok(boldWithTrOut.indexOf("原文：") === 0, "a bold quote with a translation gets the label");
ok(boldWithTrOut.indexOf("译文：中文") > 0, "the translation survives");
ok(Citation.shapeIssues(boldWithTrOut).indexOf("citation_shape_invalid") >= 0,
  "a citation without a page still reports the shape issue");

// 10. Blockquoted original and translation.
var quoted = "> 原文（p.32）：\"逐字原文\"\n> 译文：中文";
ok(Citation.normalize(quoted) === "原文（第 32 页）：\"逐字原文\"\n译文：中文", "the > markers are dropped");

// 11. Fences and code blocks stay untouched.
var fencedBlock = "```\n> 原文（p.32）：\"x\"\n> 译文：y\n```";
ok(Citation.normalize(fencedBlock) === fencedBlock, "a citation inside a fence is untouched");

// 12. A marker word between the page and the colon ("原文（p.34）Important：…").
var markerLine = "> 原文（p.34）Important：*Save a reference to tasks.*\n>\n译文：保存对 Task 的引用。";
var markerOut = Citation.normalize(markerLine);
ok(markerOut === "原文（第 34 页）：\"Important：*Save a reference to tasks.*\"\n译文：保存对 Task 的引用。",
  "a marker word after the page is kept and the pair is repaired");
ok(Citation.extractCitations(markerOut)[0].page === "34", "the marker word does not hide the page");

// 13. A quoted block line without quote marks pairs with its translation.
var quotedPlain = "> The event loop is what allows Node.js to perform non-blocking I/O.\n\n译文：事件循环让 Node.js 能做非阻塞 I/O。";
var quotedPlainOut = Citation.normalize(quotedPlain);
ok(quotedPlainOut === "原文：\"The event loop is what allows Node.js to perform non-blocking I/O.\"\n译文：事件循环让 Node.js 能做非阻塞 I/O。",
  "a quoted block line with a translation becomes a citation");
ok(Citation.shapeIssues(quotedPlainOut).indexOf("orphan_translation") < 0,
  "the translation is not an orphan any more");

// 14. A quoted code block between the quote and its translation.
var quotedFence = "原文（第 27 页）：\"*Only calling a coroutine does not schedule it.*\"\n>\n> ```python\n> >>> main()\n> ```\n>\n译文：仅仅调用一个协程并不会把它调度去执行。";
var quotedFenceOut = Citation.normalize(quotedFence);
ok(quotedFenceOut.indexOf("译文：仅仅调用一个协程并不会把它调度去执行。") > 0,
  "the translation after a quoted code block is paired");
ok(quotedFenceOut.indexOf("> ```python") >= 0, "the quoted code block survives");
ok(Citation.shapeIssues(quotedFenceOut).indexOf("orphan_translation") < 0,
  "the translation behind a quoted fence is not an orphan");

// 15. A prose line that ends with an inline citation is split apart.
var inlineCite = "第三行那个 5.0 末尾的 .0 是关键。原文（第 47 页）：\"The integer numbers have type int.\"\n\n译文：整数的类型是 int。";
var inlineCiteOut = Citation.normalize(inlineCite);
ok(inlineCiteOut === "第三行那个 5.0 末尾的 .0 是关键。\n原文（第 47 页）：\"The integer numbers have type int.\"\n译文：整数的类型是 int。",
  "an inline citation at the end of a prose line is split onto its own line");
ok(Citation.shapeIssues(inlineCiteOut).indexOf("orphan_translation") < 0,
  "the translation of a split citation is not an orphan");

// 16. Idempotence over the shapes that really occur.
var samples = [
  c77, p32, range, headingA, headingF, headingRange, tailPage, multiBody,
  loneQuote, boldWithTr, quoted, shape4, canonical, noPage, inline, fenced,
  "**教材原文**（p.19-20）：\n\n> 原文：*a.*\n>\n> 译文：b。\n\n下一段。",
  "原文（第 12 页）：\"The interpreter raises a TypeError.\" 译文：解释器会抛出 TypeError。",
  "**\"角色台词\"**\n\n**普通加粗行**\n\n> 引用块\n\n结尾。",
  markerLine, quotedPlain, quotedFence, inlineCite
];
var idempotent = true;
for (var si = 0; si < samples.length; si++) {
  var once2 = Citation.normalize(samples[si]);
  if (Citation.normalize(once2) !== once2) { idempotent = false; break; }
}
ok(idempotent, "normalize is idempotent over every sample");

console.log("citation-normalizer smoke: PASS (" + checks + " checks)");
