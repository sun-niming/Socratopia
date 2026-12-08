#!/usr/bin/env node
"use strict";

/**
 * Smoke test for the v3 progress path of lib/progress/kb-progress.js
 * (plan review G9 — the v3 path had no test at all).
 *
 * It exercises the two pure functions of the path, without a server:
 *  - the directive dispatch: a concept queue gets the TURN_STATE envelope, a
 *    textbook without cards keeps the legacy page marker;
 *  - the translation of a verdict into the fields the progress state knows:
 *    "hold" completes nothing, "advance" completes the reported card and
 *    moves the active card on.
 */

var assert = require("assert");
var KB = require("./kb-progress.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

// --- ① the directive dispatch -------------------------------------------------
process.env.SOCRATOPIA_TURN_STATE_V3 = "1";
var envelopeDirective = KB._markerDirectiveForTest({
  progressMode: "kb",
  visibleConceptIds: ["253_a"],
  activeConceptId: "253_a",
});
ok(/TURN_STATE/.test(envelopeDirective), "a concept queue is asked for the TURN_STATE envelope");
ok(/253_a/.test(envelopeDirective), "the envelope names the active concept");

var pageDirective = KB._markerDirectiveForTest({
  progressMode: "page_only",
  visibleConceptIds: [],
});
ok(!/TURN_STATE/.test(pageDirective), "a page-only textbook never gets the envelope instruction");

delete process.env.SOCRATOPIA_TURN_STATE_V3;
var legacyDirective = KB._markerDirectiveForTest({
  progressMode: "kb",
  visibleConceptIds: ["253_a"],
  activeConceptId: "253_a",
});
ok(!/TURN_STATE/.test(legacyDirective), "with the switch off the old marker instruction is used");
ok(/kbProgress/.test(legacyDirective), "the old instruction still asks for a kbProgress marker");

// --- ② the verdict translation ------------------------------------------------
var loaded = {
  mode: "kb",
  queue: [
    { cardId: "c1", conceptId: "253_a", title: "A", sourcePages: [79, 80] },
    { cardId: "c2", conceptId: "254_b", title: "B", sourcePages: [80, 81] },
  ],
};
var state = { activeConceptId: "253_a", lastTaughtPage: 79, completedConceptIds: [] };
var range = { startPage: 80, endPage: 81 };

var hold = KB._markerFromTurnStateForTest(
  { envelope: { concept: "253_a", verdict: "hold" }, degraded: false },
  loaded,
  { state: state, loadedRange: range }
);
ok(hold.activeConceptId === "253_a", "a hold keeps the active card");
ok(hold.newlyCompletedConceptIds.length === 0, "a hold completes nothing");

var advance = KB._markerFromTurnStateForTest(
  { envelope: { concept: "253_a", verdict: "advance" }, degraded: false },
  loaded,
  { state: state, loadedRange: range }
);
ok(advance.newlyCompletedConceptIds.length === 1 && advance.newlyCompletedConceptIds[0] === "253_a",
  "an advance completes the reported card");
ok(advance.activeConceptId === "254_b", "an advance moves the active card on");

// A hard failure is a hold by definition: the server never fakes an advance.
var degraded = KB._markerFromTurnStateForTest(
  { envelope: { concept: "253_a", verdict: "advance" }, degraded: true },
  loaded,
  { state: state, loadedRange: range }
);
ok(degraded.newlyCompletedConceptIds.length === 0, "a degraded turn completes nothing");
ok(degraded.activeConceptId === "253_a", "a degraded turn keeps the active card");

// The page comes from the card, never from the model.
ok(advance.lastTaughtPage === 80, "the taught page is derived from the card");

console.log("kb-progress turn-state smoke: PASS (" + checks + " checks)");
