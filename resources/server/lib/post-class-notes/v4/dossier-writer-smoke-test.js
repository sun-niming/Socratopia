"use strict";

// Post-class notes 2.0 — stage 3: dossier synthesis.
//
// The writer's job is not to make a good dossier; it is to make a *true*
// one.  These assertions cover the slot contract, the thin-dossier rule, the
// single targeted repair, and the two deletions that matter: a quote that is
// not verbatim, and a code example that never appeared in the classroom.
//
//   node resources/server/lib/post-class-notes/v4/dossier-writer-smoke-test.js

var assert = require("assert");
var ingest = require("./ingest.js");
var schema = require("./schema.js");
var dossierWriter = require("./dossier-writer.js");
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

console.log("v4 dossier writer smoke:");

var LESSON = ingest.normalizeMessages(fixture.MESSAGES);

var ATOMS = fixture.ATOMS.map(function (atom, index) {
  return Object.assign({}, atom, { atomId: "ev_" + String(index + 1).padStart(6, "0") });
});

var CONCEPT = {
  conceptId: "pattern-capture",
  title: "模式匹配：as 与捕获变量",
  aliases: ["as 捕获子模式"],
  atomIds: ATOMS.map(function (atom) { return atom.atomId; }),
  reason: "本课的起点概念",
  prerequisites: []
};

function ctx(overrides) {
  var opts = overrides || {};
  return Object.assign({
    language: "chinese",
    limits: { dossierMaxTokens: 1800, dossierTimeoutMs: 120000 },
    textbookCards: [],
    messageById: LESSON.messageById,
    peers: [],
    requestJson: async function () {
      var payload = typeof opts.payload === "function" ? opts.payload() : (opts.payload || fixture.dossierPayload());
      return { ok: true, value: payload, raw: JSON.stringify(payload) };
    }
  }, opts.extra || {});
}

async function main() {
  // --- the happy path -------------------------------------------------------

  await scenario("a complete dossier comes back with every slot", async function () {
    var result = await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx());
    assert.ok(result.dossier, "a dossier was written");
    assert.strictEqual(result.dossier.conceptId, "pattern-capture");
    assert.strictEqual(result.dossier.mechanism.steps.length, 4);
    assert.strictEqual(result.dossier.checks.length, 2);
    assert.strictEqual(result.ok, true, "no problems remain: " + JSON.stringify(result.problems));
  });

  await scenario("the dossier body carries the eight slots", async function () {
    var result = await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx());
    var body = schema.dossierBodyText(result.dossier);
    assert.ok(body.indexOf("as 将已经匹配成功的子模式整体绑定给一个名字") >= 0, "the definition is in the body");
    assert.ok(body.indexOf("把第二个 Point 对象本身绑定给 p2") >= 0, "the mechanism is in the body");
    assert.ok(body.indexOf("我以为 as 会覆盖内层捕获") >= 0, "the misconception is in the body");
    assert.ok(body.indexOf("表示 Point(x2, y2) 匹配到的结果") >= 0, "the learner's own words are in the body");
    assert.ok(body.indexOf("教材第 59 页") >= 0, "the textbook anchor is in the body");
    assert.ok(body.length >= 180, "the body clears the depth floor: " + body.length);
  });

  // --- the thin rule --------------------------------------------------------

  await scenario("a concept with fewer than three atoms becomes a thin dossier", async function () {
    var thin = ATOMS.slice(0, 2);
    var result = await dossierWriter.writeDossier(
      { conceptId: "thin", title: "薄概念", atomIds: thin.map(function (atom) { return atom.atomId; }) },
      thin,
      ctx()
    );
    assert.strictEqual(result.dossier.status, "thin");
    assert.ok(result.dossier.gaps.indexOf("mechanism") >= 0, "the missing slots are declared");
    assert.ok(result.dossier.gaps.indexOf("checks") >= 0);
    assert.ok(result.dossier.confidence < 0.5, "and the dossier is not confident");
    assert.strictEqual(result.dossier.workedExample, null, "the example is dropped");
    assert.strictEqual(result.dossier.checks.length, 0, "the invented checks are dropped");
  });

  await scenario("a concept with a textbook card is not thin", async function () {
    var thin = ATOMS.slice(0, 2);
    var result = await dossierWriter.writeDossier(
      { conceptId: "thin", title: "薄概念", atomIds: thin.map(function (atom) { return atom.atomId; }) },
      thin,
      ctx({ extra: { textbookCards: [{ cardId: "card-thin", conceptId: "thin", title: "薄概念", summary: "教材里对应的一页卡片摘要。", sourcePages: [59] }] } })
    );
    assert.notStrictEqual(result.dossier.status, "thin", "the textbook card rescues the dossier");
  });

  // --- fabrication is deleted -----------------------------------------------

  await scenario("a quote that is not verbatim is caught", async function () {
    var payload = fixture.dossierPayload();
    payload.learnerVoice[0].quote = "学习者其实说了一句完全不同的话";
    var result = await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx({ payload: payload }));
    assert.ok(result.problems.some(function (problem) { return /not a verbatim substring/.test(problem); }), "the problem is reported");
  });

  await scenario("a code example that never appeared in the classroom is deleted", async function () {
    var payload = fixture.dossierPayload();
    payload.workedExample.code = "def invented_example(x):\n    return x * 2";
    var result = await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx({ payload: payload }));
    assert.strictEqual(result.dossier.workedExample, null, "the invented code is not shipped");
    assert.ok(result.dossier.gaps.some(function (gap) { return /code_not_in_classroom/.test(gap); }), "and the gap says why");
  });

  await scenario("classroom code is kept", function () {
    var corpus = dossierWriter.classroomCorpus({ messageById: LESSON.messageById, textbookCards: [] });
    assert.strictEqual(dossierWriter.codeIsSupported("case (Point(x1, y1), Point(x2, y2) as p2):", corpus), true);
    assert.strictEqual(dossierWriter.codeIsSupported("def never_said():\n    return 1", corpus), false);
  });

  // --- the single repair ----------------------------------------------------

  await scenario("a broken dossier is repaired exactly once", async function () {
    var calls = 0;
    var payload = fixture.dossierPayload();
    payload.sources = [];
    var result = await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx({
      payload: function () {
        calls += 1;
        return payload;
      }
    }));
    assert.strictEqual(calls, 2, "one write plus one repair");
    assert.ok(result.problems.length > 0, "the unresolved problem is reported: " + JSON.stringify(result.problems));
  });

  await scenario("the repair receives the failing fields", async function () {
    var seen = null;
    var payload = fixture.dossierPayload();
    payload.sources = [];
    await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx({
      payload: payload,
      extra: {
        requestJson: async function (request) {
          if (request.stage === "repair") seen = request.userContent;
          return { ok: true, value: payload, raw: "" };
        }
      }
    }));
    assert.ok(seen, "the repair was called");
    assert.ok(seen.indexOf("# problems") >= 0, "and it was told what is wrong");
    assert.ok(seen.indexOf("sources") >= 0, "including the failing field");
  });

  // --- per concept isolation ------------------------------------------------

  await scenario("a failing concept does not affect another concept", async function () {
    var failing = { conceptId: "broken", title: "坏概念", atomIds: ATOMS.map(function (atom) { return atom.atomId; }) };
    var results = await Promise.all([
      dossierWriter.writeDossier(failing, ATOMS, ctx({
        payload: function () { var payload = fixture.dossierPayload(); payload.sources = []; return payload; }
      })),
      dossierWriter.writeDossier(CONCEPT, ATOMS, ctx())
    ]);
    assert.ok(results[1].dossier, "the healthy concept still has a dossier");
    assert.strictEqual(results[1].dossier.conceptId, "pattern-capture");
  });

  // --- the identity belongs to the plan -------------------------------------

  await scenario("a model that renames the concept cannot break the join", async function () {
    var payload = fixture.dossierPayload();
    payload.conceptId = "as_捕获子模式";
    payload.title = "使用 as 捕获已匹配的子模式";
    var result = await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx({ payload: payload }));
    assert.strictEqual(result.dossier.conceptId, "pattern-capture", "the plan keeps the identity");
    assert.strictEqual(result.conceptId, "pattern-capture");
  });

  await scenario("a concept the model never wrote still gets a row", async function () {
    var result = await dossierWriter.writeDossier(CONCEPT, ATOMS, ctx({
      payload: function () { return { nonsense: true }; }
    }));
    assert.ok(result.dossier, "the concept is still published");
    assert.strictEqual(result.dossier.conceptId, "pattern-capture");
    assert.strictEqual(result.dossier.title, CONCEPT.title);
    assert.strictEqual(result.partial, true);
    assert.ok(result.dossier.gaps.length > 0, "and it says what is missing");
  });

  console.log("v4 dossier writer smoke: PASS");
}

main().catch(function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
