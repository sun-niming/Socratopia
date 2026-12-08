#!/usr/bin/env node
"use strict";

/**
 * Smoke test for lib/classroom/features.js (plan R5.3 / review G9).
 *
 * The rollout switches decide what the classroom does.  Their defaults are part
 * of the contract: v3 off (the old marker keeps working), citation
 * normalization on, and — since the owner decision m01220 — the write-path and
 * stream-path rewrites on too, each with a `=0` kill switch.
 */

var assert = require("assert");
var F = require("./features.js");

var checks = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  checks++;
}

var defaults = F.resolve({});
ok(defaults.TURN_STATE_V3 === false, "v3 must default off");
ok(defaults.CITATION_NORMALIZE === true, "normalize defaults on (observe)");
ok(defaults.AGREEMENT_ON_TURN === false, "the agreement capture defaults off");
ok(defaults.REPAIR_REWRITE === true, "the write-path rewrite defaults on (m01220)");
ok(defaults.CITATION_LIVE_REWRITE === true, "the stream rewrite defaults on (m01220)");

ok(F.resolve({ SOCRATOPIA_TURN_STATE_V3: "1" }).TURN_STATE_V3 === true, "v3 can be switched on");
ok(F.resolve({ SOCRATOPIA_CITATION_NORMALIZE: "0" }).CITATION_NORMALIZE === false, "the normalization can be switched off");
ok(F.resolve({ SOCRATOPIA_AGREEMENT_ON_TURN: "1" }).AGREEMENT_ON_TURN === true, "the agreement capture can be switched on");
ok(F.resolve({ SOCRATOPIA_REPAIR_REWRITE: "0" }).REPAIR_REWRITE === false, "the write-path rewrite has a kill switch");
ok(F.resolve({ SOCRATOPIA_CITATION_LIVE_REWRITE: "0" }).CITATION_LIVE_REWRITE === false, "the stream rewrite has a kill switch");

ok(Object.keys(F.describe()).sort().join(",") === "AGREEMENT_ON_TURN,CITATION_LIVE_REWRITE,CITATION_NORMALIZE,REPAIR_REWRITE,TURN_STATE_V3",
  "exactly five switches are described");

// The switches are read live: a test (or an operator) can flip one without
// reloading the module.
process.env.SOCRATOPIA_TURN_STATE_V3 = "1";
ok(F.isEnabled("TURN_STATE_V3") === true, "the switch is read from the live environment");
delete process.env.SOCRATOPIA_TURN_STATE_V3;
ok(F.isEnabled("TURN_STATE_V3") === false, "the switch follows the environment back down");

process.env.SOCRATOPIA_CITATION_LIVE_REWRITE = "0";
ok(F.isEnabled("CITATION_LIVE_REWRITE") === false, "a kill switch set late still applies (live read)");
delete process.env.SOCRATOPIA_CITATION_LIVE_REWRITE;

console.log("features smoke: PASS (" + checks + " checks)");
