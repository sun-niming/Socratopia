#!/usr/bin/env node
"use strict";

/**
 * Smoke test for the teaching reply length budget.
 *  - the budget is gated on the adaptive family only
 *  - DeepSeek / GPT-5.6 get an empty guidance string (prompt stays untouched)
 *  - the chat route injects it only for budgeted models
 */

var assert = require("assert");
var fs = require("fs");
var path = require("path");

var budget = require("./teaching-length-budget.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

// --- model gate -------------------------------------------------------------
ok(!budget.isBudgetModel("deepseek-v4-flash"), "deepseek is not budgeted");
ok(!budget.isBudgetModel("DeepSeek-V4.1-Flash"), "DeepSeek-V4.1-Flash is not budgeted");
ok(!budget.isBudgetModel("gpt-5.6-sol"), "gpt-5.6-sol is not budgeted");
ok(!budget.isBudgetModel("gpt-4o-mini"), "gpt-4o-mini is not budgeted");
ok(budget.isBudgetModel("MiniMax-M3.1-Flash"), "MiniMax-M3.1-Flash is budgeted");
ok(budget.isBudgetModel("minimax-m3"), "minimax-m3 is budgeted");

var ds = budget.guidanceFor("deepseek-v4-flash");
assert.strictEqual(ds.text, "", "deepseek guidance must be empty");
assert.strictEqual(ds.maxChars, 0, "deepseek budget must be 0");
checks++;

var mm = budget.guidanceFor("MiniMax-M3.1-Flash");
assert.ok(mm.text && mm.text.length > 0, "MiniMax guidance must be non-empty");
assert.ok(mm.text.indexOf(String(budget.resolveMaxChars())) >= 0, "guidance must state the char budget");
assert.ok(mm.text.indexOf("原文") >= 0, "guidance must cap quotes");
assert.ok(mm.text.indexOf("问题") >= 0, "guidance must cap questions");
assert.ok(mm.text.indexOf("先列要点再压缩") >= 0, "guidance item 1 asks for key points first");
assert.ok(mm.text.indexOf("正文目标 400 字") >= 0, "guidance item 1 states the target size");
assert.ok(mm.text.indexOf("删掉次要解释") < 0, "guidance item 1 no longer tells the model to delete its own text");
checks += 3;

// --- env override -----------------------------------------------------------
var old = process.env[budget.MAX_CHARS_ENV];
try {
  process.env[budget.MAX_CHARS_ENV] = "320";
  assert.strictEqual(budget.resolveMaxChars(), 320, "env override must apply");
  assert.ok(budget.guidanceFor("MiniMax-M3").text.indexOf("320") >= 0, "guidance must use the override");
  checks += 2;

  process.env[budget.MAX_CHARS_ENV] = "not-a-number";
  assert.strictEqual(budget.resolveMaxChars(), budget.DEFAULT_MAX_CHARS, "invalid env must fall back");
  checks++;

  process.env[budget.MAX_CHARS_ENV] = "-5";
  assert.strictEqual(budget.resolveMaxChars(), budget.DEFAULT_MAX_CHARS, "negative env must fall back");
  checks++;
} finally {
  if (old === undefined) delete process.env[budget.MAX_CHARS_ENV];
  else process.env[budget.MAX_CHARS_ENV] = old;
}

// --- invisible backstop (WP-N1, 2026-11-17) ---------------------------------
var longReply = "";
for (var i = 0; i < 40; i++) {
  longReply += "第" + i + "段把事件循环的一个阶段讲清楚了，这个阶段只做一件事，做完就交给下一个阶段。\n\n";
}
longReply += "关于「事件循环阶段顺序」，poll 属于哪个阶段？";

var bs = budget.backstopForModel("MiniMax-M3.1-Flash", longReply, { maxChars: budget.BACKSTOP_CHARS });
assert.ok(bs.fired, "the backstop must fire above the threshold");
assert.ok(bs.changed, "the backstop must shorten the copy");
assert.ok(bs.text.indexOf("已截断") < 0, "the backstop must not write a label");
assert.ok(/[？?]\s*$/.test(bs.text), "the closing question must stay the last sentence");
checks += 4;

var bsSmall = budget.backstopForModel("MiniMax-M3.1-Flash", longReply, { maxChars: 100000 });
assert.ok(!bsSmall.fired, "a reply inside the threshold must not fire");
assert.strictEqual(bsSmall.text, longReply, "a reply inside the threshold must stay byte-identical");
checks += 2;

var bsDeep = budget.backstopForModel("deepseek-v4.1-flash", longReply, { maxChars: budget.BACKSTOP_CHARS });
assert.strictEqual(bsDeep.text, longReply, "the DeepSeek path must stay byte-identical");
assert.ok(!bsDeep.fired, "the DeepSeek path must not fire the backstop");
checks += 2;

// --- backstop telemetry (WP-N4, 2026-11-17) ---------------------------------
// The backstop shortens nothing the learner sees, so the only way to learn
// whether it fires is the JSONL log it appends.
var telemetry = require("./reply-backstop-telemetry.js");
var oldLogsDir = process.env[telemetry.LOGS_ENV];
var tmpLogs = path.join(require("os").tmpdir(), "socratopia-backstop-smoke-" + process.pid);
try {
  process.env[telemetry.LOGS_ENV] = tmpLogs;
  var written = budget.logBackstopFire({
    conversationId: "conv-smoke-1",
    proseChars: 2048,
    keptChars: 1465,
    hasFigure: true
  });
  assert.ok(written, "the telemetry must report the log file it wrote");
  assert.ok(fs.existsSync(written), "the telemetry file must exist: " + written);
  var lines = fs.readFileSync(written, "utf-8").trim().split("\n");
  assert.strictEqual(lines.length, 1, "one firing must be one line");
  var row = JSON.parse(lines[0]);
  assert.strictEqual(row.conversationId, "conv-smoke-1", "the telemetry must name the conversation");
  assert.strictEqual(row.proseChars, 2048, "the telemetry must record the prose size");
  assert.strictEqual(row.keptChars, 1465, "the telemetry must record the kept size");
  assert.strictEqual(row.hasFigure, true, "the telemetry must record whether a figure was carried");
  assert.ok(row.time && !isNaN(Date.parse(row.time)), "the telemetry must carry a timestamp");
  checks += 7;

  // A second firing appends, it never rewrites.
  budget.logBackstopFire({ conversationId: "conv-smoke-2", proseChars: 10, keptChars: 10, hasFigure: false });
  var rows = fs.readFileSync(written, "utf-8").trim().split("\n").map(function (line) { return JSON.parse(line); });
  assert.strictEqual(rows.length, 2, "the telemetry log must append");
  assert.strictEqual(rows[1].conversationId, "conv-smoke-2");
  checks += 2;

  // Telemetry must never break a reply: an unwritable target returns null.
  var blocked = path.join(tmpLogs, "blocked");
  fs.writeFileSync(blocked, "not a directory");
  process.env[telemetry.LOGS_ENV] = blocked;
  assert.strictEqual(budget.logBackstopFire({ conversationId: "x" }), null, "an unwritable log must not throw");
  checks += 1;
} finally {
  if (oldLogsDir === undefined) delete process.env[telemetry.LOGS_ENV];
  else process.env[telemetry.LOGS_ENV] = oldLogsDir;
  try { fs.rmSync(tmpLogs, { recursive: true, force: true }); } catch (_) { /* best effort */ }
}

// --- chat route wiring ------------------------------------------------------
var routePath = path.join(__dirname, "..", "..", ".next", "server", "app", "api", "chat", "route.js");
if (fs.existsSync(routePath)) {
  var src = fs.readFileSync(routePath, "utf8");
  assert.ok(src.indexOf("__TEACHING_LENGTH_BUDGET__") >= 0, "chat route must read the length budget global");
  assert.ok(src.indexOf("[chat] length-budget applied") >= 0, "chat route must log when the budget applies");
  // WP-N1: the visible clamp is retired, the invisible backstop takes over.
  assert.ok(src.indexOf("clampCutForModel") < 0, "the live cut must be gone from the route");
  assert.ok(src.indexOf("clampForModel") < 0, "the visible clamp must be gone from the route");
  assert.ok(src.indexOf("backstopForModel") >= 0, "the route must call the invisible backstop");
  assert.ok(src.indexOf("[reply-backstop] fired conv=") >= 0, "the route must log a fired backstop");
  // WP-N4: the route records the firing and keeps the full reply everywhere.
  assert.ok(src.indexOf("logBackstopFire") >= 0, "the route must write the backstop telemetry");
  assert.ok(src.indexOf("_voiceDisplayText=_bs.text") < 0, "the route must not shorten the stored reply");
  checks += 8;
} else {
  console.log("(chat route not found - wiring check skipped)");
}

// --- server.js installs the global ----------------------------------------
var serverPath = path.join(__dirname, "..", "..", "server.js");
if (fs.existsSync(serverPath)) {
  var serverSrc = fs.readFileSync(serverPath, "utf8");
  assert.ok(serverSrc.indexOf("__TEACHING_LENGTH_BUDGET__") >= 0, "server.js must install the length budget global");
  assert.ok(serverSrc.indexOf("teaching-length-budget.js") >= 0, "server.js must point the global at the module");
  checks += 2;
}

console.log("teaching-length-budget smoke: PASS (" + checks + " checks)");
