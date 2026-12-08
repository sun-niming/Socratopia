"use strict";

// Regression test for the 2026-11-15 incident: the automatic advance moved the
// reading window to "window end + 1" (46-54 -> 55) while the learner had only
// reached p.52, so pages 53-54 were never taught. The advance must resume at
// the first page the learner has not reached yet.

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");
var Auto = require("./auto-advance.js");

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function seed(root, scope) {
  var world = path.join(root, "accounts", scope.accountId, "profiles", scope.profileId, "worlds", scope.worldId);
  var textbook = path.join(world, "textbooks", scope.textbookId);
  var conversation = path.join(world, "conversations", scope.conversationId);
  write(path.join(conversation, "current_reading.md"), "<!-- startPage: 1 endPage: 3 -->\ninitial");
  write(path.join(textbook, "progress_state.json"), JSON.stringify({
    schemaVersion: 3,
    textbookId: scope.textbookId,
    sourceConversationId: scope.conversationId,
    loadedCursor: { startPage: 1, endPage: 3 },
    currentPage: 1
  }));
  write(path.join(world, "textbooks", "textbook_index.json"), JSON.stringify({ textbooks: [{ id: scope.textbookId, currentPage: 1 }] }));
  write(path.join(world, "chats", scope.conversationId + ".json"), JSON.stringify({ messages: [{ id: "a0", role: "assistant", content: "ready" }] }));
  return { world: world, textbook: textbook, conversation: conversation };
}

function turnEnvelope(scope, id, snapshot, text, action) {
  return {
    protocolVersion: 2,
    clientTurnId: id,
    accountId: scope.accountId,
    profileId: scope.profileId,
    worldId: scope.worldId,
    textbookId: scope.textbookId,
    conversationId: scope.conversationId,
    parentAssistantMessageId: snapshot.parentAssistantMessageId,
    baseCausalConversationRevision: snapshot.causalConversationRevision,
    baseReadingVersion: snapshot.readingVersion,
    sanitizedUserContent: text,
    attachments: [],
    readingAction: action || null
  };
}

function makeRuntime(root, scope) {
  var account = { active: true, accountId: "local", sessionEpoch: 1 };
  var clock = 100000;
  return Auto.createAutoAdvance({
    projectRoot: root,
    bootId: "boot-1",
    leaseMs: 100,
    now: function () { return clock; },
    getAccountContext: function () { return account; }
  });
}

// Turn 1 opens the window on 46-54, the tutor teaches up to p.52 and says the
// part is done, so the next turn must resume at p.53.
async function teachOneWindow(runtime, scope, snapshot) {
  var jumpStarts = [];
  var first = await runtime.beginTurn(Object.assign({}, scope, {
    advanceProtocolVersion: 2,
    clientTurnId: "u1",
    envelope: turnEnvelope(scope, "u1", snapshot, "我们从第 46 页开始", { type: "page", page: 46 }),
    loadRange: async function (request) {
      jumpStarts.push(request.startPage);
      return { startPage: 46, endPage: 54, content: "--- 第 46 页 ---\npage 46\n\n--- 第 54 页 ---\npage 54" };
    }
  }));
  assert.deepStrictEqual(jumpStarts, [46], "an explicit page jump keeps its own target");

  var completed = await runtime.completeTurn(Object.assign({}, scope, {
    clientTurnId: "u1",
    envelopeHash: first.envelopeHash,
    executorKey: first.executorKey,
    promptSnapshot: first.promptSnapshot,
    assistantMessageId: "a1",
    responseText: "这一部分讲完了。"
  }));
  assert.strictEqual(completed.parentAssistantMessageId, "a1");

  await runtime.commitTeachingProgress(Object.assign({}, scope, {
    clientTurnId: "u1",
    envelopeHash: first.envelopeHash,
    executorKey: first.executorKey,
    lastTaughtPage: 52,
    loadedRange: { startPage: 46, endPage: 54 },
    progressMode: "page_only",
    windowComplete: false
  }));
  return completed;
}

async function scenarioWithPrefetch() {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-advance-window-prefetch-"));
  var scope = { accountId: "local", profileId: "p", worldId: "w", textbookId: "t", conversationId: "c1" };
  seed(root, scope);
  var runtime = makeRuntime(root, scope);
  var snapshot = await runtime.bootstrap(scope);
  var completed = await teachOneWindow(runtime, scope, snapshot);

  // The background prefetch must prepare the same next page.
  var prefetchStarts = [];
  await runtime.prefetchCandidate(Object.assign({}, scope, {
    timeoutMs: 1000,
    loadRange: async function (request) {
      prefetchStarts.push(request.startPage);
      return { startPage: request.startPage, endPage: request.startPage + 7, content: "candidate" };
    }
  }));
  assert.deepStrictEqual(prefetchStarts, [53], "the prefetch must target the first untaught page, not window end + 1");

  // The pending advance consumes the candidate and the window starts at p.53.
  await runtime.beginTurn(Object.assign({}, scope, {
    advanceProtocolVersion: 2,
    clientTurnId: "u2",
    envelope: turnEnvelope(scope, "u2", completed, "那我懂了"),
    loadRange: async function () {
      throw new Error("the prefetched candidate should have been reused");
    }
  }));
  var state = runtime._readCommitted(scope);
  assert.strictEqual(state.conversations.c1.loadedRange.startPage, 53, "the new window must start at the first untaught page");
  assert.ok(state.conversations.c1.loadedRange.endPage >= 53);
}

async function scenarioWithoutPrefetch() {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-advance-window-loader-"));
  var scope = { accountId: "local", profileId: "p", worldId: "w", textbookId: "t", conversationId: "c2" };
  seed(root, scope);
  var runtime = makeRuntime(root, scope);
  var snapshot = await runtime.bootstrap(scope);
  var completed = await teachOneWindow(runtime, scope, snapshot);

  var advanceStarts = [];
  await runtime.beginTurn(Object.assign({}, scope, {
    advanceProtocolVersion: 2,
    clientTurnId: "u2",
    envelope: turnEnvelope(scope, "u2", completed, "那我懂了"),
    loadRange: async function (request) {
      advanceStarts.push(request.startPage);
      return { startPage: request.startPage, endPage: request.startPage + 7, content: "--- 第 53 页 ---\npage 53" };
    }
  }));
  assert.deepStrictEqual(advanceStarts, [53], "the automatic advance must resume at the first untaught page");
  var state = runtime._readCommitted(scope);
  assert.strictEqual(state.conversations.c2.loadedRange.startPage, 53);
}

async function scenarioRejectsSkippingPages() {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-advance-window-skip-"));
  var scope = { accountId: "local", profileId: "p", worldId: "w", textbookId: "t", conversationId: "c3" };
  seed(root, scope);
  var runtime = makeRuntime(root, scope);
  var snapshot = await runtime.bootstrap(scope);
  var completed = await teachOneWindow(runtime, scope, snapshot);

  var error = await runtime.beginTurn(Object.assign({}, scope, {
    advanceProtocolVersion: 2,
    clientTurnId: "u2",
    envelope: turnEnvelope(scope, "u2", completed, "那我懂了"),
    loadRange: async function () {
      return { startPage: 99, endPage: 105, content: "far away" };
    }
  })).then(function () { return null; }, function (err) { return err; });
  assert.ok(error && error.code === "advance_non_adjacent", "an advance that skips pages must be rejected");
  assert.strictEqual(error.message, "Automatic advance must be adjacent");
}

async function main() {
  await scenarioWithPrefetch();
  await scenarioWithoutPrefetch();
  await scenarioRejectsSkippingPages();
  console.log("auto-advance window start: OK");
}

main().catch(function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
