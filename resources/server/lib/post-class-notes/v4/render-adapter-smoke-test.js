"use strict";

// Post-class notes 2.0 — the legacy projection.
//
// The shipped frontend and the PDF renderer read `summary.sections`.  A v4
// note therefore has to project back onto those eight section types without
// losing the dossier's content and without inventing any.
//
//   node resources/server/lib/post-class-notes/v4/render-adapter-smoke-test.js

var assert = require("assert");
var prompts = require("./prompts.js");
var schema = require("./schema.js");
var renderAdapter = require("./render-adapter.js");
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

console.log("v4 render adapter smoke:");

var DOSSIER = schema.normalizeDossier(fixture.dossierPayload());

var NOTE = schema.normalizeNote({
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
  concepts: [DOSSIER],
  supporting: [{ title: "PEP 8 命名", oneLine: "命名风格约定。", atomIds: [] }],
  openQuestions: [{ question: "as 在嵌套模式里绑定哪一层？", reason: "后面再讲" }],
  learnerProfile: {
    strengths: ["学习者自己说出了 p2 是整块对象"],
    misconceptions: [{ belief: "我以为 as 会覆盖内层捕获", corrected: true }],
    nextSteps: ["把 as 与裸名字的区别写成对照表"]
  },
  review: {
    items: [
      { itemId: "rv_1", conceptId: "pattern-capture", type: "recall", prompt: "不看笔记，说出 as 是什么。", answer: "as 将已经匹配成功的子模式整体绑定给一个名字。", rubric: "说清整块即可", difficulty: 1 },
      { itemId: "rv_2", conceptId: "pattern-capture", type: "apply", prompt: "给定输入，p2 是什么？", answer: "p2 是第二个 Point", difficulty: 2 }
    ],
    schedule: []
  },
  gaps: ["mechanism: 没有更多证据"],
  quality: {},
  provenance: { sourceHash: "sha256:x", messageCount: 10, generatedAt: 5, promptVersion: prompts.PROMPT_VERSION, model: "mock" }
});

var SECTIONS = renderAdapter.toLegacySections(NOTE, { language: "chinese" });

function sectionOf(type) {
  for (var i = 0; i < SECTIONS.length; i++) {
    if (SECTIONS[i].type === type) return SECTIONS[i];
  }
  return null;
}

// --- the projection ---------------------------------------------------------

scenario("every legacy section type is produced", function () {
  var types = SECTIONS.map(function (section) { return section.type; });
  assert.ok(types.indexOf("tldr") >= 0, "tldr");
  assert.ok(types.indexOf("narrative") >= 0, "narrative");
  assert.ok(types.indexOf("concepts") >= 0, "concepts");
  assert.ok(types.indexOf("key-insight") >= 0, "key-insight");
  assert.ok(types.indexOf("open-question") >= 0, "open-question");
  assert.ok(types.indexOf("key-terms") >= 0, "key-terms");
  assert.ok(types.indexOf("review-questions") >= 0, "review-questions");
  assert.ok(types.indexOf("notes") >= 0, "notes");
  SECTIONS.forEach(function (section) {
    assert.ok(renderAdapter.SECTION_TYPES.indexOf(section.type) >= 0, "unknown section type " + section.type);
  });
});

scenario("the tldr carries the lesson's one line", function () {
  assert.strictEqual(sectionOf("tldr").content, NOTE.lesson.oneLine);
});

scenario("the concept body carries the dossier's own text", function () {
  var concepts = sectionOf("concepts").items;
  assert.strictEqual(concepts.length, 1);
  assert.strictEqual(concepts[0].name, "模式匹配：as 与捕获变量");
  assert.ok(concepts[0].body.indexOf("as 将已经匹配成功的子模式整体绑定给一个名字") >= 0, "the definition");
  assert.ok(concepts[0].body.indexOf("把第二个 Point 对象本身绑定给 p2") >= 0, "the mechanism");
  assert.ok(concepts[0].body.indexOf("我以为 as 会覆盖内层捕获") >= 0, "the misconception");
  assert.ok(concepts[0].body.indexOf("表示 Point(x2, y2) 匹配到的结果") >= 0, "the learner's own words");
  assert.ok(concepts[0].body.indexOf("教材第 59 页") >= 0, "the textbook anchor");
});

scenario("the code block stays a valid Markdown fence", function () {
  var body = sectionOf("concepts").items[0].body;
  var fences = body.match(/```/g) || [];
  assert.strictEqual(fences.length % 2, 0, "the fences are balanced: " + fences.length);
  assert.ok(body.indexOf("case (Point(x1, y1), Point(x2, y2) as p2):") >= 0);
});

scenario("the concept keeps the original message indexes", function () {
  var item = sectionOf("concepts").items[0];
  assert.ok(Array.isArray(item.sourceMessageIndexes), "the indexes are written");
  assert.ok(item.sourceMessageIndexes.indexOf(2) >= 0, "the definition's message index is 2");
  assert.ok(item.sourceMessageIndexes.indexOf(9) >= 0, "the correction's message index is 9");
});

scenario("the supporting index becomes key terms", function () {
  var terms = sectionOf("key-terms").items;
  assert.strictEqual(terms.length, 1);
  assert.strictEqual(terms[0].term, "PEP 8 命名");
  assert.strictEqual(terms[0].definition, "命名风格约定。");
});

scenario("the review pack becomes review questions", function () {
  var questions = sectionOf("review-questions").items;
  assert.strictEqual(questions.length, 2);
  assert.strictEqual(questions[0].question, NOTE.review.items[0].prompt);
  assert.strictEqual(questions[0].answer, NOTE.review.items[0].answer);
});

scenario("the learner profile becomes the notes section", function () {
  var notes = sectionOf("notes");
  assert.ok(notes.title, "the notes section has a title");
  assert.ok(notes.content.indexOf("学习者自己说出了 p2 是整块对象") >= 0, "the strength");
  assert.ok(notes.content.indexOf("我以为 as 会覆盖内层捕获") >= 0, "the misconception");
  assert.ok(notes.content.indexOf("把 as 与裸名字的区别写成对照表") >= 0, "the next step");
});

scenario("the open question keeps its reason in the projection", function () {
  assert.strictEqual(
    sectionOf("open-question").content,
    NOTE.openQuestions[0].question + "（" + NOTE.openQuestions[0].reason + "）"
  );
});

// --- the v4.5 reading order and the sourced insight -------------------------

scenario("the concepts section follows the hub: centre first, then branches", function () {
  var branchPayload = fixture.dossierPayload();
  branchPayload.conceptId = "name-binding";
  branchPayload.title = "名称查找：裸名字与常量";
  var branch = schema.normalizeDossier(branchPayload);
  var note = schema.normalizeNote({
    conversationId: "c4",
    lesson: {
      title: "t",
      oneLine: "o",
      narrative: "n",
      mentalModel: [],
      conceptHub: {
        centerId: "name-binding",
        branches: [{ conceptId: "pattern-capture", kind: "contrast", relation: "裸名字与 as 的对照" }]
      }
    },
    concepts: [DOSSIER, branch],
    review: { items: [], schedule: [] }
  });
  var sections = renderAdapter.toLegacySections(note, { language: "chinese" });
  var items = null;
  sections.forEach(function (section) { if (section.type === "concepts") items = section.items; });
  assert.ok(items, "the concepts section exists");
  assert.strictEqual(items[0].name, "名称查找：裸名字与常量", "the centre leads the reading order");
  assert.strictEqual(items[1].name, "模式匹配：as 与捕获变量", "the branch follows");
});

scenario("the key insight prefers a sourced insight over the first strength", function () {
  var note = schema.normalizeNote({
    conversationId: "c5",
    lesson: {
      title: "t",
      oneLine: "o",
      narrative: "n",
      mentalModel: [],
      insights: [{ text: "学习者自己拼出了 as 的两步绑定。", source: "learner", messageId: "m00009", conceptId: "pattern-capture" }]
    },
    concepts: [DOSSIER],
    learnerProfile: { strengths: ["profile 里的第一条表现"], misconceptions: [], nextSteps: [] },
    review: { items: [], schedule: [] }
  });
  var sections = renderAdapter.toLegacySections(note, { language: "chinese" });
  var insight = null;
  sections.forEach(function (section) { if (section.type === "key-insight") insight = section; });
  assert.ok(insight, "the key-insight section exists");
  assert.strictEqual(insight.content, "学习者自己拼出了 as 的两步绑定。", "the insight text wins");
  assert.ok(insight.sourceMessageIndexes.indexOf(2) >= 0, "the anchor dossier's indexes ride along");
});

scenario("without insights the key insight falls back to the first strength", function () {
  var sections = renderAdapter.toLegacySections(NOTE, { language: "chinese" });
  var insight = null;
  sections.forEach(function (section) { if (section.type === "key-insight") insight = section; });
  assert.strictEqual(insight.content, "学习者自己说出了 p2 是整块对象");
});

// --- empty sections ---------------------------------------------------------

scenario("an empty note produces no sections instead of broken ones", function () {
  var empty = renderAdapter.toLegacySections(schema.normalizeNote({ conversationId: "c2" }), { language: "chinese" });
  assert.strictEqual(empty.length, 0, "nothing is projected from nothing");
});

scenario("a note without supporting terms has no key-terms section", function () {
  var note = schema.normalizeNote({
    conversationId: "c3",
    lesson: { title: "t", oneLine: "o", narrative: "n", mentalModel: [] },
    concepts: [DOSSIER],
    supporting: [],
    review: { items: [], schedule: [] }
  });
  var sections = renderAdapter.toLegacySections(note, { language: "chinese" });
  var types = sections.map(function (section) { return section.type; });
  assert.ok(types.indexOf("key-terms") < 0, "an empty section is dropped, not shipped empty");
  assert.ok(types.indexOf("review-questions") < 0);
});

// --- the canonical payload -------------------------------------------------

scenario("the canonical payload keeps both the note and the legacy sections", function () {
  var payload = renderAdapter.toLegacySummary(NOTE, { language: "chinese", generationMeta: { mode: "standard" } });
  assert.strictEqual(payload.conversationId, "c1");
  assert.ok(Array.isArray(payload.sections), "the legacy sections are there");
  assert.strictEqual(payload.generationMeta.schemaVersion, 4);
  assert.strictEqual(payload.generationMeta.decision, "ready");
  assert.strictEqual(payload.generationMeta.pipelineVersion, prompts.PROMPT_VERSION);
});

scenario("the PDF projection is the same section structure", function () {
  var pdf = renderAdapter.toPdfSections(NOTE, { language: "chinese" });
  assert.deepStrictEqual(pdf, SECTIONS, "the PDF renderer reads the same sections");
});

console.log("v4 render adapter smoke: PASS");
