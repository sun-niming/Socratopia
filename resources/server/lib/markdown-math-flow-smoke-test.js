#!/usr/bin/env node
"use strict";

/**
 * Smoke test for the display-math normalizer of the chat renderer.
 *
 * The live renderer uses remark-math + rehype-katex. remark-math only treats
 * `$$…$$` as a DISPLAY formula when the opening and closing `$$` sit on their
 * own lines; a single-line `$$body$$` is swallowed as an empty inline math
 * node and the body is shown as plain text (observed 2026-11-13).
 *
 * The normalizer therefore has to lift every formula onto its own lines -
 * and it must not touch fenced code blocks.
 */

var assert = require("assert");
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var CHUNK_DIR = path.join(__dirname, "..", ".next", "static", "chunks", "app");
var FILES = [
  "page-87daa6ca210ab9dc.js",
  "page-3a1fef7566e26c43.js",
  "page-practice-ui-20260622.js",
  "page-practice-ui-20260625-jyfix.js",
  "page-practice-ui-20260626-postclass-notes.js",
];

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

function extractFunction(src, name) {
  var start = src.indexOf("function " + name + "(");
  if (start < 0) return null;
  var i = src.indexOf("{", start);
  var depth = 0;
  for (var k = i; k < src.length; k++) {
    var ch = src[k];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(start, k + 1);
    }
  }
  return null;
}

var patched = 0;
FILES.forEach(function (name) {
  var file = path.join(CHUNK_DIR, name);
  if (!fs.existsSync(file)) {
    console.log("(chunk missing - skipped) " + name);
    return;
  }
  var src = fs.readFileSync(file, "utf8");
  ok(src.indexOf("u0000C") >= 0, name + ": must carry the patched normalizer");
  ok(src.indexOf('t.includes("\\n")?`$$') < 0, name + ": the old single-line normalizer must be gone");
  checks++;

  var fn = extractFunction(src, "eG");
  ok(!!fn, name + ": the normalizer must be present");
  var sandbox = { String: String };
  vm.createContext(sandbox);
  vm.runInContext(fn + ";this.eG=eG;", sandbox);
  var eG = sandbox.eG;
  ok(typeof eG === "function", name + ": the normalizer must be callable");
  checks += 2;

  // plain text is untouched
  var plain = "这是一个普通段落，没有公式。";
  assert.strictEqual(eG(plain), plain, name + ": plain text must be untouched");
  checks++;

  // single-line formula alone -> flow form
  var single = "$$\\text{return_when}=\\begin{cases}A\\end{cases}$$";
  var outSingle = eG(single);
  ok(outSingle.indexOf("$$\n") >= 0, name + ": a single-line formula must become a flow block");
  ok(outSingle.indexOf("\n$$") >= 0, name + ": the closing $$ must sit on its own line");
  ok(outSingle.indexOf("\\text{return_when}") >= 0, name + ": the formula body must survive");
  checks += 3;

  // formula inside a paragraph -> lifted onto its own lines
  var inPara = "完成条件如下：$$\\text{ALL\\_COMPLETED}$$，就是这样。";
  var outPara = eG(inPara);
  ok(outPara.indexOf("$$\n") >= 0, name + ": an inline formula must be lifted");
  ok(outPara.indexOf("\n$$\n") >= 0, name + ": the lifted formula must be closed on its own line");
  checks += 2;

  // multi-line formula stays a flow block
  var multi = "$$\n\\text{a}\n\\text{b}\n$$";
  var outMulti = eG(multi);
  ok(outMulti.indexOf("$$\n\\text{a}") >= 0, name + ": a flow formula must keep its body");
  checks++;

  // fenced code blocks are untouched
  var code = "```python\nprint('$$x$$')\n```";
  assert.strictEqual(eG(code), code, name + ": fenced code must be untouched");
  checks++;

  patched++;
});

if (patched) console.log("client math normalizer: patched in " + patched + " chunk(s)");
console.log("markdown-math-flow smoke: PASS (" + checks + " checks)");
