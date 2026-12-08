"use strict";
/**
 * verify-route-delta.js — the DeepSeek path must be byte-identical.
 *
 * The WP3 clamp was patched into the compiled chat route. The compiled route
 * is minified into ONE line, so a line diff is useless here. This gate proves
 * the invariant directly:
 *
 *   1. the route no longer shapes the streamed text (2026-11-17 / WP-N1: the
 *      visible clamp is retired) and the pre-WP3 route did not have one
 *      either — but the current route does carry the invisible backstop;
 *   2. the prompt assembly (history budget, context sections, resource
 *      context, contract injection, L2 window) is byte-identical between the
 *      two routes — a non-adaptive model therefore receives the very same
 *      prompt bytes as before;
 *   3. the backstop only switches on for the adaptive model family and is a
 *      no-op for every other model;
 *   4. the end-to-end smoke proves a DeepSeek turn is byte-identical to the
 *      provider answer.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const ROUTE_REL = "resources/server/.next/server/app/api/chat/route.js";
const ROUTE = path.join(REPO, ROUTE_REL);
const BASE_COMMIT = "aa0ca3c^"; // the commit before the WP3 clamp
let checks = 0;
function ok(label, fn) {
  fn();
  checks += 1;
  console.log("  ok - " + label);
}

const current = fs.readFileSync(ROUTE, "utf8");
const before = execFileSync("git", ["show", BASE_COMMIT + ":" + ROUTE_REL], {
  cwd: REPO,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});

function region(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  if (start < 0) throw new Error("start marker not found: " + startMarker);
  const end = text.indexOf(endMarker, start);
  if (end < 0) throw new Error("end marker not found: " + endMarker);
  return { start, end, body: text.slice(start, end + endMarker.length) };
}

ok("the pre-WP3 route is available for the comparison", () => {
  assert.ok(before.length > 100000, "the base route looks truncated");
  assert.notStrictEqual(before, current, "the route must differ from the base");
});

ok("neither the current nor the base route shapes the streamed text", () => {
  // WP-N1 (2026-11-17): the visible clamp is retired. The learner must see
  // the model's own answer, whole.
  for (const needle of ["clampCutForModel", "clampForModel", "_clampBuf", "_clampSent"]) {
    assert.ok(current.indexOf(needle) < 0, "the route must not carry " + needle);
    assert.ok(before.indexOf(needle) < 0, "the base route must not carry " + needle);
  }
});

ok("the current route carries the invisible backstop and the base route does not", () => {
  for (const needle of ["backstopForModel", "[reply-backstop] fired conv="]) {
    assert.ok(current.indexOf(needle) >= 0, "the route must carry " + needle);
    assert.ok(before.indexOf(needle) < 0, "the base route must not carry " + needle);
  }
});

ok("the prompt assembly is byte-identical to the pre-WP3 route", () => {
  // From the history budget up to the voice context: the whole prompt
  // assembly (history trim, context sections, resource context, contract
  // block, L2 window) must not have moved by a single byte.
  const startMarker = "let f=ae.length>0?[...ae,...c]:c;";
  const endMarker = "async function l(a,c,d,e,g)"; // the model call itself
  const a = region(before, startMarker, endMarker);
  const b = region(current, startMarker, endMarker);
  assert.strictEqual(b.body, a.body, "the prompt assembly changed (" + a.body.length + " vs " + b.body.length + " bytes)");
  assert.ok(a.body.length > 5000, "the compared region must be the real prompt assembly, got " + a.body.length);
});

ok("the backstop switches on only inside the adaptive gate", () => {
  const gate = current.indexOf("_clampMod.isBudgetModel(aj)");
  const on = current.indexOf("_clampOn=!0");
  assert.ok(gate >= 0 && on > gate, "the backstop must switch on behind isBudgetModel(aj)");
  assert.strictEqual(current.split("_clampOn=!0").length - 1, 1, "the backstop must switch on exactly once");
  assert.strictEqual(current.split("_clampOn=!1").length - 1, 2, "the backstop must default to off (init + catch)");
});

ok("the budget gate only opens for the adaptive model family", () => {
  const Budget = require(path.join(REPO, "resources", "server", "lib", "adaptive", "teaching-length-budget.js"));
  const adaptive = ["MiniMax-M3.1-Flash", "minimax-m3", "MiniMax-M3"];
  const others = [
    "deepseek-chat",
    "deepseek-v4.1-flash",
    "deepseek-v4-flash",
    "gpt-5.6",
    "gpt-4o",
    "qwen-max",
    "glm-4.6",
  ];
  adaptive.forEach((model) => assert.ok(Budget.isBudgetModel(model), model + " must be gated"));
  others.forEach((model) => assert.ok(!Budget.isBudgetModel(model), model + " must stay byte-identical"));
});

ok("the backstop of a non-adaptive model is a no-op", () => {
  const Budget = require(path.join(REPO, "resources", "server", "lib", "adaptive", "teaching-length-budget.js"));
  const text = "很长的正文。".repeat(200) + "关于「x」，问题？";
  const res = Budget.backstopForModel("deepseek-v4.1-flash", text, { maxChars: 600 });
  assert.strictEqual(res.text, text);
  assert.strictEqual(res.fired, false);
  assert.strictEqual(res.changed, false);
});

ok("the end-to-end clamp smoke proves the DeepSeek turn is byte-identical", () => {
  const out = execFileSync(process.execPath, [path.join(REPO, "resources", "server", "lib", "adaptive", "chat-reply-clamp-smoke-test.js")], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.ok(/PASS/.test(out), out);
});

console.log("verify-route-delta: PASS (" + checks + " checks)");
