"use strict";

// Post-class notes 2.0 — stage 0: normalize / segment.
//
// Everything downstream of this module works on `NormalizedLesson`: messages
// with stable ids, teaching turns, textbook cards and the existing concept
// graph.  The two rules that matter for the hard gates are enforced here:
//
//  * a message id is assigned once and never changes, so `learnerVoice.quote`
//    can be checked against the message it claims;
//  * error replies and duplicate retries are dropped, because they are not
//    teaching and would otherwise become "evidence" of a mistake that never
//    happened.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.2.

var crypto = require("crypto");

var vocabulary = require("./vocabulary.js");

var END_CLASS_MARKER = /^\s*\[(下课|下課|End Class)\]/i;

// Error replies and bookkeeping markers are not classroom content.
var ERROR_MARKERS = [
  /\b402\b/,
  /\b529\b/,
  /request_deadline/i,
  /conversation_persistence_failed/i,
  /^\s*\{[\s\S]*"error"\s*:/i
];

// `asset://` / `interactive://` anchors are figure orders, not prose.  They
// stay reachable through the message reference but must not end up inside an
// evidence quote.
var FIGURE_ANCHOR = /!\[[^\]]*\]\((?:asset|interactive):\/\/[^)]*\)/g;

var PAGE_PATTERNS = [
  /第\s*(\d+)\s*页/,
  /第\s*(\d+)\s*頁/,
  /\bpage\s*(\d+)\b/i,
  /\bp\.?\s*(\d+)\b/i
];

var CODE_FENCE = /```([^\n`]*)\n([\s\S]*?)```/g;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function pad(value, width) {
  var out = String(value);
  while (out.length < width) out = "0" + out;
  return out;
}

function messageIdFor(index) {
  return "m" + pad(index, 5);
}

function isEndClassMarker(content) {
  return END_CLASS_MARKER.test(String(content == null ? "" : content));
}

function looksLikeError(content) {
  var value = String(content == null ? "" : content);
  if (value.length > 400) value = value.slice(0, 400);
  for (var i = 0; i < ERROR_MARKERS.length; i++) {
    if (ERROR_MARKERS[i].test(value)) return true;
  }
  return false;
}

function stripFigureAnchors(value) {
  return String(value == null ? "" : value).replace(FIGURE_ANCHOR, "").replace(/\n{3,}/g, "\n\n").trim();
}

function extractPage(value) {
  var text2 = String(value == null ? "" : value);
  for (var i = 0; i < PAGE_PATTERNS.length; i++) {
    var match = text2.match(PAGE_PATTERNS[i]);
    if (match) {
      var page = Number(match[1]);
      if (isFinite(page) && page > 0) return page;
    }
  }
  return null;
}

function extractCodeBlocks(value) {
  var out = [];
  var source = String(value == null ? "" : value);
  var match;
  CODE_FENCE.lastIndex = 0;
  while ((match = CODE_FENCE.exec(source)) !== null) {
    out.push({ language: text(match[1]), code: match[2] });
    if (out.length >= 8) break;
  }
  return out;
}

// A turn opens at a learner message; the companion's reply belongs to it.
function teachingTurnsOf(messages) {
  var turns = [];
  var current = null;
  messages.forEach(function (message) {
    if (message.role === "user") {
      current = {
        turnIndex: turns.length,
        learnerMessageId: message.messageId,
        assistantMessageIds: [],
        pages: []
      };
      turns.push(current);
      if (message.page) current.pages.push(message.page);
      return;
    }
    if (!current) {
      current = {
        turnIndex: turns.length,
        learnerMessageId: "",
        assistantMessageIds: [],
        pages: []
      };
      turns.push(current);
    }
    current.assistantMessageIds.push(message.messageId);
    if (message.page) current.pages.push(message.page);
  });
  return turns;
}

// §4.2 stage 0.  `rawMessages` is the wire shape (`role` + `content`).
//
// The original array index is preserved as `index` because the legacy
// projection still writes `sourceMessageIndexes` as v3 did.
function normalizeMessages(rawMessages) {
  var list = Array.isArray(rawMessages) ? rawMessages : [];
  var messages = [];
  var skipped = { error: 0, duplicate: 0, empty: 0, endClass: 0 };
  var seenRecent = [];

  for (var i = 0; i < list.length; i++) {
    var raw = list[i];
    if (!raw || typeof raw !== "object") { skipped.empty += 1; continue; }
    var role = raw.role === "assistant" || raw.role === "user" ? raw.role : (raw.speaker === "tutor" ? "assistant" : (raw.speaker === "learner" ? "user" : ""));
    if (!role) { skipped.empty += 1; continue; }

    var rawContent = typeof raw.content === "string" ? raw.content : (typeof raw.text === "string" ? raw.text : "");
    rawContent = rawContent.replace(/\r\n/g, "\n").trim();
    if (!rawContent) { skipped.empty += 1; continue; }
    if (role === "user" && isEndClassMarker(rawContent)) { skipped.endClass += 1; continue; }
    if (looksLikeError(rawContent)) { skipped.error += 1; continue; }

    // A retried turn repeats the previous message verbatim.
    var fingerprint = role + "|" + rawContent.slice(0, 240);
    if (seenRecent.length && seenRecent[seenRecent.length - 1] === fingerprint) { skipped.duplicate += 1; continue; }
    seenRecent.push(fingerprint);
    if (seenRecent.length > 8) seenRecent.shift();

    var content = stripFigureAnchors(rawContent);
    if (!content) { skipped.empty += 1; continue; }

    var page = raw.page !== undefined && raw.page !== null && raw.page !== ""
      ? Math.round(Number(raw.page))
      : (role === "assistant" ? extractPage(content) : null);

    messages.push({
      messageId: messageIdFor(i),
      index: i,
      role: role,
      speaker: role === "assistant" ? "tutor" : "learner",
      text: content,
      rawText: rawContent,
      page: isFinite(page) && page > 0 ? page : null,
      turnIndex: 0,
      codeBlocks: extractCodeBlocks(content)
    });
  }

  var turns = teachingTurnsOf(messages);
  turns.forEach(function (turn) {
    turn.assistantMessageIds.forEach(function (id) {
      for (var i = 0; i < messages.length; i++) {
        if (messages[i].messageId === id) { messages[i].turnIndex = turn.turnIndex; return; }
      }
    });
    if (turn.learnerMessageId) {
      for (var j = 0; j < messages.length; j++) {
        if (messages[j].messageId === turn.learnerMessageId) { messages[j].turnIndex = turn.turnIndex; break; }
      }
    }
  });

  var substantiveLearnerTurns = turns.filter(function (turn) {
    if (!turn.learnerMessageId) return false;
    for (var i = 0; i < messages.length; i++) {
      if (messages[i].messageId === turn.learnerMessageId) return messages[i].text.length >= 2;
    }
    return false;
  }).length;

  return {
    messages: messages,
    teachingTurns: turns,
    substantiveLearnerTurns: substantiveLearnerTurns,
    skipped: skipped,
    messageById: messages.reduce(function (acc, message) {
      acc[message.messageId] = message;
      return acc;
    }, {})
  };
}

// §4.9: the idempotency key is the hash of the lesson's content, so an
// appended message produces a different key and a new job.
function sourceHashOf(messages, meta) {
  var hash = crypto.createHash("sha256");
  hash.update("post-class-v4");
  hash.update("|" + ((meta && meta.language) || ""));
  hash.update("|" + ((meta && meta.companionName) || ""));
  hash.update("|" + ((meta && meta.textbookTitle) || ""));
  (messages || []).forEach(function (message) {
    hash.update("|" + message.messageId + ":" + message.role + ":" + message.text);
  });
  return "sha256:" + hash.digest("hex");
}

function normalizeTextbookCards(cards) {
  var out = [];
  (Array.isArray(cards) ? cards : []).forEach(function (card) {
    if (!card || typeof card !== "object") return;
    var title = text(card.title) || text(card.name);
    if (!title) return;
    out.push({
      cardId: text(card.cardId) || text(card.id),
      conceptId: text(card.conceptId),
      title: title,
      summary: text(card.summary) || text(card.description) || text(card.content),
      sourcePages: Array.isArray(card.sourcePages) ? card.sourcePages.map(Number).filter(isFinite) : []
    });
  });
  return out;
}

function normalizeConceptGraph(graph) {
  if (!graph || typeof graph !== "object") return null;
  var concepts = Array.isArray(graph.concepts) ? graph.concepts : [];
  var normalized = concepts.map(function (concept) {
    if (!concept || typeof concept !== "object") return null;
    var conceptId = text(concept.conceptId) || text(concept.id);
    var title = text(concept.title);
    if (!conceptId && !title) return null;
    return {
      conceptId: conceptId,
      title: title,
      aliases: Array.isArray(concept.aliases) ? concept.aliases.map(function (alias) { return text(alias); }).filter(Boolean) : [],
      description: text(concept.description),
      prerequisites: Array.isArray(concept.prerequisites) ? concept.prerequisites.map(function (id) { return text(id); }).filter(Boolean) : [],
      commonMisconceptions: Array.isArray(concept.commonMisconceptions) ? concept.commonMisconceptions.map(function (m) { return text(m); }).filter(Boolean) : [],
      sourcePages: Array.isArray(concept.sourcePages) ? concept.sourcePages.map(Number).filter(isFinite) : []
    };
  }).filter(Boolean);
  if (!normalized.length) return null;
  return {
    textbookId: text(graph.textbookId),
    title: text(graph.source && graph.source.title),
    concepts: normalized
  };
}

// The candidates the aligner may align to: concept graph first, then the KB
// queue's own concept ids and titles.
function buildCandidates(conceptGraph, kbQueue) {
  var candidates = [];
  var seen = {};

  function push(entry) {
    var key = (entry.conceptId || "") + "|" + (entry.title || "");
    if (seen[key]) return;
    seen[key] = true;
    candidates.push(entry);
  }

  if (conceptGraph && Array.isArray(conceptGraph.concepts)) {
    conceptGraph.concepts.forEach(function (concept) {
      push({
        conceptId: concept.conceptId,
        title: concept.title,
        aliases: concept.aliases || [],
        source: "concept-graph",
        sourcePages: concept.sourcePages || []
      });
    });
  }

  (Array.isArray(kbQueue) ? kbQueue : []).forEach(function (entry) {
    if (!entry || typeof entry !== "object") return;
    push({
      conceptId: text(entry.conceptId),
      title: text(entry.title),
      aliases: [],
      source: "kb-queue",
      cardId: text(entry.cardId),
      sourcePages: Array.isArray(entry.sourcePages) ? entry.sourcePages : []
    });
  });

  return candidates;
}

// §7.4 `ingest.load(scope, deps)`.
async function load(scope, deps) {
  var opts = deps || {};
  var lesson = null;
  if (typeof opts.loadLesson === "function") {
    try {
      lesson = await opts.loadLesson(scope);
    } catch (_) {
      lesson = null;
    }
  }

  var rawMessages = (lesson && Array.isArray(lesson.messages) && lesson.messages.length)
    ? lesson.messages
    : (Array.isArray(opts.messages) ? opts.messages : []);

  var normalized = normalizeMessages(rawMessages);

  var meta = {
    language: (opts.language || (lesson && lesson.language) || "chinese"),
    companionName: (opts.companionName || (lesson && lesson.companionName) || ""),
    textbookTitle: (opts.textbookTitle || (lesson && lesson.textbookTitle) || "")
  };

  var conceptGraph = null;
  if (typeof opts.loadConceptGraph === "function") {
    try {
      conceptGraph = normalizeConceptGraph(await opts.loadConceptGraph(scope, meta));
    } catch (_) {
      conceptGraph = null;
    }
  }
  if (!conceptGraph && lesson && lesson.conceptGraph) {
    conceptGraph = normalizeConceptGraph(lesson.conceptGraph);
  }

  var kbQueue = null;
  if (typeof opts.loadKbQueue === "function") {
    try {
      kbQueue = await opts.loadKbQueue(scope, meta);
    } catch (_) {
      kbQueue = null;
    }
  }
  if (!kbQueue && lesson && Array.isArray(lesson.kbQueue)) {
    kbQueue = lesson.kbQueue;
  }

  var textbookCards = normalizeTextbookCards(
    (lesson && lesson.textbookCards) || opts.textbookCards || (Array.isArray(kbQueue) ? kbQueue : [])
  );

  // The highest page the lesson can legitimately point at.  A page beyond it
  // is dropped rather than guessed (§4.2: never guess a page number).
  var maxPage = 0;
  normalized.messages.forEach(function (message) {
    if (message.page && message.page > maxPage) maxPage = message.page;
  });
  textbookCards.forEach(function (card) {
    (card.sourcePages || []).forEach(function (page) {
      if (page && page > maxPage) maxPage = page;
    });
  });
  if (!maxPage && conceptGraph) {
    (conceptGraph.concepts || []).forEach(function (concept) {
      (concept.sourcePages || []).forEach(function (page) {
        if (page && page > maxPage) maxPage = page;
      });
    });
  }

  var candidates = buildCandidates(conceptGraph, Array.isArray(kbQueue) ? kbQueue : null);

  // The concept names this lesson can plausibly talk about (§4.4 step 1).  The
  // extractor is handed this list so it names concepts in the course
  // vocabulary instead of inventing its own — the difference between a
  // cluster that binds to a real concept and one that drifts.
  var transcriptText = normalized.messages.map(function (message) { return message.text; }).join("\n");
  var lessonVocabulary = vocabulary.lessonVocabulary(candidates, transcriptText);

  return {
    conversationId: (scope && scope.conversationId) || (lesson && lesson.conversationId) || "",
    textbookId: (lesson && lesson.textbookId) || "",
    language: meta.language,
    companionName: meta.companionName,
    textbookTitle: meta.textbookTitle,
    messages: normalized.messages,
    messageById: normalized.messageById,
    teachingTurns: normalized.teachingTurns,
    substantiveLearnerTurns: normalized.substantiveLearnerTurns,
    skipped: normalized.skipped,
    textbookCards: textbookCards,
    conceptGraph: conceptGraph,
    maxPage: maxPage || null,
    kbQueue: Array.isArray(kbQueue) ? kbQueue : null,
    candidates: candidates,
    vocabulary: lessonVocabulary,
    sourceHash: (lesson && lesson.sourceHash) || sourceHashOf(normalized.messages, meta)
  };
}

module.exports = {
  END_CLASS_MARKER: END_CLASS_MARKER,
  messageIdFor: messageIdFor,
  isEndClassMarker: isEndClassMarker,
  looksLikeError: looksLikeError,
  stripFigureAnchors: stripFigureAnchors,
  extractPage: extractPage,
  extractCodeBlocks: extractCodeBlocks,
  normalizeMessages: normalizeMessages,
  teachingTurnsOf: teachingTurnsOf,
  sourceHashOf: sourceHashOf,
  normalizeTextbookCards: normalizeTextbookCards,
  normalizeConceptGraph: normalizeConceptGraph,
  buildCandidates: buildCandidates,
  load: load
};
