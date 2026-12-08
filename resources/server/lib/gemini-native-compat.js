"use strict";

var crypto = require("crypto");
var http = require("http");
var https = require("https");

var CHAT_COMPLETIONS_SUFFIX = "/chat/completions";
var INSTALL_MARK = "__SOCRATOPIA_GEMINI_NATIVE_INSTALLED__";
var DEFAULT_TTL_SECONDS = 5400;
var REFRESH_BUFFER_MS = 180 * 1000;
var MIN_CACHE_CHARS = 1400;
var MAX_RECENT_IMAGE_MESSAGES = 2;

var cacheStore = Object.create(null);
var inFlightCaches = Object.create(null);
var uncacheableKeys = Object.create(null);
var thoughtSignatureStore = Object.create(null);
var thoughtSignatureKeys = [];

function rememberThoughtSignature(callId, sig) {
  if (!callId || !sig) return;
  thoughtSignatureStore[callId] = sig;
  thoughtSignatureKeys.push(callId);
  if (thoughtSignatureKeys.length > 500) {
    var old = thoughtSignatureKeys.shift();
    delete thoughtSignatureStore[old];
  }
}

function clearCacheForTests() {
  Object.keys(cacheStore).forEach(function (k) { delete cacheStore[k]; });
  Object.keys(inFlightCaches).forEach(function (k) { delete inFlightCaches[k]; });
  Object.keys(uncacheableKeys).forEach(function (k) { delete uncacheableKeys[k]; });
}

function requestUrl(input) {
  if (typeof input === "string") return input;
  if (input && typeof input.url === "string") return input.url;
  return String(input || "");
}

function isGeminiNativeRequest(urlValue, body) {
  try {
    var u = new URL(urlValue);
    if (!u.pathname.endsWith(CHAT_COMPLETIONS_SUFFIX)) return false;
    if (/generativelanguage\.googleapis\.com$/i.test(u.hostname)) return true;
    var model = String(body && body.model || "");
    return /^gemini-/i.test(model) && /googleapis\.com$/i.test(u.hostname);
  } catch (_e) {
    return false;
  }
}

function nativeApiOrigin(urlValue) {
  var u = new URL(urlValue);
  return u.origin + "/v1beta";
}

function extractApiKey(headers) {
  if (!headers) return "";
  if (typeof headers.get === "function") {
    var auth = headers.get("authorization") || headers.get("Authorization") || "";
    var goog = headers.get("x-goog-api-key") || "";
    if (goog) return goog.trim();
    if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
    return "";
  }
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i].toLowerCase();
    if (k === "x-goog-api-key" && headers[keys[i]]) return String(headers[keys[i]]).trim();
    if (k === "authorization" && headers[keys[i]]) {
      return String(headers[keys[i]]).replace(/^Bearer\s+/i, "").trim();
    }
  }
  return "";
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  return content.map(function (part) {
    if (!part || typeof part !== "object") return String(part || "");
    if (typeof part.text === "string") return part.text;
    return "";
  }).join("");
}

function partsFromOpenAIContent(content) {
  if (typeof content === "string") {
    return content ? [{ text: content }] : [];
  }
  if (!Array.isArray(content)) {
    var s = content == null ? "" : String(content);
    return s ? [{ text: s }] : [];
  }
  var parts = [];
  for (var i = 0; i < content.length; i++) {
    var part = content[i];
    if (!part || typeof part !== "object") {
      var str = String(part || "");
      if (str) parts.push({ text: str });
      continue;
    }
    if ((part.type === "text" || part.type === "input_text" || part.type === "output_text") && typeof part.text === "string") {
      if (part.text) parts.push({ text: part.text });
      continue;
    }
    if (part.type === "image_url") {
      var imgUrl = typeof part.image_url === "string" ? part.image_url : (part.image_url && part.image_url.url) || "";
      var dataMatch = /^data:([^;]+);base64,(.+)$/i.exec(imgUrl);
      if (dataMatch) {
        parts.push({ inlineData: { mimeType: dataMatch[1], data: dataMatch[2] } });
      } else if (imgUrl) {
        parts.push({ fileData: { fileUri: imgUrl } });
      }
    }
  }
  return parts;
}

function mapThinkingConfig(chatBody) {
  var effort = String(chatBody && chatBody.reasoning_effort || "").trim().toLowerCase();
  if (effort === "none") return { thinkingBudget: 0 };
  if (effort === "low" || effort === "medium" || effort === "high") {
    return { thinkingLevel: effort.toUpperCase() };
  }
  if (effort === "xhigh" || effort === "max") {
    return { thinkingLevel: "HIGH" };
  }
  var thinking = chatBody && chatBody.thinking;
  if (thinking && typeof thinking === "object" && thinking.type === "disabled") {
    return { thinkingBudget: 0 };
  }
  return null;
}

function sanitizeSchema(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(sanitizeSchema);
  var out = {};
  var keys = Object.keys(node);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k === "$schema" || k === "additionalProperties" || k === "strict") continue;
    out[k] = sanitizeSchema(node[k]);
  }
  return out;
}

function mapTools(tools) {
  if (!Array.isArray(tools) || !tools.length) return null;
  var decls = [];
  for (var i = 0; i < tools.length; i++) {
    var t = tools[i];
    var fn = t && t.type === "function" ? t.function : t;
    if (!fn || !fn.name) continue;
    var d = { name: String(fn.name) };
    if (fn.description) d.description = String(fn.description);
    if (fn.parameters) d.parameters = sanitizeSchema(fn.parameters);
    decls.push(d);
  }
  return decls.length ? [{ functionDeclarations: decls }] : null;
}

function mapToolConfig(toolChoice) {
  if (!toolChoice) return null;
  if (toolChoice === "auto") return { functionCallingConfig: { mode: "AUTO" } };
  if (toolChoice === "none") return { functionCallingConfig: { mode: "NONE" } };
  if (toolChoice === "required") return { functionCallingConfig: { mode: "ANY" } };
  if (typeof toolChoice === "object" && toolChoice.function && toolChoice.function.name) {
    return { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [String(toolChoice.function.name)] } };
  }
  return null;
}

function safeParseArgs(raw) {
  if (raw && typeof raw === "object") return raw;
  try { return JSON.parse(String(raw || "{}")); } catch (_e) { return { raw: String(raw || "") }; }
}

function chatRequestToGeminiNative(chatBody) {
  chatBody = chatBody || {};
  var messages = Array.isArray(chatBody.messages) ? chatBody.messages : [];
  var systemParts = [];
  var contents = [];
  var toolCallNames = Object.create(null);

  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    var role = String(msg.role || "user").toLowerCase();
    if (role === "system" || role === "developer") {
      var sysText = textFromContent(msg.content).trim();
      if (sysText) systemParts.push(sysText);
      continue;
    }
    var geminiRole = role === "assistant" ? "model" : "user";
    var parts = [];
    if (role === "tool") {
      var fnName = msg.name || toolCallNames[msg.tool_call_id] || "tool";
      parts.push({
        functionResponse: {
          name: String(fnName),
          response: { result: textFromContent(msg.content) },
        },
      });
    } else {
      parts = partsFromOpenAIContent(msg.content);
      if (role === "assistant" && Array.isArray(msg.tool_calls)) {
        for (var ti = 0; ti < msg.tool_calls.length; ti++) {
          var tc = msg.tool_calls[ti];
          var tcFn = tc && tc.function;
          if (!tcFn || !tcFn.name) continue;
          if (tc.id) toolCallNames[tc.id] = tcFn.name;
          var fcPart = {
            functionCall: {
              name: String(tcFn.name),
              args: safeParseArgs(tcFn.arguments),
            },
          };
          var sig = tc.thoughtSignature || (tc.id && thoughtSignatureStore[tc.id]) || "skip_thought_signature_validator";
          fcPart.thoughtSignature = sig;
          parts.push(fcPart);
        }
      }
    }
    if (!parts.length) continue;
    var prev = contents[contents.length - 1];
    if (prev && prev.role === geminiRole) {
      prev.parts = prev.parts.concat(parts);
    } else {
      contents.push({ role: geminiRole, parts: parts });
    }
  }

  // Keep images only in the most recent MAX_RECENT_IMAGE_MESSAGES image-bearing turns
  // so long 90-minute sessions do not re-send and re-bill old textbook screenshots every turn.
  var imageMsgIndices = [];
  for (var ci = 0; ci < contents.length; ci++) {
    if (contents[ci].parts.some(function (p) { return !!(p.inlineData || p.fileData); })) {
      imageMsgIndices.push(ci);
    }
  }
  if (imageMsgIndices.length > MAX_RECENT_IMAGE_MESSAGES) {
    var cutoff = imageMsgIndices.length - MAX_RECENT_IMAGE_MESSAGES;
    for (var ii = 0; ii < cutoff; ii++) {
      var targetMsg = contents[imageMsgIndices[ii]];
      var keptParts = [];
      var omitted = 0;
      for (var pi = 0; pi < targetMsg.parts.length; pi++) {
        var part = targetMsg.parts[pi];
        if (part.inlineData || part.fileData) omitted++;
        else keptParts.push(part);
      }
      if (omitted > 0) keptParts.push({ text: "[历史图片已省略 x" + omitted + "]" });
      targetMsg.parts = keptParts;
    }
  }

  var generationConfig = {};
  var maxTokens = chatBody.max_completion_tokens || chatBody.max_tokens;
  if (typeof maxTokens === "number" && maxTokens > 0) generationConfig.maxOutputTokens = maxTokens;
  if (typeof chatBody.temperature === "number") generationConfig.temperature = chatBody.temperature;
  if (typeof chatBody.top_p === "number") generationConfig.topP = chatBody.top_p;
  if (Array.isArray(chatBody.stop) && chatBody.stop.length) generationConfig.stopSequences = chatBody.stop;
  else if (typeof chatBody.stop === "string" && chatBody.stop) generationConfig.stopSequences = [chatBody.stop];

  if (chatBody.response_format && typeof chatBody.response_format === "object") {
    if (chatBody.response_format.type === "json_object") {
      generationConfig.responseMimeType = "application/json";
    } else if (chatBody.response_format.type === "json_schema") {
      generationConfig.responseMimeType = "application/json";
      var schema = chatBody.response_format.json_schema && chatBody.response_format.json_schema.schema;
      if (schema) generationConfig.responseSchema = schema;
    }
  }

  var thinkingConfig = mapThinkingConfig(chatBody);
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

  var systemText = systemParts.join("\n\n");
  var nativeBody = {
    contents: contents.length ? contents : [{ role: "user", parts: [{ text: "" }] }],
  };
  if (Object.keys(generationConfig).length) nativeBody.generationConfig = generationConfig;
  var geminiTools = mapTools(chatBody.tools);
  var toolConfig = mapToolConfig(chatBody.tool_choice);
  if (toolConfig) nativeBody.toolConfig = toolConfig;

  return {
    model: String(chatBody.model || "gemini-3.8-flash"),
    systemText: systemText,
    tools: geminiTools,
    nativeBody: nativeBody,
    stream: !!chatBody.stream,
  };
}

function mapFinishReason(reason) {
  if (!reason) return null;
  var r = String(reason).toUpperCase();
  if (r === "STOP") return "stop";
  if (r === "MAX_TOKENS") return "length";
  if (r === "SAFETY" || r === "RECITATION" || r === "BLOCKLIST" || r === "PROHIBITED_CONTENT" || r === "SPII") {
    return "content_filter";
  }
  return "stop";
}

function mapUsage(usageMetadata) {
  if (!usageMetadata || typeof usageMetadata !== "object") return undefined;
  var promptTokens = Number(usageMetadata.promptTokenCount) || 0;
  var candidatesTokens = Number(usageMetadata.candidatesTokenCount) || 0;
  var thoughtsTokens = Number(usageMetadata.thoughtsTokenCount) || 0;
  var completionTokens = candidatesTokens + thoughtsTokens;
  var totalTokens = Number(usageMetadata.totalTokenCount) || (promptTokens + completionTokens);
  var cachedTokens = Number(usageMetadata.cachedContentTokenCount) || 0;
  var usage = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  };
  if (cachedTokens > 0) {
    usage.prompt_tokens_details = { cached_tokens: cachedTokens };
  }
  if (thoughtsTokens > 0) {
    usage.completion_tokens_details = { reasoning_tokens: thoughtsTokens };
  }
  return usage;
}

function extractParts(parts, toolCounter) {
  var content = "";
  var reasoning = "";
  var toolCalls = [];
  if (!Array.isArray(parts)) return { content: content, reasoning: reasoning, toolCalls: toolCalls };
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p) continue;
    if (typeof p.text === "string") {
      if (p.thought) reasoning += p.text;
      else content += p.text;
    } else if (p.functionCall && p.functionCall.name) {
      var idx = toolCounter ? toolCounter.next++ : toolCalls.length;
      var callId = "call_gemini_" + Date.now() + "_" + idx;
      if (p.thoughtSignature) rememberThoughtSignature(callId, p.thoughtSignature);
      toolCalls.push({
        index: idx,
        id: callId,
        type: "function",
        function: {
          name: String(p.functionCall.name),
          arguments: JSON.stringify(p.functionCall.args || {}),
        },
      });
    }
  }
  return { content: content, reasoning: reasoning, toolCalls: toolCalls };
}

function geminiJsonToChat(geminiJson, model) {
  var candidate = geminiJson && Array.isArray(geminiJson.candidates) && geminiJson.candidates[0];
  var extracted = extractParts(candidate && candidate.content && candidate.content.parts);
  var message = { role: "assistant", content: extracted.content || (extracted.toolCalls.length ? null : "") };
  if (extracted.reasoning) message.reasoning_content = extracted.reasoning;
  if (extracted.toolCalls.length) {
    message.tool_calls = extracted.toolCalls.map(function (tc) {
      return { id: tc.id, type: tc.type, function: tc.function };
    });
  }
  var finish = mapFinishReason(candidate && candidate.finishReason) || "stop";
  if (extracted.toolCalls.length && finish === "stop") finish = "tool_calls";
  var result = {
    id: "chatcmpl-gemini-" + Date.now(),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: model || "gemini",
    choices: [{
      index: 0,
      message: message,
      finish_reason: finish,
    }],
  };
  var usage = mapUsage(geminiJson && geminiJson.usageMetadata);
  if (usage) result.usage = usage;
  return result;
}

function geminiStreamToChat(response, model) {
  var reader = response.body.getReader();
  var decoder = new TextDecoder();
  var encoder = new TextEncoder();
  var buf = "";
  var id = "chatcmpl-gemini-" + Date.now();
  var created = Math.floor(Date.now() / 1000);
  var sentDone = false;
  var lastUsage = null;
  var usageEmitted = false;
  var toolCounter = { next: 0 };
  var sawToolCall = false;

  function processLines(lines, controller) {
    var emitted = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line.startsWith("data:")) continue;
      var payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      var obj;
      try { obj = JSON.parse(payload); } catch (_e) { continue; }
      var candidate = obj && Array.isArray(obj.candidates) && obj.candidates[0];
      var extracted = extractParts(candidate && candidate.content && candidate.content.parts, toolCounter);
      if (extracted.toolCalls.length) sawToolCall = true;
      var finish = mapFinishReason(candidate && candidate.finishReason);
      if (finish === "stop" && sawToolCall) finish = "tool_calls";
      var usage = mapUsage(obj && obj.usageMetadata);
      if (usage) lastUsage = usage;
      var delta = {};
      if (extracted.content) delta.content = extracted.content;
      if (extracted.reasoning) delta.reasoning_content = extracted.reasoning;
      if (extracted.toolCalls.length) delta.tool_calls = extracted.toolCalls;
      if (!Object.keys(delta).length && !finish) continue;
      var chunk = {
        id: id,
        object: "chat.completion.chunk",
        created: created,
        model: model || "gemini",
        choices: [{
          index: 0,
          delta: delta,
          finish_reason: finish,
        }],
      };
      if (finish && lastUsage && !usageEmitted) {
        chunk.usage = lastUsage;
        usageEmitted = true;
      }
      controller.enqueue(encoder.encode("data: " + JSON.stringify(chunk) + "\n\n"));
      emitted = true;
    }
    return emitted;
  }

  return new ReadableStream({
    async pull(controller) {
      for (;;) {
        var step = await reader.read();
        if (step.done) {
          if (buf && buf.trim()) processLines([buf], controller);
          if (lastUsage && !usageEmitted) {
            usageEmitted = true;
            controller.enqueue(encoder.encode("data: " + JSON.stringify({
              id: id,
              object: "chat.completion.chunk",
              created: created,
              model: model || "gemini",
              choices: [],
              usage: lastUsage,
            }) + "\n\n"));
          }
          if (!sentDone) {
            sentDone = true;
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          }
          controller.close();
          return;
        }
        buf += decoder.decode(step.value, { stream: true });
        var lines = buf.split("\n");
        buf = lines.pop();
        if (processLines(lines, controller)) return;
      }
    },
    cancel() {
      try { reader.cancel(); } catch (_e) {}
    },
  });
}

var DYNAMIC_BOUNDARY_MARKERS = [
  "\n\n---\n\n<!--CTX_RESOURCE_BOUNDARY-->",
  "\n\n---\n\n## 当前教材内容",
  "\n\n---\n\n## Current textbook content",
  "\n\n---\n\n## 前序对话摘要",
  "\n\n---\n\n## Earlier conversation summary",
  "\n\n---\n\n## 当前关系状态",
  "\n\n---\n\n## Current relationship status",
  "\n\n---\n\n## 与伙伴的相处片段",
  "\n\n---\n\n## Moments with your companion",
  "\n\n---\n\n## 上次学习日期",
  "\n\n---\n\n## Last study date",
  "\n\n---\n\n## Server-verified ",
  "\n\n---\n\n## Learner continuity profile",
  "\n\n---\n\n## This companion's remembered moments",
  "\n\n---\n\n## Shared world moments",
  "\n\n---\n\n<TEACHING_DIRECTIVE"
];

function splitSystemPrompt(systemText) {
  if (!systemText) return { staticText: "", dynamicText: "" };
  var earliest = -1;
  for (var i = 0; i < DYNAMIC_BOUNDARY_MARKERS.length; i++) {
    var idx = systemText.indexOf(DYNAMIC_BOUNDARY_MARKERS[i]);
    if (idx >= 0 && (earliest < 0 || idx < earliest)) earliest = idx;
  }
  if (earliest < 0) return { staticText: systemText, dynamicText: "" };
  return {
    staticText: systemText.slice(0, earliest).trim(),
    dynamicText: systemText.slice(earliest).replace(/^\s*---\s*/, "").trim(),
  };
}

function prependDynamicContext(contents, dynamicText) {
  if (!dynamicText) return contents;
  var cloned = contents.map(function (c) {
    return { role: c.role, parts: c.parts.slice() };
  });
  var block = { text: "[Context]\n" + dynamicText + "\n\n---\n\n" };
  if (cloned.length && cloned[0].role === "user") {
    cloned[0].parts = [block].concat(cloned[0].parts);
  } else {
    cloned.unshift({ role: "user", parts: [block] });
  }
  return cloned;
}

function cacheKeyFor(apiKey, model, systemText, tools) {
  var toolsPart = tools ? JSON.stringify(tools) : "";
  return crypto.createHash("sha256").update(apiKey + "\0" + model + "\0" + systemText + "\0" + toolsPart).digest("hex");
}

async function getOrCreateCachedContent(baseFetch, origin, apiKey, model, systemText, tools, logger) {
  if (!systemText || systemText.length < MIN_CACHE_CHARS) return null;
  var key = cacheKeyFor(apiKey, model, systemText, tools);
  if (uncacheableKeys[key]) return null;

  var cached = cacheStore[key];
  if (cached && cached.expireAtMs - Date.now() > REFRESH_BUFFER_MS) {
    return cached.name;
  }
  if (inFlightCaches[key]) return inFlightCaches[key];

  var cacheReqBody = {
    model: "models/" + model,
    systemInstruction: { parts: [{ text: systemText }] },
    ttl: DEFAULT_TTL_SECONDS + "s",
  };
  if (tools) cacheReqBody.tools = tools;

  var promise = (async function () {
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        var res = await baseFetch(origin + "/cachedContents?key=" + encodeURIComponent(apiKey), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cacheReqBody),
        });
        var text = await res.text();
        if (!res.ok) {
          if (res.status === 400 && /min_total_token_count|too small/i.test(text)) {
            uncacheableKeys[key] = true;
          } else if (logger && logger.warn) {
            logger.warn("[gemini-native] cachedContents failed (" + res.status + "), falling back to inline systemInstruction");
          }
          return null;
        }
        var data = JSON.parse(text);
        if (!data || !data.name) return null;
        var expireAtMs = data.expireTime ? Date.parse(data.expireTime) : (Date.now() + DEFAULT_TTL_SECONDS * 1000);
        cacheStore[key] = { name: data.name, expireAtMs: expireAtMs };
        return data.name;
      } catch (err) {
        if (attempt === 0) continue;
        if (logger && logger.warn) {
          logger.warn("[gemini-native] cachedContents error: " + (err && err.message));
        }
        return null;
      }
    }
    return null;
  })().finally(function () {
    delete inFlightCaches[key];
  });

  inFlightCaches[key] = promise;
  return promise;
}

function responseHeaders(source, contentType) {
  var headers = new Headers(source && source.headers ? source.headers : undefined);
  headers.delete("content-length");
  headers.delete("content-encoding");
  if (contentType) headers.set("content-type", contentType);
  return headers;
}

async function executeGeminiNativeFetch(baseFetch, urlValue, init, chatBody, logger) {
  var apiKey = extractApiKey(init && init.headers);
  if (!apiKey) {
    return new Response(JSON.stringify({ error: { message: "Missing Gemini API key" } }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  var origin = nativeApiOrigin(urlValue);
  var translated = chatRequestToGeminiNative(chatBody);
  var split = splitSystemPrompt(translated.systemText);
  var cacheCandidate = split.staticText.length >= MIN_CACHE_CHARS ? split.staticText : translated.systemText;
  var dynamicSuffix = split.staticText.length >= MIN_CACHE_CHARS ? split.dynamicText : "";
  var cachedName = await getOrCreateCachedContent(baseFetch, origin, apiKey, translated.model, cacheCandidate, translated.tools, logger);

  async function sendGenerate(useCacheName) {
    var body = Object.assign({}, translated.nativeBody);
    if (useCacheName) {
      body.cachedContent = useCacheName;
      if (dynamicSuffix) {
        body.contents = prependDynamicContext(body.contents, dynamicSuffix);
      }
    } else {
      if (translated.systemText) body.systemInstruction = { parts: [{ text: translated.systemText }] };
      if (translated.tools) body.tools = translated.tools;
    }
    var action = translated.stream ? "streamGenerateContent?alt=sse&" : "generateContent?";
    var targetUrl = origin + "/models/" + encodeURIComponent(translated.model) + ":" + action + "key=" + encodeURIComponent(apiKey);
    return baseFetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: init && init.signal,
    });
  }

  var res = await sendGenerate(cachedName);
  if (cachedName && !res.ok && (res.status === 400 || res.status === 404)) {
    var errText = "";
    try { errText = await res.clone().text(); } catch (_e) {}
    if (/cachedContent|not found|expired/i.test(errText)) {
      delete cacheStore[cacheKeyFor(apiKey, translated.model, cacheCandidate, translated.tools)];
      res = await sendGenerate(null);
    }
  }

  if (!res.ok) return res;

  if (translated.stream) {
    return new Response(geminiStreamToChat(res, translated.model), {
      status: res.status,
      statusText: res.statusText,
      headers: responseHeaders(res, "text/event-stream; charset=utf-8"),
    });
  }

  var geminiJson = await res.json();
  var chatJson = geminiJsonToChat(geminiJson, translated.model);
  return new Response(JSON.stringify(chatJson), {
    status: res.status,
    statusText: res.statusText,
    headers: responseHeaders(res, "application/json; charset=utf-8"),
  });
}

function createGeminiNativeFetch(baseFetch, logger) {
  logger = logger || console;
  return async function geminiNativeFetch(input, init) {
    var urlValue = requestUrl(input);
    var method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (method !== "POST") return baseFetch(input, init);
    var rawBody = init && typeof init.body === "string" ? init.body : null;
    if (!rawBody) return baseFetch(input, init);
    var chatBody;
    try { chatBody = JSON.parse(rawBody); } catch (_e) { return baseFetch(input, init); }
    if (!isGeminiNativeRequest(urlValue, chatBody)) return baseFetch(input, init);
    return executeGeminiNativeFetch(baseFetch, urlValue, init, chatBody, logger);
  };
}

function installGlobalGeminiNative() {
  if (globalThis[INSTALL_MARK]) return false;
  var originalFetch = globalThis.fetch;
  if (typeof originalFetch !== "function") throw new Error("global fetch is unavailable");
  globalThis.fetch = createGeminiNativeFetch(originalFetch.bind(globalThis), console);
  globalThis[INSTALL_MARK] = true;
  return true;
}

async function postChatCompletionsJson(chatUrl, chatBody, options) {
  options = options || {};
  var logger = options.logger || console;
  var ac = new AbortController();
  var timeoutMs = Math.max(1, Number(options.timeoutMs) || 90000);
  var timer = setTimeout(function () {
    ac.abort(new Error(options.timeoutMessage || "request timeout after " + timeoutMs + "ms"));
  }, timeoutMs);
  if (options.signal) {
    if (options.signal.aborted) ac.abort(options.signal.reason);
    else options.signal.addEventListener("abort", function () { ac.abort(options.signal.reason); }, { once: true });
  }
  try {
    var res = await executeGeminiNativeFetch(
      globalThis.fetch.bind(globalThis),
      String(chatUrl),
      { headers: options.headers || {}, signal: ac.signal },
      Object.assign({}, chatBody, { stream: false }),
      logger
    );
    if (typeof options.onResponse === "function") {
      try { options.onResponse({ status: res.status, statusCode: res.status, protocol: "gemini-native", stage: "gemini-native" }); } catch (_) {}
    }
    var raw = await res.text();
    if (!res.ok) {
      var err = new Error("HTTP " + res.status + ": " + raw.slice(0, 300));
      err.statusCode = res.status;
      err.responseBody = raw;
      throw err;
    }
    return JSON.parse(raw);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  chatRequestToGeminiNative: chatRequestToGeminiNative,
  clearCacheForTests: clearCacheForTests,
  createGeminiNativeFetch: createGeminiNativeFetch,
  geminiJsonToChat: geminiJsonToChat,
  geminiStreamToChat: geminiStreamToChat,
  installGlobalGeminiNative: installGlobalGeminiNative,
  isGeminiNativeRequest: isGeminiNativeRequest,
  postChatCompletionsJson: postChatCompletionsJson,
};
