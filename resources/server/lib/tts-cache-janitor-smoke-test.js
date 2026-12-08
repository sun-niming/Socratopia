"use strict";

// Smoke test for ./tts-cache-janitor.js — TTL semantics, interval install, and the
// kill switch.  Self-contained: builds a fake tts-cache in a temp dir, never
// touches the real PROJECT_ROOT, and always stops the installed timer.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const janitor = require("./tts-cache-janitor.js");

const HOUR = 3600000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "socratopia-tts-janitor-"));
const cacheDir = path.join(root, "tts-cache");
fs.mkdirSync(cacheDir);

function writeAged(name, ageMs) {
  const fp = path.join(cacheDir, name);
  fs.writeFileSync(fp, Buffer.alloc(64, 7));
  const past = new Date(Date.now() - ageMs);
  fs.utimesSync(fp, past, past);
  return fp;
}

function main() {
  // --- fixture: 2 old wav, 1 fresh wav, 1 old mp3, 1 non-audio, 1 subdirectory --
  const oldWav = writeAged("c_old1.wav", 30 * HOUR);
  const oldWav2 = writeAged("c_old2.wav", 26 * HOUR);
  const freshWav = writeAged("c_fresh.wav", 1 * HOUR);
  const oldMp3 = writeAged("c_old.mp3", 48 * HOUR);
  const noteTxt = writeAged("notes.txt", 72 * HOUR);
  fs.mkdirSync(path.join(cacheDir, "subdir.wav")); // a directory that merely looks like audio

  // --- sweepOnce with the default 24h TTL --------------------------------------
  const r1 = janitor.sweepOnce({ dir: cacheDir, ttlMs: 24 * HOUR });
  assert.strictEqual(r1.swept, 3, "two old wav + one old mp3 must be swept");
  assert.strictEqual(r1.kept, 1, "the fresh wav must be kept");
  assert.strictEqual(r1.errors, 0, "a clean sweep reports no errors");
  assert.ok(r1.freedBytes >= 192, "freed bytes accumulate the deleted sizes");
  assert.ok(!fs.existsSync(oldWav) && !fs.existsSync(oldWav2) && !fs.existsSync(oldMp3), "expired files are gone");
  assert.ok(fs.existsSync(freshWav), "fresh file survives");
  assert.ok(fs.existsSync(noteTxt), "non-audio files are never touched");
  assert.ok(fs.existsSync(path.join(cacheDir, "subdir.wav")), "directories are never touched");

  // --- ttlMs = 0 sweeps every audio file ---------------------------------------
  const r2 = janitor.sweepOnce({ dir: cacheDir, ttlMs: 0 });
  assert.strictEqual(r2.swept, 1, "ttl 0 sweeps the remaining wav");
  assert.ok(!fs.existsSync(freshWav), "ttl 0 deletes even a fresh file");

  // --- missing directory is a quiet no-op --------------------------------------
  const r3 = janitor.sweepOnce({ dir: path.join(root, "does-not-exist"), ttlMs: 24 * HOUR });
  assert.deepStrictEqual(
    { swept: r3.swept, kept: r3.kept, errors: r3.errors },
    { swept: 0, kept: 0, errors: 0 },
    "a missing cache dir is not an error"
  );

  // --- invalid arguments refuse to run -----------------------------------------
  const r4 = janitor.sweepOnce({ dir: cacheDir, ttlMs: -1 });
  assert.strictEqual(r4.swept, 0, "negative ttl disables the sweep");
  const r5 = janitor.sweepOnce({ dir: "", ttlMs: 24 * HOUR });
  assert.strictEqual(r5.swept, 0, "empty dir disables the sweep");

  // --- installJanitor: defaults, immediate sweep, stop --------------------------
  writeAged("c_expired.wav", 30 * HOUR);
  writeAged("c_young.wav", 2 * HOUR);
  const logs = [];
  const inst = janitor.installJanitor({
    projectRoot: root,
    env: {},
    log: (m) => logs.push(m),
    warn: (m) => logs.push(m)
  });
  assert.strictEqual(inst.installed, true, "janitor installs with a project root");
  assert.strictEqual(inst.dir, cacheDir, "the janitor watches <PROJECT_ROOT>/tts-cache");
  assert.strictEqual(inst.ttlMs, janitor.DEFAULT_TTL_HOURS * HOUR, "default TTL is 24h");
  assert.strictEqual(inst.sweepMs, janitor.DEFAULT_SWEEP_MS, "default interval is 1h");
  assert.ok(!fs.existsSync(path.join(cacheDir, "c_expired.wav")), "install runs an immediate sweep");
  assert.ok(fs.existsSync(path.join(cacheDir, "c_young.wav")), "immediate sweep keeps fresh files");
  assert.ok(logs.some((m) => m.indexOf("[tts-cache-janitor] swept=1") === 0), "a non-empty sweep logs one line");
  inst.stop();

  // --- env overrides -------------------------------------------------------------
  const inst2 = janitor.installJanitor({
    projectRoot: root,
    env: { SOCRATOPIA_TTS_CACHE_TTL_HOURS: "1", SOCRATOPIA_TTS_CACHE_SWEEP_MS: "1000" },
    log: () => {},
    warn: () => {}
  });
  assert.strictEqual(inst2.ttlMs, 1 * HOUR, "TTL env override wins");
  assert.strictEqual(inst2.sweepMs, 60000, "interval is clamped to the 60s floor");
  inst2.stop();

  // --- kill switch ---------------------------------------------------------------
  const off = janitor.installJanitor({ projectRoot: root, env: { SOCRATOPIA_TTS_CACHE_JANITOR: "0" } });
  assert.strictEqual(off.installed, false, "kill switch keeps the janitor out");
  assert.strictEqual(off.reason, "disabled");

  // --- no PROJECT_ROOT -----------------------------------------------------------
  const noRoot = janitor.installJanitor({ projectRoot: "", env: {} });
  assert.strictEqual(noRoot.installed, false, "no root means no install");
  assert.strictEqual(noRoot.reason, "no PROJECT_ROOT");

  fs.rmSync(root, { recursive: true, force: true });
  console.log(JSON.stringify({ result: "PASS", swept: r1.swept, kept: r1.kept, ttlHours: 24, sweepMs: janitor.DEFAULT_SWEEP_MS }, null, 2));
}

try {
  main();
} catch (error) {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) {}
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
