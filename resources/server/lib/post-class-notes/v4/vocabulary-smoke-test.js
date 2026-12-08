"use strict";

// Post-class notes 2.0 — the lesson's concept vocabulary.
//
// The extractor can only name a concept in the course's vocabulary if it is
// told what that vocabulary is.  These assertions pin down which names reach
// the extractor and which document frequency the aligner uses to tell a
// distinctive term from a generic one.
//
//   node resources/server/lib/post-class-notes/v4/vocabulary-smoke-test.js

var assert = require("assert");
var vocabulary = require("./vocabulary.js");

console.log("v4 vocabulary smoke:");

function scenario(name, body) {
  try {
    body();
    console.log("  ok   " + name);
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}

function candidate(conceptId, title) {
  return { conceptId: conceptId, title: title, aliases: [], source: "kb-queue", sourcePages: [] };
}

scenario("a title the lesson never mentions stays out of the vocabulary", function () {
  var names = vocabulary.lessonVocabulary([
    candidate("c1", "使用 as 捕获子模式"),
    candidate("c2", "字符串的格式化方法")
  ], "这一节课讲的是普通函数的调用方式。").names;
  assert.deepStrictEqual(names, [], "no candidate is relevant to this lesson");
});

scenario("a title the lesson mentions is offered to the extractor", function () {
  var names = vocabulary.lessonVocabulary([
    candidate("c1", "使用 as 捕获子模式"),
    candidate("c2", "字符串的格式化方法")
  ], "今天讲的是使用 as 捕获子模式里的 p2 到底代表什么。").names;
  assert.deepStrictEqual(names, ["使用 as 捕获子模式"]);
});

scenario("the full title in the transcript beats a single term", function () {
  var names = vocabulary.lessonVocabulary([
    candidate("c1", "使用 as 捕获子模式"),
    candidate("c2", "字符串的格式化方法")
  ], "教材里写的是「使用 as 捕获子模式」，对应的是结构化匹配。").names;
  assert.deepStrictEqual(names, ["使用 as 捕获子模式"]);
});

scenario("a generic title is not offered even when a word of it appears", function () {
  var candidates = [];
  // 40 cards, half of them about collections: "集合" is a common word here.
  for (var i = 0; i < 40; i += 1) {
    candidates.push(candidate("c" + i, i % 2 === 0 ? "Python 集合及集合运算 " + i : "字符串格式化 " + i));
  }
  var names = vocabulary.lessonVocabulary(candidates, "老师提到了集合和字符串。").names;
  assert.deepStrictEqual(names, [], "a word shared by half the course names identifies nothing");
});

scenario("the document frequency counts the titles that use a segment", function () {
  var frequency = vocabulary.buildDocumentFrequency([
    candidate("c1", "使用 as 捕获子模式"),
    candidate("c2", "字典的键值对"),
    candidate("c3", "字典的更新与删除")
  ]);
  assert.strictEqual(frequency.total, 3);
  assert.strictEqual(frequency.df["字典"], 2);
  assert.strictEqual(frequency.df["捕获子模式"], 1);
});

scenario("a rare segment is distinctive and a common one is not", function () {
  var frequency = vocabulary.buildDocumentFrequency([
    candidate("c1", "使用 as 捕获子模式"),
    candidate("c2", "字典的键值对"),
    candidate("c3", "字典的更新与删除")
  ]);
  assert.ok(vocabulary.isDistinctive("捕获子模式", frequency), "one card uses it");
  assert.ok(!vocabulary.isDistinctive("字典", frequency), "two of the three cards use it");
});

scenario("the vocabulary is capped so the prompt stays cheap", function () {
  var candidates = [];
  for (var i = 0; i < 200; i += 1) candidates.push(candidate("c" + i, "专题概念 " + i));
  var result = vocabulary.lessonVocabulary(candidates, "老师讲了专题概念 1 和专题概念 2。", { limit: 10 });
  assert.ok(result.names.length <= 10, "at most the requested number of names");
  assert.ok(result.names.length >= 1, "but the relevant ones are in there");
  assert.ok(result.entries[0].hits >= result.entries[result.entries.length - 1].hits, "the most mentioned come first");
});

console.log("v4 vocabulary smoke: PASS");
