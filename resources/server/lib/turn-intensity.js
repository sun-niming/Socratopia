"use strict";

// Per-turn thinking-intensity scorer — SHADOW MODE (2026-11-09).
//
// Decides what reasoning effort THIS chat turn would get, but changes nothing:
// the chat route only logs the verdict ([turn-intensity] ... applied=no).
// The payload keeps following lib/thinking-capability.js family defaults until
// shadow data answers two questions: how often would we escalate (must stay
// rare, < ~15% of turns, or the cost win is eaten), and do escalations look
// right when sampled by hand.
//
// Design rules (agreed 2026-11-09):
//   * free signals only — never spend an extra LLM call to classify a turn;
//   * per-family floor/ceiling: escalation moves from the family floor to the
//     family ceiling, so MiniMax never drops to "low" (owner-verified: low
//     wrecks MiniMax teaching quality);
//   * hysteresis: once escalated, stay at the ceiling for HYSTERESIS_TURNS
//     more turns — a proof or a debug session spans several turns, and
//     sawtoothing between intensities makes the tutor's voice fluctuate;
//   * soft landing: one more turn one step below the ceiling after the
//     escalated streak, instead of dropping straight back to the floor;
//   * the operator's env pin (SOCRATOPIA_REASONING_EFFORT) always outranks
//     this scorer — enforcement must keep that precedence.
//
// Signal v1 uses only the learner's current message text. The stronger
// "stuck" signal (same reading window for N turns) needs a reading-state
// getter that the auto-advance runtime does not expose yet — wiring it is
// the v2 TODO below.

var INTENSITIES = ["low", "medium", "high", "xhigh", "max"];

// Floors double as the family defaults from lib/thinking-capability.js.
var FAMILY = {
  toggle: { floor: "low", ceiling: "high" },     // deepseek / gpt-5.6
  adaptive: { floor: "medium", ceiling: "max" }  // minimax-m3
};

var HYSTERESIS_TURNS = 2;
var MAX_TRACKED_CONVERSATIONS = 500;

// conversationId -> { hot: <ceiling turns left>, cool: <soft-landing turns left> }
var STATE = new Map();

function familyOf(model) {
  var name = String(model == null ? "" : model);
  if (/^(?:deepseek|gpt-5\.6)/i.test(name)) return "toggle";
  if (/^minimax-m3/i.test(name)) return "adaptive";
  return "";
}

function stepIndex(level) {
  return INTENSITIES.indexOf(level);
}

function clampStep(index) {
  return INTENSITIES[Math.max(0, Math.min(INTENSITIES.length - 1, index))];
}

// Text triggers on the learner's current message. Cheap and honest: each
// reason is a named, countable string so the shadow log can be grouped by
// which trigger fires most.
function triggers(userText) {
  var reasons = [];
  var text = String(userText == null ? "" : userText);
  if (!text) return reasons;
  if (/```|\$\$|\\begin\{|Traceback|报错|错误码|Exception|Error:/i.test(text)) {
    reasons.push("code-or-formula");
  }
  if (/证明|推导|错在哪|看不懂|为什么|详细讲|一步步|step ?by ?step|derive|prove|explain why/i.test(text)) {
    reasons.push("hard-ask");
  }
  var questionMarks = (text.match(/[?？]/g) || []).length;
  var lineCount = text.split(/\r?\n/).length;
  // A pasted exercise sheet is long but not a deep-reasoning request: high
  // line density with no question at all must not escalate.
  var pasteLike = text.length > 800 && lineCount > 10 && questionMarks === 0;
  if (text.length > 500 && questionMarks > 0 && !pasteLike) reasons.push("long-question");
  return reasons;
}

function remember(convId, state) {
  if (!STATE.has(convId) && STATE.size >= MAX_TRACKED_CONVERSATIONS) {
    var oldest = STATE.keys().next();
    if (!oldest.done) STATE.delete(oldest.value);
  }
  STATE.set(convId, state);
}

// input: { conversationId, model, userText }
// output: { effort, reasons, triggered, family }
//   effort    — the intensity this turn WOULD run at ("default" = no opinion,
//               the model is outside both tracked families)
//   reasons   — why, as stable tokens joined with "+" in the shadow log
//   triggered — a fresh text trigger fired this turn (vs hysteresis/landing)
function scoreTurn(input) {
  input = input || {};
  var convId = String(input.conversationId || "");
  var family = familyOf(input.model);
  if (!family) return { effort: "default", reasons: ["untracked-model"], triggered: false, family: "" };
  var fam = FAMILY[family];

  var fired = triggers(input.userText);
  // TODO(shadow-v2): add the stall signal — same reading window for >=3 turns
  // means the floor intensity already failed to teach this point. Blocked on
  // the auto-advance runtime exposing a reading-state getter.
  var state = STATE.get(convId) || { hot: 0, cool: 0 };
  var effort;
  var reasons;
  if (fired.length) {
    effort = fam.ceiling;
    state.hot = HYSTERESIS_TURNS;
    state.cool = 1;
    reasons = fired;
  } else if (state.hot > 0) {
    effort = fam.ceiling;
    state.hot--;
    reasons = ["hysteresis"];
  } else if (state.cool > 0) {
    effort = clampStep(Math.max(stepIndex(fam.floor), stepIndex(fam.ceiling) - 1));
    state.cool--;
    reasons = ["soft-landing"];
  } else {
    effort = fam.floor;
    reasons = ["floor"];
  }
  remember(convId, state);
  return { effort: effort, reasons: reasons, triggered: fired.length > 0, family: family };
}

module.exports = {
  scoreTurn: scoreTurn,
  familyOf: familyOf,
  FAMILY: FAMILY,
  HYSTERESIS_TURNS: HYSTERESIS_TURNS
};
