#!/usr/bin/env node
"use strict";

/**
 * Smoke test for the classroom contract + learner memory block.
 *  - the block is gated on the adaptive family only (DeepSeek / GPT-5.6 keep
 *    a byte-identical prompt)
 *  - agreements are mined from progress.md and the lesson summaries
 *  - a curated classroom_agreement.md wins over mined lines
 *  - the chat route remembers the context and prepends the block
 *  - server.js installs the global
 */

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var contract = require("./classroom-contract.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

// --- model gate --------------------------------------------------------------
ok(contract.isAdaptiveModel("MiniMax-M3.1-Flash"), "MiniMax-M3.1-Flash is gated in");
ok(contract.isAdaptiveModel("minimax-m3"), "minimax-m3 is gated in");
ok(!contract.isAdaptiveModel("deepseek-v4-flash"), "deepseek-v4-flash is gated out");
ok(!contract.isAdaptiveModel("DeepSeek-V4.1-Flash"), "DeepSeek-V4.1-Flash is gated out");
ok(!contract.isAdaptiveModel("gpt-5.6-sol"), "gpt-5.6-sol is gated out");
ok(!contract.isAdaptiveModel("gpt-4o-mini"), "gpt-4o-mini is gated out");
ok(!contract.isAdaptiveModel(""), "empty model is gated out");

var ds = contract.buildBlock({ model: "deepseek-v4-flash", conversationId: "x" });
assert.strictEqual(ds.text, "", "deepseek must get an empty block");
assert.deepStrictEqual(ds.sources, [], "deepseek must get no sources");
checks++;

// --- contract text -----------------------------------------------------------
var ctext = contract.contractText();
ok(ctext.indexOf("【课堂契约") >= 0, "contract must be labelled");
ok(ctext.indexOf("一轮只问一个问题") >= 0, "contract must cap questions");
ok(ctext.indexOf("最后一句可见内容") >= 0, "contract must put the question last");
ok(ctext.indexOf("原文") >= 0, "contract must require the verbatim quote");
ok(ctext.indexOf("译文") >= 0, "contract must require the translation");
ok(ctext.indexOf("页码") >= 0, "contract must require the page number");
ok(ctext.indexOf("$$") >= 0, "contract must talk about display formulas");
ok(ctext.indexOf("破折号") >= 0, "contract must cap em dashes");
ok(ctext.indexOf("纠正") >= 0, "contract must require self correction");
checks++;

// --- mining ------------------------------------------------------------------
var mined = contract.mineAgreements([
  "# 2026-11-03 | 刻律德菈",
  "",
  "- 学习者主动要求核对原文，并提出此后每次引用需附“原文—译文—页码”，因英文阅读吃力，作为课堂规则沿用。",
  "- 这一段只是普通记录，讲了当天的页码范围。",
  "<!-- sourceConversationId: 0QBe -->",
  "- 短",
].join("\n"));
assert.strictEqual(mined.length, 1, "only the agreement sentence may be mined");
assert.ok(mined[0].indexOf("原文—译文—页码") >= 0, "the mined line must keep its text");
checks += 2;

// --- end-to-end with a fake world -------------------------------------------
var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "classroom-contract-"));
var worldDir = path.join(tmp, "worlds", "KU");
var textbookDir = path.join(worldDir, "textbooks", "KUnc");
fs.mkdirSync(textbookDir, { recursive: true });
fs.mkdirSync(path.join(worldDir, "lesson_summaries"), { recursive: true });
fs.writeFileSync(path.join(textbookDir, "progress.md"), [
  "## 2026-11-03 | 刻律德菈",
  "",
  "- 学习者主动要求核对原文，并提出此后每次引用需附“原文—译文—页码”，因英文阅读吃力，作为课堂规则沿用。",
  "",
].join("\n"), "utf8");
fs.writeFileSync(path.join(worldDir, "lesson_summaries", "0QBe05le92ffbSxHnROoH.md"), [
  "学习者要求按“原文—译文—页码”引用并继续学习，示意图有误后重画。",
].join("\n"), "utf8");

var key = contract.rememberContext({ conversationId: "conv-1", worldDir: worldDir, textbookId: "KUnc" });
ok(!!key, "rememberContext must return a key");

var mm = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "conv-1" });
ok(mm.text.length > 0, "MiniMax must get a block");
ok(mm.text.indexOf("## 学习者约定") >= 0, "the block must carry the agreements section");
ok(mm.text.indexOf("原文—译文—页码") >= 0, "the mined agreement must be present");
ok(mm.text.indexOf("重画") >= 0, "the lesson-summary agreement must be present");
ok(mm.sources.indexOf("progress.md") >= 0, "progress.md must be listed as a source");
ok(mm.sources.join(",").indexOf("lesson_summaries/") >= 0, "lesson summaries must be listed as a source");
checks += 7;

// --- id-based context (the way the chat route calls it) ---------------------
// The route knows profileId / worldId / textbookId, not the directories.
var prevRoot = process.env.PROJECT_ROOT;
var prevCtx = global.__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__;
var idRoot = fs.mkdtempSync(path.join(os.tmpdir(), "classroom-contract-ids-"));
var idWorld = path.join(idRoot, "accounts", "acct-1", "profiles", "prof-1", "worlds", "W2");
var idTextbook = path.join(idWorld, "textbooks", "KB2");
fs.mkdirSync(path.join(idTextbook), { recursive: true });
fs.mkdirSync(path.join(idWorld, "lesson_summaries"), { recursive: true });
fs.writeFileSync(path.join(idTextbook, "progress.md"), "- 学员要求此后每次引用都要附“原文—译文—页码”。\n", "utf8");
process.env.PROJECT_ROOT = idRoot;
global.__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__ = { getAccountId: function () { return "acct-1"; } };
var idKey = contract.rememberContext({ conversationId: "conv-2", profileId: "prof-1", worldId: "W2", textbookId: "KB2" });
ok(!!idKey, "rememberContext must resolve a key from the ids alone");
var idBlock = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "conv-2" });
ok(idBlock.text.indexOf("原文—译文—页码") >= 0, "the id-based context must mine the agreement");
ok(idBlock.sources.indexOf("progress.md") >= 0, "the id-based context must list progress.md");
checks += 3;
if (prevRoot === undefined) delete process.env.PROJECT_ROOT; else process.env.PROJECT_ROOT = prevRoot;
if (prevCtx === undefined) delete global.__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__;
else global.__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__ = prevCtx;
try {
  fs.rmSync(idRoot, { recursive: true, force: true });
} catch (err) {
  /* best effort cleanup */
}

// --- curated file wins ------------------------------------------------------
fs.writeFileSync(path.join(textbookDir, "classroom_agreement.md"), [
  "# 课堂约定",
  "- 引用一律：原文一句 + 译文 + 页码，缺一不可。",
].join("\n"), "utf8");
var mm2 = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "conv-1" });
ok(mm2.text.indexOf("缺一不可") >= 0, "the curated agreement must be present");
ok(mm2.sources.indexOf("classroom_agreement.md") >= 0, "the curated file must be listed");
checks += 2;

// --- unknown conversation -> contract only ----------------------------------
var none = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "never-seen" });
ok(none.text.indexOf("【课堂契约") >= 0, "the contract must survive without a context");
ok(none.text.indexOf("## 学习者约定") < 0, "no agreements section without a context");
checks += 2;

// --- rendering preferences (plan R3.3) ---------------------------------------
var AgreementStore = require("./classroom-agreement-store.js");
AgreementStore.writeFormatRules(worldDir, [{ key: "citation.emphasizeOriginal", value: true }]);
var mm3 = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "conv-1" });
ok(mm3.text.indexOf("## 渲染偏好") >= 0, "the rendering preferences must reach the prompt");
ok(mm3.text.indexOf("**…**") >= 0, "the rendering preference must be a deterministic instruction");
checks += 2;

try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch (err) {
  /* best effort cleanup */
}

// --- chat route wiring -------------------------------------------------------
var routePath = path.join(__dirname, "..", "..", ".next", "server", "app", "api", "chat", "route.js");
if (fs.existsSync(routePath)) {
  var src = fs.readFileSync(routePath, "utf8");
  ok(src.indexOf("__CLASSROOM_CONTRACT__") >= 0, "chat route must read the contract global");
  ok(src.indexOf("[chat] classroom-contract applied") >= 0, "chat route must log when the contract applies");
  ok(src.indexOf("rememberContext") >= 0, "chat route must remember the lesson context");
  checks += 3;
} else {
  console.log("(chat route not found - wiring check skipped)");
}

// --- server.js installs the global ------------------------------------------
var serverPath = path.join(__dirname, "..", "..", "server.js");
if (fs.existsSync(serverPath)) {
  var serverSrc = fs.readFileSync(serverPath, "utf8");
  ok(serverSrc.indexOf("__CLASSROOM_CONTRACT__") >= 0, "server.js must install the contract global");
  ok(serverSrc.indexOf("classroom-contract.js") >= 0, "server.js must point the global at the module");
  checks += 2;
}

console.log("classroom-contract smoke: PASS (" + checks + " checks)");
