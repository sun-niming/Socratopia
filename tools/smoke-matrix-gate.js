"use strict";

// Smoke-matrix gate: compare a baseline matrix report with the current one and
// close the coverage hole the matrix leaves behind.
//
//   node tools/smoke-matrix-gate.js <baseline.json> [current.json] [--skip-next] [--strict] [--json <out>]
//
// The matrix (tools/run-smoke-matrix.js) only walks resources/server, minus
// node_modules and .next. That leaves two blind spots:
//
//   resources/server/.next/**  39 compiled-bundle tests (11 of them on the
//                               classroom chain) — they are the only place
//                               where the shipped chat route is exercised;
//   tools/**                    9 tool tests.
//
// This gate therefore
//   - compares the baseline report with the current report for the group the
//     matrix does run (regressions: ok -> fail, and "on disk but never ran");
//   - runs the .next and tools groups itself (120s cap per test) so every test
//     file on disk ends up with a status;
//   - prints the three groups separately so a red in .next is never confused
//     with a red in the matrix group.
//
// Status derivation (identical to the matrix / the gate):
//   skipped || rawExitCode === 2 -> skip
//   timedOut                     -> timeout
//   exitCode === 0               -> ok
//   otherwise                    -> fail
//
// The gate exits non-zero when
//   - a test that was "ok" in the baseline is "fail" (or missing) now, or
//   - a test file that exists on disk was not executed at all.
// A failing test in the .next / tools groups has no baseline to compare with,
// so it is reported prominently but only fails the gate with --strict.

var fs = require("fs");
var path = require("path");
var child = require("child_process");

var root = path.resolve(__dirname, "..");
var rawArgs = process.argv.slice(2);
var flags = {};
var positional = [];
// Flags that take a value; they accept both "--name value" and "--name=value".
var VALUE_FLAGS = { "json": true };
for (var i = 0; i < rawArgs.length; i++) {
  var arg = rawArgs[i];
  if (arg.slice(0, 2) !== "--") { positional.push(arg); continue; }
  var name = arg.slice(2);
  var eq = name.indexOf("=");
  if (eq >= 0) { flags[name.slice(0, eq)] = name.slice(eq + 1); continue; }
  var next = rawArgs[i + 1];
  if (VALUE_FLAGS[name] && next !== undefined && next.slice(0, 2) !== "--") {
    flags[name] = next;
    i++;
    continue;
  }
  flags[name] = true;
}

var baselineFile = positional[0] || path.join("tmp", "smoke-matrix-baseline.json");
var currentFile = positional[1] || path.join("tmp", "smoke-matrix-current.json");
var includeNext = flags["skip-next"] ? false : true;
var strict = !!flags.strict;
var TEST_TIMEOUT_MS = 120000;

function readReport(file) {
  var full = path.resolve(root, file);
  if (!fs.existsSync(full)) {
    console.error("smoke-matrix-gate: missing report " + file);
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(full, "utf8"));
}

function statusOf(entry) {
  if (!entry) return "missing";
  if (entry.skipped || entry.rawExitCode === 2) return "skip";
  if (entry.timedOut) return "timeout";
  return entry.exitCode === 0 ? "ok" : "fail";
}

function index(report) {
  var map = {};
  (report.results || []).forEach(function (entry) {
    map[entry.file] = statusOf(entry);
  });
  return map;
}

function walk(directory, skip) {
  var out = [];
  if (!fs.existsSync(directory)) return out;
  fs.readdirSync(directory, { withFileTypes: true }).forEach(function (entry) {
    var file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (skip.indexOf(entry.name) >= 0) return;
      out = out.concat(walk(file, skip));
    } else if (entry.isFile() && /smoke-test\.(?:js|mjs)$/.test(entry.name)) out.push(file);
  });
  return out;
}

function rel(file) {
  return path.relative(root, file).split(path.sep).join("/");
}

function runTest(file) {
  var result = child.spawnSync(process.execPath, [file], {
    cwd: root,
    encoding: "utf8",
    timeout: TEST_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  var rawStatus = result.error && result.error.code === "ETIMEDOUT" ? 124 : result.status;
  var skipped = rawStatus === 2;
  var status = skipped ? 0 : rawStatus;
  return { rawExitCode: rawStatus, exitCode: status, skipped: skipped, timedOut: status === 124 };
}

var baseline = readReport(baselineFile);
var current = readReport(currentFile);
var before = index(baseline);
var after = index(current);

var matrixFiles = walk(path.join(root, "resources", "server"), ["node_modules", ".next"]);
var nextFiles = includeNext ? walk(path.join(root, "resources", "server", ".next"), ["node_modules"]) : [];
var toolFiles = includeNext ? walk(path.join(root, "tools"), ["node_modules"]) : [];

var gateRuns = { next: [], tools: [] };
function runGroup(label, files) {
  files.forEach(function (file) {
    var outcome = runTest(file);
    var key = rel(file);
    gateRuns[label].push({ file: key, status: statusOf(outcome) });
    after[key] = statusOf(outcome);
  });
}
if (includeNext) {
  runGroup("next", nextFiles);
  runGroup("tools", toolFiles);
}

var regressions = [];
var fixed = [];
var added = [];

Object.keys(before).forEach(function (file) {
  var now = after[file] || "missing";
  if (before[file] === "ok" && (now === "fail" || now === "missing")) {
    regressions.push(file + " (" + before[file] + " -> " + now + ")");
  } else if (before[file] !== "ok" && now === "ok") {
    fixed.push(file);
  }
});
Object.keys(after).forEach(function (file) {
  if (before[file] === undefined) added.push(file + " (" + after[file] + ")");
});

// A test file on disk that nobody executed.
var notRun = [];
function checkNotRun(files) {
  files.forEach(function (file) {
    var key = rel(file);
    if (after[key] === undefined) notRun.push(key);
  });
}
checkNotRun(matrixFiles);
checkNotRun(nextFiles);
checkNotRun(toolFiles);

function summarize(group) {
  var counts = { ok: 0, fail: 0, skip: 0, timeout: 0 };
  var reds = [];
  group.forEach(function (entry) {
    counts[entry.status] = (counts[entry.status] || 0) + 1;
    if (entry.status === "fail" || entry.status === "timeout") reds.push(entry.file + " (" + entry.status + ")");
  });
  return { counts: counts, reds: reds };
}

console.log("smoke-matrix-gate: baseline " + baselineFile + " -> current " + currentFile);
console.log("  baseline: " + (baseline.total || 0) + " tests, " + (baseline.failed || 0) + " failed");
console.log("  current:  " + (current.total || 0) + " tests, " + (current.failed || 0) + " failed");
console.log("  .next coverage: " + (includeNext ? "included (gate runs them, 120s cap each)" : "skipped (--skip-next)"));
if (added.length) {
  console.log("  new tests in this run: " + added.length);
  added.forEach(function (line) { console.log("    + " + line); });
}
if (fixed.length) {
  console.log("  newly passing: " + fixed.length);
  fixed.forEach(function (line) { console.log("    fixed " + line); });
}
if (regressions.length) {
  console.log("  REGRESSIONS: " + regressions.length);
  regressions.forEach(function (line) { console.log("    ! " + line); });
}
if (notRun.length) {
  console.log("  NOT RUN: " + notRun.length);
  notRun.forEach(function (line) { console.log("    ? " + line); });
}

[["resources/server (matrix)", null], ["resources/server/.next (gate-run)", gateRuns.next], ["tools (gate-run)", gateRuns.tools]].forEach(function (pair) {
  var label = pair[0];
  var group = pair[1];
  if (!group) {
    console.log("  group " + label + ": " + Object.keys(after).filter(function (f) { return f.indexOf("resources/server/") === 0; }).length + " entries in the reports");
    return;
  }
  var summary = summarize(group);
  console.log("  group " + label + ": " + group.length + " tests — ok " + summary.counts.ok + ", fail " + summary.counts.fail + ", skip " + summary.counts.skip + ", timeout " + summary.counts.timeout);
  summary.reds.forEach(function (line) { console.log("    x " + line); });
});

var gateRed = [];
if (strict) {
  gateRuns.next.concat(gateRuns.tools).forEach(function (entry) {
    if (entry.status === "fail" || entry.status === "timeout") gateRed.push(entry.file + " (" + entry.status + ")");
  });
}
if (gateRed.length) {
  console.log("  GATE-ONLY FAILURES (strict): " + gateRed.length);
  gateRed.forEach(function (line) { console.log("    x " + line); });
}

if (flags.json) {
  var jsonOut = typeof flags.json === "string" ? flags.json : path.join("tmp", "smoke-matrix-gate.json");
  var out = {
    generatedAt: new Date().toISOString(),
    baseline: baselineFile,
    current: currentFile,
    includeNext: includeNext,
    totals: {
      matrix: matrixFiles.length,
      next: nextFiles.length,
      tools: toolFiles.length,
      notRun: notRun.length,
      regressions: regressions.length,
      fixed: fixed.length,
      added: added.length,
    },
    regressions: regressions,
    notRun: notRun,
    fixed: fixed,
    added: added,
    next: gateRuns.next,
    tools: gateRuns.tools,
  };
  fs.writeFileSync(path.resolve(root, jsonOut), JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log("  report written to " + jsonOut);
}

if (regressions.length || notRun.length || (strict && gateRed.length)) {
  console.log("smoke-matrix-gate: FAIL");
  process.exitCode = 1;
} else {
  console.log("smoke-matrix-gate: PASS");
}
