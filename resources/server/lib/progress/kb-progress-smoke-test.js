"use strict";

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");
var P = require("./kb-progress.js");
var R = require("../resume/progress-resume.js");

var marker = '<!-- kbProgress:{"schemaVersion":1,"textbookId":"TB","sourceConversationId":"C1","activeConceptId":"c2","newlyCompletedConceptIds":["c1"],"lastTaughtPage":11} -->';
assert.strictEqual(P.parseProgressMarker("answer\n" + marker).activeConceptId, "c2", "marker parses");
assert.strictEqual(P.stripProgressMarkers("answer\n" + marker), "answer", "marker strips from full text");

var stripper = P.createStreamStripper();
var pieces = ["ans<!-- kbPro", "gress:{\"textbookId\":\"TB\"}", " -->wer<!-- mdPro", "gress: {\"status\":\"complete\"} -->!"];
var visible = pieces.map(function (piece) { return stripper.push(piece); }).join("") + stripper.flush();
assert.strictEqual(visible, "answer!", "both hidden markers strip across stream boundaries");
var spacedStripper = P.createStreamStripper();
var spacedPieces = ["answer<!--  kbPro", "gress :{\"textbookId\":\"TB\"}", " -->!"];
var spacedVisible = spacedPieces.map(function (piece) { return spacedStripper.push(piece); }).join("") + spacedStripper.flush();
assert.strictEqual(spacedVisible, "answer!", "parser-compatible marker whitespace strips across stream boundaries");
var splitCloseStripper = P.createStreamStripper();
var splitClosePieces = ["answer<!-- kbProgress:{\"textbookId\":\"TB\"} --", ">after"];
var splitCloseVisible = splitClosePieces.map(function (piece) { return splitCloseStripper.push(piece); }).join("") + splitCloseStripper.flush();
assert.strictEqual(splitCloseVisible, "answerafter", "marker closing delimiter strips safely across stream boundaries");

var queue = [
  { cardId: "c1", conceptId: "c1", title: "One", sourcePages: [10, 11] },
  { cardId: "c2", conceptId: "c2", title: "Two", sourcePages: [11, 12] },
  { cardId: "c3", conceptId: "c3", title: "Three", sourcePages: [12, 13] },
  { cardId: "c4", conceptId: "c4", title: "Four", sourcePages: [13, 14] },
];
var base = { queue: queue, state: { activeConceptId: "c1" }, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 } };
var accepted = P.validateProgressMarker(P.parseProgressMarker(marker), base);
assert.strictEqual(accepted.ok, true, "contiguous current-card completion is accepted");
assert.strictEqual(accepted.activeConceptId, "c2", "cursor advances to immediate next card");
assert.strictEqual(accepted.windowComplete, false, "an intermediate card cannot complete the loaded window");
var finalCard = P.validateProgressMarker({ textbookId: "TB", sourceConversationId: "C1", activeConceptId: "c4", newlyCompletedConceptIds: ["c4"], lastTaughtPage: 14 }, {
  queue: queue, state: { activeConceptId: "c4", completedConceptIds: ["c1", "c2", "c3"] }, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 }
});
assert.strictEqual(finalCard.ok, true, "the final loaded card can be completed");
assert.strictEqual(finalCard.windowComplete, true, "completing the final loaded card completes the window");
assert.strictEqual(finalCard.textbookComplete, true, "completing the final global card reports textbook completion");
var middleWindowQueue = [
  { cardId: "m1", conceptId: "m1", title: "Middle one", sourcePages: [10, 10] },
  { cardId: "m2", conceptId: "m2", title: "Middle two", sourcePages: [20, 20] },
];
var middleWindowState = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1", activeConceptId: "m2", newlyCompletedConceptIds: ["m1"], lastTaughtPage: 10,
}, {
  queue: middleWindowQueue, state: { activeConceptId: "m1" }, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 10 },
});
assert.strictEqual(middleWindowState.ok, true, "a window-tail card can complete before the next card is loaded");
assert.strictEqual(middleWindowState.activeConceptId, "m1", "the unloaded next card is not written as the active concept");
assert.strictEqual(middleWindowState.nextConceptId, "m2", "the next unloaded card is serialized as a deferred target");
assert.strictEqual(middleWindowState.windowComplete, true, "window-tail completion is explicit");

// KUnc 2026-11-25 14:38: the tutor closed the last three cards of the window
// (274/275/276) and left activeConceptId on the first of them. The marker was
// rejected as completed_card_still_active, so windowComplete never committed and
// the page window stayed on 85-87 forever. The completion claim already implies
// the cursor move, so the validator takes the implied index and reports the
// change instead of dropping the whole marker.
var tailCloseQueue = [
  { cardId: "t1", conceptId: "t1", title: "Tail one", sourcePages: [20, 21] },
  { cardId: "t2", conceptId: "t2", title: "Tail two", sourcePages: [21, 21] },
  { cardId: "t3", conceptId: "t3", title: "Tail three", sourcePages: [21, 22] },
  { cardId: "t4", conceptId: "t4", title: "Tail four", sourcePages: [23, 23] },
  { cardId: "t5", conceptId: "t5", title: "Tail five", sourcePages: [24, 24] },
];
var tailClose = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1",
  activeConceptId: "t1", newlyCompletedConceptIds: ["t1", "t2", "t3"], lastTaughtPage: 22,
}, {
  queue: tailCloseQueue,
  state: { activeConceptId: "t1", completedConceptIds: [] },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 20, endPage: 22 },
});
assert.strictEqual(tailClose.ok, true, "a window-tail close with the cursor left behind is accepted");
assert.strictEqual(tailClose.windowComplete, true, "the window is marked complete, so the next turn can advance");
assert.strictEqual(tailClose.activeConceptId, "t3", "the active card becomes the last card the turn closed");
assert.strictEqual(tailClose.nextConceptId, "t4", "the card after the window is queued as the deferred target");
assert.strictEqual(tailClose.activeAdvancedFrom, "t1", "the implied cursor move is reported, not silent");
var tailCloseSameCard = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1",
  activeConceptId: "t3", newlyCompletedConceptIds: ["t1", "t2", "t3"], lastTaughtPage: 22,
}, {
  queue: tailCloseQueue,
  state: { activeConceptId: "t1", completedConceptIds: [] },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 20, endPage: 22 },
});
assert.strictEqual(tailCloseSameCard.ok, true, "naming the last closed card as active is also accepted");
assert.strictEqual(tailCloseSameCard.windowComplete, true, "both window-tail cursor shapes complete the window");

var skip = P.validateProgressMarker({ textbookId: "TB", sourceConversationId: "C1", activeConceptId: "c3", newlyCompletedConceptIds: ["c1"], lastTaughtPage: 11 }, base);
assert.strictEqual(skip.ok, false, "skipping c2 is rejected");
assert.strictEqual(skip.reason, "non_contiguous_active_concept");
var reversed = P.validateProgressMarker({ textbookId: "TB", sourceConversationId: "C1", activeConceptId: "c2", newlyCompletedConceptIds: ["c2"], lastTaughtPage: 11 }, base);
assert.strictEqual(reversed.ok, false, "completing unseen c2 before c1 is rejected");
assert.strictEqual(reversed.reason, "non_contiguous_completion");
var outside = P.validateProgressMarker({ textbookId: "TB", sourceConversationId: "C1", activeConceptId: "c1", newlyCompletedConceptIds: [], lastTaughtPage: 99 }, base);
assert.strictEqual(outside.reason, "taught_page_outside_loaded_range", "page outside loaded range is rejected");
var wrongBook = P.validateProgressMarker({ textbookId: "OTHER", activeConceptId: "c1", newlyCompletedConceptIds: [], lastTaughtPage: 10 }, base);
assert.strictEqual(wrongBook.reason, "textbook_mismatch", "cross-textbook marker is rejected");
var missingConversation = P.validateProgressMarker({ textbookId: "TB", activeConceptId: "c1", newlyCompletedConceptIds: [], lastTaughtPage: 10 }, base);
assert.strictEqual(missingConversation.reason, "conversation_mismatch", "marker without sourceConversationId is rejected");
assert.strictEqual(P.isRecoverableForcedReason("non_contiguous_active_concept"), true, "stale active marker can use the two-check recovery path");
assert.strictEqual(P.isRecoverableForcedReason("missing_marker"), true, "missing weak-model marker can use the two-check recovery path");
assert.strictEqual(P.isRecoverableForcedReason("textbook_mismatch"), false, "cross-textbook marker can never use forced recovery");
assert.strictEqual(P.isRecoverableForcedReason("conversation_mismatch"), false, "cross-conversation marker can never use forced recovery");
assert.strictEqual(P.isRecoverableForcedReason("taught_page_outside_loaded_range"), false, "out-of-window page can never use forced recovery");
assert.strictEqual(P.isRecoverableForcedMarker("non_contiguous_active_concept", {
  textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 11,
}, { textbookId: "TB", conversationId: "C1" }, { startPage: 10, endPage: 14 }), true, "safe stale-active marker can recover at the hard cap");
assert.strictEqual(P.isRecoverableForcedMarker("non_contiguous_active_concept", {
  textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 99,
}, { textbookId: "TB", conversationId: "C1" }, { startPage: 10, endPage: 14 }), false, "stale-active marker with an out-of-window page cannot recover");
assert.strictEqual(P.isRecoverableForcedMarker("non_contiguous_active_concept", {
  textbookId: "OTHER", sourceConversationId: "C1", lastTaughtPage: 11,
}, { textbookId: "TB", conversationId: "C1" }, { startPage: 10, endPage: 14 }), false, "stale-active marker with a foreign textbook cannot recover");
var tooFast = P.validateProgressMarker({ textbookId: "TB", sourceConversationId: "C1", activeConceptId: "c4", newlyCompletedConceptIds: ["c1", "c2", "c3", "c4"], lastTaughtPage: 14 }, base);
assert.strictEqual(tooFast.reason, "pace_limit_exceeded", "more than three completed cards in one turn is rejected");
var jumpedWindowQueue = [
  { cardId: "old", conceptId: "old", title: "Old", sourcePages: [1, 1] },
  { cardId: "new", conceptId: "new", title: "New", sourcePages: [20, 20] },
];
assert.strictEqual(P.initialQueueIndex(jumpedWindowQueue, { activeConceptId: "old", lastTaughtPage: 1 }, { startPage: 20, endPage: 20 }), 1,
  "an active concept outside the loaded window falls back to the loaded card");
var staleActive = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1", activeConceptId: "old", newlyCompletedConceptIds: [], lastTaughtPage: 20,
}, { queue: jumpedWindowQueue, state: { activeConceptId: "old", lastTaughtPage: 1 }, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 20, endPage: 20 } });
assert.strictEqual(staleActive.reason, "non_contiguous_active_concept", "a stale active concept cannot be paired with a new loaded page window");

// KUnc hole (2026-11-15): the knowledge base had no card for the learner's page
// (cards for pages 44/45 and 49/50, nothing for 46/47/48), so "the card covers
// the learner's page" matched nothing and the queue fell through to "the first
// card inside the loaded window" — the p.49 card. The tutor then taught two
// pages ahead of where the learner actually was, and the jump reported itself
// as taught. Tier 3b keeps the turn on a card at/behind the learner's page.
var holeQueue = [
  { cardId: "h0", conceptId: "h0", title: "H0", sourcePages: [43, 43] },
  { cardId: "h1", conceptId: "h1", title: "H1", sourcePages: [44, 45] },
  { cardId: "h2", conceptId: "h2", title: "H2", sourcePages: [45, 45] },
  { cardId: "h3", conceptId: "h3", title: "H3", sourcePages: [49, 49] },
  { cardId: "h4", conceptId: "h4", title: "H4", sourcePages: [49, 49] },
  { cardId: "h5", conceptId: "h5", title: "H5", sourcePages: [50, 50] },
  { cardId: "h6", conceptId: "h6", title: "H6", sourcePages: [50, 51] },
  { cardId: "h7", conceptId: "h7", title: "H7", sourcePages: [51, 51] },
  { cardId: "h8", conceptId: "h8", title: "H8", sourcePages: [52, 52] },
  { cardId: "h9", conceptId: "h9", title: "H9", sourcePages: [55, 55] },
];
var holeRange = { startPage: 46, endPage: 54 };
var holeState = { lastTaughtPage: 47, currentPage: 47, completedConceptIds: ["h0", "h1"] };
var holeIndex = P.initialQueueIndex(holeQueue, holeState, holeRange);
assert.strictEqual(holeIndex, 2, "a knowledge-base hole must not push the tutor to the p.49 card");
assert.ok(holeQueue[holeIndex].sourcePages[1] <= 47, "the card picked in a hole stays at/behind the learner's page");
assert.deepStrictEqual(holeQueue[holeIndex].sourcePages, [45, 45], "the newest card at/behind p.47 is the p.45 card");

// The live KUnc queue: card 047 (p.45) was the card the tutor skipped.
var kuncQueue = [
  { cardId: "043", conceptId: "043", title: "043", sourcePages: [43, 43] },
  { cardId: "044", conceptId: "044", title: "044", sourcePages: [43, 43] },
  { cardId: "045", conceptId: "045", title: "045", sourcePages: [43, 43] },
  { cardId: "046", conceptId: "046", title: "046", sourcePages: [44, 45] },
  { cardId: "047", conceptId: "047", title: "047", sourcePages: [45, 45] },
  { cardId: "048", conceptId: "048", title: "048", sourcePages: [49, 49] },
  { cardId: "049", conceptId: "049", title: "049", sourcePages: [49, 49] },
  { cardId: "050", conceptId: "050", title: "050", sourcePages: [50, 50] },
  { cardId: "051", conceptId: "051", title: "051", sourcePages: [50, 51] },
  { cardId: "052", conceptId: "052", title: "052", sourcePages: [50, 50] },
  { cardId: "053", conceptId: "053", title: "053", sourcePages: [51, 51] },
  { cardId: "054", conceptId: "054", title: "054", sourcePages: [51, 52] },
  { cardId: "055", conceptId: "055", title: "055", sourcePages: [52, 52] },
  { cardId: "056", conceptId: "056", title: "056", sourcePages: [52, 52] },
];
var kuncState = {
  lastTaughtPage: 47,
  currentPage: 47,
  completedConceptIds: ["043", "044", "045", "046", "048", "049", "050", "051", "052", "053", "054", "055"],
};
assert.strictEqual(P.initialQueueIndex(kuncQueue, kuncState, holeRange), 4, "the live KUnc queue resumes on the skipped p.45 card");
assert.strictEqual(kuncQueue[4].sourcePages[1], 45, "the live KUnc pick is the p.45 card, not the p.49 one");

// Tier 3 is untouched: a card that covers the learner's page still wins.
var coveredQueue = holeQueue.slice();
coveredQueue.splice(2, 0, { cardId: "hc", conceptId: "hc", title: "HC", sourcePages: [47, 47] });
var coveredIndex = P.initialQueueIndex(coveredQueue, holeState, holeRange);
assert.strictEqual(coveredIndex, 2, "a card covering p.47 still wins over the stay-behind card");
assert.strictEqual(coveredQueue[coveredIndex].conceptId, "hc", "the covering card is the one that was picked");

// Without a usable page the tier is skipped and the old fallback stands.
assert.strictEqual(P.initialQueueIndex(holeQueue, { completedConceptIds: ["h0", "h1"] }, holeRange), 3,
  "without a page the queue still takes the first card inside the loaded window");
assert.strictEqual(P.initialQueueIndex(holeQueue, { lastTaughtPage: "unknown", currentPage: null, completedConceptIds: ["h0", "h1"] }, holeRange), 3,
  "a non-numeric page leaves the tier out and the old fallback stands");
assert.strictEqual(P.initialQueueIndex(holeQueue, { lastTaughtPage: 47, currentPage: 47, completedConceptIds: ["h0"] }, null), 1,
  "without a loaded window the queue falls back to the first unfinished card");

// A card that is more than MAX_STAY_BEHIND_PAGES behind the learner is never
// pulled back in — the tier falls through to the card inside the window.
var oldQueue = [
  { cardId: "o0", conceptId: "o0", title: "O0", sourcePages: [40, 40] },
  { cardId: "o1", conceptId: "o1", title: "O1", sourcePages: [49, 49] },
];
assert.strictEqual(P.initialQueueIndex(oldQueue, { lastTaughtPage: 47, currentPage: 47 }, holeRange), 1,
  "a card more than two pages behind the learner is never taught");

// The behind card may sit inside the loaded window as well.
assert.strictEqual(P.initialQueueIndex(holeQueue, holeState, { startPage: 44, endPage: 54 }), 2,
  "a behind card inside the loaded window is still preferred over the ahead card");

// Kill switch: SOCRATOPIA_KB_STAY_BEHIND=0 restores the pre-fix forward jump.
process.env.SOCRATOPIA_KB_STAY_BEHIND = "0";
assert.strictEqual(P.initialQueueIndex(holeQueue, holeState, holeRange), 3,
  "SOCRATOPIA_KB_STAY_BEHIND=0 restores the jump to the first card in the window");
delete process.env.SOCRATOPIA_KB_STAY_BEHIND;
assert.strictEqual(P.initialQueueIndex(holeQueue, holeState, holeRange), 2,
  "the stay-behind tier is on by default");

assert.strictEqual(P.validateTextbookBinding("TB", "TB", { textbookId: "TB" }).ok, true, "matching binding passes");
assert.strictEqual(P.validateTextbookBinding("TB", "TB", { textbookId: "OTHER" }).code, "TEXTBOOK_CONTEXT_MISMATCH", "conversation mismatch blocks writes");

var oldProgress = "# 当前页码：第 8 页\n\n---\n\n## 2026-07-01 | A\np.1-8 | Old\nOld material.\n\n---\n\n## 2026-06-30 | A\np.1-4 | Older\nOlder material.\n";
var polluted = "# 当前页码：第 999 页\n\n## 2026-07-18 | B\np.500-999 | 操作系统\n本节实际学习模块导入。\n\n## 2020-01-01 | X\np.1-999 | copied history\nshould disappear";
var merged = P.mergeProgressMd(oldProgress, polluted, { startPage: 61, endPage: 64, currentPage: 64, date: "2026-07-18", companionName: "B", title: "C++ 模块", lang: "chinese" });
assert.ok(merged.startsWith("# 当前页码：第 64 页"), "backend owns current-page header");
assert.ok(merged.includes("p.61-64 | C++ 模块"), "backend owns session range");
assert.ok(merged.includes("本节实际学习模块导入。"), "current session body is retained");
assert.ok(!merged.includes("操作系统"), "model-supplied title is discarded");
assert.ok(!merged.includes("copied history"), "model-supplied history is discarded");
assert.ok(merged.includes("Old material."), "existing legitimate history is preserved");
assert.ok(!/\n---\s*\n\s*---\n/.test(merged), "existing separators are normalized instead of duplicated");
var firstSameDay = P.mergeProgressMd("", "First class", { startPage: 10, endPage: 11, currentPage: 11, date: "2026-07-18", companionName: "B", title: "First", sessionId: "C1" });
var secondSameDay = P.mergeProgressMd(firstSameDay, "Second class", { startPage: 12, endPage: 13, currentPage: 13, date: "2026-07-18", companionName: "B", title: "Second", sessionId: "C2" });
assert.ok(secondSameDay.includes("First class") && secondSameDay.includes("Second class"), "same companion can retain two sessions on one date");
var retriedSameSession = P.mergeProgressMd(secondSameDay, "Second class updated", { startPage: 12, endPage: 13, currentPage: 13, date: "2026-07-18", companionName: "B", title: "Second", sessionId: "C2" });
assert.strictEqual((retriedSameSession.match(/sourceConversationId:C2/g) || []).length, 1, "retry replaces only the same conversation entry");
assert.strictEqual(P.localDateString(new Date(2026, 0, 2, 1, 0, 0)), "2026-01-02", "progress date uses local calendar fields");
assert.strictEqual(P.isEndClassRequest({ messages: [{ content: "[下课] 请执行课后更新" }] }), true, "end-class suffix remains guarded");
assert.strictEqual(P.shouldTrackTeachingProgress({ autoReply: true }, false), false, "auto reply cannot submit teaching progress");
assert.strictEqual(P.shouldTrackTeachingProgress({ nuwaMode: true }, false), false, "Nuwa mode cannot submit teaching progress");
var serverSource = fs.readFileSync(path.join(__dirname, "..", "..", "server.js"), "utf-8");
assert.strictEqual(serverSource.includes("conversationId: resumeState && resumeState.sourceConversationId"), false, "prebuilt KB prompt does not embed the previous conversation id");

var root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-progress-"));
fs.writeFileSync(path.join(root, "world_meta.json"), JSON.stringify({
  companions: [{ name: "A" }, { name: "B" }, { name: "C" }, { name: "青衣" }]
}));
assert.strictEqual(P.companionName({
  worldDir: root,
  worldConfig: path.join(root, "world.json"),
}, { character: "npc_d" }), "青衣", "world_meta companion name replaces internal npc slot id");
var kb = path.join(root, "knowledge_base");
fs.mkdirSync(path.join(kb, "cards"), { recursive: true });
fs.writeFileSync(path.join(kb, "index.json"), JSON.stringify({ cards: queue.map(function (entry) { return { concept_id: entry.conceptId, title: entry.title, source_pages: entry.sourcePages }; }) }));
queue.forEach(function (entry) {
  fs.writeFileSync(path.join(kb, "cards", entry.conceptId + ".json"), JSON.stringify({ concept_id: entry.conceptId, title: entry.title, source_pages: entry.sourcePages, definition: entry.title }));
});
fs.writeFileSync(path.join(kb, "teaching_map.json"), JSON.stringify({ segments: [{ sequence: [{ card_ids: ["c1", "c2", "c3", "c4"] }] }] }));
fs.writeFileSync(path.join(kb, "build_status.json"), JSON.stringify({ state: "partial", activationEligible: false }));
assert.deepStrictEqual(P.loadQueue(root).queue, [], "partial KB is unavailable to the progress protocol");
assert.strictEqual(P.loadQueue(root).mode, "page_only", "an unfinished KB build degrades to page-level progress");
fs.writeFileSync(path.join(kb, "build_status.json"), JSON.stringify({ state: "done", activationEligible: true }));
assert.strictEqual(P.loadQueue(root).queue.length, 4, "healthy KB remains available to the progress protocol");
assert.strictEqual(P.loadQueue(root).mode, "kb", "a built queue reports concept mode");
R.writeState(root, { textbookId: "TB", activeConceptId: "c1", lastTaughtPage: 10, loadedCursor: { startPage: 10, endPage: 14 } });
var validatedOnly = P.commitAssistantProgress(root, { responseText: marker, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 }, write: false });
assert.strictEqual(validatedOnly.ok, true, "valid marker can be validated for an authoritative commit");
assert.strictEqual(R.readState(root).activeConceptId, "c1", "validation-only mode does not mutate legacy state");
var committed = P.commitAssistantProgress(root, { responseText: marker, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 } });
assert.strictEqual(committed.ok, true, "valid marker commits structured state");
var state = R.readState(root);
assert.strictEqual(state.schemaVersion, 3, "committed state uses schema v3");
assert.strictEqual(state.activeConceptId, "c2", "active concept persists");
assert.deepStrictEqual(state.completedConceptIds, ["c1"], "completed concept persists");
assert.strictEqual(state.lastTaughtPage, 11, "actual taught page persists");
var before = JSON.stringify(state);
var missing = P.commitAssistantProgress(root, { responseText: "no marker", textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 } });
assert.strictEqual(missing.unchanged, true, "missing marker is a no-op");
assert.strictEqual(JSON.stringify(R.readState(root)), before, "missing marker does not mutate state");

fs.rmSync(root, { recursive: true, force: true });

// C3 stage 1: textbooks without a concept-card queue keep page-level position.
var bare = fs.mkdtempSync(path.join(os.tmpdir(), "kb-progress-page-only-"));
assert.strictEqual(P.loadQueue(bare).mode, "page_only", "a textbook without knowledge_base/ is page-only");
var pageMarker = { schemaVersion: 1, textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 12 };
assert.strictEqual(P.validateProgressMarker(pageMarker, {
  queue: [], textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
}).reason, "empty_queue", "a queue-less marker is still rejected when no mode is supplied");
var pageDecision = P.validateProgressMarker(pageMarker, {
  queue: [], mode: "page_only", state: { sourceConversationId: "C1", lastTaughtPage: 11 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(pageDecision.ok, true, "page-only mode accepts a page inside the loaded window");
assert.strictEqual(pageDecision.progressMode, "page_only", "the decision is labelled page-only");
assert.strictEqual(pageDecision.activeConceptId, null, "page-only progress never invents a concept id");
assert.strictEqual(pageDecision.windowComplete, false, "stage 1 never reports window completion");
assert.strictEqual(pageDecision.lastTaughtPage, 12, "the reported page is carried through");
var regressed = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 10 }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 12 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(regressed.reason, "taught_page_regressed", "position may not walk backwards inside one window");
// BUG-0016 (2026-09-25 live): a 6-turn page regression was unroot-causable because
// the log carried only the bare reason. The rejection must name both sides.
assert.strictEqual(regressed.detail.reportedPage, 10, "rejection names the page the model reported");
assert.strictEqual(regressed.detail.recordedPage, 12, "rejection names the page already recorded");
assert.strictEqual(regressed.detail.loadedRange, "10-14", "rejection names the loaded range");
var movedBack = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 10 }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 12 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 8, endPage: 14 },
});
assert.strictEqual(movedBack.ok, false, "a moved window still rejects a page behind the old reported position in the same range");
var jumpWindow = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 10 }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 40 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 8, endPage: 14 },
});
assert.strictEqual(jumpWindow.ok, true, "a jump window resets the regression guard");
var staleConcept = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 12, activeConceptId: "ghost-card" }, {
  state: {}, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(staleConcept.ok, true, "leftover concept fields are ignored, not rejected");
var outOfWindow = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 99 }, {
  state: {}, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(outOfWindow.reason, "taught_page_outside_loaded_range", "pages outside the loaded window stay invalid");
assert.strictEqual(outOfWindow.detail.reportedPage, 99, "out-of-window rejection names the reported page too");
assert.strictEqual(outOfWindow.detail.loadedRange, "10-14", "out-of-window rejection names the loaded range");
var stageTwo = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 14 }, {
  state: {}, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 }, allowWindowComplete: true,
});
assert.strictEqual(stageTwo.windowComplete, true, "stage 2 accepts window completion at the last loaded page");
var partialWindow = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 13 }, {
  state: {}, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 }, allowWindowComplete: true,
});
assert.strictEqual(partialWindow.windowComplete, false, "stage 2 still requires reaching the last loaded page");
var pageCommitted = P.commitAssistantProgress(bare, {
  responseText: "讲完了这一页。<!-- kbProgress:" + JSON.stringify(pageMarker) + " -->",
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(pageCommitted.ok, true, "page-only progress commits without a knowledge base");
assert.strictEqual(pageCommitted.progressMode, "page_only", "the commit is labelled page-only");
var bareState = R.readState(bare);
assert.strictEqual(bareState.lastTaughtPage, 12, "page-only progress persists the taught page");
assert.strictEqual(bareState.currentPage, 12, "page-only progress mirrors the legacy current page");
assert.strictEqual(bareState.windowComplete, false, "page-only state never claims window completion in stage 1");
assert.strictEqual(bareState.progressMode, "page_only", "page-only state is labelled for downstream readers");
assert.ok(!bareState.activeConceptId, "page-only commits do not write a concept id");
var validatedPage = P.commitAssistantProgress(bare, {
  responseText: "讲完了这一页。<!-- kbProgress:" + JSON.stringify(pageMarker) + " -->",
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 }, write: false,
});
assert.strictEqual(validatedPage.ok, true, "page-only markers validate for the authoritative commit path");
assert.strictEqual(validatedPage.validatedOnly, true, "validation-only page markers do not write state");
var pageDirective = P.markerDirective({ progressMode: "page_only", textbookId: "TB", conversationId: "C1" });
assert.ok(pageDirective.indexOf('"lastTaughtPage":ACTUAL_PAGE_NUMBER') >= 0, "the page-only directive asks for an actual page");
assert.ok(pageDirective.indexOf('"windowComplete":true|false') >= 0, "the page-only directive names the completion flag");
assert.strictEqual(pageDirective.indexOf("activeConceptId"), -1, "the page-only directive never mentions concept ids");
assert.ok(P.markerDirective({ textbookId: "TB", conversationId: "C1", activeConceptId: "c1" }).indexOf("activeConceptId") >= 0, "the concept directive is unchanged for knowledge-base textbooks");

// BUG-0017 (2026-09-26 live): in page_only mode the page number is the only
// carrier for "this window is done", and a model that has taught the last loaded
// page reports the following one. That report used to be rejected whole, taking
// its windowComplete claim with it — so a page-only window could never finish and
// the session stalled. Only the exact end+1 report, with an explicit claim, is
// clamped into the window.
var endSignal = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 15, windowComplete: true }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 14 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(endSignal.ok, true, "a window-end+1 report with a completion claim is accepted");
assert.strictEqual(endSignal.lastTaughtPage, 14, "the accepted report is clamped onto the last loaded page");
assert.strictEqual(endSignal.normalizedFromPage, 15, "the decision records the page the model actually wrote");
assert.strictEqual(endSignal.windowComplete, false, "with stage 2 off the clamped signal is still observation-only");
var endSignalStageTwo = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 15, windowComplete: true }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 14 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 }, allowWindowComplete: true,
});
assert.strictEqual(endSignalStageTwo.ok, true, "the clamped signal survives the stage 2 path");
assert.strictEqual(endSignalStageTwo.windowComplete, true, "with stage 2 on the clamped signal completes the window");
assert.strictEqual(endSignalStageTwo.lastTaughtPage, 14, "stage 2 still records the last loaded page");
var unclaimedEndSignal = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 15 }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 14 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(unclaimedEndSignal.reason, "taught_page_outside_loaded_range", "end+1 without a completion claim stays a rejection");
assert.strictEqual(unclaimedEndSignal.detail.reportedPage, 15, "the unclaimed rejection still names the reported page");
assert.strictEqual(unclaimedEndSignal.detail.normalizedFromPage, null, "an unclamped rejection carries no normalization source");
var overshootEndSignal = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 16, windowComplete: true }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 14 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(overshootEndSignal.reason, "taught_page_outside_loaded_range", "end+2 and beyond are still rejected so a silent page skip stays visible");
var midWindowReport = P.validatePageMarker({ textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 15, windowComplete: true }, {
  state: { sourceConversationId: "C1", lastTaughtPage: 11 },
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(midWindowReport.ok, true, "the end+1 claim is clamped even when the recorded page is mid-window");
assert.strictEqual(midWindowReport.lastTaughtPage, 14, "clamping never lands the position before the recorded page");
var clampedCommitted = P.commitAssistantProgress(bare, {
  responseText: "这一屏到这儿就讲完了。<!-- kbProgress:" + JSON.stringify({ schemaVersion: 1, textbookId: "TB", sourceConversationId: "C1", lastTaughtPage: 15, windowComplete: true }) + " -->",
  textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(clampedCommitted.ok, true, "the end+1 signal commits through the production path");
assert.strictEqual(clampedCommitted.normalizedFromPage, 15, "the production commit exposes the normalization for observation");
assert.strictEqual(R.readState(bare).lastTaughtPage, 14, "the clamped page is what reaches the persisted state");
var brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-progress-broken-"));
fs.mkdirSync(path.join(brokenDir, "knowledge_base"), { recursive: true });
fs.writeFileSync(path.join(brokenDir, "knowledge_base", "build_status.json"), JSON.stringify({ state: "done", activationEligible: true }));
assert.strictEqual(P.loadQueue(brokenDir).mode, "kb_broken", "a done build without index data is kb_broken, not page-only");
assert.strictEqual(P.validateProgressMarker(pageMarker, {
  queue: [], mode: "kb_broken", textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 10, endPage: 14 },
}).reason, "empty_queue", "broken KB data keeps rejecting markers loudly");
fs.rmSync(bare, { recursive: true, force: true });
fs.rmSync(brokenDir, { recursive: true, force: true });

// Regression (2026-11-25, KUnc): a moved page window used to re-select the card
// that stays behind it. Tier 3b then kept the cursor on the previous window's
// card, validateProgressMarker rejected every marker with
// current_concept_outside_loaded_range, and the queue froze for the rest of the
// lesson (three turns in a row on 2026-11-25, from 08:18 on 2026-11-24).
var movedWindowQueue = [
  { cardId: "s261", conceptId: "261", title: "dir()", sourcePages: [80, 80] },
  { cardId: "s268", conceptId: "268", title: "package relative import", sourcePages: [84, 84] },
  { cardId: "s269", conceptId: "269", title: "import as", sourcePages: [84, 84] },
  { cardId: "s270", conceptId: "270", title: "str vs repr", sourcePages: [85, 85] },
  { cardId: "s271", conceptId: "271", title: "format", sourcePages: [85, 85] },
  { cardId: "s276", conceptId: "276", title: "f-string", sourcePages: [87, 88] },
];
var movedWindowState = {
  activeConceptId: "268",
  lastTaughtPage: 84,
  completedConceptIds: ["261"],
  loadedCursor: { startPage: 79, endPage: 84 },
  sourceConversationId: "C1",
};
var movedRange = { startPage: 85, endPage: 87 };
assert.strictEqual(movedWindowQueue[P.initialQueueIndex(movedWindowQueue, movedWindowState, movedRange)].conceptId, "268",
  "the stay-behind tier still wins on the default path (the KB hole rule is unchanged)");
assert.strictEqual(movedWindowQueue[P.initialQueueIndex(movedWindowQueue, movedWindowState, movedRange, { skipStayBehind: true })].conceptId, "270",
  "skipStayBehind rebases a moved window onto the first card that intersects it");
var behindAccepted = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1", activeConceptId: "268", newlyCompletedConceptIds: [], lastTaughtPage: 86,
}, {
  queue: movedWindowQueue, state: movedWindowState, textbookId: "TB", conversationId: "C1", loadedRange: movedRange,
});
assert.strictEqual(behindAccepted.ok, true, "a marker from the lagging cursor is repaired instead of rejected");
assert.strictEqual(behindAccepted.behindWindow, true, "the repair is marked as a behind-window acceptance");
assert.strictEqual(behindAccepted.repairedFrom, "268", "the acceptance names the cursor it repaired");
assert.strictEqual(behindAccepted.activeConceptId, "270", "the repair moves the cursor to the first card of the window");
assert.deepStrictEqual(behindAccepted.newlyCompletedConceptIds, [], "a repaired acceptance never completes a card");
assert.strictEqual(behindAccepted.lastTaughtPage, 86, "the repaired acceptance keeps the reported page");
var behindBadPage = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1", activeConceptId: "268", newlyCompletedConceptIds: [], lastTaughtPage: 90,
}, {
  queue: movedWindowQueue, state: movedWindowState, textbookId: "TB", conversationId: "C1", loadedRange: movedRange,
});
assert.strictEqual(behindBadPage.ok, false, "a lagging cursor with an out-of-window page is still rejected");
var behindWithCompletion = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1", activeConceptId: "269", newlyCompletedConceptIds: ["268"], lastTaughtPage: 86,
}, {
  queue: movedWindowQueue, state: movedWindowState, textbookId: "TB", conversationId: "C1", loadedRange: movedRange,
});
assert.strictEqual(behindWithCompletion.ok, false, "a lagging cursor may not complete a card behind the window");
var farBehind = P.validateProgressMarker({
  textbookId: "TB", sourceConversationId: "C1", activeConceptId: "268", newlyCompletedConceptIds: [], lastTaughtPage: 86,
}, {
  queue: movedWindowQueue, state: movedWindowState, textbookId: "TB", conversationId: "C1", loadedRange: { startPage: 88, endPage: 90 },
});
assert.strictEqual(farBehind.ok, false, "a cursor more than two pages behind is still rejected");
// Rejection telemetry (2026-11-25): a refused marker writes no progress state,
// so it must leave a durable row behind or the stall is invisible.
var rejDir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-progress-rejections-"));
var prevLogsDir = process.env.SOCRATOPIA_LOGS_DIR;
process.env.SOCRATOPIA_LOGS_DIR = rejDir;
var rejFile = P.logMarkerRejection({
  reason: "current_concept_outside_loaded_range",
  textbookId: "TB",
  conversationId: "C1",
  range: { startPage: 85, endPage: 87 },
  activeConceptId: "268",
  detail: { reportedPage: 83 },
});
assert.ok(rejFile && fs.existsSync(rejFile), "a rejected marker writes kb-progress-rejections.jsonl");
var rejRows = fs.readFileSync(rejFile, "utf-8").trim().split("\n").map(function (line) { return JSON.parse(line); });
assert.strictEqual(rejRows.length, 1, "one row per rejection");
assert.strictEqual(rejRows[0].reason, "current_concept_outside_loaded_range", "the row names the reason");
assert.strictEqual(rejRows[0].loadedRange, "85-87", "the row records the loaded window");
assert.strictEqual(rejRows[0].reportedPage, 83, "the row keeps the page the model claimed");
assert.strictEqual(rejRows[0].markerPresent, true, "a refused marker is recorded as present");
P.logMarkerRejection({ reason: "missing_marker", textbookId: "TB", conversationId: "C1", range: { startPage: 85, endPage: 87 } });
var rejRows2 = fs.readFileSync(rejFile, "utf-8").trim().split("\n").map(function (line) { return JSON.parse(line); });
assert.strictEqual(rejRows2.length, 2, "missing_marker is recorded too");
assert.strictEqual(rejRows2[1].markerPresent, false, "an absent marker is flagged as absent");
if (prevLogsDir === undefined) delete process.env.SOCRATOPIA_LOGS_DIR; else process.env.SOCRATOPIA_LOGS_DIR = prevLogsDir;

// Next-turn feedback (2026-11-25): a refused marker must reach the next prompt,
// otherwise the model repeats the same shape and the lesson stalls.
var fbDir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-feedback-"));
var fbPaths = { textbookDir: fbDir, textbookId: "TB", conversationId: "C1" };
P.rememberMarkerRejection(fbPaths, {
  ok: false,
  reason: "current_concept_outside_loaded_range",
  detail: { reportedPage: 83 },
}, { startPage: 85, endPage: 87 });
var fbState = JSON.parse(fs.readFileSync(path.join(fbDir, "progress_state.json"), "utf-8"));
assert.strictEqual(fbState.lastMarkerRejection.reason, "current_concept_outside_loaded_range", "the refusal is remembered");
assert.strictEqual(fbState.lastMarkerRejection.loadedRange, "85-87", "the refusal keeps the window");
assert.strictEqual(fbState.lastMarkerRejection.reportedPage, 83, "the refusal keeps the page the model claimed");
assert.ok(P.recentMarkerRejection(fbState, "C1"), "a refusal from this conversation reaches the prompt");
assert.strictEqual(P.recentMarkerRejection(fbState, "C2"), null, "a refusal from another conversation does not");
var legacyText = P.markerDirective({
  progressMode: "kb", textbookId: "TB", conversationId: "C1",
  activeConceptId: "a", visibleConceptIds: ["a"],
  lastRejection: fbState.lastMarkerRejection,
});
assert.ok(/previous turn's progress line was refused/.test(legacyText), "the legacy directive names the refusal");
assert.ok(legacyText.indexOf("current_concept_outside_loaded_range") >= 0, "the legacy directive carries the reason");
process.env.SOCRATOPIA_TURN_STATE_V3 = "1";
var v3Text = P.markerDirective({
  progressMode: "kb", textbookId: "TB", conversationId: "C1",
  activeConceptId: "a", visibleConceptIds: ["a"],
  lastRejection: fbState.lastMarkerRejection,
});
delete process.env.SOCRATOPIA_TURN_STATE_V3;
assert.ok(/上一轮的进度行被拒/.test(v3Text), "the v3 directive names the refusal in Chinese");
assert.ok(v3Text.indexOf("current_concept_outside_loaded_range") >= 0, "the v3 directive carries the reason");
// 2026-12-01（KUaa）：拒签话术曾外泄给学员（「格式没对上，被系统退回了」），
// 两个分支都必须带封口令——只许重写，不许向学员提及任何内部机制。
assert.ok(legacyText.indexOf("Never mention this refusal") >= 0, "the legacy directive orders the model not to leak the refusal");
assert.ok(v3Text.indexOf("不要把进度行被拒") >= 0, "the v3 directive orders the model not to leak the refusal");
assert.strictEqual(P.markerDirective({
  progressMode: "kb", textbookId: "TB", conversationId: "C1",
  activeConceptId: "a", visibleConceptIds: ["a"],
}).indexOf("refused"), -1, "a clean turn gets no refusal line");
P.clearMarkerRejection(fbPaths);
var fbCleared = JSON.parse(fs.readFileSync(path.join(fbDir, "progress_state.json"), "utf-8"));
assert.strictEqual(fbCleared.lastMarkerRejection, null, "an accepted marker clears the refusal");
assert.strictEqual(P.recentMarkerRejection(fbCleared, "C1"), null, "a cleared refusal does not reach the prompt");

// —— 2026-11-30 回讲事故加固（方案见 docs/reviews/2026-11-30-推进链路加固方案.html）——

// R0-2 服务器推导 marker：模型忘写标记时，从回复引用的页码推导一份只记页的
// 保守 marker，照常过 validate 的全部校验（越界 / 回退都会被拒）。
var fort = fs.mkdtempSync(path.join(os.tmpdir(), "kb-progress-hardening-"));
var fortKb = path.join(fort, "knowledge_base");
fs.mkdirSync(path.join(fortKb, "cards"), { recursive: true });
var fortCards = [
  { concept_id: "c1", title: "One", source_pages: [10, 11] },
  { concept_id: "c2", title: "闭包", source_pages: [11, 12], qa_pairs: [{ q: "闭包为什么能记住外层变量？", a: "闭包 closure 把函数和其词法作用域 lexical_scope 绑在一起，内层函数因此记住 outer_variable。" }] },
  { concept_id: "c3", title: "Three", source_pages: [12, 13] },
  { concept_id: "c4", title: "Four", source_pages: [13, 14] },
];
fs.writeFileSync(path.join(fortKb, "index.json"), JSON.stringify({ cards: fortCards.map(function (c) { return { concept_id: c.concept_id, title: c.title, source_pages: c.source_pages }; }) }));
fortCards.forEach(function (card) { fs.writeFileSync(path.join(fortKb, "cards", card.concept_id + ".json"), JSON.stringify(card)); });
fs.writeFileSync(path.join(fortKb, "teaching_map.json"), JSON.stringify({ segments: [{ sequence: [{ card_ids: ["c1", "c2", "c3", "c4"] }] }] }));
fs.writeFileSync(path.join(fortKb, "build_status.json"), JSON.stringify({ state: "done", activationEligible: true }));

var derived = P._deriveMarkerFromReplyForTest("先回顾第 9 页，再讲第 11 页和 p. 12，不要翻第 99 页", {
  state: { activeConceptId: "c2", nextConceptId: "c3" },
  textbookId: "TB", conversationId: "CD0", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(derived.lastTaughtPage, 12, "derived marker takes the max cited page inside the window");
assert.strictEqual(derived.activeConceptId, "c2", "derived marker keeps the recorded active concept");
assert.deepStrictEqual(derived.newlyCompletedConceptIds, [], "derived marker never completes a concept");
assert.strictEqual(P._deriveMarkerFromReplyForTest("没有引用任何页码", {
  state: {}, textbookId: "TB", conversationId: "CD0", loadedRange: { startPage: 10, endPage: 14 },
}), null, "a reply with no in-window page citation derives nothing");
assert.strictEqual(P._deriveMarkerFromReplyForTest("第 99 页", {
  state: {}, textbookId: "TB", conversationId: "CD0", loadedRange: { startPage: 10, endPage: 14 },
}), null, "citations outside the window derive nothing");
// 2026-12-01（KUaa）：导师实际页码写法多为裸写法（「41 页」「教材 44 页」「到 44 页」，
// 不带「第」字），旧正则漏检导致整轮 missing_marker。裸写法必须能推导。
var derivedBare = P._deriveMarkerFromReplyForTest("到 13 页，教材 12 页也讲完了", {
  state: { activeConceptId: "c2", nextConceptId: "c3" },
  textbookId: "TB", conversationId: "CD0", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(derivedBare.lastTaughtPage, 13, "bare page citations (no 第) are picked up, max wins");
assert.strictEqual(P._deriveMarkerFromReplyForTest("第 12 页和 13 页混写", {
  state: {}, textbookId: "TB", conversationId: "CD0", loadedRange: { startPage: 10, endPage: 14 },
}).lastTaughtPage, 13, "mixed 第 N 页 / bare N 页 citations both count");
assert.strictEqual(P._deriveMarkerFromReplyForTest("教材 99 页超窗", {
  state: {}, textbookId: "TB", conversationId: "CD0", loadedRange: { startPage: 10, endPage: 14 },
}), null, "a bare citation outside the window still derives nothing");

R.writeState(fort, { textbookId: "TB", sourceConversationId: "CD1", activeConceptId: "c2", lastTaughtPage: 11, currentPage: 11, loadedCursor: { startPage: 10, endPage: 14 } });
var derivedCommit = P.commitAssistantProgress(fort, {
  responseText: "我们把第 12 页的例子讲完了，没写标记。",
  textbookId: "TB", conversationId: "CD1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(derivedCommit.ok, true, "a markerless reply that cites an in-window page still commits");
assert.strictEqual(derivedCommit.derivedMarker, true, "the commit is labelled as server-derived");
assert.strictEqual(R.readState(fort).lastTaughtPage, 12, "the derived page is recorded");
assert.deepStrictEqual(R.readState(fort).completedConceptIds || [], [], "a derived marker completes no concept");
var derivedRegress = P.commitAssistantProgress(fort, {
  responseText: "再讲一遍第 11 页。",
  textbookId: "TB", conversationId: "CD1", loadedRange: { startPage: 10, endPage: 14 },
});
assert.strictEqual(derivedRegress.ok, false, "a re-taught page derives nothing");
assert.strictEqual(derivedRegress.reason, "missing_marker", "a derived marker never walks the page backwards — it is not derived at all");
assert.strictEqual(R.readState(fort).lastTaughtPage, 12, "the recorded page does not move on a re-teach turn");
process.env.SOCRATOPIA_DERIVED_MARKER = "0";
var derivedOff = P.commitAssistantProgress(fort, {
  responseText: "我们把第 13 页讲完了。",
  textbookId: "TB", conversationId: "CD1", loadedRange: { startPage: 10, endPage: 14 },
});
delete process.env.SOCRATOPIA_DERIVED_MARKER;
assert.strictEqual(derivedOff.reason, "missing_marker", "SOCRATOPIA_DERIVED_MARKER=0 restores the missing-marker rejection");

// R1-1 观察式记账（关键词通道）：收尾问句没点名概念，但学员回话命中当前概念卡
// 自测题答案的要点（两个独立关键词证据），也算一次概念检查。
assert.strictEqual(P._answerMatchesCardForTest("closure 会让 outer_variable 一直被记住", fortCards[1]), true, "two identifier hits count as answering the card");
assert.strictEqual(P._answerMatchesCardForTest("闭包是函数加上词法作用域", fortCards[1]), true, "two CJK trigram hits count too");
assert.strictEqual(P._answerMatchesCardForTest("我觉得模块导入有几种写法，想再确认一下", fortCards[1]), false, "an unrelated substantive answer does not match");
assert.strictEqual(P._answerMatchesCardForTest("嗯", fortCards[1]), false, "a non-substantive reply never matches");
R.writeState(fort, { activeConceptId: "c2", activeConceptCheckId: "c2", activeConceptCheckCount: 0 });
var hitState = P.recordConceptCheck(fort, {
  expectedConceptId: "c2",
  responseText: "这一页还讲了垃圾回收。",
  userText: "closure 会让 outer_variable 一直被记住",
  cardId: "c2", conceptTitle: "闭包",
});
assert.strictEqual(hitState.activeConceptCheckCount, 1, "a keyword-matching answer counts as a concept check without the closing question");
var missState = P.recordConceptCheck(fort, {
  expectedConceptId: "c2",
  responseText: "这一页还讲了垃圾回收。",
  userText: "我觉得模块导入有几种写法，想再确认一下。",
  cardId: "c2", conceptTitle: "闭包",
});
assert.strictEqual(missState.activeConceptCheckCount, 1, "an unrelated answer does not move the counter");
process.env.SOCRATOPIA_ANSWER_CHANNEL = "0";
R.writeState(fort, { activeConceptCheckId: "c2", activeConceptCheckCount: 0 });
var channelOffState = P.recordConceptCheck(fort, {
  expectedConceptId: "c2",
  responseText: "这一页还讲了垃圾回收。",
  userText: "closure 会让 outer_variable 一直被记住",
  cardId: "c2", conceptTitle: "闭包",
});
delete process.env.SOCRATOPIA_ANSWER_CHANNEL;
assert.strictEqual(channelOffState.activeConceptCheckCount, 0, "SOCRATOPIA_ANSWER_CHANNEL=0 turns the keyword channel off");

// R1-3 drift 指标 + 看门狗：每轮一行 JSONL（纯观测）；连续 3 轮滞后/记账失败 ⇒
// warn 并给出对账命令；干净一轮清零。
var driftLogs = fs.mkdtempSync(path.join(os.tmpdir(), "kb-progress-drift-"));
var prevDriftLogs = process.env.SOCRATOPIA_LOGS_DIR;
process.env.SOCRATOPIA_LOGS_DIR = driftLogs;
R.writeState(fort, { activeConceptId: "c2", lastTaughtPage: 14, currentPage: 14 });
var driftContext = { paths: { textbookDir: fort, textbookId: "TB", conversationId: "CDRIFT1" }, body: { worldId: "W1" } };
var driftWarns = [];
var originalWarn = console.warn;
console.warn = function () { driftWarns.push(Array.prototype.slice.call(arguments).join(" ")); };
try {
  P._noteCursorDriftForTest(driftContext, { committed: { ok: true }, questionRail: true, derivedMarker: false });
  P._noteCursorDriftForTest(driftContext, { committed: { ok: true } });
  P._noteCursorDriftForTest(driftContext, { committed: { ok: true } });
} finally {
  console.warn = originalWarn;
}
var driftFile = path.join(driftLogs, "cursor-drift.jsonl");
assert.ok(fs.existsSync(driftFile), "drift rows are appended to cursor-drift.jsonl");
var driftRows = fs.readFileSync(driftFile, "utf-8").trim().split("\n").map(function (line) { return JSON.parse(line); });
assert.strictEqual(driftRows.length, 4, "three abnormal turns leave three rows plus one watchdog row");
assert.strictEqual(driftRows[0].drift, 3, "the row measures cursor vs taught page (14 - 11)");
assert.strictEqual(driftRows[0].laggingCard, true, "a cursor more than one page behind is flagged");
assert.strictEqual(driftRows[0].questionRail, true, "the row records whether the question rail fired");
assert.strictEqual(driftRows[3].type, "watchdog", "the third abnormal turn emits a watchdog row");
assert.ok(driftRows[3].command.indexOf("repair-concept-cursor.js") >= 0, "the watchdog names the repair tool");
assert.ok(driftWarns.some(function (line) { return line.indexOf("cursor-drift") >= 0 && line.indexOf("repair-concept-cursor.js") >= 0; }), "the third abnormal turn warns with the repair command");
R.writeState(fort, { lastTaughtPage: 12, currentPage: 12 });
P._noteCursorDriftForTest(driftContext, { committed: { ok: true } });
R.writeState(fort, { lastTaughtPage: 14, currentPage: 14 });
var driftWarns2 = [];
console.warn = function () { driftWarns2.push(Array.prototype.slice.call(arguments).join(" ")); };
try {
  P._noteCursorDriftForTest(driftContext, { committed: { ok: true } });
  P._noteCursorDriftForTest(driftContext, { committed: { ok: true } });
} finally {
  console.warn = originalWarn;
}
assert.strictEqual(driftWarns2.length, 0, "a clean turn resets the streak, so two abnormal turns stay silent");
if (prevDriftLogs === undefined) delete process.env.SOCRATOPIA_LOGS_DIR; else process.env.SOCRATOPIA_LOGS_DIR = prevDriftLogs;
fs.rmSync(fort, { recursive: true, force: true });
fs.rmSync(driftLogs, { recursive: true, force: true });

console.log("kb progress smoke: PASS");
