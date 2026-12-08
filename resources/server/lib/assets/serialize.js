// serialize.js — message blocks -> LLM request content.
//
// Confidence ladder (plan §5.4), in order:
//   1. the block carries reliable text (learner note, visual description, or OCR
//      at/above `ocrThreshold`)  -> flatten to "[图片: <text>]" plain text
//   2. no reliable text AND the classroom model declares vision -> emit an
//      OpenAI-compatible `image_url` content part with an inline data URL
//   3. otherwise -> the placeholder "[图片: 未识别]"
//
// SVG assets never need the vision branch: the source is already text, so they
// always take step 1 with their semantic title.
//
// This module performs NO file or network IO: whatever base64 the caller has is
// injected through options.  A plain string `content` without asset anchors is
// returned untouched (the same message object, byte-identical string) so legacy
// conversations cost nothing.  Strings carrying `asset://<id>` anchors (the
// frontend inserts `![图片](asset://<id>)` as plain text) walk the same ladder:
// each anchor is resolved through the injected `resolveRecord` callback and is
// replaced inline by "[图片: <text>]" / an image_url part / the placeholder.
"use strict";

var DEFAULTS = Object.freeze({
  visionEnabled: false,
  maxImagesPerTurn: 3,
  maxImageBytes: 4 * 1024 * 1024,
  ocrThreshold: 0.6,
  placeholder: "[图片: 未识别]",
});

var ASSET_ID_RE = /^ast_[0-9a-f]{16}$/;
// Matches the markdown image wrapper the frontend emits (`![图片](asset://<id>)`)
// first, then a bare `asset://<id>`.  Group 1 = wrapped id, group 2 = bare id.
var ASSET_ANCHOR_SOURCE = "!\\[[^\\]\\n]*\\]\\(asset://(ast_[0-9a-f]{16})\\)|asset://(ast_[0-9a-f]{16})";

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function optionNumber(value, fallback) {
  var number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function resolveOptions(options) {
  var input = isRecord(options) ? options : {};
  return {
    visionEnabled: input.visionEnabled === undefined ? DEFAULTS.visionEnabled : !!input.visionEnabled,
    // `textOnly` lets the five non-chat LLM call sites consume flattened text
    // only, without ever producing a multimodal part.
    textOnly: !!input.textOnly,
    maxImagesPerTurn: optionNumber(input.maxImagesPerTurn, DEFAULTS.maxImagesPerTurn),
    maxImageBytes: optionNumber(input.maxImageBytes, DEFAULTS.maxImageBytes),
    ocrThreshold: optionNumber(input.ocrThreshold, DEFAULTS.ocrThreshold),
    placeholder: typeof input.placeholder === "string" && input.placeholder ? input.placeholder : DEFAULTS.placeholder,
    images: input.images || null,
    resolveImage: typeof input.resolveImage === "function" ? input.resolveImage : null,
    resolveRecord: typeof input.resolveRecord === "function" ? input.resolveRecord : null,
  };
}

function textOf(value, limit) {
  if (typeof value !== "string") return null;
  var text = value.trim();
  if (!text) return null;
  return limit && text.length > limit ? text.slice(0, limit) : text;
}

// The text that makes the vision branch unnecessary, or null when nothing about
// this block is trustworthy enough to stand in for the picture.
function reliableText(block, options) {
  var direct = textOf(block.text) || textOf(block.caption) || textOf(block.visualDescription) || textOf(block.alt);
  if (direct) return direct;
  var ocr = textOf(block.ocrText);
  if (!ocr) return null;
  var confidence = Number(block.ocrConfidence);
  if (Number.isFinite(confidence)) {
    return confidence >= options.ocrThreshold ? ocr : null;
  }
  // No confidence recorded: treat OCR as reliable only when it looks substantive.
  return ocr.length >= 4 ? ocr : null;
}

function svgLabel(block) {
  return textOf(block.svgTitle) || textOf(block.caption) || textOf(block.text) || "SVG 示意图";
}

function isSvgBlock(block) {
  if (block.kind === "svg") return true;
  return typeof block.svgSource === "string" && block.svgSource.length > 0;
}

function imagePayload(block, options) {
  if (typeof block.dataUrl === "string" && block.dataUrl.indexOf("data:") === 0) return block.dataUrl;
  if (typeof block.base64 === "string" && block.base64) {
    return "data:" + (block.mimeType || "image/png") + ";base64," + block.base64;
  }
  var injected = null;
  if (options.images) {
    injected = typeof options.images.get === "function" ? options.images.get(block.assetId) : options.images[block.assetId];
  }
  if (!injected && options.resolveImage) injected = options.resolveImage(block.assetId);
  if (!injected) return null;
  if (typeof injected === "string") return injected.indexOf("data:") === 0 ? injected : "data:image/png;base64," + injected;
  if (typeof injected.dataUrl === "string") return injected.dataUrl;
  if (typeof injected.base64 === "string") {
    return "data:" + (injected.mimeType || "image/png") + ";base64," + injected.base64;
  }
  return null;
}

function dataUrlBytes(dataUrl) {
  var comma = dataUrl.indexOf(",");
  if (comma === -1) return 0;
  var payload = dataUrl.slice(comma + 1);
  var padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor(payload.length * 3 / 4) - padding);
}

// The label that lets a string anchor stand in for the picture, or null when the
// record says nothing trustworthy.  Asset records reuse the block field names
// (caption/ocrText/ocrConfidence), so the same ladder applies.
function recordLabel(record, options) {
  if (!isRecord(record) || record.deleted) return null;
  if (record.kind === "svg") return textOf(record.svgTitle) || textOf(record.caption) || "SVG 示意图";
  return reliableText(record, options);
}

// The last-resort label for an anchor whose picture never reaches the model.
// Only the placeholder text changes — a non-null recordLabel still short-circuits
// the vision branch, so visionEnabled=true keeps sending the bytes.
function refLabel(record) {
  if (!isRecord(record)) return null;
  if (record.kind === "interactive") return "交互动画";
  if (record.kind === "generated") return "生成图";
  return null;
}

function placeholderFor(record, options) {
  var label = refLabel(record);
  return label ? figureTextFor(label, record && record.id) : options.placeholder;
}

// The canonical markdown for an anchor — exactly what the tutor should write back
// into its reply, so the client renders a thumbnail instead of a bare link.
// A figure in the LLM input is written exactly like the tutor must write it back:
// a canonical anchor.  The old "[图片: <label>]" text made the model imitate a form
// that has no id — so a copied figure persisted as a dead placeholder.  The text
// form survives only when no asset id exists to cite.
function figureTextFor(label, assetId) {
  var id = textOf(assetId);
  if (id && ASSET_ID_RE.test(id)) return anchorMarkdown(id, label);
  return "[图片: " + label + "]";
}

function anchorMarkdown(assetId, label) {
  return "![" + (textOf(label) || "图片") + "](asset://" + assetId + ")";
}

// True when this turn's byte budget may be spent on `assetId`.  With no allow
// set (callers that build a one-off state object) every anchor is eligible.
function allowVision(state, assetId) {
  return !state.visionAllow || state.visionAllow.has(assetId);
}

// Resolves `asset://<id>` anchors inside a plain string message.  Returns null
// when the string carries no anchor (caller keeps the message untouched).  When
// every anchor flattens to text the result is a new string; the first anchor
// that needs the vision branch upgrades the whole message to a parts array.
function stringToLlmInput(content, state) {
  var options = state.options;
  if (content.indexOf("asset://") === -1) return null;
  var re = new RegExp(ASSET_ANCHOR_SOURCE, "g");
  var match;
  var lastIndex = 0;
  var text = "";
  var parts = [];
  var multimodal = false;
  var matched = false;
  function pushText(value) {
    text += value;
    if (value) parts.push({ type: "text", text: value });
  }
  while ((match = re.exec(content)) !== null) {
    matched = true;
    var assetId = match[1] || match[2];
    pushText(content.slice(lastIndex, match.index));
    lastIndex = match.index + match[0].length;
    var record = options.resolveRecord ? options.resolveRecord(assetId) : null;
    var label = recordLabel(record, options);
    if (label) {
      pushText(figureTextFor(label, assetId));
      continue;
    }
    var dataUrl = null;
    if (record && options.visionEnabled && !options.textOnly && state.visionBudget > 0 && allowVision(state, assetId)) {
      var candidate = imagePayload({ assetId: assetId }, options);
      if (candidate && dataUrlBytes(candidate) > 0 && dataUrlBytes(candidate) <= options.maxImageBytes) dataUrl = candidate;
    }
    if (dataUrl) {
      state.visionBudget -= 1;
      state.visionUsed += 1;
      multimodal = true;
      // Keep the anchor beside the picture.  An image part alone loses the id, so
      // the tutor could see the figure but never cite it back into its own reply.
      pushText(anchorMarkdown(assetId, label));
      parts.push({ type: "image_url", image_url: { url: dataUrl } });
      continue;
    }
    pushText(placeholderFor(record, options));
  }
  pushText(content.slice(lastIndex));
  if (!matched) return null;
  return { content: multimodal ? parts : text };
}

// Converts one message.  Returns the identical object for anchor-free strings.
function messageToLlmInput(message, state) {
  var options = state.options;
  if (!isRecord(message)) return message;
  if (typeof message.content === "string") {
    var converted = stringToLlmInput(message.content, state);
    if (!converted) return message;
    var copyString = {};
    Object.keys(message).forEach(function (key) { copyString[key] = message[key]; });
    copyString.content = converted.content;
    return copyString;
  }
  if (!Array.isArray(message.content)) return message;

  var parts = [];

  for (var i = 0; i < message.content.length; i += 1) {
    var block = message.content[i];
    if (typeof block === "string") {
      parts.push({ type: "text", text: block });
      continue;
    }
    if (!isRecord(block)) continue;

    if (block.type === "text") {
      parts.push({ type: "text", text: typeof block.text === "string" ? block.text : "" });
      continue;
    }

    if (block.type !== "image") {
      // Unknown future block type: keep it verbatim so nothing is silently lost.
      parts.push(block);
      continue;
    }

    if (isSvgBlock(block)) {
      parts.push({ type: "text", text: figureTextFor(svgLabel(block), block.assetId) });
      continue;
    }

    var label = reliableText(block, options);
    if (label) {
      parts.push({ type: "text", text: figureTextFor(label, block.assetId) });
      continue;
    }

    if (options.visionEnabled && !options.textOnly && state.visionBudget > 0 && allowVision(state, block.assetId)) {
      var dataUrl = imagePayload(block, options);
      if (dataUrl && dataUrlBytes(dataUrl) > 0 && dataUrlBytes(dataUrl) <= options.maxImageBytes) {
        state.visionBudget -= 1;
        state.visionUsed += 1;
        parts.push({ type: "text", text: anchorMarkdown(block.assetId, label) });
        parts.push({ type: "image_url", image_url: { url: dataUrl } });
        continue;
      }
    }

    parts.push({ type: "text", text: placeholderFor(block, options) });
  }

  // Collapse only when every part is text; an unknown block type must stay a
  // block so nothing is silently dropped.
  var allText = parts.every(function (part) { return part && part.type === "text"; });
  if (allText) {
    var joined = parts.map(function (part) { return part.text; }).join("\n");
    var copy = {};
    Object.keys(message).forEach(function (key) { copy[key] = message[key]; });
    copy.content = joined;
    return copy;
  }

  var out = {};
  Object.keys(message).forEach(function (key) { out[key] = message[key]; });
  out.content = parts;
  return out;
}

// The most recent `limit` anchored asset ids, newest first.  The messages are
// walked oldest -> newest when the parts are built, so without this the per-turn
// byte budget would be spent on the *oldest* pictures and the figure the lesson
// just reached would never reach the model.
function newestAnchorIds(messages, limit) {
  var out = [];
  if (!(limit > 0)) return out;
  var re = new RegExp(ASSET_ANCHOR_SOURCE, "g");
  for (var i = messages.length - 1; i >= 0 && out.length < limit; i -= 1) {
    var content = messages[i] && messages[i].content;
    var ids = [];
    if (typeof content === "string") {
      re.lastIndex = 0;
      var match;
      while ((match = re.exec(content)) !== null) ids.push(match[1] || match[2]);
    } else if (Array.isArray(content)) {
      content.forEach(function (block) {
        if (isRecord(block) && typeof block.assetId === "string") ids.push(block.assetId);
      });
    }
    for (var j = ids.length - 1; j >= 0 && out.length < limit; j -= 1) out.push(ids[j]);
  }
  return out;
}

// messages: array of {role, content}.  Restored/dropped fields are preserved.
function messagesToLlmInput(messages, options) {
  var list = Array.isArray(messages) ? messages : [];
  var state = { options: resolveOptions(options), visionBudget: 0, visionUsed: 0, visionAllow: null };
  state.visionBudget = state.options.textOnly ? 0 : state.options.maxImagesPerTurn;
  if (!state.options.textOnly && state.options.visionEnabled) {
    state.visionAllow = new Set(newestAnchorIds(list, state.options.maxImagesPerTurn));
  }
  var out = list.map(function (message) { return messageToLlmInput(message, state); });
  out.visionUsed = state.visionUsed;
  return out;
}

// True when any message carries a structured content array (i.e. the value did
// not come from a legacy plain-text conversation).
function hasBlocks(messages) {
  return (Array.isArray(messages) ? messages : []).some(function (message) {
    return isRecord(message) && Array.isArray(message.content);
  });
}

// Flattens one content value to text only.  Used by the non-chat LLM call sites
// that must never emit a multimodal part.
function blocksToText(content, options) {
  var merged = resolveOptions(options);
  merged.visionEnabled = false;
  merged.textOnly = true;
  var message = { role: "user", content: content };
  return messageToLlmInput(message, { options: merged, visionBudget: 0, visionUsed: 0 }).content;
}

// Builds an `resolveImage` callback that pulls bytes straight from the globals
// server.js installs.  Living here lets the compiled chat route pass a single
// expression instead of re-implementing store lookups inside a webpack bundle.
// Prefers the 256px sharp thumbnail (far cheaper for the gateway) and never
// throws: an unreadable asset degrades to the placeholder.
function createGlobalImageResolver(options) {
  options = isRecord(options) ? options : {};
  var preferThumb = options.preferThumb !== false;
  var cache = new Map();
  return function (assetId) {
    if (typeof assetId !== "string" || !assetId) return null;
    if (cache.has(assetId)) return cache.get(assetId);
    var out = null;
    try {
      var store = global.__ASSETS__;
      var index = global.__ASSETS_INDEX__;
      if (store && index) {
        var fs = global.__FS__ || require("fs");
        var scope = {
          accountId: options.accountId,
          profileId: options.profileId,
          worldId: options.worldId,
          projectRoot: options.projectRoot,
        };
        var record = index.get(assetId, scope);
        if (record) {
          var variant = preferThumb && record.thumb ? "thumb" : null;
          var file = store.readAssetFile(assetId, variant, scope);
          var buffer = fs.readFileSync(file.path);
          out = { base64: buffer.toString("base64"), mimeType: file.contentType };
        }
      }
    } catch (_) {
      out = null;
    }
    cache.set(assetId, out);
    return out;
  };
}

// Builds a `resolveRecord` callback that looks asset records up through the
// injected memory index.  Needed for the string-anchor path regardless of the
// vision switch: flattening "[图片: <caption>]" requires the record, not just
// the bytes.  Never throws; an unknown id resolves to null (placeholder).  An
// explicit `accountId` (a caller outside a request context) wins over the
// ambient account, so the same scope always resolves the same world.
function createGlobalRecordResolver(options) {
  options = isRecord(options) ? options : {};
  var cache = new Map();
  return function (assetId) {
    if (typeof assetId !== "string" || !ASSET_ID_RE.test(assetId)) return null;
    if (cache.has(assetId)) return cache.get(assetId);
    var record = null;
    try {
      var index = global.__ASSETS_INDEX__;
      if (index) {
        record = index.get(assetId, {
          accountId: options.accountId,
          profileId: options.profileId,
          worldId: options.worldId,
          projectRoot: options.projectRoot,
        }) || null;
      }
    } catch (_) {
      record = null;
    }
    cache.set(assetId, record);
    return record;
  };
}

// Builds the per-turn "[可用插图]" prompt block.  The model cannot invent an
// asset id, so if the tutor is ever expected to put a figure *into* its reply the
// ids have to travel in the prompt.  This conversation's figures come first; the
// rest of the world's newest fill the remaining slots, because a figure captured
// in an earlier chat is just as citable and an id resolves world-wide.
// Returns "" when the world has no figure at all.
var CATALOGUE_MAX = 6;
// The kinds that count as a *figure* the tutor may cite.  A screenshot is not
// one (it is something the learner pasted), and the textbook-crop kind was
// retired in 2026-11 together with the floating entries that produced it.
var FIGURE_KINDS = ["svg", "generated", "interactive"];
function figureCatalogue(input) {
  input = isRecord(input) ? input : {};
  // ON by default; `assets.figureLayer: false` in set.json silences the whole block (kept as the
  // user switch after the 2026-10-12 rollback round-trip).
  var assets = (global.__SOCRATOPIA_SET__ || {}).assets || (global.__SOCRATOPIA_SETTINGS__ || {}).assets || {};
  if (assets.figureLayer === false || assets.figureLayer === "false") return "";
  var index = global.__ASSETS_INDEX__;
  var conversationId = textOf(input.conversationId);
  if (!index || typeof index.list !== "function") return figureOrderGuide(input);
  var scope = {
    accountId: input.accountId,
    profileId: input.profileId,
    worldId: input.worldId,
    projectRoot: input.projectRoot,
  };
  function list(filter) {
    try {
      return index.list(filter, scope) || [];
    } catch (_) {
      return [];
    }
  }
  function getRecord(id) {
    try {
      return typeof index.get === "function" ? index.get(id, scope) : null;
    } catch (_) {
      return null;
    }
  }
  var records = [];
  var seen = new Set();
  function add(record) {
    if (!record || record.deleted || !record.id || seen.has(record.id) || records.length >= CATALOGUE_MAX) return;
    seen.add(record.id);
    records.push(record);
  }
  // 1) what this conversation is literally looking at right now (newest first),
  //    otherwise a just-pasted screenshot could be seen but never cited back.
  if (Array.isArray(input.messages)) {
    newestAnchorIds(input.messages, CATALOGUE_MAX).forEach(function (id) { add(getRecord(id)); });
  }
  // 2) figures captured into this conversation
  if (conversationId) list({ kind: FIGURE_KINDS, conversationId: conversationId, limit: CATALOGUE_MAX }).forEach(add);
  // 3) the world's newest figures fill the rest of the slots
  if (records.length < CATALOGUE_MAX) {
    list({ kind: FIGURE_KINDS, limit: CATALOGUE_MAX * 2 }).forEach(add);
  }
  if (!records.length) return figureOrderGuide(input);
  var en = "english" === input.lang;
  var lines = [en ? "## Figures you may cite (reusable, not a to-do)" : "## 可引用的现成图（复用清单，不是待办）"];
  lines.push(en
    ? "Copy an anchor to reuse that picture. Cite one only when it belongs to what you are explaining; a reply does not have to use any."
    : "要用哪张就原样复制它的锚点。只引用确实对应当前讲解的；不必每条回复都用。");
  records.forEach(function (record) {
    var caption = textOf(record.caption, 60) || textOf(record.ocrText, 40);
    var isInteractive = record.kind === "interactive";
    var isSvg = record.kind === "svg";
    var alt = isInteractive ? (en ? "interactive animation" : "交互动画")
      : isSvg ? (en ? "svg figure" : "SVG 示意图")
      : (en ? "figure" : "图");
    var head = isInteractive ? (en ? "animation: " : "动画：")
      : isSvg ? (en ? "svg: " : "SVG：") : "";
    // An interactive animation is framed by the client, so it needs its own scheme.
    var anchor = isInteractive
      ? "![" + alt + "](interactive://" + record.id + ")"
      : anchorMarkdown(record.id, alt);
    lines.push("- " + head + anchor +
      (caption ? (en ? " (" + caption + ")" : "（" + caption + "）") : ""));
  });
  return lines.join("\n") + "\n\n" + figureOrderGuide(input);
}

// How to *order* a figure that does not exist yet.  Emitted even when the world
// has no figure at all, because ordering is exactly the empty case.  Materializer:
// lib/assets/intents.js (runs on the conversation write path).
function figureOrderGuide(input) {
  var en = "english" === input.lang;
  if (en) {
    return [
      "## Figures (supporting cast — the knowledge point leads)",
      "Explain first, illustrate where it actually helps. **Do order one** for structure that reads badly as prose (sequence, state machine, hierarchy, flow, axes) without waiting to be asked; **Do not:** illustrate dense definitions, derivations or one-liners. Do not plaster every turn.",
      "**Do not turn the reply into a figure tour**: no page-order walkthrough, no figure-only section; put the picture right after the sentence that needs it. One new figure per turn is the target (at most 4 new figures per turn, the server cap) unless the learner asks for more.",
      "Draw the figure yourself: a ```svg fence, first line `<!-- title: … -->`, a `viewBox`, no `<script>`, <=96KB. Do not write \"see figure X\" — draw it, or say it in words.",
      "1. Abstract structure (UML, sequence, state machine, flow, axes) is exactly what to draw: title comment first, then the diagram.",
      "2. A point whose *process* matters (a handshake, a page fault, an iteration that converges, a version chain) may instead be an interactive animation: a ```interaction fence holding one self-contained HTML document. It must expose `window.__frame = function (t)` (t in seconds, 0..10, deterministic redraw — never drive state from setTimeout/rAF), should also expose `window.__beats` (the key-beat times), must not fetch or reference anything external, and must stay under 256KB. The student gets play/pause/step/slow-motion controls; a plain picture cannot show a process." +
        " **What counts as a process**: first list in your head at least three key states that can be put in order (CLOSED -> SYN_SENT -> ESTABLISHED, swap #1 -> #2, gradient step 1 -> step 14). If you cannot list them, the point is really a set of relations that hold at once (parallel structure, definition, derivation, one comparison picture) — draw it statically instead.",
      "3. If the catalogue already carries the id, cite it (`![alt](asset://ast_…)`) — the id must be a complete, real id that appears in the catalogue; a figure already shown in your history uses that same form — copy that anchor to show it again. **If the figure you want is not in the catalogue, it does not exist yet — draw it yourself in a ```svg fence; never invent an id to point at a figure that does not exist (a made-up id can only render as a broken picture).** The `[图片: …]` shorthand is only for a missing id.",
    ].join("\n");
  }
  return [
    "## 插图（配角：主体是知识点）",
    "先把知识点讲清楚，只在需要处补一张图：**该配**“光靠说说不清”的结构（时序、状态机、层次、流程、坐标），遇到这类结构主动配一张，不必等学习者开口；**不必配**纯定义、公式推导、一句话讲得清的。不要每轮都贴。",
    "**别把回复写成图目录**：不要按页码一张张巡礼、不要为插图另起小节；图紧跟在讲到它的那句话后面。一轮最多 1 张新图（学习者点名可多；硬上限每轮最多 4 张新图）。",
    "插画默认**自绘**：` ```svg ` 围栏，首行 `<!-- title: … -->`，必须带 `viewBox`、不用 `<script>`、≤96KB。不要只写「见图 X」——要么画出来，要么用文字讲清楚。",
    "1. 抽象结构（UML、时序、状态机、流程、坐标轴）正是自绘的用武之地：先写清 `<!-- title: … -->` 再画。",
    "2. 知识点在意的若是**过程**（三次握手、缺页中断、迭代收敛、版本链推进），可以不画静态图，改交**交互动画**：` ```interaction ` 围栏里写一份自包含 HTML，必须暴露 `window.__frame = function (t)`（t 为秒，0~10，确定性重绘——不要用 setTimeout/rAF 驱动状态），最好再给出 `window.__beats`（关键步时刻）；不引外部资源、不发请求、≤256KB。学生端自带播放/暂停/逐步/慢放控件，静态图画不出过程。" +
      "**什么才算过程**：先在心里列出 ≥3 个能按顺序排出来的关键状态（如 CLOSED→SYN_SENT→ESTABLISHED、交换第 1 次→第 2 次、梯度第 1 步→第 14 步）；列不出来，说明它其实是「同时成立的关系」（并列结构、定义、公式推导、单张对照图），那就仍用静态图。",
    "3. 目录里已有 id 就直接引用 `![alt](asset://ast_…)`（id 必须是目录里出现过的**完整真实 id**）；历史里出现过的图本来就是这个写法，照样回引。**你要画的图如果不在目录里，说明它还不存在——那就自己写 ` ```svg ` 围栏把它画出来；绝不要自己编一个 id 去指向一张不存在的图（编出来的 id 只会渲染成一张坏图）。** 只有取不到 id 时才写 `[图片: …]` 简写。",
  ].join("\n");
}

// Reads the operator switchboard for the asset layer.  Deliberately its own
// `assets` namespace rather than reusing `set.vision`, which is already the
// vision *model* role block.  Defaults to OFF so a stock install behaves exactly
// like the pre-asset build until someone opts in.
function optionsFromGlobals(scope) {
  var settings = (global.__SOCRATOPIA_SET__ || {}).assets ||
    (global.__SOCRATOPIA_SETTINGS__ || {}).assets || {};
  var visionEnabled = settings.visionEnabled === true || settings.visionEnabled === "true";
  var options = {
    visionEnabled: visionEnabled,
    maxImagesPerTurn: settings.maxImagesPerTurn,
    maxImageBytes: settings.maxImageBytes,
    ocrThreshold: settings.ocrThreshold,
    resolveRecord: createGlobalRecordResolver(scope),
    resolveImage: null,
  };
  if (visionEnabled) {
    options.resolveImage = createGlobalImageResolver({
      accountId: scope && scope.accountId,
      profileId: scope && scope.profileId,
      worldId: scope && scope.worldId,
      preferThumb: true,
    });
  }
  return options;
}

module.exports = {
  DEFAULTS: DEFAULTS,
  messagesToLlmInput: messagesToLlmInput,
  hasBlocks: hasBlocks,
  blocksToText: blocksToText,
  figureCatalogue: figureCatalogue,
  figureOrderGuide: figureOrderGuide,
  createGlobalImageResolver: createGlobalImageResolver,
  createGlobalRecordResolver: createGlobalRecordResolver,
  optionsFromGlobals: optionsFromGlobals,
  _internals: {
    reliableText: reliableText,
    recordLabel: recordLabel,
    stringToLlmInput: stringToLlmInput,
    imagePayload: imagePayload,
    dataUrlBytes: dataUrlBytes,
    isSvgBlock: isSvgBlock,
    resolveOptions: resolveOptions,
  },
};
