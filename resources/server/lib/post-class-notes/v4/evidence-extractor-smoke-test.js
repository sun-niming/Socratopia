"use strict";

// Post-class notes 2.0 — stage 1: evidence extraction.
//
// The extractor is where the pipeline stops trusting the model: an atom whose
// quote is not a substring of the message it cites never reaches the
// aligner.  These assertions cover the chunking, the verbatim check, the
// one-retry rule and the cross-chunk deduplication.
//
//   node resources/server/lib/post-class-notes/v4/evidence-extractor-smoke-test.js

var assert = require("assert");
var ingest = require("./ingest.js");
var evidenceExtractor = require("./evidence-extractor.js");
var fixture = require("./fixtures/lesson.js");

var pending = [];

function scenario(name, body) {
  try {
    var result = body();
    if (result && typeof result.then === "function") {
      pending.push(result.then(function () {
        console.log("  ok   " + name);
      }, function (error) {
        error.message = name + ": " + error.message;
        throw error;
      }));
      return;
    }
    console.log("  ok   " + name);
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}

console.log("v4 evidence extractor smoke:");

var LESSON = ingest.normalizeMessages(fixture.MESSAGES);

function ctxFor(options) {
  var opts = options || {};
  return Object.assign({
    language: "chinese",
    companionName: "风堇",
    limits: { extractMaxTokens: 4096, mapTimeoutMs: 90000 },
    lesson: { messageById: LESSON.messageById, messages: LESSON.messages },
    maxPage: 100,
    requestJson: async function (request) {
      var payload = opts.payload || { atoms: fixture.ATOMS.slice() };
      if (typeof payload === "function") payload = payload(request);
      return { ok: true, value: payload, raw: JSON.stringify(payload) };
    }
  }, opts.extra || {});
}

// --- chunking ---------------------------------------------------------------

scenario("the lesson is chunked on turn boundaries", function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  assert.ok(chunks.length >= 1, "at least one chunk");
  chunks.forEach(function (chunk) {
    assert.ok(chunk.messages.length >= 1);
    assert.ok(/^chunk-\d{3}$/.test(chunk.chunkId), "chunk ids are stable: " + chunk.chunkId);
  });
  var total = chunks.reduce(function (sum, chunk) { return sum + chunk.messages.length; }, 0);
  assert.strictEqual(total, LESSON.messages.length, "every message lands in exactly one chunk");
});

scenario("the transcript carries the message id the atoms cite", function () {
  var transcript = evidenceExtractor.formatTranscript(LESSON.messages, { learnerLabel: "学习者", companionLabel: "风堇" });
  assert.ok(transcript.indexOf("[m00004]") >= 0, "the learner turn is numbered");
  assert.ok(transcript.indexOf("风堇") >= 0, "the companion is labelled");
});

// --- extraction -------------------------------------------------------------

scenario("a verbatim extraction produces atoms", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  var chunk = chunks[0];
  var result = await evidenceExtractor.extractChunk(chunk, ctxFor());
  assert.strictEqual(result.ok, true);
  assert.ok(result.atoms.length >= 5, "the fixture's atoms come through: " + result.atoms.length);
  result.atoms.forEach(function (atom) {
    var message = LESSON.messageById[atom.messageId];
    assert.ok(message, "every atom points at a real message");
  });
});

scenario("a rewritten quote is dropped", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  var chunk = chunks[0];
  var payload = { atoms: [{ type: "definition", quote: "as 会把整块结果绑定给一个名字", messageId: "m00002", salience: 5 }] };
  var result = await evidenceExtractor.extractChunk(chunk, ctxFor({ payload: payload }));
  assert.strictEqual(result.atoms.length, 0, "the paraphrase is not evidence");
  assert.strictEqual(result.dropped.quote, 1);
});

scenario("a chunk that mostly fails the verbatim check is retried once", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  var chunk = chunks[0];
  var attempts = 0;
  var context = ctxFor({
    payload: function () {
      attempts += 1;
      if (attempts === 1) {
        return { atoms: [
          { type: "definition", quote: "改写过的引文一", messageId: "m00002" },
          { type: "definition", quote: "改写过的引文二", messageId: "m00002" },
          { type: "definition", quote: "改写过的引文三", messageId: "m00002" }
        ] };
      }
      return { atoms: fixture.ATOMS.slice() };
    }
  });
  var result = await evidenceExtractor.extractChunkWithRetry(chunk, context);
  assert.strictEqual(attempts, 2, "the chunk is extracted twice");
  assert.ok(result.atoms.length >= 5, "the retry's atoms are kept");
});

scenario("a clean chunk is not retried", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  var chunk = chunks[0];
  var attempts = 0;
  var context = ctxFor({
    payload: function () {
      attempts += 1;
      return { atoms: fixture.ATOMS.slice() };
    }
  });
  await evidenceExtractor.extractChunkWithRetry(chunk, context);
  assert.strictEqual(attempts, 1, "one call is enough when the quotes check out");
});

scenario("atoms repeated across chunks are deduplicated", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  // Force several chunks so the overlap really repeats the same atoms.
  var many = evidenceExtractor.chunkMessages(LESSON.messages, { targetTokens: 40, maxTokens: 60, overlapTurns: 1 });
  var result = await evidenceExtractor.extractAll(many.length ? many : chunks, ctxFor());
  var keys = {};
  result.atoms.forEach(function (atom) {
    var key = atom.messageId + "|" + atom.quote;
    assert.ok(!keys[key], "no duplicate atom survives: " + key);
    keys[key] = true;
  });
  assert.strictEqual(result.atoms.length, fixture.ATOMS.length, "the eight fixture atoms are kept once each");
});

scenario("atom ids are unique across the whole lesson", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  var result = await evidenceExtractor.extractAll(chunks, ctxFor());
  var seen = {};
  result.atoms.forEach(function (atom) {
    assert.ok(!seen[atom.atomId], "atom ids are unique: " + atom.atomId);
    seen[atom.atomId] = true;
  });
});

scenario("a failed model call is reported instead of throwing", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  var context = ctxFor({ extra: { requestJson: async function () { return { ok: false, reason: "schema_invalid", raw: "{" }; } } });
  var result = await evidenceExtractor.extractChunk(chunks[0], context);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, "schema_invalid");
});

scenario("the extractor is told the course's concept names", async function () {
  var chunks = evidenceExtractor.chunkMessages(LESSON.messages, {});
  var seen = null;
  var context = ctxFor({
    extra: {
      vocabulary: { names: ["使用 as 捕获子模式", "列表推导式"] },
      requestJson: async function (request) {
        seen = request.userContent;
        return { ok: true, value: { atoms: fixture.ATOMS.slice() } };
      }
    }
  });
  await evidenceExtractor.extractChunk(chunks[0], context);
  assert.ok(seen.indexOf("使用 as 捕获子模式") >= 0, "the course vocabulary reaches the prompt");
  assert.ok(seen.indexOf("列表推导式") >= 0, "all of it does");
  assert.ok(seen.indexOf("conceptHints") >= 0 || seen.indexOf("概念名") >= 0, "and the model is told what to do with it");
});

Promise.all(pending).then(function () {
  console.log("v4 evidence extractor smoke: PASS");
}, function (error) {
  console.error("v4 evidence extractor smoke: FAIL");
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
