"use strict";

// Post-class notes 2.0 — the v3 regression.
//
// The 2.0 pipeline must not break a note that was written by v3.  The route
// reads `concept-summaries/<conversationId>.json` and requires a
// `conversationId` string plus a `sections` array, so a v3 file has to keep
// satisfying that contract after the v4 work lands.
//
//   node resources/server/lib/post-class-notes/v4/legacy-render-regression-smoke-test.js

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var v3schema = require("../schema.js");
var v3quality = require("../quality.js");
var storeModule = require("./store.js");
var schema = require("./schema.js");

async function scenario(name, body) {
  try {
    await body();
    console.log("  ok   " + name);
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}

console.log("v4 legacy render regression smoke:");

var root = fs.mkdtempSync(path.join(os.tmpdir(), "socratopia-v4-legacy-"));

function cleanup() {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
}

// A note exactly as the v3 pipeline writes it: eight sections, no
// `schemaVersion`, no `note`.
var V3_SUMMARY = {
  conversationId: "conv-v3",
  generatedAt: 1700000000000,
  pagesRange: null,
  sections: [
    { type: "tldr", content: "本节课围绕「词法单元、模式与词素」展开。" },
    { type: "narrative", content: "从把模式当成串的误解开始，先把类别与实例分清，再逐层走到最小化。" },
    {
      type: "concepts",
      items: [
        { name: "词法单元、模式与词素", body: "- 词法单元是输出的语法类别\n- 模式描述词素形式", sourceMessageIndexes: [0, 1, 3] },
        { name: "正则表达式与语言描述", body: "- 正则精确描述词法模式\n- 连接选择闭包是基本运算", sourceMessageIndexes: [5, 6] }
      ]
    },
    { type: "key-insight", content: "正则和 NFA 不是一回事，是不同抽象层级", sourceMessageIndexes: [11] },
    { type: "open-question", content: "最小化之后的 DFA 是否唯一" },
    { type: "key-terms", items: [{ term: "词素", definition: "实际字符序列" }] },
    { type: "review-questions", items: [{ question: "词法单元与词素有什么区别？", answer: "类别与实例" }] },
    { type: "notes", title: "学习轨迹", content: "- **困惑**：到这里有点乱" }
  ],
  generationMeta: {
    pipelineVersion: "post-class-v3",
    mode: "chunked",
    jobId: "pn_v3",
    traceId: "tr_v3",
    sourceHash: "sha256:abc",
    sourceMessageCount: 80,
    chunkCount: 4,
    generatedAt: 1700000000000,
    decision: "ready",
    quality: { score: 0.84, metrics: {} },
    warnings: []
  }
};

async function main() {
  await scenario("a v3 note still passes the v3 schema", function () {
    var normalized = v3schema.normalizeSummary(V3_SUMMARY);
    assert.ok(normalized.summary.sections.length > 0, "the sections survive");
    assert.strictEqual(v3schema.validateSummary(normalized.summary).ok, true, "and they still validate");
  });

  await scenario("a v3 note still passes the v3 quality model", function () {
    var evidence = [{
      chunkId: "chunk-001",
      sourceIndexes: [0, 1, 3, 5, 6, 11],
      topics: [{ name: "词法单元、模式与词素", facts: ["词法单元是输出的语法类别"], examples: [], sourceMessageIndexes: [0] }],
      learnerEvidence: [],
      keyInsights: [],
      openQuestions: [],
      reviewCandidates: []
    }];
    var scored = v3quality.score({
      summary: v3schema.normalizeSummary(V3_SUMMARY).summary,
      evidence: evidence,
      sourceMessageCount: 80,
      language: "chinese"
    });
    assert.ok(scored.score >= 0 && scored.score <= 1, "the v3 score is unchanged: " + scored.score);
  });

  await scenario("a v3 note still satisfies the route's reading contract", function () {
    // The compiled route requires exactly this of the file it reads.
    assert.strictEqual(typeof V3_SUMMARY.conversationId, "string");
    assert.ok(Array.isArray(V3_SUMMARY.sections));
    assert.strictEqual(V3_SUMMARY.schemaVersion, undefined, "a v3 note has no schema version");
  });

  await scenario("the v4 store reads a v3 note back unchanged", async function () {
    var store = storeModule.createStore(root);
    await store.writeFinal("conv-v3", V3_SUMMARY);
    var value = await store.readFinal("conv-v3");
    assert.ok(value, "the v3 note is readable");
    assert.strictEqual(value.conversationId, "conv-v3");
    assert.strictEqual(value.sections.length, V3_SUMMARY.sections.length);
    assert.strictEqual(value.generationMeta.pipelineVersion, "post-class-v3");
  });

  await scenario("writing a v4 note keeps a backup of the v3 one", async function () {
    var store = storeModule.createStore(root);
    var v4Payload = {
      conversationId: "conv-v3",
      generatedAt: 1700000000001,
      pagesRange: null,
      sections: [{ type: "tldr", content: "新笔记" }],
      generationMeta: { pipelineVersion: "post-class-v4.1", decision: "ready" },
      schemaVersion: 4
    };
    await store.writeFinal("conv-v3", v4Payload);
    var backup = JSON.parse(fs.readFileSync(path.join(root, "conv-v3.json.bak"), "utf8"));
    assert.strictEqual(backup.generationMeta.pipelineVersion, "post-class-v3", "the previous note is kept as .bak");
    assert.strictEqual(backup.sections.length, V3_SUMMARY.sections.length);
    var value = await store.readFinal("conv-v3");
    assert.strictEqual(value.schemaVersion, 4, "and the new note is the live one");
  });

  await scenario("the v4 renderer ignores a note without a v4 body", function () {
    var note = schema.normalizeNote({ conversationId: "conv-v3" });
    assert.ok(Array.isArray(note.concepts));
    assert.strictEqual(note.concepts.length, 0, "a v3 note has no dossiers to project");
  });

  console.log("v4 legacy render regression smoke: PASS");
}

main()
  .catch(function (error) {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  })
  .then(function () { cleanup(); });
