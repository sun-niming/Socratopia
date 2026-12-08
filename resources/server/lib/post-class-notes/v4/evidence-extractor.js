"use strict";

// Post-class notes 2.0 — stage 1: evidence extraction.
//
// The pipeline no longer asks "what were the topics of this slice"; it asks
// "what actually happened here" and demands a verbatim quote for every
// claim.  A quote that is not a substring of the message it cites is
// discarded before the atom ever reaches the aligner — that is what makes
// `learnerVoice` and `textbookAnchor` trustworthy later on.
//
// Chunking keeps v3's shape (turn-preserving, 4200/5000 tokens, one turn of
// overlap) so a lesson is sliced the same way in both pipelines.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.3.

var partitioner = require("../partitioner.js");
var prompts = require("./prompts.js");
var schema = require("./schema.js");

var CHUNK_TARGET_TOKENS = 4200;
var CHUNK_MAX_TOKENS = 5000;
var OVERLAP_TURNS = 1;

// More than 30% of a chunk's atoms failing the verbatim check means the model
// paraphrased instead of extracting; one retry with the same prompt is
// allowed before the chunk is accepted as it is.
var MAX_DROP_RATE = 0.3;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function pad(value, width) {
  var out = String(value);
  while (out.length < width) out = "0" + out;
  return out;
}

// Turns are already marked by `ingest.normalizeMessages`; grouping by
// `turnIndex` keeps a question and its answer inside one chunk.
function groupByTurn(messages) {
  var turns = [];
  var index = {};
  messages.forEach(function (message) {
    var key = Number(message.turnIndex) || 0;
    if (!index[key]) {
      index[key] = { turnIndex: key, messages: [], tokens: 0 };
      turns.push(index[key]);
    }
    index[key].messages.push(message);
    index[key].tokens += partitioner.estimateTokens(message.text) + 4;
  });
  turns.sort(function (a, b) { return a.turnIndex - b.turnIndex; });
  return turns;
}

function chunkRecord(position, turn, overlapTurns) {
  var messages = turn.messages;
  var sourceIndexes = messages.map(function (message) { return message.index; });
  return {
    chunkId: "chunk-" + pad(position, 3),
    position: position,
    messageIds: messages.map(function (message) { return message.messageId; }),
    messageRange: [sourceIndexes[0], sourceIndexes[sourceIndexes.length - 1]],
    sourceIndexes: sourceIndexes,
    overlapTurns: overlapTurns,
    tokens: turn.tokens,
    messages: messages
  };
}

// §4.3: the chunking is v3's, unchanged, so the two pipelines slice the same
// lesson the same way.
function chunkMessages(messages, options) {
  var opts = options || {};
  var target = Number(opts.targetTokens) || CHUNK_TARGET_TOKENS;
  var max = Number(opts.maxTokens) || CHUNK_MAX_TOKENS;
  var overlap = opts.overlapTurns === undefined ? OVERLAP_TURNS : Math.max(0, Number(opts.overlapTurns) || 0);

  var turns = groupByTurn(messages || []);
  var chunks = [];
  var cursor = 0;

  while (cursor < turns.length) {
    var start = cursor;
    var tokens = 0;
    var end = start;
    while (end < turns.length) {
      var turnTokens = turns[end].tokens;
      if (end > start && tokens + turnTokens > target) break;
      tokens += turnTokens;
      if (tokens >= max) { end += 1; break; }
      end += 1;
    }
    if (end <= start) end = start + 1;

    var packed = [];
    for (var i = start; i < end; i++) packed = packed.concat(turns[i].messages);
    chunks.push(chunkRecord(chunks.length + 1, { messages: packed, tokens: tokens }, start === 0 ? 0 : overlap));

    if (end >= turns.length) break;
    cursor = Math.max(start + 1, end - overlap);
  }

  return chunks;
}

// The transcript the model sees.  The `[m00012]` prefix is what makes the
// `messageId` in an atom checkable.
function formatTranscript(messages, options) {
  var opts = options || {};
  var learner = opts.learnerLabel || "学习者";
  var companion = opts.companionLabel || "伙伴";
  var clamp = Number(opts.maxMessageChars) || 1500;
  var lines = [];
  (messages || []).forEach(function (message) {
    var label = message.role === "assistant" ? companion : learner;
    var body = message.text.length > clamp ? message.text.slice(0, clamp) + "…" : message.text;
    lines.push("[" + message.messageId + "][" + label + "]: " + body);
  });
  return lines.join("\n\n");
}

function messageTableOf(chunk, lesson) {
  var table = {};
  var byId = (lesson && lesson.messageById) || {};
  (chunk.messages || []).forEach(function (message) {
    table[message.messageId] = message;
  });
  Object.keys(byId).forEach(function (id) {
    if (!table[id]) table[id] = byId[id];
  });
  return table;
}

// §4.3 `evidence-extractor.extractChunk(chunk, ctx)`.
async function extractChunk(chunk, ctx) {
  var context = ctx || {};
  var language = context.language || "chinese";
  var limits = context.limits || {};
  var transcript = formatTranscript(chunk.messages, {
    learnerLabel: language === "english" ? "Learner" : "学习者",
    companionLabel: context.companionName || (language === "english" ? "Companion" : "伙伴")
  });

  var request = {
    stage: "extract",
    systemPrompt: prompts.systemFor("extract", language),
    userContent: prompts.extractUserContent({
      language: language,
      chunkId: chunk.chunkId,
      companionName: context.companionName,
      textbookTitle: context.textbookTitle,
      vocabulary: (context.vocabulary && context.vocabulary.names) || context.vocabulary || [],
      transcript: transcript
    }),
    maxTokens: limits.extractMaxTokens || 8192,
    timeoutMs: limits.mapTimeoutMs || 90000,
    // A truncated atom list is still evidence: the validator drops every
    // atom that is not verbatim, so a short list is safe to keep.
    allowTruncated: true
  };

  var attempt = await context.requestJson(request);
  if (!attempt.ok) {
    return { ok: false, chunkId: chunk.chunkId, reason: attempt.reason || "schema_invalid", atoms: [] };
  }

  var table = messageTableOf(chunk, context.lesson);
  var knownIds = Object.keys(table);
  var validation = schema.validateAtoms(attempt.value, {
    messageById: table,
    knownMessageIds: knownIds,
    defaultSpeaker: "tutor",
    maxPage: context.maxPage
  });

  return {
    ok: validation.ok,
    chunkId: chunk.chunkId,
    atoms: validation.atoms,
    dropped: validation.dropped,
    dropRate: validation.dropRate,
    truncated: validation.truncated,
    retryable: validation.dropRate > MAX_DROP_RATE
  };
}

// One retry for a chunk whose atoms mostly failed the verbatim check.
async function extractChunkWithRetry(chunk, ctx) {
  var first = await extractChunk(chunk, ctx);
  if (!first.retryable || first.ok === false && !first.atoms.length && first.dropRate === undefined) return first;
  if (!first.retryable) return first;

  var second = await extractChunk(chunk, ctx);
  if (!second.ok) return first;
  // Keep the retry when it is meaningfully cleaner.
  if (second.dropRate < first.dropRate) return second;
  return first;
}

// Map stage over the chunks with a bounded pool.
async function extractAll(chunks, ctx) {
  var options = ctx || {};
  var limit = Math.max(1, Number(options.concurrency) || 2);
  var atoms = [];
  var results = [];
  var index = 0;

  async function worker() {
    for (;;) {
      var at = index;
      index += 1;
      if (at >= chunks.length) return;
      var chunk = chunks[at];
      var result = null;
      try {
        result = await extractChunkWithRetry(chunk, options);
      } catch (error) {
        result = {
          ok: false,
          chunkId: chunk.chunkId,
          reason: (error && error.code) || "internal_error",
          atoms: [],
          failed: true
        };
      }
      results.push(result);
      if (result.atoms && result.atoms.length) {
        result.atoms.forEach(function (atom) {
          atoms.push(atom);
        });
      }
      if (typeof options.onChunk === "function") {
        try { options.onChunk(result); } catch (_) {}
      }
    }
  }

  var workers = [];
  for (var i = 0; i < limit; i++) workers.push(worker());
  await Promise.all(workers);

  results.sort(function (a, b) {
    var left = String(a.chunkId);
    var right = String(b.chunkId);
    return left < right ? -1 : (left > right ? 1 : 0);
  });

  // A quote that appears in two chunks is one atom, not two: the overlap
  // between slices would otherwise double every concept.
  var unique = [];
  var seen = {};
  atoms.forEach(function (atom) {
    var key = atom.messageId + "|" + schema.normalizeWhitespace(atom.quote);
    var existing = seen[key];
    if (existing) {
      if (atom.salience > existing.salience) {
        existing.salience = atom.salience;
        existing.confidence = atom.confidence;
      }
      return;
    }
    seen[key] = atom;
    unique.push(atom);
  });

  // Atom ids are unique across the whole lesson, not only inside a chunk.
  unique.forEach(function (atom, index2) {
    atom.atomId = "ev_" + String(index2 + 1).padStart(6, "0");
  });

  return { atoms: unique, results: results };
}

module.exports = {
  CHUNK_TARGET_TOKENS: CHUNK_TARGET_TOKENS,
  CHUNK_MAX_TOKENS: CHUNK_MAX_TOKENS,
  OVERLAP_TURNS: OVERLAP_TURNS,
  MAX_DROP_RATE: MAX_DROP_RATE,
  chunkMessages: chunkMessages,
  formatTranscript: formatTranscript,
  extractChunk: extractChunk,
  extractChunkWithRetry: extractChunkWithRetry,
  extractAll: extractAll
};
