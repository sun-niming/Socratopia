"use strict";

// BUG-0014 regression (2026-09-25 live classroom).
//
// "Should this request carry a reasoning intent?" used to be decided by the
// literal test `/^deepseek/i`. When the classroom model was switched to
// `gpt-5.6-terra` the gate went false in every payload builder, so `thinking`
// stopped being sent at all -- and the three guards whose whole job is to keep
// reasoning from eating `max_tokens` (and returning an empty `content`) silently
// stopped firing too. The log still said `thinking=enabled`; only the adjacent
// `applied=false` gave it away.
//
// The gate is DUPLICATED: module 64092 has several definers plus three hand-written
// lib senders. Editing six of the ten is the documented failure mode, so this test
// pins the whole set rather than one representative file.
//
// 2026-11: the gate itself moved into lib/thinking-capability.js (a minimax-m3
// family was added -- adaptive thinking that cannot be switched off), so every
// payload builder now resolves the intent through that one module instead of
// repeating a model-name regex. The compiled builders keep the old predicate as
// an inline fallback in case the global is missing, so BUG-0014 cannot regress
// even if the injection is broken.
//
// See docs/project-reconstruction/16-live-lesson-review-20260925.md, R-24, Q-056.
var assert = require("assert");
var fs = require("fs");
var path = require("path");

var SERVER = path.join(__dirname, "..");
var BACKSLASH = String.fromCharCode(92);
var PREDICATE = "/^(?:deepseek|gpt-5" + BACKSLASH + ".6)/i";
var LEGACY_ONLY = "/^deepseek/i";
var GLOBAL_REF = "__THINKING_CAPABILITY__";
var MODULE_REF = "thinking-capability.js";

// Compiled chunks and routes first (module 64092 definers), then the
// hand-written senders. Compiled code cannot require() a relative module
// (webpack runtime), so they read the injected global instead.
var COMPILED_GATED_FILES = [
  ".next/server/app/api/chat/route.js",
  ".next/server/app/api/concept-summary/route.js",
  ".next/server/app/api/flashcard/route.js",
  ".next/server/app/api/companion/reconcile-persona/route.js",
  ".next/server/app/api/custom-companions/merge-persona/route.js",
  ".next/server/chunks/1576.js",
  ".next/server/chunks/4092.js"
];

var LIB_GATED_FILES = [
  "lib/llm-gateway.js",
  "lib/kb-builder-coordinator.js",
  "lib/kb-builder.mjs"
];

var GATED_FILES = COMPILED_GATED_FILES.concat(LIB_GATED_FILES);

function read(relative) {
  var file = path.join(SERVER, relative);
  assert.ok(fs.existsSync(file), "gated file must exist: " + relative);
  return fs.readFileSync(file, "utf8");
}

COMPILED_GATED_FILES.forEach(function (relative) {
  var source = read(relative);
  assert.ok(source.indexOf(GLOBAL_REF) >= 0,
    relative + ": must resolve the thinking intent through the injected " + GLOBAL_REF);
  assert.ok(source.indexOf(PREDICATE) >= 0,
    relative + ": must keep the capability predicate " + PREDICATE + " as an inline fallback");
  assert.strictEqual(source.indexOf(LEGACY_ONLY), -1,
    relative + ": must not fall back to the model-name-only gate " + LEGACY_ONLY);
});
console.log("PASS all " + COMPILED_GATED_FILES.length + " compiled payload builders resolve the intent through " + GLOBAL_REF);

LIB_GATED_FILES.forEach(function (relative) {
  var source = read(relative);
  assert.ok(source.indexOf(MODULE_REF) >= 0,
    relative + ": must use the shared thinking-capability module");
  assert.strictEqual(source.indexOf(LEGACY_ONLY), -1,
    relative + ": must not fall back to the model-name-only gate " + LEGACY_ONLY);
});
console.log("PASS all " + LIB_GATED_FILES.length + " hand-written payload builders use the shared thinking-capability module");

// The shared module must cover the families that actually take a thinking
// intent -- including the minimax-m3 family, whose adaptive thinking cannot be
// switched off -- and must stay clear of unrelated models (which would receive
// an unknown field on a plain /chat/completions endpoint).
var capability = require("./thinking-capability.js");
assert.ok(capability.supportsThinking("DeepSeek-V4.1-Flash"), "deepseek models stay covered");
assert.ok(capability.supportsThinking("gpt-5.6-sol"), "the model that regressed is covered");
assert.ok(capability.supportsThinking("MiniMax-M3.1-Flash"), "the minimax-m3 family is covered");
assert.ok(capability.supportsThinking("MiniMax-M3"), "the minimax-m3 family is covered");
assert.ok(capability.supportsThinking("gemini-3.8-flash"), "the gemini-3 family is covered");
assert.ok(!capability.supportsThinking("gpt-4o-mini") && !capability.supportsThinking("qwen3"),
  "unrelated models stay untouched");
console.log("PASS the shared capability module covers deepseek + gpt-5.6 + minimax-m3 + gemini-3 only");

// The predicate is only useful if something downstream understands the field it
// emits. A `/responses` target rewrites `thinking` into `reasoning`; without that
// mapping the widened gate would send a field nobody reads.
var compat = require("./responses-api-compat.js");
var translated = compat.chatRequestToResponses({
  model: "gpt-5.6-sol",
  messages: [{ role: "user", content: "x" }],
  thinking: { type: "disabled" }
});
assert.ok(translated.reasoning, "a disabled thinking intent must survive the /responses rewrite");
assert.ok(translated.thinking === undefined, "the chat-completions spelling must not leak into the Responses body");
console.log("PASS a disabled thinking intent reaches the Responses body as reasoning");

console.log("thinking gate smoke: 4/4 passed");
