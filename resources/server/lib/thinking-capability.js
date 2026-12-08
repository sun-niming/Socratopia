"use strict";

// Which models accept a thinking/reasoning intent, and how the thinking
// intensity (思考强度) knob maps onto the wire.
//
// Three families:
//
//   toggle   -- deepseek / gpt-5.6. Thinking can be switched on and off.
//               on  -> { thinking: { type: "enabled" } }
//               off -> { thinking: { type: "disabled" } }
//
//   gemini   -- Google's Gemini 3 family over the OpenAI-compatible endpoint
//               (.../v1beta/openai). Wire facts verified live 2026-12-06
//               against gemini-3.8-flash:
//                 * a `{ thinking: {...} }` object is a hard HTTP 400
//                   ("Unknown name \"thinking\": Cannot find field"), so this
//                   family never sends one;
//                 * the switch and the intensity are the SAME field,
//                   `reasoning_effort`: "none" turns thinking off (measured
//                   total_tokens 42 at "none"/"low" vs 425 at "medium");
//                 * the accepted levels are low | medium | high — "xhigh" and
//                   "max" come back 400, so anything above "high" is clamped.
//
//   adaptive -- the minimax-m3 family. Adaptive thinking is mandatory:
//               { thinking: { type: "disabled" } } is rejected with HTTP 400
//               (2013) "requires adaptive thinking", and "enabled" is not a
//               valid spelling either (allowed: adaptive, disabled). So the
//               switch is expressed with the family's native
//               { thinking: { type: "adaptive" } }, and an intent to think
//               "off" simply omits the field -- the provider then decides.
//
// Intensity is a separate knob from the switch. "default" means the
// provider's own default, which on the wire means the `reasoning_effort`
// field is omitted entirely: MiniMax rejects the literal string "default"
// (allowed: low, medium, high, xhigh, max) and rejects "none" as well.
//
// The intensity comes from the environment variable SOCRATOPIA_REASONING_EFFORT:
//   low | medium | high | xhigh | max -> that exact value, for every model
//   default                          -> the provider's own default, for every model
//   unset / anything else             -> the per-family default below
//
// Per-family default (user-verified 2026-11-09 with live teaching sessions):
// the minimax-m3 family runs at "max" -- its adaptive thinking is always on,
// and "low" measurably wrecks MiniMax teaching quality, so the family is
// pinned to the top intensity. The toggle family (deepseek / gpt-5.6) runs
// at "low": measured 2026-10-17 (8/8 replies still question, 8/8 still carry
// formulas, output -44%) and re-confirmed by the owner on 2026-11-09 --
// "low" does not meaningfully hurt DeepSeek-Flash teaching quality.
//
// The gemini family (added 2026-12-06 at the owner's request) also runs at
// "low" by default: Gemini's OpenAI-compatible layer treats "low" as almost no
// hidden thinking (probe: total_tokens 42 at low/none vs 425 at medium for the
// same one-line answer), which is where the latency and the invisible output
// spend came from in the 2026-12-06 classroom benchmark. Classroom teaching
// quality at "low" has NOT been verified yet — pin SOCRATOPIA_REASONING_EFFORT=
// medium to restore the provider default, or =high for hard explanation turns.

var TOGGLE_MODELS = /^(?:deepseek|gpt-5\.6)/i;
var ADAPTIVE_MODELS = /^minimax-m3/i;
var GEMINI_MODELS = /^gemini-3(?:\.\d+)?/i;
var INTENSITIES = ["low", "medium", "high", "xhigh", "max"];

// The intensity each family falls back to when the environment pins none.
var FAMILY_INTENSITY = {
  toggle: "low",       // deepseek / gpt-5.6 -> low (owner-verified 2026-11-09: quality holds)
  adaptive: "max",     // minimax-m3         -> max (owner-verified 2026-11-09: low wrecks quality)
  gemini: "low"        // gemini-3           -> low (added 2026-12-06: medium thinking is the latency/cost tail)
};

function modelName(model) {
  return String(model == null ? "" : model);
}

// Does this model take a thinking/reasoning intent at all?
function supportsThinking(model) {
  var name = modelName(model);
  return TOGGLE_MODELS.test(name) || ADAPTIVE_MODELS.test(name) || GEMINI_MODELS.test(name);
}

// Gemini's ceiling is "high": "xhigh" and "max" are HTTP 400 on the family.
function clampIntensity(model, intensity) {
  if (!GEMINI_MODELS.test(modelName(model))) return intensity;
  if (intensity === "xhigh" || intensity === "max") return "high";
  return intensity;
}

// Can thinking be switched OFF for this model? The adaptive family cannot:
// sending "disabled" is a hard 400, so "off" means "say nothing".
// Gemini refuses the `thinking` object but accepts reasoning_effort "none".
function canDisableThinking(model) {
  var name = modelName(model);
  return TOGGLE_MODELS.test(name) || GEMINI_MODELS.test(name);
}

// The family's own intensity, used when the environment does not pin one.
function familyIntensity(model) {
  var name = modelName(model);
  if (ADAPTIVE_MODELS.test(name)) return FAMILY_INTENSITY.adaptive;
  if (TOGGLE_MODELS.test(name)) return FAMILY_INTENSITY.toggle;
  if (GEMINI_MODELS.test(name)) return FAMILY_INTENSITY.gemini;
  return "default";
}

// "default" | "low" | "medium" | "high" | "xhigh" | "max"
function resolveIntensity(model) {
  var raw = String(process.env["SOCRATOPIA_REASONING_EFFORT"] || "").trim().toLowerCase();
  if (INTENSITIES.indexOf(raw) >= 0) return raw;
  if (raw === "default") return "default";
  return familyIntensity(model);
}

// The `thinking` field for one request. Returns {} when the intent cannot be
// expressed for this model (unrelated models, or an adaptive model asked to
// stop thinking).
function thinkingPayload(model, thinkingOn) {
  var name = modelName(model);
  if (!supportsThinking(name)) return {};
  // Gemini has no `thinking` object — its switch rides in reasoning_effort
  // ("none" = off). Returning the wire fields from here is what makes the
  // streaming chat builder (which spreads this object) send them without a
  // bundle edit; effortPayload returns the same object for callers that
  // spread both.
  if (GEMINI_MODELS.test(name)) {
    return effortPayload(name, thinkingOn);
  }
  if (!canDisableThinking(name)) {
    return thinkingOn ? { thinking: { type: "adaptive" } } : {};
  }
  return { thinking: { type: thinkingOn ? "enabled" : "disabled" } };
}

// The `reasoning_effort` field for one request. "default" intensity sends no
// field at all, so the provider keeps its own default strength.
function effortPayload(model, thinkingOn) {
  var name = modelName(model);
  if (!supportsThinking(name)) return {};
  if (GEMINI_MODELS.test(name)) {
    if (!thinkingOn) return { reasoning_effort: "none" };
    var geminiIntensity = resolveIntensity(name);
    if (geminiIntensity === "default") return {};
    return { reasoning_effort: clampIntensity(name, geminiIntensity) };
  }
  if (!thinkingOn) return {};
  var intensity = resolveIntensity(model);
  if (intensity === "default") return {};
  return { reasoning_effort: intensity };
}

// --- Auxiliary (non-teaching) lanes ---------------------------------------
//
// summary / kb-distill / end-class want a bounded answer inside max_tokens,
// not a long chain of thought. The adaptive family cannot switch thinking off,
// so "thinking: false" on those lanes sends no `thinking` field at all and the
// provider thinks at its own default strength: the output budget is then
// spent on reasoning_content and the answer comes back empty.
//
// Measured 2026-11 on MiniMax-M3.1-Flash: 19 empty summary responses
// (`[callLLM-DIAG] non-OK or empty response`, finish_reason=length, only
// reasoning_content; concept-summary quality 0.1076 vs 0.65-0.84 in the
// DeepSeek era) and two failed KB distils (reasoning length 49690 / 47569,
// then "Unterminated string in JSON at position 10170"). The toggle family
// never hit this: deepseek disables thinking on these lanes already.
//
// The fix is an intensity cap, gated twice so nothing else moves:
//   * only the adaptive family is touched -- deepseek / gpt-5.6 keep a
//     byte-identical payload;
//   * only the auxiliary purposes are touched -- the teaching lane
//     ("chat-stream", "groupchat-stream") is not in the list.
var AUXILIARY_PURPOSES = ["summary", "kb-distill", "end-class"];
var AUXILIARY_INTENSITY = "low";
var AUXILIARY_INTENSITY_ENV = "SOCRATOPIA_AUX_REASONING_EFFORT";

function isAuxiliaryPurpose(purpose) {
  return AUXILIARY_PURPOSES.indexOf(String(purpose == null ? "" : purpose).toLowerCase()) >= 0;
}

// The cap used on auxiliary lanes. Overridable without a code change.
function auxiliaryIntensity() {
  var raw = String(process.env[AUXILIARY_INTENSITY_ENV] || "").trim().toLowerCase();
  if (INTENSITIES.indexOf(raw) >= 0) return raw;
  return AUXILIARY_INTENSITY;
}

// Extra request fields for an auxiliary lane. Returns {} for every model
// outside the adaptive family and for every purpose outside the auxiliary
// list, so the deepseek / gpt-5.6 payload and the teaching payload stay
// byte-identical to before.
function auxiliaryLaneOptions(model, purpose) {
  var name = modelName(model);
  // Gemini takes the same cap through its one and only thinking field; no
  // `thinking` object, which the provider rejects outright.
  if (GEMINI_MODELS.test(name)) {
    if (!isAuxiliaryPurpose(purpose)) return {};
    return { reasoning_effort: clampIntensity(name, auxiliaryIntensity()) };
  }
  if (!ADAPTIVE_MODELS.test(name)) return {};
  if (!isAuxiliaryPurpose(purpose)) return {};
  // "adaptive" is the only thinking spelling the family accepts; the
  // intensity cap is what actually keeps the answer inside max_tokens.
  return { thinking: { type: "adaptive" }, reasoning_effort: auxiliaryIntensity() };
}

// Models that safely accept OpenAI prompt_cache_key / prompt_cache_retention.
// Non-OpenAI providers (DeepSeek, Gemini native, MiniMax) reject unknown top-level
// fields with HTTP 400 or silently ignore them, so keep this allow-listed to the
// OpenAI GPT-4.1 / GPT-4o / GPT-5 family unless explicitly opted in.
var PROMPT_CACHE_MODELS = /^gpt-(?:4\.1|4o|5(?:\.\d+)?)/i;

function supportsPromptCache(model) {
  var name = modelName(model);
  if (!name) return false;
  if (String(process.env["SOCRATOPIA_PROMPT_CACHE_ALL"] || "").trim() === "1") return true;
  return PROMPT_CACHE_MODELS.test(name);
}

function promptCachePayload(model, purpose) {
  var name = modelName(model);
  if (!supportsPromptCache(name)) return {};
  return {
    prompt_cache_key: ("socratopia:" + (purpose || "general") + ":" + name)
      .toLowerCase()
      .replace(/[^a-z0-9_.:-]/g, "-")
      .slice(0, 64),
    prompt_cache_retention: "24h",
  };
}

module.exports = {
  supportsPromptCache: supportsPromptCache,
  promptCachePayload: promptCachePayload,
  supportsThinking: supportsThinking,
  canDisableThinking: canDisableThinking,
  resolveIntensity: resolveIntensity,
  clampIntensity: clampIntensity,
  thinkingPayload: thinkingPayload,
  effortPayload: effortPayload,
  isAuxiliaryPurpose: isAuxiliaryPurpose,
  auxiliaryIntensity: auxiliaryIntensity,
  auxiliaryLaneOptions: auxiliaryLaneOptions,
  AUXILIARY_PURPOSES: AUXILIARY_PURPOSES,
};
