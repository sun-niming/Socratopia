"use strict";

// Post-class notes 2.0 — best-effort loaders for the course structure.
//
// The 2.0 design wants a note aligned to the concept graph and the KB queue,
// but neither is required: without them the aligner falls back to
// normalized-title clustering and mints provisional concept ids.  So these
// loaders never throw — a world with no textbook is a normal state, not an
// error.
//
// The textbook is found through the world's `textbooks/textbook_index.json`,
// which maps a title to a textbook id; the concept graph is then read from
// the textbook directory or from the adaptive data layer, and the KB queue
// from the textbook's `knowledge_base`.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.4, §7.4.

var fs = require("fs");
var path = require("path");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function createLoaders(options) {
  var opts = options || {};
  var storeRoot = String(opts.storeRoot || "");
  var worldDir = storeRoot ? path.dirname(storeRoot) : "";
  var textbooksDir = worldDir ? path.join(worldDir, "textbooks") : "";

  function textbookIdFor(title) {
    if (!textbooksDir) return "";
    var index = readJson(path.join(textbooksDir, "textbook_index.json"));
    var list = index && Array.isArray(index.textbooks) ? index.textbooks : [];
    var needle = String(title || "").trim();
    if (!needle) return "";
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].title || "").trim() === needle) return String(list[i].id || "");
    }
    return "";
  }

  function textbookDirFor(title) {
    var id = textbookIdFor(title);
    if (!id || !textbooksDir) return "";
    var dir = path.join(textbooksDir, id);
    try {
      if (fs.existsSync(dir)) return dir;
    } catch (_) {}
    return "";
  }

  function loadConceptGraph(scope, meta) {
    var title = (meta && meta.textbookTitle) || opts.textbookTitle || "";
    var dir = textbookDirFor(title);
    var id = textbookIdFor(title);

    if (dir) {
      var local = readJson(path.join(dir, "concept-graph.json"));
      if (local && Array.isArray(local.concepts) && local.concepts.length) return local;
    }

    try {
      var adaptive = typeof global !== "undefined" ? global.__ADAPTIVE__ : null;
      if (adaptive && typeof adaptive.getConceptGraph === "function" && id) {
        var graph = adaptive.getConceptGraph(scope && scope.profileId, scope && scope.worldId, id);
        if (graph && Array.isArray(graph.concepts) && graph.concepts.length) return graph;
      }
    } catch (_) {}

    return null;
  }

  function loadKbQueue(scope, meta) {
    var title = (meta && meta.textbookTitle) || opts.textbookTitle || "";
    var dir = textbookDirFor(title);
    if (!dir) return null;
    try {
      var kb = typeof global !== "undefined" ? global.__KB_PROGRESS__ : null;
      if (!kb || typeof kb.loadQueue !== "function") kb = require("../../progress/kb-progress.js");
      var loaded = kb.loadQueue(dir);
      if (!loaded || !Array.isArray(loaded.queue) || !loaded.queue.length) return null;
      return loaded.queue;
    } catch (_) {
      return null;
    }
  }

  return {
    loadConceptGraph: loadConceptGraph,
    loadKbQueue: loadKbQueue,
    textbookIdFor: textbookIdFor,
    textbookDirFor: textbookDirFor
  };
}

module.exports = {
  createLoaders: createLoaders,
  readJson: readJson
};
