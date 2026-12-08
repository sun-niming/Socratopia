// assets-serialize-figure-order-guide-smoke-test.js — the *figure order guide*
// wording (lib/assets/serialize.js figureOrderGuide).
//
// Run: node <this file>
//
// 2026-11-15: the tutor wrote `![…](asset://ast_new)` — a placeholder id of its
// own making — and the client rendered a broken picture.  The guide told it
// "cite the id the catalogue carries" without ever saying that the id must be a
// real one and that a placeholder id is forbidden.  These tests pin the
// tightened wording and the fact that the *injection* mechanism (how often and
// where the guide is emitted) did not move.
//
// 2026-11-17: naming the forbidden form did NOT help — the guide spelled out
// `asset://ast_new` and the tutor answered with `asset://ast_new_placeholder`,
// a near-copy of the very string we told it not to write.  The guide must now
// forbid inventing an id *without* showing an invented id, and must name the
// concrete fallback: a figure that is not in the catalogue does not exist yet,
// so draw it.
"use strict";

var assert = require("assert");

var serialize = require("./serialize.js");

var results = [];

function test(name, fn) {
  try {
    fn();
    results.push({ name: name, ok: true });
    console.log("  PASS  " + name);
  } catch (error) {
    results.push({ name: name, ok: false });
    console.log("  FAIL  " + name);
    console.log("        " + (error && error.stack ? error.stack.split("\n").slice(0, 5).join("\n        ") : error));
  }
}

function withGlobals(patch, fn) {
  var keys = Object.keys(patch);
  var saved = keys.map(function (key) { return [key, global[key]]; });
  keys.forEach(function (key) {
    if (patch[key] === undefined) delete global[key];
    else global[key] = patch[key];
  });
  try {
    fn();
  } finally {
    saved.forEach(function (pair) {
      if (pair[1] === undefined) delete global[pair[0]];
      else global[pair[0]] = pair[1];
    });
  }
}

// The third numbered rule of the guide — the one that says how to *cite* an
// existing figure.
function rule3(guide) {
  var line = guide.split("\n").filter(function (row) { return row.indexOf("3. ") === 0; })[0] || "";
  assert.ok(line, "the guide must carry a third rule");
  return line;
}

console.log("assets/serialize.js — figure order guide");

test("zh: citing a figure needs a complete real id and forbids made-up ids", function () {
  var rule = rule3(serialize.figureOrderGuide({}));
  assert.ok(rule.indexOf("完整真实 id") > 0, rule);
  assert.ok(rule.indexOf("目录里") > 0, rule);
  assert.ok(rule.indexOf("绝不") > 0, rule);
  // The forbidden id must NOT be spelled out: on 2026-11-17 the tutor answered
  // the guide's own example with a near-copy of it.
  assert.ok(rule.indexOf("ast_new") < 0, "the guide must not show an invented id: " + rule);
  assert.ok(rule.indexOf("```svg") > 0, "a new figure is drawn, not cited: " + rule);
  assert.ok(rule.indexOf("[图片: …]") > 0, "the shorthand stays the answer for a missing id: " + rule);
});

test("en: citing a figure needs a complete real id and forbids made-up ids", function () {
  var rule = rule3(serialize.figureOrderGuide({ lang: "english" }));
  assert.ok(rule.indexOf("complete, real id") > 0, rule);
  assert.ok(rule.indexOf("catalogue") > 0, rule);
  assert.ok(rule.toLowerCase().indexOf("never invent an id") > 0, rule);
  assert.ok(rule.indexOf("ast_new") < 0, "the guide must not show an invented id: " + rule);
  assert.ok(rule.indexOf("```svg") > 0, "a new figure is drawn, not cited: " + rule);
  assert.ok(rule.indexOf("[图片: …]") > 0, "the shorthand stays the answer for a missing id: " + rule);
});

test("the rule names the fallback: a figure outside the catalogue has to be drawn", function () {
  // The model planned an SVG and then cited an id instead.  Rule 3 must therefore
  // say, in both languages, that a figure which is not in the catalogue does not
  // exist yet and has to be drawn.
  var zh = rule3(serialize.figureOrderGuide({}));
  assert.ok(zh.indexOf("还不存在") > 0, zh);
  assert.ok(zh.indexOf("自己写") > 0, zh);
  var en = rule3(serialize.figureOrderGuide({ lang: "english" }));
  assert.ok(en.toLowerCase().indexOf("does not exist yet") > 0, en);
  assert.ok(en.toLowerCase().indexOf("draw it yourself") > 0, en);
});

test("the wording the old guide carried is still there", function () {
  var zh = serialize.figureOrderGuide({});
  var en = serialize.figureOrderGuide({ lang: "english" });
  assert.ok(zh.indexOf("本来就是") > 0 && zh.indexOf("简写") > 0, "zh keeps the history-form note");
  assert.ok(zh.indexOf("每轮最多 4 张新图") > 0, "zh keeps the per-turn budget");
  assert.ok(en.indexOf("copy that anchor") > 0, "en keeps the history-form note");
  assert.ok(en.indexOf("at most 4 new figures") > 0, "en keeps the per-turn budget");
});

test("the injection mechanism did not move", function () {
  // The guide is still the tail of the per-turn block, still emitted when the
  // world has no figure at all, and the whole block still obeys the operator
  // switch.
  withGlobals({ __ASSETS_INDEX__: undefined }, function () {
    assert.strictEqual(serialize.figureCatalogue({}), serialize.figureOrderGuide({}), "no index -> the guide alone");
  });
  withGlobals({
    __ASSETS_INDEX__: { list: function () { return []; }, get: function () { return null; } },
    __SOCRATOPIA_SET__: { assets: { figureLayer: false } },
  }, function () {
    assert.strictEqual(serialize.figureCatalogue({}), "", "figureLayer:false still silences the block");
  });
  withGlobals({
    __ASSETS_INDEX__: {
      list: function () { return [{ id: "ast_0123456789abcdef", kind: "svg", svgTitle: "时序图" }]; },
      get: function (id) { return { id: id, kind: "svg", svgTitle: "时序图" }; },
    },
  }, function () {
    var block = serialize.figureCatalogue({});
    assert.ok(block.indexOf("![SVG 示意图](asset://ast_0123456789abcdef)") > 0, block);
    assert.ok(block.indexOf(serialize.figureOrderGuide({})) > 0, "the guide still closes the block");
  });
});

console.log("");
var failed = results.filter(function (entry) { return !entry.ok; });
console.log("assets-serialize-figure-order-guide: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
if (failed.length) process.exit(1);
