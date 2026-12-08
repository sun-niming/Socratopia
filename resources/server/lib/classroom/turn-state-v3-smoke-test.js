#!/usr/bin/env node
"use strict";

/**
 * Smoke test for the TeachingTurnEnvelope v3 guard (plan §5.6).
 *
 * Covers:
 *  - a well-formed turn: no hard issue, the envelope is invisible to the reader
 *  - a missing envelope is a HARD failure and can never become an "advance"
 *  - an envelope naming a concept this turn was not allowed to teach
 *  - the deterministic citation repair (shape ④ -> canonical two lines)
 *  - two questions in one turn is a soft issue, not a degraded turn
 *  - a question mark inside a citation does not count as a second question
 */

var assert = require("assert");

// The citation repair is behind a rollout switch (plan R5.3). Pin it before the
// module is loaded so this test asserts the same behaviour everywhere.
process.env.SOCRATOPIA_CITATION_NORMALIZE = "1";

var Turn = require("./turn-state-v3.js");
var Citation = require("./citation-normalizer.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

var CONCEPT = "253_模块只导入一次与重新加载";
var FRAME = {
  conceptId: CONCEPT,
  title: "模块只导入一次与重新加载",
  allowedConceptIds: [CONCEPT],
};

function envelope(concept, verdict) {
  return '<!-- TURN_STATE: {"concept":"' + concept + '","verdict":"' + verdict + '"} -->';
}

// --- 1. a well-formed turn ---------------------------------------------------

var good = [
  "先说结论：模块只导入一次就够了。",
  "",
  '原文（第 80 页）："A module is imported only once."',
  "译文：模块只会被导入一次。",
  "",
  "关于「模块只导入一次与重新加载」，import 之后再 import 第二次会发生什么？",
  envelope(CONCEPT, "advance"),
].join("\n");

var verdict = Turn.validateTurn({ rawText: good, frame: FRAME });
ok(verdict.issues.indexOf("missing_turn_state") < 0, "a well-formed turn has no missing_turn_state");
ok(verdict.issues.indexOf("no_closing_question") < 0, "a well-formed turn ends with a question");
ok(verdict.issues.indexOf("question_concept_unbound") < 0, "the closing question names the concept");
ok(verdict.degraded === false, "a well-formed turn is not degraded");
ok(verdict.verdict === "advance", "a well-formed turn keeps the envelope verdict");
ok(verdict.visible.indexOf("TURN_STATE") < 0, "the envelope never reaches the visible text");
ok(verdict.visible.indexOf("<!--") < 0, "no hidden comment survives in the visible text");

// --- 2. a missing envelope is a hard failure --------------------------------

var withoutEnvelope = Turn.validateTurn({
  rawText: "先说结论：模块只导入一次就够了。\n\n关于「模块只导入一次与重新加载」，再 import 一次会怎样？",
  frame: FRAME
});
ok(withoutEnvelope.issues.indexOf("missing_turn_state") >= 0, "a missing envelope is reported");
ok(withoutEnvelope.degraded === true, "a missing envelope degrades the turn");
ok(withoutEnvelope.verdict === "hold", "a missing envelope is held, never advanced");
ok(withoutEnvelope.envelope === null, "a missing envelope parses to null");

// --- 3. an envelope for a concept this turn may not teach --------------------

var foreign = Turn.validateTurn({
  rawText: "别的卡片。\n\n关于「模块只导入一次与重新加载」，再 import 一次会怎样？\n" + envelope("999_别的卡片", "advance"),
  frame: FRAME
});
ok(foreign.issues.indexOf("envelope_concept_mismatch") >= 0, "a foreign concept is reported");
ok(foreign.verdict === "hold", "a foreign concept is held");
ok(foreign.degraded === true, "a foreign concept degrades the turn");

// --- 4. the citation repair (shape ④) ---------------------------------------

var shape4 = [
  "先说结论：编译版本是对照写的。",
  "",
  '**"against the compiled version."**',
  "译文：对照编译版本。（第 80 页）",
  "",
  "关于「模块只导入一次与重新加载」，编译版本意味着什么？",
  envelope(CONCEPT, "advance"),
].join("\n");

var repaired = Turn.validateTurn({ rawText: shape4, frame: FRAME });
ok(repaired.repair === "citation_normalized", "the wrong citation shape is repaired");
ok(/原文（第 80 页）：/.test(repaired.visible), "the repair produces the canonical original line");
ok(/译文：对照编译版本。/.test(repaired.visible), "the repair moves the page onto the original line");
ok(repaired.visible.indexOf("（第 80 页）\n") < 0 || !/译文：[^\\n]*第 80 页/.test(repaired.visible), "the page stays on the original line only");
// The metric looks at the text the learner saw (plan review P3): the wrong
// shape must be reported even though the repair knows how to fix it.
ok(repaired.issues.indexOf("citation_shape_invalid") >= 0, "the pre-repair shape is reported");
ok(repaired.rawProseChars === Turn.stripHidden(shape4).length, "the raw length is the length of the text the learner saw");

// --- 5. two questions in one turn (soft) ------------------------------------

var twoQuestions = Turn.validateTurn({
  rawText: "先说结论：模块只导入一次就够了。这样清楚吗？\n\n关于「模块只导入一次与重新加载」，再 import 一次会怎样？\n" + envelope(CONCEPT, "advance"),
  frame: FRAME
});
ok(twoQuestions.issues.indexOf("multi_question") >= 0, "two questions are reported");
ok(twoQuestions.degraded === false, "two questions do not degrade the turn");
ok(twoQuestions.verdict === "advance", "two questions do not hold the turn back");

// --- 6. a question mark inside a citation is not a second question ----------

var quoted = Turn.validateTurn({
  rawText: [
    "先说结论：会重置。",
    "",
    '原文（第 80 页）："Is it reset?"',
    "译文：会被重置吗？",
    "",
    "关于「模块只导入一次与重新加载」，什么时候会重置？",
    envelope(CONCEPT, "advance"),
  ].join("\n"),
  frame: FRAME
});
ok(quoted.issues.indexOf("multi_question") < 0, "a question mark inside a citation is not a second question");

// --- the normalizer is idempotent and never invents a page ------------------

var once = Citation.normalize('原文："A module is imported only once."\n译文：模块只会被导入一次。');
var twice = Citation.normalize(once);
ok(once === twice, "the citation normalizer is idempotent");
ok(!/第 \d+ 页/.test(once), "the normalizer never invents a page number");

// --- 7. the citation repair is behind a rollout switch ----------------------

var featurePath = require.resolve("./features.js");
var turnPath = require.resolve("./turn-state-v3.js");

delete require.cache[featurePath];
delete require.cache[turnPath];
process.env.SOCRATOPIA_CITATION_NORMALIZE = "0";
var TurnNoRepair = require("./turn-state-v3.js");
var observed = TurnNoRepair.validateTurn({ rawText: shape4, frame: FRAME });
ok(observed.repair === null, "the citation repair is skipped when the switch is off");
ok(observed.issues.indexOf("citation_shape_invalid") >= 0, "the wrong shape is observed when the switch is off");
ok(observed.visible.indexOf("原文（第 80 页）") < 0, "the visible text is untouched when the switch is off");

process.env.SOCRATOPIA_CITATION_NORMALIZE = "1";
delete require.cache[featurePath];
delete require.cache[turnPath];

// --- 8. a formula has its own line ------------------------------------------

var inlineMath = Turn.validateTurn({
  rawText: "先说结论：$a^2 + b^2$ 就是勾股定理。\n\n关于「模块只导入一次与重新加载」，再 import 一次会怎样？\n" + envelope(CONCEPT, "advance"),
  frame: FRAME
});
ok(inlineMath.issues.indexOf("formula_inline") >= 0, "a formula inside a sentence is reported");

var price = Turn.validateTurn({
  rawText: "先说结论：价格是 5 元。\n\n关于「模块只导入一次与重新加载」，再 import 一次会怎样？\n" + envelope(CONCEPT, "advance"),
  frame: FRAME
});
ok(price.issues.indexOf("formula_inline") < 0, "a plain sentence is not a formula");

console.log("ok - turn-state-v3: " + checks + " checks passed");
