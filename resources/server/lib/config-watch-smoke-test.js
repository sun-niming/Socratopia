// config-watch-smoke-test.js — self-contained tests for lib/config-watch.js.
// Run: node <this file>
"use strict";

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var TMP = fs.mkdtempSync(path.join(os.tmpdir(), "config-watch-"));
var CONTENT_ROOT = path.join(TMP, "bundled-content");
fs.mkdirSync(CONTENT_ROOT, { recursive: true });
process.env.CONTENT_ROOT = CONTENT_ROOT;
delete process.env.SOCRATOPIA_SET_WATCH;

var SET_PATH = path.join(TMP, "set.json");
fs.writeFileSync(SET_PATH, JSON.stringify({ weak: { model: "deepseek-flash" } }, null, 2));

var reloadCount = 0;
global.__SOCRATOPIA_SET_RELOAD__ = function () { reloadCount += 1; };

var watch = require("./config-watch.js");

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}
async function waitFor(fn, timeoutMs) {
  var deadline = Date.now() + (timeoutMs || 5000);
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(100);
  }
  return false;
}

var results = [];
function check(name, ok, detail) {
  results.push([ok ? "PASS" : "FAIL", ok ? name : name + " :: " + (detail || "assertion failed")]);
}

async function main() {
  var watcher = watch.install({ path: SET_PATH, debounceMs: 50 });
  check("install returns a handle with stop()", !!watcher && typeof watcher.stop === "function");

  // Wait for fs.watchFile's initial async stat() baseline before overwriting SET_PATH.
  await sleep(200);
  fs.writeFileSync(SET_PATH, JSON.stringify({ weak: { model: "gemini-3.8-flash" }, _changed: true }, null, 2));
  var fired = await waitFor(function () { return reloadCount > 0; }, 5000);
  check("rewriting set.json triggers the reload hook", fired, "reloadCount stayed 0");
  check("setPath follows CONTENT_ROOT/../set.json", watch.setPath() === path.join(CONTENT_ROOT, "..", "set.json"), watch.setPath());

  watcher.stop();
  var afterStop = reloadCount;
  fs.writeFileSync(SET_PATH, JSON.stringify({ weak: { model: "deepseek-flash" } }, null, 2));
  await sleep(1400);
  check("stop() stops watching", reloadCount === afterStop, "reloadCount changed after stop");

  process.env.SOCRATOPIA_SET_WATCH = "0";
  check("SOCRATOPIA_SET_WATCH=0 disables the watcher", watch.install({ path: SET_PATH }) === null);
  delete process.env.SOCRATOPIA_SET_WATCH;

  var failed = results.filter(function (r) { return r[0] === "FAIL"; });
  results.forEach(function (r) { console.log(r[0] + " " + r[1]); });
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  if (failed.length) {
    console.error(failed.length + " FAILED");
    process.exit(1);
  }
  console.log("ALL PASS (" + results.length + ")");
}

main().catch(function (e) {
  console.error("FAIL harness: " + (e && e.stack || e));
  process.exit(1);
});
