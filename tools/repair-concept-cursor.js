#!/usr/bin/env node
// tools/repair-concept-cursor.js — 对账并修复「冻结的概念游标」（R0-3，2026-11-30 回讲事故）。
//
// 背景：概念游标（progress_state.json 的 activeConceptId）可能冻在旧页卡上——
// 概念检查要求收尾问句字面点名概念，模型做不到 ⇒ checkCount 恒 0 ⇒ 队列永不前进
// （2026-11-30 KUnc 课堂：13 轮冻在 282_一次性读取全部文件行 / p.89，而
// lastTaughtPage 已经到 95）。P1（l2-window 滞后降级）+ P3（锚点硬下限）防住了
// 「回讲到达学员」，但死锁状态本身需要这条命令现场修复。
//
// 判定（与 P1 同一阈值）：游标卡首页 < lastTaughtPage - lag（lag 默认 1）⇒ 冻结。
// 修复（只追账、不补账）：游标推进到「队列中第一张首页 >= lastTaughtPage 且未完成」
// 的卡；绝不动 completedConceptIds —— 把没检查过的概念标成已讲是另一个方向的错误。
//
//   node tools/repair-concept-cursor.js                          # dry-run：扫描全部世界/教材
//   node tools/repair-concept-cursor.js --world=KU --textbook=KUnc
//   node tools/repair-concept-cursor.js --world=KU --textbook=KUnc --apply
//   node tools/repair-concept-cursor.js --dir=<textbookDir> [--apply] [--lag=1]
//
// 默认 dry-run 只诊断；--apply 才写盘，写前备份到 <textbookDir>/.repair-backup/<ISO>/，
// 写后重读校验（对齐 tools/normalize-citation-history.js 的 dry-run/apply/备份惯例）。
"use strict";

const fs = require("fs");
const path = require("path");

const KbProgress = require("../resources/server/lib/progress/kb-progress.js");
const Resume = require("../resources/server/lib/resume/progress-resume.js");

const REASON = "repair_concept_cursor";

function parseArgs(argv) {
  const out = { lag: 1 };
  for (const arg of argv.slice(2)) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(arg);
    if (!m) continue;
    out[m[1]] = m[2] === undefined ? true : m[2];
  }
  out.lag = Math.max(0, Math.floor(Number(out.lag) || 0));
  return out;
}

function defaultRoot() {
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || ".", "AppData", "Roaming");
  return path.join(appData, "socratopia", "project-data");
}

// 遍历 <root>/accounts/<account>/profiles/<profile>/worlds/<world>/textbooks/<textbook>，
// 只收有 progress_state.json 的教材目录。
function textbookDirs(root, filters) {
  const out = [];
  const accountsDir = path.join(root, "accounts");
  if (!fs.existsSync(accountsDir)) return out;
  for (const account of fs.readdirSync(accountsDir)) {
    const profilesDir = path.join(accountsDir, account, "profiles");
    if (!fs.existsSync(profilesDir)) continue;
    for (const profile of fs.readdirSync(profilesDir)) {
      if (filters.profile && filters.profile !== profile) continue;
      const worldsDir = path.join(profilesDir, profile, "worlds");
      if (!fs.existsSync(worldsDir)) continue;
      for (const world of fs.readdirSync(worldsDir)) {
        if (filters.world && filters.world !== world) continue;
        const textbooksDir = path.join(worldsDir, world, "textbooks");
        if (!fs.existsSync(textbooksDir)) continue;
        for (const textbook of fs.readdirSync(textbooksDir)) {
          if (filters.textbook && filters.textbook !== textbook) continue;
          const dir = path.join(textbooksDir, textbook);
          if (!fs.existsSync(path.join(dir, "progress_state.json"))) continue;
          out.push({ account, profile, world, textbook, dir });
        }
      }
    }
  }
  return out;
}

function normalizePage(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function firstPageOf(entry) {
  const pages = entry && entry.sourcePages;
  return Array.isArray(pages) && pages.length ? normalizePage(pages[0]) : 0;
}

function completedLookup(state) {
  const done = {};
  (state.completedConceptIds || []).forEach((id) => { done[String(id)] = true; });
  (state.completedTitles || []).forEach((id) => { done[String(id)] = true; });
  return done;
}

// 分析一本教材：游标是否冻结、修复目标是谁。纯读，不写。
function analyzeTextbook(textbookDir, opts) {
  opts = opts || {};
  const lag = opts.lag == null ? 1 : opts.lag;
  const report = { textbookDir: String(textbookDir), status: "healthy", lag: lag };

  const state = Resume.readState(textbookDir);
  if (!state) { report.status = "no-state"; return report; }
  const lastTaughtPage = normalizePage(state.lastTaughtPage) || normalizePage(state.currentPage);
  if (!lastTaughtPage) { report.status = "no-taught-page"; return report; }
  report.lastTaughtPage = lastTaughtPage;

  const activeId = state.activeConceptId ? String(state.activeConceptId) : "";
  if (!activeId) { report.status = "no-active-concept"; return report; }

  const loaded = KbProgress.loadQueue(textbookDir);
  if (loaded.mode !== "kb") { report.status = loaded.mode; return report; }
  const queue = loaded.queue;

  let cursorIndex = -1;
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i];
    if (entry.cardId === activeId || entry.conceptId === activeId || entry.title === activeId) { cursorIndex = i; break; }
  }
  if (cursorIndex < 0) {
    report.status = "active-not-in-queue";
    report.activeConceptId = activeId;
    return report;
  }

  const cursor = queue[cursorIndex];
  const cursorFirstPage = firstPageOf(cursor);
  const done = completedLookup(state);
  report.activeConceptId = cursor.conceptId;
  report.cursor = {
    conceptId: cursor.conceptId,
    title: cursor.title,
    queueIndex: cursorIndex,
    firstPage: cursorFirstPage,
    // 游标卡同时出现在完成列表里（事故现场的真实形态：282 既 active 又 completed）
    alsoCompleted: !!(done[cursor.conceptId] || done[cursor.cardId] || done[cursor.title]),
  };

  if (!cursorFirstPage || cursorFirstPage >= lastTaughtPage - lag) return report; // healthy

  report.status = "frozen";
  // 被跳过（讲过但没检查）的卡：只报告，不补记完成 —— 只追账、不补账。
  report.skippedCards = [];
  for (let i = cursorIndex + 1; i < queue.length; i++) {
    const entry = queue[i];
    const firstPage = firstPageOf(entry);
    if (!firstPage || firstPage >= lastTaughtPage) break;
    if (done[entry.conceptId] || done[entry.cardId] || done[entry.title]) continue;
    report.skippedCards.push({ conceptId: entry.conceptId, title: entry.title, firstPage: firstPage });
  }
  // 目标：队列里游标之后、第一张首页 >= lastTaughtPage 且未完成的卡。
  for (let i = cursorIndex + 1; i < queue.length; i++) {
    const entry = queue[i];
    const firstPage = firstPageOf(entry);
    if (!firstPage || firstPage < lastTaughtPage) continue;
    if (done[entry.conceptId] || done[entry.cardId] || done[entry.title]) continue;
    report.target = {
      conceptId: entry.conceptId,
      title: entry.title,
      queueIndex: i,
      firstPage: firstPage,
      lastPage: normalizePage(entry.sourcePages[entry.sourcePages.length - 1]) || firstPage,
      nextConceptId: i + 1 < queue.length ? queue[i + 1].conceptId : null,
    };
    break;
  }
  if (!report.target) report.status = "frozen-no-forward-card";
  return report;
}

// 备份 + 写入 + 重读校验。返回 { ok, backupPath, error? }。
function repairTextbook(textbookDir, report) {
  const stateFile = path.join(String(textbookDir), "progress_state.json");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(String(textbookDir), ".repair-backup", stamp);
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(stateFile, path.join(backupDir, "progress_state.json"));
  } catch (e) {
    return { ok: false, error: "backup failed: " + e.message };
  }

  const target = report.target;
  const written = Resume.writeState(textbookDir, {
    activeConceptId: target.conceptId,
    nextConceptId: target.nextConceptId,
    activeConceptCheckId: target.conceptId,
    activeConceptCheckCount: 0,
    taughtCursor: {
      chunkId: "concept-" + target.conceptId,
      ordinal: target.queueIndex,
      startPage: target.firstPage,
      endPage: target.lastPage,
      status: "active",
      ready: true,
      committedAt: new Date().toISOString(),
      reason: REASON,
    },
  });
  if (!written) return { ok: false, backupPath: backupDir, error: "writeState failed" };

  const reread = Resume.readState(textbookDir) || {};
  if (String(reread.activeConceptId || "") !== target.conceptId) {
    return { ok: false, backupPath: backupDir, error: "verify failed: activeConceptId=" + reread.activeConceptId };
  }
  return { ok: true, backupPath: backupDir, nextConceptId: reread.nextConceptId || null };
}

function describe(report) {
  const lines = [];
  const loc = report.world ? (report.world + "/" + report.textbook) : report.textbookDir;
  if (report.status === "frozen") {
    lines.push("[frozen] " + loc);
    lines.push("  游标: " + report.cursor.conceptId + "（" + report.cursor.title + "，第 " + report.cursor.firstPage + " 页" +
      (report.cursor.alsoCompleted ? "，同时在完成列表里" : "") + "）");
    lines.push("  已验证教到: 第 " + report.lastTaughtPage + " 页（落后 " + (report.lastTaughtPage - report.cursor.firstPage) + " 页）");
    if (report.skippedCards.length) {
      lines.push("  跳过不补记: " + report.skippedCards.length + " 张（讲过但没检查，保持未完成）——首张 " +
        report.skippedCards[0].conceptId + "，末张 " + report.skippedCards[report.skippedCards.length - 1].conceptId);
    }
    lines.push("  修复目标: " + report.target.conceptId + "（" + report.target.title + "，第 " + report.target.firstPage + " 页）");
  } else if (report.status === "frozen-no-forward-card") {
    lines.push("[frozen-no-forward-card] " + loc + "  游标 " + report.cursor.conceptId +
      "（第 " + report.cursor.firstPage + " 页）落后于已验证教到第 " + report.lastTaughtPage +
      " 页，但队列里找不到首页 >= 教到页的未完成卡（可能已到教材末尾）");
  } else if (report.status !== "healthy") {
    lines.push("[" + report.status + "] " + loc);
  }
  return lines;
}

function run(opts) {
  opts = opts || {};
  const apply = !!opts.apply;
  const dirs = opts.dir
    ? [{ account: "", profile: "", world: "", textbook: path.basename(String(opts.dir)), dir: String(opts.dir) }]
    : textbookDirs(opts.root || defaultRoot(), { profile: opts.profile, world: opts.world, textbook: opts.textbook });

  const reports = [];
  const applied = [];
  const errors = [];
  for (const item of dirs) {
    const report = analyzeTextbook(item.dir, { lag: opts.lag });
    report.world = item.world;
    report.textbook = item.textbook;
    reports.push(report);
    for (const line of describe(report)) console.log(line);
    if (report.status === "frozen" && apply) {
      const result = repairTextbook(item.dir, report);
      if (result.ok) {
        applied.push(report);
        console.log("  已修复（备份: " + result.backupPath + "）");
      } else {
        errors.push({ report: report, error: result.error });
        console.log("  修复失败: " + result.error);
      }
    }
  }
  const frozen = reports.filter((r) => r.status === "frozen" || r.status === "frozen-no-forward-card");
  console.log("");
  console.log("扫描 " + reports.length + " 本教材，冻结 " + frozen.length + " 本" +
    (apply ? "，已修复 " + applied.length + " 本" : "（dry-run，未写盘；加 --apply 实际修复）"));
  return { reports: reports, frozen: frozen, applied: applied, errors: errors };
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  const result = run(args);
  process.exit(result.errors.length ? 1 : 0);
}

module.exports = { parseArgs, defaultRoot, textbookDirs, analyzeTextbook, repairTextbook, run, REASON };
