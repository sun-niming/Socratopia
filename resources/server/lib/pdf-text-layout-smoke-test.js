"use strict";

/**
 * Smoke test for lib/pdf-text-layout.js
 *
 * The defect it pins: the naive Y-only extractor concatenated pdfjs text runs,
 * so every indented code listing lost its indentation and reached the tutor as
 * invalid Python/JS. Measured on the KUnc textbook (page 28): body font is
 * monospace with charWidth 3.669pt and one indent level = 14.65pt = 4 chars.
 *
 * Run: node resources/server/lib/pdf-text-layout-smoke-test.js
 */

var assert = require("assert");
var fs = require("fs");
var path = require("path");
var PdfTextLayout = require("./pdf-text-layout.js");

var failures = 0;
var checks = 0;

function check(name, fn) {
  checks += 1;
  try {
    fn();
    console.log("PASS " + name);
  } catch (error) {
    failures += 1;
    console.log("FAIL " + name + " :: " + (error && error.message ? error.message : error));
  }
}

var CW = 3.669; // monospace char width used by the KUnc textbook body font

function monoItem(str, x, y, fontName) {
  return {
    str: str,
    width: str.length * CW,
    fontName: fontName || "g_d0_f1",
    transform: [1, 0, 0, 1, x, y]
  };
}

function monoItems(lines, fontName) {
  var out = [];
  lines.forEach(function (line, index) {
    var y = 700 - index * 12;
    out.push(monoItem(line.text, line.x, y, fontName));
  });
  return out;
}

check("monospace code keeps its indentation", function () {
  var items = monoItems([
    { text: "async def main():", x: 61.0 },
    { text: "async with asyncio.TaskGroup() as tg:", x: 75.7 },
    { text: "task1 = tg.create_task(", x: 90.3 },
    { text: "say_after(1, 'hello'))", x: 105.0 }
  ]);
  var text = PdfTextLayout.assemblePageText(items);
  assert.strictEqual(text.split("\n")[0], "async def main():");
  assert.strictEqual(text.split("\n")[1], "    async with asyncio.TaskGroup() as tg:");
  assert.strictEqual(text.split("\n")[2], "        task1 = tg.create_task(");
  assert.strictEqual(text.split("\n")[3], "            say_after(1, 'hello'))");
});

check("proportional prose is unchanged (legacy concatenation)", function () {
  var items = [
    { str: "The quick ", width: 33, fontName: "Times", transform: [1, 0, 0, 1, 61, 700] },
    { str: "brown fox", width: 30, fontName: "Times", transform: [1, 0, 0, 1, 94, 700] }
  ];
  assert.strictEqual(PdfTextLayout.assemblePageText(items), "The quick brown fox");
});

check("header/footer bands do not define the left margin", function () {
  var items = monoItems([
    { text: "first body line", x: 61.0 },
    { text: "second body line", x: 61.0 },
    { text: "indented", x: 75.7 }
  ]);
  items.push(monoItem(" 28 / 365", 285.5, 16.0, "g_d0_f2"));
  var text = PdfTextLayout.assemblePageText(items);
  assert.strictEqual(text.split("\n")[2], "    indented");
  assert.ok(text.indexOf("28 / 365") >= 0, "footer text preserved");
});

check("intra-line gap between separate runs is filled with spaces", function () {
  var items = [
    monoItem("def", 61.0, 700),
    monoItem("f():", 61.0 + 3 * CW + 2 * CW, 700)
  ];
  var text = PdfTextLayout.assemblePageText(items);
  assert.strictEqual(text, "def  f():");
});

check("font stats flag monospace vs proportional", function () {
  var mono = PdfTextLayout.collectFontStats(monoItems([
    { text: "alpha beta gamma", x: 61.0 },
    { text: "delta epsilon", x: 61.0 },
    { text: "zeta eta", x: 61.0 }
  ]));
  assert.strictEqual(mono.get("g_d0_f1").mono, true);
  assert.ok(Math.abs(mono.get("g_d0_f1").charWidth - CW) < 0.01);
  var proportional = PdfTextLayout.collectFontStats([
    { str: "iiiiiiiiii", width: 12, fontName: "Times", transform: [1, 0, 0, 1, 0, 0] },
    { str: "WWWWWWWWWW", width: 80, fontName: "Times", transform: [1, 0, 0, 1, 0, 12] },
    { str: "MMMMMMMMMM", width: 85, fontName: "Times", transform: [1, 0, 0, 1, 0, 24] }
  ]);
  assert.strictEqual(proportional.get("Times").mono, false);
});

check("real textbook page keeps python indentation", function () {
  var appData = process.env.APPDATA;
  if (!appData) {
    console.log("SKIP real textbook page (APPDATA not set)");
    checks -= 1;
    return;
  }
  var pdf = path.join(
    appData,
    "socratopia/project-data/accounts/local/profiles/uolmzgq8/worlds/KU/textbooks/KUnc/LLM应用工程 原文全文汇编.pdf"
  );
  if (!fs.existsSync(pdf)) {
    console.log("SKIP real textbook page (pdf not found)");
    checks -= 1;
    return;
  }
  var pdfjsRoot = path.resolve(__dirname, "../.next/node_modules/pdfjs-dist");
  if (!fs.existsSync(path.join(pdfjsRoot, "legacy/build/pdf.mjs"))) {
    console.log("SKIP real textbook page (pdfjs-dist not installed)");
    checks -= 1;
    return;
  }
  var url = require("url");
  return import(url.pathToFileURL(path.join(pdfjsRoot, "legacy/build/pdf.mjs")).href).then(function (pdfjs) {
    var data = new Uint8Array(fs.readFileSync(pdf));
    return pdfjs.getDocument({ data: data, useSystemFonts: true, disableAutoFetch: true, disableStream: true }).promise
      .then(function (doc) { return doc.getPage(28); })
      .then(function (page) { return page.getTextContent(); })
      .then(function (content) {
        var text = PdfTextLayout.assemblePageText(content.items);
        var lines = text.split("\n");
        var withTask = lines.filter(function (l) { return /async with asyncio\.TaskGroup/.test(l); });
        assert.strictEqual(withTask.length, 1, "TaskGroup line present");
        assert.ok(/^ {4}async with asyncio\.TaskGroup/.test(withTask[0]), "TaskGroup line indented by 4 spaces, got: " + JSON.stringify(withTask[0]));
        var createTask = lines.filter(function (l) { return /task1 = tg\.create_task/.test(l); });
        assert.strictEqual(createTask.length, 1);
        assert.ok(/^ {8}task1 = tg\.create_task/.test(createTask[0]), "task1 line indented by 8 spaces, got: " + JSON.stringify(createTask[0]));
      });
  }).catch(function (error) {
    failures += 1;
    console.log("FAIL real textbook page :: " + (error && error.message ? error.message : error));
  });
});

setTimeout(function () {
  console.log((failures ? "FAILED" : "OK") + " " + (checks - failures) + "/" + checks + " checks");
  process.exit(failures ? 1 : 0);
}, 500);
