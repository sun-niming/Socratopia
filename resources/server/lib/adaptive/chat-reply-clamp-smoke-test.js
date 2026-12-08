"use strict";

// chat-reply-clamp-smoke-test.js — end-to-end guard for the adaptive reply path.
//
// 2026-11-17 (WP-N1 of outputs/课堂回复体验修复方案-2026-11-17.md): the visible
// clamp is retired. The compiled chat route no longer shapes the *streamed*
// text, so the learner's live bubble and the saved message carry the model's
// own answer, whole. What remains is an invisible backstop (1500 prose chars)
// that only ever shortens the internal teaching copy and logs itself.
//
// Red lines this test pins:
//   - the adaptive stream is byte-identical to the provider answer
//   - no length-governance label ("已截断") ever reaches the learner
//   - the fence, the [下课] marker, the asset:// anchor and the closing
//     question all survive untouched
//   - a DeepSeek turn stays byte-identical as well (the backstop is gated on
//     the adaptive family only)
//
//   node resources/server/lib/adaptive/chat-reply-clamp-smoke-test.js

var assert = require("assert");
var fs = require("fs");
var path = require("path");

var SERVER_ROOT = path.join(__dirname, "..", "..");
var utils = require(path.join(SERVER_ROOT, "smoke-test-utils.js"));
var TestEnvironment = utils.TestEnvironment;

var BACKSTOP = 1500;   // teaching-length-budget.js BACKSTOP_CHARS

function longReply(extraParagraphs) {
  var lines = [
    "先把事件循环的四个阶段说清楚：timers 阶段处理已经到期的定时器，poll 阶段负责检查 I/O 就绪，check 阶段执行 setImmediate 回调，close 阶段关闭句柄。",
    "",
    "原文（第 47 页）：",
    "> 原文：事件循环按固定阶段推进，timers -> poll -> check -> close。",
    "译文：事件循环按固定阶段推进，timers -> poll -> check -> close。",
    "",
    "```svg",
    "<svg viewBox=\"0 0 100 20\"><rect width=\"100\" height=\"20\"/></svg>",
    "```",
    "",
    "[下课]",
    "",
    "asset://asset-abc123",
    ""
  ];
  var n = extraParagraphs == null ? 12 : extraParagraphs;
  for (var i = 0; i < n; i++) {
    lines.push("补充说明（第 " + (i + 1) + " 条）：阶段之间的推进顺序是固定的，事件循环不会跳过任何一个阶段，下一段补充说明会继续把这个顺序讲清楚。");
  }
  lines.push("");
  lines.push("关于「事件循环阶段顺序」，事件循环的阶段顺序是什么？");
  return lines.join("\n");
}

// The renderer accumulates the route's own text frames only; provider frames are
// never forwarded, so the route has to carry the whole answer.
function streamedText(raw) {
  var text = "";
  String(raw || "").split("\n\n").forEach(function (frame) {
    frame.split("\n").forEach(function (line) {
      if (line.indexOf("data: ") !== 0) return;
      var payload = line.slice(6);
      if (payload === "[DONE]") return;
      var obj;
      try { obj = JSON.parse(payload); } catch (_) { return; }
      if (obj && obj.type === "text" && typeof obj.text === "string") text += obj.text;
    });
  });
  return text;
}

// The characters that count against the teaching budget: fenced blocks and
// citation triples (原文 + 译文 + 页码) are exempt by design.
function countedProse(text) {
  var body = String(text || "").replace(/```[\s\S]*?(?:```|$)/g, "");
  body = body.replace(/^[ \t]*(?:原文|译文)[^\n]*\n?/gm, "").replace(/^[ \t]>[^\n]*\n?/gm, "");
  return body.replace(/\s+/g, "").length;
}

// The textbook the chat route reads lives under PROJECT_ROOT, not CONTENT_ROOT.
function seedTextbook(projectRoot, conversationIds) {
  var baseDir = path.join(projectRoot, "accounts", "test", "profiles", "test", "worlds", "test");
  var textbookDir = path.join(baseDir, "textbooks", "math");
  fs.mkdirSync(path.join(textbookDir, "knowledge_base", "cards"), { recursive: true });
  fs.mkdirSync(path.join(textbookDir, ".reading-state-v2", "blobs"), { recursive: true });
  fs.mkdirSync(path.join(baseDir, "textbooks"), { recursive: true });
  fs.mkdirSync(path.join(baseDir, "conversations"), { recursive: true });
  fs.mkdirSync(path.join(baseDir, "chats"), { recursive: true });
  fs.writeFileSync(path.join(textbookDir, "pages.json"), JSON.stringify({
    format: "markdown",
    pages: [{ pageNum: 47, title: "第 47 页" }]
  }));
  fs.writeFileSync(path.join(textbookDir, "knowledge_base", "index.json"), JSON.stringify({
    cards: [{ concept_id: "002_事件循环阶段顺序", source_pages: [47] }]
  }));
  fs.writeFileSync(path.join(textbookDir, "knowledge_base", "cards", "002_事件循环阶段顺序.json"), JSON.stringify({
    concept_id: "002_事件循环阶段顺序",
    title: "事件循环阶段顺序",
    definition: "事件循环按固定阶段推进：timers -> poll -> check -> close。",
    qa_pairs: [{ q: "事件循环的阶段顺序是什么？", a: "timers -> poll -> check -> close。" }],
    source_pages: [47, 47]
  }));
  fs.writeFileSync(path.join(textbookDir, ".reading-state-v2", "blobs", "pages.bin"),
    "--- 第 47 页 ---\n事件循环按固定阶段推进：timers -> poll -> check -> close。\n");
  fs.writeFileSync(path.join(baseDir, "textbooks", "textbook_index.json"), JSON.stringify({
    worldId: "test",
    textbooks: [{ id: "math", title: "Math", currentPage: 47, numPages: 48, format: "markdown" }]
  }));
  fs.writeFileSync(path.join(textbookDir, "progress_state.json"), JSON.stringify({
    schemaVersion: 3,
    textbookId: "math",
    sourceConversationId: "clamp-smoke",
    loadedCursor: { startPage: 47, endPage: 47 },
    currentPage: 47,
    activeConceptId: "002_事件循环阶段顺序",
    lastTaughtPage: 47
  }));
  // Every leg of this test owns its conversation: the advance protocol replays
  // a turn when it sees the same conversationId + clientTurnId again, and a
  // replayed answer would hide what the route really streamed.
  conversationIds.forEach(function (id) {
    fs.mkdirSync(path.join(baseDir, "conversations", id), { recursive: true });
    fs.writeFileSync(path.join(baseDir, "conversations", id, "current_reading.md"),
      "<!-- startPage: 47 endPage: 47 -->\n# 第 47 页\n事件循环按固定阶段推进：timers -> poll -> check -> close。");
    fs.writeFileSync(path.join(baseDir, "chats", id + ".json"), JSON.stringify({ id: id, messages: [] }));
  });
}

function requestBody(model, conversationId, clientTurnId) {
  var learnerText = "poll 阶段做什么？";
  return {
    messages: [{ role: "user", content: learnerText }],
    profileId: "test",
    worldId: "test",
    textbookId: "math",
    conversationId: conversationId,
    teachingLanguage: "chinese",
    apiKey: "mock-key",
    provider: "openai",
    model: model,
    advanceProtocolVersion: 2,
    clientTurnId: clientTurnId,
    turnEnvelope: {
      protocolVersion: 2,
      clientTurnId: clientTurnId,
      accountId: "test",
      profileId: "test",
      worldId: "test",
      textbookId: "math",
      conversationId: conversationId,
      parentAssistantMessageId: null,
      baseCausalConversationRevision: 0,
      baseReadingVersion: 0,
      sanitizedUserContent: learnerText,
      attachments: [],
      readingAction: null
    }
  };
}

async function main() {
  // The chat lane takes its model from the request when the set.json roles carry
  // no provider of their own, so the test can drive both model families on one
  // server. (A role with apiKey+baseUrl overrides the requested model.)
  var env = new TestEnvironment({
    set: {
      strong: { model: "MiniMax-M3.1-Flash", group: "gpt" },
      kb: { model: "MiniMax-M3.1-Flash", group: "gpt" },
      weak: { model: "MiniMax-M3.1-Flash", group: "gpt" }
    }
  });
  try {
    await env.setup();

    seedTextbook(env.tmpDir, ["clamp-smoke-adaptive", "clamp-smoke-deepseek"]);
    var headers = { Authorization: env.capabilityHeader() };

    // 1. The adaptive family: the learner must see the whole answer.
    var full = longReply(60);
    // R4 (owner decision m01220): the adaptive lane canonicalises citations on
    // the wire, so the expected text is the raw answer with the malformed
    // citation block turned into the canonical two-line shape. Nothing else
    // may change — no truncation, no dropped fence/anchor/question.
    //
    // 2026-11-21 (outputs/L1L2结构化导读-解决方案-2026-11-21.md §5.2): the
    // canonical shape is `原文（第 N 页）："逐字原文"` + `译文：…`. The heading
    // line is consumed and its page moves onto the quote line, so the fixture's
    // `原文（第 47 页）：` + `> 原文：…` becomes one quoted line with the page.
    var expectedAdaptive = full.replace(
      "原文（第 47 页）：\n> 原文：事件循环按固定阶段推进，timers -> poll -> check -> close。",
      "原文（第 47 页）：\"事件循环按固定阶段推进，timers -> poll -> check -> close。\""
    );
    assert.notStrictEqual(expectedAdaptive, full, "the fixture must carry the malformed citation the normaliser fixes");
    assert.ok(countedProse(full) > BACKSTOP, "the fixture must exceed the backstop threshold (" + countedProse(full) + ")");
    env.mockLLM.setResponse({ choices: [{ message: { content: full } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    var adaptive = await env.postSSE("/api/chat", requestBody("MiniMax-M3.1-Flash", "clamp-smoke-adaptive", "turn-adaptive"), headers);
    assert.strictEqual(adaptive.status, 200, "the adaptive turn must answer 200, got " + adaptive.status + ": " + String(adaptive.raw).slice(0, 300));
    var streamed = streamedText(adaptive.raw);
    assert.ok(streamed.length > 0, "the adaptive turn must stream text, got: " + String(adaptive.raw).slice(0, 600));
    assert.strictEqual(streamed, expectedAdaptive, "the learner must see the whole reply, byte for byte (citations canonicalised, nothing else changed)");
    assert.ok(streamed.indexOf('原文（第 47 页）："事件循环按固定阶段推进') >= 0, "the citation must reach the learner in its canonical shape");
    assert.ok(streamed.indexOf("> 原文：") < 0, "no blockquote citation may reach the learner");
    assert.ok(streamed.indexOf("已截断") < 0, "no truncation label may reach the learner");
    assert.ok(streamed.indexOf("截断") < 0, "no length-governance wording may reach the learner");
    assert.ok(streamed.indexOf("```svg") >= 0, "the svg fence must survive");
    assert.ok(streamed.indexOf("```", streamed.indexOf("```svg") + 3) > streamed.indexOf("```svg"), "the svg fence must stay closed");
    assert.ok(streamed.indexOf("[下课]") >= 0, "the [下课] marker must survive");
    assert.ok(streamed.indexOf("asset://asset-abc123") >= 0, "the asset anchor must survive");
    assert.ok(streamed.indexOf("关于「事件循环阶段顺序」") >= 0, "the closing question must survive");
    assert.ok(/[？?]\s*$/.test(streamed.trim()), "the closing question must stay the last sentence, got: " + streamed.slice(-30));
    assert.ok(env.mockLLM.requests.some(function (r) { return r.model === "MiniMax-M3.1-Flash"; }),
      "the requested adaptive model must reach the provider, got: " + JSON.stringify(env.mockLLM.requests.map(function (r) { return r.model; })));

    // The invisible backstop did fire on the internal copy and said so.
    assert.ok(env.serverStdout.indexOf("[reply-backstop] fired conv=") >= 0,
      "the backstop must log when it fires, stdout: " + String(env.serverStdout).slice(-600));

    // 2026-11-17 (WP-N4): the firing is recorded in the JSONL telemetry log,
    // and the stored reply is the FULL model answer. Since R4 (m01220) the
    // wire text is canonicalised before it reaches the learner, so the stored
    // copy keeps the model's original wording while the streamed copy is the
    // canonical form — the two differ only in citation shape.
    var logFile = path.join(env.tmpDir, "logs", "reply-backstop.jsonl");
    assert.ok(fs.existsSync(logFile), "the backstop telemetry must be written to " + logFile);
    var telemetry = fs.readFileSync(logFile, "utf-8").trim().split("\n").map(function (line) { return JSON.parse(line); });
    assert.ok(telemetry.length >= 1, "the telemetry must hold the firing");
    var row = telemetry[telemetry.length - 1];
    assert.strictEqual(row.conversationId, "clamp-smoke-adaptive", "the telemetry must name the conversation");
    assert.ok(row.proseChars > BACKSTOP, "the telemetry must record the prose size, got " + row.proseChars);
    assert.ok(row.keptChars > 0 && row.keptChars < row.proseChars, "the telemetry must record the kept size");
    assert.strictEqual(row.hasFigure, true, "the telemetry must record that the reply carried a figure");

    var blobDir = path.join(
      env.tmpDir, "accounts", "test", "profiles", "test", "worlds", "test",
      "textbooks", "math", ".reading-state-v2", "blobs"
    );
    var blobs = fs.existsSync(blobDir) ? fs.readdirSync(blobDir).filter(function (f) { return /^response-.*\.bin$/.test(f); }) : [];
    assert.ok(blobs.length >= 1, "the teaching state must store the response blob, dir: " + blobDir);
    var stored = blobs.map(function (f) { return fs.readFileSync(path.join(blobDir, f), "utf-8"); })
      .filter(function (text) { return text.indexOf("事件循环") >= 0; })
      .sort(function (a, b) { return b.length - a.length; })[0];
    assert.ok(stored, "a stored response blob must hold the reply");
    assert.strictEqual(stored, full, "the stored copy keeps the model's original answer; only the wire text is canonicalised");

    // 2. Every other model family: the stream must stay byte-identical to the provider.
    var other = longReply(60);
    env.mockLLM.setResponse({ choices: [{ message: { content: other } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    var deepseek = await env.postSSE("/api/chat", requestBody("DeepSeek-V4.1-Flash", "clamp-smoke-deepseek", "turn-deepseek"), headers);
    assert.strictEqual(deepseek.status, 200, "the non-adaptive turn must answer 200, got " + deepseek.status + ": " + String(deepseek.raw).slice(0, 300));
    var untouched = streamedText(deepseek.raw);
    assert.strictEqual(untouched, other, "a non-adaptive model must receive the provider answer unchanged");

    assert.ok(env.serverStdout.indexOf("[teaching-length-budget]") >= 0, "the reply budget must be loaded");
    console.log("chat reply clamp smoke: PASS (adaptive streamed " + streamed.length + " chars unchanged, non-adaptive " + untouched.length + " chars unchanged)");
  } finally {
    await env.teardown();
  }
}

// Environment failures (no loopback socket, locked port, missing fixture) are
// not a product defect: this test boots a real HTTP mock server. Report them
// as SKIP with exit code 2 so the matrix/gate can tell "cannot run here"
// apart from "assertion failed" (plan §8).
var SKIP_CODES = ["ENOENT", "EPERM", "EACCES", "EADDRINUSE"];
function skipCode(err) {
  if (!err) return "";
  if (err.code && SKIP_CODES.indexOf(String(err.code)) >= 0) return String(err.code);
  if (err.cause && err.cause.code && SKIP_CODES.indexOf(String(err.cause.code)) >= 0) return String(err.cause.code);
  return "";
}

main().catch(function (err) {
  var code = skipCode(err);
  if (code) {
    console.log("chat reply clamp smoke: SKIP - this environment cannot host the mock server (" + code + ")");
    process.exit(2);
  }
  console.error("chat reply clamp smoke: FAIL -", err && err.message ? err.message : err);
  process.exit(1);
});
