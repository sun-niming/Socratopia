"use strict";

/**
 * Feature switches of the classroom communication layer (plan R5.3).
 *
 * Each switch is a plain environment variable so a rollout can be reversed
 * without a new build.  The citation switches are ON by default (owner
 * decision, m01220: "存盘 + 展示" both normalise) and each one has a `=0`
 * kill switch.
 *
 *   SOCRATOPIA_TURN_STATE_V3=1     the two-field TURN_STATE envelope replaces
 *                                   the six-field English kbProgress marker
 *   SOCRATOPIA_CITATION_NORMALIZE  canonical citation shape in the validator
 *                                   (default: on; =0 switches the check off)
 *   SOCRATOPIA_REPAIR_REWRITE      canonical citation shape on the WRITE path
 *                                   (default: on; =0 keeps the raw shape on disk)
 *   SOCRATOPIA_CITATION_LIVE_REWRITE
 *                                  canonical citation shape on the STREAM path
 *                                   (default: on; =0 streams the raw shape)
 *   SOCRATOPIA_AGREEMENT_ON_TURN=1 the learner's own conventions are stored the
 *                                   moment they are spoken (default: off)
 *
 * While TURN_STATE_V3 is off the classroom keeps the old marker and the guard
 * only observes ("shadow mode"): it measures what it would have reported and
 * writes it to logs/turn-verdict.jsonl, but it never changes a reply and
 * never changes the teaching state.
 */

function resolve(env) {
  env = env || {};
  return {
    TURN_STATE_V3: env.SOCRATOPIA_TURN_STATE_V3 === "1",
    CITATION_NORMALIZE: env.SOCRATOPIA_CITATION_NORMALIZE !== "0",
    AGREEMENT_ON_TURN: env.SOCRATOPIA_AGREEMENT_ON_TURN === "1",
    // Both rewrite paths are ON by default again (plan §8.3): the block-level
    // normaliser (W2) and the block-buffering stream rewriter (W3) are in
    // place, the 2026-11-21T04:01Z damage was repaired (W1) and the history
    // was re-migrated with the block parser (W4).  `=0` is the kill switch.
    REPAIR_REWRITE: env.SOCRATOPIA_REPAIR_REWRITE !== "0",
    CITATION_LIVE_REWRITE: env.SOCRATOPIA_CITATION_LIVE_REWRITE !== "0"
  };
}

// The snapshot taken when this module was loaded.  Kept for callers that want
// the state of the process at boot; the switches themselves are read live
// (see isEnabled) so a test — or an operator flipping a switch before a
// request — sees the current environment instead of the boot snapshot.
var FEATURES = resolve(process.env);

// Reads the switches from the current environment on every call.
function current() {
  return resolve(process.env);
}

function isEnabled(name) {
  return !!current()[name];
}

function describe() {
  return current();
}

module.exports = {
  FEATURES: FEATURES,
  resolve: resolve,
  isEnabled: isEnabled,
  describe: describe
};
