"use strict";
/**
 * verify-frame-gate.js — the L2 teaching window may only touch the adaptive
 * model family, and the frame it injects must carry the closing question that
 * names the current concept.
 *
 * The behavioural part is the tracked smoke test (139 checks); this gate adds
 * the route wiring and the family gate.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const ROUTE = path.join(REPO, "resources", "server", ".next", "server", "app", "api", "chat", "route.js");
let checks = 0;
function ok(label, fn) {
  fn();
  checks += 1;
  console.log("  ok - " + label);
}

const route = fs.readFileSync(ROUTE, "utf8");
const L2 = require(path.join(REPO, "resources", "server", "lib", "adaptive", "l2-window.js"));

ok("the route passes the effective model into the window builder", () => {
  assert.ok(route.indexOf("_L2.buildTurn({model:String(aj||\"\")") >= 0, "the window must be built for the effective model");
  assert.ok(route.indexOf("if(_turn&&_turn.frameText)") >= 0, "the frame must only be applied when it exists");
  assert.ok(route.indexOf("global.__L2_WINDOW__") >= 0, "the route must read the window from the global");
});

ok("a non-adaptive model gets no frame and keeps its prompt bytes", () => {
  const prompt = "## 当前教材内容\n正文";
  const turn = L2.buildTurn({ model: "deepseek-v4.1-flash", promptText: prompt, learnerText: "hi" });
  assert.strictEqual(turn.frameText, "");
  assert.strictEqual(turn.promptText, prompt);
});

ok("the window recognises only the adaptive model family", () => {
  ["MiniMax-M3.1-Flash", "minimax-m3", "MiniMax-M3"].forEach((model) => assert.ok(L2.isAdaptive(model), model + " must be adaptive"));
  ["deepseek-chat", "deepseek-v4.1-flash", "gpt-5.6", "qwen-max", "glm-4.6"].forEach((model) => assert.ok(!L2.isAdaptive(model), model + " must not be adaptive"));
});

ok("the window source carries the page memory and the closing question", () => {
  const src = fs.readFileSync(path.join(REPO, "resources", "server", "lib", "adaptive", "l2-window.js"), "utf8");
  assert.ok(src.indexOf("上一轮讲到了第") >= 0, "the frame must recall the last page");
  assert.ok(src.indexOf("收尾时原样问这一句") >= 0, "the frame must carry the closing question");
  assert.ok(src.indexOf("关于「") >= 0, "the closing question must name the concept title");
  assert.ok(src.indexOf("不得快进") < 0, "the pinning phrase must be gone");
  assert.ok(src.indexOf("本节课到第") >= 0, "the frame must state the class end page");
});

ok("the tracked window smoke test passes", () => {
  const out = execFileSync(process.execPath, [path.join(REPO, "resources", "server", "lib", "adaptive", "l2-window-smoke-test.js")], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.ok(/PASS/.test(out), out);
});

console.log("verify-frame-gate: PASS (" + checks + " checks)");
