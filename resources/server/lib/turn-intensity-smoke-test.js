"use strict";

// Smoke test for lib/turn-intensity.js (shadow-mode per-turn intensity scorer).
// Self-contained: no server, no network, no user data. Run:
//   node resources/server/lib/turn-intensity-smoke-test.js

var assert = require("assert");
var intensity = require("./turn-intensity.js");

var failures = [];
function check(name, fn) {
  try { fn(); console.log("  ok  " + name); }
  catch (error) { failures.push(name + ": " + (error && error.message)); console.log("  FAIL " + name + " - " + (error && error.message)); }
}

var seq = 0;
function conv() { return "test-conv-" + (++seq); }

// --- family floors and ceilings -------------------------------------------
check("family floors apply to a plain turn", function () {
  assert.strictEqual(intensity.scoreTurn({ conversationId: conv(), model: "DeepSeek-V4.1-Flash", userText: "好的" }).effort, "low");
  assert.strictEqual(intensity.scoreTurn({ conversationId: conv(), model: "gpt-5.6-sol", userText: "好的" }).effort, "low");
  assert.strictEqual(intensity.scoreTurn({ conversationId: conv(), model: "MiniMax-M3.1-Flash", userText: "好的" }).effort, "medium",
    "MiniMax never sits at low — the owner measured the quality damage");
  assert.strictEqual(intensity.scoreTurn({ conversationId: conv(), model: "MiniMax-M3", userText: "继续" }).effort, "medium");
});

check("untracked models get no opinion", function () {
  var out = intensity.scoreTurn({ conversationId: conv(), model: "qwen3", userText: "证明一下这个定理" });
  assert.strictEqual(out.effort, "default");
  assert.deepStrictEqual(out.reasons, ["untracked-model"]);
});

// --- text triggers ----------------------------------------------------------
check("a proof request escalates to the family ceiling", function () {
  var out = intensity.scoreTurn({ conversationId: conv(), model: "MiniMax-M3.1-Flash", userText: "帮我证明柯西不等式" });
  assert.strictEqual(out.effort, "max");
  assert.strictEqual(out.triggered, true);
  assert.ok(out.reasons.indexOf("hard-ask") >= 0, "reason must name the trigger, got: " + out.reasons);
});

check("code blocks and formulas escalate on deepseek to high", function () {
  var out = intensity.scoreTurn({ conversationId: conv(), model: "deepseek-v4-flash", userText: "这段代码 $$\int_0^1 x$$ 为什么报错" });
  assert.strictEqual(out.effort, "high");
  assert.ok(out.reasons.indexOf("code-or-formula") >= 0);
});

check("a pasted exercise sheet does not escalate", function () {
  var pasted = "第 " + "一".repeat(0) + "题\n";
  var body = "";
  for (var i = 1; i <= 15; i++) body += i + ". 计算下列积分……（题目正文）" + "字".repeat(60) + "\n";
  var out = intensity.scoreTurn({ conversationId: conv(), model: "MiniMax-M3.1-Flash", userText: pasted + body });
  assert.strictEqual(out.effort, "medium", "a paste with no question stays on the floor, got: " + out.effort + " " + out.reasons);
});

check("a long genuine question does escalate", function () {
  var text = "老师我有个问题？" + "关于这个定理的应用场景和它的限制条件我一直没想明白。".repeat(12) + "为什么会这样呢？";
  var out = intensity.scoreTurn({ conversationId: conv(), model: "MiniMax-M3.1-Flash", userText: text });
  assert.strictEqual(out.effort, "max");
  assert.ok(out.reasons.indexOf("long-question") >= 0 || out.reasons.indexOf("hard-ask") >= 0);
});

check("an empty message stays on the floor", function () {
  assert.strictEqual(intensity.scoreTurn({ conversationId: conv(), model: "MiniMax-M3.1-Flash", userText: "" }).effort, "medium");
});

// --- hysteresis and soft landing -------------------------------------------
check("escalation holds for HYSTERESIS_TURNS then lands softly then returns to the floor", function () {
  var c = conv();
  var m = "MiniMax-M3.1-Flash";
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "证明一下" }).effort, "max", "trigger turn");
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "嗯" }).effort, "max", "hysteresis turn 1");
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "哦" }).effort, "max", "hysteresis turn 2");
  var landing = intensity.scoreTurn({ conversationId: c, model: m, userText: "好" });
  assert.strictEqual(landing.effort, "xhigh", "one soft-landing turn one step below max, got: " + landing.effort);
  assert.deepStrictEqual(landing.reasons, ["soft-landing"]);
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "行" }).effort, "medium", "then back to the floor");
});

check("toggle family lands on medium after a high streak", function () {
  var c = conv();
  var m = "deepseek-v4-flash";
  intensity.scoreTurn({ conversationId: c, model: m, userText: "推导这个过程" });
  intensity.scoreTurn({ conversationId: c, model: m, userText: "嗯" });
  intensity.scoreTurn({ conversationId: c, model: m, userText: "嗯" });
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "好" }).effort, "medium");
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "好" }).effort, "low");
});

check("a fresh trigger during hysteresis restarts the streak", function () {
  var c = conv();
  var m = "MiniMax-M3.1-Flash";
  intensity.scoreTurn({ conversationId: c, model: m, userText: "证明一下" });
  intensity.scoreTurn({ conversationId: c, model: m, userText: "嗯" });
  intensity.scoreTurn({ conversationId: c, model: m, userText: "这一步为什么成立？" });
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "嗯" }).effort, "max", "streak restarted");
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "嗯" }).effort, "max");
  assert.strictEqual(intensity.scoreTurn({ conversationId: c, model: m, userText: "嗯" }).effort, "xhigh");
});

check("conversations do not share escalation state", function () {
  var a = conv(), b = conv();
  var m = "MiniMax-M3.1-Flash";
  intensity.scoreTurn({ conversationId: a, model: m, userText: "证明一下" });
  assert.strictEqual(intensity.scoreTurn({ conversationId: b, model: m, userText: "嗯" }).effort, "medium",
    "conversation B must not inherit conversation A's escalation");
  assert.strictEqual(intensity.scoreTurn({ conversationId: a, model: m, userText: "嗯" }).effort, "max",
    "conversation A is still inside its hysteresis window");
});

if (failures.length) {
  console.error("\nturn intensity smoke: FAIL (" + failures.length + ")\n" + failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log("turn intensity smoke: all passed");
}
