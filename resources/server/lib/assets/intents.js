// lib/assets/intents.js — turns a *figure order* inside an assistant message into a
// real asset, so the tutor can order a figure the way it orders prose.
//
// The model writes markdown-native orders that stay readable if materialization
// fails:
//
//   ```svg                                                                    draw it yourself
//   <svg viewBox="0 0 400 200">…</svg>
//   ```
//   ```interaction                                                            animate a process
//
// Materialization replaces the order with `![alt](asset://ast_<hex>)` (or
// `![alt](interactive://ast_<hex>)` for an animation).  It runs on
// the conversation write path (POST /api/conversations), so:
//   * the stored message is the resolved form (and the next turn's history shows
//     the tutor its own figure as an image part),
//   * the client may keep sending the unresolved order — every save re-resolves,
//     and the lookups below make that cheap and idempotent.
//
// It also *repairs* the anchors the model wrote on its own: an
// `![alt](asset://<id>)` that names an asset which does not exist becomes the
// guide's `[图片: alt]` shorthand, so the client shows a text placeholder
// instead of a broken picture (2026-11-15: the tutor wrote `asset://ast_new`,
// an id of its own making).  The repair only ever *removes* an image
// reference — it never writes content into a message.
//
// The textbook-crop order (`![alt](book://<textbookId>/p<page>#x0,y0,x1,y1)`) was
// retired in 2026-11 together with the two floating entries; the tutor draws its
// own figures now.
//
// Nothing here may throw into the turn: a failed order degrades to readable text.
"use strict";

var store = require("./store.js");
var interactiveRuntime = require("./interactive-runtime.js");
var ReplySanitizer = require("../adaptive/reply-sanitizer.js");
var AgreementStore = (function () {
  try { return require("../adaptive/classroom-agreement-store.js"); } catch (e) { return null; }
})();
// The canonical citation shape (plan R4).  Only used when the REPAIR_REWRITE
// switch is on: the saved message then carries the one canonical quote shape.
var Citation = (function () {
  try { return require("../classroom/citation-normalizer.js"); } catch (e) { return null; }
})();
var ClassroomFeatures = (function () {
  try { return require("../classroom/features.js"); } catch (e) { return null; }
})();
var path = require("path");
// The read side of the store keeps a cached projection of the index (it is
// rebuilt only when the file moves), so checking an anchor on the save path
// does not re-parse the whole index for every figure a message mentions.
var assetsIndex = null;
try {
  assetsIndex = require("./index.js");
} catch (_) {
  assetsIndex = null;
}

var MAX_ORDERS_PER_MESSAGE = 4;
var MAX_SVG_BYTES = 96 * 1024;

// ```svg fence — the tutor draws the figure itself.
var SVG_FENCE_RE = /```svg[ \t]*\r?\n([\s\S]*?)```/g;
var SVG_TITLE_RE = /<!--\s*title:\s*([^>]*?)\s*-->/i;
// An interactive teaching animation: a self-contained HTML document whose
// `window.__frame(t)` redraws the figure deterministically at time t.  The
// server wraps it with the control bar, so the tutor only has to write the
// animation itself.
var INTERACTION_FENCE_RE = /```interaction[ \t]*\r?\n([\s\S]*?)```/g;
var INTERACTION_TITLE_RE = /<!--\s*title:\s*([^>]*?)\s*-->/i;
// A markdown image that points at an asset: `![alt](asset://<id>)` for a figure,
// `![alt](interactive://<id>)` for an animation.  The id is matched loosely on
// purpose — a *made up* id (`ast_new`) has to be caught too, not only a
// well-formed one that happens to be missing.  The alt may carry one level of
// square brackets (`图 [12-7a] 调用`), and markdown's optional title after the
// id is swallowed with the anchor.
var ASSET_IMAGE_RE = /!\[((?:[^\[\]]|\[[^\]\n]*\])*)\]\((?:asset|interactive):\/\/([^)\s]+)(?:\s+[^)]*)?\)/g;

// NOTE: this module must never mint content for an assistant message.
//
// The client creates the assistant bubble *before* the stream starts and
// persists it optimistically (POST /api/conversations with content: ""), so an
// empty assistant message on disk is a normal transient state — it is the
// placeholder of the turn that is still running, not a broken reply.
//
// Writing any text into that placeholder turns it into a *durable* reply for
// lib/reading/auto-advance.js: durableAssistantMessageId() picks the last
// assistant message with non-empty content, and beginTurn() then rejects the
// next turn with STALE_TURN "Parent assistant message is stale" because the
// client sent parentAssistantMessageId=null while the server now believes the
// placeholder is the authoritative parent. That regression shipped in 4a6e5cf
// (an empty-reply fallback line) and broke the first turn of every new
// classroom session on 2026-11-15.
//
// So: sanitize what is there, materialize what was ordered, and leave an
// empty bubble empty.

function log(message) {
  console.log("[assets] " + message);
}

function warn(message) {
  console.warn("[assets] " + message);
}

function parseRect(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  var parts = raw.split(",").map(function (piece) { return Number(piece.trim()); });
  if (parts.length !== 4) return { invalid: "rect needs 4 numbers" };
  if (parts.some(function (value) { return !Number.isFinite(value); })) return { invalid: "rect has a non-number" };
  var box = [parts[0], parts[1], parts[2], parts[3]];
  if (box.some(function (value) { return value < 0 || value > 1; })) return { invalid: "rect values outside 0..1" };
  var width = box[2] - box[0];
  var height = box[3] - box[1];
  if (width <= 0 || height <= 0) return { invalid: "rect has no area" };
  if (width < 0.03 || height < 0.03) return { invalid: "rect thinner than 3%" };
  return { value: box };
}

// A drawn diagram must survive being served as <img src>: no scripts, a viewBox so
// it scales, and a small size so the whole thing stays inline.
function validateSvgSource(source) {
  var raw = String(source || "").trim();
  if (!raw) return { invalid: "empty" };
  var start = raw.search(/<svg[\s>]/i);
  if (start < 0) return { invalid: "not an <svg> root" };
  // A data-URI <img> (and the live renderer) holds the SVG document and nothing else:
  // both prose and the `<!-- title: … -->` comment the guide asks for make the payload
  // decode to naturalWidth 0, so cut to the root and put only the adjacent title back.
  var lead = /(?:(?:<\?xml[^>]*\?>\s*|<!--[\s\S]*?-->\s*)+)$/i.exec(raw.slice(0, start));
  var prefix = lead ? lead[0] : "";
  var close = raw.lastIndexOf("</svg>");
  if (close < start) return { invalid: "unclosed <svg>" };
  var svg = prefix + raw.slice(start, close + 6);
  if (!/\sviewBox\s*=/.test(svg)) return { invalid: "no viewBox" };
  if (Buffer.byteLength(svg, "utf8") > MAX_SVG_BYTES) return { invalid: "larger than 96 KB" };
  if (/<script[\s>]/i.test(svg)) return { invalid: "contains <script>" };
  // The namespace is required; models omit it.
  if (svg.indexOf("xmlns") < 0) {
    svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return { value: svg };
}

function anchorMarkdown(alt, id) {
  var label = String(alt || "").replace(/[[\]]/g, "").trim() || "插图";
  return "![" + label + "](asset://" + id + ")";
}

// The interactive artifact is framed by the client instead of being inlined as
// an image, so it carries its own scheme.
function interactiveAnchorMarkdown(alt, id) {
  var label = String(alt || "").replace(/[[\]]/g, "").trim() || "交互动画";
  return "![" + label + "](interactive://" + id + ")";
}

// The label a text placeholder carries: the alt without its square brackets,
// "插图" when the model left the alt empty.
function placeholderLabel(alt) {
  return String(alt || "").replace(/[[\]]/g, "").trim() || "插图";
}

// A scope is usable only when it resolves to a concrete assets directory: the
// project root and the account (which decides the profiles root) must both be
// known.  An unsure scope must not degrade a real anchor, so the guard stands
// down instead of guessing.
function scopeResolves(scope) {
  if (!scope) return false;
  try {
    if (!scope.projectRoot && !process.env.PROJECT_ROOT) return false;
    var resolved = store.resolveScope(scope);
    return !!resolved.accountId;
  } catch (_) {
    return false;
  }
}

// The index row for an id, or null.  A malformed id never reaches the disk.
function assetRecord(id, scope) {
  if (typeof id !== "string" || !store.ASSET_ID_RE.test(id)) return null;
  try {
    if (assetsIndex && typeof assetsIndex.get === "function") return assetsIndex.get(id, scope) || null;
    return store.getAssetRecord(id, scope) || null;
  } catch (_) {
    return null;
  }
}

// True when the id names an asset that really exists: an index row *and* the
// file behind it.  A row without a file still renders as a broken image, so
// both are needed.
function assetFileExists(id, scope) {
  var record = assetRecord(id, scope);
  if (!record) return false;
  var extension = record.kind === "svg" ? "svg" : record.kind === "interactive" ? "html" : "png";
  var file = store.resolveAssetFile(id, extension, scope);
  return !!(file.stat && file.stat.isFile());
}

// Does the id exist anywhere the client can reach it?  The client resolves a
// bare `asset://<id>` across the account's worlds (lib/assets/http.js), so an
// anchor that belongs to another world is still a working hyperlink and must
// not be degraded.  Never throws.
function assetExists(id, scope) {
  try {
    if (assetFileExists(id, scope)) return true;
  } catch (_) {
    // an unreadable scope falls through to the cross-world lookup
  }
  try {
    var found = store.findAssetScope(id, { projectRoot: scope.projectRoot, accountId: scope.accountId });
    if (!found) return false;
    return assetFileExists(id, found);
  } catch (_) {
    return false;
  }
}

// Output-side repair: an anchor that names nothing becomes the guide's
// `[图片: …]` shorthand, so the client shows a text placeholder instead of a
// broken image (2026-11-15: the tutor wrote `asset://ast_new`, a placeholder id
// of its own making, and the client rendered a broken picture).
//
// Only *removal* happens here — a valid anchor is left byte-identical and no
// content is ever written into a message (see the note at the top of this
// file).  Never throws.
function downgradeMissingAssets(text, ctx) {
  if (typeof text !== "string" || !text) return text;
  if (text.indexOf("asset://") < 0 && text.indexOf("interactive://") < 0) return text;
  ctx = ctx || {};
  var scope = ctx.scope;
  if (!scope) return text;
  var usable = ctx.scopeUsable;
  if (usable === undefined) usable = scopeResolves(scope);
  if (!usable) return text;
  var presence = ctx.assetPresence || (ctx.assetPresence = Object.create(null));
  var created = ctx.createdIds || null;
  return text.replace(ASSET_IMAGE_RE, function (full, alt, id) {
    try {
      // An asset this very save just created is real by definition.
      if (created && created[id]) return full;
      if (!(id in presence)) presence[id] = assetExists(id, scope);
      if (presence[id]) return full;
      return "[图片: " + placeholderLabel(alt) + "]";
    } catch (_) {
      return full;
    }
  });
}

// Resolves one ```interaction fence into an asset + anchor.  The animation the
// tutor wrote is wrapped with the control bar (play / step / scrub / speed) by
// lib/assets/interactive-runtime.js, then stored as an `interactive` asset.
async function resolveInteractionOrder(order, ctx) {
  var check = interactiveRuntime.validateInteractiveHtml(order.source);
  if (check.invalid) {
    warn("interaction order rejected (" + check.invalid + ")");
    return null;
  }
  var wrapped = interactiveRuntime.wrapInteractiveHtml(check.value);
  if (!wrapped) {
    warn("interaction order could not be wrapped");
    return null;
  }
  var created = await store.createAsset({
    kind: "interactive",
    htmlSource: wrapped,
    svgTitle: order.title || null,
    caption: order.title || null,
    scope: ctx.scope,
  });
  // The id exists from here on, so the anchor guard must not go looking for it.
  if (ctx && ctx.createdIds) ctx.createdIds[created.assetId] = true;
  return interactiveAnchorMarkdown(order.title || "交互动画", created.assetId);
}

// Resolves one ```svg fence into an asset + anchor.
async function resolveSvgOrder(order, ctx) {
  var check = validateSvgSource(order.source);
  if (check.invalid) {
    warn("svg order rejected (" + check.invalid + ")");
    return null;
  }
  var created = await store.createAsset({
    kind: "svg",
    svgSource: check.value,
    svgTitle: order.title || null,
    caption: order.title || null,
    scope: ctx.scope,
  });
  // The id exists from here on, so the anchor guard must not go looking for it.
  if (ctx && ctx.createdIds) ctx.createdIds[created.assetId] = true;
  return anchorMarkdown(order.title || "示意图", created.assetId);
}

// Rewrites every order in one message body.  Never throws.
async function materializeText(text, ctx) {
  if (typeof text !== "string") return text;
  if (text.indexOf("```svg") < 0 && text.indexOf("```interaction") < 0) return text;
  ctx = ctx || {};
  ctx.scope = ctx.scope || { profileId: ctx.profileId, worldId: ctx.worldId, projectRoot: ctx.projectRoot };
  ctx.attempted = ctx.attempted || { count: 0 };
  ctx.createdIds = ctx.createdIds || Object.create(null);

  var out = text;
  var match;

  var svgOrders = [];
  SVG_FENCE_RE.lastIndex = 0;
  while ((match = SVG_FENCE_RE.exec(out)) !== null) {
    var body = match[1];
    var titleMatch = SVG_TITLE_RE.exec(body);
    svgOrders.push({
      full: match[0],
      title: titleMatch ? titleMatch[1] : "",
      source: titleMatch ? body.replace(SVG_TITLE_RE, "").trim() : body.trim(),
    });
  }
  for (var j = 0; j < svgOrders.length; j += 1) {
    if (ctx.attempted.count >= MAX_ORDERS_PER_MESSAGE) break;
    ctx.attempted.count += 1;
    try {
      var svgReplacement = await resolveSvgOrder(svgOrders[j], ctx);
      if (svgReplacement) out = out.replace(svgOrders[j].full, svgReplacement);
    } catch (error) {
      warn("svg order failed: " + (error && (error.message || error.code)));
    }
  }

  var interactionOrders = [];
  INTERACTION_FENCE_RE.lastIndex = 0;
  while ((match = INTERACTION_FENCE_RE.exec(out)) !== null) {
    var interactionBody = match[1];
    var interactionTitle = INTERACTION_TITLE_RE.exec(interactionBody);
    interactionOrders.push({
      full: match[0],
      title: interactionTitle ? interactionTitle[1] : "",
      source: interactionTitle ? interactionBody.replace(INTERACTION_TITLE_RE, "").trim() : interactionBody.trim(),
    });
  }
  for (var k = 0; k < interactionOrders.length; k += 1) {
    if (ctx.attempted.count >= MAX_ORDERS_PER_MESSAGE) break;
    ctx.attempted.count += 1;
    try {
      var interactionReplacement = await resolveInteractionOrder(interactionOrders[k], ctx);
      if (interactionReplacement) out = out.replace(interactionOrders[k].full, interactionReplacement);
    } catch (error) {
      warn("interaction order failed: " + (error && (error.message || error.code)));
    }
  }
  return out;
}

// The learner can state a standing rule mid-lesson ("原文 然后换行写译文").
// The agreement store used to learn such a rule only from the end-of-class
// note, one lesson too late; here it is captured in the very turn it is said
// (plan R3.2).  Only the learner's own words of this turn are mined, and a
// failure never breaks the save.
function resolveAgreementWorldDir(scope) {
  var profileId = AgreementStore.safeSegment(scope && scope.profileId);
  var worldId = AgreementStore.safeSegment(scope && scope.worldId);
  if (!profileId || !worldId) return "";
  var root = process.env.PROJECT_ROOT ? path.resolve(process.env.PROJECT_ROOT) : "";
  if (!root) return "";
  var accountStore = global.__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__;
  var accountId = accountStore && typeof accountStore.getAccountId === "function"
    ? AgreementStore.safeSegment(accountStore.getAccountId())
    : "";
  if (!accountId) return "";
  return path.join(root, "accounts", accountId, "profiles", profileId, "worlds", worldId);
}

// True when this world's render rules ask for the quoted original in bold
// ("原文这里你可以加点 Markdown 效果").  Missing store, missing rule or an
// unreadable file all mean "no emphasis", never a failed save.
function wantsBoldOriginal(scope) {
  try {
    if (!AgreementStore || typeof AgreementStore.readFormatRules !== "function") return false;
    var worldDir = resolveAgreementWorldDir(scope);
    if (!worldDir) return false;
    var rules = AgreementStore.readFormatRules(worldDir) || [];
    for (var i = 0; i < rules.length; i += 1) {
      if (rules[i] && rules[i].key === "citation.emphasizeOriginal") return rules[i].value === true;
    }
  } catch (e) {
    return false;
  }
  return false;
}

function captureLearnerAgreements(conversation, scope) {
  if (!ClassroomFeatures || !AgreementStore) return;
  try {
    if (!ClassroomFeatures.isEnabled("AGREEMENT_ON_TURN")) return;
  } catch (e) {
    return;
  }
  var learnerText = "";
  for (var i = conversation.messages.length - 1; i >= 0; i -= 1) {
    var message = conversation.messages[i];
    if (!message || message.role !== "user") continue;
    if (typeof message.content === "string" && message.content.trim()) {
      learnerText = message.content;
      break;
    }
  }
  if (!learnerText) return;
  var worldDir = resolveAgreementWorldDir(scope);
  if (!worldDir) return;
  var outcome = AgreementStore.captureTurnAgreements(worldDir, learnerText, { source: "learner turn" });
  if (outcome && outcome.error) {
    warn("agreement capture failed: " + (outcome.error && outcome.error.message));
    return;
  }
  if (outcome && outcome.added && outcome.added.length) {
    log("captured " + outcome.added.length + " learner agreement(s) in this turn");
  }
}

// Walks a conversation object in place: only assistant messages carry orders, and
// only string content (a structured/image part list has nowhere to put markdown).
async function materializeConversation(conversation, ctx) {
  if (!conversation || !Array.isArray(conversation.messages)) return { rewritten: 0 };
  ctx = ctx || {};
  var scope = {
    projectRoot: ctx.projectRoot,
    profileId: ctx.profileId || conversation.profileId,
    worldId: ctx.worldId || conversation.worldId,
    accountId: ctx.accountId,
  };
  captureLearnerAgreements(conversation, scope);
  var attempted = { count: 0 };
  var messageCtx = {
    scope: scope,
    attempted: attempted,
    // The ids this save creates: real by definition, so the anchor guard below
    // must not go looking for them.
    createdIds: Object.create(null),
    // Per-save memo of "does this id exist", so one message with three
    // anchors reads the index once, not three times.
    assetPresence: Object.create(null),
    scopeUsable: scopeResolves(scope),
  };
  var rewritten = 0;
  var materialized = 0;
  var downgraded = 0;
  // The world's render rule is read once per save, not once per message.
  var boldOriginal = wantsBoldOriginal(scope);
  for (var i = 0; i < conversation.messages.length; i += 1) {
    var message = conversation.messages[i];
    if (!message) continue;
    if (message.role !== "assistant" || typeof message.content !== "string") continue;
    // Repair degenerate output before anything else reads it: consecutive
    // repetition loops, stray model tags, repeated paragraphs and runaway
    // length (see outputs/classroom-error-audit-2026-11-12.md §14). Healthy
    // replies come back byte-identical, so this cannot change a normal
    // conversation.
    var clean = ReplySanitizer.sanitizeReply(message.content);
    if (clean.changed) {
      warn("sanitized degenerate reply (" + clean.reasons.join(",") + ")");
      message.content = clean.text;
      rewritten += 1;
    }
    // Canonical citation shape on the write path (plan review P6): the saved
    // message carries the one canonical quote shape ("原文（第 N 页）：… /
    // 译文：…").  On by default (kill switch SOCRATOPIA_REPAIR_REWRITE=0) —
    // a rewritten message differs from the text the learner saw, and the turn
    // log has to carry the repair label for that difference to be reconcilable.
    if (Citation && ClassroomFeatures) {
      var rewriteOn = false;
      try {
        rewriteOn = ClassroomFeatures.isEnabled("REPAIR_REWRITE");
      } catch (e) {
        rewriteOn = false;
      }
      if (rewriteOn && message.content) {
        try {
          var canonical = Citation.normalize(message.content, {
            emphasis: boldOriginal ? "bold" : "",
          });
          if (canonical !== message.content) {
            message.content = canonical;
            rewritten += 1;
          }
        } catch (e) {
          warn("citation normalization failed: " + (e && e.message));
        }
      }
    }
    // An empty assistant message stays empty: it is the client's optimistic
    // placeholder for the turn in flight. Filling it would make it look like
    // an accepted reply to lib/reading/auto-advance.js and break the next
    // turn with "Parent assistant message is stale" (see the note at the top
    // of this file).
    var before = message.content;
    if (before.indexOf("```svg") >= 0 || before.indexOf("```interaction") >= 0) {
      message.content = await materializeText(before, messageCtx);
      if (message.content !== before) {
        rewritten += 1;
        materialized += 1;
      }
    }
    // Output-side repair: an anchor that names nothing must not reach the disk
    // (the client renders it as a broken picture).  A real anchor is untouched,
    // and nothing is ever added to the message.
    var guarded = downgradeMissingAssets(message.content, messageCtx);
    if (guarded !== message.content) {
      message.content = guarded;
      rewritten += 1;
      downgraded += 1;
    }
  }
  if (materialized) log("materialized figure orders in " + materialized + " message(s)");
  if (downgraded) warn("degraded missing asset anchors in " + downgraded + " message(s)");
  return { rewritten: rewritten, materialized: materialized, downgraded: downgraded };
}

// Convenience for tests / one-off calls.
function materialize(messageOrText, ctx) {
  if (typeof messageOrText === "string") return materializeText(messageOrText, ctx);
  return materializeConversation(messageOrText, ctx);
}

module.exports = {
  materialize: materialize,
  materializeText: materializeText,
  materializeConversation: materializeConversation,
  parseRect: parseRect,
  validateSvgSource: validateSvgSource,
  MAX_ORDERS_PER_MESSAGE: MAX_ORDERS_PER_MESSAGE,
  SVG_FENCE_RE: SVG_FENCE_RE,
  INTERACTION_FENCE_RE: INTERACTION_FENCE_RE,
  ASSET_IMAGE_RE: ASSET_IMAGE_RE,
  resolveInteractionOrder: resolveInteractionOrder,
  interactiveAnchorMarkdown: interactiveAnchorMarkdown,
  downgradeMissingAssets: downgradeMissingAssets,
  assetExists: assetExists,
  placeholderLabel: placeholderLabel,
};
