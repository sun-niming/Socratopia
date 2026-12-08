#!/usr/bin/env node
// classroom-next-blindspot-baseline.js — prove the `.next/` blind-spot failures are pre-existing.
//
// The acceptance plan `outputs/课堂修复收尾执行方案-2026-11-16.md` lists five "known existing
// failures" under `.next/`.  Hand-running the tree shows six.  This script produces the missing
// evidence: for each of those six tests it runs the file in the CURRENT working tree and in an
// ISOLATED `git worktree` checked out at the baseline commit, and reports whether a test that
// fails today also failed at the baseline.
//
// Why an isolated worktree and not a file swap: the main tree is being edited by other agents
// while this runs, so the baseline files are never restored into it.  The worktree lives OUTSIDE
// the repository (`%TEMP%`), is a sparse checkout of only the paths the tests read, and is
// destroyed on the way out (unless --keep-worktree is passed).
//
//   node tools/classroom-next-blindspot-baseline.js [--keep-worktree] [--out <json>]
//
// The comparison is done at two levels: the file-level exit code, and — for the tests that print
// a machine-readable result block — the individual check names.  A test that was already red at
// the baseline can still have lost another check since, and that is invisible in the exit code.
//
// Exit code 0 => no new regressions (every current failure was already failing at the baseline).
// Exit code 1 => at least one test fails now but passed at the baseline (a real regression).
// Exit code 2 => the comparison could not be carried out (environment problem).

"use strict";

var fs = require("fs");
var os = require("os");
var path = require("path");
var childProcess = require("child_process");

var REPO_ROOT = path.resolve(__dirname, "..");
var BASELINE_COMMIT = "e4758f7";
var DEFAULT_OUT = path.join(REPO_ROOT, "tmp", "next-baseline-2026-11-17.json");
var TAIL_LIMIT = 4000;
var TEST_TIMEOUT_MS = 180000;

// The six blind-spot tests.  Two of them live outside `api/chat/` — the path list in the
// acceptance plan was wrong about that, and the real location is what matters here.
var TEST_PATHS = [
  "resources/server/.next/server/app/api/chat/chat-figure-catalogue-smoke-test.js",
  "resources/server/.next/server/app/api/chat/chat-say-protocol-integration-smoke-test.js",
  "resources/server/.next/server/app/api/chat/chat-voice-emotion-protocol-integration-smoke-test.js",
  "resources/server/.next/server/app/api/conversations/conversations-intents-wiring-smoke-test.js",
  "resources/server/.next/server/app/api/flashcard/flashcard-adaptive-evidence-smoke-test.js",
  "resources/server/.next/static/chunks/app/voice-emotion-client-smoke-test.js"
];

// The worktree only needs the paths the six tests read.  A sparse checkout keeps the setup at
// ~1s instead of pulling the 10k+ git-lfs objects under agent-task-datasets/.
var SPARSE_PATHS = ["resources/server", "resources/rules"];

// Untracked-but-needed runtime assets.  `resources/server/node_modules` holds `next`, which the
// two TestEnvironment-driven tests need because they fork the real server.  They are linked into
// the worktree as read-only directory junctions (no copy, no mutation of the main tree).
var JUNCTION_LINKS = [
  { link: "resources/server/node_modules", target: "resources/server/node_modules" },
  { link: "resources/server/.next/node_modules", target: "resources/server/.next/node_modules" }
];

// Untracked files that must exist in the baseline tree for a like-for-like run.  `resources/rules`
// is gitignored except for rules_zh_classroom_compact.md; the two files below live on disk only,
// and the chat route falls back to them when the compact rule file does not cover a language.
var COPIED_FILES = [
  "resources/rules/rules_zh.md",
  "resources/rules/rules_en_classroom_compact.md"
];

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  var options = { keepWorktree: false, out: DEFAULT_OUT };
  for (var i = 0; i < argv.length; i++) {
    var arg = argv[i];
    if (arg === "--keep-worktree") options.keepWorktree = true;
    else if (arg === "--out") options.out = path.resolve(argv[++i]);
    else if (arg.indexOf("--out=") === 0) options.out = path.resolve(arg.slice(6));
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error("unknown argument: " + arg);
  }
  return options;
}

function run(cmd, args, options) {
  options = options || {};
  var result = childProcess.spawnSync(cmd, args, {
    cwd: options.cwd || REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout || 300000,
    windowsHide: true,
    shell: false
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    error: result.error ? String(result.error.message) : null
  };
}

function git(args, cwd) {
  return run("git", args, { cwd: cwd || REPO_ROOT });
}

function tail(text, limit) {
  var value = String(text == null ? "" : text);
  if (value.length <= limit) return value;
  return value.slice(value.length - limit);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

// ---------------------------------------------------------------------------
// running one test
// ---------------------------------------------------------------------------

// Runs `node <test file>` with the repository root as cwd and captures the exit code plus the
// tail of both streams.  A timeout is treated as a distinct outcome (exitCode null) so a hung
// test can never be mistaken for a clean pass.
function runTest(root, relativePath) {
  var absolute = path.join(root, relativePath);
  var started = Date.now();
  var result;
  try {
    result = childProcess.spawnSync(process.execPath, [absolute], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: TEST_TIMEOUT_MS,
      windowsHide: true
    });
  } catch (error) {
    return {
      exitCode: null,
      stdoutTail: "",
      stderrTail: String(error && error.message),
      durationMs: Date.now() - started,
      error: "spawn failed: " + String(error && error.message)
    };
  }
  var timedOut = result.error && result.error.code === "ETIMEDOUT";
  return {
    exitCode: timedOut ? null : result.status,
    stdoutTail: tail(result.stdout, TAIL_LIMIT),
    stderrTail: tail(result.stderr, TAIL_LIMIT),
    // The full stdout is kept only in memory: the per-check breakdown needs the untruncated
    // JSON block, while the evidence file must stay within the 4000-character tail budget.
    fullStdout: result.stdout || "",
    durationMs: Date.now() - started,
    error: timedOut
      ? "timed out after " + TEST_TIMEOUT_MS + "ms"
      : result.error
        ? String(result.error.message)
        : null
  };
}

// Two of the six tests print a machine-readable result block:
//
//   { "result": "FAIL", "total": 13, "failed": 2, "failures": [ { "name": ..., "error": ... } ] }
//
// Reading it gives a per-CHECK comparison, which the file-level exit code alone hides: a test
// that was already failing at the baseline can still have lost an additional check since.
function extractCheckResults(runResult) {
  var text = String((runResult && runResult.fullStdout) || "");
  var start = text.indexOf("{");
  var end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  var parsed = null;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (_) {
    return null;
  }
  if (!parsed || !Array.isArray(parsed.failures)) return null;
  var failedChecks = [];
  for (var i = 0; i < parsed.failures.length; i++) {
    failedChecks.push({
      name: String(parsed.failures[i].name),
      error: parsed.failures[i].error == null ? null : String(parsed.failures[i].error)
    });
  }
  return {
    result: parsed.result == null ? null : String(parsed.result),
    total: parsed.total == null ? null : parsed.total,
    failed: parsed.failed == null ? failedChecks.length : parsed.failed,
    failedChecks: failedChecks
  };
}

// Pulls the first assertion-shaped line out of a run so the report can quote the same failure
// point for the current tree and for the baseline.
function extractFailurePoint(runResult) {
  // A machine-readable result block carries the authoritative assertion text.
  var checks = extractCheckResults(runResult);
  if (checks && checks.failedChecks.length && checks.failedChecks[0].error) {
    return checks.failedChecks[0].error.split(/\r?\n/)[0].trim();
  }
  var streams = [runResult.stderrTail, runResult.stdoutTail];
  var patterns = [
    /AssertionError[^\n]*/,
    /Error: [^\n]*/,
    /ReferenceError: [^\n]*/,
    /TypeError: [^\n]*/,
    /clean text drifted: [^\n]*/,
    /reminder content: [^\n]*/,
    /"error": "[^\n]*/
  ];
  for (var i = 0; i < streams.length; i++) {
    var text = String(streams[i] || "");
    for (var p = 0; p < patterns.length; p++) {
      var match = text.match(patterns[p]);
      if (match) return match[0].trim();
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// baseline worktree
// ---------------------------------------------------------------------------

function worktreeRoot() {
  return path.join(os.tmpdir(), "socratopia-baseline-" + BASELINE_COMMIT);
}

// Creates the detached baseline worktree.  Sparse checkout keeps the materialisation to the
// paths the tests read; without it git would also smudge 10k+ git-lfs objects.
function createBaselineWorktree(target) {
  var steps = [];

  var add = git(["worktree", "add", "--detach", "--no-checkout", target, BASELINE_COMMIT]);
  steps.push({ step: "worktree add", exitCode: add.status, stderrTail: tail(add.stderr, 2000) });
  if (add.status !== 0) {
    return { ok: false, reason: "git worktree add failed", steps: steps };
  }

  var init = git(["sparse-checkout", "init", "--cone"], target);
  steps.push({ step: "sparse-checkout init", exitCode: init.status, stderrTail: tail(init.stderr, 2000) });
  if (init.status !== 0) {
    return { ok: false, reason: "git sparse-checkout init failed", steps: steps };
  }

  var set = git(["sparse-checkout", "set"].concat(SPARSE_PATHS), target);
  steps.push({ step: "sparse-checkout set", exitCode: set.status, stderrTail: tail(set.stderr, 2000) });
  if (set.status !== 0) {
    return { ok: false, reason: "git sparse-checkout set failed", steps: steps };
  }

  var reset = git(["reset", "--hard", "HEAD"], target);
  steps.push({ step: "reset --hard", exitCode: reset.status, stderrTail: tail(reset.stderr, 2000) });
  if (reset.status !== 0) {
    return { ok: false, reason: "git reset --hard failed", steps: steps };
  }

  return { ok: true, steps: steps };
}

// Links the untracked runtime dependencies into the worktree.  Directory junctions are used
// because they are read-only in practice and cost no disk; the main tree is never written to.
function linkDependencies(target) {
  var report = [];
  for (var i = 0; i < JUNCTION_LINKS.length; i++) {
    var spec = JUNCTION_LINKS[i];
    var linkPath = path.join(target, spec.link);
    var targetPath = path.join(REPO_ROOT, spec.target);
    if (!fs.existsSync(targetPath)) {
      report.push({ link: spec.link, target: spec.target, status: "skipped", reason: "target missing in main tree" });
      continue;
    }
    if (fs.existsSync(linkPath)) {
      report.push({ link: spec.link, target: spec.target, status: "already present" });
      continue;
    }
    ensureDir(path.dirname(linkPath));
    var result = childProcess.spawnSync(
      "cmd",
      ["/c", "mklink", "/J", linkPath, targetPath],
      { encoding: "utf8", windowsHide: true }
    );
    report.push({
      link: spec.link,
      target: spec.target,
      status: result.status === 0 ? "linked" : "failed",
      reason: result.status === 0 ? null : tail(result.stderr || result.stdout, 2000)
    });
  }
  return report;
}

// Copies the untracked-but-required rule files.  These are gitignored, so the baseline worktree
// would otherwise start without them and the chat route would take a different branch than it
// does in the main tree.
function copyRuntimeFiles(target) {
  var report = [];
  for (var i = 0; i < COPIED_FILES.length; i++) {
    var relative = COPIED_FILES[i];
    var source = path.join(REPO_ROOT, relative);
    var destination = path.join(target, relative);
    if (!fs.existsSync(source)) {
      report.push({ file: relative, status: "skipped", reason: "not present in main tree" });
      continue;
    }
    if (fs.existsSync(destination)) {
      report.push({ file: relative, status: "already present" });
      continue;
    }
    try {
      ensureDir(path.dirname(destination));
      fs.copyFileSync(source, destination);
      report.push({ file: relative, status: "copied" });
    } catch (error) {
      report.push({ file: relative, status: "failed", reason: String(error && error.message) });
    }
  }
  return report;
}

function removeWorktree(target) {
  var removed = git(["worktree", "remove", "--force", target]);
  var pruned = git(["worktree", "prune"]);
  return {
    removedExitCode: removed.status,
    removedStderrTail: tail(removed.stderr, 2000),
    prunedExitCode: pruned.status,
    prunedStderrTail: tail(pruned.stderr, 2000)
  };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

// The evidence file keeps the truncated streams only; the untruncated stdout stays in memory.
function publicRun(runResult) {
  return {
    exitCode: runResult.exitCode,
    stdoutTail: runResult.stdoutTail,
    stderrTail: runResult.stderrTail,
    durationMs: runResult.durationMs,
    error: runResult.error
  };
}

function listWorktrees() {
  var result = git(["worktree", "list", "--porcelain"]);
  if (result.status !== 0) return null;
  return result.stdout
    .split(/\r?\n/)
    .filter(function (line) { return line.indexOf("worktree ") === 0; })
    .map(function (line) { return line.slice("worktree ".length).trim(); });
}

function main() {
  var options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error("classroom-next-blindspot-baseline: " + String(error && error.message));
    console.error("usage: node tools/classroom-next-blindspot-baseline.js [--keep-worktree] [--out <json>]");
    return 2;
  }
  if (options.help) {
    console.log("usage: node tools/classroom-next-blindspot-baseline.js [--keep-worktree] [--out <json>]");
    return 0;
  }

  var startedAt = Date.now();
  var worktreesBefore = listWorktrees();
  var target = worktreeRoot();
  var report = {
    generatedAt: new Date().toISOString(),
    baselineCommit: BASELINE_COMMIT,
    repoRoot: REPO_ROOT,
    worktreePath: target,
    tests: [],
    summary: null
  };

  console.log("classroom-next-blindspot-baseline: baseline commit " + BASELINE_COMMIT);

  // --- current tree ------------------------------------------------------------------------
  var currentRuns = {};
  console.log("classroom-next-blindspot-baseline: running " + TEST_PATHS.length + " tests in the current tree");
  for (var i = 0; i < TEST_PATHS.length; i++) {
    var relative = TEST_PATHS[i];
    var current = runTest(REPO_ROOT, relative);
    currentRuns[relative] = current;
    console.log(
      "  current  exit=" + String(current.exitCode) +
      "  " + String(current.durationMs) + "ms  " + relative
    );
  }

  // --- baseline tree -----------------------------------------------------------------------
  var baselineRuns = {};
  var worktreeReport = { created: false, steps: [], dependencies: [], copiedFiles: [], cleanup: null };
  var baselineError = null;

  if (fs.existsSync(target)) {
    // A leftover directory from an interrupted run would make `git worktree add` fail; clear it
    // (and its stale admin entry) before starting.
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (_) { /* fall through to git's own error */ }
    git(["worktree", "prune"]);
  }

  var creation = createBaselineWorktree(target);
  worktreeReport.steps = creation.steps;
  if (!creation.ok) {
    baselineError = creation.reason;
  } else {
    worktreeReport.created = true;
    worktreeReport.dependencies = linkDependencies(target);
    worktreeReport.copiedFiles = copyRuntimeFiles(target);
    console.log("classroom-next-blindspot-baseline: running " + TEST_PATHS.length + " tests in the baseline worktree");
    for (var j = 0; j < TEST_PATHS.length; j++) {
      var baselineRelative = TEST_PATHS[j];
      var baseline = runTest(target, baselineRelative);
      baselineRuns[baselineRelative] = baseline;
      console.log(
        "  baseline exit=" + String(baseline.exitCode) +
        "  " + String(baseline.durationMs) + "ms  " + baselineRelative
      );
    }
  }

  // --- cleanup ------------------------------------------------------------------------------
  var cleanup;
  if (options.keepWorktree) {
    // Debug mode: leave the baseline tree in place so it can be inspected by hand.
    cleanup = { kept: true, path: target, removedExitCode: null, prunedExitCode: null };
    console.log("classroom-next-blindspot-baseline: --keep-worktree, baseline tree kept at " + target);
  } else {
    cleanup = removeWorktree(target);
    try {
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
    } catch (_) { /* best effort */ }
  }
  worktreeReport.cleanup = cleanup;
  var worktreesAfter = listWorktrees();

  // --- assemble -----------------------------------------------------------------------------
  var currentFailed = 0;
  var baselineFailed = 0;
  var newRegressions = [];
  var fixedSinceBaseline = [];
  var comparable = 0;
  var checkLevelNewFailures = [];
  var checkLevelFixed = [];

  for (var k = 0; k < TEST_PATHS.length; k++) {
    var testPath = TEST_PATHS[k];
    var currentRun = currentRuns[testPath];
    var baselineRun = baselineRuns[testPath] || null;
    var currentFailedNow = !currentRun || currentRun.exitCode !== 0;
    var baselineFailedThen = baselineRun ? baselineRun.exitCode !== 0 : null;
    if (currentFailedNow) currentFailed++;
    if (baselineFailedThen === true) baselineFailed++;
    if (baselineRun) comparable++;
    if (currentFailedNow && baselineFailedThen === false) newRegressions.push(testPath);
    if (!currentFailedNow && baselineFailedThen === true) fixedSinceBaseline.push(testPath);

    // Per-check comparison: a test that was already red at the baseline may still have lost
    // another check since.  The file-level exit code cannot show that.
    var currentChecks = currentRun ? extractCheckResults(currentRun) : null;
    var baselineChecks = baselineRun ? extractCheckResults(baselineRun) : null;
    var newlyFailingChecks = [];
    var newlyPassingChecks = [];
    if (currentChecks && baselineChecks) {
      var baselineNames = {};
      for (var b = 0; b < baselineChecks.failedChecks.length; b++) {
        baselineNames[baselineChecks.failedChecks[b].name] = true;
      }
      var currentNames = {};
      for (var c = 0; c < currentChecks.failedChecks.length; c++) {
        currentNames[currentChecks.failedChecks[c].name] = true;
        if (!baselineNames[currentChecks.failedChecks[c].name]) {
          newlyFailingChecks.push(currentChecks.failedChecks[c].name);
          checkLevelNewFailures.push({ path: testPath, check: currentChecks.failedChecks[c].name });
        }
      }
      for (var d = 0; d < baselineChecks.failedChecks.length; d++) {
        if (!currentNames[baselineChecks.failedChecks[d].name]) {
          newlyPassingChecks.push(baselineChecks.failedChecks[d].name);
          checkLevelFixed.push({ path: testPath, check: baselineChecks.failedChecks[d].name });
        }
      }
    }

    report.tests.push({
      path: testPath,
      current: currentRun ? publicRun(currentRun) : null,
      baseline: baselineRun ? publicRun(baselineRun) : null,
      currentFailed: currentFailedNow,
      baselineFailed: baselineFailedThen,
      failurePointCurrent: currentRun ? extractFailurePoint(currentRun) : null,
      failurePointBaseline: baselineRun ? extractFailurePoint(baselineRun) : null,
      checks: {
        current: currentChecks,
        baseline: baselineChecks,
        newlyFailingChecks: newlyFailingChecks,
        newlyPassingChecks: newlyPassingChecks
      }
    });
  }

  report.worktree = worktreeReport;
  report.worktreesBefore = worktreesBefore;
  report.worktreesAfter = worktreesAfter;
  report.worktreeKept = !!options.keepWorktree;
  // "Clean" means the baseline worktree left no trace.  In --keep-worktree mode its own entry is
  // the one allowed difference.
  var afterForCompare = (worktreesAfter || []).slice();
  if (options.keepWorktree) {
    var keptIndex = afterForCompare.indexOf(target);
    if (keptIndex >= 0) afterForCompare.splice(keptIndex, 1);
  }
  report.worktreesClean =
    JSON.stringify(worktreesBefore || []) === JSON.stringify(afterForCompare);
  report.summary = {
    currentFailed: currentFailed,
    baselineFailed: baselineFailed,
    baselineComparisons: comparable,
    newRegressions: newRegressions,
    fixedSinceBaseline: fixedSinceBaseline,
    checkLevelNewFailures: checkLevelNewFailures,
    checkLevelFixed: checkLevelFixed,
    baselineError: baselineError,
    durationMs: Date.now() - startedAt
  };

  ensureDir(path.dirname(options.out));
  fs.writeFileSync(options.out, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("classroom-next-blindspot-baseline: evidence written to " + options.out);

  if (baselineError) {
    console.error("classroom-next-blindspot-baseline: FAIL (baseline comparison could not run: " + baselineError + ")");
    return 2;
  }
  if (newRegressions.length) {
    console.error("classroom-next-blindspot-baseline: FAIL (" + newRegressions.length + " new regressions: " + newRegressions.join(", ") + ")");
    for (var r = 0; r < newRegressions.length; r++) {
      console.error("  NEW REGRESSION: " + newRegressions[r]);
    }
  }
  if (checkLevelNewFailures.length) {
    console.error("classroom-next-blindspot-baseline: FAIL (" + checkLevelNewFailures.length + " newly failing checks: " + checkLevelNewFailures.map(function (item) {
      return item.path + " :: " + item.check;
    }).join(" | ") + ")");
  }
  if (newRegressions.length || checkLevelNewFailures.length) return 1;
  console.log(
    "classroom-next-blindspot-baseline: PASS (" + comparable + " baseline comparisons, " +
    newRegressions.length + " new regressions)"
  );
  return 0;
}

process.exitCode = main();
