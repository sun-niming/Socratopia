// auto-advance-parent-chain-smoke-test.js — the write path must never make an
// optimistic assistant bubble look like an accepted reply.
//
// The client creates the assistant bubble *before* the stream starts and
// persists it optimistically (POST /api/conversations with content: ""), then
// sends the turn (POST /api/chat) with parentAssistantMessageId. The server's
// authoritative parent is durableAssistantMessageId(): the last assistant
// message in chats/<id>.json that has content and is not failed/notAccepted.
//
// If the conversation write path puts text into that empty bubble, the bubble
// becomes the authoritative parent while the client still sends null (a fresh
// conversation has no parent), and beginTurn() rejects the turn with
// STALE_TURN "Parent assistant message is stale". That regression shipped in
// 4a6e5cf (an empty-reply fallback line) and broke the first turn of every new
// classroom session on 2026-11-15.
//
// This test drives the real modules on both sides of that boundary:
//   lib/assets/intents.js        (the conversation write path)
//   lib/reading/auto-advance.js  (the authoritative parent chain)
//
// Run: node <this file>
"use strict";

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var Auto = require("./auto-advance.js");
var intents = require("../assets/intents.js");

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

var SCOPE = { accountId: "local", profileId: "p", worldId: "w", textbookId: "t", conversationId: "c1" };

function seed(root) {
  var world = path.join(root, "accounts", SCOPE.accountId, "profiles", SCOPE.profileId, "worlds", SCOPE.worldId);
  var textbook = path.join(world, "textbooks", SCOPE.textbookId);
  write(path.join(world, "conversations", SCOPE.conversationId, "current_reading.md"), "<!-- startPage: 1 endPage: 3 -->\ninitial");
  write(path.join(textbook, "progress_state.json"), JSON.stringify({ schemaVersion: 3, textbookId: SCOPE.textbookId, sourceConversationId: SCOPE.conversationId, loadedCursor: { startPage: 1, endPage: 3 }, currentPage: 1 }));
  write(path.join(world, "textbooks", "textbook_index.json"), JSON.stringify({ textbooks: [{ id: SCOPE.textbookId, currentPage: 1 }] }));
  return {
    world: world,
    textbook: textbook,
    chatPath: path.join(world, "chats", SCOPE.conversationId + ".json"),
  };
}

// The client builds its envelope from its own view of the conversation:
//   parentAssistantMessageId: _advanceState.parentAssistantMessageId ?? _parentMessage?.id ?? null
// A fresh session has neither an advance snapshot nor an accepted assistant
// message, so it sends null — the server must agree that there is no parent.
function envelope(id, parentId, text) {
  return {
    protocolVersion: 2,
    clientTurnId: id,
    accountId: SCOPE.accountId,
    profileId: SCOPE.profileId,
    worldId: SCOPE.worldId,
    textbookId: SCOPE.textbookId,
    conversationId: SCOPE.conversationId,
    parentAssistantMessageId: parentId,
    baseCausalConversationRevision: 0,
    baseReadingVersion: 0,
    sanitizedUserContent: text,
    attachments: [],
    readingAction: null
  };
}

// The optimistic write the client performs before the turn: the user message
// plus an assistant bubble whose content is still empty.
function optimisticConversation() {
  return {
    messages: [
      { id: "user-1", role: "user", content: "我们从注释那里开始讲吧" },
      { id: "assistant-1", role: "assistant", content: "" },
    ],
  };
}

async function run() {
  var results = [];
  async function test(name, fn) {
    try {
      await fn();
      results.push({ name: name, ok: true });
      console.log("  PASS  " + name);
    } catch (error) {
      results.push({ name: name, ok: false });
      console.log("  FAIL  " + name);
      console.log("        " + (error && error.stack ? error.stack.split("\n").slice(0, 6).join("\n        ") : error));
    }
  }

  await test("the write path keeps the optimistic bubble empty and the first turn is accepted", async function () {
    var root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-advance-parent-chain-"));
    var runtime = null;
    try {
      var files = seed(root);
      // 1. the client persists [user, empty assistant bubble]
      var conversation = optimisticConversation();
      write(files.chatPath, JSON.stringify(conversation));

      // 2. the server write path materializes the very same conversation
      var report = await intents.materializeConversation(conversation, {
        profileId: SCOPE.profileId,
        worldId: SCOPE.worldId,
      });
      assert.strictEqual(conversation.messages[1].content, "", "the write path must not mint content for the optimistic bubble");
      assert.strictEqual(report.rewritten, 0, "nothing may be rewritten");
      write(files.chatPath, JSON.stringify(conversation));

      // 3. the turn arrives with parentAssistantMessageId=null (fresh session)
      runtime = Auto.createAutoAdvance({
        bootId: "parent-chain",
        projectRoot: root,
        getAccountContext: function () { return { active: true, accountId: SCOPE.accountId, sessionEpoch: 1 }; },
      });
      var snapshot = await runtime.bootstrap(SCOPE);
      assert.strictEqual(snapshot.parentAssistantMessageId, null, "an empty optimistic assistant must never become the authoritative parent");
      var turn = await runtime.beginTurn(Object.assign({}, SCOPE, {
        advanceProtocolVersion: 2,
        clientTurnId: "turn-1",
        envelope: envelope("turn-1", null, "我们从注释那里开始讲吧"),
        loadRange: async function () { throw new Error("the first ordinary turn must not load"); },
      }));
      assert.strictEqual(turn.replay, false, "the first turn must be accepted after an optimistic write");
    } finally {
      if (runtime) runtime.shutdown();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await test("a filled bubble would be rejected as a stale parent (the regression this guards)", async function () {
    // Control: reproduce the 4a6e5cf behaviour on purpose. If the write path
    // puts the fallback line into the bubble, the very next turn dies with
    // STALE_TURN — so the previous test is not vacuous.
    var root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-advance-parent-chain-control-"));
    var runtime = null;
    try {
      var files = seed(root);
      var conversation = optimisticConversation();
      conversation.messages[1].content = "（本轮没有可显示的回复内容，可以重试或换个说法。）";
      write(files.chatPath, JSON.stringify(conversation));

      runtime = Auto.createAutoAdvance({
        bootId: "parent-chain-control",
        projectRoot: root,
        getAccountContext: function () { return { active: true, accountId: SCOPE.accountId, sessionEpoch: 1 }; },
      });
      var snapshot = await runtime.bootstrap(SCOPE);
      assert.strictEqual(snapshot.parentAssistantMessageId, "assistant-1", "a filled bubble is picked up as the authoritative parent");
      await assert.rejects(function () {
        return runtime.beginTurn(Object.assign({}, SCOPE, {
          advanceProtocolVersion: 2,
          clientTurnId: "turn-1",
          envelope: envelope("turn-1", null, "我们从注释那里开始讲吧"),
          loadRange: async function () { throw new Error("must not load"); },
        }));
      }, function (error) {
        return error && error.code === "STALE_TURN" && /Parent assistant message is stale/.test(String(error.message));
      });
    } finally {
      if (runtime) runtime.shutdown();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await test("a rejected bubble (failed + notAccepted) stays out of the parent chain", async function () {
    var root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-advance-parent-chain-rejected-"));
    var runtime = null;
    try {
      var files = seed(root);
      write(files.chatPath, JSON.stringify({
        messages: [
          { id: "user-1", role: "user", content: "我们从注释那里开始讲吧" },
          { id: "assistant-1", role: "assistant", content: "Parent assistant message is stale", failed: true, notAccepted: true },
        ],
      }));
      runtime = Auto.createAutoAdvance({
        bootId: "parent-chain-rejected",
        projectRoot: root,
        getAccountContext: function () { return { active: true, accountId: SCOPE.accountId, sessionEpoch: 1 }; },
      });
      var snapshot = await runtime.bootstrap(SCOPE);
      assert.strictEqual(snapshot.parentAssistantMessageId, null, "a rejected bubble must not become the authoritative parent");
    } finally {
      if (runtime) runtime.shutdown();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await test("a conversation that only holds rejected bubbles can continue", async function () {
    // The live incident (classroom session 4Qw0c1qe8Djme1_8MXxeC, 2026-11-15):
    // both assistant bubbles carry the rejected-turn text and the failed /
    // notAccepted flags, so neither is a durable reply. The next turn must be
    // accepted whatever parent the client still remembers.
    var root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-advance-parent-chain-retry-"));
    var runtime = null;
    try {
      var files = seed(root);
      write(files.chatPath, JSON.stringify({
        messages: [
          { id: "user-1", role: "user", content: "我们从注释那里开始讲吧" },
          { id: "assistant-1", role: "assistant", content: "Parent assistant message is stale", failed: true, notAccepted: true },
          { id: "user-2", role: "user", content: "重复" },
          { id: "assistant-2", role: "assistant", content: "Parent assistant message is stale", failed: true, notAccepted: true },
        ],
      }));
      runtime = Auto.createAutoAdvance({
        bootId: "parent-chain-retry",
        projectRoot: root,
        getAccountContext: function () { return { active: true, accountId: SCOPE.accountId, sessionEpoch: 1 }; },
      });
      var snapshot = await runtime.bootstrap(SCOPE);
      assert.strictEqual(snapshot.parentAssistantMessageId, null, "rejected bubbles never become the parent");
      var turn = await runtime.beginTurn(Object.assign({}, SCOPE, {
        advanceProtocolVersion: 2,
        clientTurnId: "turn-2",
        envelope: envelope("turn-2", "assistant-2", "重复"),
        loadRange: async function () { throw new Error("the retry must not load"); },
      }));
      assert.strictEqual(turn.replay, false, "the retry must be accepted");
    } finally {
      if (runtime) runtime.shutdown();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  console.log("");
  var passed = results.filter(function (item) { return item.ok; }).length;
  var failed = results.length - passed;
  console.log("auto-advance-parent-chain: " + passed + " passed, " + failed + " failed");
  if (failed) process.exit(1);
}

run();
