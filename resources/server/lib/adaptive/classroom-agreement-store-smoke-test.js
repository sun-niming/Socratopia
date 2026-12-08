#!/usr/bin/env node
"use strict";

/**
 * Smoke test for the independent classroom agreement store (D4).
 *
 * Covers:
 *  - write -> read -> injected into the framework block
 *  - the store wins over the textbook lesson log (progress.md)
 *  - legacy data (progress.md only) still yields agreements
 *  - deduplication / idempotency
 *  - migration keeps the original files and can be repeated
 *  - non-adaptive models still get an empty block
 *  - two textbooks of the same world share one store
 *  - the end-class commit appends the lesson's agreements to the store
 */

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var Store = require("./classroom-agreement-store.js");
var contract = require("./classroom-contract.js");
var Commit = require("../companion-continuity/end-class-commit.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value, "utf8");
}

var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "classroom-agreement-store-"));

// The agreement the learner gave in an earlier lesson.
var STORED = "此后每次引用都要附“原文—译文—页码”，缺一不可，作为课堂规则。";
// The same promise as it was phrased inside the old lesson log.
var MINED = "学员要求此后每次引用都要附“原文—译文—页码”。";

// --- the store is world scoped ------------------------------------------------
var worldA = path.join(tmp, "worlds", "W1");
var bookA = path.join(worldA, "textbooks", "book_a");
var bookB = path.join(worldA, "textbooks", "book_b");
write(path.join(bookA, "progress.md"), "# 2026-11-03\n\n- " + MINED + "\n");
write(path.join(bookB, "progress.md"), "# 2026-11-04\n\n- 这一段只是普通记录，讲了当天的页码范围。\n");

var storeFile = Store.agreementStorePath(worldA);
ok(storeFile === path.join(worldA, "classroom_agreements.md"), "the store must live on the world scope");
ok(path.basename(storeFile) === "classroom_agreements.md", "the store file name is fixed");

// --- write -> read ------------------------------------------------------------
var added = Store.appendAgreements(worldA, [STORED], { source: "test | unit" });
ok(added.error === null, "the append must not fail");
ok(added.added.length === 1 && added.added[0] === STORED, "the agreement must be stored verbatim");
ok(fs.existsSync(storeFile), "the store file must exist after the write");

var read = Store.readAgreements(worldA);
ok(read.length === 1, "the store must read back exactly one agreement");
ok(read[0].text === STORED, "the agreement must be kept word for word");

// --- injected into the framework block ---------------------------------------
contract.rememberContext({ conversationId: "c1", worldDir: worldA, textbookId: "book_a" });
var block = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "c1" });
ok(block.text.indexOf("## 学习者约定") >= 0, "the block must carry the agreements section");
ok(block.text.indexOf(STORED) >= 0, "the stored agreement must reach the prompt");
ok(block.sources.indexOf("classroom_agreements.md") >= 0, "the store must be listed as a source");

// --- the store wins over progress.md -----------------------------------------
ok(block.sources[0] === "classroom_agreements.md", "the store must be the first source");
ok(block.text.indexOf(STORED) < block.text.indexOf(MINED), "the store agreement must come first in the block");
ok(block.text.indexOf(MINED) >= 0, "the legacy progress.md agreement must still be there as a fallback");

// --- deduplication / idempotency ---------------------------------------------
var before = fs.readFileSync(storeFile, "utf8");
var again = Store.appendAgreements(worldA, [STORED], { source: "test | unit" });
ok(again.error === null, "a duplicate append must not fail");
ok(again.added.length === 0, "a duplicate agreement must not be stored twice");
ok(again.skipped.length === 1, "the duplicate must be reported as skipped");
ok(fs.readFileSync(storeFile, "utf8") === before, "a duplicate append must not change the store");

// --- non adaptive models stay untouched --------------------------------------
var deepseek = contract.buildBlock({ model: "deepseek-v4-flash", conversationId: "c1" });
ok(deepseek.text === "", "a non-adaptive model must get an empty block");
ok(deepseek.sources.length === 0, "a non-adaptive model must get no sources");
var gpt = contract.buildBlock({ model: "gpt-5.6-sol", conversationId: "c1" });
ok(gpt.text === "", "gpt-5.6 must get an empty block");

// --- two textbooks of one world share the store -------------------------------
contract.rememberContext({ conversationId: "c2", worldDir: worldA, textbookId: "book_b" });
var other = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "c2" });
ok(other.text.indexOf(STORED) >= 0, "another textbook of the same world must see the same agreement");
ok(other.sources.indexOf("classroom_agreements.md") >= 0, "the shared store must be listed for the other textbook");

// --- legacy data (progress.md only) ------------------------------------------
var worldB = path.join(tmp, "worlds", "W2");
var bookC = path.join(worldB, "textbooks", "book_c");
write(path.join(bookC, "progress.md"), "# 2026-10-01\n\n- " + MINED + "\n");
ok(fs.existsSync(Store.agreementStorePath(worldB)) === false, "the legacy world must have no store yet");
contract.rememberContext({ conversationId: "c3", worldDir: worldB, textbookId: "book_c" });
var legacy = contract.buildBlock({ model: "MiniMax-M3.1-Flash", conversationId: "c3" });
ok(legacy.text.indexOf(MINED) >= 0, "a legacy lesson log must still yield its agreement");
ok(legacy.sources.indexOf("progress.md") >= 0, "progress.md must stay listed as a fallback source");
ok(legacy.sources.indexOf("classroom_agreements.md") < 0, "a world without a store must not claim one");

// --- migration ----------------------------------------------------------------
var worldC = path.join(tmp, "worlds", "W3");
var bookD = path.join(worldC, "textbooks", "book_d");
var progressText = "# 2026-09-01\n\n- " + MINED + "\n";
var curatedText = "# 课堂约定\n\n- 引用一律：原文一句 + 译文 + 页码，缺一不可。\n";
write(path.join(bookD, "progress.md"), progressText);
write(path.join(bookD, "classroom_agreement.md"), curatedText);

var migrated = Store.migrateTextbookAgreements(worldC, "book_d");
ok(migrated.error === null, "the migration must not fail");
ok(migrated.added.length === 2, "the migration must move both agreements into the store");
ok(fs.readFileSync(path.join(bookD, "progress.md"), "utf8") === progressText, "the migration must not rewrite progress.md");
ok(fs.readFileSync(path.join(bookD, "classroom_agreement.md"), "utf8") === curatedText, "the migration must not rewrite the curated file");
var storeText = fs.readFileSync(Store.agreementStorePath(worldC), "utf8");
ok(storeText.indexOf("migrated:") >= 0, "the migrated entries must carry a migrated marker");
ok(storeText.indexOf(MINED) >= 0 && storeText.indexOf("缺一不可。") >= 0, "both agreements must be in the store");

var migratedAgain = Store.migrateTextbookAgreements(worldC, "book_d");
ok(migratedAgain.error === null, "a repeated migration must not fail");
ok(migratedAgain.added.length === 0, "the migration must be idempotent");
ok(fs.readFileSync(Store.agreementStorePath(worldC), "utf8") === storeText, "a repeated migration must not change the store");

// a textbook id that is not a plain segment is refused
var refused = Store.migrateTextbookAgreements(worldC, "../escape");
ok(refused.error !== null, "a non-whitelisted textbook id must be refused");

// --- format rules (plan R3.3) ------------------------------------------------
var worldE = path.join(tmp, "worlds", "W5");
var formatRules = Store.mineFormatRules("原文 然后换行写译文。原文这里你可以加点 Markdown 效果。");
ok(formatRules.length === 2, "the learner's own words must yield two rendering rules");
ok(formatRules.some(function (rule) { return rule.key === "citation.emphasizeOriginal"; }), "the bold-original rule must be found");
ok(formatRules.some(function (rule) { return rule.key === "citation.newlineBeforeTranslation"; }), "the newline rule must be found");
ok(Store.mineFormatRules("这一段只是普通记录，讲了当天的页码范围。").length === 0, "a lesson log must not yield a rendering rule");

var captured = Store.captureTurnAgreements(worldE, "原文这里你可以加点 Markdown 效果。", { source: "learner_turn" });
ok(captured.error === null, "the turn capture must not fail");
var rules = Store.readFormatRules(worldE);
ok(rules.length === 1 && rules[0].key === "citation.emphasizeOriginal" && rules[0].value === true, "the rendering rule must be readable from the store head");
ok(fs.readFileSync(Store.agreementStorePath(worldE), "utf8").indexOf("format:") >= 0, "the store must carry the structured format head");
ok(Store.readAgreements(worldE).every(function (entry) { return entry.text.indexOf("citation.") < 0; }), "the format head must never become an agreement line");
Store.captureTurnAgreements(worldE, "原文这里你可以加点 Markdown 效果。", { source: "learner_turn" });
ok(Store.readFormatRules(worldE).length === 1, "a repeated turn must not duplicate the rendering rule");
ok(fs.readFileSync(Store.agreementStorePath(worldE), "utf8").split("format:").length === 2, "the store must keep exactly one format head");

// --- the write side: the end-class commit stores the lesson's agreements -----
var worldD = path.join(tmp, "worlds", "W4");
write(path.join(worldD, "world_meta.json"), JSON.stringify({
  worldId: "world_d",
  companions: [{ candidateId: "preset_a", name: "A", companionInstanceId: "ci_a" }, null, null, null],
}, null, 2));
write(path.join(worldD, "pal_moments.md"), "## 2026-10-30 | A\n\nold pal\n");
write(path.join(worldD, "textbooks", "book_e", "progress.md"), "# 当前页码：第 1 页\n");
var lessonAgreement = "学习者要求此后每次引用都要附“原文—译文—页码”，作为课堂规则沿用。";
var commitInput = {
  worldDir: worldD,
  scope: { accountId: "acct_a", profileId: "profile_a", worldId: "world_d", conversationId: "conv_d" },
  clientOperationId: "store-unit-test",
  companion: { slotId: "npc_a", slotIndex: 0, companionInstanceId: "ci_a", candidateId: "preset_a", displayName: "A" },
  date: "2026-11-17",
  textbookId: "book_e",
  textbookTitle: "《测试教材》",
  endingPage: 50,
  teachingLanguage: "chinese",
  handoffMessages: [],
  cleanupPaths: [],
  output: {
    farewell: "再见",
    palMomentsMd: "## 2026-11-17 | A\n\n学习者掌握了测试事实。",
    progressMd: "# 当前页码：第 50 页\n\n- " + lessonAgreement + "\n",
    diaryEntry: "",
    relationMd: "",
    companionNote: "",
  },
};

Commit.commitEndClass(commitInput).then(function (result) {
  ok(result.committed === true, "the end-class commit must succeed");
  var written = fs.readFileSync(Store.agreementStorePath(worldD), "utf8");
  ok(written.indexOf(lessonAgreement) >= 0, "the lesson's agreement must land in the store");
  ok(written.indexOf("source: end-class") >= 0, "the stored agreement must record its provenance");
  var afterCommit = written;

  // a replay of the same click must not duplicate the agreement
  return Commit.commitEndClass(commitInput).then(function (replay) {
    ok(replay.replayed === true, "the second click must be a replay");
    ok(fs.readFileSync(Store.agreementStorePath(worldD), "utf8") === afterCommit, "a replay must not duplicate the agreement");
    console.log("classroom-agreement-store smoke: PASS (" + checks + " checks)");
  });
}).catch(function (error) {
  console.error("FAIL classroom agreement store smoke:", error && error.stack || error);
  process.exitCode = 1;
}).then(function () {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (err) {
    /* best effort cleanup */
  }
});
