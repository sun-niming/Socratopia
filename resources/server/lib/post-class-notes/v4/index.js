"use strict";

// Post-class notes 2.0 — public entry point.
//
// This module is injected as `global.__POST_CLASS_NOTES_V4__` by `server.js`.
// The v3 module (`__POST_CLASS_NOTES__`) is left untouched: the route chooses
// between them with the `postClassNotes` feature flag, and switching back to
// v3 is a configuration change, not a code revert.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §7.1, §7.10.

var orchestrator = require("./orchestrator.js");
var schema = require("./schema.js");
var prompts = require("./prompts.js");
var store = require("./store.js");
var ingest = require("./ingest.js");
var evidenceExtractor = require("./evidence-extractor.js");
var aligner = require("./concept-aligner.js");
var dossierWriter = require("./dossier-writer.js");
var composer = require("./lesson-composer.js");
var reviewBuilder = require("./review-builder.js");
var validator = require("./validator.js");
var renderAdapter = require("./render-adapter.js");
// §7.11: the counters the design asks for.
var metrics = require("./metrics.js");
// The transport layer is shared with v3: one request, no retries, the same
// error classification.  Only the budget and the checkpoints belong to v4.
var provider = require("../provider.js");

// §7.10: `resources/set.json` carries the flag.
//
//   { "postClassNotes": { "version": 4, "mode": "standard", "shadow": false } }
//
// `version: 3` (the default) keeps the whole product on v3; `version: 4`
// switches it over.  `SOCRATOPIA_POST_CLASS_NOTES_V4=0|1` force-overrides
// the flag so a test can exercise either path without editing the config.
function resolveFeatureFlag(setConfig, env) {
  var environment = env || (typeof process !== "undefined" ? process.env : {});
  var forced = String(environment.SOCRATOPIA_POST_CLASS_NOTES_V4 || "").trim();
  var config = (setConfig && setConfig.postClassNotes) || {};

  var version = Number(config.version);
  if (!isFinite(version) || version < 3 || version > 4) version = 3;

  var mode = String(config.mode || "standard").toLowerCase();
  if (mode !== "fast" && mode !== "standard" && mode !== "deep") mode = "standard";

  var shadow = config.shadow === true;

  var enabled = version === 4;
  if (forced === "1") enabled = true;
  if (forced === "0") enabled = false;

  return {
    version: version,
    mode: mode,
    shadow: shadow,
    enabled: enabled,
    forced: forced === "0" || forced === "1"
  };
}

module.exports = {
  PIPELINE_VERSION: orchestrator.PIPELINE_VERSION,
  SCHEMA_VERSION: schema.SCHEMA_VERSION,
  STATUS: orchestrator.STATUS,
  TERMINAL: orchestrator.TERMINAL,
  MODES: orchestrator.MODES,
  DEFAULT_LIMITS: orchestrator.DEFAULT_LIMITS,
  CODES: orchestrator.CODES,
  errors: orchestrator.errors,
  createOrchestrator: orchestrator.createOrchestrator,
  getOrchestrator: orchestrator.getOrchestrator,
  forgetOrchestrators: orchestrator.forgetOrchestrators,
  createStore: store.createStore,
  createProvider: provider.createProvider,
  resolveFeatureFlag: resolveFeatureFlag,
  // The stage modules are exported so a smoke test can exercise them without
  // booting the orchestrator.
  schema: schema,
  prompts: prompts,
  ingest: ingest,
  evidenceExtractor: evidenceExtractor,
  aligner: aligner,
  dossierWriter: dossierWriter,
  composer: composer,
  reviewBuilder: reviewBuilder,
  validator: validator,
  renderAdapter: renderAdapter,
  metrics: metrics
};
