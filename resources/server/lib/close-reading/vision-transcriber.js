"use strict";

var crypto = require("crypto");
var Normalizer = require("./text-normalizer.js");
var ResponsesCompat = require("../responses-api-compat.js");
var GeminiNativeCompat = require("../gemini-native-compat.js");
var ThinkingCapability = require("../thinking-capability.js");

var TRANSCRIPTION_PROMPT = [
  "Transcribe this PDF page verbatim. Do not summarize or explain.",
  "Preserve the original language, paragraph boundaries, code indentation, identifiers, commands, operators, formulas and punctuation.",
  "Do not translate code, variable names, commands or comments.",
  "For an unreadable character, write [无法识别] instead of guessing.",
  "Return only the transcription.",
].join("\n");

async function postJSON(baseUrl, apiKey, payload, options) {
  options = options || {};
  var cacheModel = String(payload && payload.model || "");
  var thinkingOff = ThinkingCapability.thinkingPayload(cacheModel, false);
  var auxOpts = typeof ThinkingCapability.auxiliaryLaneOptions === "function" ? (ThinkingCapability.auxiliaryLaneOptions(cacheModel, "close-reading-vision") || {}) : {};
  if ((thinkingOff && Object.keys(thinkingOff).length) || (auxOpts && Object.keys(auxOpts).length)) {
    payload = Object.assign({}, thinkingOff, auxOpts, payload);
  }
  var cacheFields = ThinkingCapability.promptCachePayload ? ThinkingCapability.promptCachePayload(cacheModel, "close-reading-vision") : {};
  if (cacheFields && Object.keys(cacheFields).length) {
    payload = Object.assign({}, payload, cacheFields);
  }
  var url = new URL(String(baseUrl || "").replace(/\/$/, "") + "/chat/completions");
  var budget = global.__OCR_VISION_BUDGET__;
  if (!budget || typeof budget.run !== "function") {
    var unavailable = new Error("vision_budget_unavailable");
    unavailable.code = "vision_budget_unavailable";
    throw unavailable;
  }
  var rawPayload = JSON.stringify(payload);
  var parsed = await budget.run({
    purpose: "close-reading",
    imageCount: 1,
    inputBytes: Buffer.byteLength(rawPayload, "utf8"),
    maxOutputTokens: Math.max(1, Number(payload.max_tokens) || 4096),
    operationId: options.operationId || crypto.randomBytes(16).toString("hex"),
    page: Number.isInteger(options.page) && options.page > 0 ? options.page : 1,
    deadlineAt: Date.now() + Math.min(120000, Math.max(1, Number(options.timeoutMs) || 120000)),
    signal: options.signal,
    execute: function (signal) {
      var postFn = GeminiNativeCompat.isGeminiNativeRequest(url.href, payload) ? GeminiNativeCompat.postChatCompletionsJson : ResponsesCompat.postChatCompletionsJson;
      return postFn(url, payload, {
        headers: Object.assign({
          "Content-Type": "application/json",
          "Authorization": "Bearer " + (apiKey || ""),
          "Connection": "close",
        }, options.headers || {}),
        timeoutMs: options.timeoutMs || 120000,
        timeoutMessage: "timeout",
        signal: signal,
      });
    },
  });
  if (parsed.usage) {
    var details = parsed.usage.prompt_tokens_details || {};
    console.log("[direct-llm-cache]", { model: cacheModel, purpose: "close-reading-vision", promptTokens: parsed.usage.prompt_tokens, cachedTokens: details.cached_tokens || 0, cacheWriteTokens: details.cache_write_tokens || 0, cacheHitTokens: parsed.usage.prompt_cache_hit_tokens || 0, cacheMissTokens: parsed.usage.prompt_cache_miss_tokens || 0 });
  }
  var message = parsed.choices && parsed.choices[0] && parsed.choices[0].message;
  if (!message) throw new Error("Model response has no choices[0].message");
  return { text: Normalizer.normalizeText(message.content || message.reasoning_content || ""), usage: parsed.usage || null };
}

function visionConfig(override) {
  var block = override || (global.__SOCRATOPIA_SET__ && global.__SOCRATOPIA_SET__.ocrVision) || {};
  if (block.enabled !== true || block.userConsent !== true) return { baseUrl: "", apiKey: "", model: "" };
  return { baseUrl: block.baseUrl || block.baseURL || "", apiKey: block.apiKey || "", model: block.model || "" };
}

async function transcribePage(pngB64, options) {
  options = options || {};
  if (options.allowRemoteVision !== true) return { ok: false, reason: "vision_not_authorized", text: "" };
  var config = visionConfig(options.config);
  if (!config.baseUrl || !config.apiKey || !config.model) return { ok: false, reason: "vision_not_configured", text: "" };
  try {
    var result = await postJSON(config.baseUrl, config.apiKey, {
      model: config.model,
      max_tokens: 4096,
      stream: false,
      messages: [{ role: "user", content: [
        { type: "text", text: TRANSCRIPTION_PROMPT },
        { type: "image_url", image_url: { url: "data:image/png;base64," + pngB64 } },
      ] }],
    }, { timeoutMs: options.timeoutMs || 120000 });
    var assessed = Normalizer.assessTextLayer(result.text);
    if (!assessed.text.trim()) return { ok: false, reason: "vision_empty", text: "" };
    return { ok: true, text: assessed.text, encodingQuality: assessed.encodingQuality };
  } catch (error) {
    return { ok: false, reason: "vision_failed", text: "" };
  }
}

module.exports = { TRANSCRIPTION_PROMPT: TRANSCRIPTION_PROMPT, postJSON: postJSON, transcribePage: transcribePage, visionConfig: visionConfig };
