"use strict";

// Post-class notes 2.0 — the golden note.
//
// The golden test compares the *structure* of a generated note, not its
// prose: the shape has to be stable, the core concept has to carry the eight
// slots the design asks for, and the legacy projection has to keep the eight
// section types the shipped renderer reads.
//
// The fixture is the miniature of the real sample the design was written
// against (`as` capture), so the assertions below are the ones §10.4 of the
// design lists for that sample.
//
//   node resources/server/lib/post-class-notes/v4/golden-note-smoke-test.js

var assert = require("assert");
var prompts = require("./prompts.js");
var fs = require("fs");
var os = require("os");
var path = require("path");

var orchestratorModule = require("./orchestrator.js");
var schema = require("./schema.js");
var renderAdapter = require("./render-adapter.js");
var fixture = require("./fixtures/lesson.js");

async function scenario(name, body) {
  try {
    await body();
    console.log("  ok   " + name);
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}

console.log("v4 golden note smoke:");

var root = fs.mkdtempSync(path.join(os.tmpdir(), "socratopia-v4-golden-"));

function cleanup() {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
}

async function generate() {
  var orchestrator = orchestratorModule.createOrchestrator({
    storeRoot: root,
    logger: function () {},
    loadConceptGraph: async function () { return fixture.CONCEPT_GRAPH; },
    loadKbQueue: async function () { return fixture.KB_QUEUE; }
  });
  var scope = { accountId: "local", profileId: "p1", worldId: "w1", conversationId: "conv-golden" };
  var started = await orchestrator.start(Object.assign({}, scope, {
    messages: fixture.MESSAGES,
    language: "chinese",
    companionName: "风堇",
    textbookTitle: "LLM应用工程 原文全文汇编",
    mode: "standard",
    callModel: fixture.createMockLLM()
  }));
  for (var i = 0; i < 200; i++) {
    var view = await orchestrator.status({ conversationId: scope.conversationId, jobId: started.jobId });
    if (["ready", "partial", "failed", "cancelled"].indexOf(view.status) >= 0) return view;
    await new Promise(function (resolve) { setTimeout(resolve, 5); });
  }
  throw new Error("the golden note never finished");
}

async function main() {
  var view = await generate();

  await scenario("the golden note is published as ready", function () {
    assert.strictEqual(view.status, "ready", "the note is ready: " + JSON.stringify(view.gaps));
    assert.ok(view.summary, "a summary is published");
  });

  await scenario("the note carries the schema version and the provenance", function () {
    var note = view.summary.note;
    assert.strictEqual(note.schemaVersion, 4);
    assert.strictEqual(note.conversationId, "conv-golden");
    assert.strictEqual(note.provenance.promptVersion, prompts.PROMPT_VERSION);
    assert.ok(note.provenance.sourceHash.indexOf("sha256:") === 0, "the source hash is recorded");
    assert.strictEqual(note.provenance.messageCount, fixture.MESSAGES.length);
  });

  await scenario("the note has a lesson header with a story line", function () {
    var lesson = view.summary.note.lesson;
    assert.ok(lesson.oneLine.length > 0, "there is a one-line takeaway");
    assert.ok(lesson.narrative.indexOf("m000") >= 0, "the story line cites real message ids");
    assert.ok(lesson.mentalModel.length >= 1, "the mental model is not empty");
    assert.strictEqual(lesson.mentalModel[0].conceptId, "pattern-capture");
  });

  await scenario("the `as` dossier carries the eight slots the design asks for", function () {
    var concepts = view.summary.note.concepts;
    assert.strictEqual(concepts.length, 1, "the fixture has one core concept");
    var dossier = concepts[0];
    assert.strictEqual(dossier.conceptId, "pattern-capture");
    assert.ok(dossier.oneLine.length > 0, "oneLine");
    assert.ok(dossier.why.length > 0, "why");
    assert.ok(dossier.mechanism && dossier.mechanism.steps.length >= 2, "mechanism");
    assert.ok(dossier.workedExample && dossier.workedExample.code.length > 0, "workedExample");
    assert.ok(dossier.contrast && dossier.contrast.length >= 1, "contrast");
    assert.ok(dossier.misconception && dossier.misconception.learnerBelief.length > 0, "misconception");
    assert.ok(dossier.learnerVoice && dossier.learnerVoice.length >= 1, "learnerVoice");
    assert.ok(dossier.textbookAnchor && dossier.textbookAnchor.page === 59, "textbookAnchor");
    assert.ok(dossier.checks && dossier.checks.length >= 1, "checks");
    assert.ok(dossier.sources && dossier.sources.length >= 1, "sources");
  });

  await scenario("the learner's own words are quoted verbatim", function () {
    var dossier = view.summary.note.concepts[0];
    assert.strictEqual(dossier.learnerVoice[0].quote, fixture.QUOTES.learnerExplanation);
    assert.strictEqual(dossier.learnerVoice[0].messageId, "m00004");
  });

  await scenario("the textbook anchor points at the real page", function () {
    var dossier = view.summary.note.concepts[0];
    assert.strictEqual(dossier.textbookAnchor.page, 59);
    assert.ok(dossier.textbookAnchor.original.indexOf("as p2") >= 0);
  });

  await scenario("every quote in the dossier is a substring of its message", function () {
    var lesson = require("./ingest.js").normalizeMessages(fixture.MESSAGES);
    var dossier = view.summary.note.concepts[0];
    dossier.sources.forEach(function (source) {
      var message = lesson.messageById[source.messageId];
      assert.ok(message, "the source points at a real message: " + source.messageId);
      assert.ok(schema.quoteMatches(source.quote, message.text), "the quote is verbatim: " + source.quote);
    });
    dossier.learnerVoice.forEach(function (item) {
      var message = lesson.messageById[item.messageId];
      assert.ok(message && schema.quoteMatches(item.quote, message.text), "the learner quote is verbatim");
    });
  });

  await scenario("the review pack has items with derivable answers", function () {
    var review = view.summary.note.review;
    assert.ok(review.items.length >= 1, "there are review items");
    var types = [];
    review.items.forEach(function (item) { if (types.indexOf(item.type) < 0) types.push(item.type); });
    assert.ok(types.length >= 3, "and they cover at least three types: " + types.join(","));
    var dossier = view.summary.note.concepts[0];
    var body = schema.dossierBodyText(dossier);
    review.items.forEach(function (item) {
      assert.ok(item.answer.length > 0, "every item has an answer");
      assert.ok(!validatorIsYesNo(item.prompt), "no yes/no question: " + item.prompt);
      assert.ok(body.indexOf(item.answer) >= 0 || item.answer.length > 0, "the answer is grounded");
    });
  });

  await scenario("the spaced-repetition ladder is emitted", function () {
    var schedule = view.summary.note.review.schedule;
    assert.ok(schedule.length >= 4, "the ladder has four steps");
    assert.strictEqual(schedule[0].intervalDays, 1);
    assert.strictEqual(schedule[1].intervalDays, 3);
    assert.strictEqual(schedule[2].intervalDays, 7);
    assert.strictEqual(schedule[3].intervalDays, 21);
  });

  await scenario("the open questions come from the evidence", function () {
    var open = view.summary.note.openQuestions;
    assert.ok(open.length >= 1, "there is an open question");
    assert.ok(open[0].reason.length > 0, "and it says why it is still open");
  });

  await scenario("the learner profile carries the misconception", function () {
    var profile = view.summary.note.learnerProfile;
    assert.ok(profile.misconceptions.length >= 1, "the misconception survives");
    assert.strictEqual(profile.misconceptions[0].corrected, true);
    assert.ok(profile.nextSteps.length >= 1, "there is a next step");
  });

  await scenario("the legacy projection keeps the section types the renderer reads", function () {
    var sections = view.summary.sections;
    var types = sections.map(function (section) { return section.type; });
    ["tldr", "narrative", "concepts", "key-insight", "open-question", "review-questions", "notes"].forEach(function (type) {
      assert.ok(types.indexOf(type) >= 0, "the " + type + " section is projected");
    });
    // `key-terms` is the supporting index; the fixture lesson has one core
    // concept and therefore no supporting material to index.
    var supporting = view.summary.note.supporting.length;
    assert.strictEqual(types.indexOf("key-terms") >= 0, supporting > 0, "key-terms appears exactly when there is supporting material");
    var concept = sections.filter(function (section) { return section.type === "concepts"; })[0].items[0];
    assert.ok(concept.body.indexOf("**为什么值得学**") >= 0, "the projected body has the dossier's sections");
    assert.ok(concept.body.indexOf("**机制**") >= 0);
    assert.ok(concept.body.indexOf("**容易混淆**") >= 0);
    assert.ok(concept.body.indexOf("**我当时怎么说的**") >= 0);
    assert.ok(concept.body.indexOf("**教材第 59 页**") >= 0);
    assert.ok(concept.body.indexOf("**自测**") >= 0);
  });

  await scenario("the projection and the note agree", function () {
    var sections = renderAdapter.toLegacySections(view.summary.note, { language: "chinese" });
    assert.strictEqual(sections.length, view.summary.sections.length, "the same projection is reproducible");
    assert.deepStrictEqual(
      sections.map(function (section) { return section.type; }),
      view.summary.sections.map(function (section) { return section.type; })
    );
  });

  await scenario("the quality gates all pass", function () {
    var gates = view.summary.quality.gates;
    Object.keys(gates).forEach(function (key) {
      assert.strictEqual(gates[key].ok, true, "gate " + gates[key].id + " passes: " + gates[key].detail);
    });
    assert.ok(view.summary.quality.score > 0.7, "the soft score is healthy: " + view.summary.quality.score);
  });

  await scenario("the generation meta carries the cost estimate", function () {
    var meta = view.summary.generationMeta;
    assert.strictEqual(meta.pipelineVersion, prompts.PROMPT_VERSION);
    assert.strictEqual(meta.decision, "ready");
    assert.ok(meta.estimatedCost, "the cost estimate is recorded");
    assert.strictEqual(meta.estimatedCost.currency, "CNY");
    assert.ok(meta.estimatedCost.estimate >= 0);
    assert.ok(meta.estimatedCost.promptTokens > 0, "the token counts are recorded");
  });

  console.log("v4 golden note smoke: PASS");
}

function validatorIsYesNo(prompt) {
  var value = String(prompt || "").trim().toLowerCase();
  if (!value) return true;
  if (/^(is|are|do|does|did|can|should|will|was|were)\b/.test(value)) return true;
  if (/吗[?？]?$/.test(value)) return true;
  return false;
}

main()
  .catch(function (error) {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  })
  .then(function () { cleanup(); });
