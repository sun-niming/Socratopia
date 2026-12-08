"use strict";

// Post-class notes 2.0 — stage 5: the publish gate.
//
// This module is the reason the v3 failure could not happen again.  v3
// scored a note and let a *number* decide; a note that was hollow but
// covered every topic scored 0.84 and shipped.  2.0 has hard gates: a note
// is `ready` only when every gate passes, and every failure is reported as a
// gap instead of being averaged away.
//
// The gates are computed over normalized data, so they can be recomputed
// from the persisted note at any time — the note does not have to carry its
// own verdict to be checkable.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §5.

var schema = require("./schema.js");

var GATES = {
  schema: { id: "G1", threshold: 1, direction: "gte" },
  coreCoverage: { id: "G2", threshold: 1, direction: "gte" },
  slotCompleteness: { id: "G3", threshold: 0.8, direction: "gte" },
  citationFidelity: { id: "G4", threshold: 1, direction: "gte" },
  keyEvidenceUtilization: { id: "G5", threshold: 0.85, direction: "gte" },
  explanationDepth: { id: "G6", threshold: 0.8, direction: "gte" },
  duplication: { id: "G7", threshold: 0.08, direction: "lte" },
  reviewValidity: { id: "G8", threshold: 0.9, direction: "gte" },
  gapHonesty: { id: "G9", threshold: 1, direction: "gte" },
  unsupportedClaims: { id: "G10", threshold: 0.05, direction: "lte" }
};

var MIN_BODY_CHARS = 180;
var MAX_REVIEW_TYPES = 5;
var MIN_REVIEW_TYPES = 3;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeWhitespace(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function bigrams(value) {
  var out = {};
  var source = String(value || "").replace(/\s+/g, "");
  if (source.length < 2) {
    if (source) out[source] = true;
    return out;
  }
  for (var i = 0; i < source.length - 1; i++) out[source.slice(i, i + 2)] = true;
  return out;
}

function jaccard(a, b) {
  var keysA = Object.keys(a);
  var keysB = Object.keys(b);
  if (!keysA.length || !keysB.length) return 0;
  var hits = 0;
  for (var i = 0; i < keysA.length; i++) if (b[keysA[i]]) hits += 1;
  return hits / (keysA.length + keysB.length - hits);
}

function similar(a, b) {
  var left = String(a || "").trim();
  var right = String(b || "").trim();
  if (!left || !right) return 0;
  if (left === right) return 1;
  return jaccard(bigrams(left), bigrams(right));
}

// How much of `a` is present in `b`.  Unlike Jaccard this asks "is the
// answer contained in the dossier", not "are the two texts alike" — the
// answer is short and the dossier is long, so Jaccard would always be tiny.
function containment(a, b) {
  var left = String(a || "").replace(/\s+/g, "");
  var right = String(b || "").replace(/\s+/g, "");
  if (!left || !right) return 0;
  if (right.indexOf(left) >= 0) return 1;
  var grams = bigrams(left);
  var keys = Object.keys(grams);
  if (!keys.length) return 0;
  var hits = 0;
  keys.forEach(function (key) { if (right.indexOf(key) >= 0) hits += 1; });
  return hits / keys.length;
}

function gate(id, value, threshold, direction, detail) {
  var ok = direction === "lte" ? value <= threshold : value >= threshold;
  return { id: id, ok: ok, value: Number(Number(value).toFixed(4)), threshold: threshold, detail: detail || "" };
}

// --------------------------------------------------------------- G1: schema

function checkSchema(note) {
  var problems = [];
  if (!note || typeof note !== "object") problems.push("note is not an object");
  else {
    if (!note.conversationId) problems.push("conversationId is missing");
    if (!note.lesson || typeof note.lesson !== "object") problems.push("lesson is missing");
    else if (!note.lesson.oneLine) problems.push("lesson.oneLine is missing");
    if (!Array.isArray(note.concepts)) problems.push("concepts is not an array");
    else if (!note.concepts.length) problems.push("concepts is empty");
    if (!note.review || !Array.isArray(note.review.items)) problems.push("review.items is not an array");
    if (!note.provenance || !note.provenance.promptVersion) problems.push("provenance.promptVersion is missing");
  }
  var ok = problems.length === 0;
  return {
    gate: gate(GATES.schema.id, ok ? 1 : 0, GATES.schema.threshold, "gte", problems.join("; ")),
    problems: problems
  };
}

// --------------------------------------------------------------- G2: coverage

function checkCoreCoverage(note, plan) {
  var planned = ((plan && plan.core) || []).map(function (item) { return item.conceptId; });
  var present = {};
  (note.concepts || []).forEach(function (dossier) { present[dossier.conceptId] = true; });
  var covered = planned.filter(function (id) { return present[id]; });
  var ratio = planned.length ? covered.length / planned.length : (note.concepts && note.concepts.length ? 1 : 0);
  return gate(GATES.coreCoverage.id, ratio, GATES.coreCoverage.threshold, "gte",
    covered.length + "/" + planned.length + " core concepts have a dossier");
}

// ------------------------------------------------- G3: slot completeness

function checkSlotCompleteness(note) {
  var dossiers = note.concepts || [];
  if (!dossiers.length) return gate(GATES.slotCompleteness.id, 0, GATES.slotCompleteness.threshold, "gte", "no dossiers");
  var complete = 0;
  dossiers.forEach(function (dossier) {
    if (schema.coreSlotState(dossier).complete) complete += 1;
  });
  var ratio = complete / dossiers.length;
  return gate(GATES.slotCompleteness.id, ratio, GATES.slotCompleteness.threshold, "gte",
    complete + "/" + dossiers.length + " dossiers carry the minimum slot set");
}

// ------------------------------------------------- G4: citation fidelity

function checkCitationFidelity(note, ctx) {
  var table = (ctx && ctx.messageById) || {};
  var dossiers = note.concepts || [];
  if (!dossiers.length) return gate(GATES.citationFidelity.id, 0, GATES.citationFidelity.threshold, "gte", "no dossiers");
  var faithful = 0;
  var problems = [];

  dossiers.forEach(function (dossier) {
    var ok = true;
    (dossier.learnerVoice || []).forEach(function (item, index) {
      var message = table[item.messageId];
      if (!message || !schema.quoteMatches(item.quote, message.text)) {
        ok = false;
        problems.push(dossier.conceptId + ".learnerVoice[" + index + "] is not verbatim");
      }
    });
    (dossier.sources || []).forEach(function (item, index) {
      var message = table[item.messageId];
      if (!message || !schema.quoteMatches(item.quote, message.text)) {
        ok = false;
        problems.push(dossier.conceptId + ".sources[" + index + "] is not verbatim");
      }
    });
    if (dossier.textbookAnchor && dossier.textbookAnchor.original) {
      var corpus = normalizeWhitespace((ctx && ctx.corpus) || "");
      if (corpus && corpus.indexOf(normalizeWhitespace(dossier.textbookAnchor.original)) < 0) {
        ok = false;
        problems.push(dossier.conceptId + ".textbookAnchor does not appear in the lesson");
      }
    }
    if (ok) faithful += 1;
  });

  return gate(GATES.citationFidelity.id, faithful / dossiers.length, GATES.citationFidelity.threshold, "gte",
    problems.slice(0, 5).join("; ") || (faithful + "/" + dossiers.length + " dossiers are verbatim"));
}

// -------------------------------------------- G5: key evidence utilization

function usedAtomIds(note) {
  var used = {};

  (note.concepts || []).forEach(function (dossier) {
    (dossier.mechanism && dossier.mechanism.steps ? dossier.mechanism.steps : []).forEach(function (step) {
      (step.evidenceIds || []).forEach(function (id) { used[id] = true; });
    });
    (dossier.contrast || []).forEach(function (item) {
      (item.evidenceIds || []).forEach(function (id) { used[id] = true; });
    });
    if (dossier.misconception) {
      (dossier.misconception.evidenceIds || []).forEach(function (id) { used[id] = true; });
    }
  });

  return { used: used };
}

function checkKeyEvidenceUtilization(note, atoms) {
  var high = (atoms || []).filter(function (atom) { return atom.salience >= 4; });
  if (!high.length) return gate(GATES.keyEvidenceUtilization.id, 1, GATES.keyEvidenceUtilization.threshold, "gte", "no high-salience atoms");

  var used = referencedAtomIds(note, atoms);

  var hits = 0;
  var missing = [];
  high.forEach(function (atom) {
    if (used[atom.atomId]) hits += 1;
    else missing.push(atom.atomId);
  });

  var ratio = hits / high.length;
  return gate(GATES.keyEvidenceUtilization.id, ratio, GATES.keyEvidenceUtilization.threshold, "gte",
    missing.length ? missing.length + " high-salience atom(s) unused: " + missing.slice(0, 6).join(",") : hits + "/" + high.length + " high-salience atoms used");
}

// Every atom the note actually points at: by id, by verbatim quote, or by
// being an open question.  §5 G5 counts exactly these as "used", and the
// orchestrator folds the *uncited* remainder into the supporting index —
// both sides must agree, so the rule lives here and is exported.
function referencedAtomIds(note, atoms) {
  var used = usedAtomIds(note).used;

  (note.supporting || []).forEach(function (entry) {
    (entry.atomIds || []).forEach(function (id) { used[id] = true; });
  });

  var openQuestions = (note.openQuestions || []).map(function (entry) { return normalizeWhitespace(entry.question); });

  var quotes = [];
  (note.concepts || []).forEach(function (dossier) {
    (dossier.sources || []).forEach(function (item) { quotes.push(normalizeWhitespace(item.quote)); });
    (dossier.learnerVoice || []).forEach(function (item) { quotes.push(normalizeWhitespace(item.quote)); });
    if (dossier.misconception) quotes.push(normalizeWhitespace(dossier.misconception.learnerBelief));
    if (dossier.workedExample) quotes.push(normalizeWhitespace(dossier.workedExample.code));
  });

  (atoms || []).forEach(function (atom) {
    if (used[atom.atomId]) return;
    var atomQuote = normalizeWhitespace(atom.quote);
    if (!atomQuote) return;
    var quoted = quotes.some(function (quote) { return quote && quote.indexOf(atomQuote) >= 0; });
    if (!quoted && openQuestions.indexOf(atomQuote) >= 0) quoted = true;
    if (quoted) used[atom.atomId] = true;
  });

  return used;
}

// ------------------------------------------------------ G6: explanation depth

function checkExplanationDepth(note) {
  var dossiers = note.concepts || [];
  if (!dossiers.length) return gate(GATES.explanationDepth.id, 0, GATES.explanationDepth.threshold, "gte", "no dossiers");
  var deep = 0;
  dossiers.forEach(function (dossier) {
    var steps = dossier.mechanism && dossier.mechanism.steps ? dossier.mechanism.steps.length : 0;
    var structural = steps >= 2 || (!!dossier.why && !!dossier.workedExample);
    var body = schema.dossierBodyText(dossier);
    if (structural && body.length >= MIN_BODY_CHARS) deep += 1;
  });
  var ratio = deep / dossiers.length;
  return gate(GATES.explanationDepth.id, ratio, GATES.explanationDepth.threshold, "gte",
    deep + "/" + dossiers.length + " dossiers reach the structural depth floor");
}

// ------------------------------------------------------------- G7: dedupe

function sentenceSet(text2) {
  var out = {};
  String(text2 || "")
    .split(/[\n。.!！?？;；]/)
    .map(function (sentence) { return normalizeWhitespace(sentence); })
    .filter(function (sentence) { return sentence.length >= 12; })
    .forEach(function (sentence) { out[sentence] = true; });
  return out;
}

function checkDuplication(note) {
  var dossiers = note.concepts || [];
  var pairs = dossiers.length * (dossiers.length - 1) / 2;
  var flagged = 0;
  for (var i = 0; i < dossiers.length; i++) {
    for (var j = i + 1; j < dossiers.length; j++) {
      var score = Math.max(
        similar(dossiers[i].title, dossiers[j].title),
        similar(dossiers[i].oneLine, dossiers[j].oneLine)
      );
      if (score >= 0.8) flagged += 1;
    }
  }
  var pairRate = pairs ? flagged / pairs : 0;

  // Cross-dossier sentence repetition.
  var sentences = dossiers.map(function (dossier) { return sentenceSet(schema.dossierBodyText(dossier)); });
  var totalSentences = 0;
  var repeated = 0;
  var seen = {};
  sentences.forEach(function (set) {
    Object.keys(set).forEach(function (sentence) {
      totalSentences += 1;
      if (seen[sentence]) { repeated += 1; return; }
      seen[sentence] = true;
    });
  });
  var sentenceRate = totalSentences ? repeated / totalSentences : 0;

  var value = Math.max(pairRate, sentenceRate);
  return gate(GATES.duplication.id, value, GATES.duplication.threshold, "lte",
    flagged + " duplicate pair(s), " + repeated + " repeated sentence(s)");
}

// ------------------------------------------------------- G8: review validity

function isYesNo(prompt) {
  var value = normalizeWhitespace(prompt).toLowerCase();
  if (!value) return true;
  if (/^(is|are|do|does|did|can|should|will|was|were)\b/.test(value)) return true;
  // A Chinese question that ends in 吗 is a yes/no question, wherever it
  // starts.
  if (/吗[?？]?$/.test(value)) return true;
  if (/^(是不是|是否|对吗|对不对|可以吗|好吗)/.test(value)) return true;
  return false;
}

function checkReviewValidity(note) {
  var items = ((note.review && note.review.items) || []);
  if (!items.length) return gate(GATES.reviewValidity.id, 0, GATES.reviewValidity.threshold, "gte", "no review items");
  var byConcept = {};
  (note.concepts || []).forEach(function (dossier) {
    byConcept[dossier.conceptId] = schema.dossierBodyText(dossier);
  });

  var valid = 0;
  var problems = [];
  var types = {};
  items.forEach(function (item, index) {
    types[item.type] = true;
    var answer = text(item.answer);
    var body = byConcept[item.conceptId] || "";
    var derivable = false;
    if (answer && body) {
      derivable = containment(answer, body) >= 0.34;
    }
    var ok = !!answer && derivable && !isYesNo(item.prompt);
    if (ok) valid += 1;
    else problems.push("item[" + index + "] type=" + item.type + (answer ? "" : " (no answer)") + (derivable ? "" : " (not derivable)") + (isYesNo(item.prompt) ? " (yes/no)" : ""));
  });

  var ratio = valid / items.length;
  var typeCount = Object.keys(types).length;
  var detail = valid + "/" + items.length + " items valid, " + typeCount + " type(s)";
  if (typeCount < MIN_REVIEW_TYPES) detail += " (need >= " + MIN_REVIEW_TYPES + " types)";
  if (problems.length) detail += " — " + problems.slice(0, 4).join("; ");

  var result = gate(GATES.reviewValidity.id, ratio, GATES.reviewValidity.threshold, "gte", detail);
  if (typeCount < MIN_REVIEW_TYPES) result.ok = false;
  return result;
}

// --------------------------------------------------------- G9: gap honesty

function checkGapHonesty(note) {
  var dossiers = note.concepts || [];
  var problems = [];
  dossiers.forEach(function (dossier) {
    var honesty = schema.gapHonesty(dossier);
    honesty.empty.forEach(function (slot) {
      problems.push(dossier.conceptId + " is missing " + slot + " without declaring a gap");
    });
    var filler = schema.hasBannedFiller(schema.dossierBodyText(dossier));
    if (filler) problems.push(dossier.conceptId + " contains filler: " + filler);
  });
  (note.lesson && note.lesson.oneLine ? [note.lesson.oneLine] : []).forEach(function (line) {
    var filler = schema.hasBannedFiller(line);
    if (filler) problems.push("lesson.oneLine contains filler: " + filler);
  });
  var ok = problems.length === 0;
  return gate(GATES.gapHonesty.id, ok ? 1 : 0, GATES.gapHonesty.threshold, "gte",
    problems.slice(0, 5).join("; ") || "every gap is declared");
}

// ------------------------------------------------- G10: unsupported claims

// Lexical support: how much of a claim can be found in the evidence corpus.
function lexicalSupport(claim, corpus) {
  var value = String(claim == null ? "" : claim).replace(/\s+/g, "");
  if (!value) return 0;
  var haystack = String(corpus == null ? "" : corpus).replace(/\s+/g, "");
  if (!haystack) return 0;
  if (haystack.indexOf(value) >= 0) return 1;
  var grams = bigrams(value);
  var keys = Object.keys(grams);
  if (!keys.length) return 0;
  var hits = 0;
  keys.forEach(function (key) { if (haystack.indexOf(key) >= 0) hits += 1; });
  return hits / keys.length;
}

function checkUnsupportedClaims(note, ctx) {
  // One headline claim per core concept.  The `why` slot is a rationale about
  // the classroom, not a falsifiable statement about the world, so it is not
  // a claim the judge can rule on.
  var claims = [];
  (note.concepts || []).forEach(function (dossier) {
    if (dossier.oneLine) claims.push({ claim: dossier.oneLine, conceptId: dossier.conceptId });
  });

  var judged = (ctx && ctx.judgedClaims) || [];
  var unsupported = 0;
  var suspect = [];

  claims.forEach(function (entry) {
    var verdict = null;
    for (var i = 0; i < judged.length; i++) {
      if (judged[i] && judged[i].claim === entry.claim) { verdict = judged[i]; break; }
    }
    var supported;
    if (verdict && typeof verdict.supported === "boolean") {
      supported = verdict.supported;
    } else {
      supported = lexicalSupport(entry.claim, (ctx && ctx.corpus) || "") >= 0.5;
    }
    if (!supported) {
      unsupported += 1;
      suspect.push(entry.conceptId + ": " + entry.claim.slice(0, 60));
    }
  });

  var rate = claims.length ? unsupported / claims.length : 0;
  return gate(GATES.unsupportedClaims.id, rate, GATES.unsupportedClaims.threshold, "lte",
    suspect.length ? suspect.slice(0, 4).join(" | ") : unsupported + "/" + claims.length + " claims unsupported");
}

// ------------------------------------------------------------- soft score

function depthScoreOf(note) {
  var dossiers = note.concepts || [];
  if (!dossiers.length) return 0;
  var totals = { slots: 0, steps: 0, example: 0, contrast: 0, misconception: 0 };
  dossiers.forEach(function (dossier) {
    var state = schema.coreSlotState(dossier);
    var filled = 0;
    Object.keys(state.checks).forEach(function (slot) { if (state.checks[slot]) filled += 1; });
    totals.slots += filled / Object.keys(state.checks).length;
    var steps = dossier.mechanism && dossier.mechanism.steps ? dossier.mechanism.steps.length : 0;
    totals.steps += Math.min(1, steps / 3);
    totals.example += dossier.workedExample ? 1 : 0;
    totals.contrast += (dossier.contrast && dossier.contrast.length) ? 1 : 0;
    totals.misconception += dossier.misconception ? 1 : 0;
  });
  var count = dossiers.length;
  return 0.30 * (totals.slots / count)
    + 0.25 * (totals.steps / count)
    + 0.20 * (totals.example / count)
    + 0.15 * (totals.contrast / count)
    + 0.10 * (totals.misconception / count);
}

function reviewScoreOf(note) {
  var items = ((note.review && note.review.items) || []);
  if (!items.length) return 0;
  var types = {};
  var difficulties = {};
  items.forEach(function (item) {
    types[item.type] = true;
    difficulties[item.difficulty] = true;
  });
  var validity = 0;
  var byConcept = {};
  (note.concepts || []).forEach(function (dossier) { byConcept[dossier.conceptId] = schema.dossierBodyText(dossier); });
  items.forEach(function (item) {
    var body = byConcept[item.conceptId] || "";
    var answer = text(item.answer);
    if (answer && body && containment(answer, body) >= 0.34 && !isYesNo(item.prompt)) validity += 1;
  });
  validity = validity / items.length;
  var diversity = Math.min(1, Object.keys(types).length / MAX_REVIEW_TYPES);
  var spread = Object.keys(difficulties).length / 3;
  return 0.5 * validity + 0.3 * diversity + 0.2 * spread;
}

function learnerSignalScoreOf(note) {
  var dossiers = note.concepts || [];
  if (!dossiers.length) return 0;
  var withSignal = dossiers.filter(function (dossier) {
    return (dossier.learnerVoice && dossier.learnerVoice.length) || !!dossier.misconception;
  }).length;
  return withSignal / dossiers.length;
}

function readabilityScoreOf(note) {
  var body = (note.concepts || []).map(function (dossier) { return schema.dossierBodyText(dossier); }).join("\n");
  var sentences = body.split(/[\n。.!！?？;；]/).map(function (sentence) { return sentence.trim(); }).filter(Boolean);
  if (!sentences.length) return 0;
  var total = sentences.reduce(function (sum, sentence) { return sum + sentence.length; }, 0);
  var average = total / sentences.length;
  if (average < 8) return 0.4;
  if (average <= 60) return 1;
  return Math.max(0, 1 - (average - 60) / 120);
}

// §5.3 the soft score — for ranking and monitoring only.
function softScore(note, gates, ctx) {
  var depthScore = depthScoreOf(note);
  var fidelityScore = 1 - (gates.unsupportedClaims ? gates.unsupportedClaims.value : 0);
  var coreCoverage = gates.coreCoverage ? gates.coreCoverage.value : 0;
  var keyEvidenceUtilization = gates.keyEvidenceUtilization ? gates.keyEvidenceUtilization.value : 0;
  var reviewScore = reviewScoreOf(note);
  var learnerSignalScore = learnerSignalScoreOf(note);
  var readabilityScore = readabilityScoreOf(note);

  var score = 0.30 * depthScore
    + 0.20 * fidelityScore
    + 0.15 * coreCoverage
    + 0.10 * keyEvidenceUtilization
    + 0.10 * reviewScore
    + 0.08 * learnerSignalScore
    + 0.07 * readabilityScore;

  return {
    score: Number(Math.max(0, Math.min(1, score)).toFixed(4)),
    depthScore: Number(depthScore.toFixed(4)),
    fidelityScore: Number(fidelityScore.toFixed(4)),
    coreCoverage: Number(coreCoverage.toFixed(4)),
    keyEvidenceUtilization: Number(keyEvidenceUtilization.toFixed(4)),
    reviewScore: Number(reviewScore.toFixed(4)),
    learnerSignalScore: Number(learnerSignalScore.toFixed(4)),
    readabilityScore: Number(readabilityScore.toFixed(4))
  };
}

// §4.7 `validator.validateNote(note, atoms, plan, ctx)`.
function validateNote(note, atoms, plan, ctx) {
  var context = ctx || {};
  var gates = {};

  var schemaResult = checkSchema(note);
  gates.schema = schemaResult.gate;
  if (!schemaResult.gate.ok) {
    return {
      status: "failed",
      gates: gates,
      score: 0,
      gaps: schemaResult.problems.map(function (problem) {
        return { gate: "G1", conceptId: "", detail: problem };
      }),
      retryable: false
    };
  }

  gates.coreCoverage = checkCoreCoverage(note, plan);
  gates.slotCompleteness = checkSlotCompleteness(note);
  gates.citationFidelity = checkCitationFidelity(note, context);
  gates.keyEvidenceUtilization = checkKeyEvidenceUtilization(note, atoms);
  gates.explanationDepth = checkExplanationDepth(note);
  gates.duplication = checkDuplication(note);
  gates.reviewValidity = checkReviewValidity(note);
  gates.gapHonesty = checkGapHonesty(note);
  gates.unsupportedClaims = checkUnsupportedClaims(note, context);

  var gaps = [];
  Object.keys(gates).forEach(function (key) {
    if (gates[key].ok) return;
    gaps.push({ gate: gates[key].id, detail: gates[key].detail, conceptId: "" });
  });

  var status = gaps.length ? "partial" : "ready";
  return {
    status: status,
    gates: gates,
    score: softScore(note, gates, context).score,
    metrics: softScore(note, gates, context),
    gaps: gaps,
    retryable: gaps.length > 0
  };
}

module.exports = {
  GATES: GATES,
  MIN_BODY_CHARS: MIN_BODY_CHARS,
  MIN_REVIEW_TYPES: MIN_REVIEW_TYPES,
  MAX_REVIEW_TYPES: MAX_REVIEW_TYPES,
  similar: similar,
  checkSchema: checkSchema,
  checkCoreCoverage: checkCoreCoverage,
  checkSlotCompleteness: checkSlotCompleteness,
  checkCitationFidelity: checkCitationFidelity,
  checkKeyEvidenceUtilization: checkKeyEvidenceUtilization,
  checkExplanationDepth: checkExplanationDepth,
  checkDuplication: checkDuplication,
  checkReviewValidity: checkReviewValidity,
  checkGapHonesty: checkGapHonesty,
  checkUnsupportedClaims: checkUnsupportedClaims,
  lexicalSupport: lexicalSupport,
  referencedAtomIds: referencedAtomIds,
  isYesNo: isYesNo,
  depthScoreOf: depthScoreOf,
  reviewScoreOf: reviewScoreOf,
  softScore: softScore,
  validateNote: validateNote
};
