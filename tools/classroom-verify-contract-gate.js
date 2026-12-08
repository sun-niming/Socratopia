"use strict";
/**
 * verify-contract-gate.js — the classroom contract block may only be injected
 * for the adaptive model family, and it must keep its four rules.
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
const Contract = require(path.join(REPO, "resources", "server", "lib", "adaptive", "classroom-contract.js"));

ok("the route builds the contract for the effective model", () => {
  assert.ok(route.indexOf("_CCB.buildBlock({model:String(aj||\"\")") >= 0, "the contract must be built for the effective model");
  assert.ok(route.indexOf("if(_ccb&&_ccb.text)") >= 0, "the contract must only be injected when it has text");
});

ok("only the adaptive model family gets the contract", () => {
  ["MiniMax-M3.1-Flash", "minimax-m3", "MiniMax-M3"].forEach((model) => {
    assert.ok(Contract.isAdaptiveModel(model), model + " must be adaptive");
    const block = Contract.buildBlock({ model: model, conversationId: "verify" });
    assert.ok(block && block.text && block.text.length > 100, model + " must get the contract block");
  });
  ["deepseek-chat", "deepseek-v4.1-flash", "deepseek-v4-flash", "gpt-5.6", "gpt-4o", "qwen-max", "glm-4.6"].forEach((model) => {
    assert.ok(!Contract.isAdaptiveModel(model), model + " must not be adaptive");
    const block = Contract.buildBlock({ model: model, conversationId: "verify" });
    assert.strictEqual(block.text, "", model + " must not get the contract block");
  });
});

ok("the contract keeps its four rules", () => {
  const block = Contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "verify" });
  assert.ok(block.text.indexOf("一轮只讲一个知识点") >= 0, "rule 1 (one knowledge point per turn) must survive");
  assert.ok(block.text.indexOf("一轮最多问一个问题") >= 0, "rule 2 (one question per turn) must survive");
  assert.ok(block.text.indexOf("原文") >= 0 && block.text.indexOf("页码") >= 0, "rule 3 (citation discipline) must survive");
  assert.ok(block.text.indexOf("独立公式") >= 0, "rule 4 (formula formatting) must survive");
});

ok("the tracked contract smoke test passes", () => {
  const out = execFileSync(process.execPath, [path.join(REPO, "resources", "server", "lib", "adaptive", "classroom-contract-smoke-test.js")], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.ok(/PASS/.test(out), out);
});

console.log("verify-contract-gate: PASS (" + checks + " checks)");
