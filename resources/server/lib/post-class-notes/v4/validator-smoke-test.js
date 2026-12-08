"use strict";

// Post-class notes 2.0 — the publish gate.
//
// Every hard gate gets a passing case and a failing case.  The failing cases
// are the point: the v3 note that shipped with 54 one-line cards scored 0.84
// precisely because nothing in the quality model could say "this is hollow".
// Here, a hollow note must fail.
//
//   node resources/server/lib/post-class-notes/v4/validator-smoke-test.js

var assert = require("assert");
var prompts = require("./prompts.js");
var ingest = require("./ingest.js");
var schema = require("./schema.js");
var validator = require("./validator.js");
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

console.log("v4 validator smoke:");

var LESSON = ingest.normalizeMessages(fixture.MESSAGES);

var ATOMS = fixture.ATOMS.map(function (atom, index) {
  return Object.assign({}, atom, { atomId: "ev_" + String(index + 1).padStart(6, "0") });
});

var CORPUS = LESSON.messages.map(function (message) { return message.text; }).join("\n");

function dossierFor(overrides) {
  var payload = fixture.dossierPayload();
  var dossier = schema.normalizeDossier(payload);
  return Object.assign(dossier, overrides || {});
}

function noteFor(dossiers, overrides) {
  var note = {
    schemaVersion: 4,
    conversationId: "c1",
    textbook: { id: "KUnc", title: "LLM应用工程 原文全文汇编" },
    lesson: {
      title: "模式匹配、函数对象与名称查找",
      oneLine: "这节课把「as 绑定什么」讲清楚。",
      narrative: "起点（m00000）。卡点（m00004）。收束（m00009）。",
      mentalModel: [{ conceptId: "pattern-capture", relation: "先分清 as 与裸名字" }],
      durationMin: 10,
      teachingTurns: 5
    },
    concepts: dossiers || [dossierFor()],
    supporting: [{ title: "PEP 8 命名", oneLine: "命名风格约定。", atomIds: [] }],
    openQuestions: [{ question: "as 在嵌套模式里绑定哪一层？", reason: "后面再讲" }],
    learnerProfile: {
      strengths: ["学习者自己说出了 p2 是整块对象"],
      misconceptions: [{ belief: "我以为 as 会覆盖内层捕获", corrected: true }],
      nextSteps: ["把 as 与裸名字的区别写成对照表"]
    },
    review: {
      items: [
        { itemId: "rv_1", conceptId: "pattern-capture", type: "recall", prompt: "不看笔记，说出 as 是什么。", answer: "as 将已经匹配成功的子模式整体绑定给一个名字。", difficulty: 1 },
        { itemId: "rv_2", conceptId: "pattern-capture", type: "explain", prompt: "解释 as 怎么运作。", answer: "输入先按外层模式匹配。", difficulty: 2 },
        { itemId: "rv_3", conceptId: "pattern-capture", type: "apply", prompt: "给定输入，p2 是什么？", answer: "p2 是第二个 Point", difficulty: 2 }
      ],
      schedule: []
    },
    gaps: [],
    quality: {},
    provenance: { sourceHash: "sha256:x", messageCount: 10, generatedAt: 5, promptVersion: prompts.PROMPT_VERSION, model: "mock" }
  };
  return schema.normalizeNote(Object.assign(note, overrides || {}));
}

var PLAN = {
  core: [{ conceptId: "pattern-capture", title: "模式匹配：as 与捕获变量", atomIds: ATOMS.map(function (atom) { return atom.atomId; }), reason: "起点", prerequisites: [] }],
  supporting: [],
  deferred: []
};

var CTX = { messageById: LESSON.messageById, corpus: CORPUS, judgedClaims: [] };

function validate(note, atoms, plan, ctx) {
  return validator.validateNote(note, atoms || ATOMS, plan || PLAN, Object.assign({}, CTX, ctx || {}));
}

function gateOf(result, id) {
  var keys = Object.keys(result.gates);
  for (var i = 0; i < keys.length; i++) {
    if (result.gates[keys[i]].id === id) return result.gates[keys[i]];
  }
  throw new Error("no gate " + id);
}

// --- the happy path ---------------------------------------------------------

scenario("a complete, faithful note is ready", function () {
  var result = validate(noteFor());
  assert.strictEqual(result.status, "ready", "the note passes: " + JSON.stringify(result.gaps, null, 2));
  assert.ok(result.score > 0.7, "and it scores well: " + result.score);
  Object.keys(result.gates).forEach(function (key) {
    assert.strictEqual(result.gates[key].ok, true, "gate " + result.gates[key].id + " passes: " + result.gates[key].detail);
  });
});

scenario("the v3 hollow note would fail here", function () {
  // One sentence per topic, no mechanism, no quotes — the exact shape that
  // scored 0.84 under the v3 model.
  var hollow = [];
  for (var i = 0; i < 20; i++) {
    hollow.push(schema.normalizeDossier({
      conceptId: "topic-" + i,
      title: "主题 " + i,
      oneLine: "主题 " + i + " 的定义。",
      sources: [{ messageId: "m00002", quote: fixture.QUOTES.definition }]
    }));
  }
  var note = noteFor(hollow, {
    review: { items: [{ itemId: "rv_1", conceptId: "topic-0", type: "recall", prompt: "主题 0 是什么？", answer: "主题 0 的定义。", difficulty: 1 }], schedule: [] }
  });
  var result = validate(note, ATOMS, { core: hollow.map(function (dossier) { return { conceptId: dossier.conceptId }; }), supporting: [], deferred: [] });
  assert.strictEqual(result.status, "partial", "a hollow note never reaches ready");
  assert.strictEqual(gateOf(result, "G6").ok, false, "the depth gate catches it");
  assert.strictEqual(gateOf(result, "G3").ok, false, "and so does the slot gate");
});

// --- G1: schema -------------------------------------------------------------

scenario("G1 fails when the note has no concepts", function () {
  var result = validate(noteFor([], { lesson: { title: "t", oneLine: "x", narrative: "n", mentalModel: [] } }));
  assert.strictEqual(result.status, "failed");
  assert.strictEqual(gateOf(result, "G1").ok, false);
});

// --- G2: core coverage ------------------------------------------------------

scenario("G2 fails when a planned core concept has no dossier", function () {
  var plan = Object.assign({}, PLAN, {
    core: PLAN.core.concat([{ conceptId: "missing-one", title: "缺失概念", atomIds: [], reason: "", prerequisites: [] }])
  });
  var result = validate(noteFor(), ATOMS, plan);
  assert.strictEqual(gateOf(result, "G2").ok, false);
  assert.ok(gateOf(result, "G2").value < 1);
});

// --- G3: slot completeness --------------------------------------------------

scenario("G3 fails when a dossier is missing its minimum slots", function () {
  var thin = dossierFor({ checks: [], sources: [] });
  var result = validate(noteFor([thin]));
  assert.strictEqual(gateOf(result, "G3").ok, false);
});

// --- G4: citation fidelity --------------------------------------------------

scenario("G4 fails when a learner quote is not verbatim", function () {
  var broken = dossierFor({ learnerVoice: [{ quote: "学习者其实说了别的话", messageId: "m00004", note: "" }] });
  var result = validate(noteFor([broken]));
  assert.strictEqual(gateOf(result, "G4").ok, false);
  assert.ok(/verbatim/.test(gateOf(result, "G4").detail));
});

scenario("G4 fails when a source points at an unknown message", function () {
  var broken = dossierFor({ sources: [{ messageId: "m99999", quote: "x" }] });
  var result = validate(noteFor([broken]));
  assert.strictEqual(gateOf(result, "G4").ok, false);
});

// --- G5: key evidence utilization -------------------------------------------

scenario("G5 fails when a high-salience atom is used nowhere", function () {
  var orphanA = Object.assign({}, ATOMS[6], { atomId: "ev_999998", quote: "一条没有任何档案引用的关键证据甲。", messageId: "m00008" });
  var orphanB = Object.assign({}, ATOMS[7], { atomId: "ev_999999", quote: "一条没有任何档案引用的关键证据乙。", messageId: "m00009" });
  var result = validate(noteFor(), ATOMS.concat([orphanA, orphanB]));
  assert.strictEqual(gateOf(result, "G5").ok, false, "two unused high-salience atoms drop the ratio below 0.85");
  assert.ok(gateOf(result, "G5").detail.indexOf("ev_999999") >= 0, "the unused atom is named: " + gateOf(result, "G5").detail);
});

scenario("G5 passes when every high-salience atom is cited", function () {
  var result = validate(noteFor());
  assert.strictEqual(gateOf(result, "G5").ok, true, gateOf(result, "G5").detail);
  assert.strictEqual(gateOf(result, "G5").value, 1);
});

// --- G6: explanation depth --------------------------------------------------

scenario("G6 fails when a dossier has no mechanism and no example", function () {
  var shallow = dossierFor({ mechanism: null, workedExample: null, why: "很短的动机说明。" });
  var result = validate(noteFor([shallow]));
  assert.strictEqual(gateOf(result, "G6").ok, false);
});

scenario("G6 fails when the body is too short", function () {
  var shallow = dossierFor({
    mechanism: { summary: "短。", steps: [{ text: "一步。", evidenceIds: [] }], conditions: [] },
    workedExample: null,
    why: "短。"
  });
  var result = validate(noteFor([shallow]));
  assert.strictEqual(gateOf(result, "G6").ok, false);
});

// --- G7: duplication --------------------------------------------------------

scenario("G7 fails when two dossiers say the same thing", function () {
  var first = dossierFor();
  var second = schema.normalizeDossier(Object.assign(fixture.dossierPayload(), {
    conceptId: "pattern-capture-2",
    title: "模式匹配：as 与捕获变量"
  }));
  var result = validate(noteFor([first, second]));
  assert.strictEqual(gateOf(result, "G7").ok, false, gateOf(result, "G7").detail);
});

// --- G8: review validity ----------------------------------------------------

scenario("G8 fails when a review item has no answer", function () {
  var note = noteFor();
  note.review.items[0].answer = "";
  var result = validate(note);
  assert.strictEqual(gateOf(result, "G8").ok, false);
});

scenario("G8 fails when the review covers fewer than three types", function () {
  var note = noteFor();
  note.review.items[1].type = "recall";
  note.review.items[2].type = "recall";
  var result = validate(note);
  assert.strictEqual(gateOf(result, "G8").ok, false);
  assert.ok(/type/.test(gateOf(result, "G8").detail));
});

scenario("G8 fails on a yes/no question", function () {
  var note = noteFor();
  note.review.items[0].prompt = "as 是绑定整块吗？";
  var result = validate(note);
  assert.strictEqual(gateOf(result, "G8").ok, false);
});

// --- G9: gap honesty --------------------------------------------------------

scenario("G9 fails when an empty slot is not declared", function () {
  var dishonest = dossierFor({ why: "", gaps: [] });
  var result = validate(noteFor([dishonest]));
  assert.strictEqual(gateOf(result, "G9").ok, false);
  assert.ok(/missing why/.test(gateOf(result, "G9").detail), gateOf(result, "G9").detail);
});

scenario("G9 fails on a filler phrase", function () {
  var filler = dossierFor({ why: "本概念很重要，值得重点掌握。" });
  var result = validate(noteFor([filler]));
  assert.strictEqual(gateOf(result, "G9").ok, false);
  assert.ok(/filler/.test(gateOf(result, "G9").detail));
});

scenario("G9 passes when the gap is declared", function () {
  var honest = dossierFor({ why: "", gaps: ["why: 课堂里没有给出动机"] });
  var result = validate(noteFor([honest]));
  assert.strictEqual(gateOf(result, "G9").ok, true, gateOf(result, "G9").detail);
});

// --- G10: unsupported claims ------------------------------------------------

scenario("G10 fails when the judge says the claim is unsupported", function () {
  var note = noteFor();
  var result = validate(note, ATOMS, PLAN, {
    judgedClaims: note.concepts.map(function (dossier) {
      return { claim: dossier.oneLine, supported: false };
    })
  });
  assert.strictEqual(gateOf(result, "G10").ok, false);
  assert.ok(gateOf(result, "G10").value > 0);
});

scenario("G10 uses lexical support when no judge ran", function () {
  var note = noteFor();
  var result = validate(note, ATOMS, PLAN, { judgedClaims: [] });
  // The fixture's oneLine is a verbatim classroom quote, so it is supported.
  assert.strictEqual(gateOf(result, "G10").ok, true, gateOf(result, "G10").detail);
});

// --- the soft score ---------------------------------------------------------

scenario("the soft score never exceeds one and prefers the richer note", function () {
  var rich = validate(noteFor());
  var hollow = noteFor([schema.normalizeDossier({
    conceptId: "topic-0",
    title: "主题 0",
    oneLine: "主题 0 的定义。",
    sources: [{ messageId: "m00002", quote: fixture.QUOTES.definition }]
  })]);
  var poor = validate(hollow, ATOMS, { core: [{ conceptId: "topic-0" }], supporting: [], deferred: [] });
  assert.ok(rich.score >= 0 && rich.score <= 1);
  assert.ok(poor.score >= 0 && poor.score <= 1);
  assert.ok(rich.score > poor.score, "the richer note scores higher: " + rich.score + " vs " + poor.score);
});

scenario("the soft score does not replace the gates", function () {
  var note = noteFor([dossierFor({ why: "", gaps: [] })]);
  var result = validate(note);
  assert.ok(result.score > 0.6, "the score is still respectable: " + result.score);
  assert.strictEqual(result.status, "partial", "but the note is not published as ready");
});

console.log("v4 validator smoke: PASS");
