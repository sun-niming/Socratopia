"use strict";

// Post-class notes 2.0 — shared test fixture.
//
// The lesson is a miniature of the real sample the 2.0 design was written
// against: the `as` capture pattern from a Python pattern-matching lesson.
// It has the pieces every stage needs — a definition, a code example, a
// learner explanation, a misconception and its correction — and it is small
// enough that a smoke test can assert on it exactly.
//
// The mock model answers per stage and never touches the network.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §1.2, §3.5.

var MESSAGES = [
  { role: "assistant", content: "我们从模式匹配的绑定范围开始。" },
  { role: "user", content: "as 到底绑定什么？" },
  { role: "assistant", content: "as 将已经匹配成功的子模式整体绑定给一个名字。" },
  { role: "assistant", content: "看这段代码：\n```python\ncase (Point(x1, y1), Point(x2, y2) as p2):\n    ...\n```\n对应教材第 59 页。" },
  { role: "user", content: "表示 Point(x2, y2) 匹配到的结果" },
  { role: "assistant", content: "对，p2 绑定的是第二个 Point 对象本身，x2、y2 绑定它的两个属性。输入必须是两个点组成的序列，as 才有东西可绑。" },
  { role: "user", content: "那裸名字 p2 呢？" },
  { role: "assistant", content: "裸名字是捕获变量，永远成功；Color.RED 是命名常量，按值比较。" },
  { role: "user", content: "我以为 as 会覆盖内层捕获" },
  { role: "assistant", content: "不会。as 是整块命名，内层字段捕获同时存在。" }
];

var QUOTES = {
  definition: "as 将已经匹配成功的子模式整体绑定给一个名字。",
  code: "case (Point(x1, y1), Point(x2, y2) as p2):",
  learnerExplanation: "表示 Point(x2, y2) 匹配到的结果",
  mechanism: "p2 绑定的是第二个 Point 对象本身，x2、y2 绑定它的两个属性。",
  condition: "输入必须是两个点组成的序列，as 才有东西可绑。",
  contrast: "裸名字是捕获变量，永远成功；Color.RED 是命名常量，按值比较。",
  misconception: "我以为 as 会覆盖内层捕获",
  correction: "不会。as 是整块命名，内层字段捕获同时存在。"
};

var ATOMS = [
  { type: "definition", conceptHints: ["as 捕获子模式"], quote: QUOTES.definition, messageId: "m00002", speaker: "tutor", salience: 5, confidence: 0.95 },
  { type: "code", conceptHints: ["as 捕获子模式"], quote: QUOTES.code, messageId: "m00003", speaker: "tutor", page: 59, salience: 5, confidence: 0.9 },
  { type: "learner_explanation", conceptHints: ["as 捕获子模式"], quote: QUOTES.learnerExplanation, messageId: "m00004", speaker: "learner", salience: 4, confidence: 0.9 },
  { type: "mechanism", conceptHints: ["as 捕获子模式"], quote: QUOTES.mechanism, messageId: "m00005", speaker: "tutor", salience: 5, confidence: 0.9 },
  { type: "mechanism", conceptHints: ["as 捕获子模式"], quote: QUOTES.condition, messageId: "m00005", speaker: "tutor", salience: 4, confidence: 0.85 },
  { type: "contrast", conceptHints: ["as 捕获子模式", "捕获变量与命名常量"], quote: QUOTES.contrast, messageId: "m00007", speaker: "tutor", salience: 4, confidence: 0.85 },
  { type: "misconception", conceptHints: ["as 捕获子模式"], quote: QUOTES.misconception, messageId: "m00008", speaker: "learner", salience: 5, confidence: 0.9 },
  { type: "correction", conceptHints: ["as 捕获子模式"], quote: QUOTES.correction, messageId: "m00009", speaker: "tutor", salience: 5, confidence: 0.9 }
];

var CONCEPT_GRAPH = {
  textbookId: "KUnc",
  source: { type: "llm", title: "LLM应用工程 原文全文汇编" },
  concepts: [
    {
      conceptId: "pattern-capture",
      title: "模式匹配：as 与捕获变量",
      aliases: ["as 捕获子模式", "捕获变量与命名常量"],
      description: "as 把整块匹配结果命名，裸名字捕获单个值。",
      prerequisites: [],
      commonMisconceptions: ["以为 as 会覆盖内层捕获"],
      sourcePages: [59]
    }
  ]
};

var KB_QUEUE = [
  { cardId: "card-059", conceptId: "pattern-capture", title: "模式匹配：as 与捕获变量", sourcePages: [59] }
];

// The atom ids the pipeline assigns, in the order the fixture lists them.
function atomIdFor(quote) {
  for (var i = 0; i < ATOMS.length; i++) {
    if (ATOMS[i].quote === quote) return "ev_" + String(i + 1).padStart(6, "0");
  }
  return null;
}

// The dossier the mock model writes for the fixture's one core concept.
function dossierPayload() {
  return {
    conceptId: "pattern-capture",
    title: "模式匹配：as 与捕获变量",
    aliases: ["as 捕获子模式"],
    oneLine: "as 将已经匹配成功的子模式整体绑定给一个名字。",
    why: "学习者在这里反复确认 as 绑定的是整块还是属性：裸名字一次只能拿到其中一个，as 让你两者都要。",
    mechanism: {
      summary: "as 在整块匹配成功之后，额外给整块起一个名字。",
      steps: [
        { text: "输入先按外层模式匹配。", evidenceIds: [] },
        { text: "内层 x2、y2 各自捕获第二个 Point 的属性。", evidenceIds: [] },
        { text: "as p2 在整块匹配成功后，把第二个 Point 对象本身绑定给 p2。", evidenceIds: [] },
        { text: "输入必须是两个点组成的序列，否则整块不成立，p2 没有可绑定的对象。", evidenceIds: [] }
      ],
      conditions: ["输入必须是两个点组成的序列"]
    },
    workedExample: {
      code: "case (Point(x1, y1), Point(x2, y2) as p2):",
      output: "p2 是第二个 Point",
      note: "p2 是对象本身，x2、y2 是它的字段"
    },
    contrast: [
      {
        withConcept: "捕获变量",
        boundary: "裸名字永远成功，as 需要整块匹配成功",
        similarity: "两者都把名字绑定到匹配结果上",
        evidenceIds: []
      }
    ],
    misconception: {
      learnerBelief: QUOTES.misconception,
      correction: QUOTES.correction,
      evidenceIds: []
    },
    learnerVoice: [
      { quote: QUOTES.learnerExplanation, messageId: "m00004", note: "说明他已经把 p2 理解成整块对象" }
    ],
    textbookAnchor: {
      page: 59,
      original: "case (Point(x1, y1), Point(x2, y2) as p2):",
      translation: "把第二个点整体命名为 p2"
    },
    checks: [
      {
        prompt: "给定 case (Point(x1,y1), Point(x2,y2) as p2):，写出 p2 / x2 / y2 分别绑定什么。",
        answer: "p2 绑定第二个 Point 对象本身；x2、y2 绑定它的两个属性。",
        rubric: "三点全对为掌握",
        difficulty: 2
      },
      {
        prompt: "如果输入是三个点，as 还能绑定吗？为什么？",
        answer: "不能，as 需要两个点组成的序列才能匹配整块。",
        rubric: "答出条件即掌握",
        difficulty: 3
      }
    ],
    sources: [
      { messageId: "m00002", quote: QUOTES.definition },
      { messageId: "m00003", quote: QUOTES.code },
      { messageId: "m00004", quote: QUOTES.learnerExplanation },
      { messageId: "m00005", quote: QUOTES.mechanism },
      { messageId: "m00005", quote: QUOTES.condition },
      { messageId: "m00007", quote: QUOTES.contrast },
      { messageId: "m00008", quote: QUOTES.misconception },
      { messageId: "m00009", quote: QUOTES.correction }
    ],
    gaps: [],
    confidence: 0.9
  };
}

var COMPOSE_PAYLOAD = {
  lesson: {
    title: "模式匹配、函数对象与名称查找",
    oneLine: "这节课把「as 绑定什么」讲清楚，并连上了「捕获变量与命名常量」的区分。",
    narrative: "起点：对话从模式匹配的绑定范围开始（m00000），先把要解决的问题摆出来。卡点：学习者在 as 到底绑定整块还是属性上停了一下（m00004），说出了自己的理解。收束：最后形成的是「整块命名 + 内层字段并存」这个区分（m00009），仍未解决的是 as 在更复杂模式里的边界。",
    mentalModel: [{ conceptId: "pattern-capture", relation: "先分清 as 捕获整块、裸名字捕获变量" }]
  },
  openQuestions: [{ question: "as 在嵌套模式里绑定哪一层？", reason: "课堂明确说后面再讲" }],
  learnerProfile: {
    strengths: ["学习者自己说出了 p2 是整块对象"],
    misconceptions: [{ belief: QUOTES.misconception, corrected: true, conceptId: "pattern-capture" }],
    nextSteps: ["把 as 与裸名字的区别写成两张对照表"]
  }
};

// Extracts the atoms the pipeline sent, so the mock can cite real atom ids.
function parseAtomMap(userContent) {
  var map = {};
  var order = [];
  var re = /"atomId"\s*:\s*"(ev_\d+)"/g;
  var match;
  while ((match = re.exec(String(userContent || ""))) !== null) {
    order.push({ id: match[1], at: match.index });
  }
  order.forEach(function (entry, index) {
    var end = index + 1 < order.length ? order[index + 1].at : String(userContent || "").length;
    var slice = String(userContent).slice(entry.at, end);
    var quote = slice.match(/"quote"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (quote) {
      try {
        map[JSON.parse('"' + quote[1] + '"')] = entry.id;
      } catch (_) {
        map[quote[1]] = entry.id;
      }
    }
  });
  return map;
}

// A mock model.  `options.overrides` replaces a stage's payload.
function createMockLLM(options) {
  var opts = options || {};
  var calls = [];

  function payloadFor(stage, request) {
    if (opts.overrides && typeof opts.overrides[stage] === "function") {
      return opts.overrides[stage](request);
    }
    if (opts.overrides && opts.overrides[stage]) return opts.overrides[stage];

    if (stage === "extract") return { atoms: ATOMS.slice() };
    if (stage === "align") {
      return {
        merges: [],
        core: [{ conceptId: "pattern-capture", reason: "本课的起点概念" }],
        supporting: [],
        deferred: []
      };
    }
    if (stage === "dossier" || stage === "repair") {
      var payload = dossierPayload();
      var map = parseAtomMap(request.userContent);
      var ids = [];
      Object.keys(map).forEach(function (quote) { ids.push(map[quote]); });
      payload.mechanism.steps.forEach(function (step, index) {
        // Point each step at the atom it actually came from.
        var wanted = [QUOTES.definition, QUOTES.mechanism, QUOTES.mechanism, QUOTES.condition][index];
        step.evidenceIds = map[wanted] ? [map[wanted]] : ids.slice(0, 1);
      });
      payload.contrast[0].evidenceIds = map[QUOTES.contrast] ? [map[QUOTES.contrast]] : [];
      payload.misconception.evidenceIds = [
        map[QUOTES.misconception] || null,
        map[QUOTES.correction] || null
      ].filter(Boolean);
      return payload;
    }
    if (stage === "compose") return COMPOSE_PAYLOAD;
    if (stage === "validate") {
      var claims = [];
      var claimRe = /^\d+\.\s+(.+)$/gm;
      var body = String(request.userContent || "");
      var claimsBlock = body.split("# evidence")[0];
      var match;
      while ((match = claimRe.exec(claimsBlock)) !== null) claims.push(match[1].trim());
      return {
        verdicts: claims.map(function (claim) {
          return { claim: claim, supported: true, reason: "证据里能找到对应内容" };
        })
      };
    }
    return {};
  }

  async function callModel(request) {
    calls.push({ stage: request.stage, maxTokens: request.maxTokens });
    var payload = payloadFor(request.stage, request);
    var content = JSON.stringify(payload);
    return {
      content: content,
      reasoning: "",
      finishReason: "stop",
      model: "mock-model",
      promptTokens: Math.ceil(String(request.userContent || "").length / 4),
      completionTokens: Math.ceil(content.length / 4),
      httpStatus: 200,
      contentType: "application/json",
      elapsedMs: 5
    };
  }

  callModel.calls = calls;
  return callModel;
}

module.exports = {
  MESSAGES: MESSAGES,
  QUOTES: QUOTES,
  ATOMS: ATOMS,
  CONCEPT_GRAPH: CONCEPT_GRAPH,
  KB_QUEUE: KB_QUEUE,
  atomIdFor: atomIdFor,
  dossierPayload: dossierPayload,
  composePayload: COMPOSE_PAYLOAD,
  parseAtomMap: parseAtomMap,
  createMockLLM: createMockLLM
};
