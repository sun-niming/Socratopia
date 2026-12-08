"use strict";

// The shared thinking-capability module is the single source of truth for
//   1. which models take a thinking/reasoning intent, and
//   2. how the 思考强度 (intensity) knob reaches the wire.
//
// Three families:
//
//   toggle   (deepseek / gpt-5.6) -- thinking can be switched on and off.
//   adaptive (minimax-m3)          -- adaptive thinking is mandatory:
//                                      { thinking: { type: "disabled" } } is
//                                      rejected with HTTP 400 (2013)
//                                      "requires adaptive thinking", and
//                                      "enabled" is not a valid spelling
//                                      (allowed: adaptive, disabled). So an
//                                      intent to stop thinking is expressed
//                                      by saying nothing at all.
//   gemini   (gemini-3)            -- no `thinking` object at all (HTTP 400
//                                      "Unknown name \"thinking\""); the
//                                      switch and the intensity are the single
//                                      field `reasoning_effort`, where "none"
//                                      means off and xhigh/max are rejected.
//
// Intensity "default" means the provider's own default, which on the wire means
// the `reasoning_effort` field is omitted: MiniMax rejects the literal string
// "default" and "none" (allowed: low, medium, high, xhigh, max).
//
// The environment variable SOCRATOPIA_REASONING_EFFORT pins an intensity for
// every model; without it each family uses its own default (owner-verified in
// live teaching sessions on 2026-11-09): the minimax-m3 family runs at "max"
// (low measurably wrecks MiniMax teaching quality), the toggle family runs at
// "low" (low does not meaningfully hurt DeepSeek-Flash teaching quality).

var assert = require("assert");
var capability = require("./thinking-capability.js");

var SAVED_EFFORT = process.env.SOCRATOPIA_REASONING_EFFORT;

function withEffort(value, fn) {
  if (value === null) delete process.env.SOCRATOPIA_REASONING_EFFORT;
  else process.env.SOCRATOPIA_REASONING_EFFORT = value;
  try {
    return fn();
  } finally {
    if (SAVED_EFFORT === undefined) delete process.env.SOCRATOPIA_REASONING_EFFORT;
    else process.env.SOCRATOPIA_REASONING_EFFORT = SAVED_EFFORT;
  }
}

// --- which models take a thinking intent -----------------------------------
assert.ok(capability.supportsThinking("DeepSeek-V4.1-Flash"), "deepseek models stay covered");
assert.ok(capability.supportsThinking("gpt-5.6-sol"), "the model that regressed is covered");
assert.ok(capability.supportsThinking("MiniMax-M3.1-Flash"), "the minimax-m3 family is covered");
assert.ok(capability.supportsThinking("MiniMax-M3"), "the minimax-m3 family is covered");
assert.ok(capability.supportsThinking("gemini-3.8-flash"), "the gemini-3 family is covered");
assert.ok(capability.supportsThinking("gemini-3-pro-preview"), "the gemini-3 family is covered");
assert.ok(!capability.supportsThinking("gemini-2.5-flash"), "gemini-2.5 keeps its own default (not wired here)");
assert.ok(!capability.supportsThinking("gpt-4o-mini"), "unrelated models stay untouched");
assert.ok(!capability.supportsThinking("qwen3"), "unrelated models stay untouched");
assert.ok(!capability.supportsThinking(""), "an empty model name stays untouched");
console.log("PASS capability covers deepseek + gpt-5.6 + minimax-m3 + gemini-3 only");

// --- who can be switched off ----------------------------------------------
assert.ok(capability.canDisableThinking("DeepSeek-V4.1-Flash"), "deepseek thinking can be disabled");
assert.ok(capability.canDisableThinking("gpt-5.6-sol"), "gpt-5.6 thinking can be disabled");
assert.ok(!capability.canDisableThinking("MiniMax-M3.1-Flash"), "minimax-m3 thinking cannot be disabled");
assert.ok(!capability.canDisableThinking("MiniMax-M3"), "minimax-m3 thinking cannot be disabled");
assert.ok(capability.canDisableThinking("gemini-3.8-flash"), "gemini thinking can be disabled (reasoning_effort none)");
console.log("PASS only the toggle family can be switched off");

// --- the thinking field ----------------------------------------------------
assert.deepStrictEqual(capability.thinkingPayload("DeepSeek-V4.1-Flash", true),
  { thinking: { type: "enabled" } }, "deepseek on -> enabled");
assert.deepStrictEqual(capability.thinkingPayload("DeepSeek-V4.1-Flash", false),
  { thinking: { type: "disabled" } }, "deepseek off -> disabled");
assert.deepStrictEqual(capability.thinkingPayload("gpt-5.6-sol", true),
  { thinking: { type: "enabled" } }, "gpt-5.6 on -> enabled");
assert.deepStrictEqual(capability.thinkingPayload("MiniMax-M3.1-Flash", true),
  { thinking: { type: "adaptive" } }, "minimax on -> adaptive");
assert.deepStrictEqual(capability.thinkingPayload("MiniMax-M3", true),
  { thinking: { type: "adaptive" } }, "minimax on -> adaptive");
assert.deepStrictEqual(capability.thinkingPayload("MiniMax-M3.1-Flash", false),
  {}, "minimax off -> say nothing (disabled would be a 400/2013)");
assert.deepStrictEqual(capability.thinkingPayload("gpt-4o-mini", true),
  {}, "unrelated models get no thinking field");
console.log("PASS the thinking field matches each family's spelling");

// --- gemini: the switch rides in reasoning_effort, never in `thinking` ------
withEffort(null, function () {
  assert.deepStrictEqual(capability.thinkingPayload("gemini-3.8-flash", true),
    { reasoning_effort: "low" }, "gemini on -> the family's low intensity");
  assert.deepStrictEqual(capability.thinkingPayload("gemini-3.8-flash", false),
    { reasoning_effort: "none" }, "gemini off -> reasoning_effort none, never a thinking object");
  assert.deepStrictEqual(capability.effortPayload("gemini-3.8-flash", true),
    { reasoning_effort: "low" }, "effortPayload agrees with thinkingPayload for gemini");
});
// The provider rejects `thinking` outright, so it must never appear for gemini.
["low", "medium", "high", "max", "default"].forEach(function (level) {
  withEffort(level, function () {
    var payload = capability.thinkingPayload("gemini-3.8-flash", true);
    assert.strictEqual(Object.keys(payload).indexOf("thinking"), -1,
      "gemini must never receive a thinking object (level " + level + ")");
    if (level !== "default") {
      assert.ok(["low", "medium", "high"].indexOf(payload.reasoning_effort) >= 0,
        "gemini only accepts low/medium/high, got " + payload.reasoning_effort);
    }
  });
});
console.log("PASS gemini expresses the switch through reasoning_effort only");

// --- the intensity field ---------------------------------------------------
withEffort(null, function () {
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3.1-Flash"), "max",
    "the minimax-m3 family runs at max when the environment pins nothing");
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3"), "max");
  assert.strictEqual(capability.resolveIntensity("DeepSeek-V4.1-Flash"), "low",
    "the toggle family runs at low");
  assert.strictEqual(capability.resolveIntensity("gpt-5.6-sol"), "low");
  assert.deepStrictEqual(capability.effortPayload("MiniMax-M3.1-Flash", true),
    { reasoning_effort: "max" }, "minimax sends max");
  assert.deepStrictEqual(capability.effortPayload("MiniMax-M3", true),
    { reasoning_effort: "max" }, "minimax sends max");
  assert.deepStrictEqual(capability.effortPayload("DeepSeek-V4.1-Flash", true),
    { reasoning_effort: "low" }, "deepseek sends low");
  assert.deepStrictEqual(capability.effortPayload("gpt-5.6-sol", true),
    { reasoning_effort: "low" }, "gpt-5.6 sends low");
  assert.strictEqual(capability.resolveIntensity("gemini-3.8-flash"), "low",
    "the gemini family runs at low (medium thinking was the latency tail)");
  assert.deepStrictEqual(capability.effortPayload("gemini-3.8-flash", true),
    { reasoning_effort: "low" }, "gemini sends low");
});
withEffort("default", function () {
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3.1-Flash"), "default");
  assert.deepStrictEqual(capability.effortPayload("MiniMax-M3.1-Flash", true), {},
    "the literal \"default\" is not a wire value, so the field is omitted");
});
withEffort("none", function () {
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3.1-Flash"), "max",
    "\"none\" is rejected by the provider, so the family default applies");
  assert.strictEqual(capability.resolveIntensity("DeepSeek-V4.1-Flash"), "low");
  assert.deepStrictEqual(capability.effortPayload("MiniMax-M3.1-Flash", true),
    { reasoning_effort: "max" });
});
withEffort("off", function () {
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3.1-Flash"), "max",
    "\"off\" is not an intensity, so the family default applies");
  assert.strictEqual(capability.resolveIntensity("DeepSeek-V4.1-Flash"), "low");
});
withEffort("high", function () {
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3.1-Flash"), "high");
  assert.strictEqual(capability.resolveIntensity("DeepSeek-V4.1-Flash"), "high");
  assert.deepStrictEqual(capability.effortPayload("MiniMax-M3.1-Flash", true),
    { reasoning_effort: "high" }, "an explicit intensity reaches the wire");
});
withEffort("LOW", function () {
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3.1-Flash"), "low",
    "intensity is case-insensitive");
});
withEffort("max", function () {
  assert.strictEqual(capability.resolveIntensity("MiniMax-M3.1-Flash"), "max");
  assert.deepStrictEqual(capability.effortPayload("gemini-3.8-flash", true),
    { reasoning_effort: "high" }, "gemini clamps max -> high (max is a 400)");
  assert.deepStrictEqual(capability.effortPayload("deepseek-v4-flash", true),
    { reasoning_effort: "max" }, "deepseek keeps the literal max");
});
withEffort("xhigh", function () {
  assert.deepStrictEqual(capability.effortPayload("gemini-3.8-flash", true),
    { reasoning_effort: "high" }, "gemini clamps xhigh -> high");
});
assert.strictEqual(capability.clampIntensity("gemini-3-pro-preview", "max"), "high");
assert.strictEqual(capability.clampIntensity("gemini-3.8-flash", "medium"), "medium");
assert.strictEqual(capability.clampIntensity("qwen3", "max"), "max", "other models are not clamped");

// --- auxiliary lanes: gemini gets the cap through reasoning_effort ----------
assert.deepStrictEqual(capability.auxiliaryLaneOptions("gemini-3.8-flash", "summary"),
  { reasoning_effort: "low" }, "gemini's summary lane is capped");
assert.deepStrictEqual(capability.auxiliaryLaneOptions("gemini-3.8-flash", "kb-distill"),
  { reasoning_effort: "low" }, "gemini's kb-distill lane is capped");
assert.deepStrictEqual(capability.auxiliaryLaneOptions("gemini-3.8-flash", "chat-stream"), {},
  "the teaching lane is not capped here");
assert.deepStrictEqual(capability.auxiliaryLaneOptions("deepseek-v4-flash", "summary"), {},
  "other families keep a byte-identical payload");
console.log("PASS auxiliary lanes cap gemini without a thinking object");
assert.deepStrictEqual(capability.effortPayload("MiniMax-M3.1-Flash", false), {},
  "no intensity is sent when thinking is off");
assert.deepStrictEqual(capability.effortPayload("gpt-4o-mini", true), {},
  "unrelated models get no intensity field");
console.log("PASS the intensity maps onto reasoning_effort only when it is a real value");

// --- end to end: the minimax request that must not 400 ---------------------
var minimaxPayload = Object.assign(
  {},
  capability.thinkingPayload("MiniMax-M3.1-Flash", true),
  capability.effortPayload("MiniMax-M3.1-Flash", true)
);
assert.deepStrictEqual(minimaxPayload,
  { thinking: { type: "adaptive" }, reasoning_effort: "max" },
  "MiniMax-M3.1-Flash thinks adaptively at max");
assert.strictEqual(JSON.stringify(minimaxPayload).indexOf("disabled"), -1,
  "nothing may ever tell MiniMax to stop thinking");

var geminiPayload = Object.assign(
  {},
  capability.thinkingPayload("gemini-3.8-flash", true),
  capability.effortPayload("gemini-3.8-flash", true)
);
assert.deepStrictEqual(geminiPayload, { reasoning_effort: "low" },
  "gemini-3.8-flash thinks at the capped intensity");
assert.strictEqual(JSON.stringify(geminiPayload).indexOf("thinking"), -1,
  "nothing may ever send Gemini a thinking object (HTTP 400)");

console.log("thinking capability smoke: 7/7 passed");
