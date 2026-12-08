"use strict";

// Smoke test for tools/turn-intensity-report.js. Self-contained, no app, no log.
// Run: node tools/turn-intensity-report-smoke-test.js

var assert = require("assert");
var report = require("./turn-intensity-report.js");

var failures = [];
function check(name, fn) {
  try { fn(); console.log("  ok  " + name); }
  catch (error) { failures.push(name + ": " + (error && error.message)); console.log("  FAIL " + name + " - " + (error && error.message)); }
}

function line(conv, model, hint, why, applied) {
  return "[2026-11-09T06:00:00.000Z] [Next:err] [turn-intensity] conv=" + conv +
    " model=" + model + " hint=" + hint + " why=" + why + " applied=" + (applied || "no");
}

check("parseLine reads the shadow log line", function () {
  var rec = report.parseLine(line("c1", "MiniMax-M3.1-Flash", "max", "hard-ask"));
  assert.strictEqual(rec.conv, "c1");
  assert.strictEqual(rec.hint, "max");
  assert.deepStrictEqual(rec.reasons, ["hard-ask"]);
  assert.strictEqual(report.parseLine("[2026-11-09T06:00:00.000Z] [Next] something else"), null);
});

check("aggregate counts triggers, escalations and reasons", function () {
  var stats = report.aggregate([
    report.parseLine(line("c1", "MiniMax-M3.1-Flash", "medium", "floor")),
    report.parseLine(line("c1", "MiniMax-M3.1-Flash", "max", "hard-ask")),
    report.parseLine(line("c1", "MiniMax-M3.1-Flash", "max", "hysteresis")),
    report.parseLine(line("c1", "MiniMax-M3.1-Flash", "xhigh", "soft-landing")),
    report.parseLine(line("c2", "deepseek-v4-flash", "low", "floor"))
  ]);
  assert.strictEqual(stats.turns, 5);
  assert.strictEqual(stats.triggered, 1, "only the hard-ask turn is a fresh trigger");
  assert.strictEqual(stats.escalated, 3, "max + hysteresis-max + soft-landing-xhigh all sit above the floor");
  assert.strictEqual(stats.byReason["hysteresis"], 1);
  assert.strictEqual(stats.conversations.size, 2);
});

check("a turn is escalated only above its own family floor", function () {
  var stats = report.aggregate([
    report.parseLine(line("c1", "deepseek-v4-flash", "low", "floor")),       // toggle floor: not escalated
    report.parseLine(line("c2", "MiniMax-M3.1-Flash", "medium", "floor"))   // adaptive floor: not escalated
  ]);
  assert.strictEqual(stats.escalated, 0);
});

check("verdict: no records -> no-data", function () {
  assert.strictEqual(report.verdict(report.aggregate([])).code, "no-data");
});

check("verdict: trigger rate over the cap -> too-sensitive", function () {
  var records = [];
  for (var i = 0; i < 4; i++) records.push(report.parseLine(line("c" + i, "MiniMax-M3.1-Flash", "max", "hard-ask")));
  assert.strictEqual(report.verdict(report.aggregate(records)).code, "too-sensitive");
});

check("verdict: rare triggers -> candidate", function () {
  var records = [report.parseLine(line("c0", "MiniMax-M3.1-Flash", "max", "hard-ask"))];
  for (var i = 1; i <= 19; i++) records.push(report.parseLine(line("c" + i, "MiniMax-M3.1-Flash", "medium", "floor")));
  var v = report.verdict(report.aggregate(records));
  assert.strictEqual(v.code, "candidate");
  assert.ok(v.text.indexOf("5.0%") >= 0, "the rate must be printed, got: " + v.text);
});

check("verdict: applied!=no means the shadow is live and the report is moot", function () {
  var stats = report.aggregate([report.parseLine(line("c1", "MiniMax-M3.1-Flash", "max", "hard-ask", "yes"))]);
  assert.strictEqual(report.verdict(stats).code, "not-shadow");
});

check("familyOf matches the capability module families", function () {
  assert.strictEqual(report.familyOf("DeepSeek-V4.1-Flash"), "toggle");
  assert.strictEqual(report.familyOf("gpt-5.6-sol"), "toggle");
  assert.strictEqual(report.familyOf("MiniMax-M3.1-Flash"), "adaptive");
  assert.strictEqual(report.familyOf("qwen3"), "");
});

if (failures.length) {
  console.error("\nturn intensity report smoke: FAIL (" + failures.length + ")\n" + failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log("turn intensity report smoke: all passed");
}
