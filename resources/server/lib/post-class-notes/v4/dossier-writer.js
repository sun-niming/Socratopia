"use strict";

// Post-class notes 2.0 — stage 3: per-concept dossier synthesis.
//
// This is the call that replaces v3's single global reduce.  One concept,
// one call, one concept's evidence — so the model is never under the pressure
// of covering 54 topics at once, and it can spend its whole budget on the
// eight slots of a single dossier.
//
// The writer is also where the model is caught lying: quotes are checked
// against the messages they cite, and a `workedExample` whose code never
// appeared in the classroom is deleted rather than shipped.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.5, §7.12.

var prompts = require("./prompts.js");
var schema = require("./schema.js");

var THIN_ATOM_THRESHOLD = 3;
var THIN_RICH_CHARS = 240;
var THIN_GAPS = ["why", "mechanism", "workedExample", "checks"];
var THIN_CONFIDENCE = 0.4;

function isThinEvidence(selected, hasTextbookCard) {
  if (hasTextbookCard) return false;
  var list = Array.isArray(selected) ? selected : [];
  if (list.length >= THIN_ATOM_THRESHOLD) return false;
  if (list.length >= 2) {
    var totalChars = list.reduce(function (sum, atom) {
      return sum + normalizeWhitespace((atom && atom.quote) || "").length;
    }, 0);
    if (totalChars >= THIN_RICH_CHARS) return false;
  }
  return true;
}

function buildThinDossier(concept, selected, ctx) {
  var table = (ctx && ctx.messageById) || {};
  var sources = [];
  var bestQuote = "";
  (selected || []).forEach(function (atom) {
    var q = text(atom && atom.quote);
    if (!q) return;
    if (!bestQuote || q.length > bestQuote.length) bestQuote = q;
    var msg = table[atom.messageId];
    if (msg && schema.quoteMatches(q, msg.text)) {
      sources.push({ messageId: atom.messageId, quote: q });
    }
  });
  var oneLine = bestQuote ? (bestQuote.length > 120 ? bestQuote.slice(0, 118) + "…" : bestQuote) : text(concept.title);
  var dossier = {
    conceptId: text(concept.conceptId) || ("prov:" + schema.slug(concept.title)),
    title: text(concept.title),
    aliases: (concept.aliases || []).slice(),
    oneLine: oneLine,
    why: "",
    mechanism: null,
    workedExample: null,
    contrast: [],
    misconception: null,
    learnerVoice: [],
    textbookAnchor: null,
    checks: [],
    sources: sources,
    gaps: THIN_GAPS.slice(),
    confidence: THIN_CONFIDENCE,
    status: "thin"
  };
  declareMissingSlots(dossier);
  return dossier;
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeWhitespace(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

// §4.5: a code example must be code that really appeared in the classroom.
function codeIsSupported(code, corpus) {
  var lines = String(code || "")
    .split("\n")
    .map(function (line) { return line.trim(); })
    .filter(function (line) { return line.length >= 3; });
  if (!lines.length) return false;
  var haystack = normalizeWhitespace(corpus);
  var hits = 0;
  lines.forEach(function (line) {
    if (haystack.indexOf(normalizeWhitespace(line)) >= 0) hits += 1;
  });
  return hits / lines.length >= 0.6;
}

function classroomCorpus(ctx) {
  var parts = [];
  var table = (ctx && ctx.messageById) || {};
  Object.keys(table).forEach(function (id) {
    parts.push(table[id].text || "");
  });
  ((ctx && ctx.textbookCards) || []).forEach(function (card) {
    if (card && card.summary) parts.push(card.summary);
  });
  return parts.join("\n");
}

// §5.2 G4: every quote a dossier shows has to be a substring of the message
// it points at.
function verifyCitations(dossier, ctx) {
  var problems = [];
  var table = (ctx && ctx.messageById) || {};

  function checkQuote(quote, messageId, label) {
    var value = text(quote);
    if (!value) {
      problems.push(label + ": quote is empty");
      return;
    }
    var message = table[messageId];
    if (!message) {
      problems.push(label + ": unknown messageId " + messageId);
      return;
    }
    if (!schema.quoteMatches(value, message.text)) {
      problems.push(label + ": quote is not a verbatim substring of " + messageId);
    }
  }

  (dossier.learnerVoice || []).forEach(function (item, index) {
    if (!item.messageId) {
      problems.push("learnerVoice[" + index + "]: messageId is missing");
      return;
    }
    checkQuote(item.quote, item.messageId, "learnerVoice[" + index + "]");
  });

  if (dossier.textbookAnchor && dossier.textbookAnchor.original) {
    if (!dossier.textbookAnchor.page) {
      problems.push("textbookAnchor: page is missing");
    }
    var anchorText = dossier.textbookAnchor.original;
    if (!/[\u4e00-\u9fff]/.test(anchorText)) {
      // A non-Chinese original still has to exist somewhere in the classroom
      // corpus — a textbook quote is not free text.
      var corpus = normalizeWhitespace(classroomCorpus(ctx));
      if (corpus.indexOf(normalizeWhitespace(anchorText)) < 0) {
        problems.push("textbookAnchor: original text does not appear in the lesson");
      }
    }
  }

  (dossier.sources || []).forEach(function (item, index) {
    if (!item.messageId) {
      problems.push("sources[" + index + "]: messageId is missing");
      return;
    }
    checkQuote(item.quote, item.messageId, "sources[" + index + "]");
  });

  return problems;
}

// §4.5: a concept whose dossier cannot be repaired is not dropped from the
// note.  It is published as a stub: the concept is named, every slot is
// declared missing, and the UI shows it as 待补充.  Dropping it would make
// the note silently shorter than the plan promised.
function stubDossier(concept, problems) {
  var reason = problems && problems.length ? problems[0] : "证据不足";
  return {
    conceptId: text(concept.conceptId) || ("prov:" + schema.slug(concept.title)),
    title: text(concept.title),
    aliases: (concept.aliases || []).slice(),
    oneLine: text(concept.title),
    why: "",
    mechanism: null,
    workedExample: null,
    contrast: [],
    misconception: null,
    learnerVoice: [],
    textbookAnchor: null,
    checks: [],
    sources: [],
    gaps: [
      "why：这一节的证据没能写进笔记（" + reason + "）",
      "mechanism：这一节的证据没能写进笔记",
      "workedExample：这一节的证据没能写进笔记",
      "checks：这一节的证据没能写进笔记",
      "sources：这一节的证据没能写进笔记"
    ],
    confidence: 0.1,
    status: "stub"
  };
}

// §5.2 G4: a quote that is not verbatim is not a quote.  It is removed and
// declared as a gap -- never shipped as if it were the learner's words.
function sanitizeDossier(dossier, ctx) {
  var table = (ctx && ctx.messageById) || {};
  var notes = [];

  function keepVerbatim(list, label) {
    var kept = [];
    (list || []).forEach(function (item) {
      var quote = text(item && item.quote);
      var message = table[item && item.messageId];
      if (!quote) {
        notes.push(label + "：引文为空，已删除");
        return;
      }
      if (!message) {
        notes.push(label + "：messageId " + item.messageId + " 不存在，已删除");
        return;
      }
      if (!schema.quoteMatches(quote, message.text)) {
        notes.push(label + "：引文不是原消息的逐字子串，已删除");
        return;
      }
      kept.push(item);
    });
    return kept;
  }

  dossier.learnerVoice = keepVerbatim(dossier.learnerVoice, "learnerVoice");
  dossier.sources = keepVerbatim(dossier.sources, "sources");

  if (dossier.misconception) {
    var belief = text(dossier.misconception.learnerBelief);
    var beliefMessage = table[dossier.misconception.messageId];
    if (belief && beliefMessage && !schema.quoteMatches(belief, beliefMessage.text)) {
      notes.push("misconception：学习者原话不是逐字引文，已删除");
      dossier.misconception = null;
    }
  }

  notes.forEach(function (note) {
    var slot = note.split("：")[0];
    if (schema.gapSlots(dossier.gaps).indexOf(slot) < 0) dossier.gaps.push(note);
  });
  return notes;
}

// §5.2 G9: an empty slot has to be declared.  The model writes its gaps in
// free prose ("缺少可据课堂证据说明的相邻概念对比"), so the writer rewrites
// the list into the canonical `slot: reason` form the gate can read.
function declareMissingSlots(dossier) {
  var state = schema.coreSlotState(dossier);
  var declared = schema.gapSlots(dossier.gaps);
  schema.DOSSIER_SLOTS.forEach(function (slot) {
    if (slot === "learnerVoice" || slot === "textbookAnchor") return;
    if (state.checks[slot]) return;
    if (declared.indexOf(slot) >= 0) return;
    dossier.gaps.push(slot + "：课堂证据不足，未能写出");
    declared.push(slot);
  });
  return dossier;
}

// Mechanism steps must point at atoms that exist.
function verifyEvidenceIds(dossier, atomIds) {
  var problems = [];
  var known = {};
  (atomIds || []).forEach(function (id) { known[id] = true; });
  var steps = (dossier.mechanism && dossier.mechanism.steps) || [];
  steps.forEach(function (step, index) {
    step.evidenceIds = (step.evidenceIds || []).filter(function (id) {
      if (known[id]) return true;
      problems.push("mechanism.steps[" + index + "]: unknown evidenceId " + id);
      return false;
    });
  });
  return problems;
}

// The thin-dossier rule (§4.5): too little evidence means one line and an
// honest list of gaps, never an invented dossier.
function applyThinRule(dossier, atomCount, hasTextbookCard) {
  if (atomCount >= THIN_ATOM_THRESHOLD || hasTextbookCard) return dossier;
  var gaps = THIN_GAPS.slice();
  (dossier.gaps || []).forEach(function (gap) {
    var slot = schema.parseGap(gap);
    if (slot && slot.slot && gaps.indexOf(slot.slot) < 0) gaps.push(slot.slot);
  });
  dossier.oneLine = dossier.oneLine || "";
  dossier.why = "";
  dossier.mechanism = null;
  dossier.workedExample = null;
  dossier.contrast = [];
  dossier.misconception = null;
  dossier.learnerVoice = [];
  dossier.textbookAnchor = null;
  dossier.checks = [];
  dossier.gaps = gaps;
  dossier.confidence = THIN_CONFIDENCE;
  dossier.status = "thin";
  return dossier;
}

// Builds the atom slice the model is allowed to use.
function atomsFor(concept, atoms) {
  var wanted = {};
  (concept.atomIds || []).forEach(function (id) { wanted[id] = true; });
  var matched = (atoms || []).filter(function (atom) { return wanted[atom.atomId]; });
  if (matched.length) return matched;
  // A concept without atom ids still needs its evidence: fall back to the
  // atoms whose hints mention the concept.
  var hint = text(concept.title).toLowerCase();
  var id = text(concept.conceptId).toLowerCase();
  return (atoms || []).filter(function (atom) {
    var hints = (atom.conceptHints || []).map(function (value) { return String(value).toLowerCase(); });
    return hints.some(function (value) {
      return (hint && value.indexOf(hint) >= 0) || (id && value.indexOf(id) >= 0);
    });
  });
}

function peersFor(concept, plan, dossiers, limit) {
  var peers = [];
  var core = (plan && plan.core) || [];
  core.forEach(function (item) {
    if (item.conceptId === concept.conceptId) return;
    if (peers.length >= (limit || 5)) return;
    peers.push({ conceptId: item.conceptId, title: item.title });
  });
  return peers;
}

// §4.5 `dossier-writer.writeDossier(concept, atoms, ctx)`.
async function writeDossier(concept, atoms, ctx) {
  var context = ctx || {};
  var language = context.language || "chinese";
  var limits = context.limits || {};
  var selected = atomsFor(concept, atoms);
  var atomIds = selected.map(function (atom) { return atom.atomId; });

  var textbookCard = null;
  ((context.textbookCards) || []).forEach(function (card) {
    if (textbookCard) return;
    if (card.conceptId && concept.conceptId && card.conceptId === concept.conceptId) textbookCard = card;
  });
  if (!textbookCard) {
    ((context.textbookCards) || []).forEach(function (card) {
      if (textbookCard) return;
      var title = String(card.title || "").toLowerCase();
      if (title && title === String(concept.title || "").toLowerCase()) textbookCard = card;
    });
  }

  // v4.9: short-circuit genuinely thin concepts BEFORE spending a full
  // dossier + repair LLM call only to wipe the output afterwards.
  if (isThinEvidence(selected, !!textbookCard)) {
    var thinPre = buildThinDossier(concept, selected, context);
    return {
      ok: true,
      partial: false,
      conceptId: thinPre.conceptId,
      title: thinPre.title,
      dossier: thinPre,
      problems: [],
      slotState: schema.coreSlotState(thinPre),
      gapHonesty: schema.gapHonesty(thinPre),
      atomCount: selected.length,
      repaired: false
    };
  }

  var request = {
    stage: "dossier",
    systemPrompt: prompts.systemFor("dossier", language),
    userContent: prompts.dossierUserContent({
      language: language,
      conceptId: concept.conceptId,
      title: concept.title,
      aliases: concept.aliases,
      prerequisites: concept.prerequisites,
      reason: concept.reason,
      atoms: selected,
      peers: (context.peers || []).slice(0, 5),
      textbookCard: textbookCard
    }),
    maxTokens: limits.dossierMaxTokens || 1800,
    timeoutMs: limits.dossierTimeoutMs || 120000
  };

  var attempt = await context.requestJson(request);
  var raw = attempt && attempt.ok ? JSON.stringify(attempt.value) : (attempt && attempt.raw) || "";
  var dossier = attempt && attempt.ok ? schema.normalizeDossier(attempt.value) : null;

  var problems = [];
  if (!dossier) {
    problems.push("the model did not return a usable dossier");
  } else {
    problems = problems.concat(verifyEvidenceIds(dossier, atomIds));
    problems = problems.concat(verifyCitations(dossier, context));
    var validity = schema.validateDossier(dossier);
    if (!validity.ok) problems = problems.concat(validity.errors);
  }

  // §4.5: exactly one targeted repair for this concept — never a global
  // re-run, never a second opinion on another concept.
  if (problems.length && context.requestJson) {
    var repair = await context.requestJson({
      stage: "repair",
      systemPrompt: prompts.systemFor("repair", language),
      userContent: prompts.repairUserContent({
        atoms: selected,
        problems: problems,
        raw: raw
      }),
      maxTokens: limits.dossierMaxTokens || 1800,
      timeoutMs: limits.dossierTimeoutMs || 120000
    });
    if (repair && repair.ok) {
      var repaired = schema.normalizeDossier(repair.value);
      if (repaired) {
        var repairedProblems = [];
        repairedProblems = repairedProblems.concat(verifyEvidenceIds(repaired, atomIds));
        repairedProblems = repairedProblems.concat(verifyCitations(repaired, context));
        var repairedValidity = schema.validateDossier(repaired);
        if (!repairedValidity.ok) repairedProblems = repairedProblems.concat(repairedValidity.errors);
        if (repairedProblems.length < problems.length) {
          dossier = repaired;
          problems = repairedProblems;
        }
      }
    }
  }

  // The identity is ours, not the model's.  §4.3 picks the core set before
  // any dossier is written, so a model that renames the concept (it may
  // well have a better name for it) must not break the join between the
  // plan, the checkpoint file and the published note.
  if (dossier) {
    dossier.conceptId = text(concept.conceptId) || dossier.conceptId;
    dossier.title = text(concept.title) || dossier.title;
  }

  if (!dossier) {
    // The concept still gets a row in the note: an honest, empty one that
    // says so.  §4.5 wants "保留 oneLine + gap，UI 显示待补充", not a
    // silently shorter note.
    var stub = stubDossier(concept, problems);
    declareMissingSlots(stub);
    return {
      ok: true,
      partial: true,
      conceptId: stub.conceptId,
      title: stub.title,
      dossier: stub,
      problems: problems.length ? problems : ["no dossier"],
      slotState: schema.coreSlotState(stub),
      gapHonesty: schema.gapHonesty(stub),
      atomCount: selected.length,
      repaired: false
    };
  }

  // §4.5: a code example that never appeared in the class is deleted, not
  // shipped as a "worked example".
  var corpus = classroomCorpus(context);
  if (dossier.workedExample && !codeIsSupported(dossier.workedExample.code, corpus)) {
    dossier.workedExample = null;
    dossier.gaps.push("workedExample: code_not_in_classroom");
  }

  // A quote that is not verbatim is removed and declared, not shipped.
  var sanitized = sanitizeDossier(dossier, context);

  var thin = isThinEvidence(selected, !!textbookCard) ? applyThinRule(dossier, selected.length, !!textbookCard) : dossier;
  declareMissingSlots(thin);
  var state = schema.coreSlotState(thin);
  var honesty = schema.gapHonesty(thin);

  return {
    ok: true,
    partial: problems.length > 0 || sanitized.length > 0,
    conceptId: concept.conceptId,
    title: concept.title,
    dossier: thin,
    problems: problems,
    slotState: state,
    gapHonesty: honesty,
    atomCount: selected.length,
    repaired: problems.length === 0 ? false : true
  };
}

module.exports = {
  THIN_ATOM_THRESHOLD: THIN_ATOM_THRESHOLD,
  THIN_GAPS: THIN_GAPS,
  codeIsSupported: codeIsSupported,
  classroomCorpus: classroomCorpus,
  verifyCitations: verifyCitations,
  verifyEvidenceIds: verifyEvidenceIds,
  sanitizeDossier: sanitizeDossier,
  declareMissingSlots: declareMissingSlots,
  stubDossier: stubDossier,
  isThinEvidence: isThinEvidence,
  applyThinRule: applyThinRule,
  atomsFor: atomsFor,
  peersFor: peersFor,
  writeDossier: writeDossier
};
