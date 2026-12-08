#!/usr/bin/env node
"use strict";

/**
 * Smoke test for lib/classroom/citation-stream.js (plan R4 / P9, m01220).
 *
 * The live bubble and the saved message must carry the same canonical citation
 * shape.  The rewriter sits between the SSE deltas and the reader, so it has to
 * survive a citation block that is split across arbitrary chunks, stay inside
 * its lane (fences, hidden markers, prose) and be safe when flushed early.
 */

var assert = require("assert");
var S = require("./citation-stream.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

function run(chunks, options) {
  var rewriter = S.createCitationRewriter(options || {});
  var out = "";
  for (var i = 0; i < chunks.length; i++) out += rewriter.push(chunks[i]);
  return out + rewriter.flush();
}

// Trailing newlines are a rendering detail, not part of the shape.
function runText(chunks, options) {
  return run(chunks, options).replace(/\n+$/, "");
}

var shape4 = "**\"against the compiled version to see if it is out of date and needs to be recompiled.\"**\n"
  + "译文：对照编译后的版本检查是否过期需要重新编译。（第 80 页）";
var canonical = "原文（第 80 页）：\"against the compiled version to see if it is out of date and needs to be recompiled.\"\n"
  + "译文：对照编译后的版本检查是否过期需要重新编译。";

// One block, split at three arbitrary byte offsets.
var chunks = ["讲解开始。\n**\"against the compiled version to see if it is ou",
  "t of date and needs to be recompiled.\"**\n译",
  "文：对照编译后的版本检查是否过期需要重新编译。（第 80 页）"];
ok(runText(chunks, { emphasis: "plain" }).indexOf(canonical) >= 0, "a split citation block becomes canonical");
ok(/译文：[^\n]*第 80 页/.test(runText(chunks, { emphasis: "plain" })) === false, "the page leaves the translation line");

// Canonical input is byte-identical and chunk boundaries do not matter.
ok(runText([canonical]) === canonical, "canonical input is untouched");
ok(runText([canonical]) === runText([canonical.slice(0, 20), canonical.slice(20)]),
  "chunk boundaries do not change the result");

// Emphasis ("A", m01220).
ok(runText([shape4], { emphasis: "bold" }).indexOf('：**"') > 0, "emphasis=bold emphasises the quote");
ok(runText([shape4], { emphasis: "plain" }).indexOf("**") < 0, "emphasis=plain strips the model's bold");
ok(runText([shape4]).indexOf("**") > 0, "without an option the model's bold is kept");

// Fences are opaque.
var fenced = "```\n原文（第 1 页）：\"x\" 译文：y\n```\n";
ok(run([fenced]) === fenced, "fenced text is never rewritten");

// Hidden markers pass through untouched (the caller's stripper removes them).
var marker = "讲解。\n<!-- TURN_STATE: {\"concept\":\"a\",\"verdict\":\"advance\"} -->\n";
ok(run([marker]) === marker, "a hidden marker is not rewritten");

// Prose streams as soon as it cannot become a citation head.
var r = S.createCitationRewriter({});
ok(r.push("一句话还在写") === "一句话还在写", "prose is not held back for a newline");
ok(r.flush() === "", "nothing is left over after prose");

// A citation that never gets its translation is emitted on flush.
var lonely = "原文（第 3 页）：\"只剩原文。\"";
ok(runText([lonely]) === lonely, "an orphan original is flushed in canonical shape");

// Broken input never throws.
ok(run([null]) === "", "a null delta is ignored");

// ---------------------------------------------------------------------------
// W3: whole-block buffering (solution §6)
// ---------------------------------------------------------------------------

var Citation = require("./citation-normalizer.js");

var sample = "先看这段。\n\n"
  + "**教材原文**（p.19-20）：\n\n"
  + "> 原文：*When main.js loads a.js, the module cache is consulted once.*\n"
  + ">\n"
  + "> 译文：当 main.js 加载 a.js 时，模块缓存只查一次。\n\n"
  + "所以模块只导入一次。\n";

var expected = Citation.normalize(sample).replace(/\n+$/, "");

// 1. Any chunking produces the same text as normalising the whole message.
function chunk(text, size) {
  var out = [];
  for (var i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}
ok(runText(chunk(sample, 1)) === expected, "one character chunks produce the normalised text");
ok(runText(chunk(sample, 3)) === expected, "three character chunks produce the normalised text");
ok(runText(chunk(sample, 7)) === expected, "seven character chunks produce the normalised text");

// 2. A heading block is rewritten as one piece and leaves no orphan ">".
var headingOut = runText([sample]);
ok(headingOut.indexOf("原文（第 19-20 页）") >= 0, "the heading page moves onto the original line");
ok(headingOut.indexOf("**教材原文**") < 0, "the heading is consumed");
ok(/^\s*>\s*$/m.test(headingOut) === false, "no orphan blockquote marker is left");

// 3. Prose is byte identical.
var prose = "这是一段普通讲解。\n第二行也在。\n";
ok(runText([prose]) === prose.replace(/\n+$/, ""), "prose is untouched");

// 4. A fence is byte identical, even with a citation inside it.
var fenceSample = "讲解。\n```\n原文（第 1 页）：\"x\" 译文：y\n```\n结束。\n";
ok(run([fenceSample]) === fenceSample, "a fence with a citation inside is untouched");

// 5. The kill switch passes everything through.
ok(run([sample], { enabled: false }) === sample, "the kill switch is a pass-through");

// 6. A block that never reaches a boundary is flushed without losing a line.
var longBlock = "";
for (var li = 0; li < 10; li++) longBlock += "> 原文：第 " + li + " 行。\n";
var longOut = runText([longBlock]);
var missing = 0;
for (var lj = 0; lj < 10; lj++) {
  if (longOut.indexOf("第 " + lj + " 行。") < 0) missing++;
}
ok(missing === 0, "an over long block keeps every line");

console.log("citation-stream smoke: PASS (" + checks + " checks)");
