"use strict";

var assert = require("assert");
var fs = require("fs");
var path = require("path");
var workspaceRoot = path.resolve(__dirname, "..", "..");
var TestEnvironment = require(path.join(workspaceRoot, "smoke-test-utils.js")).TestEnvironment;

function writeMinimalPdf(file, line) {
  var stream = "BT /F1 12 Tf 72 720 Td (" + String(line).replace(/([\\()])/g, "\\$1") + ") Tj ET";
  var objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  var pdf = "%PDF-1.4\n";
  var offsets = [0];
  objects.forEach(function (object, index) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
  });
  var xref = Buffer.byteLength(pdf);
  pdf += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (var i = 1; i < offsets.length; i++) pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  fs.writeFileSync(file, pdf, "binary");
}

function response(content) {
  return { choices: [{ message: { content: content } }], usage: { prompt_tokens: 20, completion_tokens: 10 } };
}

function authenticateServer(env, accountId, sessionEpoch) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      env.serverProcess.removeListener("message", onMessage);
      reject(new Error("auth-state ACK timeout"));
    }, 5000);
    function onMessage(message) {
      if (!message || message.type !== "socratopia:auth-state-ack:v1" || message.sequence !== 1) return;
      clearTimeout(timer);
      env.serverProcess.removeListener("message", onMessage);
      resolve();
    }
    env.serverProcess.on("message", onMessage);
    env.serverProcess.send({ type: "socratopia:auth-state:v1", sequence: 1, active: true, accountId: accountId, sessionEpoch: sessionEpoch });
  });
}

async function main() {
  var env = new TestEnvironment();
  try {
    await env.setup();
    // TestEnvironment completes the same signed capability/epoch handshake as
    // the Electron parent before returning from setup.
    var accountId = "test";
    var profileId = "test";
    var worldId = "test";
    var textbookId = "math";
    var conversationId = "close-reading-integration";
    var worldDir = path.join(env.tmpDir, "accounts", accountId, "profiles", profileId, "worlds", worldId);
    var textbookDir = path.join(worldDir, "textbooks", textbookId);
    fs.mkdirSync(path.join(worldDir, "chats"), { recursive: true });
    fs.writeFileSync(path.join(worldDir, "world_meta.json"), JSON.stringify({ worldId: worldId, language: "chinese", companions: [{ candidateId: "fixture_a", name: "学习伙伴", companionInstanceId: "ci_aaaaaaaaaaaaaaaa" }, null, null, null] }, null, 2), "utf-8");
    fs.writeFileSync(path.join(worldDir, "npc_a.md"), "# 学习伙伴\n\n可靠、耐心。", "utf-8");
    fs.writeFileSync(path.join(worldDir, "relation_npc_a.md"), "初始关系。", "utf-8");
    fs.mkdirSync(textbookDir, { recursive: true });
    writeMinimalPdf(path.join(textbookDir, "fixture.pdf"), "void sort complete function comment alpha beta gamma delta epsilon zeta eta theta iota kappa lambda");
    fs.writeFileSync(path.join(worldDir, "textbooks", "textbook_index.json"), JSON.stringify({
      worldId: worldId,
      textbooks: [{ id: textbookId, title: "Algorithm", fileName: "fixture.pdf", currentPage: 1, numPages: 1, format: "pdf" }],
    }, null, 2), "utf-8");
    fs.writeFileSync(path.join(worldDir, "chats", conversationId + ".json"), JSON.stringify({ id: conversationId, worldId: worldId, textbookId: textbookId, messages: [] }, null, 2), "utf-8");
    var progressPath = path.join(textbookDir, "progress.md");
    var readingPath = path.join(textbookDir, "current_reading.md");
    fs.writeFileSync(progressPath, "# 当前页码：第 1 页\n\nbaseline progress", "utf-8");
    fs.writeFileSync(readingPath, "<!-- startPage: 1 endPage: 1 -->\nbaseline reading", "utf-8");

    env.mockLLM.setResponse(response("PDF 第 1 页：void sort 的注释说明。"));
    var body = {
      conversationId: conversationId, profileId: profileId, worldId: worldId, textbookId: textbookId, sessionEpoch: 3,
      messages: [{ role: "user", content: "/Close_Reading 第1页 void sort，解释并记住这次精读" }],
      apiKey: "mock-key", provider: "openai", model: "mock-strong", teachingLanguage: "chinese", character: "npc_a",
    };
    var close = await env.postSSE("/api/chat", body, { Authorization: env.capabilityHeader() });
    assert.strictEqual(close.status, 200);
    assert.ok(close.raw.includes('"name":"read_textbook_excerpt"'));
    assert.ok(close.text.includes("void sort"));
    assert.strictEqual(env.mockLLM.requests.length, 1);
    var closeRequest = env.mockLLM.requests[0];
    // Since 2026-11-17 the classroom prompt is split into a stable head band
    // and a trailing system message (the split protects the prompt prefix
    // cache).  The close-reading skill text is appended after the bands are
    // joined, so it rides the trailing message instead of messages[0].
    var systemMessages = closeRequest.messages.filter(function (message) { return message.role === "system"; });
    var lastSystem = systemMessages[systemMessages.length - 1];
    assert.ok(lastSystem && lastSystem.content.indexOf("## /Close_Reading Skill") >= 0,
      "close-reading skill text must ride the trailing system message (2026-11-17 band split)");
    assert.ok(lastSystem.content.indexOf("source=text-layer 时，说明证据来自 PDF 内嵌文字层/可复制文本") >= 0);
    assert.ok(lastSystem.content.indexOf("<PDF_EVIDENCE") >= 0);
    assert.ok(lastSystem.content.indexOf("void sort") >= 0);
    assert.strictEqual(fs.readFileSync(progressPath, "utf-8"), "# 当前页码：第 1 页\n\nbaseline progress");
    assert.strictEqual(fs.readFileSync(readingPath, "utf-8"), "<!-- startPage: 1 endPage: 1 -->\nbaseline reading");
    var candidatePath = path.join(worldDir, "conversations", conversationId, "close_reading_candidates.json");
    assert.ok(fs.existsSync(candidatePath));
    var candidates = JSON.parse(fs.readFileSync(candidatePath, "utf-8"));
    assert.strictEqual(candidates.length, 1);
    assert.ok(candidates[0].conclusion.includes("void sort"));
    assert.ok(candidates[0].excerpt.includes("void sort"));

    var today = new Date();
    var date = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
    var endClass = "===FAREWELL===\n再见。\n===PAL_MOMENTS_MD===\n## " + date + " | 学习伙伴\n完成精读。\n===PROGRESS_MD===\n# 当前页码：第 1 页\n\n## " + date + " | 学习伙伴\np.1-1 | 原进度\n精读未改变进度。\n===DIARY_ENTRY===\n## " + date + "\n记住了 PDF 第 1 页 void sort 的精读结论。\n===RELATION_MD===\n\n===COMPANION_NOTE===\n下次继续。\n===END===";
    env.mockLLM.resetRequests();
    env.mockLLM.setResponse(response(endClass));
    var endBody = Object.assign({}, body, { messages: [{ role: "user", content: "[下课]" }] });
    var ended = await env.postSSE("/api/chat", endBody, { Authorization: env.capabilityHeader() });
    assert.strictEqual(ended.status, 200);
    assert.ok(ended.raw.includes('"type":"done"'));
    assert.strictEqual(env.mockLLM.requests.length, 1);
    assert.ok(env.mockLLM.requests[0].messages.some(function (message) { return String(message.content || "").includes("课后笔记候选"); }));
    var month = date.slice(0, 7);
    var diary = fs.readFileSync(path.join(worldDir, "diary", month + ".md"), "utf-8");
    assert.ok(diary.includes("void sort"));
    assert.ok(fs.readFileSync(progressPath, "utf-8").includes("# 当前页码：第 1 页"));
    var consumed = JSON.parse(fs.readFileSync(candidatePath, "utf-8"));
    assert.ok(consumed[0].consumedByOperationId, "remembered close-reading candidate must be consumed by the committed end-class operation");
    var diaryBeforeReplay = fs.readFileSync(path.join(worldDir, "diary", month + ".md"), "utf-8");
    var replay = await env.postSSE("/api/chat", endBody, { Authorization: env.capabilityHeader() });
    assert.strictEqual(replay.status, 200);
    assert.ok(replay.raw.includes("\"type\":\"done\""));
    assert.strictEqual(env.mockLLM.requests.length, 1, "receipt replay must not call the LLM again");
    assert.strictEqual(fs.readFileSync(path.join(worldDir, "diary", month + ".md"), "utf-8"), diaryBeforeReplay, "receipt replay must not append diary twice");
    console.log("Close Reading route integration smoke: PASS");
  } finally {
    await env.teardown();
  }
}

main().catch(function (error) { console.error(error.stack || error); process.exit(1); });
