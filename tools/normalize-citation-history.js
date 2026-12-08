#!/usr/bin/env node
"use strict";

/**
 * Citation history tool (2026-11-21).
 *
 *   node tools/normalize-citation-history.js [--dry-run] [--apply] [--yes]
 *       [--world=<id>] [--file=<name>] [--report=<json>]
 *   node tools/normalize-citation-history.js --restore --from <dir> [--force] [--yes]
 *
 * Modes
 *   --dry-run (default)  report what would change, write nothing
 *   --apply              rewrite the stored assistant citations
 *   --restore --from DIR put the backup copies back (whole file, per world)
 *
 * Backups are written to <chats>/.citation-backup/<ISO stamp>/<file name> so a
 * later run never overwrites an older backup; the old flat layout
 * <chats>/.citation-backup/<file name> is still accepted by --restore.
 *
 * Every rewritten message is verified before it is accepted:
 *   1. normalize(next) === next            (idempotence)
 *   2. a readable page number survives     (no page is lost)
 *   3. the result has no inline layout     (citation_layout_inline)
 *   4. no new orphan translation is created
 * A message that breaks a rule is rolled back, counted as a failure and its
 * file is not written at all.  The exit code is 0 only when failures === 0.
 */

var fs = require("fs");
var path = require("path");

var ROOT = process.env.SOCRATOPIA_PROJECT_ROOT
  || path.join(process.env.APPDATA || "", "socratopia", "project-data");

var Citation;
var AgreementStore;
try {
  Citation = require(path.join(__dirname, "..", "resources", "server", "lib", "classroom", "citation-normalizer.js"));
} catch (e) {
  console.error("cannot load citation-normalizer.js: " + (e && e.message));
  process.exit(2);
}
try {
  AgreementStore = require(path.join(__dirname, "..", "resources", "server", "lib", "adaptive", "classroom-agreement-store.js"));
} catch (e) {
  AgreementStore = null;
}

var BACKUP_DIR = ".citation-backup";

function argValue(name) {
  var argv = process.argv.slice(2);
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a === name) {
      var next = argv[i + 1];
      return next && next.indexOf("--") !== 0 ? next : "";
    }
    if (a.indexOf(name + "=") === 0) return a.slice(name.length + 1);
  }
  return null;
}

function hasFlag(name) {
  return process.argv.indexOf(name) >= 0;
}

var opts = {
  apply: hasFlag("--apply"),
  restore: hasFlag("--restore"),
  from: argValue("--from") || "",
  force: hasFlag("--force"),
  world: argValue("--world") || "",
  file: argValue("--file") || "",
  report: argValue("--report") || "",
  yes: hasFlag("--yes")
};
if (!opts.apply && !opts.restore) opts.apply = false;

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(function (d) { return d.isDirectory(); })
      .map(function (d) { return path.join(dir, d.name); });
  } catch (e) {
    return [];
  }
}

function listFiles(dir, suffix) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(function (d) { return d.isFile() && d.name.toLowerCase().endsWith(suffix); })
      .map(function (d) { return path.join(dir, d.name); });
  } catch (e) {
    return [];
  }
}

function worldDirs() {
  var out = [];
  listDirs(path.join(ROOT, "accounts")).forEach(function (account) {
    listDirs(path.join(account, "profiles")).forEach(function (profile) {
      listDirs(path.join(profile, "worlds")).forEach(function (world) { out.push(world); });
    });
  });
  return out;
}

function selectedWorlds() {
  var all = worldDirs();
  if (!opts.world) return all;
  return all.filter(function (dir) {
    return path.basename(dir) === opts.world || dir.indexOf(opts.world) >= 0;
  });
}

function emphasisFor(worldDir) {
  if (!AgreementStore || typeof AgreementStore.readFormatRules !== "function") return "";
  try {
    var rules = AgreementStore.readFormatRules(worldDir) || [];
    for (var i = 0; i < rules.length; i++) {
      if (rules[i] && rules[i].key === "citation.emphasizeOriginal") {
        return rules[i].value === true ? "bold" : "";
      }
    }
  } catch (e) {
    // fall through: keep whatever emphasis the message already has
  }
  return "";
}

function isoStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function countIssues(issues, code) {
  var n = 0;
  for (var i = 0; i < (issues || []).length; i++) if (issues[i] === code) n++;
  return n;
}

function pageSet(citations) {
  var set = {};
  (citations || []).forEach(function (c) {
    if (c && c.page) set[String(c.page)] = true;
    if (c && c.pageEnd) set[String(c.pageEnd)] = true;
  });
  return set;
}

/**
 * The four post-write checks.  Returns a list of problem codes; an empty list
 * means the rewritten message may be kept.
 */
function verifyMessage(before, after, emphasis) {
  var problems = [];
  var twice = null;
  try {
    twice = Citation.normalize(after, emphasis ? { emphasis: emphasis } : undefined);
  } catch (e) {
    problems.push("normalize_failed");
  }
  if (twice !== null && twice !== after) problems.push("not_idempotent");
  var beforePages = pageSet(Citation.extractCitations(before));
  var afterPages = pageSet(Citation.extractCitations(after));
  Object.keys(beforePages).forEach(function (page) {
    if (!afterPages[page]) problems.push("page_lost:" + page);
  });
  var afterIssues = Citation.shapeIssues(after) || [];
  if (afterIssues.indexOf("citation_layout_inline") >= 0) problems.push("citation_layout_inline");
  var beforeIssues = Citation.shapeIssues(before) || [];
  if (countIssues(afterIssues, "orphan_translation") > countIssues(beforeIssues, "orphan_translation")) {
    problems.push("orphan_translation_added");
  }
  return problems;
}

/**
 * Per file citation counters for the report.  The counters describe the
 * conversation as it stands after the rewrite (in a dry run that is the
 * hypothetical result): a message is counted, never the raw JSON file, because
 * the newlines of a stored message are escaped inside the JSON.
 */
function countFile(conversation) {
  var out = { blocks: 0, canonical: 0, labeledNoPage: 0, unlabeled: 0, heading: 0, tailPage: 0 };
  var messages = conversation && Array.isArray(conversation.messages) ? conversation.messages : [];
  messages.forEach(function (message) {
    if (!message || message.role !== "assistant" || typeof message.content !== "string") return;
    var text = message.content;
    var citations = Citation.extractCitations(text) || [];
    out.blocks += citations.length;
    citations.forEach(function (c) {
      if (c.canonical) out.canonical++;
      if (c.labeled && !c.page) out.labeledNoPage++;
      if (!c.labeled) out.unlabeled++;
    });
    var blocks = Citation.parseBlocks(text) || [];
    blocks.forEach(function (b) {
      if (b.kind === "heading") out.heading++;
      if (b.kind !== "block") return;
      var bodyInfo = null;
      try { bodyInfo = Citation.blockBodyInfo(b); } catch (e) { bodyInfo = null; }
      var tail = b.trPage || (bodyInfo && bodyInfo.pageInfo) || null;
      if (tail && !b.labelPage && !b.headingPage) out.tailPage++;
    });
  });
  return out;
}

function messageIds(conversation) {
  var ids = [];
  var messages = conversation && Array.isArray(conversation.messages) ? conversation.messages : [];
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    ids.push(String((m && m.id) || (m && m.role) || i));
  }
  return ids;
}

// ---------------------------------------------------------------- migrate ---

function migrate() {
  var stats = {
    files: 0,
    changedFiles: 0,
    messages: 0,
    changedMessages: 0,
    failures: 0,
    samples: [],
    report: []
  };

  if (opts.apply && !opts.yes && !process.stdin.isTTY) {
    console.log("[citation-history] --apply needs --yes when there is no terminal");
    process.exit(2);
  }

  selectedWorlds().forEach(function (world) {
    var chatsDir = path.join(world, "chats");
    var files = listFiles(chatsDir, ".json").filter(function (file) {
      if (opts.file && path.basename(file) !== opts.file) return false;
      return true;
    });
    if (!files.length) return;
    var emphasis = emphasisFor(world);
    files.forEach(function (file) {
      stats.files += 1;
      var text;
      var conversation;
      try {
        text = fs.readFileSync(file, "utf8");
        conversation = JSON.parse(text);
      } catch (e) {
        stats.failures += 1;
        console.warn("[citation-history] unreadable " + path.basename(file) + ": " + (e && e.message));
        return;
      }
      if (!conversation || !Array.isArray(conversation.messages)) return;
      var fileChanges = 0;
      var fileFailures = 0;
      var problems = [];
      conversation.messages.forEach(function (message) {
        if (!message || message.role !== "assistant" || typeof message.content !== "string") return;
        stats.messages += 1;
        var next;
        try {
          next = Citation.normalize(message.content, emphasis ? { emphasis: emphasis } : undefined);
        } catch (e) {
          stats.failures += 1;
          fileFailures += 1;
          problems.push({ message: message.id || "", issue: "normalize_failed" });
          return;
        }
        if (next === message.content) return;
        var issues = verifyMessage(message.content, next, emphasis);
        if (issues.length) {
          stats.failures += 1;
          fileFailures += 1;
          problems.push({ message: message.id || "", issue: issues.join("|") });
          return;
        }
        fileChanges += 1;
        stats.changedMessages += 1;
        if (stats.samples.length < 3) {
          var before = message.content.split(/\r?\n/).filter(function (l) { return /原文|译文/.test(l); })[0] || "";
          var after = next.split(/\r?\n/).filter(function (l) { return /原文|译文/.test(l); })[0] || "";
          stats.samples.push({ file: path.basename(file), before: before.slice(0, 120), after: after.slice(0, 120) });
        }
        message.content = next;
      });
      var counts = countFile(conversation);
      var entry = {
        world: path.basename(world),
        file: path.basename(file),
        blocks: counts.blocks,
        canonical: counts.canonical,
        labeledNoPage: counts.labeledNoPage,
        unlabeled: counts.unlabeled,
        heading: counts.heading,
        tailPage: counts.tailPage,
        changed: fileChanges,
        failures: fileFailures
      };
      stats.report.push(entry);
      if (!fileChanges) return;
      stats.changedFiles += 1;
      if (!opts.apply) return;
      if (fileFailures) {
        console.warn("[citation-history] " + entry.file + " kept as is: " + fileFailures + " message(s) failed the checks");
        return;
      }
      try {
        var stampDir = path.join(chatsDir, BACKUP_DIR, isoStamp());
        fs.mkdirSync(stampDir, { recursive: true });
        var target = path.join(stampDir, path.basename(file));
        if (!fs.existsSync(target)) fs.copyFileSync(file, target);
        fs.writeFileSync(file, JSON.stringify(conversation, null, 2), "utf8");
      } catch (e) {
        stats.failures += 1;
        entry.failures += 1;
        console.warn("[citation-history] write failed " + path.basename(file) + ": " + (e && e.message));
      }
    });
  });

  console.log("[citation-history] root=" + ROOT);
  console.log("[citation-history] mode=" + (opts.apply ? "APPLY" : "DRY-RUN"));
  console.log("[citation-history] files=" + stats.files + " changedFiles=" + stats.changedFiles
    + " assistantMessages=" + stats.messages + " changedMessages=" + stats.changedMessages
    + " failures=" + stats.failures);
  stats.samples.forEach(function (s) {
    console.log("[citation-history] sample " + s.file);
    console.log("  before: " + s.before);
    console.log("  after : " + s.after);
  });
  if (!opts.apply) console.log("[citation-history] nothing written; re-run with --apply to migrate");
  writeReport(stats);
  process.exit(stats.failures ? 1 : 0);
}

// ---------------------------------------------------------------- restore ---

function resolveBackupSource(world) {
  var chatsDir = path.join(world, "chats");
  var candidates = [];
  if (opts.from) {
    if (path.isAbsolute(opts.from)) candidates.push(opts.from);
    else {
      candidates.push(path.join(chatsDir, opts.from));
      candidates.push(path.join(chatsDir, BACKUP_DIR, opts.from));
    }
  } else {
    candidates.push(path.join(chatsDir, BACKUP_DIR));
  }
  for (var i = 0; i < candidates.length; i++) {
    var dir = candidates[i];
    if (!fs.existsSync(dir)) continue;
    var jsons = listFiles(dir, ".json");
    if (jsons.length) return { dir: dir, files: jsons };
    var subs = listDirs(dir).sort().reverse();
    for (var s = 0; s < subs.length; s++) {
      var subFiles = listFiles(subs[s], ".json");
      if (subFiles.length) return { dir: subs[s], files: subFiles };
    }
  }
  return null;
}

function restore() {
  var stats = { files: 0, restored: 0, skipped: 0, forced: 0, missing: 0, failures: 0, report: [] };
  selectedWorlds().forEach(function (world) {
    var chatsDir = path.join(world, "chats");
    var source = resolveBackupSource(world);
    if (!source) {
      stats.missing += 1;
      return;
    }
    source.files.forEach(function (backupFile) {
      var name = path.basename(backupFile);
      if (opts.file && name !== opts.file) return;
      stats.files += 1;
      var target = path.join(chatsDir, name);
      var backupConversation = null;
      var currentConversation = null;
      try {
        backupConversation = JSON.parse(fs.readFileSync(backupFile, "utf8"));
      } catch (e) {
        stats.failures += 1;
        console.warn("[citation-history] unreadable backup " + name);
        return;
      }
      if (fs.existsSync(target)) {
        try {
          currentConversation = JSON.parse(fs.readFileSync(target, "utf8"));
        } catch (e) {
          currentConversation = null;
        }
      }
      var reason = "";
      if (currentConversation) {
        var backupIds = messageIds(backupConversation);
        var currentIds = messageIds(currentConversation);
        if (backupIds.length !== currentIds.length) reason = "message count differs";
        else {
          for (var i = 0; i < backupIds.length; i++) {
            if (backupIds[i] !== currentIds[i]) { reason = "message id differs"; break; }
          }
        }
      } else {
        reason = "current file missing or unreadable";
      }
      if (reason && !opts.force) {
        stats.skipped += 1;
        stats.report.push({ world: path.basename(world), file: name, action: "skipped", reason: reason });
        console.warn("[citation-history] skip " + name + ": " + reason + " (use --force to overwrite)");
        return;
      }
      if (reason && opts.force) stats.forced += 1;
      try {
        fs.copyFileSync(backupFile, target);
        stats.restored += 1;
        stats.report.push({ world: path.basename(world), file: name, action: "restored", source: source.dir });
      } catch (e) {
        stats.failures += 1;
        console.warn("[citation-history] restore failed " + name + ": " + (e && e.message));
      }
    });
  });
  console.log("[citation-history] root=" + ROOT);
  console.log("[citation-history] mode=RESTORE" + (opts.from ? " from=" + opts.from : ""));
  console.log("[citation-history] files=" + stats.files + " restored=" + stats.restored
    + " skipped=" + stats.skipped + " forced=" + stats.forced + " failures=" + stats.failures);
  writeReport(stats);
  process.exit(stats.failures || stats.skipped ? 1 : 0);
}

// ----------------------------------------------------------------- report ---

function writeReport(stats) {
  if (!opts.report) return;
  var payload = {
    generatedAt: new Date().toISOString(),
    root: ROOT,
    mode: opts.restore ? "restore" : (opts.apply ? "apply" : "dry-run"),
    files: stats.report || [],
    totals: {
      files: stats.files,
      changedFiles: stats.changedFiles,
      messages: stats.messages,
      changedMessages: stats.changedMessages,
      failures: stats.failures,
      restored: stats.restored,
      skipped: stats.skipped
    }
  };
  try {
    var dir = path.dirname(opts.report);
    if (dir && dir !== ".") fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(opts.report, JSON.stringify(payload, null, 2), "utf8");
    console.log("[citation-history] report written to " + opts.report);
  } catch (e) {
    console.warn("[citation-history] report failed: " + (e && e.message));
    process.exitCode = 1;
  }
}

if (opts.restore) restore();
else migrate();
