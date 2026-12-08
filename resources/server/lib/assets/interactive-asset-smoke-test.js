// interactive-asset-smoke-test.js — self-contained tests for the interactive
// teaching-animation pipeline: lib/assets/interactive-runtime.js (policy +
// control-bar wrapper), the `interactive` asset kind in store.js / http.js,
// the ```interaction fence in intents.js, and the CSP handshake the framed
// document needs.
//
// No app, no network, no LLM.  Run: node <this file>
"use strict";

var assert = require("assert");
var fs = require("fs");
var http = require("http");
var os = require("os");
var path = require("path");

var runtime = require("./interactive-runtime.js");
var store = require("./store.js");
var assetsIndex = require("./index.js");
var assetsHttp = require("./http.js");
var intents = require("./intents.js");
var csp = require("../csp.js");

var results = [];
var TMP = fs.mkdtempSync(path.join(os.tmpdir(), "assets-interactive-"));
var SCOPE = { projectRoot: TMP, accountId: "acct", profileId: "p1", worldId: "w1" };

async function test(name, fn) {
  try {
    await fn();
    results.push({ name: name, ok: true });
    console.log("  PASS  " + name);
  } catch (error) {
    results.push({ name: name, ok: false });
    console.log("  FAIL  " + name);
    console.log("        " + (error && error.stack ? error.stack.split("\\n").slice(0, 6).join("\\n        ") : error));
  }
}

// A teaching animation the tutor would write: one self-contained document that
// redraws itself at time t.
var ANIMATION = [
  "<!doctype html>",
  "<html lang=\"zh\">",
  "<head><meta charset=\"utf-8\"><title>握手过程</title>",
  "<style>html,body{margin:0}#diagram{width:1280px;height:720px;background:#fff}</style></head>",
  "<body>",
  "<svg id=\"diagram\" viewBox=\"0 0 1280 720\" xmlns=\"http://www.w3.org/2000/svg\">",
  "<rect x=\"40\" y=\"40\" width=\"200\" height=\"80\" fill=\"#eef\"/></svg>",
  "<script>",
  "window.__beats = [0, 1.5, 3.0, 4.5, 6.0];",
  "window.__frame = function (t) {",
  "  var svg = document.getElementById('diagram');",
  "  if (svg) svg.setAttribute('data-t', String(t));",
  "};",
  "window.__frame(0);",
  "</script>",
  "</body></html>",
].join("\n");

function request(method, requestPath, options) {
  options = options || {};
  var url = new URL("http://127.0.0.1:3000" + requestPath);
  if (options.query) {
    Object.keys(options.query).forEach(function (key) { url.searchParams.set(key, options.query[key]); });
  }
  var body = options.body || {};
  return {
    method: method,
    url: url.toString(),
    headers: options.headers || {},
    nextUrl: { pathname: url.pathname, searchParams: url.searchParams },
    json: function () { return Promise.resolve(body); },
    clone: function () { return { json: function () { return Promise.resolve(body); } }; },
    __body: body,
  };
}

(async function suite() {
  console.log("assets/interactive-runtime.js + interactive asset kind");
  var savedProjectRoot = process.env.PROJECT_ROOT;
  process.env.PROJECT_ROOT = TMP;
  global.__SOCRATOPIA_ACCOUNT_CONTEXT__ = function () { return { active: true, accountId: "acct" }; };

  var handlers = assetsHttp.createAssetHandlers({ store: store, index: assetsIndex });

  await test("the runtime accepts a well-formed animation", function () {
    var check = runtime.validateInteractiveHtml(ANIMATION);
    assert.ok(!check.invalid, "unexpected rejection: " + check.invalid);
    assert.ok(check.value.indexOf("__frame") > 0);
  });

  await test("the runtime refuses documents that reach outside", function () {
    var cases = [
      ["<html><body><script src=\"https://evil.example/x.js\"></script></body></html>", "external script"],
      ["<html><body>fetch('https://evil.example')</body></html>", "network call"],
      ["<html><body><img src=\"https://evil.example/a.png\"></body></html>", "external url"],
      ["<html><body><iframe src=\"x\"></iframe></body></html>", "iframe"],
      ["<html><body>new WebSocket('wss://evil.example')</body></html>", "websocket"],
    ];
    cases.forEach(function (entry) {
      var check = runtime.validateInteractiveHtml(entry[0]);
      assert.ok(check.invalid, "must refuse: " + entry[1]);
    });
    var noFrame = runtime.validateInteractiveHtml("<html><body><svg></svg></body></html>");
    assert.ok(noFrame.invalid, "must refuse a document without __frame");
    var huge = runtime.validateInteractiveHtml("<html><body>" + new Array(runtime.MAX_INTERACTIVE_BYTES).join("x") + "</body></html>");
    assert.ok(huge.invalid, "must refuse an oversized document");
  });

  await test("the wrapper adds the control bar and the controller API", function () {
    var wrapped = runtime.wrapInteractiveHtml(ANIMATION);
    assert.ok(wrapped, "wrapping must succeed");
    assert.ok(wrapped.indexOf("__socratopia_ctl") > 0, "the control bar is present");
    assert.ok(wrapped.indexOf("window.__ctl") > 0, "the controller API is present");
    assert.ok(wrapped.indexOf("__frame") > 0, "the animation itself survives");
    assert.ok(wrapped.indexOf("</body>") > 0);
    // The wrapped document must still pass the policy it has to live under.
    var check = runtime.validateInteractiveHtml(wrapped);
    assert.ok(!check.invalid, "the wrapper must not break the policy: " + check.invalid);
  });

  await test("the wrapped document carries its own policy inside itself", function () {
    var wrapped = runtime.wrapInteractiveHtml(ANIMATION);
    assert.ok(wrapped.indexOf('http-equiv="Content-Security-Policy"') > 0, "the document carries a <meta> policy");
    assert.ok(wrapped.indexOf("connect-src 'none'") > 0, "the network is closed");
    assert.ok(wrapped.indexOf("default-src 'none'") > 0, "nothing is loaded by default");
    // frame-ancestors is ignored when it arrives in a <meta> element, so it
    // must not be in the in-document policy (only in the response header).
    assert.ok(wrapped.indexOf("frame-ancestors") < 0, "frame-ancestors does not belong in a <meta> policy");
    assert.ok(runtime.INTERACTIVE_CSP.indexOf("frame-ancestors 'self'") > 0, "the header policy names the allowed ancestor");
    assert.ok(runtime.INTERACTIVE_CSP.indexOf(runtime.INTERACTIVE_DOC_CSP) === 0, "both policies share one base");
  });

  await test("the store keeps an interactive asset and serves it as html", async function () {
    var created = await store.createAsset({ kind: "interactive", htmlSource: ANIMATION, scope: SCOPE, caption: "握手" });
    assert.match(created.assetId, store.ASSET_ID_RE);
    assert.ok(created.file.endsWith(".html"), "the file is an .html document");
    var record = created.record;
    assert.strictEqual(record.kind, "interactive");
    assert.strictEqual(record.width, runtime.STAGE_WIDTH);
    var read = store.readAssetFile(created.assetId, null, SCOPE);
    assert.strictEqual(read.contentType, "text/html; charset=utf-8");
    assert.ok(fs.readFileSync(read.path, "utf8").indexOf("__frame") > 0);
  });

  await test("the store refuses an interactive document that reaches outside", async function () {
    var failed = false;
    try {
      await store.createAsset({ kind: "interactive", htmlSource: "<html><body>fetch('https://evil.example')</body></html>", scope: SCOPE });
    } catch (error) {
      failed = true;
      assert.strictEqual(error.code, "asset_interactive_invalid");
    }
    assert.ok(failed, "the store must refuse it");
  });

  await test("the route serves the document with its own closed policy", async function () {
    var created = await store.createAsset({ kind: "interactive", htmlSource: ANIMATION, scope: SCOPE });
    var response = await handlers.dispatch(request("GET", "/api/assets/" + created.assetId, {
      query: { profileId: "p1", worldId: "w1" },
    }), {});
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.headers.get("content-type"), "text/html; charset=utf-8");
    var policy = response.headers.get("content-security-policy");
    assert.ok(policy, "the document carries a policy");
    assert.ok(policy.indexOf("default-src 'none'") >= 0, "no network by default");
    assert.ok(policy.indexOf("frame-ancestors 'self'") >= 0, "the app page may frame it");
    assert.ok(policy.indexOf("frame-ancestors 'none'") < 0, "the app-wide frame ban must not apply here");
    assert.ok(policy.indexOf("frame-ancestors *") < 0, "only the app page may frame it");
    assert.strictEqual(response.headers.get("x-content-type-options"), "nosniff");
  });

  await test("a route policy survives the app-wide csp patch", async function () {
    // The app-wide policy is installed on http.ServerResponse.  Next copies the
    // route headers with appendHeader and the response is flushed by writeHead,
    // so both paths have to keep the policy the route stated.
    csp.installCsp();
    var server = http.createServer(function (req, res) {
      if (req.url.indexOf("/own-policy") === 0) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Content-Security-Policy", handlers.INTERACTIVE_CSP);
      } else if (req.url.indexOf("/append-policy") === 0) {
        res.appendHeader("Content-Type", "text/html; charset=utf-8");
        res.appendHeader("Content-Security-Policy", handlers.INTERACTIVE_CSP);
      } else {
        res.setHeader("Content-Type", "text/plain");
      }
      res.end("x");
    });
    await new Promise(function (resolve) { server.listen(0, "127.0.0.1", resolve); });
    var port = server.address().port;
    function get(path) {
      return new Promise(function (resolve, reject) {
        http.get({ host: "127.0.0.1", port: port, path: path }, function (res) {
          res.resume();
          res.on("end", function () { resolve(res); });
        }).on("error", reject);
      });
    }
    var own = await get("/own-policy");
    assert.strictEqual(own.headers["content-security-policy"], handlers.INTERACTIVE_CSP, "the route policy must win");
    var appended = await get("/append-policy");
    assert.strictEqual(appended.headers["content-security-policy"], handlers.INTERACTIVE_CSP, "the appended route policy must win");
    var plain = await get("/plain");
    assert.strictEqual(plain.headers["content-security-policy"], csp.contentSecurityPolicy(), "the app-wide policy still applies by default");
    await new Promise(function (resolve) { server.close(resolve); });
  });

  await test("the app policy allows same-origin frames and data: animations", function () {
    assert.ok(csp.contentSecurityPolicy().indexOf("frame-src 'self' data:") >= 0,
      "the app page must be allowed to frame a data: URL animation");
  });

  await test("a ```interaction fence becomes an interactive anchor", async function () {
    var text = "看这里：\n```interaction\n<!-- title: 握手过程 -->\n" + ANIMATION + "\n```\n";
    var out = await intents.materializeText(text, { scope: SCOPE });
    assert.ok(out.indexOf("```interaction") < 0, "the fence is consumed");
    var anchor = /!\[([^\]]*)\]\(interactive:\/\/(ast_[0-9a-f]{16})\)/.exec(out);
    assert.ok(anchor, "an interactive anchor is written: " + out);
    assert.strictEqual(anchor[1], "握手过程");
    var read = store.readAssetFile(anchor[2], null, SCOPE);
    var stored = fs.readFileSync(read.path, "utf8");
    assert.ok(stored.indexOf("__socratopia_ctl") > 0, "the stored document carries the control bar");
  });

  await test("a fence that reaches outside stays readable text", async function () {
    var text = "```interaction\n<html><body>fetch('https://evil.example')</body></html>\n```\n";
    var out = await intents.materializeText(text, { scope: SCOPE });
    assert.ok(out.indexOf("```interaction") >= 0, "the original order survives");
    assert.ok(out.indexOf("interactive://") < 0, "no anchor is written for a refused document");
  });

  await test("the figure guide tells the tutor when to order an animation", function () {
    var guide = require("./serialize.js").figureOrderGuide({ lang: "zh" });
    assert.ok(guide.indexOf("```interaction") > 0, "the zh guide mentions the fence");
    var en = require("./serialize.js").figureOrderGuide({ lang: "english" });
    assert.ok(en.indexOf("```interaction") > 0, "the en guide mentions the fence");
  });

  console.log("");
  var passed = results.filter(function (r) { return r.ok; }).length;
  var failed = results.length - passed;
  console.log("assets-interactive: " + passed + " passed, " + failed + " failed");
  try {
    if (savedProjectRoot === undefined) delete process.env.PROJECT_ROOT;
    else process.env.PROJECT_ROOT = savedProjectRoot;
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (_) {}
  if (failed) process.exit(1);
})();
