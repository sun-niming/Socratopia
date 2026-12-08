"use strict";

/**
 * Telemetry for the invisible reply backstop.
 *
 * 2026-11-17 (WP-N4 of outputs/课堂回复体验修复方案-2026-11-17.md).
 *
 * The backstop shortens the COPY of the reply that the teaching state
 * machine works with. It never touches what the learner sees and never
 * touches the stored chat message, so the only way to learn whether it
 * fires is to ask for a log line. This module appends one JSON object per
 * firing to <logs dir>/reply-backstop.jsonl, so the trigger rate can be
 * watched after the release (the plan's E1: tune the threshold with the
 * telemetry after a week).
 *
 * Rules:
 *  - telemetry must never break a reply: every failure is swallowed and the
 *    write returns null;
 *  - the log directory is resolved on demand: SOCRATOPIA_LOGS_DIR wins, then
 *    <PROJECT_ROOT>/logs (the packaged app's writable root), then the OS temp
 *    directory;
 *  - one JSON object per line, appended (never rewritten).
 */

var fs = require("fs");
var os = require("os");
var path = require("path");

var LOG_FILE = "reply-backstop.jsonl";
var LOGS_ENV = "SOCRATOPIA_LOGS_DIR";

function envValue(name) {
  try {
    return String((process.env && process.env[name]) || "").trim();
  } catch (_) {
    return "";
  }
}

/** The directory the JSONL log lives in. Created on demand. */
function resolveLogDir() {
  var dir = envValue(LOGS_ENV);
  if (!dir) {
    var root = envValue("PROJECT_ROOT");
    if (root) dir = path.join(root, "logs");
    else dir = path.join(os.tmpdir(), "socratopia-logs");
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {
    // The append below reports the real problem; never throw here.
  }
  return dir;
}

function logPath() {
  return path.join(resolveLogDir(), LOG_FILE);
}

/**
 * Appends one row to <logs dir>/<fileName>.
 * Returns the file path on success, null when the line could not be written.
 * Never throws: telemetry must never break a reply.
 */
function appendJsonl(fileName, row) {
  try {
    var name = String(fileName || LOG_FILE);
    if (!name) return null;
    var file = path.join(resolveLogDir(), name);
    fs.appendFileSync(file, JSON.stringify(row || {}) + "\n", "utf-8");
    return file;
  } catch (_) {
    return null;
  }
}

/**
 * Appends one firing to the JSONL log.
 * Returns the file path on success, null when the line could not be written.
 */
function logBackstopFire(entry) {
  try {
    var src = entry || {};
    var row = {
      time: new Date().toISOString(),
      conversationId: src.conversationId != null ? String(src.conversationId) : "",
      proseChars: Number(src.proseChars) || 0,
      keptChars: Number(src.keptChars) || 0,
      hasFigure: !!src.hasFigure
    };
    return appendJsonl(LOG_FILE, row);
  } catch (_) {
    return null;
  }
}

/** The most recent entries, newest last. Never throws. */
function readRecent(limit) {
  try {
    var file = logPath();
    if (!fs.existsSync(file)) return [];
    var raw = fs.readFileSync(file, "utf-8").trim();
    if (!raw) return [];
    var lines = raw.split("\n");
    var n = limit > 0 ? limit : lines.length;
    return lines.slice(-n).map(function (line) {
      try { return JSON.parse(line); } catch (_) { return null; }
    }).filter(Boolean);
  } catch (_) {
    return [];
  }
}

module.exports = {
  LOG_FILE: LOG_FILE,
  LOGS_ENV: LOGS_ENV,
  appendJsonl: appendJsonl,
  logBackstopFire: logBackstopFire,
  logPath: logPath,
  readRecent: readRecent,
  resolveLogDir: resolveLogDir
};
