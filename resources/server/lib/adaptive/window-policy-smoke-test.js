#!/usr/bin/env node
"use strict";

/**
 * Smoke test for lib/adaptive/window-policy.js (plan review G9).
 *
 * The window widths used to be written down three times (server.js, l2-window.js,
 * kb-progress.js), each with its own env fallback.  The policy module is now the
 * single source, so its contract is worth pinning:
 *  - the defaults are the ones the classroom prompt promises;
 *  - "teachable cards" can never reach the window size (the current card takes
 *    one slot);
 *  - an impossible configuration is reported instead of silently accepted.
 */

var assert = require("assert");
var Policy = require("./window-policy.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

// --- the defaults -------------------------------------------------------------
var defaults = Policy.resolve({});
ok(defaults.visibleQueue === 6, "the visible queue defaults to 6 cards");
ok(defaults.windowCards === 3, "one turn window holds 3 cards");
ok(defaults.teachableCards === 2, "the current card plus 2 neighbours are teachable");
ok(defaults.l1Cards === 18, "the L1 buffer holds visibleQueue * 3 cards");

// --- env overrides ------------------------------------------------------------
var tight = Policy.resolve({
  SOCRATOPIA_KB_WINDOW_CARDS: "2",
  SOCRATOPIA_KB_TEACHABLE_CARDS: "5",
});
ok(tight.windowCards === 2, "the window size follows the env");
ok(tight.teachableCards <= tight.windowCards - 1, "teachable must stay one below the window");

var wider = Policy.resolve({ SOCRATOPIA_KB_VISIBLE_QUEUE: "8", SOCRATOPIA_KB_L1_CARDS: "40" });
ok(wider.visibleQueue === 8, "the visible queue follows the env");
ok(wider.l1Cards === 40, "the L1 buffer follows the env");

// --- a broken configuration is reported --------------------------------------
var bad = Policy.validate({ visibleQueue: 4, windowCards: 1, l1Cards: 2 });
ok(bad.ok === false, "a one-card window is not a valid configuration");
ok(bad.issues.indexOf("window_below_two_cards") >= 0, "the too-small window is named");
ok(bad.issues.indexOf("l1_below_visible_queue") >= 0, "the too-small L1 buffer is named");

var good = Policy.validate({ visibleQueue: 6, windowCards: 3, l1Cards: 18 });
ok(good.ok === true, "the classroom default validates");
ok(good.teachable === 2, "a three-card window teaches two neighbour cards");

console.log("window-policy smoke: PASS (" + checks + " checks)");
