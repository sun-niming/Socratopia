"use strict";

// Post-class notes 2.0 — the v4 data contract.
//
// The guards here are what the hard gates are computed over, so they have to
// reject the same things the gates reject: a quote that is not verbatim, a
// dossier without its minimum slot set, a gap that hides an empty slot.
//
//   node resources/server/lib/post-class-notes/v4/schema-smoke-test.js

var assert = require("assert");
var prompts = require("./prompts.js");
var schema = require("./schema.js");
var fixture = require("./fixtures/lesson.js");

function scenario(name, body) {
  try {
    body();
    console.log("  ok   " + name);
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}

console.log("v4 schema smoke:");

var MESSAGES = [
  { messageId: "m00002", text: fixture.QUOTES.definition, speaker: "tutor" },
  { messageId: "m00005", text: fixture.QUOTES.mechanism + fixture.QUOTES.condition, speaker: "tutor" }
];

var MESSAGE_TABLE = {};
MESSAGES.forEach(function (message) { MESSAGE_TABLE[message.messageId] = message; });

function atomsOf(list, extra) {
  return schema.validateAtoms(list, Object.assign({
    messageById: MESSAGE_TABLE,
    knownMessageIds: Object.keys(MESSAGE_TABLE)
  }, extra || {}));
}

// --- atoms ------------------------------------------------------------------

scenario("a verbatim atom survives validation", function () {
  var result = atomsOf([{ type: "definition", quote: fixture.QUOTES.definition, messageId: "m00002", speaker: "tutor", salience: 4 }]);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.atoms.length, 1);
  assert.strictEqual(result.atoms[0].type, "definition");
  assert.strictEqual(result.atoms[0].salience, 4);
  assert.ok(/^ev_\d{6}$/.test(result.atoms[0].atomId), "atom ids are dense and stable: " + result.atoms[0].atomId);
});

scenario("a quote that is not a substring of its message is dropped", function () {
  var result = atomsOf([
    { type: "definition", quote: "as 把整块匹配结果绑定给一个名字。", messageId: "m00002" }
  ]);
  assert.strictEqual(result.atoms.length, 0, "the rewritten quote is not evidence");
  assert.strictEqual(result.dropped.quote, 1);
});

scenario("whitespace differences do not break a verbatim quote", function () {
  var result = atomsOf([{ type: "definition", quote: "as 将已经匹配成功的子模式\n整体绑定给一个名字。", messageId: "m00002" }]);
  assert.strictEqual(result.atoms.length, 1, "a re-wrapped quote is still verbatim");
});

scenario("an atom pointing at an unknown message is dropped", function () {
  var result = atomsOf([{ type: "definition", quote: "x", messageId: "m99999" }]);
  assert.strictEqual(result.atoms.length, 0);
  assert.strictEqual(result.dropped.message, 1);
});

scenario("an unknown type falls back to definition", function () {
  var result = atomsOf([{ type: "gibberish", quote: fixture.QUOTES.definition, messageId: "m00002" }]);
  assert.strictEqual(result.atoms[0].type, "definition");
});

scenario("a duplicate quote keeps the more salient atom", function () {
  var result = atomsOf([
    { type: "definition", quote: fixture.QUOTES.definition, messageId: "m00002", salience: 2 },
    { type: "definition", quote: fixture.QUOTES.definition, messageId: "m00002", salience: 5 }
  ]);
  assert.strictEqual(result.atoms.length, 1);
  assert.strictEqual(result.atoms[0].salience, 5);
});

scenario("more than forty atoms are truncated by salience", function () {
  var many = [];
  var corpus = "";
  for (var i = 0; i < 50; i++) {
    var quote = "例子" + i + "：这是第" + i + "个课堂例子的完整陈述，用来把原子数量推到上限之上。";
    corpus += quote + "\n";
    many.push({ type: "example", quote: quote, messageId: "m00001", salience: (i % 5) + 1 });
  }
  var table = { m00001: { messageId: "m00001", text: corpus, speaker: "tutor" } };
  var result = schema.validateAtoms(many, { messageById: table, knownMessageIds: ["m00001"] });
  assert.strictEqual(result.atoms.length, schema.MAX_ATOMS_PER_CHUNK);
  assert.strictEqual(result.truncated, 10);
  assert.ok(result.atoms[0].salience >= result.atoms[result.atoms.length - 1].salience, "the truncation keeps the salient atoms");
});

scenario("a tutor-relayed textbook quote is not a textbook quote", function () {
  var result = atomsOf([{ type: "textbook_quote", quote: fixture.QUOTES.definition, messageId: "m00002", speaker: "tutor" }]);
  assert.strictEqual(result.atoms[0].type, "definition", "it is demoted to a classroom quote");
  assert.strictEqual(result.atoms[0].sourceType, "classroom_quote");
});

scenario("a page outside the textbook range is dropped", function () {
  var result = atomsOf([{ type: "definition", quote: fixture.QUOTES.definition, messageId: "m00002", page: 900 }], { maxPage: 100 });
  assert.strictEqual(result.atoms[0].page, null);
});

// --- dossiers ---------------------------------------------------------------

scenario("a dossier keeps its slots", function () {
  var dossier = schema.normalizeDossier(fixture.dossierPayload());
  assert.strictEqual(dossier.conceptId, "pattern-capture");
  assert.strictEqual(dossier.mechanism.steps.length, 4);
  assert.strictEqual(dossier.checks.length, 2);
  assert.strictEqual(dossier.sources.length, 8);
  assert.strictEqual(dossier.learnerVoice[0].quote, fixture.QUOTES.learnerExplanation);
  assert.strictEqual(dossier.textbookAnchor.page, 59);
});

scenario("the core minimum slot set is recognised", function () {
  var dossier = schema.normalizeDossier(fixture.dossierPayload());
  var state = schema.coreSlotState(dossier);
  assert.strictEqual(state.complete, true, "the fixture dossier is complete");
  assert.strictEqual(state.checks.oneLine, true);
  assert.strictEqual(state.checks.sources, true);
});

scenario("a dossier without checks or sources is not complete", function () {
  var payload = fixture.dossierPayload();
  payload.checks = [];
  payload.sources = [];
  var dossier = schema.normalizeDossier(payload);
  var state = schema.coreSlotState(dossier);
  assert.strictEqual(state.complete, false);
  var validity = schema.validateDossier(dossier);
  assert.strictEqual(validity.ok, false);
  assert.ok(validity.errors.some(function (error) { return /checks/.test(error); }));
});

scenario("an empty slot that is not declared as a gap is reported", function () {
  var payload = fixture.dossierPayload();
  payload.why = "";
  payload.gaps = [];
  var dossier = schema.normalizeDossier(payload);
  var honesty = schema.gapHonesty(dossier);
  assert.ok(honesty.empty.indexOf("why") >= 0, "the missing why is detected");
});

scenario("a declared gap that still carries content is reported", function () {
  var payload = fixture.dossierPayload();
  payload.gaps = ["why"];
  var dossier = schema.normalizeDossier(payload);
  var honesty = schema.gapHonesty(dossier);
  assert.ok(honesty.undeclared.indexOf("why") >= 0, "a gap that hides content is detected");
});

scenario("filler phrases are detected", function () {
  assert.strictEqual(schema.hasBannedFiller("这个概念讲清楚了 as 的绑定范围"), null);
  assert.ok(schema.hasBannedFiller("本概念很重要，as 很重要"));
  assert.ok(schema.hasBannedFiller("这是本章重点"));
});

// --- notes ------------------------------------------------------------------

scenario("a note keeps its structure", function () {
  var note = schema.normalizeNote({
    conversationId: "c1",
    lesson: { title: "t", oneLine: "one", narrative: "n", mentalModel: [{ conceptId: "x", relation: "r" }] },
    concepts: [fixture.dossierPayload()],
    supporting: [{ title: "s", oneLine: "sl", atomIds: ["ev_000001"] }],
    openQuestions: [{ question: "q", reason: "r" }],
    learnerProfile: { strengths: ["st"], misconceptions: [{ belief: "b", corrected: true }], nextSteps: ["n"] },
    review: { items: [{ conceptId: "x", type: "recall", prompt: "p", answer: "a" }] },
    provenance: { sourceHash: "sha256:x", messageCount: 10, generatedAt: 5, promptVersion: prompts.PROMPT_VERSION }
  });
  assert.strictEqual(note.schemaVersion, 4);
  assert.strictEqual(note.concepts.length, 1);
  assert.strictEqual(note.supporting[0].atomIds[0], "ev_000001");
  assert.strictEqual(note.review.items[0].type, "recall");
  assert.strictEqual(note.learnerProfile.misconceptions[0].corrected, true);
  assert.strictEqual(note.provenance.promptVersion, prompts.PROMPT_VERSION);
});

scenario("a review item with an unknown type falls back to recall", function () {
  var item = schema.normalizeReviewItem({ conceptId: "x", type: "nonsense", prompt: "p", answer: "a" }, 0, "x");
  assert.strictEqual(item.type, "recall");
  assert.strictEqual(item.itemId, "rv_x_01");
});

scenario("a gap entry keeps its reason", function () {
  var parsed = schema.parseGap("mechanism: 没有足够证据");
  assert.strictEqual(parsed.slot, "mechanism");
  assert.strictEqual(parsed.reason, "没有足够证据");
  assert.deepStrictEqual(schema.gapSlots(["mechanism: 没有足够证据", "why"]), ["mechanism", "why"]);
});

console.log("v4 schema smoke: PASS");
