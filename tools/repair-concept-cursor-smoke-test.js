#!/usr/bin/env node
// repair-concept-cursor-smoke-test.js — 游标对账工具的行为契约（R0-3）。
//
// 1) 冻结判定与 P1 同一阈值：游标卡首页 < lastTaughtPage - lag 才算冻结；
// 2) dry-run 绝不写盘；
// 3) --apply 推进游标到「第一张首页 >= lastTaughtPage 且未完成」的卡，
//    备份先行、completedConceptIds 绝不动（只追账、不补账）、写后重读校验；
// 4) 修复后再分析 = healthy（幂等）。
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const Tool = require(path.join(__dirname, "repair-concept-cursor.js"));

let checks = 0;
function ok(condition, label) {
  checks += 1;
  assert.ok(condition, "FAIL: " + label);
  console.log("  ok - " + label);
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "repair-cursor-"));

// 造一本教材：5 张单页卡（47–51），队列顺序即页码顺序。
function makeTextbook(name, stateFields) {
  const dir = path.join(ROOT, name);
  const kbDir = path.join(dir, "knowledge_base");
  fs.mkdirSync(path.join(kbDir, "cards"), { recursive: true });
  fs.writeFileSync(path.join(kbDir, "build_status.json"), JSON.stringify({ state: "done", activationEligible: true }), "utf-8");
  const ids = [];
  for (let page = 47; page <= 51; page++) ids.push("c" + page + "_第" + page + "页卡");
  fs.writeFileSync(path.join(kbDir, "teaching_map.json"), JSON.stringify({
    sequence: [{ phase: 1, card_ids: ids }]
  }), "utf-8");
  fs.writeFileSync(path.join(kbDir, "index.json"), JSON.stringify({
    cards: ids.map((id, i) => ({ concept_id: id, source_pages: [47 + i, 47 + i] }))
  }), "utf-8");
  for (let i = 0; i < ids.length; i++) {
    fs.writeFileSync(path.join(kbDir, "cards", ids[i] + ".json"), JSON.stringify({
      concept_id: ids[i],
      title: "第 " + (47 + i) + " 页卡",
      source_pages: [47 + i, 47 + i],
      qa_pairs: [{ q: "第 " + (47 + i) + " 页讲了什么？", a: "……" }]
    }), "utf-8");
  }
  fs.writeFileSync(path.join(dir, "progress_state.json"), JSON.stringify(Object.assign({
    schemaVersion: 3,
    textbookId: name,
    activeConceptId: "c47_第47页卡",
    nextConceptId: "c48_第48页卡",
    activeConceptCheckId: "c47_第47页卡",
    activeConceptCheckCount: 0,
    lastTaughtPage: 50,
    currentPage: 50,
    completedConceptIds: ["c46_更早的卡"],
    completedTitles: [],
  }, stateFields || {}), null, 2), "utf-8");
  return dir;
}

/* --- 1. 冻结判定 + dry-run 不写盘 --- */
const frozenDir = makeTextbook("TB-frozen", {});
const before = fs.readFileSync(path.join(frozenDir, "progress_state.json"), "utf-8");
const analysis = Tool.analyzeTextbook(frozenDir, { lag: 1 });
ok(analysis.status === "frozen", "游标卡（p.47）落后已验证教到页（p.50）⇒ 判为冻结：" + analysis.status);
ok(analysis.cursor.conceptId === "c47_第47页卡", "报告点名当前游标");
ok(analysis.target && analysis.target.conceptId === "c50_第50页卡", "修复目标 = 第一张首页 >= 50 的未完成卡：" + (analysis.target && analysis.target.conceptId));
ok(analysis.target.nextConceptId === "c51_第51页卡", "目标带上 nextConceptId：" + analysis.target.nextConceptId);
ok(analysis.skippedCards.length === 2 && analysis.skippedCards[0].conceptId === "c48_第48页卡", "跳过的卡只报告不补记（48/49）：" + analysis.skippedCards.length);
ok(fs.readFileSync(path.join(frozenDir, "progress_state.json"), "utf-8") === before, "analyzeTextbook 纯读，不写盘");

/* --- 2. 滞后 1 页不算冻结（与 P1 阈值一致） --- */
const borderDir = makeTextbook("TB-border", { activeConceptId: "c49_第49页卡" });
ok(Tool.analyzeTextbook(borderDir, { lag: 1 }).status === "healthy", "落后 1 页（49 vs 50，lag=1）⇒ 不判冻结");

/* --- 3. --apply：备份 + 推进 + 只追账不补账 + 幂等 --- */
const result = Tool.repairTextbook(frozenDir, analysis);
ok(result.ok === true, "修复成功");
ok(fs.existsSync(path.join(result.backupPath, "progress_state.json")), "写前备份落在 .repair-backup/<ISO>/");
ok(fs.readFileSync(path.join(result.backupPath, "progress_state.json"), "utf-8") === before, "备份内容与写前逐字节一致");
const repaired = JSON.parse(fs.readFileSync(path.join(frozenDir, "progress_state.json"), "utf-8"));
ok(repaired.activeConceptId === "c50_第50页卡", "游标推进到目标卡：" + repaired.activeConceptId);
ok(repaired.nextConceptId === "c51_第51页卡", "nextConceptId 同步推进：" + repaired.nextConceptId);
ok(repaired.activeConceptCheckId === "c50_第50页卡" && repaired.activeConceptCheckCount === 0, "概念检查状态归零重来");
ok(repaired.taughtCursor && repaired.taughtCursor.reason === Tool.REASON, "taughtCursor 记录修复来源：" + (repaired.taughtCursor && repaired.taughtCursor.reason));
ok(repaired.taughtCursor.startPage === 50 && repaired.taughtCursor.endPage === 50, "taughtCursor 页码 = 目标卡页码");
ok(repaired.lastTaughtPage === 50, "lastTaughtPage 不动（只追账）");
ok(repaired.completedConceptIds.length === 1 && repaired.completedConceptIds[0] === "c46_更早的卡",
  "completedConceptIds 绝不补记（48/49 保持未完成）：" + repaired.completedConceptIds.join(","));
ok(Tool.analyzeTextbook(frozenDir, { lag: 1 }).status === "healthy", "修复后再分析 = healthy（幂等）");

/* --- 4. 目标卡已完成 ⇒ 顺延到下一张未完成的 --- */
const doneTargetDir = makeTextbook("TB-done-target", { completedConceptIds: ["c50_第50页卡"] });
const doneAnalysis = Tool.analyzeTextbook(doneTargetDir, { lag: 1 });
ok(doneAnalysis.status === "frozen" && doneAnalysis.target.conceptId === "c51_第51页卡",
  "首页 >= 50 的卡已完成 ⇒ 顺延到 c51：" + (doneAnalysis.target && doneAnalysis.target.conceptId));
ok(doneAnalysis.target.nextConceptId === null, "队列末尾 nextConceptId = null");

/* --- 5. 异常形态各就各位 --- */
const noTaughtDir = makeTextbook("TB-no-taught", { lastTaughtPage: null, currentPage: null });
ok(Tool.analyzeTextbook(noTaughtDir, {}).status === "no-taught-page", "没有已验证教到页 ⇒ no-taught-page");
const notInQueueDir = makeTextbook("TB-not-in-queue", { activeConceptId: "ghost_不存在的卡" });
ok(Tool.analyzeTextbook(notInQueueDir, {}).status === "active-not-in-queue", "游标不在队列里 ⇒ active-not-in-queue（另一种病，不动它）");
const noForwardDir = makeTextbook("TB-no-forward", { lastTaughtPage: 60, currentPage: 60 });
ok(Tool.analyzeTextbook(noForwardDir, { lag: 1 }).status === "frozen-no-forward-card", "教到页超出全部卡 ⇒ frozen-no-forward-card");
const pageOnlyDir = path.join(ROOT, "TB-page-only");
fs.mkdirSync(pageOnlyDir, { recursive: true });
fs.writeFileSync(path.join(pageOnlyDir, "progress_state.json"), JSON.stringify({ activeConceptId: "x", lastTaughtPage: 9 }), "utf-8");
ok(Tool.analyzeTextbook(pageOnlyDir, {}).status === "page_only", "没有知识库 ⇒ page_only，跳过");
const noStateDir = path.join(ROOT, "TB-no-state");
fs.mkdirSync(noStateDir, { recursive: true });
ok(Tool.analyzeTextbook(noStateDir, {}).status === "no-state", "没有 progress_state.json ⇒ no-state");

/* --- 6. 游标同时出现在完成列表 ⇒ 照样修，并如实上报 --- */
const alsoDoneDir = makeTextbook("TB-also-done", { completedConceptIds: ["c47_第47页卡"] });
const alsoDone = Tool.analyzeTextbook(alsoDoneDir, { lag: 1 });
ok(alsoDone.status === "frozen" && alsoDone.cursor.alsoCompleted === true, "游标既 active 又 completed（事故现场形态）⇒ 上报 alsoCompleted");

/* --- 7. run() 汇总：dry-run 不写、--apply 才写 --- */
const runDir = makeTextbook("TB-run", {});
const dryResult = Tool.run({ dir: runDir, lag: 1 });
ok(dryResult.frozen.length === 1 && dryResult.applied.length === 0, "run dry-run：报告冻结但不修复");
ok(JSON.parse(fs.readFileSync(path.join(runDir, "progress_state.json"), "utf-8")).activeConceptId === "c47_第47页卡", "run dry-run 后状态文件原样");
const applyResult = Tool.run({ dir: runDir, lag: 1, apply: true });
ok(applyResult.applied.length === 1 && applyResult.errors.length === 0, "run --apply：修复 1 本无错误");
ok(JSON.parse(fs.readFileSync(path.join(runDir, "progress_state.json"), "utf-8")).activeConceptId === "c50_第50页卡", "run --apply 后游标已推进");

fs.rmSync(ROOT, { recursive: true, force: true });

console.log("repair-concept-cursor-smoke-test: PASS (" + checks + " checks)");
