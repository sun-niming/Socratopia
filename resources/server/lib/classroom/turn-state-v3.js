"use strict";

/**
 * TeachingTurnEnvelope v3 — the communication layer of one classroom turn
 * (plan R1 / §5.1).
 *
 * The tutor used to write a six-field `<!-- kbProgress:{...} -->` marker at the
 * very end of its reply, in English, with a literal page placeholder and a
 * hand-written concept id.  That marker was the strongest constraint in the
 * whole system and the easiest one for the model to get wrong (the plan's E13:
 * 32 runtime crashes came out of that chain).
 *
 * The envelope replaces it with exactly two facts the tutor already knows:
 *
 *   <!-- TURN_STATE: {"concept":"253_模块只导入一次与重新加载","verdict":"advance"} -->
 *
 *   concept — the card this turn was about (taken verbatim from the teaching
 *             map, never re-written by the model);
 *   verdict — "advance" (taught it and asked the check question) or "hold"
 *             (did not get there).
 *
 * Everything else the old marker carried (page numbers, textbook id,
 * conversation id, the completed prefix) is now derived by the server from
 * state it already owns.  The model never writes a page number again.
 *
 * Rules of this module:
 *  - a hard failure NEVER becomes an "advance": the turn is held;
 *  - a missing envelope is a hard failure, not a silent fallback to "advance";
 *  - the deterministic repair (canonical citation shape) runs through the same
 *    regexes the validator uses, so the two can never disagree;
 *  - nothing here throws: a broken turn must still deliver its answer.
 */

var Citation = require("./citation-normalizer.js");
var Telemetry = require("../adaptive/reply-backstop-telemetry.js");
var Features = (function () {
  try { return require("./features.js"); } catch (e) { return null; }
})();

/** The canonical citation repair is behind a switch (plan R5.3). */
function citationNormalizeEnabled() {
  if (!Features) return true;
  try { return Features.isEnabled("CITATION_NORMALIZE"); } catch (e) { return true; }
}

var ENVELOPE_RE = /<!--\s*TURN_STATE\s*:\s*([\s\S]*?)-->/;
var HIDDEN_RE = /<!--\s*(?:kbProgress|mdProgress|TURN_STATE)\s*:[\s\S]*?-->/g;
var FENCE_RE = /```[\s\S]*?```/g;
var INLINE_CODE_RE = /`[^`\n]*`/g;
var CITATION_HEAD_RE = /^(?:\*\*)?(?:原文|译文)\s*[:：（]/;
var DASH_RE = /——/g;
var QUESTION_RE = /[?？]/g;
var FORMULA_PAIR_RE = /\$\$?[^\n$]+\$\$?/g;

var HARD_ISSUES = [
  "missing_turn_state",
  "envelope_concept_mismatch",
  "no_closing_question",
  "question_concept_unbound"
];

/** Removes every hidden comment block (the envelope and the legacy markers). */
function stripHidden(text) {
  return String(text == null ? "" : text).replace(HIDDEN_RE, "").trimEnd();
}

/** Removes fenced blocks and inline code, so their content is not counted. */
function stripCode(text) {
  return String(text || "").replace(FENCE_RE, "").replace(INLINE_CODE_RE, "");
}

/**
 * Parses the envelope.
 * Returns {concept, verdict} or null when there is none / it is broken.
 */
function parseEnvelope(raw) {
  var m = String(raw || "").match(ENVELOPE_RE);
  if (!m) return null;
  try {
    var body = JSON.parse(m[1].trim());
    if (!body || typeof body !== "object") return null;
    var concept = String(body.concept || "").trim();
    var verdict = String(body.verdict || "").trim().toLowerCase();
    if (!concept) return null;
    if (verdict !== "advance" && verdict !== "hold") verdict = "hold";
    return { concept: concept, verdict: verdict };
  } catch (e) {
    return null;
  }
}

/** The number of questions the learner can see (citation lines excluded). */
function countQuestions(visible) {
  var lines = stripCode(visible).split(/\r?\n/);
  var kept = lines.filter(function (line) { return !CITATION_HEAD_RE.test(line.trim()); });
  var hits = kept.join("\n").match(QUESTION_RE);
  return hits ? hits.length : 0;
}

/** The last visible sentence — the closing question lives there. */
function lastVisibleSentence(visible) {
  var text = stripCode(visible).trim();
  if (!text) return "";
  var parts = text.split(/(?<=[。！？!?])/);
  for (var i = parts.length - 1; i >= 0; i--) {
    var candidate = parts[i].trim();
    if (candidate) return candidate;
  }
  return text;
}

/** True when the closing question names the concept of this turn. */
function aliasHit(tail, frame) {
  var text = String(tail || "");
  if (!text) return false;
  frame = frame || {};
  var aliases = [];
  function add(value) {
    var alias = String(value == null ? "" : value).trim();
    if (alias && aliases.indexOf(alias) < 0) aliases.push(alias);
  }
  add(frame.title);
  add(frame.conceptId);
  var conceptId = String(frame.conceptId || "");
  var match = conceptId.match(/^\d+_(.+)$/);
  if (match) add(match[1]);
  if (Array.isArray(frame.aliases)) frame.aliases.forEach(add);
  return aliases.some(function (alias) { return text.indexOf(alias) >= 0; });
}

/** The number of em-dash pairs in the visible text. */
function countDashes(visible) {
  var hits = String(visible || "").match(DASH_RE);
  return hits ? hits.length : 0;
}

/** True when the envelope names a concept this turn was allowed to teach. */
function conceptAllowed(concept, frame) {
  frame = frame || {};
  var allowed = [];
  if (Array.isArray(frame.allowedConceptIds)) {
    frame.allowedConceptIds.forEach(function (id) { allowed.push(String(id || "")); });
  }
  if (frame.conceptId) allowed.push(String(frame.conceptId));
  if (!allowed.length) return true;
  return allowed.indexOf(String(concept || "")) >= 0;
}

/** True when a formula is squeezed into a sentence instead of its own line. */
function hasInlineFormula(visible) {
  var lines = stripCode(visible).split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.indexOf("$") < 0) continue;
    if (/^\$\$[\s\S]*\$\$$/.test(line)) continue; // a block formula on its own line
    var hits = line.match(FORMULA_PAIR_RE);
    if (!hits) continue;
    for (var h = 0; h < hits.length; h++) {
      var piece = hits[h];
      // Money and bare numbers are not formulas — only count a pair that looks
      // like maths, otherwise "5 and 10" in a price would be reported.
      if (!/[A-Za-z\\]/.test(piece)) continue;
      var at = line.indexOf(piece);
      var before = line.slice(0, at).trim();
      var after = line.slice(at + piece.length).trim();
      if (before || after) return true;
    }
  }
  return false;
}

/** The page a citation points at, or "" when it carries none. */
function citationPage(visible) {
  var citations = Citation.extractCitations(visible);
  for (var i = 0; i < citations.length; i++) {
    if (citations[i].page) return citations[i].page;
  }
  return "";
}

/** True when the cited page falls outside the window this turn may quote. */
function citationOutsideWindow(visible, frame) {
  frame = frame || {};
  var page = citationPage(visible);
  if (!page) return false;
  var num = Number(page);
  if (!num) return false;
  if (frame.pageRange && frame.pageRange.startPage && frame.pageRange.endPage) {
    return num < Number(frame.pageRange.startPage) || num > Number(frame.pageRange.endPage);
  }
  if (Array.isArray(frame.pages) && frame.pages.length) {
    return frame.pages.map(Number).indexOf(num) < 0;
  }
  return false;
}

/**
 * Validates one turn.
 *
 * Input:  {rawText | visibleText, frame, snapshot}
 * Output: {visible, rawProseChars, envelope, issues[], repair, degraded, verdict,
 *          tailQuestion}
 *
 * `degraded` is true only for a hard failure; a hard failure always yields
 * verdict "hold" — the server never fakes an "advance".
 *
 * `rawProseChars` is the length of the text the learner actually saw, before
 * the deterministic citation repair; `visible` is the repaired text (only used
 * for the checks and the log — the reply itself is never rewritten here).
 */
function validateTurn(opts) {
  opts = opts || {};
  var raw = String(opts.rawText != null ? opts.rawText : (opts.visibleText != null ? opts.visibleText : ""));
  var frame = opts.frame || {};
  var issues = [];

  // A textbook without a usable concept queue (page-only, or a knowledge base
  // that could not be built) never writes an envelope (plan review G5/P4).
  // Asking it for one would mark every single turn of every such book as
  // degraded and pollute the baseline.  Only the "kb" mode carries cards, so
  // only that mode is asked for an envelope.
  var pageOnly = frame.mode === "page_only" || frame.mode === "kb_broken";

  var envelope = parseEnvelope(raw);
  if (!pageOnly && !envelope) issues.push("missing_turn_state");
  if (!pageOnly && envelope && !conceptAllowed(envelope.concept, frame)) issues.push("envelope_concept_mismatch");

  var visible = stripHidden(raw);

  // The metrics always look at the text the learner actually saw (plan review
  // P3): the repair result is computed for the log, but the shape is measured
  // on the untouched original — otherwise `citation_shape_invalid` could never
  // fire and the canonical rate would be over-reported.
  var preRepair = visible;
  var repair = null;
  if (citationNormalizeEnabled()) {
    var repaired = Citation.normalize(visible);
    if (repaired !== visible) {
      repair = "citation_normalized";
      visible = repaired;
    }
  }

  var tail = lastVisibleSentence(visible);
  if (!/[?？]\s*$/.test(tail)) issues.push("no_closing_question");
  else if (!aliasHit(tail, frame)) issues.push("question_concept_unbound");

  if (countQuestions(visible) > 1) issues.push("multi_question");
  if (countDashes(visible) > 1) issues.push("dash_over_limit");
  if (hasInlineFormula(visible)) issues.push("formula_inline");
  if (citationOutsideWindow(visible, frame)) issues.push("citation_page_out_of_window");

  var shapeIssues = Citation.shapeIssues(preRepair);
  for (var i = 0; i < shapeIssues.length; i++) {
    if (issues.indexOf(shapeIssues[i]) < 0) issues.push(shapeIssues[i]);
  }

  // A page-only book is only held for a missing closing question.
  var hardCodes = pageOnly ? ["no_closing_question"] : HARD_ISSUES;
  var degraded = issues.some(function (code) { return hardCodes.indexOf(code) >= 0; });
  return {
    visible: visible,
    rawProseChars: preRepair.length,
    envelope: envelope,
    issues: issues,
    repair: repair,
    degraded: degraded,
    verdict: degraded ? "hold" : (envelope ? envelope.verdict : "hold"),
    tailQuestion: tail
  };
}

/** Appends one line to logs/turn-verdict.jsonl. Never throws. */
function logVerdict(entry) {
  try {
    return Telemetry.appendJsonl("turn-verdict.jsonl", entry);
  } catch (e) {
    return null;
  }
}

module.exports = {
  ENVELOPE_RE: ENVELOPE_RE,
  HIDDEN_RE: HIDDEN_RE,
  HARD_ISSUES: HARD_ISSUES,
  stripHidden: stripHidden,
  stripCode: stripCode,
  parseEnvelope: parseEnvelope,
  countQuestions: countQuestions,
  lastVisibleSentence: lastVisibleSentence,
  aliasHit: aliasHit,
  countDashes: countDashes,
  conceptAllowed: conceptAllowed,
  hasInlineFormula: hasInlineFormula,
  citationPage: citationPage,
  citationOutsideWindow: citationOutsideWindow,
  validateTurn: validateTurn,
  logVerdict: logVerdict
};
