"use strict";

/**
 * Teaching reply length budget.
 *
 * Why this exists (see outputs/classroom-error-audit-2026-11-12.md):
 * the MiniMax-M3 (adaptive-thinking) family answers classroom turns ~3.8x
 * longer than DeepSeek-Flash (mean 2585 vs 689 chars, 94% of turns over 1200
 * chars, 77% of turns carrying two or more questions, 5.1 textbook quotes per
 * turn). The classroom rules file never states a reply budget, so the length
 * is purely the model's own choice.
 *
 * Design constraints:
 *  - Only the ADAPTIVE family (`/^minimax-m3/i`) is gated. DeepSeek / GPT-5.6
 *    (toggle family) must keep a byte-identical prompt.
 *  - Prompt guidance only. We deliberately do NOT set max_tokens on the
 *    teaching lane: with MiniMax adaptive thinking the reasoning tokens share
 *    the output budget, so a tight max_tokens returns an EMPTY answer
 *    (observed 19 times in the November logs, finish_reason=length).
 *  - The text is model-agnostic inside the adaptive family but the gate is not.
 */

var ADAPTIVE_MODELS = /^minimax-m3/i;
var DEFAULT_MAX_CHARS = 600;
var MAX_CHARS_ENV = "SOCRATOPIA_TEACHING_MAX_CHARS";
var MAX_QUESTIONS = 1;
var MAX_QUOTES = 1;

// The invisible backstop (2026-11-17, WP-N1 of
// outputs/课堂回复体验修复方案-2026-11-17.md).
//
// The visible clamp was retired: the learner saw "…（回复过长，已截断）" in the
// middle of a teaching reply. The reply is now never cut in front of the
// learner. What is left is a high-threshold guard on the COPY of the reply the
// teaching state machine works with — invisible by construction (no label, no
// marker, the streamed text and the stored chat message are untouched).
//
// 1500 chars of teacher prose is far above a normal classroom reply: the
// 2026-11-17 field run measured 0/318/403/187 chars of prose in four turns.
// Keep this number in sync with ReplySanitizer.CLAMP_BACKSTOP_CHARS — the
// smoke test pins both together.
var BACKSTOP_CHARS = 1500;
var BACKSTOP_ENV = "SOCRATOPIA_TEACHING_BACKSTOP_CHARS";

// The hard clamp lives in the reply sanitizer; this module is the single
// place that decides whether a model is gated at all.
var ReplySanitizer = require("./reply-sanitizer");
// The backstop telemetry (WP-N4): one JSONL line per firing, so the trigger
// rate can be watched after the release. It never throws.
var BackstopTelemetry = require("./reply-backstop-telemetry");

function modelName(model) {
  return String(model == null ? "" : model);
}

function isBudgetModel(model) {
  return ADAPTIVE_MODELS.test(modelName(model));
}

function resolveMaxChars() {
  var raw = String(process.env[MAX_CHARS_ENV] || "").trim();
  if (!raw) return DEFAULT_MAX_CHARS;
  var n = parseInt(raw, 10);
  if (!isFinite(n) || n <= 0) return DEFAULT_MAX_CHARS;
  return n;
}

/** The invisible backstop threshold (env override, 1500 by default). */
function resolveBackstopChars() {
  var raw = String(process.env[BACKSTOP_ENV] || "").trim();
  if (!raw) return BACKSTOP_CHARS;
  var n = parseInt(raw, 10);
  if (!isFinite(n) || n <= 0) return BACKSTOP_CHARS;
  return n;
}

/**
 * Returns { text, maxChars } for models that should be kept short, or
 * { text: "", maxChars: 0 } for every other model (callers must then leave
 * the prompt untouched).
 */
function guidanceFor(model) {
  if (!isBudgetModel(model)) return { text: "", maxChars: 0 };
  var maxChars = resolveMaxChars();
  var text = [
    "【回复预算】",
    "1. 正文目标 400 字、上限 " + maxChars + " 字：先列要点再压缩（先想清楚这一轮要讲哪几点，再写成短段），不要边讲边发散；",
    "2. 一轮只讲一个知识点，最多提 " + MAX_QUESTIONS + " 个问题；不要先给答案再问。",
    "3. 引教材最多摘 " + MAX_QUOTES + " 句，并给译文与页码；不要整段复制原文。",
    "4. 全文最多出现 1 处破折号；不要输出远程图片链接。",
    "5. 不要罗列成串的要点清单；一次只推进一条主线。",
    "6. 发现自己前面讲错时，先明确纠正再继续；不要让错误结论被后续引用继承。",
    "7. 引用页码前先确认那句话确实在这一页；不确定就说不确定，不要编页码。",
    "8. 引用教材原文必须逐字照抄那一句：不要合并、改写、补全或润色列表，不要把同一段话重新组织成「标题 + 清单」；教材里没有的句子一律不写。",
  ].join("\n");
  return { text: text, maxChars: maxChars };
}

/**
 * The hard output clamp for the adaptive family (WP3 of
 * outputs/课堂修复收尾执行方案-2026-11-16.md).
 *
 * The prompt block above is guidance; this is the guarantee. Every other
 * model returns the text unchanged, so the DeepSeek / GPT-5.6 request and
 * response path stays byte-identical.
 *
 * `clampCutForModel` is the streaming cut index: it only ever moves forward,
 * so the chat route can emit the prefix while the model is still writing and
 * the remainder afterwards. `clampForModel` is the final text.
 */
function clampCutForModel(model, text, maxChars) {
  var s = typeof text === "string" ? text : "";
  if (!isBudgetModel(model)) return s.length;
  return ReplySanitizer.clampCutIndex(s, {
    maxChars: maxChars > 0 ? maxChars : resolveMaxChars(),
  });
}

function clampForModel(model, text, options) {
  var s = typeof text === "string" ? text : text;
  if (!isBudgetModel(model)) {
    return {
      text: s,
      changed: false,
      cut: typeof s === "string" ? s.length : 0,
      kept: s,
      tail: "",
      reasons: [],
    };
  }
  var opts = {};
  var given = options || {};
  for (var k in given) {
    if (Object.prototype.hasOwnProperty.call(given, k)) opts[k] = given[k];
  }
  if (!(opts.maxChars > 0)) opts.maxChars = resolveMaxChars();
  return ReplySanitizer.clampToBudget(s, opts);
}

/**
 * The invisible backstop for the adaptive family (WP-N1).
 *
 * Returns { text, changed, fired, counted, kept, cut, tail }.
 *  - a model outside the adaptive family returns its text byte-identical;
 *  - a reply inside the threshold is returned byte-identical;
 *  - a reply over the threshold is shortened on a paragraph boundary, keeps
 *    its closing question as the last visible sentence and carries NO label.
 *
 * The chat route uses this for the teaching-state copy only. The streamed text
 * and the stored chat message always carry the full reply.
 */
function backstopForModel(model, text, options) {
  var s = typeof text === "string" ? text : "";
  if (!isBudgetModel(model)) {
    return {
      text: s,
      changed: false,
      fired: false,
      counted: 0,
      kept: s,
      cut: s.length,
      tail: "",
    };
  }
  var opts = {};
  var given = options || {};
  for (var k in given) {
    if (Object.prototype.hasOwnProperty.call(given, k)) opts[k] = given[k];
  }
  if (!(opts.maxChars > 0)) opts.maxChars = resolveBackstopChars();
  return ReplySanitizer.clampInvisible(s, opts);
}

/**
 * Records one backstop firing in the JSONL telemetry log.
 *
 * The chat route calls this whenever the backstop shortened a reply. The
 * fields are the ones the plan asks for: time, conversation, prose chars,
 * kept chars and whether the reply carried a figure.
 *
 * Returns the log file path, or null when the line could not be written.
 */
function logBackstopFire(entry) {
  return BackstopTelemetry.logBackstopFire(entry);
}

module.exports = {
  ADAPTIVE_MODELS: ADAPTIVE_MODELS,
  DEFAULT_MAX_CHARS: DEFAULT_MAX_CHARS,
  MAX_CHARS_ENV: MAX_CHARS_ENV,
  MAX_QUESTIONS: MAX_QUESTIONS,
  MAX_QUOTES: MAX_QUOTES,
  BACKSTOP_CHARS: BACKSTOP_CHARS,
  BACKSTOP_ENV: BACKSTOP_ENV,
  backstopForModel: backstopForModel,
  clampCutForModel: clampCutForModel,
  clampForModel: clampForModel,
  isBudgetModel: isBudgetModel,
  logBackstopFire: logBackstopFire,
  resolveMaxChars: resolveMaxChars,
  resolveBackstopChars: resolveBackstopChars,
  guidanceFor: guidanceFor,
};
