"use strict";

// Post-class notes 2.0 — stage 2: concept alignment.
//
// The alignment is where "less but deeper" is decided.  These assertions
// cover the deterministic clustering, the alias merge, the core-count
// formula, the salience ranking, the prerequisite closure and the single LLM
// adjudication.
//
//   node resources/server/lib/post-class-notes/v4/concept-aligner-smoke-test.js

var assert = require("assert");
var aligner = require("./concept-aligner.js");
var fixture = require("./fixtures/lesson.js");
var vocabulary = require("./vocabulary.js");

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

console.log("v4 concept aligner smoke:");

function atom(overrides) {
  return Object.assign({
    atomId: "ev_000001",
    type: "definition",
    conceptHints: [],
    quote: "一句课堂原话",
    messageId: "m00001",
    speaker: "tutor",
    salience: 3,
    confidence: 0.9
  }, overrides || {});
}

function ctx(extra) {
  return Object.assign({
    language: "chinese",
    mode: "standard",
    teachingTurns: 49,
    candidates: [],
    conceptGraph: null,
    textbookCards: [],
    allowAdjudication: false
  }, extra || {});
}

// --- the core count (§4.4 step 3) ------------------------------------------

scenario("the core count follows the square-root formula", function () {
  assert.strictEqual(aligner.coreCountFor(49, "standard"), 9);
  assert.strictEqual(aligner.coreCountFor(20, "standard"), 7);
  assert.strictEqual(aligner.coreCountFor(100, "standard"), 10);
  assert.strictEqual(aligner.coreCountFor(1, "standard"), 6, "a short lesson still gets the floor");
});

scenario("deep mode widens the core set", function () {
  assert.strictEqual(aligner.coreCountFor(49, "deep"), 11);
  assert.strictEqual(aligner.coreCountFor(20, "deep"), 9);
});

scenario("fast mode narrows the core set", function () {
  assert.strictEqual(aligner.coreCountFor(49, "fast"), 5);
});

// --- clustering (§4.4 step 1) ----------------------------------------------

scenario("an atom is aligned to the concept graph by title", function () {
  var clusters = aligner.clusterAtoms([atom({ conceptHints: ["模式匹配：as 与捕获变量"] })], ctx({
    candidates: [{ conceptId: "pattern-capture", title: "模式匹配：as 与捕获变量", source: "concept-graph" }]
  }));
  assert.strictEqual(clusters.length, 1);
  assert.strictEqual(clusters[0].conceptId, "pattern-capture");
  assert.strictEqual(clusters[0].source, "concept-graph");
});

scenario("an atom is aligned by alias", function () {
  var clusters = aligner.clusterAtoms([atom({ conceptHints: ["as 捕获子模式"] })], ctx({
    candidates: [{ conceptId: "pattern-capture", title: "模式匹配：as 与捕获变量", aliases: ["as 捕获子模式"], source: "concept-graph" }]
  }));
  assert.strictEqual(clusters.length, 1);
  assert.strictEqual(clusters[0].conceptId, "pattern-capture");
});

scenario("two names of one concept are merged", function () {
  var clusters = aligner.mergeClusters([
    { key: "a", title: "docstring", aliases: [], atoms: [atom({ atomId: "ev_1" })], conceptId: "" },
    { key: "b", title: "docstring 的用途", aliases: [], atoms: [atom({ atomId: "ev_2" })], conceptId: "" }
  ]);
  assert.strictEqual(clusters.length, 1, "the two names collapse into one concept");
  assert.strictEqual(clusters[0].atoms.length, 2, "and both atoms are kept");
});

scenario("different concepts are not merged", function () {
  var clusters = aligner.mergeClusters([
    { key: "a", title: "模式匹配与 as 捕获", aliases: [], atoms: [atom()], conceptId: "" },
    { key: "b", title: "列表原地修改与新建", aliases: [], atoms: [atom()], conceptId: "" }
  ]);
  assert.strictEqual(clusters.length, 2);
});

// --- salience (§4.4 step 2) ------------------------------------------------

scenario("a learner misconception outweighs a passing mention", function () {
  var learner = aligner.scoreCluster({ atoms: [atom({ type: "misconception" }), atom({ type: "definition" })], source: "" }, ctx());
  var quiet = aligner.scoreCluster({ atoms: [atom({ type: "definition" })], source: "" }, ctx());
  assert.ok(aligner.salienceOf(learner) > aligner.salienceOf(quiet), "the misconception wins");
  assert.strictEqual(learner.learnerSignal, 1);
  assert.strictEqual(quiet.learnerSignal, 0);
});

scenario("a concept-graph hit counts as textbook centrality", function () {
  var scores = aligner.scoreCluster({ atoms: [atom()], source: "concept-graph" }, ctx());
  assert.strictEqual(scores.textbookCentrality, 1);
});

// --- the plan (§4.4) -------------------------------------------------------

scenario("the plan picks a core set and keeps the rest as supporting", async function () {
  var atoms = [];
  for (var i = 0; i < 14; i++) {
    atoms.push(atom({
      atomId: "ev_" + String(i + 1).padStart(6, "0"),
      type: i % 3 === 0 ? "misconception" : "definition",
      conceptHints: ["概念" + i],
      quote: "第" + i + "个概念在课堂上的原话陈述，用来把候选集合撑到足够大以便检验选择逻辑。",
      salience: i < 4 ? 5 : 2
    }));
  }
  var plan = await aligner.alignConcepts(atoms, ctx({ teachingTurns: 49 }));
  assert.ok(plan.core.length > 0, "a core set is chosen");
  assert.ok(plan.core.length <= 10, "and it stays inside the cap: " + plan.core.length);
  assert.ok(plan.supporting.length + plan.deferred.length > 0, "the remainder is not thrown away");
  plan.core.forEach(function (item) {
    assert.ok(item.reason, "every core concept says why it is core");
    assert.ok(item.atomIds.length, "and which atoms back it");
  });
});

scenario("a concept aligned to the graph keeps its id", async function () {
  var atoms = [atom({ conceptHints: ["as 捕获子模式"], quote: "课堂原话", salience: 5 })];
  var plan = await aligner.alignConcepts(atoms, ctx({
    candidates: [{ conceptId: "pattern-capture", title: "模式匹配：as 与捕获变量", aliases: ["as 捕获子模式"], source: "concept-graph" }]
  }));
  assert.strictEqual(plan.core.length, 1);
  assert.strictEqual(plan.core[0].conceptId, "pattern-capture");
});

scenario("an unalignable concept gets a provisional id", async function () {
  var plan = await aligner.alignConcepts([atom({ conceptHints: ["全新概念"], quote: "课堂原话" })], ctx());
  assert.ok(/^prov:/.test(plan.core[0].conceptId), "a provisional id is minted: " + plan.core[0].conceptId);
});

// --- prerequisite closure ---------------------------------------------------

scenario("a selected concept's missing dependency is promoted", function () {
  var clusters = [
    { conceptId: "b", title: "B", atoms: [], prerequisites: ["a"] },
    { conceptId: "a", title: "A", atoms: [], prerequisites: [] }
  ];
  var core = [{ conceptId: "b", title: "B", prerequisites: ["a"] }];
  var closure = aligner.applyPrerequisiteClosure(core, clusters, { salienceOf: function () { return 0.5; } });
  assert.strictEqual(closure.promoted.length, 1);
  assert.strictEqual(closure.promoted[0].conceptId, "a");
  assert.ok(/prerequisite/.test(closure.promoted[0].reason), "the promotion says why");
});

scenario("at most two dependencies are promoted", function () {
  var clusters = [
    { conceptId: "b", title: "B", atoms: [], prerequisites: ["a", "c", "d"] },
    { conceptId: "a", title: "A", atoms: [], prerequisites: [] },
    { conceptId: "c", title: "C", atoms: [], prerequisites: [] },
    { conceptId: "d", title: "D", atoms: [], prerequisites: [] }
  ];
  var core = [{ conceptId: "b", title: "B", prerequisites: ["a", "c", "d"] }];
  var closure = aligner.applyPrerequisiteClosure(core, clusters, { salienceOf: function () { return 0.5; } });
  assert.strictEqual(closure.promoted.length, 2);
  assert.strictEqual(closure.demoted.length, 1, "the third dependency is demoted, not lost");
});

// --- adjudication -----------------------------------------------------------

scenario("the model is consulted at most once", async function () {
  var calls = 0;
  var clusters = aligner.mergeClusters([
    { key: "a", title: "名称查找与作用域", aliases: [], atoms: [atom({ atomId: "ev_1" })], conceptId: "" },
    { key: "b", title: "名称查找 作用域", aliases: [], atoms: [atom({ atomId: "ev_2" })], conceptId: "" }
  ]);
  var groups = aligner.findAmbiguousGroups(clusters);
  assert.ok(groups.length >= 1, "the pair is ambiguous");

  await aligner.alignConcepts([atom({ conceptHints: ["名称查找与作用域"] }), atom({ atomId: "ev_2", conceptHints: ["名称查找 作用域"] })], ctx({
    allowAdjudication: true,
    requestJson: async function () {
      calls += 1;
      return { ok: true, value: { merges: [{ from: ["名称查找 作用域"], to: "名称查找与作用域", reason: "同一机制" }] } };
    }
  }));
  assert.strictEqual(calls, 1, "exactly one adjudication call");
});

scenario("fast mode never calls the adjudicator", async function () {
  var calls = 0;
  await aligner.alignConcepts([atom({ conceptHints: ["名称查找与作用域"] })], ctx({
    mode: "fast",
    allowAdjudication: true,
    requestJson: async function () { calls += 1; return { ok: true, value: {} }; }
  }));
  assert.strictEqual(calls, 0);
});

// --- the evidence fit (§4.4: an evidence/concept mismatch is repaired) ------

scenario("a cluster whose evidence never mentions the concept is unbound", async function () {
  var plan = await aligner.alignConcepts([
    atom({ atomId: "ev_1", conceptHints: ["random 模块的随机选择与采样"], quote: "布尔运算符 and 和 or 会进行短路求值，右侧不再执行。", type: "mechanism" }),
    atom({ atomId: "ev_2", conceptHints: ["random 模块的随机选择与采样"], quote: "result = False and f()，f() 一次都没执行。", type: "mechanism" })
  ], ctx({
    candidates: [{ conceptId: "359_random", title: "random 模块的随机选择与采样", aliases: [], source: "concept-graph" }]
  }));
  assert.ok(/^prov:/.test(plan.core[0].conceptId), "the borrowed concept id is dropped: " + plan.core[0].conceptId);
  assert.ok(plan.core[0].title.indexOf("随机") < 0, "and the title no longer claims the wrong topic: " + plan.core[0].title);
});

scenario("a cluster whose evidence mentions the concept keeps its id", async function () {
  var plan = await aligner.alignConcepts([
    atom({ atomId: "ev_1", conceptHints: ["字典序比较"], quote: "序列的字典序比较是从左到右逐对比较元素的。", type: "definition" }),
    atom({ atomId: "ev_2", conceptHints: ["字典序比较"], quote: "字典序比较先比第一个不同的位置。", type: "mechanism" })
  ], ctx({
    candidates: [{ conceptId: "247_order", title: "序列的字典序比较", aliases: [], source: "concept-graph" }]
  }));
  assert.strictEqual(plan.core[0].conceptId, "247_order");
});

scenario("a single atom is never enough to unbind a concept", async function () {
  var plan = await aligner.alignConcepts([
    atom({ conceptHints: ["函数对象及其别名"], quote: "一句课堂原话" })
  ], ctx({
    candidates: [{ conceptId: "204_alias", title: "函数对象及其别名", aliases: [], source: "concept-graph" }]
  }));
  assert.strictEqual(plan.core[0].conceptId, "204_alias");
});

scenario("a leftover that holds a key atom becomes supporting, not deferred", async function () {
  var atoms = [];
  var index = 0;
  // 40 leftovers, each with two atoms; the last one holds a key atom.
  for (var i = 0; i < 40; i += 1) {
    index += 1;
    atoms.push(atom({ atomId: "ev_" + index, conceptHints: ["话题 " + i], quote: "话题 " + i + " 的课堂原话第一段。", salience: 3 }));
    index += 1;
    atoms.push(atom({ atomId: "ev_" + index, conceptHints: ["话题 " + i], quote: "话题 " + i + " 的课堂原话第二段。", salience: 3 }));
  }
  atoms.push(atom({ atomId: "ev_key", conceptHints: ["关键话题"], quote: "关键话题的课堂原话。", salience: 5 }));
  atoms.push(atom({ atomId: "ev_key2", conceptHints: ["关键话题"], quote: "关键话题的课堂原话续。", salience: 4 }));

  var plan = await aligner.alignConcepts(atoms, ctx({ candidates: [] }));
  var keyIds = ["ev_key", "ev_key2"];
  var inSupporting = plan.supporting.some(function (entry) {
    return keyIds.every(function (id) { return (entry.atomIds || []).indexOf(id) >= 0; });
  });
  var inDeferred = plan.deferred.some(function (entry) {
    return keyIds.some(function (id) { return (entry.atomIds || []).indexOf(id) >= 0; });
  });
  assert.ok(inSupporting, "the key leftovers are written up as supporting");
  assert.ok(!inDeferred, "and never deferred, so no key evidence is dropped");
});

scenario("a supporting entry carries one line of evidence", async function () {
  var atoms = [];
  var index = 0;
  for (var i = 0; i < 12; i += 1) {
    index += 1;
    atoms.push(atom({ atomId: "ev_" + index, conceptHints: ["话题 " + i], quote: "话题 " + i + " 的课堂原话第一段。", salience: 3 }));
    index += 1;
    atoms.push(atom({ atomId: "ev_" + index, conceptHints: ["话题 " + i], quote: "话题 " + i + " 的课堂原话第二段。", salience: 2 }));
  }
  var plan = await aligner.alignConcepts(atoms, ctx({ candidates: [] }));
  assert.ok(plan.supporting.length > 0, "the leftovers are supporting: " + plan.core.length + " core");
  assert.ok(plan.supporting[0].oneLine, "and they say what was said: " + JSON.stringify(plan.supporting[0]));
});

// --- a core concept must stay writable in one dossier (§4.4) ----------------

scenario("a crowded core concept keeps its best atoms and parks the rest", async function () {
  var atoms = [];
  for (var i = 0; i < 20; i += 1) {
    atoms.push(atom({
      atomId: "ev_c" + i,
      conceptHints: ["一个大概念"],
      quote: "大概念的第 " + i + " 段课堂原话。",
      salience: i < 12 ? 5 : 2
    }));
  }
  var plan = await aligner.alignConcepts(atoms, ctx({ candidates: [] }));
  assert.strictEqual(plan.core.length, 1, "one cluster, one core concept");
  assert.strictEqual(plan.core[0].atomIds.length, 12, "a dossier is written from at most 12 atoms");
  var parked = plan.supporting.filter(function (entry) {
    return /（其余课堂证据）$/.test(entry.title);
  });
  assert.strictEqual(parked.length, 1, "the tail is parked as supporting: " + JSON.stringify(plan.supporting.map(function (e) { return e.title; })));
  assert.strictEqual(parked[0].atomIds.length, 8, "and every parked atom is still reachable");
  assert.ok(parked[0].oneLine, "the parked entry says what was said");
});

// --- the vocabulary decides what may rescue a binding (§4.4 step 1) ---------

function collectionCandidates() {
  var candidates = [];
  // 40 course concepts about collections: "集合" is a word that identifies
  // nothing, "集合运算" appears in exactly one card.
  for (var i = 0; i < 39; i += 1) {
    candidates.push({
      conceptId: "c" + i,
      title: "集合 与 运算 " + i,
      aliases: [],
      source: "kb-queue"
    });
  }
  candidates.push({
    conceptId: "c_set_ops",
    title: "Python 集合及集合运算",
    aliases: [],
    source: "kb-queue"
  });
  return candidates;
}

scenario("a generic segment cannot rescue a binding", async function () {
  var candidates = collectionCandidates();
  var plan = await aligner.alignConcepts([
    atom({ atomId: "ev_1", conceptHints: ["Python 集合及集合运算"], quote: "set() 用来去重，得到一个集合。", type: "mechanism" }),
    atom({ atomId: "ev_2", conceptHints: ["Python 集合及集合运算"], quote: "frozenset 是不可变的集合。", type: "mechanism" })
  ], ctx({
    candidates: candidates,
    vocabulary: vocabulary.buildDocumentFrequency(candidates)
  }));
  assert.ok(/^prov:/.test(plan.core[0].conceptId), "the borrowed concept id is dropped: " + plan.core[0].conceptId);
});

scenario("a distinctive segment keeps the binding", async function () {
  var candidates = collectionCandidates();
  var plan = await aligner.alignConcepts([
    atom({ atomId: "ev_1", conceptHints: ["Python 集合及集合运算"], quote: "集合运算里，差集用运算符减号。", type: "mechanism" }),
    atom({ atomId: "ev_2", conceptHints: ["Python 集合及集合运算"], quote: "集合运算的并集用竖线。", type: "mechanism" })
  ], ctx({
    candidates: candidates,
    vocabulary: vocabulary.buildDocumentFrequency(candidates)
  }));
  assert.strictEqual(plan.core[0].conceptId, "c_set_ops");
});

Promise.all(pending).then(function () {
  console.log("v4 concept aligner smoke: PASS");
}, function (error) {
  console.error("v4 concept aligner smoke: FAIL");
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
