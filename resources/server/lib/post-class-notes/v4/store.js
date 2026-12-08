"use strict";

// Post-class notes 2.0 — durable storage.
//
// The v4 layout is the v3 layout plus three files:
//
//   concept-summaries/
//     <conversationId>.json        canonical note (v4 note + legacy sections)
//     index.json                   list index
//     .jobs/
//       <conversationId>/
//         <jobId>/
//           job.json               state machine + counters
//           evidence.json          the extracted atoms
//           plan.json              the concept plan
//           dossiers/<id>.json      one file per finished dossier
//           note.json              the assembled note
//           validation.json        the gate report
//           trace.jsonl            structured run log
//
// The atomic-write implementation is reused from v3's checkpoint store rather
// than re-invented: on Windows a rename can fail with EPERM while a virus
// scanner holds the handle, and the retry loop is the part that matters.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.9, §7.7.

var crypto = require("crypto");
var fs = require("fs");
var path = require("path");

var checkpointStore = require("../checkpoint-store.js");

var JOBS_DIR = ".jobs";
var MAX_JOBS_PER_CONVERSATION = 5;

function codedError(code, message) {
  var error = new Error(message || code);
  error.code = code;
  return error;
}

function safeSegment(value) {
  return checkpointStore.safeSegment(value);
}

// A concept id may contain a colon (`prov:as-capture`) and any character a
// learner or a textbook title may contain.  Windows refuses `:` in a file
// name, so the checkpoint file name is a sanitised stem plus a hash — the
// hash keeps two ids that sanitise to the same stem apart.
function safeFileSegment(value) {
  var raw = String(value == null ? "" : value);
  var stem = raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^\.+/, "_").slice(0, 80);
  if (!stem) stem = "concept";
  var hash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 8);
  return stem + "-" + hash;
}

function createStore(rootDir, options) {
  var opts = options || {};
  var base = checkpointStore.createStore(rootDir, opts);
  var root = base.rootDir;

  function conversationJobsDir(conversationId) {
    return path.join(root, JOBS_DIR, safeSegment(conversationId));
  }

  function jobDir(conversationId, jobId) {
    return path.join(conversationJobsDir(conversationId), safeSegment(jobId));
  }

  function finalPath(conversationId) {
    return path.join(root, safeSegment(conversationId) + ".json");
  }

  function indexPath() {
    return path.join(root, "index.json");
  }

  // §7.10 shadow mode: the v4 note is written next to the published one
  // instead of overwriting it, so a P0 comparison run never replaces what
  // the learner sees.
  function shadowPath(conversationId) {
    return path.join(root, ".shadow", safeSegment(conversationId) + ".json");
  }

  function writeShadow(conversationId, payload) {
    return writeJson(shadowPath(conversationId), payload);
  }

  function readShadow(conversationId) {
    return readJson(shadowPath(conversationId));
  }

  function jobFile(conversationId, jobId, name) {
    return path.join(jobDir(conversationId, jobId), name);
  }

  function writeJson(target, value) {
    return base.atomicWriteJson(target, value);
  }

  function readJson(file) {
    return base.readJson(file);
  }

  // §4.9: the previous note is kept as `.bak`, so a bad regeneration never
  // destroys a readable note.
  async function writeFinal(conversationId, payload) {
    var target = finalPath(conversationId);
    var previous = null;
    try {
      previous = await fs.promises.readFile(target);
    } catch (_) {
      previous = null;
    }
    if (previous) {
      try {
        await fs.promises.writeFile(target + ".bak", previous);
      } catch (_) {}
    }
    await writeJson(target, payload);
    return target;
  }

  async function readFinal(conversationId) {
    var value = await readJson(finalPath(conversationId));
    if (!value || typeof value !== "object") return null;
    return value;
  }

  function writeEvidence(conversationId, jobId, evidence) {
    return writeJson(jobFile(conversationId, jobId, "evidence.json"), evidence);
  }

  function readEvidence(conversationId, jobId) {
    return readJson(jobFile(conversationId, jobId, "evidence.json"));
  }

  function writePlan(conversationId, jobId, plan) {
    return writeJson(jobFile(conversationId, jobId, "plan.json"), plan);
  }

  function readPlan(conversationId, jobId) {
    return readJson(jobFile(conversationId, jobId, "plan.json"));
  }

  function writeDossier(conversationId, jobId, conceptId, dossier) {
    return writeJson(path.join(jobDir(conversationId, jobId), "dossiers", safeFileSegment(conceptId) + ".json"), dossier);
  }

  function readDossier(conversationId, jobId, conceptId) {
    return readJson(path.join(jobDir(conversationId, jobId), "dossiers", safeFileSegment(conceptId) + ".json"));
  }

  async function listDossiers(conversationId, jobId) {
    var dir = path.join(jobDir(conversationId, jobId), "dossiers");
    var names;
    try {
      names = await fs.promises.readdir(dir);
    } catch (_) {
      return [];
    }
    var out = [];
    var wanted = names.filter(function (name) { return name.endsWith(".json"); }).sort();
    for (var i = 0; i < wanted.length; i++) {
      var value = await readJson(path.join(dir, wanted[i]));
      if (value) out.push(value);
    }
    return out;
  }

  function writeNote(conversationId, jobId, note) {
    return writeJson(jobFile(conversationId, jobId, "note.json"), note);
  }

  function readNote(conversationId, jobId) {
    return readJson(jobFile(conversationId, jobId, "note.json"));
  }

  function writeValidation(conversationId, jobId, validation) {
    return writeJson(jobFile(conversationId, jobId, "validation.json"), validation);
  }

  function readValidation(conversationId, jobId) {
    return readJson(jobFile(conversationId, jobId, "validation.json"));
  }

  function writeJob(conversationId, jobId, job) {
    return writeJson(jobFile(conversationId, jobId, "job.json"), job);
  }

  function readJob(conversationId, jobId) {
    return readJson(jobFile(conversationId, jobId, "job.json"));
  }

  function listJobs(conversationId) {
    return base.listJobs(conversationId);
  }

  function appendTrace(conversationId, jobId, entry) {
    return base.appendTrace(conversationId, jobId, entry);
  }

  function readTrace(conversationId, jobId) {
    return base.readTrace(conversationId, jobId);
  }

  // §4.9: `index.json` gains the fields the list page needs.
  async function readIndex() {
    var value = await readJson(indexPath());
    if (!value || typeof value !== "object") return {};
    if (value.entries && typeof value.entries === "object") return value.entries;
    return value;
  }

  async function writeIndex(entries) {
    await writeJson(indexPath(), entries || {});
    return entries;
  }

  async function updateIndexEntry(conversationId, entry) {
    var entries = await readIndex();
    entries[conversationId] = entry;
    await writeIndex(entries);
    return entries;
  }

  async function removeIndexEntry(conversationId) {
    var entries = await readIndex();
    if (!entries[conversationId]) return entries;
    delete entries[conversationId];
    await writeIndex(entries);
    return entries;
  }

  // §7.7: keep the five most recent jobs per conversation.  A job that is no
  // longer the newest keeps only its trace and its gate report.
  async function cleanup(cleanupOptions) {
    var cOpts = cleanupOptions || {};
    var maxJobs = Number(cOpts.maxJobsPerConversation) || MAX_JOBS_PER_CONVERSATION;
    var removed = [];
    var conversations;
    try {
      conversations = await fs.promises.readdir(path.join(root, JOBS_DIR));
    } catch (_) {
      return { removed: removed, kept: 0 };
    }

    for (var i = 0; i < conversations.length; i++) {
      var conversationId = conversations[i];
      var jobs = await listJobs(conversationId);
      for (var j = 0; j < jobs.length; j++) {
        var job = jobs[j];
        if (j >= maxJobs) {
          await base.removeTree(jobDir(conversationId, job.jobId));
          removed.push({ conversationId: conversationId, jobId: job.jobId, reason: "over-limit" });
          continue;
        }
        if (j > 0) {
          // Older jobs keep only the cheap artefacts.
          var dir = jobDir(conversationId, job.jobId);
          var heavy = ["evidence.json", "plan.json", "note.json"];
          for (var k = 0; k < heavy.length; k++) {
            try { await fs.promises.rm(path.join(dir, heavy[k]), { force: true }); } catch (_) {}
          }
          try { await fs.promises.rm(path.join(dir, "dossiers"), { recursive: true, force: true }); } catch (_) {}
        }
      }
    }
    return { removed: removed, kept: maxJobs };
  }

  function singleFlight(key, factory) {
    return base.singleFlight(key, factory);
  }

  function hasInflight(key) {
    return base.hasInflight(key);
  }

  return {
    rootDir: root,
    jobsRoot: function () { return path.join(root, JOBS_DIR); },
    jobDir: jobDir,
    finalPath: finalPath,
    indexPath: indexPath,
    atomicWrite: base.atomicWrite,
    atomicWriteJson: base.atomicWriteJson,
    readJson: readJson,
    readFinal: readFinal,
    writeFinal: writeFinal,
    shadowPath: shadowPath,
    writeShadow: writeShadow,
    readShadow: readShadow,
    writeJob: writeJob,
    readJob: readJob,
    listJobs: listJobs,
    writeEvidence: writeEvidence,
    readEvidence: readEvidence,
    writePlan: writePlan,
    readPlan: readPlan,
    writeDossier: writeDossier,
    readDossier: readDossier,
    listDossiers: listDossiers,
    writeNote: writeNote,
    readNote: readNote,
    writeValidation: writeValidation,
    readValidation: readValidation,
    appendTrace: appendTrace,
    readTrace: readTrace,
    readIndex: readIndex,
    writeIndex: writeIndex,
    updateIndexEntry: updateIndexEntry,
    removeIndexEntry: removeIndexEntry,
    cleanup: cleanup,
    singleFlight: singleFlight,
    hasInflight: hasInflight,
    removeTree: base.removeTree
  };
}

module.exports = {
  JOBS_DIR: JOBS_DIR,
  MAX_JOBS_PER_CONVERSATION: MAX_JOBS_PER_CONVERSATION,
  createStore: createStore,
  safeSegment: safeSegment,
  safeFileSegment: safeFileSegment
};
