"use strict";

// Post-class notes 2.0 — v4 data contract.
//
// The 2.0 pipeline replaces the v3 "topic card" contract with three new
// shapes: `EvidenceAtom` (a typed, verbatim-quoted piece of classroom
// evidence), `ConceptDossier` (one core concept written into eight fixed
// slots) and `LessonNoteV4` (the note itself).
//
// Everything the model produces passes through this module before it can be
// persisted, because the v4 hard gates are computed over *normalized* data:
// a quote that is not a substring of the message it claims to come from is a
// failed gate, not a cosmetic problem.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §3, §7.4, §7.5,
// §12 A/B.

var v3 = require("../schema.js");

var SCHEMA_VERSION = 4;

var ATOM_TYPES = [
  "definition",
  "mechanism",
  "example",
  "code",
  "analogy",
  "contrast",
  "misconception",
  "correction",
  "learner_question",
  "learner_explanation",
  "open_question",
  "textbook_quote"
];

var ATOM_TYPE_SET = {};
ATOM_TYPES.forEach(function (type) { ATOM_TYPE_SET[type] = true; });

var SPEAKERS = ["tutor", "learner", "textbook"];
var SPEAKER_SET = {};
SPEAKERS.forEach(function (speaker) { SPEAKER_SET[speaker] = true; });

var REVIEW_TYPES = ["recall", "explain", "apply", "discriminate", "transfer"];
var REVIEW_TYPE_SET = {};
REVIEW_TYPES.forEach(function (type) { REVIEW_TYPE_SET[type] = true; });

// The eight slots a core dossier must fill.  `mechanism` and `workedExample`
// are alternatives for one another, and so are `workedExample` / `contrast` /
// `misconception` — the minimum combination is §3.2's rule.
var DOSSIER_SLOTS = [
  "oneLine",
  "why",
  "mechanism",
  "workedExample",
  "contrast",
  "misconception",
  "learnerVoice",
  "textbookAnchor",
  "checks",
  "sources"
];

// §5.2 G9: these phrases are filler, never content.
var BANNED_FILLER = [
  "本概念很重要",
  "这是本章重点",
  "需要重点掌握",
  "在实际开发中非常有用"
];

var MAX_ATOMS_PER_CHUNK = 40;
var MAX_QUOTE_CHARS = 200;
var MAX_DOSSIER_BODY_CHARS = 500;
var MIN_DOSSIER_BODY_CHARS = 250;

// ---------------------------------------------------------------- utilities

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function num(value, fallback) {
  var n = Number(value);
  return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
}

function clamp(value, min, max) {
  var n = Number(value);
  if (!isFinite(n)) n = min;
  return Math.max(min, Math.min(max, n));
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

var CJK_RANGE = "⺀-⻿぀-ヿ㐀-䶿一-鿿豈-﫿＀-￯";

// Whitespace-normalized text comparison.  The model copies quotes by hand, so
// a line break or a doubled space must not be treated as a forgery.
//
// A space *between two CJK characters* is an artifact of re-wrapping rather
// than a difference in the words, so it is removed; the space between a latin
// word and a CJK word is kept, because there the space is meaningful.
function normalizeWhitespace(value) {
  var text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  var cjk = new RegExp("([" + CJK_RANGE + "]) (?=[" + CJK_RANGE + "])", "g");
  return text.replace(cjk, "$1");
}

// §3.3: a quote has to be a verbatim substring of the message it cites.
function normalizeForQuote(value) {
  return normalizeWhitespace(value)
    .replace(/[*_`~]/g, "")
    .replace(/[，,]/g, ",")
    .replace(/[。．.]/g, ".")
    .replace(/[：:]/g, ":")
    .replace(/[；;]/g, ";")
    .replace(/[？?]/g, "?")
    .replace(/[！!]/g, "!")
    .replace(/[（(]/g, "(")
    .replace(/[）)]/g, ")")
    .replace(/[“”"「」『』]/g, '"')
    .replace(/[‘’']/g, "'")
    .replace(/\s*([,.:;?!()])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function quoteMatches(quote, messageText) {
  var needle = normalizeWhitespace(quote);
  if (!needle) return false;
  var haystack = normalizeWhitespace(messageText);
  if (!haystack) return false;
  if (haystack.indexOf(needle) >= 0) return true;
  if (needle.length >= 6) {
    var looseNeedle = normalizeForQuote(needle);
    var looseHaystack = normalizeForQuote(haystack);
    if (looseNeedle.length >= 6 && looseHaystack.indexOf(looseNeedle) >= 0) return true;
  }
  return false;
}

function hasBannedFiller(value) {
  var body = String(value == null ? "" : value);
  for (var i = 0; i < BANNED_FILLER.length; i++) {
    if (body.indexOf(BANNED_FILLER[i]) >= 0) return BANNED_FILLER[i];
  }
  return null;
}

// `gaps` entries are slot names, optionally `slot: reason` (§3.2, §12 B).
function parseGap(entry) {
  var raw = text(entry);
  if (!raw) return null;
  var index = raw.indexOf(":");
  if (index < 0) index = raw.indexOf("：");
  if (index > 0) {
    return { slot: raw.slice(0, index).trim(), reason: raw.slice(index + 1).trim() };
  }
  return { slot: raw, reason: "" };
}

function gapSlots(gaps) {
  var out = [];
  list(gaps).forEach(function (entry) {
    var parsed = parseGap(entry);
    if (parsed && parsed.slot && out.indexOf(parsed.slot) < 0) out.push(parsed.slot);
  });
  return out;
}

// ------------------------------------------------------------------- atoms

// One evidence atom.  Returns null when the atom cannot be repaired into
// something citable — the caller drops it and records why.
function normalizeAtom(raw, context) {
  var ctx = context || {};
  if (!raw || typeof raw !== "object") return null;
  var source = raw.atom || raw;

  var type = text(source.type).toLowerCase();
  if (!ATOM_TYPE_SET[type]) type = "definition";

  var quote = text(source.quote);
  if (!quote) return null;
  if (quote.length > MAX_QUOTE_CHARS * 2) quote = quote.slice(0, MAX_QUOTE_CHARS * 2);

  var messageId = text(source.messageId);
  if (!messageId && ctx.defaultMessageId) messageId = ctx.defaultMessageId;
  if (!messageId) return null;

  var speaker = text(source.speaker).toLowerCase();
  if (!SPEAKER_SET[speaker]) {
    // The extractor may omit the speaker; the message table is authoritative.
    var known = ctx.messageById && ctx.messageById[messageId];
    speaker = known ? known.speaker : (ctx.defaultSpeaker || "tutor");
  }

  var page = source.page === null || source.page === undefined || source.page === "" ? null : Math.round(num(source.page, 0));
  if (page !== null && ctx.maxPage && (page < 1 || page > ctx.maxPage)) page = null;

  var salience = Math.round(clamp(source.salience, 1, 5));

  var hints = list(source.conceptHints)
    .map(function (hint) { return text(hint); })
    .filter(Boolean)
    .slice(0, 8);

  var atom = {
    atomId: text(source.atomId) || "",
    type: type,
    conceptHints: hints,
    quote: quote,
    messageId: messageId,
    speaker: speaker,
    page: page,
    turnIndex: Math.round(num(source.turnIndex, ctx.defaultTurnIndex || 0)),
    salience: salience,
    confidence: clamp(source.confidence === undefined ? 0.8 : num(source.confidence, 0.8), 0, 1)
  };
  var paraphrase = text(source.paraphrase);
  if (paraphrase) atom.paraphrase = paraphrase;
  if (text(source.sourceType)) atom.sourceType = text(source.sourceType);
  return atom;
}

// §4.3 deterministic validation of one chunk's atoms.
//
// `ctx` carries the message table so a quote can be checked against the
// message it claims.  Returns the surviving atoms plus a per-reason drop
// count, so the caller can decide whether the chunk deserves a retry.
function validateAtoms(rawAtoms, context) {
  var ctx = context || {};
  var messageById = ctx.messageById || {};
  var known = ctx.knownMessageIds || null;

  var input = Array.isArray(rawAtoms) ? rawAtoms : (rawAtoms && Array.isArray(rawAtoms.atoms) ? rawAtoms.atoms : []);
  var kept = [];
  var dropped = { quote: 0, message: 0, shape: 0, duplicate: 0 };
  var seenQuote = {};

  for (var i = 0; i < input.length; i++) {
    var atom = normalizeAtom(input[i], ctx);
    if (!atom) { dropped.shape += 1; continue; }

    if (known && known.indexOf(atom.messageId) < 0) { dropped.message += 1; continue; }

    var message = messageById[atom.messageId];
    if (message) {
      if (!quoteMatches(atom.quote, message.text)) { dropped.quote += 1; continue; }
      // A textbook quote relayed by the tutor is a classroom quote, never a
      // textbook quote (§3.3).
      if (atom.type === "textbook_quote" && atom.speaker !== "textbook") {
        atom.type = "definition";
        if (!atom.sourceType) atom.sourceType = "classroom_quote";
      }
    }

    var key = atom.messageId + "|" + normalizeWhitespace(atom.quote);
    if (seenQuote[key]) {
      dropped.duplicate += 1;
      var previous = seenQuote[key];
      if (atom.salience > previous.salience) {
        kept[kept.indexOf(previous)] = atom;
        seenQuote[key] = atom;
      }
      continue;
    }
    seenQuote[key] = atom;
    kept.push(atom);
  }

  var truncated = 0;
  if (kept.length > MAX_ATOMS_PER_CHUNK) {
    kept.sort(function (a, b) { return b.salience - a.salience; });
    truncated = kept.length - MAX_ATOMS_PER_CHUNK;
    kept = kept.slice(0, MAX_ATOMS_PER_CHUNK);
  }

  // Stable ids, assigned after truncation so the ids stay dense.
  kept.forEach(function (atom, index) {
    atom.atomId = atom.atomId || ("ev_" + String(index + 1).padStart(6, "0"));
  });

  var total = kept.length + dropped.quote + dropped.message + dropped.shape + dropped.duplicate;
  var dropRate = total ? (dropped.quote + dropped.message + dropped.shape) / total : 0;

  return {
    atoms: kept,
    dropped: dropped,
    truncated: truncated,
    dropRate: dropRate,
    ok: kept.length > 0
  };
}

// ----------------------------------------------------------------- dossier

function normalizeEvidenceIds(value) {
  var out = [];
  list(value).forEach(function (id) {
    var value2 = text(id);
    if (value2 && out.indexOf(value2) < 0) out.push(value2);
  });
  return out.slice(0, 12);
}

function normalizeMechanism(raw) {
  if (!raw || typeof raw !== "object") return null;
  var summary = text(raw.summary);
  var steps = [];
  list(raw.steps).forEach(function (step) {
    if (typeof step === "string") {
      var body = text(step);
      if (body) steps.push({ text: body, evidenceIds: [] });
      return;
    }
    if (!step || typeof step !== "object") return;
    var body = text(step.text) || text(step.description) || text(step.content);
    if (!body) return;
    steps.push({ text: body, evidenceIds: normalizeEvidenceIds(step.evidenceIds || step.evidence) });
  });
  var conditions = list(raw.conditions).map(function (item) { return text(item); }).filter(Boolean).slice(0, 6);
  if (!summary && !steps.length && !conditions.length) return null;
  return { summary: summary, steps: steps, conditions: conditions };
}

function normalizeWorkedExample(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    var body = text(raw);
    return body ? { code: body, output: "", note: "", language: "" } : null;
  }
  if (typeof raw !== "object") return null;
  var code = text(raw.code) || text(raw.snippet) || text(raw.text) || text(raw.example);
  if (!code) return null;
  return {
    code: code,
    output: text(raw.output),
    note: text(raw.note) || text(raw.explanation),
    language: text(raw.language)
  };
}

function normalizeContrast(raw) {
  var out = [];
  list(raw).forEach(function (item) {
    if (typeof item === "string") {
      var body = text(item);
      if (body) out.push({ withConcept: "", boundary: body, similarity: "", evidenceIds: [] });
      return;
    }
    if (!item || typeof item !== "object") return;
    var withConcept = text(item.withConcept) || text(item.with) || text(item.a) || text(item.other) || text(item.concept);
    var boundary = text(item.boundary) || text(item.distinction) || text(item.difference) || text(item.b);
    var similarity = text(item.similarity) || text(item.same) || text(item.shared);
    if (!withConcept && !boundary) return;
    out.push({
      withConcept: withConcept,
      boundary: boundary,
      similarity: similarity,
      evidenceIds: normalizeEvidenceIds(item.evidenceIds || item.evidence)
    });
  });
  return out.slice(0, 6);
}

function normalizeMisconception(raw) {
  if (!raw) return null;
  if (typeof raw === "string") {
    var body = text(raw);
    return body ? { learnerBelief: body, correction: "", evidenceIds: [] } : null;
  }
  if (typeof raw !== "object") return null;
  var belief = text(raw.learnerBelief) || text(raw.belief) || text(raw.quote) || text(raw.learnerVoice);
  var correction = text(raw.correction) || text(raw.actual) || text(raw.truth);
  if (!belief && !correction) return null;
  return {
    learnerBelief: belief,
    correction: correction,
    evidenceIds: normalizeEvidenceIds(raw.evidenceIds || raw.evidence)
  };
}

function normalizeLearnerVoice(raw) {
  var out = [];
  list(raw).forEach(function (item) {
    if (typeof item === "string") {
      var body = text(item);
      if (body) out.push({ quote: body, messageId: "", note: "" });
      return;
    }
    if (!item || typeof item !== "object") return;
    var quote = text(item.quote) || text(item.content) || text(item.text);
    if (!quote) return;
    out.push({
      quote: quote,
      messageId: text(item.messageId) || text(item.messageIndex && String(item.messageIndex)),
      note: text(item.note) || text(item.significance) || text(item.explanation)
    });
  });
  return out.slice(0, 5);
}

function normalizeTextbookAnchor(raw) {
  if (!raw) return null;
  if (typeof raw === "string") {
    var body = text(raw);
    return body ? { page: null, original: "", translation: "", quote: body } : null;
  }
  if (typeof raw !== "object") return null;
  var original = text(raw.original) || text(raw.source) || text(raw.quote) || text(raw.text);
  var translation = text(raw.translation) || text(raw.target);
  var page = raw.page === null || raw.page === undefined || raw.page === "" ? null : Math.round(num(raw.page, 0));
  if (!original && !translation) return null;
  return {
    page: page,
    original: original,
    translation: translation,
    quote: original
  };
}

function normalizeChecks(raw) {
  var out = [];
  list(raw).forEach(function (item) {
    if (typeof item === "string") {
      var body = text(item);
      if (body) out.push({ prompt: body, answer: "", rubric: "", difficulty: 2 });
      return;
    }
    if (!item || typeof item !== "object") return;
    var prompt = text(item.prompt) || text(item.question) || text(item.text);
    if (!prompt) return;
    out.push({
      prompt: prompt,
      answer: text(item.answer) || text(item.expectedAnswer),
      rubric: text(item.rubric),
      difficulty: Math.round(clamp(item.difficulty, 1, 3))
    });
  });
  return out.slice(0, 4);
}

function normalizeSources(raw) {
  var out = [];
  list(raw).forEach(function (item) {
    if (typeof item === "string") {
      var body = text(item);
      if (body) out.push({ messageId: "", quote: body });
      return;
    }
    if (!item || typeof item !== "object") return;
    var quote = text(item.quote) || text(item.content) || text(item.text);
    if (!quote) return;
    out.push({
      messageId: text(item.messageId) || (item.messageIndex !== undefined ? String(item.messageIndex) : ""),
      quote: quote,
      note: text(item.note)
    });
  });
  return out.slice(0, 12);
}

function normalizeDossier(raw) {
  if (!raw || typeof raw !== "object") return null;
  var source = raw.dossier || raw;

  var conceptId = text(source.conceptId);
  var title = text(source.title);
  if (!title) title = conceptId;
  if (!conceptId || !title) return null;

  var dossier = {
    conceptId: conceptId,
    title: title,
    aliases: list(source.aliases).map(function (alias) { return text(alias); }).filter(Boolean).slice(0, 6),
    oneLine: text(source.oneLine),
    why: text(source.why),
    mechanism: normalizeMechanism(source.mechanism),
    workedExample: normalizeWorkedExample(source.workedExample),
    contrast: normalizeContrast(source.contrast),
    misconception: normalizeMisconception(source.misconception),
    learnerVoice: normalizeLearnerVoice(source.learnerVoice),
    textbookAnchor: normalizeTextbookAnchor(source.textbookAnchor),
    checks: normalizeChecks(source.checks),
    sources: normalizeSources(source.sources),
    gaps: list(source.gaps).map(function (gap) {
      if (typeof gap === "string") return gap;
      if (gap && typeof gap === "object") {
        var slot = text(gap.slot) || text(gap.field);
        var reason = text(gap.reason);
        if (!slot) return "";
        return reason ? slot + ": " + reason : slot;
      }
      return "";
    }).filter(Boolean).slice(0, 8),
    confidence: clamp(source.confidence === undefined ? 0.6 : num(source.confidence, 0.6), 0, 1),
    status: text(source.status) || "complete"
  };

  if (!dossier.oneLine && !dossier.why && !dossier.mechanism && !dossier.sources.length) return null;
  return dossier;
}

// §3.2 minimum combination for a *core* dossier.
function coreSlotState(dossier) {
  var hasMechanism = !!(dossier.mechanism && (dossier.mechanism.steps.length >= 1 || dossier.mechanism.summary));
  var hasExample = !!dossier.workedExample;
  var hasContrast = !!(dossier.contrast && dossier.contrast.length);
  var hasMisconception = !!dossier.misconception;
  var checks = {
    oneLine: !!dossier.oneLine,
    why: !!dossier.why,
    mechanism: hasMechanism,
    workedExample: hasExample,
    contrast: hasContrast,
    misconception: hasMisconception,
    checks: !!(dossier.checks && dossier.checks.length),
    sources: !!(dossier.sources && dossier.sources.length)
  };
  var complete = checks.oneLine && checks.why
    && (checks.mechanism || checks.workedExample)
    && (checks.workedExample || checks.contrast || checks.misconception)
    && checks.checks && checks.sources;
  return { checks: checks, complete: complete };
}

// Which slots are declared missing but still carry content, and which carry
// content but are not declared missing.  §5.2 G9 (gap honesty).
function gapHonesty(dossier) {
  var declared = gapSlots(dossier.gaps);
  var state = coreSlotState(dossier);
  var empty = [];
  var undeclared = [];
  DOSSIER_SLOTS.forEach(function (slot) {
    if (slot === "learnerVoice" || slot === "textbookAnchor") return;
    var filled = state.checks[slot];
    if (!filled && declared.indexOf(slot) < 0) empty.push(slot);
    if (filled && declared.indexOf(slot) >= 0 && slot !== "gaps") undeclared.push(slot);
  });
  return { declared: declared, empty: empty, undeclared: undeclared };
}

function validateDossier(dossier) {
  var problems = [];
  if (!dossier) return { ok: false, errors: ["dossier is missing"] };
  if (!dossier.conceptId) problems.push("conceptId is missing");
  if (!dossier.title) problems.push("title is missing");
  if (!dossier.oneLine) problems.push("oneLine is missing");
  if (!dossier.checks || !dossier.checks.length) problems.push("checks is empty");
  if (!dossier.sources || !dossier.sources.length) problems.push("sources is empty");
  return { ok: problems.length === 0, errors: problems };
}

// The prose of a dossier: what the learner reads.  Used for length gates and
// for the legacy projection.
function dossierBodyText(dossier) {
  if (!dossier) return "";
  var parts = [];
  if (dossier.oneLine) parts.push(dossier.oneLine);
  if (dossier.why) parts.push(dossier.why);
  if (dossier.mechanism) {
    if (dossier.mechanism.summary) parts.push(dossier.mechanism.summary);
    dossier.mechanism.steps.forEach(function (step, index) {
      parts.push((index + 1) + ". " + step.text);
    });
    dossier.mechanism.conditions.forEach(function (condition) {
      parts.push("条件：" + condition);
    });
  }
  if (dossier.workedExample) {
    if (dossier.workedExample.code) parts.push(dossier.workedExample.code);
    if (dossier.workedExample.output) parts.push(dossier.workedExample.output);
    if (dossier.workedExample.note) parts.push(dossier.workedExample.note);
  }
  dossier.contrast.forEach(function (item) {
    parts.push((item.withConcept ? "与 " + item.withConcept + "：" : "") + item.boundary + (item.similarity ? "（相同点：" + item.similarity + "）" : ""));
  });
  if (dossier.misconception) {
    parts.push("学习者原以为：" + dossier.misconception.learnerBelief + (dossier.misconception.correction ? "；实际：" + dossier.misconception.correction : ""));
  }
  dossier.learnerVoice.forEach(function (item) {
    parts.push("学习者原话：" + item.quote);
  });
  if (dossier.textbookAnchor) {
    parts.push("教材第 " + (dossier.textbookAnchor.page === null ? "?" : dossier.textbookAnchor.page) + " 页：" + dossier.textbookAnchor.original);
  }
  dossier.checks.forEach(function (check) {
    parts.push("自测：" + check.prompt + (check.answer ? "（答案：" + check.answer + "）" : ""));
  });
  return parts.filter(Boolean).join("\n");
}

// -------------------------------------------------------------- review item

function normalizeReviewItem(raw, index, conceptId) {
  if (!raw || typeof raw !== "object") return null;
  var prompt = text(raw.prompt) || text(raw.question);
  if (!prompt) return null;
  var type = text(raw.type).toLowerCase();
  if (!REVIEW_TYPE_SET[type]) type = "recall";
  var id = text(raw.itemId) || ("rv_" + (conceptId || "concept") + "_" + String(index + 1).padStart(2, "0"));
  return {
    itemId: id,
    conceptId: text(raw.conceptId) || conceptId || "",
    type: type,
    prompt: prompt,
    answer: text(raw.answer) || text(raw.expectedAnswer),
    rubric: text(raw.rubric),
    difficulty: Math.round(clamp(raw.difficulty, 1, 3)),
    sourceMessageIds: list(raw.sourceMessageIds)
      .map(function (id2) { return text(id2); })
      .filter(Boolean)
      .slice(0, 8)
  };
}

// -------------------------------------------------------------------- plan

function normalizePlanItem(raw, kind) {
  if (!raw || typeof raw !== "object") return null;
  var title = text(raw.title) || text(raw.name);
  var conceptId = text(raw.conceptId);
  if (!conceptId && kind === "core") conceptId = text(raw.id);
  if (!title && !conceptId) return null;
  var item = {
    conceptId: conceptId || ("prov:" + slug(title || conceptId)),
    title: title || conceptId,
    aliases: list(raw.aliases).map(function (alias) { return text(alias); }).filter(Boolean).slice(0, 6),
    salience: clamp(raw.salience, 0, 1),
    atomIds: list(raw.atomIds).map(function (id) { return text(id); }).filter(Boolean).slice(0, 60),
    reason: text(raw.reason),
    prerequisites: list(raw.prerequisites).map(function (id) { return text(id); }).filter(Boolean).slice(0, 8),
    oneLine: text(raw.oneLine)
  };
  return item;
}

function slug(value) {
  var base = String(value == null ? "" : value).trim().toLowerCase();
  var out = base.replace(/[\s\u3000]+/g, "-").replace(/[^\w\u4e00-\u9fff-]/g, "");
  out = out.replace(/-+/g, "-").replace(/^-|-$/g, "");
  return out || "concept";
}

function normalizePlan(raw) {
  var source = raw && typeof raw === "object" ? raw : {};
  var core = list(source.core).map(function (item) { return normalizePlanItem(item, "core"); }).filter(Boolean);
  var supporting = list(source.supporting).map(function (item) { return normalizePlanItem(item, "supporting"); }).filter(Boolean);
  var deferred = list(source.deferred).map(function (item) { return normalizePlanItem(item, "deferred"); }).filter(Boolean);
  var merges = list(source.merges).map(function (merge) {
    if (!merge || typeof merge !== "object") return null;
    var from = list(merge.from).map(function (id) { return text(id); }).filter(Boolean);
    if (!from.length) return null;
    return { from: from, to: text(merge.to), reason: text(merge.reason) };
  }).filter(Boolean);
  return { core: core, supporting: supporting, deferred: deferred, merges: merges };
}

// ------------------------------------------------------------------ the hub

var HUB_KINDS = { contrast: true, extends: true, foundation: true, related: true };

function normalizeConceptHub(raw) {
  if (!raw || typeof raw !== "object") return null;
  var centerId = text(raw.centerId);
  if (!centerId) return null;
  var branches = list(raw.branches).map(function (entry) {
    if (!entry || typeof entry !== "object") return null;
    var conceptId = text(entry.conceptId);
    if (!conceptId) return null;
    var kind = text(entry.kind).toLowerCase();
    if (!HUB_KINDS[kind]) kind = "related";
    return { conceptId: conceptId, kind: kind, relation: text(entry.relation) };
  }).filter(Boolean).slice(0, 24);
  return { centerId: centerId, branches: branches };
}

// ------------------------------------------------------------- lesson blocks

var TRAJECTORY_PHASES = { start: true, stuck: true, land: true, extend: true };
var INSIGHT_SOURCES = { learner: true, correction: true, tutor: true };

function normalizeKeyPoints(raw) {
  var out = [];
  list(raw).forEach(function (entry) {
    if (typeof entry === "string") {
      var body = text(entry);
      if (body) out.push({ text: body, conceptId: "" });
      return;
    }
    if (!entry || typeof entry !== "object") return;
    var value = text(entry.text) || text(entry.point) || text(entry.content);
    if (!value) return;
    out.push({ text: value, conceptId: text(entry.conceptId) });
  });
  return out.slice(0, 8);
}

function normalizeTrajectory(raw) {
  var out = [];
  list(raw).forEach(function (entry) {
    if (!entry || typeof entry !== "object") return;
    var body = text(entry.text) || text(entry.content);
    if (!body) return;
    var phase = text(entry.phase).toLowerCase();
    if (!TRAJECTORY_PHASES[phase]) phase = "extend";
    out.push({
      phase: phase,
      title: text(entry.title),
      text: body,
      messageIds: list(entry.messageIds).map(function (id) { return text(id); }).filter(Boolean).slice(0, 3)
    });
  });
  return out.slice(0, 8);
}

function normalizeInsights(raw) {
  var out = [];
  list(raw).forEach(function (entry) {
    if (typeof entry === "string") {
      var body = text(entry);
      if (body) out.push({ text: body, source: "tutor", messageId: "", conceptId: "" });
      return;
    }
    if (!entry || typeof entry !== "object") return;
    var value = text(entry.text) || text(entry.insight) || text(entry.content);
    if (!value) return;
    var source = text(entry.source).toLowerCase();
    if (!INSIGHT_SOURCES[source]) source = "tutor";
    out.push({
      text: value,
      source: source,
      messageId: text(entry.messageId),
      conceptId: text(entry.conceptId)
    });
  });
  return out.slice(0, 8);
}

// -------------------------------------------------------------------- note

function normalizeNote(raw) {
  var source = raw && typeof raw === "object" ? raw : {};
  var lesson = source.lesson && typeof source.lesson === "object" ? source.lesson : {};

  var concepts = list(source.concepts).map(function (item) { return normalizeDossier(item); }).filter(Boolean);
  var supporting = list(source.supporting).map(function (item) {
    if (!item || typeof item !== "object") return null;
    var title = text(item.title) || text(item.name);
    if (!title) return null;
    return {
      title: title,
      oneLine: text(item.oneLine) || text(item.definition),
      atomIds: list(item.atomIds).map(function (id) { return text(id); }).filter(Boolean),
      // "deferred" marks the entries the aligner parked: they are part of
      // the coverage story, rendered one notch quieter than the rest.
      tier: text(item.tier)
    };
  }).filter(Boolean);

  var openQuestions = list(source.openQuestions).map(function (item) {
    if (typeof item === "string") {
      var body = text(item);
      return body ? { question: body, reason: "", messageId: "", conceptId: "" } : null;
    }
    if (!item || typeof item !== "object") return null;
    var question = text(item.question) || text(item.content) || text(item.text);
    if (!question) return null;
    return {
      question: question,
      reason: text(item.reason) || text(item.why),
      messageId: text(item.messageId),
      conceptId: text(item.conceptId)
    };
  }).filter(Boolean).slice(0, 6);

  var profile = source.learnerProfile && typeof source.learnerProfile === "object" ? source.learnerProfile : {};
  var review = source.review && typeof source.review === "object" ? source.review : {};

  var note = {
    schemaVersion: SCHEMA_VERSION,
    conversationId: text(source.conversationId),
    textbook: {
      id: text(source.textbook && source.textbook.id),
      title: text(source.textbook && source.textbook.title)
    },
    lesson: {
      title: text(lesson.title),
      oneLine: text(lesson.oneLine) || text(lesson.tldr),
      narrative: text(lesson.narrative),
      mentalModel: list(lesson.mentalModel).map(function (entry) {
        if (!entry || typeof entry !== "object") return null;
        var conceptId = text(entry.conceptId);
        var relation = text(entry.relation) || text(entry.description);
        if (!conceptId && !relation) return null;
        return { conceptId: conceptId, relation: relation };
      }).filter(Boolean).slice(0, 24),
      conceptHub: normalizeConceptHub(lesson.conceptHub),
      keyPoints: normalizeKeyPoints(lesson.keyPoints),
      trajectory: normalizeTrajectory(lesson.trajectory),
      insights: normalizeInsights(lesson.insights),
      durationMin: Math.round(num(lesson.durationMin, 0)),
      teachingTurns: Math.round(num(lesson.teachingTurns, 0))
    },
    concepts: concepts,
    supporting: supporting,
    openQuestions: openQuestions,
    learnerProfile: {
      strengths: list(profile.strengths).map(function (item) { return text(item); }).filter(Boolean).slice(0, 8),
      misconceptions: list(profile.misconceptions).map(function (item) {
        if (typeof item === "string") return { belief: text(item), corrected: false };
        if (!item || typeof item !== "object") return null;
        var belief = text(item.belief) || text(item.learnerBelief) || text(item.content);
        if (!belief) return null;
        return {
          belief: belief,
          corrected: !!(item.corrected === true || item.corrected === "true"),
          conceptId: text(item.conceptId)
        };
      }).filter(Boolean).slice(0, 8),
      nextSteps: list(profile.nextSteps).map(function (item) { return text(item); }).filter(Boolean).slice(0, 6)
    },
    review: {
      items: list(review.items).map(function (item, index) {
        return normalizeReviewItem(item, index, text(item && item.conceptId));
      }).filter(Boolean).slice(0, 40),
      schedule: list(review.schedule).map(function (item) {
        if (!item || typeof item !== "object") return null;
        var itemId = text(item.itemId);
        if (!itemId) return null;
        return {
          itemId: itemId,
          dueAt: Math.round(num(item.dueAt, 0)),
          intervalDays: Math.round(num(item.intervalDays, 1)),
          stage: Math.round(num(item.stage, 0)),
          rating: Math.round(num(item.rating, 0))
        };
      }).filter(Boolean).slice(0, 40)
    },
    gaps: list(source.gaps).map(function (gap) {
      if (typeof gap === "string") return gap;
      if (gap && typeof gap === "object") {
        var slot = text(gap.slot) || text(gap.conceptId) || text(gap.field);
        var reason = text(gap.reason);
        if (!slot) return "";
        return reason ? slot + ": " + reason : slot;
      }
      return "";
    }).filter(Boolean).slice(0, 40),
    quality: source.quality && typeof source.quality === "object" ? source.quality : {},
    provenance: {
      sourceHash: text(source.provenance && source.provenance.sourceHash),
      messageCount: Math.round(num(source.provenance && source.provenance.messageCount, 0)),
      generatedAt: Math.round(num(source.provenance && source.provenance.generatedAt, 0)),
      promptVersion: text(source.provenance && source.provenance.promptVersion),
      model: text(source.provenance && source.provenance.model)
    }
  };

  return note;
}

module.exports = {
  SCHEMA_VERSION: SCHEMA_VERSION,
  ATOM_TYPES: ATOM_TYPES,
  SPEAKERS: SPEAKERS,
  REVIEW_TYPES: REVIEW_TYPES,
  DOSSIER_SLOTS: DOSSIER_SLOTS,
  BANNED_FILLER: BANNED_FILLER,
  MAX_ATOMS_PER_CHUNK: MAX_ATOMS_PER_CHUNK,
  MAX_QUOTE_CHARS: MAX_QUOTE_CHARS,
  MAX_DOSSIER_BODY_CHARS: MAX_DOSSIER_BODY_CHARS,
  MIN_DOSSIER_BODY_CHARS: MIN_DOSSIER_BODY_CHARS,
  parseJsonLoose: v3.parseJsonLoose,
  normalizeMarkdown: v3.normalizeMarkdown,
  mapStrings: v3.mapStrings,
  text: text,
  num: num,
  clamp: clamp,
  list: list,
  slug: slug,
  normalizeWhitespace: normalizeWhitespace,
  quoteMatches: quoteMatches,
  hasBannedFiller: hasBannedFiller,
  parseGap: parseGap,
  gapSlots: gapSlots,
  normalizeAtom: normalizeAtom,
  validateAtoms: validateAtoms,
  normalizeDossier: normalizeDossier,
  coreSlotState: coreSlotState,
  gapHonesty: gapHonesty,
  validateDossier: validateDossier,
  dossierBodyText: dossierBodyText,
  normalizeReviewItem: normalizeReviewItem,
  normalizePlan: normalizePlan,
  normalizePlanItem: normalizePlanItem,
  normalizeConceptHub: normalizeConceptHub,
  normalizeKeyPoints: normalizeKeyPoints,
  normalizeTrajectory: normalizeTrajectory,
  normalizeInsights: normalizeInsights,
  normalizeNote: normalizeNote
};
