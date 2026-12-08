#!/usr/bin/env node
// tools/turn-intensity-report.js — would per-turn intensity escalation fire rarely
// enough to be worth enabling? Answers from the shadow log, changes nothing.
//
// The chat lane logs one line per request (shadow mode, since 2026-11-09):
//   [turn-intensity] conv=<id> model=<m> hint=<effort> why=<a+b> applied=no
//
//   node tools/turn-intensity-report.js                 # last 7 days
//   node tools/turn-intensity-report.js --days=2
//   node tools/turn-intensity-report.js --since=2026-11-09T06:00:00Z
//   node tools/turn-intensity-report.js --log=<path>
//
// Verdict rule: the fresh-trigger rate (hard-ask / code-or-formula / long-question
// turns over all turns) must stay under TRIGGER_RATE_CAP, or the triggers are too
// sensitive and enabling escalation would spend the savings back. Hysteresis and
// soft-landing turns are escalations too, but they are the anti-sawtooth price,
// not new triggers — they are reported separately.
"use strict";

const fs = require("fs");
const path = require("path");

const TRIGGER_RATE_CAP = 0.15;
const TRIGGER_REASONS = ["hard-ask", "code-or-formula", "long-question"];
const FAMILY_FLOOR = { toggle: "low", adaptive: "medium" };
const FAMILY_OF = [
  [/^(?:deepseek|gpt-5\.6)/i, "toggle"],
  [/^minimax-m3/i, "adaptive"]
];

function parseArgs(argv) {
  const out = { days: 7 };
  for (const arg of argv.slice(2)) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(arg);
    if (!m) continue;
    out[m[1]] = m[2] === undefined ? true : m[2];
  }
  return out;
}

function defaultLog() {
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || ".", "AppData", "Roaming");
  return path.join(appData, "socratopia", "logs", "socralab_debug.log");
}

function timestampOf(line) {
  const m = /^\[(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\]/.exec(line);
  if (!m) return null;
  const t = Date.parse(m[1]);
  return Number.isFinite(t) ? t : null;
}

function familyOf(model) {
  for (const [re, fam] of FAMILY_OF) if (re.test(model || "")) return fam;
  return "";
}

function parseLine(line) {
  const m = /\[turn-intensity\] conv=(\S+) model=(\S+) hint=(\S+) why=(\S+) applied=(\S+)/.exec(line);
  if (!m) return null;
  return { conv: m[1], model: m[2], hint: m[3], reasons: m[4] === "-" ? [] : m[4].split("+"), applied: m[5] };
}

function emptyDay() {
  return { turns: 0, escalated: 0 };
}

function aggregate(records) {
  const stats = {
    turns: 0,
    triggered: 0,
    escalated: 0,          // hint above the family floor (trigger + hysteresis + soft-landing)
    byHint: {},
    byReason: {},
    byModel: {},
    byDay: {},
    appliedCounts: {},
    conversations: new Set()
  };
  for (const rec of records) {
    stats.turns += 1;
    stats.conversations.add(rec.conv);
    stats.byHint[rec.hint] = (stats.byHint[rec.hint] || 0) + 1;
    stats.appliedCounts[rec.applied] = (stats.appliedCounts[rec.applied] || 0) + 1;
    const model = stats.byModel[rec.model] || (stats.byModel[rec.model] = emptyDay());
    model.turns += 1;
    const fam = familyOf(rec.model);
    const floor = FAMILY_FLOOR[fam] || null;
    const isEscalated = floor !== null && rec.hint !== floor && rec.hint !== "default";
    if (isEscalated) { stats.escalated += 1; model.escalated += 1; }
    let fired = false;
    for (const reason of rec.reasons) {
      stats.byReason[reason] = (stats.byReason[reason] || 0) + 1;
      if (TRIGGER_REASONS.indexOf(reason) >= 0) fired = true;
    }
    if (fired) stats.triggered += 1;
  }
  return stats;
}

function verdict(stats) {
  if (!stats.turns) return { code: "no-data", text: "no [turn-intensity] records in the window — restart the app with the 2026-11-09 build first" };
  if (stats.appliedCounts.no !== stats.turns) {
    return { code: "not-shadow", text: "some records say applied!=no — the scorer is no longer a shadow; review before trusting this report" };
  }
  const rate = stats.triggered / stats.turns;
  if (rate > TRIGGER_RATE_CAP) {
    return {
      code: "too-sensitive",
      text: "fresh triggers fire on " + (rate * 100).toFixed(1) + "% of turns (cap " + TRIGGER_RATE_CAP * 100 + "%) — do NOT enable; loosen the text triggers first"
    };
  }
  const antiSaw = (stats.byReason["hysteresis"] || 0) + (stats.byReason["soft-landing"] || 0);
  const note = antiSaw > stats.triggered * 2
    ? "; hysteresis+soft-landing turns outnumber fresh triggers " + antiSaw + ":" + stats.triggered + " — escalations come in long clusters, check for oscillation"
    : "";
  return {
    code: "candidate",
    text: "fresh triggers fire on " + (rate * 100).toFixed(1) + "% of turns (cap " + TRIGGER_RATE_CAP * 100 + "%) — candidate for enabling, deepseek lane first" + note
  };
}

function pct(part, whole) {
  if (!whole) return "n/a";
  return ((part / whole) * 100).toFixed(1) + "%";
}

function scanLog(logPath, sinceMs) {
  const records = [];
  if (!fs.existsSync(logPath)) return records;
  for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
    if (!line || line.indexOf("[turn-intensity]") < 0) continue;
    const at = timestampOf(line);
    if (at !== null && at < sinceMs) continue;
    const rec = parseLine(line);
    if (rec) records.push(rec);
  }
  return records;
}

function main() {
  const args = parseArgs(process.argv);
  const logPath = args.log ? String(args.log) : defaultLog();
  const sinceMs = args.since
    ? Date.parse(String(args.since))
    : Date.now() - (Number(args.days) || 7) * 24 * 3600 * 1000;

  console.log("turn intensity shadow report");
  console.log("  window : since " + new Date(sinceMs).toISOString() + (args.since ? "" : " (" + (args.days || 7) + " days)"));
  console.log("  log    : " + logPath);
  console.log("");

  const stats = aggregate(scanLog(logPath, sinceMs));
  console.log("turns scored            : " + stats.turns + " across " + stats.conversations.size + " conversation(s)");
  console.log("fresh-trigger turns     : " + stats.triggered + "  (" + pct(stats.triggered, stats.turns) + " — the decision metric, cap " + TRIGGER_RATE_CAP * 100 + "%)");
  console.log("escalated turns (total) : " + stats.escalated + "  (" + pct(stats.escalated, stats.turns) + " — incl. hysteresis + soft landing)");

  const hints = Object.keys(stats.byHint).sort();
  if (hints.length) {
    console.log("\nby hint:");
    hints.forEach(function (h) { console.log("  " + h.padEnd(10) + stats.byHint[h] + "  (" + pct(stats.byHint[h], stats.turns) + ")"); });
  }
  const reasons = Object.keys(stats.byReason).sort(function (a, b) { return stats.byReason[b] - stats.byReason[a]; });
  if (reasons.length) {
    console.log("\nby reason:");
    reasons.forEach(function (r) { console.log("  " + r.padEnd(16) + stats.byReason[r]); });
  }
  const models = Object.keys(stats.byModel).sort();
  if (models.length) {
    console.log("\nby model:");
    models.forEach(function (m) {
      const one = stats.byModel[m];
      console.log("  " + m.padEnd(22) + "turns=" + one.turns + " escalated=" + one.escalated + " (" + pct(one.escalated, one.turns) + ")");
    });
  }

  const v = verdict(stats);
  console.log("\nverdict [" + v.code + "]: " + v.text);
  console.log("\nread it as: enabling means the hint replaces the family floor in effortPayload;");
  console.log("until then every line must say applied=no. Cross-check the cache win with");
  console.log("[direct-llm-cache] hit rate over the same window before deciding.");
}

if (require.main === module) main();

module.exports = { parseArgs: parseArgs, parseLine: parseLine, aggregate: aggregate, verdict: verdict, scanLog: scanLog, familyOf: familyOf, TRIGGER_RATE_CAP: TRIGGER_RATE_CAP };
