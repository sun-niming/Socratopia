"use strict";

// Post-class notes 2.0 — stage 4: lesson composition.
//
// The dossiers are the note; this stage only builds the frame around them:
// the one-line takeaway, the three-part story line, the mental model, the
// open questions and the learner profile.
//
// The composition may not introduce a concept the dossiers do not contain, so
// everything it says is checked against the dossier set.  The model is given
// the open-question and learner evidence and asked for a story; the
// deterministic parts (mental model, concept hub, trajectory, key points,
// insights, open questions, strengths) are always available as a fallback so
// a failed call still produces a usable frame.
//
// v4.5 (2026-11-30): the frame grew the blocks the note surface renders —
// a hub-and-spoke concept map around one central concept, a phase-based
// learning trajectory, lesson-level key points, and insights sourced from
// learner evidence.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.6.

var prompts = require("./prompts.js");
var schema = require("./schema.js");

var MAX_OPEN_QUESTIONS = 3;
var QUESTION_BIGRAM_MIN = 0.5;
var MAX_NARRATIVE_CHARS = 400;
var MIN_NARRATIVE_CHARS = 250;

var MAX_KEY_POINTS = 5;
var MAX_INSIGHTS = 4;
var MAX_TRAJECTORY_SEGMENTS = 5;

var TRAJECTORY_PHASES = { start: true, stuck: true, land: true, extend: true };
var INSIGHT_SOURCES = { learner: true, correction: true, tutor: true };
var HUB_KINDS = { contrast: true, extends: true, foundation: true, related: true };

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeWhitespace(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

// A compact comparison key: case, spaces and punctuation never identify a
// concept, so they do not participate in the match.
function titleKeyOf(value) {
  return normalizeWhitespace(value).toLowerCase().replace(/[\s　]+/g, "");
}

// "X mentions Y" for concept names: exact match, or one name contained in the
// other.  A two-character name is the shortest that still identifies a
// concept reliably.
function mentions(a, b) {
  var left = titleKeyOf(a);
  var right = titleKeyOf(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 2 && right.length >= 2) {
    return left.indexOf(right) >= 0 || right.indexOf(left) >= 0;
  }
  return false;
}

function clip(value, limit) {
  var body = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (!limit || body.length <= limit) return body;
  return body.slice(0, limit - 1) + "…";
}

// The concept an atom's hints point at, resolved against the titles of the
// dossiers that were actually written — never an id the note does not carry.
function conceptIdForHints(hints, dossiers) {
  var found = "";
  list(hints).forEach(function (hint) {
    if (found) return;
    (dossiers || []).forEach(function (dossier) {
      if (found) return;
      var names = [dossier.title].concat(dossier.aliases || []);
      names.forEach(function (name) {
        if (!found && mentions(hint, name)) found = dossier.conceptId;
      });
    });
  });
  return found;
}

// The open questions come from the evidence, never from the model: a question
// the tutor actually left open.  Each one keeps the message it came from and
// the concept it belongs to, so the surface can send the learner back to the
// exact classroom moment.
function collectOpenQuestions(atoms, plan, dossiers) {
  var candidates = (atoms || []).filter(function (atom) {
    return atom.type === "open_question";
  });
  var unique = [];
  candidates.forEach(function (atom) {
    if (!normalizeWhitespace(atom.quote || atom.question || "")) return;
    // The same open question may be asked twice in one lesson; the first,
    // cleaner wording stands in for both.
    if (unique.some(function (item) { return sameQuestion(item.quote, atom.quote); })) return;
    unique.push(atom);
  });
  var concepts = dossiers || ((plan && plan.core) || []);
  return unique.slice(0, MAX_OPEN_QUESTIONS).map(function (atom) {
    return {
      question: atom.quote,
      reason: "课堂在这一步停住了，没有继续展开",
      messageId: atom.messageId || "",
      atomId: atom.atomId,
      conceptId: conceptIdForHints(atom.conceptHints, concepts)
    };
  });
}

// The extractor sometimes types an unresolved learner question as
// learner_question instead of open_question (the learner asked it, the lesson
// moved on, nobody typed the difference).  When the compose stage still
// surfaces that question as open, the anchor of the moment it was asked is
// truthful, so these atoms join the anchor-inheritance candidates without
// becoming open-question evidence themselves.
function collectLearnerQuestionAnchors(atoms, dossiers) {
  var out = [];
  (atoms || []).forEach(function (atom) {
    if (atom.type !== "learner_question") return;
    if (!normalizeWhitespace(atom.quote || "")) return;
    out.push({
      question: atom.quote,
      messageId: atom.messageId || "",
      conceptId: conceptIdForHints(atom.conceptHints, dossiers || [])
    });
  });
  return out;
}

// A compact comparison key for questions: the model rewrites the evidence it
// is given — it drops the backticks and the bold, moves the words around —
// but it does not change what the question is about.  Case, spaces, markdown
// and punctuation therefore do not participate in the match.
function questionKey(value) {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[`*_~]+/g, "")
    .replace(/[\s　]+/g, "")
    .replace(/[「」『』《》()（）\[\]【】"'“”‘’,.。;；:：!！?？、\-—_/\\|]+/g, "");
}

// "X rewords Y" for two question keys: exact match, or one contained in the
// other.  Ten characters is the shortest that still identifies a question.
function sameQuestion(a, b) {
  var left = questionKey(a);
  var right = questionKey(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 10 && right.length >= 10) {
    if (left.indexOf(right) >= 0 || right.indexOf(left) >= 0) return true;
    // A rewording inserts words in the middle ("是" becomes "是否是", a
    // code fence loses its argument), so containment alone misses real
    // rewordings.  Half of the character bigrams overlapping is close
    // enough to one question, and still far from two different ones.
    return jaccard(bigrams(left), bigrams(right)) >= QUESTION_BIGRAM_MIN;
  }
  return false;
}

function bigrams(value) {
  var out = {};
  if (!value) return out;
  if (value.length < 2) {
    out[value] = true;
    return out;
  }
  for (var i = 0; i < value.length - 1; i++) out[value.slice(i, i + 2)] = true;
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

// The learner's own words and the mistakes they really made.
function collectLearnerEvidence(atoms) {
  var strengths = [];
  var misconceptions = [];
  var corrections = {};

  (atoms || []).forEach(function (atom) {
    if (atom.type === "correction") corrections[atom.messageId] = atom;
  });

  (atoms || []).forEach(function (atom) {
    if (atom.type === "learner_explanation") {
      strengths.push({ text: atom.quote, messageId: atom.messageId });
    }
    if (atom.type === "misconception") {
      misconceptions.push({
        belief: atom.quote,
        corrected: !!corrections[atom.messageId],
        messageId: atom.messageId
      });
    }
  });

  return { strengths: strengths, misconceptions: misconceptions };
}

// §4.6: the mental model is deterministic — the core list is already in
// prerequisite order, and each relation is built from the dossier's own
// contrast.
function buildMentalModel(plan, dossiers) {
  var byId = {};
  dossiers.forEach(function (dossier) { byId[dossier.conceptId] = dossier; });
  var model = [];
  ((plan && plan.core) || []).forEach(function (item) {
    var dossier = byId[item.conceptId];
    var relation = "";
    if (dossier && dossier.contrast && dossier.contrast.length) {
      var contrast = dossier.contrast[0];
      relation = contrast.withConcept
        ? "先分清「" + item.title + "」与「" + contrast.withConcept + "」"
        : contrast.boundary;
    }
    // `item.reason` is the aligner's scoring rationale — internal vocabulary,
    // never a relation the learner should read.
    if (!relation) relation = item.title;
    model.push({ conceptId: item.conceptId, relation: relation });
  });
  return model;
}

// ---- the concept hub ------------------------------------------------------
//
// The note is organised around one central concept: the highest-salience
// core entry that actually got a dossier.  Every other dossier is a branch,
// and the branch's relation to the centre comes from the dossiers' own
// contrast slots and the plan's prerequisites — never from a wording the
// model invented for the map.

function buildConceptHub(plan, dossiers) {
  var core = ((plan && plan.core) || []);
  if (!dossiers.length || !core.length) return null;
  var byId = {};
  dossiers.forEach(function (dossier) { byId[dossier.conceptId] = dossier; });

  var center = null;
  core.forEach(function (item) {
    if (!byId[item.conceptId]) return;
    if (!center) { center = item; return; }
    var diff = Number(item.salience || 0) - Number(center.salience || 0);
    if (diff > 0.0001) { center = item; return; }
    if (Math.abs(diff) <= 0.0001 && (item.atomIds || []).length > (center.atomIds || []).length) {
      center = item;
    }
  });
  if (!center) return null;
  var centerDossier = byId[center.conceptId];
  var centerPrereqs = list(center.prerequisites);

  var branches = [];
  dossiers.forEach(function (dossier) {
    if (dossier.conceptId === center.conceptId) return;
    var planItem = null;
    core.forEach(function (item) { if (item.conceptId === dossier.conceptId) planItem = item; });

    var kind = "related";
    var relation = "";

    // 1. A direct contrast with the centre is the strongest tie there is.
    (dossier.contrast || []).forEach(function (pair) {
      if (kind !== "related") return;
      if (mentions(pair.withConcept, center.title) || mentions(pair.withConcept, centerDossier.title)) {
        kind = "contrast";
        relation = pair.boundary || "";
      }
    });
    if (kind === "related") {
      (centerDossier.contrast || []).forEach(function (pair) {
        if (kind !== "related") return;
        if (mentions(pair.withConcept, dossier.title)) {
          kind = "contrast";
          relation = pair.boundary || "";
        }
      });
    }

    // 2. A prerequisite edge: either direction, from the plan only.
    if (kind === "related" && centerPrereqs.indexOf(dossier.conceptId) >= 0) {
      kind = "foundation";
      relation = "是「" + center.title + "」的前置";
    }
    if (kind === "related" && planItem && list(planItem.prerequisites).indexOf(center.conceptId) >= 0) {
      kind = "extends";
      relation = "在「" + center.title + "」的基础上展开";
    }

    // The plan's `reason` is the aligner's scoring rationale — internal
    // vocabulary that must never reach the learner.  A branch without a
    // relation simply renders none.
    branches.push({ conceptId: dossier.conceptId, kind: kind, relation: clip(relation, 60) });
  });

  return { centerId: center.conceptId, branches: branches };
}

// The reading order of the cards: the centre first, then the branches in hub
// order, then anything the hub did not reach.
function orderedDossiers(dossiers, hub) {
  var byId = {};
  dossiers.forEach(function (dossier) { byId[dossier.conceptId] = dossier; });
  var out = [];
  if (hub && hub.centerId && byId[hub.centerId]) out.push(byId[hub.centerId]);
  ((hub && hub.branches) || []).forEach(function (branch) {
    var dossier = byId[branch.conceptId];
    if (dossier && out.indexOf(dossier) < 0) out.push(dossier);
  });
  dossiers.forEach(function (dossier) {
    if (out.indexOf(dossier) < 0) out.push(dossier);
  });
  return out;
}

// ---- the key points -------------------------------------------------------
//
// 3-5 takeaways, each bound to a dossier.  The model's wording wins when it
// points at a real concept; otherwise the hub centre's one line and the
// branches' one lines are already the distilled takeaways.

function buildKeyPoints(composedLesson, dossiers, hub) {
  var known = {};
  dossiers.forEach(function (dossier) { known[dossier.conceptId] = true; });

  var points = [];
  var seen = {};
  list(composedLesson && composedLesson.keyPoints).forEach(function (entry) {
    var body = text(entry && (entry.text || entry.point || entry.content));
    if (!body) return;
    body = clip(body, 60);
    var key = normalizeWhitespace(body);
    if (seen[key]) return;
    seen[key] = true;
    var conceptId = text(entry.conceptId);
    if (!known[conceptId]) conceptId = conceptIdForHints([conceptId], dossiers);
    points.push({ text: body, conceptId: conceptId });
  });
  if (points.length >= 2) return points.slice(0, MAX_KEY_POINTS);

  points = [];
  seen = {};
  orderedDossiers(dossiers, hub).forEach(function (dossier) {
    if (points.length >= MAX_KEY_POINTS) return;
    var line = clip(dossier.oneLine, 48);
    if (!line) return;
    var key = normalizeWhitespace(line);
    if (seen[key]) return;
    seen[key] = true;
    points.push({ text: line, conceptId: dossier.conceptId });
  });
  return points;
}

// ---- the insights ---------------------------------------------------------
//
// An insight is something that *landed*: a mechanism the learner stated in
// their own words, or a correction that stuck.  The model may reword them,
// but every insight keeps the message it came from; without a real source it
// is dropped.

function buildInsights(composedLesson, atoms, dossiers, knownIds) {
  var pool = [];
  var seen = {};

  function push(entry) {
    if (!entry || !entry.text) return;
    var key = normalizeWhitespace(entry.text);
    if (!key || seen[key]) return;
    seen[key] = true;
    pool.push(entry);
  }

  list(composedLesson && composedLesson.insights).forEach(function (entry) {
    var body = text(entry && (entry.text || entry.insight || entry.content));
    if (!body) return;
    var source = text(entry.source).toLowerCase();
    if (!INSIGHT_SOURCES[source]) source = "tutor";
    var messageId = text(entry.messageId);
    if (knownIds && knownIds.length && knownIds.indexOf(messageId) < 0) messageId = "";
    var conceptId = text(entry.conceptId);
    var known = {};
    dossiers.forEach(function (dossier) { known[dossier.conceptId] = true; });
    if (!known[conceptId]) conceptId = conceptIdForHints([conceptId], dossiers);
    push({ text: clip(body, 90), source: source, messageId: messageId, conceptId: conceptId });
  });

  (atoms || []).forEach(function (atom) {
    if (pool.length >= MAX_INSIGHTS) return;
    if (atom.type === "learner_explanation") {
      push({
        text: clip(atom.quote, 90),
        source: "learner",
        messageId: atom.messageId || "",
        conceptId: conceptIdForHints(atom.conceptHints, dossiers)
      });
    } else if (atom.type === "correction") {
      push({
        text: clip(atom.quote, 90),
        source: "correction",
        messageId: atom.messageId || "",
        conceptId: conceptIdForHints(atom.conceptHints, dossiers)
      });
    }
  });

  return pool.slice(0, MAX_INSIGHTS);
}

// ---- the trajectory -------------------------------------------------------

var PHASE_LABELS = { start: "起点", stuck: "卡点", land: "收束", extend: "延伸" };

// The deterministic journey, built only from evidence.  It doubles as the
// source of the fallback narrative, so the timeline and the story line can
// never disagree about what happened.
function buildFallbackTrajectory(lesson, dossiers, openQuestions, learner) {
  var first = lesson.messages && lesson.messages.length ? lesson.messages[0] : null;
  var last = lesson.messages && lesson.messages.length ? lesson.messages[lesson.messages.length - 1] : null;
  var segments = [];

  segments.push({
    phase: "start",
    title: "起点",
    text: "这节课从「" + (lesson.title || "课堂内容") + "」开始，先要解决的问题出现在这段对话里。",
    messageIds: first && first.messageId ? [first.messageId] : []
  });

  if (learner.misconceptions.length) {
    var mistake = learner.misconceptions[0];
    segments.push({
      phase: "stuck",
      title: "卡点",
      text: "学习者在这里停了一下，当时的理解是「" + clip(mistake.belief, 80) + "」。",
      messageIds: mistake.messageId ? [mistake.messageId] : []
    });
  } else if (learner.strengths.length) {
    segments.push({
      phase: "stuck",
      title: "卡点",
      text: "学习者在这一段自己说出了机制，没有明显的犹豫。",
      messageIds: learner.strengths[0].messageId ? [learner.strengths[0].messageId] : []
    });
  } else {
    segments.push({
      phase: "stuck",
      title: "卡点",
      text: "这一段没有明显的犹豫，记录里主要是伙伴的解释与例证。",
      messageIds: []
    });
  }

  var closing = dossiers.length ? dossiers[dossiers.length - 1] : null;
  segments.push({
    phase: "land",
    title: "收束",
    text: "最后形成的是「" + (closing ? closing.title : "本课概念") + "」这一组区分"
      + (openQuestions.length ? "；仍未解决的是" + clip(openQuestions[0].question, 60) : "。"),
    messageIds: last && last.messageId ? [last.messageId] : []
  });

  return segments;
}

// A story line built only from the evidence — used when the model call fails
// or returns a story without message references.
function buildFallbackNarrative(lesson, dossiers, openQuestions, learner) {
  return buildFallbackTrajectory(lesson, dossiers, openQuestions, learner).map(function (segment) {
    var label = PHASE_LABELS[segment.phase] || "";
    var ids = segment.messageIds.length ? "（" + segment.messageIds.join("，") + "）" : "";
    // The label and the anchor wrap the segment's own sentence; the sentence
    // itself is the trajectory text without its trailing full stop.
    var body = segment.text;
    if (segment.phase === "start") {
      body = body.replace("开始，", "开始" + ids + "，");
      return label + "：" + body;
    }
    if (segment.phase === "stuck" && ids) {
      body = body.replace("停了一下，", "停了一下" + ids + "，").replace("说出了机制，", "说出了机制" + ids + "，");
      return label + "：" + body;
    }
    if (segment.phase === "land") {
      body = body.replace("这一组区分", "这一组区分" + ids);
      return label + "：" + body;
    }
    return label + "：" + body;
  }).join("");
}

// The narrative has to carry real message references; a story without them
// is not a story line, it is an impression.
function hasMessageReferences(text2, knownIds) {
  var ids = String(text2 || "").match(/m\d{3,}/g);
  if (!ids || !ids.length) return false;
  if (!knownIds) return true;
  return ids.some(function (id) { return knownIds.indexOf(id) >= 0; });
}

// The model's trajectory is kept only when it is a real journey: at least
// two segments, every message id a real one, and at least one anchor
// somewhere.  Anything thinner falls back to the evidence-built journey.
function buildTrajectory(composedLesson, atoms, learner, dossiers, openQuestions, knownIds, lesson) {
  var segments = [];
  list(composedLesson && composedLesson.trajectory).forEach(function (entry) {
    if (!entry || typeof entry !== "object") return;
    var body = text(entry.text || entry.content);
    if (!body) return;
    var phase = text(entry.phase).toLowerCase();
    if (!TRAJECTORY_PHASES[phase]) phase = "extend";
    var ids = list(entry.messageIds).map(function (id) { return text(id); });
    var single = text(entry.messageId);
    if (single) ids.push(single);
    ids = ids.filter(function (id) {
      if (!id) return false;
      if (knownIds && knownIds.length && knownIds.indexOf(id) < 0) return false;
      return true;
    });
    var deduped = [];
    ids.forEach(function (id) { if (deduped.indexOf(id) < 0) deduped.push(id); });
    segments.push({
      phase: phase,
      title: clip(text(entry.title), 16),
      text: clip(body, 160),
      messageIds: deduped.slice(0, 3)
    });
  });
  var anchored = segments.some(function (segment) { return segment.messageIds.length > 0; });
  if (segments.length >= 2 && anchored) return segments.slice(0, MAX_TRAJECTORY_SEGMENTS);
  return buildFallbackTrajectory(lesson, dossiers, openQuestions, learner);
}

// §3.1: `lesson.narrative` is 250-400 characters.  A model that writes 700
// characters has written a second summary, not a story line, so the tail is
// cut at the last sentence boundary.  The caller falls back to the
// deterministic three-part narrative when the cut costs too much.
function trimNarrative(value, maxChars) {
  var source = String(value || "");
  var limit = Math.max(1, Number(maxChars) || MAX_NARRATIVE_CHARS);
  if (source.length <= limit) return source;
  var cut = -1;
  for (var i = 0; i < limit && i < source.length; i++) {
    var ch = source.charAt(i);
    if (ch === "。" || ch === "！" || ch === "？" || ch === "；" || ch === "." || ch === "!" || ch === "?") cut = i;
  }
  if (cut < limit * 0.5) return source.slice(0, limit);
  return source.slice(0, cut + 1);
}

function collectKnownMessageIds(lesson) {
  var ids = [];
  ((lesson && lesson.messages) || []).forEach(function (message) {
    if (message && message.messageId) ids.push(message.messageId);
  });
  return ids;
}

// §4.6 `lesson-composer.composeLesson(plan, dossiers, atoms, ctx)`.
async function composeLesson(plan, dossiers, atoms, ctx) {
  var context = ctx || {};
  var language = context.language || "chinese";
  var limits = context.limits || {};

  var openQuestions = collectOpenQuestions(atoms, plan, dossiers);
  var learner = collectLearnerEvidence(atoms);
  var learnerQuestionAnchors = collectLearnerQuestionAnchors(atoms, dossiers);
  var mentalModel = buildMentalModel(plan, dossiers);
  var conceptHub = buildConceptHub(plan, dossiers);

  var compactDossiers = dossiers.map(function (dossier) {
    return {
      conceptId: dossier.conceptId,
      title: dossier.title,
      oneLine: dossier.oneLine,
      why: dossier.why,
      mechanismSteps: dossier.mechanism ? dossier.mechanism.steps.map(function (step) { return step.text; }) : [],
      contrast: dossier.contrast.map(function (item) { return item.withConcept + " | " + item.boundary; }),
      learnerVoice: dossier.learnerVoice.map(function (item) { return item.quote; }),
      gaps: dossier.gaps
    };
  });

  var attempt = null;
  if (typeof context.requestJson === "function") {
    try {
      attempt = await context.requestJson({
        stage: "compose",
        systemPrompt: prompts.systemFor("compose", language),
        userContent: prompts.composeUserContent({
          language: language,
          companionName: context.companionName,
          textbookTitle: context.textbookTitle,
          dossiers: compactDossiers,
          openQuestions: openQuestions,
          learnerEvidence: learner
        }),
        maxTokens: limits.composeMaxTokens || 3072,
        timeoutMs: limits.composeTimeoutMs || 120000
      });
    } catch (_) {
      attempt = null;
    }
  }

  var knownIds = collectKnownMessageIds(context.lesson);
  var composed = attempt && attempt.ok && attempt.value && typeof attempt.value === "object" ? attempt.value : {};
  var composedLesson = composed.lesson && typeof composed.lesson === "object" ? composed.lesson : {};

  var oneLine = text(composedLesson.oneLine);
  var narrative = text(composedLesson.narrative);
  if (!oneLine) {
    oneLine = dossiers.length
      ? "这节课把「" + dossiers[0].title + "」讲透到能自测，并且连上了后面的「" + (dossiers[1] ? dossiers[1].title : dossiers[0].title) + "」。"
      : "这节课的内容还不足以整理成一份完整的笔记。";
  }
  if (narrative && narrative.length > MAX_NARRATIVE_CHARS) {
    var trimmed = trimNarrative(narrative, MAX_NARRATIVE_CHARS);
    // A trimmed story that lost its shape is worse than the deterministic one.
    narrative = (trimmed.length >= MIN_NARRATIVE_CHARS && hasMessageReferences(trimmed, knownIds)) ? trimmed : "";
  }
  if (!narrative || !hasMessageReferences(narrative, knownIds)) {
    narrative = buildFallbackNarrative(context.lesson || { messages: [] }, dossiers, openQuestions, learner);
  }

  // The model may reorder the mental model, but it may not invent a concept.
  var knownConceptIds = {};
  dossiers.forEach(function (dossier) { knownConceptIds[dossier.conceptId] = true; });
  var modelMental = Array.isArray(composedLesson.mentalModel) ? composedLesson.mentalModel : [];
  var keptModel = modelMental.filter(function (entry) {
    return entry && knownConceptIds[text(entry.conceptId)];
  }).map(function (entry) {
    return { conceptId: text(entry.conceptId), relation: text(entry.relation) };
  });
  if (keptModel.length >= Math.min(2, mentalModel.length)) {
    // Keep the deterministic order but take the model's wording.
    var wording = {};
    keptModel.forEach(function (entry) { wording[entry.conceptId] = entry.relation; });
    mentalModel = mentalModel.map(function (entry) {
      return wording[entry.conceptId] ? { conceptId: entry.conceptId, relation: wording[entry.conceptId] } : entry;
    });
  }

  // Evidence questions first — they are the ones that really happened, so
  // they keep their classroom anchor.  The model's rewordings only fill the
  // slots that remain, and a rewording borrows its anchor back from the
  // evidence question it rephrases.
  var keptOpen = [];
  openQuestions.forEach(function (entry) {
    if (keptOpen.length >= MAX_OPEN_QUESTIONS) return;
    var duplicate = keptOpen.some(function (kept) { return sameQuestion(kept.question, entry.question); });
    if (duplicate) return;
    keptOpen.push({ question: entry.question, reason: entry.reason, conceptId: entry.conceptId || "", messageId: entry.messageId || "" });
  });
  var composedOpen = Array.isArray(composed.openQuestions) ? composed.openQuestions : [];
  composedOpen.forEach(function (entry) {
    if (keptOpen.length >= MAX_OPEN_QUESTIONS) return;
    var question = text(entry && (entry.question || entry.content));
    if (!question) return;
    var duplicate = keptOpen.some(function (kept) { return sameQuestion(kept.question, question); });
    if (duplicate) return;
    var conceptId = text(entry.conceptId);
    if (!knownConceptIds[conceptId]) conceptId = conceptIdForHints([conceptId, question], dossiers);
    var messageId = text(entry.messageId);
    if (knownIds.length && knownIds.indexOf(messageId) < 0) messageId = "";
    var match = null;
    openQuestions.forEach(function (candidate) {
      if (!match && sameQuestion(question, candidate.question)) match = candidate;
    });
    // No open-question atom matched — the extractor may have typed the
    // moment as learner_question.  The question still carries the anchor of
    // the moment the learner asked it.
    if (!match) {
      learnerQuestionAnchors.forEach(function (candidate) {
        if (!match && sameQuestion(question, candidate.question)) match = candidate;
      });
    }
    if (match) {
      if (!messageId && match.messageId) messageId = match.messageId;
      if (!conceptId && match.conceptId) conceptId = match.conceptId;
    }
    keptOpen.push({ question: question, reason: text(entry.reason || entry.why), conceptId: conceptId, messageId: messageId });
  });

  var composedProfile = composed.learnerProfile && typeof composed.learnerProfile === "object" ? composed.learnerProfile : {};
  var strengths = [];
  var seenStrength = {};
  (Array.isArray(composedProfile.strengths) ? composedProfile.strengths : []).forEach(function (item) {
    var value = text(item);
    if (!value) return;
    var key = normalizeWhitespace(value);
    if (seenStrength[key]) return;
    seenStrength[key] = true;
    strengths.push(value);
  });
  learner.strengths.forEach(function (entry) {
    if (strengths.length >= 8) return;
    var key = normalizeWhitespace(entry.text);
    if (seenStrength[key]) return;
    seenStrength[key] = true;
    strengths.push(entry.text);
  });

  var misconceptions = [];
  var seenMisconception = {};
  (Array.isArray(composedProfile.misconceptions) ? composedProfile.misconceptions : []).forEach(function (item) {
    var belief = text(item && (item.belief || item.learnerBelief || item.content));
    if (!belief) return;
    var key = normalizeWhitespace(belief);
    if (seenMisconception[key]) return;
    seenMisconception[key] = true;
    misconceptions.push({ belief: belief, corrected: !!(item.corrected === true), conceptId: text(item.conceptId) });
  });
  learner.misconceptions.forEach(function (entry) {
    if (misconceptions.length >= 8) return;
    var key = normalizeWhitespace(entry.belief);
    if (seenMisconception[key]) return;
    seenMisconception[key] = true;
    misconceptions.push({ belief: entry.belief, corrected: entry.corrected, conceptId: "" });
  });

  var nextSteps = [];
  var seenStep = {};
  (Array.isArray(composedProfile.nextSteps) ? composedProfile.nextSteps : []).forEach(function (item) {
    var value = text(item);
    if (!value) return;
    var key = normalizeWhitespace(value);
    if (seenStep[key]) return;
    seenStep[key] = true;
    nextSteps.push(value);
  });
  // §4.6: next steps bind to a gap or to a review item.
  dossiers.forEach(function (dossier) {
    if (nextSteps.length >= 3) return;
    if (!dossier.gaps || !dossier.gaps.length) return;
    var slot = schema.parseGap(dossier.gaps[0]);
    if (!slot) return;
    var value = "补齐「" + dossier.title + "」的" + slot.slot + (slot.reason ? "（" + slot.reason + "）" : "");
    var key = normalizeWhitespace(value);
    if (seenStep[key]) return;
    seenStep[key] = true;
    nextSteps.push(value);
  });

  var keyPoints = buildKeyPoints(composedLesson, dossiers, conceptHub);
  var insights = buildInsights(composedLesson, atoms, dossiers, knownIds);
  var trajectory = buildTrajectory(composedLesson, atoms, learner, dossiers, keptOpen, knownIds, context.lesson || { messages: [] });

  return {
    lesson: {
      title: text(composedLesson.title) || (context.lesson && context.lesson.title) || "",
      oneLine: oneLine,
      narrative: narrative,
      mentalModel: mentalModel,
      conceptHub: conceptHub,
      keyPoints: keyPoints,
      insights: insights,
      trajectory: trajectory,
      durationMin: context.lesson && context.lesson.durationMin ? context.lesson.durationMin : 0,
      teachingTurns: context.lesson && context.lesson.teachingTurns ? context.lesson.teachingTurns : 0
    },
    openQuestions: keptOpen,
    learnerProfile: {
      strengths: strengths.slice(0, 8),
      misconceptions: misconceptions.slice(0, 8),
      nextSteps: nextSteps.slice(0, 3)
    },
    narrativeLength: narrative.length,
    narrativeWithinTarget: narrative.length >= MIN_NARRATIVE_CHARS && narrative.length <= MAX_NARRATIVE_CHARS
  };
}

module.exports = {
  MAX_OPEN_QUESTIONS: MAX_OPEN_QUESTIONS,
  MIN_NARRATIVE_CHARS: MIN_NARRATIVE_CHARS,
  MAX_NARRATIVE_CHARS: MAX_NARRATIVE_CHARS,
  MAX_KEY_POINTS: MAX_KEY_POINTS,
  MAX_INSIGHTS: MAX_INSIGHTS,
  MAX_TRAJECTORY_SEGMENTS: MAX_TRAJECTORY_SEGMENTS,
  TRAJECTORY_PHASES: TRAJECTORY_PHASES,
  INSIGHT_SOURCES: INSIGHT_SOURCES,
  HUB_KINDS: HUB_KINDS,
  PHASE_LABELS: PHASE_LABELS,
  collectOpenQuestions: collectOpenQuestions,
  collectLearnerQuestionAnchors: collectLearnerQuestionAnchors,
  collectLearnerEvidence: collectLearnerEvidence,
  buildMentalModel: buildMentalModel,
  buildConceptHub: buildConceptHub,
  orderedDossiers: orderedDossiers,
  buildKeyPoints: buildKeyPoints,
  buildInsights: buildInsights,
  buildTrajectory: buildTrajectory,
  buildFallbackTrajectory: buildFallbackTrajectory,
  buildFallbackNarrative: buildFallbackNarrative,
  hasMessageReferences: hasMessageReferences,
  questionKey: questionKey,
  sameQuestion: sameQuestion,
  trimNarrative: trimNarrative,
  composeLesson: composeLesson
};
