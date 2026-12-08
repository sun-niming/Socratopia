// assets-intents-smoke-test.js — self-contained tests for lib/assets/intents.js.
// Real assets, real store, no app, no network.
// Run: node <this file>
"use strict";

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var intents = require("./intents.js");
var store = require("./store.js");

var results = [];
var TMP = fs.mkdtempSync(path.join(os.tmpdir(), "assets-intents-"));

async function test(name, fn) {
  try {
    await fn();
    results.push({ name: name, ok: true });
    console.log("  PASS  " + name);
  } catch (error) {
    results.push({ name: name, ok: false });
    console.log("  FAIL  " + name);
    console.log("        " + (error && error.stack ? error.stack.split("\\n").slice(0, 5).join("\\n        ") : error));
  }
}

// ---- fixtures -------------------------------------------------------------

var SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="4" y="4" width="192" height="92" fill="none" stroke="#333"/></svg>';

var worlds = {};
function makeWorld(name) {
  if (worlds[name]) return worlds[name];
  var scope = { projectRoot: TMP, accountId: "acct", profileId: "p1", worldId: name };
  var worldDir = store.resolveScope(scope).worldDir;
  fs.mkdirSync(worldDir, { recursive: true });
  worlds[name] = scope;
  return scope;
}

function textOf(message) {
  return typeof message === "string" ? message : message.content;
}

function order(text, scope, extra) {
  var ctx = Object.assign({ scope: scope }, extra || {});
  return intents.materializeText(text, ctx);
}

// ---- tests ----------------------------------------------------------------

(async function suite() {
  // The textbook-crop order (book://) was retired with the two floating buttons
  // in 2026-11. Such an order is no longer materialized: it stays readable text.
  await test("a book order is left as readable text (the crop order is retired)", async function () {
    var scope = makeWorld("w1");
    var text = "先看这张图：\n\n![图 12-7a 调用/返回模式](book://tidw1/p2#0.1,0.1,0.5,0.4)\n\n然后是讲解。";
    var out = await order(text, scope);
    assert.strictEqual(out, text, "a retired order must not be rewritten");
    assert.ok(out.indexOf("book://") > 0, "the order stays readable");
    assert.ok(out.indexOf("asset://") < 0, "no asset is created for a retired order");
  });

  await test("a book order in a conversation is left alone", async function () {
    var scope = makeWorld("w1b");
    var conversation = {
      messages: [
        { role: "user", content: "![user](book://tidw1b/p1#0.1,0.1,0.2,0.2)" },
        { role: "assistant", content: "![a](book://tidw1b/p2#0.1,0.1,0.2,0.2)" },
      ],
    };
    var report = await intents.materializeConversation(conversation, scope);
    assert.strictEqual(report.rewritten, 0);
    assert.ok(conversation.messages[1].content.indexOf("book://") > 0, "the assistant order stays as written");
  });

  await test("an svg fence becomes an svg asset with the title as alt", async function () {
    var scope = makeWorld("w6");
    var text = "来看时序：\n\n```svg\n<!-- title: 消息-回复时序 -->\n" + SVG + "\n```\n\n就这样。";
    var out = await order(text, scope);
    assert.ok(out.indexOf("```svg") < 0, "fence replaced");
    var id = /!\[消息-回复时序\]\(asset:\/\/(ast_[0-9a-f]{16})\)/.exec(out);
    assert.ok(id, "anchored with the title, got: " + out);
    var record = store.getAssetRecord(id[1], scope);
    assert.strictEqual(record.kind, "svg");
    assert.strictEqual(record.svgTitle, "消息-回复时序");
    assert.strictEqual(store.readAssetFile(id[1], "thumb", scope).contentType.length > 0, true, "thumb request resolves for an svg");
  });

  await test("an unusable svg is left in place", async function () {
    var scope = makeWorld("w7");
    var noViewBox = "```svg\n<svg width=\"10\" height=\"10\"><rect/></svg>\n```";
    assert.strictEqual(await order(noViewBox, scope), noViewBox);
    var scripted = "```svg\n<svg viewBox=\"0 0 1 1\"><script>x()</script></svg>\n```";
    assert.strictEqual(await order(scripted, scope), scripted);
  });

  // The guide tells the model to open with `<!-- title: … -->`, and models never write
  // `xmlns`. A leading comment (or XML declaration) must not be mistaken for a bad root,
  // and added xmlns must reach the stored file — without it a data-URI <img> decodes to 0×0.
  await test("a title comment before the root is accepted, and xmlns is added", async function () {
    var scope = makeWorld("w7b");
    var fig = "<svg viewBox=\"0 0 40 20\"><rect width=\"40\" height=\"20\"/></svg>";
    var raw = "<!-- title: 有注释的图 -->\n" + fig;
    assert.strictEqual(intents.validateSvgSource(raw).invalid, undefined, "a leading comment must not reject the root");
    assert.ok(intents.validateSvgSource(fig).value.indexOf("xmlns=") > 0, "validate must add xmlns");
    // A data-URI <img> tolerates nothing but the document itself: prose before or after
    // the root inside the fence has to be cut, and the comment kept in front.
    var messy = "先看这张图\n" + raw + "\n\n**后面还有一段说明**";
    var kept = intents.validateSvgSource(messy).value;
    assert.ok(kept.indexOf("<!-- title:") >= 0, "the title comment must survive");
    assert.strictEqual(kept.indexOf("先看这张图"), -1, "leading prose must be cut");
    assert.strictEqual(kept.indexOf("后面还有"), -1, "trailing prose must be cut");
    assert.ok(/<\/svg>$/.test(kept), "the value must end at the closing tag");
    var out = await order("看：\n\n```svg\n" + raw + "\n```", scope);
    assert.ok(out.indexOf("```svg") < 0, "a titled fence must still materialize");
    var id = /asset:\/\/(ast_[0-9a-f]{16})/.exec(out);
    assert.ok(id, "titled svg must be anchored, got: " + out);
    var stored = fs.readFileSync(store.readAssetFile(id[1], null, scope).path, "utf8");
    assert.ok(/<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(stored), "stored svg must carry xmlns");
    var already = await order("```svg\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1 1\"><rect/></svg>\n```", scope);
    assert.ok(already.indexOf("```svg") < 0, "an svg that already has xmlns still works");
    assert.strictEqual(
      (intents.validateSvgSource("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1 1\"><rect/></svg>").value.match(/xmlns=/g) || []).length,
      1,
      "xmlns must not be added twice"
    );
  });

  await test("at most four orders are materialized per message", async function () {
    var scope = makeWorld("w8");
    var lines = [];
    for (var i = 1; i <= 5; i += 1) {
      lines.push("```svg\n<!-- title: f" + i + " -->\n" + SVG + "\n```");
    }
    var out = await order(lines.join("\n\n"), scope);
    var done = (out.match(/asset:\/\//g) || []).length;
    assert.strictEqual(done, intents.MAX_ORDERS_PER_MESSAGE);
    assert.ok(out.indexOf("```svg") > 0, "the surplus order stays as readable text");
  });

  await test("materializeConversation rewrites assistant strings only", async function () {
    var scope = makeWorld("w9");
    var conversation = {
      messages: [
        { role: "user", content: "```svg\n" + SVG + "\n```" },
        { role: "assistant", content: "看这个：```svg\n" + SVG + "\n```" },
        { role: "assistant", content: [{ type: "text", text: "no markdown here" }] },
        { role: "assistant", content: "nothing to do" },
      ],
    };
    var report = await intents.materializeConversation(conversation, { projectRoot: TMP, accountId: "acct", profileId: "p1", worldId: "w9" });
    assert.strictEqual(report.rewritten, 1);
    assert.ok(conversation.messages[0].content.indexOf("```svg") === 0, "a user order stays as written");
    assert.ok(conversation.messages[1].content.indexOf("asset://") > 0);
    assert.ok(conversation.messages[1].content.indexOf("```svg") < 0);
  });

  await test("an empty assistant message stays empty", async function () {
    // The client persists the assistant bubble before the stream starts, so an
    // empty assistant message is the optimistic placeholder of the turn in
    // flight. Filling it would make lib/reading/auto-advance.js treat it as
    // the authoritative parent and reject the next turn with
    // "Parent assistant message is stale" (regression from 4a6e5cf).
    var scope = makeWorld("w9b");
    var conversation = {
      messages: [
        { role: "user", content: "讲讲模块化。" },
        { role: "assistant", content: "这是一段正常的回复。" },
        { role: "user", content: "[下课] 请执行课后更新。" },
        { role: "assistant", content: "" },
      ],
    };
    var report = await intents.materializeConversation(conversation, scope);
    assert.strictEqual(conversation.messages[1].content, "这是一段正常的回复。", "a normal reply must not change");
    assert.strictEqual(conversation.messages[3].content, "", "the optimistic placeholder must stay empty");
    assert.strictEqual(report.rewritten, 0, "nothing to rewrite");
  });

  await test("a whitespace-only reply stays empty", async function () {
    var scope = makeWorld("w9c");
    var conversation = {
      messages: [
        { role: "user", content: "讲讲模块化。" },
        { role: "assistant", content: "   " },
      ],
    };
    var report = await intents.materializeConversation(conversation, scope);
    assert.strictEqual(conversation.messages[1].content, "   ", "a blank reply must not gain content");
    assert.strictEqual(report.rewritten, 0);
  });

  await test("a message with no order short-circuits", async function () {
    assert.strictEqual(await intents.materializeText("plain prose", {}), "plain prose");
    assert.strictEqual(await intents.materializeText("", {}), "");
    assert.strictEqual(await intents.materializeText(null, {}), null);
  });

  await test("the anchor label never breaks markdown", async function () {
    var scope = makeWorld("w10");
    var out = await order("```svg\n<!-- title: 图 [12-7a] 调用/返回 -->\n" + SVG + "\n```", scope);
    var label = /!\[([^\]]*)\]\(asset:/.exec(out);
    assert.ok(label, "anchor parses back");
    assert.strictEqual(label[1], "图 12-7a 调用/返回");
  });

  // ---- output-side repair -------------------------------------------------
  // 2026-11-15: the tutor wrote `![…](asset://ast_new)` — a placeholder id of
  // its own making — and the client rendered a broken picture with an 「插图」
  // badge.  An anchor that names nothing must degrade to the guide's
  // `[图片: …]` shorthand before it reaches the disk.

  await test("an anchor that names nothing becomes the guide's text placeholder", async function () {
    var scope = makeWorld("w11");
    var conversation = {
      messages: [
        { role: "assistant", content: "看这张：\n\n![浅拷贝只复制外层容器，内层列表仍被共享](asset://ast_new)\n\n就这样。" },
      ],
    };
    var report = await intents.materializeConversation(conversation, scope);
    assert.strictEqual(
      conversation.messages[0].content,
      "看这张：\n\n[图片: 浅拷贝只复制外层容器，内层列表仍被共享]\n\n就这样。",
      "a made-up id becomes a text placeholder"
    );
    assert.strictEqual(report.rewritten, 1);
  });

  await test("a real anchor is left byte-identical", async function () {
    var scope = makeWorld("w12");
    var created = await store.createAsset({ kind: "svg", svgSource: SVG, svgTitle: "浅拷贝", caption: "浅拷贝", scope: scope });
    var text = "这张图说过：\n\n![浅拷贝](asset://" + created.assetId + ")\n\n结束。";
    var conversation = { messages: [{ role: "assistant", content: text }] };
    var report = await intents.materializeConversation(conversation, scope);
    assert.strictEqual(conversation.messages[0].content, text, "a real anchor must not be touched");
    assert.strictEqual(report.rewritten, 0, "a normal reply is not a rewrite");
  });

  await test("an interactive anchor is checked the same way", async function () {
    var scope = makeWorld("w13");
    var doc = "<html><body><svg id=\"diagram\"></svg><script>window.__frame = function (t) { document.getElementById(\"diagram\").setAttribute(\"width\", String(t)); };</script></body></html>";
    var created = await store.createAsset({ kind: "interactive", htmlSource: doc, svgTitle: "握手", scope: scope });
    var real = { messages: [{ role: "assistant", content: "![握手](interactive://" + created.assetId + ")" }] };
    await intents.materializeConversation(real, scope);
    assert.strictEqual(real.messages[0].content, "![握手](interactive://" + created.assetId + ")", "a real animation must not be touched");
    var fake = { messages: [{ role: "assistant", content: "![握手](interactive://ast_1111111111111111)" }] };
    await intents.materializeConversation(fake, scope);
    assert.strictEqual(fake.messages[0].content, "[图片: 握手]", "a made-up animation id is degraded too");
  });

  await test("an anchor without an alt falls back to 插图", async function () {
    var scope = makeWorld("w14");
    var conversation = { messages: [{ role: "assistant", content: "![](asset://ast_new)" }] };
    await intents.materializeConversation(conversation, scope);
    assert.strictEqual(conversation.messages[0].content, "[图片: 插图]");
  });

  await test("a message without an image is not touched", async function () {
    var scope = makeWorld("w15");
    var text = "浅拷贝只复制外层容器，内层列表仍被共享。";
    var conversation = { messages: [{ role: "assistant", content: text }] };
    var report = await intents.materializeConversation(conversation, scope);
    assert.strictEqual(conversation.messages[0].content, text);
    assert.strictEqual(report.rewritten, 0);
  });

  await test("a new figure next to a made-up anchor keeps the fresh id", async function () {
    // The fence becomes a real asset in this very save; the made-up id beside
    // it becomes a text placeholder.  The fresh id must survive the check.
    var scope = makeWorld("w16");
    var conversation = {
      messages: [
        { role: "assistant", content: "先画：\n\n```svg\n<!-- title: 浅拷贝 -->\n" + SVG + "\n```\n\n旧图：\n\n![旧图](asset://ast_new)" },
      ],
    };
    var report = await intents.materializeConversation(conversation, scope);
    var content = conversation.messages[0].content;
    assert.ok(content.indexOf("```svg") < 0, "the fence is materialized");
    assert.ok(/!\[浅拷贝\]\(asset:\/\/ast_[0-9a-f]{16}\)/.test(content), "the fresh anchor survives, got: " + content);
    assert.ok(content.indexOf("[图片: 旧图]") > 0, "the made-up anchor is degraded, got: " + content);
    assert.strictEqual(report.rewritten, 2);
  });

  await test("a user message is never rewritten by the guard", async function () {
    var scope = makeWorld("w17");
    var conversation = {
      messages: [
        { role: "user", content: "![我的图](asset://ast_new)" },
        { role: "assistant", content: "![我的图](asset://ast_new)" },
      ],
    };
    await intents.materializeConversation(conversation, scope);
    assert.strictEqual(conversation.messages[0].content, "![我的图](asset://ast_new)", "a user message stays as written");
    assert.strictEqual(conversation.messages[1].content, "[图片: 我的图]");
  });

  await test("without a trustworthy scope the guard stands down", async function () {
    // No account and no project root: the scope cannot be resolved to an
    // assets directory, so the guard must not guess and degrade a possibly
    // real anchor.
    var conversation = { messages: [{ role: "assistant", content: "![图](asset://ast_0123456789abcdef)" }] };
    var saved = process.env.PROJECT_ROOT;
    delete process.env.PROJECT_ROOT;
    try {
      await intents.materializeConversation(conversation, { profileId: "p1", worldId: "w18" });
    } finally {
      if (saved === undefined) delete process.env.PROJECT_ROOT;
      else process.env.PROJECT_ROOT = saved;
    }
    assert.strictEqual(conversation.messages[0].content, "![图](asset://ast_0123456789abcdef)");
  });

  await test("the guard never turns an empty reply into content", async function () {
    var scope = makeWorld("w19");
    var conversation = {
      messages: [
        { role: "assistant", content: "" },
        { role: "assistant", content: "   " },
      ],
    };
    await intents.materializeConversation(conversation, scope);
    assert.strictEqual(conversation.messages[0].content, "", "the optimistic placeholder must stay empty");
    assert.strictEqual(conversation.messages[1].content, "   ", "a blank reply must not gain content");
  });

  await test("an anchor from another world of the same account stays a hyperlink", async function () {
    // The client resolves a bare `asset://<id>` across the account's worlds
    // (lib/assets/http.js), so a figure that lives in another world is still a
    // working picture and must not be degraded.
    var home = makeWorld("w20-home");
    var guest = makeWorld("w20-guest");
    var created = await store.createAsset({ kind: "svg", svgSource: SVG, svgTitle: "浅拷贝", caption: "浅拷贝", scope: home });
    var text = "![浅拷贝](asset://" + created.assetId + ")";
    var conversation = { messages: [{ role: "assistant", content: text }] };
    await intents.materializeConversation(conversation, guest);
    assert.strictEqual(conversation.messages[0].content, text, "a figure of another world must not be degraded");
  });

  console.log("");
  var passed = results.filter(function (r) { return r.ok; }).length;
  var failed = results.length - passed;
  console.log("assets-intents: " + passed + " passed, " + failed + " failed");
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (_) {}
  if (failed) process.exit(1);
})();
