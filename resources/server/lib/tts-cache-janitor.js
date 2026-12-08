"use strict";

// tts-cache-janitor.js — periodic TTL sweeper for the group-chat TTS disk cache.
//
// Why: <PROJECT_ROOT>/tts-cache only ever grew.  The sole cleanup ever written was
// an `if (false)` block in the Electron before-quit handler (never runs), the
// /api/tts-audio route is read-only (GET only, no DELETE), and after a restart no
// UI references the wav files any more (group-chat audio URLs live in SSE memory
// only).  Audit: docs/reviews/2026-12-01-音频缓存与退出清理审计.html (G1/G6, P0).
//
// What: delete *.wav/*.mp3 directly inside <PROJECT_ROOT>/tts-cache whose mtime is
// older than the TTL (default 24h), once at server start and then once per hour.
// File names are content-addressed (hash of text+voice), so a re-synthesis of the
// same text simply misses the cache and regenerates — sweeping never breaks a
// feature, it only forfeits a re-synthesis shortcut.
//
// Env:
//   SOCRATOPIA_TTS_CACHE_TTL_HOURS   TTL in hours, default 24; <=0 falls back to 24
//   SOCRATOPIA_TTS_CACHE_SWEEP_MS    sweep interval, default 3600000 (1h), min 60000
//   SOCRATOPIA_TTS_CACHE_JANITOR=0   kill switch (not installed at all)
//
// Everything here is best-effort: the janitor never throws, never blocks startup,
// and the interval is unref'd so it can never hold the process open.

var fs = require("fs");
var path = require("path");

var DEFAULT_TTL_HOURS = 24;
var DEFAULT_SWEEP_MS = 3600000;
var MIN_SWEEP_MS = 60000;
var AUDIO_EXT = /\.(wav|mp3)$/i;

function ttlMsFromEnv(env) {
  var hours = Number(env.SOCRATOPIA_TTS_CACHE_TTL_HOURS);
  if (!Number.isFinite(hours) || hours <= 0) hours = DEFAULT_TTL_HOURS;
  return hours * 3600000;
}

function sweepMsFromEnv(env) {
  var ms = Number(env.SOCRATOPIA_TTS_CACHE_SWEEP_MS);
  if (!Number.isFinite(ms) || ms <= 0) ms = DEFAULT_SWEEP_MS;
  return Math.max(MIN_SWEEP_MS, ms);
}

// One sweep pass.  Missing cache dir is normal (nothing synthesized yet) and is
// reported as an empty result, not an error.
function sweepOnce(options) {
  var o = options || {};
  var dir = o.dir;
  var ttlMs = o.ttlMs;
  var now = typeof o.now === "number" ? o.now : Date.now();
  var result = { dir: dir || null, swept: 0, kept: 0, freedBytes: 0, errors: 0 };
  if (!dir || !Number.isFinite(ttlMs) || ttlMs < 0) return result;
  var names;
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    return result;
  }
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    if (!AUDIO_EXT.test(name)) continue;
    var fp = path.join(dir, name);
    var st;
    try {
      st = fs.statSync(fp);
    } catch (e) {
      result.errors++;
      continue;
    }
    if (!st.isFile()) continue;
    if (now - st.mtimeMs < ttlMs) {
      result.kept++;
      continue;
    }
    try {
      fs.unlinkSync(fp);
      result.swept++;
      result.freedBytes += st.size;
    } catch (e) {
      result.errors++;
    }
  }
  return result;
}

// Install the janitor: run one sweep immediately, then repeat on the interval.
// Returns { installed, dir?, ttlMs?, sweepMs?, reason?, stop() }.
function installJanitor(options) {
  var o = options || {};
  var env = o.env || process.env;
  var noop = function () {};
  if (env.SOCRATOPIA_TTS_CACHE_JANITOR === "0") {
    return { installed: false, reason: "disabled", stop: noop };
  }
  var root = o.projectRoot || process.env.PROJECT_ROOT || "";
  if (!root) {
    return { installed: false, reason: "no PROJECT_ROOT", stop: noop };
  }
  var dir = path.join(root, "tts-cache");
  var ttlMs = ttlMsFromEnv(env);
  var sweepMs = sweepMsFromEnv(env);
  var log = o.log || function (msg) { console.log(msg); };
  var warn = o.warn || function (msg) { console.warn(msg); };

  function run() {
    var r = sweepOnce({ dir: dir, ttlMs: ttlMs });
    if (r.swept > 0) {
      log("[tts-cache-janitor] swept=" + r.swept + " kept=" + r.kept +
        " freed=" + (r.freedBytes / 1048576).toFixed(1) + "MB" +
        (r.errors > 0 ? " errors=" + r.errors : ""));
    } else if (r.errors > 0) {
      warn("[tts-cache-janitor] errors=" + r.errors + " dir=" + dir);
    }
  }

  run();
  var timer = setInterval(run, sweepMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return {
    installed: true,
    dir: dir,
    ttlMs: ttlMs,
    sweepMs: sweepMs,
    stop: function () { clearInterval(timer); }
  };
}

module.exports = {
  installJanitor: installJanitor,
  sweepOnce: sweepOnce,
  DEFAULT_TTL_HOURS: DEFAULT_TTL_HOURS,
  DEFAULT_SWEEP_MS: DEFAULT_SWEEP_MS
};
