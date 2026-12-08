"use strict";

// Auxiliary-lane intensity cap (2026-11-12).
//
// The adaptive-thinking family (minimax-m3) cannot switch thinking off, so
// "thinking: false" on a non-teaching lane sends no `thinking` field at all and
// the provider reasons at its own default strength. The output budget is then
// spent on reasoning_content and the answer comes back empty.
//
// Measured on MiniMax-M3.1-Flash (Nov 2026): 19 empty summary responses
// (`[callLLM-DIAG] non-OK or empty response`, finish_reason=length, only
// reasoning_content; concept-summary quality 0.1076 vs 0.65-0.84 in the
// DeepSeek era) and two failed KB distils (reasoning length 49690 / 47569,
// then "Unterminated string in JSON at position 10170").
//
// The cap is gated twice so that nothing else moves:
//   * only the adaptive family is touched -- deepseek / gpt-5.6 keep a
//     byte-identical payload;
//   * only auxiliary purposes are touched -- the teaching lane
//     (chat-stream / groupchat-stream / adaptive-diagnosis /
//     adaptive-concept-graph) keeps its own intensity.
//
// The gate is DUPLICATED: module 64092 has six definers plus hand-written
// senders. Editing five of the six is the documented failure mode, so this test
// pins the whole set rather than one representative file.
//
//   node resources/server/lib/thinking-aux-lane-smoke-test.js

var assert = require("assert");
var fs = require("fs");
var path = require("path");

var SERVER = path.join(__dirname, "..");
var capability = require("./thinking-capability.js");

var AUX_PURPOSES = ["summary", "kb-distill", "end-class"];
var TEACHING_PURPOSES = ["chat-stream", "groupchat-stream", "adaptive-diagnosis", "adaptive-concept-graph", "", undefined];

var ADAPTIVE_MODELS = ["MiniMax-M3.1-Flash", "MiniMax-M3", "minimax-m3"];
var UNTOUCHED_MODELS = ["DeepSeek-V4.1-Flash", "deepseek-v4-flash", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-4o-mini"];

// 1. The gate itself.
AUX_PURPOSES.forEach(function (purpose) {
  ADAPTIVE_MODELS.forEach(function (model) {
    var options = capability.auxiliaryLaneOptions(model, purpose);
    assert.deepStrictEqual(options.thinking, { type: "adaptive" },
      model + " / " + purpose + ": the adaptive family keeps adaptive thinking");
    assert.strictEqual(options.reasoning_effort, "low",
      model + " / " + purpose + ": the auxiliary lane must be capped");
  });
  UNTOUCHED_MODELS.forEach(function (model) {
    var options = capability.auxiliaryLaneOptions(model, purpose);
    assert.deepStrictEqual(options, {},
      model + " / " + purpose + ": a non-adaptive model must keep a byte-identical payload");
  });
});
console.log("PASS " + AUX_PURPOSES.length + " auxiliary purposes cap the adaptive family only");

// 2. The teaching lane keeps its own intensity.
ADAPTIVE_MODELS.forEach(function (model) {
  TEACHING_PURPOSES.forEach(function (purpose) {
    assert.deepStrictEqual(capability.auxiliaryLaneOptions(model, purpose), {},
      model + " / " + String(purpose) + ": the teaching lane must not be capped here");
  });
});
console.log("PASS the teaching lane is never touched by the auxiliary gate");

// 3. The intensity is overridable, and only with a legal value.
var savedEnv = process.env["SOCRATOPIA_AUX_REASONING_EFFORT"];
try {
  process.env["SOCRATOPIA_AUX_REASONING_EFFORT"] = "medium";
  assert.strictEqual(capability.auxiliaryIntensity(), "medium");
  process.env["SOCRATOPIA_AUX_REASONING_EFFORT"] = "nonsense";
  assert.strictEqual(capability.auxiliaryIntensity(), "low", "an illegal value falls back to the default");
} finally {
  if (savedEnv === undefined) delete process.env["SOCRATOPIA_AUX_REASONING_EFFORT"];
  else process.env["SOCRATOPIA_AUX_REASONING_EFFORT"] = savedEnv;
}
assert.strictEqual(capability.auxiliaryIntensity(), "low");
console.log("PASS the auxiliary intensity is environment-overridable and validated");

// 4. Every definer of module 64092 carries the same gate.
var COMPILED_DEFINERS = [
  ".next/server/chunks/1576.js",
  ".next/server/chunks/4092.js",
  ".next/server/app/api/concept-summary/route.js",
  ".next/server/app/api/flashcard/route.js",
  ".next/server/app/api/companion/reconcile-persona/route.js",
  ".next/server/app/api/custom-companions/merge-persona/route.js"
];
COMPILED_DEFINERS.forEach(function (relative) {
  var file = path.join(SERVER, relative);
  assert.ok(fs.existsSync(file), "definer must exist: " + relative);
  var source = fs.readFileSync(file, "utf8");
  var occurrences = source.split("auxiliaryLaneOptions").length - 1;
  assert.strictEqual(occurrences, 2,
    relative + ": expected the gate call plus its property lookup, found " + occurrences);
  assert.ok(source.indexOf("__THINKING_CAPABILITY__") >= 0,
    relative + ": must resolve the cap through the injected global");
});
console.log("PASS all " + COMPILED_DEFINERS.length + " compiled definers carry the same auxiliary gate");

// 5. The chat route (teaching lane) still sends the global intensity itself.
var chatRoute = fs.readFileSync(path.join(SERVER, ".next/server/app/api/chat/route.js"), "utf8");
assert.ok(chatRoute.indexOf("effortPayload") >= 0,
  "the teaching lane must keep resolving its own intensity");
assert.strictEqual(chatRoute.indexOf("auxiliaryLaneOptions"), -1,
  "the teaching lane must not carry the auxiliary gate");
console.log("PASS the teaching lane keeps its own intensity resolution");

// 6. The hand-written senders.
var providerSource = fs.readFileSync(path.join(SERVER, "lib/post-class-notes/provider.js"), "utf8");
assert.ok(providerSource.indexOf("auxiliaryLaneOptions") >= 0,
  "post-class-notes must apply the auxiliary gate");
var serverSource = fs.readFileSync(path.join(SERVER, "server.js"), "utf8");
assert.ok(serverSource.indexOf("auxiliaryLaneOptions") >= 0,
  "the kb-distill sender must apply the auxiliary gate");
assert.ok(serverSource.indexOf("thinking: { type: \"disabled\" }") >= 0,
  "the kb-distill sender must keep the existing deepseek branch");
console.log("PASS the hand-written senders apply the gate and keep the deepseek branch");

console.log("thinking aux-lane smoke: 6/6 passed");
