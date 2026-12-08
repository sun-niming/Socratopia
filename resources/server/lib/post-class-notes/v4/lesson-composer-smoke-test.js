"use strict";

// Post-class notes 2.0 — stage 4: the lesson header.
//
// The composer may not introduce a concept the dossiers do not contain, and
// the story line is a story line: 250-400 characters with real message
// references, not a second summary.  These assertions cover both.
//
//   node resources/server/lib/post-class-notes/v4/lesson-composer-smoke-test.js

var assert = require("assert");
var composer = require("./lesson-composer.js");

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

console.log("v4 lesson composer smoke:");

function dossier(overrides) {
  return Object.assign({
    conceptId: "c_as",
    title: "使用 as 捕获子模式",
    oneLine: "as 把匹配成功的子模式整体绑定给一个名字。",
    why: "课堂上正是在这里卡住的。",
    mechanism: { summary: "", steps: [{ text: "写 case 模式", evidenceIds: ["ev_000001"] }], conditions: [] },
    contrast: [{ withConcept: "解包", boundary: "解包取出值，as 绑定名字。" }],
    learnerVoice: [{ quote: "p2 表示什么？", messageId: "m00004" }],
    workedExample: null,
    misconception: null,
    textbookAnchor: null,
    checks: [],
    sources: [],
    gaps: []
  }, overrides || {});
}

function ctxFor(narrative, extra) {
  return Object.assign({
    language: "chinese",
    limits: { composeMaxTokens: 2048 },
    lesson: { messages: [{ messageId: "m00002" }, { messageId: "m00004" }] },
    requestJson: async function () {
      return {
        ok: true,
        value: {
          lesson: {
            title: "捕获子模式",
            oneLine: "这节课把 as 捕获讲到了能自测。",
            narrative: narrative,
            mentalModel: [{ conceptId: "c_as", relation: "基础" }]
          },
          openQuestions: [],
          learnerProfile: { strengths: [], misconceptions: [], nextSteps: [] }
        }
      };
    }
  }, extra || {});
}

var LONG = "起点：老师先讲 case 的写法（m00002）。" + "中间解释了很多背景知识，".repeat(40) + "收束：学习者能自己解释捕获（m00004）。";

scenario("a story line within the target is kept as written", async function () {
  var short = "起点：老师先讲 case 的写法（m00002），把结构化匹配的三个部分摆开，说明模式里既可以是字面量，也可以是已经绑好的名字。" +
    "卡点：学习者在 p2 上卡住（m00004），把捕获变量和普通赋值混在一起，以为 as 只是换个名字写，实际上它绑定的是整个子模式；" +
    "老师于是把 case 里的每一段拆开重讲，并当场跑了一段对照代码让学习者自己看绑定结果，又追问了一句那这个 p2 到底指向谁。" +
    "收束：最后能自己解释 as 的绑定对象（m00004），并说出它和序列解包的分界——解包取出已经算好的值，as 绑定的是刚刚匹配成功的模式。";
  assert.ok(short.length >= composer.MIN_NARRATIVE_CHARS, "the fixture is a real story line: " + short.length);
  assert.ok(short.length <= composer.MAX_NARRATIVE_CHARS, "and it is not longer than the target: " + short.length);
  var result = await composer.composeLesson(
    { core: [{ conceptId: "c_as", title: "使用 as 捕获子模式" }], supporting: [] },
    [dossier()],
    [],
    ctxFor(short)
  );
  assert.strictEqual(result.lesson.narrative, short);
  assert.strictEqual(result.narrativeWithinTarget, true);
});

scenario("a story line that runs long is cut back to the target", async function () {
  var result = await composer.composeLesson(
    { core: [{ conceptId: "c_as", title: "使用 as 捕获子模式" }], supporting: [] },
    [dossier()],
    [],
    ctxFor(LONG)
  );
  assert.ok(result.lesson.narrative.length <= composer.MAX_NARRATIVE_CHARS, "the narrative fits: " + result.lesson.narrative.length);
  assert.ok(result.lesson.narrative.length >= composer.MIN_NARRATIVE_CHARS, "and is still a story line: " + result.lesson.narrative.length);
  assert.ok(/m\d{3,}/.test(result.lesson.narrative), "it still cites a message");
});

scenario("a cut story line without references falls back to the deterministic one", async function () {
  var noReference = "老师讲了".repeat(200) + "。";
  var result = await composer.composeLesson(
    { core: [{ conceptId: "c_as", title: "使用 as 捕获子模式" }], supporting: [] },
    [dossier()],
    [],
    ctxFor(noReference)
  );
  assert.ok(/m\d{3,}/.test(result.lesson.narrative), "the fallback cites real messages: " + result.lesson.narrative);
  assert.ok(result.lesson.narrative.length <= composer.MAX_NARRATIVE_CHARS * 2, "and stays a story line");
});

scenario("the composer may not introduce a concept the dossiers do not contain", async function () {
  var context = ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。", {
    requestJson: async function () {
      return {
        ok: true,
        value: {
          lesson: {
            title: "捕获子模式",
            oneLine: "这节课把 as 捕获讲到了能自测。",
            narrative: "起点（m00002）。卡点（m00004）。收束（m00004）。",
            mentalModel: [
              { conceptId: "c_as", relation: "基础" },
              { conceptId: "c_never_written", relation: "凭空出现" }
            ]
          },
          openQuestions: [],
          learnerProfile: { strengths: [], misconceptions: [], nextSteps: [] }
        }
      };
    }
  });
  var result = await composer.composeLesson(
    { core: [{ conceptId: "c_as", title: "使用 as 捕获子模式" }], supporting: [] },
    [dossier()],
    [],
    context
  );
  result.lesson.mentalModel.forEach(function (entry) {
    assert.strictEqual(entry.conceptId, "c_as", "only concepts that were written up: " + entry.conceptId);
  });
});

// --- v4.5: the hub, the trajectory, the key points and the insights --------

var HUB_PLAN = {
  core: [
    { conceptId: "c_as", title: "使用 as 捕获子模式", salience: 0.9, atomIds: ["a1", "a2"], prerequisites: [] },
    { conceptId: "c_unpack", title: "序列解包", salience: 0.4, atomIds: ["a3"], prerequisites: [] }
  ],
  supporting: []
};

var HUB_DOSSIERS = [
  dossier(),
  dossier({ conceptId: "c_unpack", title: "序列解包", oneLine: "解包按位置把序列拆成一组变量。", contrast: [] })
];

scenario("the hub centres on the most salient core concept", async function () {
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, [], ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。"));
  var hub = result.lesson.conceptHub;
  assert.ok(hub, "the hub exists");
  assert.strictEqual(hub.centerId, "c_as", "the salient concept leads");
  assert.strictEqual(hub.branches.length, 1);
  assert.strictEqual(hub.branches[0].conceptId, "c_unpack");
  assert.strictEqual(hub.branches[0].kind, "contrast", "the dossier's own contrast slot names the tie");
  assert.ok(hub.branches[0].relation.indexOf("解包取出值") >= 0, "the relation is the dossier's boundary");
});

scenario("a prerequisite edge becomes a foundation or an extends branch", async function () {
  var plan = {
    core: [
      { conceptId: "c_as", title: "使用 as 捕获子模式", salience: 0.9, atomIds: ["a1"], prerequisites: ["c_base"] },
      { conceptId: "c_base", title: "模式字面量", salience: 0.3, atomIds: ["a2"], prerequisites: [] },
      { conceptId: "c_next", title: "嵌套模式", salience: 0.8, atomIds: ["a3"], prerequisites: ["c_as"] }
    ],
    supporting: []
  };
  var dossiers = [
    dossier({ contrast: [] }),
    dossier({ conceptId: "c_base", title: "模式字面量", contrast: [] }),
    dossier({ conceptId: "c_next", title: "嵌套模式", contrast: [] })
  ];
  var result = await composer.composeLesson(plan, dossiers, [], ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。"));
  var hub = result.lesson.conceptHub;
  assert.strictEqual(hub.centerId, "c_as");
  var kinds = {};
  hub.branches.forEach(function (branch) { kinds[branch.conceptId] = branch.kind; });
  assert.strictEqual(kinds.c_base, "foundation", "the centre's prerequisite is the foundation");
  assert.strictEqual(kinds.c_next, "extends", "what builds on the centre extends it");
});

var EVIDENCE_ATOMS = [
  { atomId: "at1", type: "misconception", quote: "我以为 as 会覆盖内层捕获", messageId: "m00004" },
  { atomId: "at2", type: "learner_explanation", quote: "as 绑定的是整块匹配结果", messageId: "m00003" },
  { atomId: "at3", type: "correction", quote: "不是覆盖，是另起一个名字", messageId: "m00005" },
  { atomId: "at4", type: "open_question", quote: "as 在嵌套模式里绑定哪一层？", messageId: "m00006", conceptHints: ["as 捕获"] }
];

scenario("the fallback trajectory is a three-phase journey with real anchors", async function () {
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, EVIDENCE_ATOMS, ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。"));
  var trajectory = result.lesson.trajectory;
  assert.strictEqual(trajectory.length, 3, "start, stuck, land");
  assert.strictEqual(trajectory[0].phase, "start");
  assert.strictEqual(trajectory[1].phase, "stuck");
  assert.strictEqual(trajectory[2].phase, "land");
  assert.ok(composer.TRAJECTORY_PHASES[trajectory[0].phase], "every phase is a known one");
  assert.ok(trajectory[1].text.indexOf("我以为 as 会覆盖内层捕获") >= 0, "the stuck segment quotes the belief");
  assert.deepStrictEqual(trajectory[0].messageIds, ["m00002"], "the start anchors to the first message");
  assert.deepStrictEqual(trajectory[2].messageIds, ["m00004"], "the landing anchors to the last message");
  assert.ok(trajectory[2].text.indexOf("as 在嵌套模式里绑定哪一层") >= 0, "the landing names what is still open");
});

scenario("a model trajectory with real anchors wins over the fallback", async function () {
  var context = ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。", {
    requestJson: async function () {
      return {
        ok: true,
        value: {
          lesson: {
            title: "捕获子模式",
            oneLine: "这节课把 as 捕获讲到了能自测。",
            narrative: "起点（m00002）。卡点（m00004）。收束（m00004）。",
            mentalModel: [{ conceptId: "c_as", relation: "基础" }],
            trajectory: [
              { phase: "start", title: "开场", text: "从 as 的写法开始。", messageIds: ["m00002"] },
              { phase: "stuck", title: "纠结", text: "卡在 p2 到底指向谁。", messageIds: ["m00004"] },
              { phase: "wild", title: "", text: "未知阶段记作延伸。", messageIds: ["m99999"] }
            ]
          },
          openQuestions: [],
          learnerProfile: { strengths: [], misconceptions: [], nextSteps: [] }
        }
      };
    }
  });
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, [], context);
  var trajectory = result.lesson.trajectory;
  assert.strictEqual(trajectory.length, 3, "the model's journey is kept");
  assert.strictEqual(trajectory[0].title, "开场");
  assert.strictEqual(trajectory[2].phase, "extend", "an unknown phase becomes extend");
  assert.deepStrictEqual(trajectory[2].messageIds, [], "an id the lesson never had is dropped");
});

scenario("the key points fall back to the hub order: centre first", async function () {
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, [], ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。"));
  var points = result.lesson.keyPoints;
  assert.ok(points.length >= 2, "both dossiers contribute a point");
  assert.strictEqual(points[0].conceptId, "c_as", "the centre's one line leads");
  assert.strictEqual(points[1].conceptId, "c_unpack");
  points.forEach(function (point) {
    assert.ok(point.text.length <= 48, "a point stays a point: " + point.text);
  });
});

scenario("the insights come from the learner's own words and corrections", async function () {
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, EVIDENCE_ATOMS, ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。"));
  var insights = result.lesson.insights;
  var bySource = {};
  insights.forEach(function (insight) { bySource[insight.source] = insight; });
  assert.ok(bySource.learner, "the learner's own explanation is an insight");
  assert.strictEqual(bySource.learner.text, "as 绑定的是整块匹配结果");
  assert.strictEqual(bySource.learner.messageId, "m00003", "it keeps the message it came from");
  assert.ok(bySource.correction, "the correction that stuck is an insight");
  assert.strictEqual(bySource.correction.messageId, "m00005");
  assert.ok(composer.INSIGHT_SOURCES[insights[0].source], "every source is a known one");
});

scenario("an open question keeps the message and the concept it belongs to", async function () {
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, EVIDENCE_ATOMS, ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。"));
  var open = result.openQuestions;
  assert.strictEqual(open.length, 1);
  assert.strictEqual(open[0].question, "as 在嵌套模式里绑定哪一层？");
  assert.strictEqual(open[0].messageId, "m00006", "the question keeps its classroom anchor");
  assert.strictEqual(open[0].conceptId, "c_as", "the hint resolves to a dossier the note carries");
  assert.ok(open[0].reason, "the question says why it is still open");
});

scenario("a reworded open question inherits the atom's anchor, kept once", async function () {
  var atoms = [
    {
      atomId: "at9",
      type: "open_question",
      quote: "`sys.stdout.write('hi')` 与 `print('hi')` 在同一行输出上有什么可见差别？依据是 `print` 做了什么而 `write` 没有做。",
      messageId: "m00029",
      conceptHints: ["as 捕获"]
    }
  ];
  var context = ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。", {
    requestJson: async function () {
      return {
        ok: true,
        value: {
          lesson: {
            title: "捕获子模式",
            oneLine: "这节课把 as 捕获讲到了能自测。",
            narrative: "起点（m00002）。卡点（m00004）。收束（m00004）。",
            mentalModel: [{ conceptId: "c_as", relation: "基础" }]
          },
          // The model rewords the evidence question: no backticks, no anchor.
          openQuestions: [{
            question: "sys.stdout.write('hi') 与 print('hi') 在同一行输出上有什么可见差别？依据是 print 做了什么而 write 没有做。",
            reason: "课堂在这一步停住了，没有继续展开"
          }],
          learnerProfile: { strengths: [], misconceptions: [], nextSteps: [] }
        }
      };
    }
  });
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, atoms, context);
  var open = result.openQuestions;
  assert.strictEqual(open.length, 1, "the reworded question is kept once, not duplicated");
  assert.strictEqual(open[0].messageId, "m00029", "the anchor is inherited from the atom it rewords");
  assert.strictEqual(open[0].conceptId, "c_as", "and so is the concept");
});

scenario("an open question typed as learner_question still lends its anchor", async function () {
  var atoms = [
    {
      atomId: "at10",
      type: "learner_question",
      quote: "所以 `zfill(n)` 的机制是仅少补不多退吗？",
      messageId: "m00050",
      conceptHints: ["as 捕获"]
    }
  ];
  var context = ctxFor("起点（m00002）。卡点（m00004）。收束（m00004）。", {
    requestJson: async function () {
      return {
        ok: true,
        value: {
          lesson: {
            title: "捕获子模式",
            oneLine: "这节课把 as 捕获讲到了能自测。",
            narrative: "起点（m00002）。卡点（m00004）。收束（m00004）。",
            mentalModel: [{ conceptId: "c_as", relation: "基础" }]
          },
          // The extractor typed the unresolved question learner_question;
          // the compose stage still surfaces it as open, without an anchor.
          openQuestions: [{
            question: "zfill(n) 的机制是否是「仅少补不多退」？",
            reason: "学习者自己说还不确定，课堂没有继续展开"
          }],
          learnerProfile: { strengths: [], misconceptions: [], nextSteps: [] }
        }
      };
    }
  });
  var result = await composer.composeLesson(HUB_PLAN, HUB_DOSSIERS, atoms, context);
  var open = result.openQuestions;
  assert.strictEqual(open.length, 1, "the surfaced question is kept");
  assert.strictEqual(open[0].messageId, "m00050", "the anchor comes from the learner-question atom");
  assert.strictEqual(open[0].conceptId, "c_as", "and so does the concept");
});

Promise.all(pending).then(function () {
  console.log("v4 lesson composer smoke: PASS");
}, function (error) {
  console.error("v4 lesson composer smoke: FAIL");
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
