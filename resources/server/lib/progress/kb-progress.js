"use strict";

var fs = require("fs");
var path = require("path");
var Resume = require("../resume/progress-resume.js");
var localAuth = require("../local-request-auth.js");
var ClassroomFeatures = (function () {
  try { return require("../classroom/features.js"); } catch (e) { return null; }
})();
var ClassroomTask = (function () {
  try { return require("./classroom-task.js"); } catch (e) { return null; }
})();
// The window widths live in one place (plan R2.2 / review G2): the visible
// queue of this file, the L2 window and the server-side teaching map must all
// agree, otherwise the prompt says one thing and the code does another.
var WindowPolicy = (function () {
  try { return require("../adaptive/window-policy.js"); } catch (e) { return null; }
})();
var WINDOW = (WindowPolicy && typeof WindowPolicy.resolve === "function")
  ? WindowPolicy.resolve(process.env)
  : null;

function windowCards() {
  return (WINDOW && WINDOW.windowCards > 0) ? WINDOW.windowCards : 3;
}

var MARKER_OPEN = "<!-- kbProgress:";
var MARKER_RE = /<!--\s*kbProgress\s*:(\{[\s\S]*?\})\s*-->/g;
var pageModeNotices = new Set();
var kbUnavailableWarnings = new Set();
var pageWindowCompleteObservations = new Set();
var windowEndSignalObservations = new Set();

// C3 stage 2 gate (flipped ON 2026-12-01). Stage 1, shipped, records the model-reported
// page for textbooks with no concept-card queue so positioning and delta logic
// have a real anchor; "this window is finished" still requires a knowledge base.
// Stage 2 accepts a page-only windowComplete once the taught page reaches
// the end of the loaded window, which lets those textbooks pass the
// pendingAdvance verification. See AUTO_ADVANCE_WINDOW_REPAIR_CHANGELOG.md.
//
// 2026-12-01 开启依据（KUaa 会话 zp7SIMpfbnAgontMXc9LW）：页码账本 44→74 逐轮
// 校验通过、单调不回退、推导标记与回复引用一致；导师教完 45-74 窗口后没有任何
// 合法通道声明「窗口讲完」，只能等学员手动翻页或 12 轮兜底阈值——观测目的已达成。
// 防线不变：BUG-0017 只钳位 end+1 且必须显式声明完成；界内/回退校验照常；
// auto-advance 的相邻性检查（不许跳页）与 BUG-0018 的「教学先到窗尾」闸门照常。
var PAGE_LEVEL_WINDOW_COMPLETE_ENABLED = true;

// BUG-0017: a page report exactly one past the window end, paired with an explicit
// windowComplete claim, is the model's only way to say "this window is done" in
// page_only mode. Anything further out stays a rejection so a silent page skip is
// still visible.
var WINDOW_END_SIGNAL_PAGE_OFFSET = 1;

// KUnc hole (2026-11-15): the knowledge base had no card for the learner's
// page (cards for pages 44/45 and 49/50, nothing for 46/47/48), so the queue
// picked the first card inside the loaded window — the p.49 card — and the
// tutor jumped two pages ahead of the learner. Tier 3b in initialQueueIndex
// keeps the tutor at/behind the learner's page when the queue has no card for
// it. MAX_STAY_BEHIND_PAGES bounds how far back that tier may reach, so very
// old material is never pulled back in.
// Kill switch: SOCRATOPIA_KB_STAY_BEHIND=0|false|off restores the old
// "jump to the first card in the window" behaviour.
var MAX_STAY_BEHIND_PAGES = 2;

function stayBehindEnabled() {
  return !/^(?:0|false|off)$/i.test(String(process.env.SOCRATOPIA_KB_STAY_BEHIND || "1"));
}

// The TURN_STATE envelope is a staged rollout (plan R5.3): while the switch is
// off the tutor keeps writing the old six-field marker and the guard only
// observes, so nothing about the lesson changes.
function turnStateEnabled() {
  if (!ClassroomFeatures) return false;
  try {
    return ClassroomFeatures.isEnabled("TURN_STATE_V3");
  } catch (e) {
    return false;
  }
}

// The progress mode of a textbook ("kb" | "page_only" | "kb_broken"), never
// throwing: the turn guard needs it to know whether an envelope is expected
// at all (plan review G5/P4).
function loadedModeSafe(textbookDir) {
  try {
    var loaded = loadQueue(textbookDir);
    return loaded && loaded.mode ? loaded.mode : "kb";
  } catch (e) {
    return "kb";
  }
}

// Leaves the authoritative reading window of this turn behind for the next
// turn of the same conversation (plan R2.3 / review G3).  The L2 window is
// built inside the compiled chat route, which cannot be handed a snapshot
// argument, so the bridge is a small global cache: the previous turn writes,
// the next turn reads.
function cacheReadingSnapshot(conversationId, range) {
  if (!conversationId || !range || !range.startPage) return;
  try {
    global.__READING_SNAPSHOT_CACHE__ = global.__READING_SNAPSHOT_CACHE__ || { at: {} };
    var cache = global.__READING_SNAPSHOT_CACHE__;
    var id = String(conversationId);
    // 2026-11-30（P3）：快照同时携带 lastTaughtPage，下一轮 l2-window 用它
    // 给锚点设硬下限（页记忆只许前进，不许把锚点拖回已验证进度之前）。
    cache[id] = { startPage: range.startPage, endPage: range.endPage, lastTaughtPage: Number(range.lastTaughtPage) || 0, at: Date.now() };
    cache.at[id] = Date.now();
    // Keep the cache small: a long-lived server sees many conversations.
    var keys = Object.keys(cache).filter(function (key) { return key !== "at"; });
    if (keys.length > 64) {
      keys.sort(function (a, b) { return (cache[a].at || 0) - (cache[b].at || 0); })
        .slice(0, 16)
        .forEach(function (key) { delete cache[key]; delete cache.at[key]; });
    }
  } catch (e) {
    // The bridge is an optimisation — a reply must never fail because of it.
  }
}

function warnOnce(bucket, key, message, detail) {
  if (bucket.has(key)) return;
  bucket.add(key);
  if (bucket.size > 500) bucket.clear();
  console.warn(message, detail);
}

// —— 2026-11-30 回讲事故加固（R0-1/R0-2/R1-1/R1-3，方案见 docs/reviews/2026-11-30-推进链路加固方案.html）——
// 四个开关全部默认开、可单独关，对齐 citation 两条链的 kill-switch 惯例。
function derivedMarkerEnabled() { return String(process.env.SOCRATOPIA_DERIVED_MARKER || "1") !== "0"; }
function questionRailEnabled() { return String(process.env.SOCRATOPIA_QUESTION_RAIL || "1") !== "0"; }
function answerChannelEnabled() { return String(process.env.SOCRATOPIA_ANSWER_CHANNEL || "1") !== "0"; }
function cursorDriftEnabled() { return String(process.env.SOCRATOPIA_CURSOR_DRIFT || "1") !== "0"; }

// 只读一张概念卡（不触发 loadQueue 的全量读取），任何失败都返回 null。
function readCardFileSafe(textbookDir, conceptId) {
  try {
    if (!textbookDir || !conceptId) return null;
    var file = path.join(String(textbookDir), "knowledge_base", "cards", String(conceptId) + ".json");
    var card = JSON.parse(fs.readFileSync(file, "utf-8"));
    return card && typeof card === "object" ? card : null;
  } catch (e) {
    return null;
  }
}

function firstSourcePage(card) {
  var pages = card && card.source_pages;
  return Array.isArray(pages) && pages.length ? normalizePage(pages[0]) : 0;
}

// R0-2：模型忘写 kbProgress 标记时，从回复引用过的页码推导一份保守 marker ——
// 只记页（取窗口内被引用的最大页），绝不记概念完成，然后照常过 validateProgressMarker
// 的全部校验。两条额外保险：越界被 validate 拒；回讲（被引最大页 < 已验证教到页）
// 直接不推导，退回 missing_marker —— 页码游标绝不回走。最坏情况从「整轮白讲」
// 变成「页码可能多记一页」。
function deriveMarkerFromReply(responseText, opts) {
  opts = opts || {};
  var start = normalizePage(opts.loadedRange && opts.loadedRange.startPage);
  var end = normalizePage(opts.loadedRange && opts.loadedRange.endPage);
  if (!start || !end) return null;
  var text = stripProgressMarkers(String(responseText || ""));
  var page = 0;
  var match;
  // 2026-12-01 漏检：导师实际写法多为裸写法（「41 页」「教材 44 页」「到 44 页」，
  // 不带「第」字），旧正则要求「第 N 页」/「p. N」，全部漏匹配 ⇒ 推导返回 null ⇒
  // 整轮退回 missing_marker（KUaa 回讲事故复盘 docs/reviews/2026-12-01-推导标记页码漏检与拒签话术外泄.html）。
  // 裸写法天然涵盖「第 44 页」（其中包含「44 页」），窗口界内过滤与回讲不推导两道保险不变。
  var re = /(\d+)\s*页|p\.\s*(\d+)/gi;
  while ((match = re.exec(text)) !== null) {
    var n = normalizePage(match[1] || match[2]);
    if (n && n >= start && n <= end && n > page) page = n;
  }
  if (!page) return null;
  var state = opts.state || {};
  var sameLesson = String(state.sourceConversationId || "") === String(opts.conversationId || "");
  var previousPage = sameLesson ? normalizePage(state.lastTaughtPage || state.currentPage) : 0;
  if (previousPage && page < previousPage) return null;
  return {
    schemaVersion: 1,
    textbookId: String(opts.textbookId || ""),
    sourceConversationId: String(opts.conversationId || ""),
    activeConceptId: String(state.activeConceptId || ""),
    nextConceptId: state.nextConceptId != null ? String(state.nextConceptId) : null,
    newlyCompletedConceptIds: [],
    lastTaughtPage: page
  };
}

// R1-1 观察式记账（关键词通道）：学员用自己的话答出当前概念卡自测题的要点，
// 也算一次概念检查 —— 与「收尾问句点名」通道并列，任一成真即计数。
// 语义判定通道（M3.1-Flash，约 ¥0.002/轮）按成本护栏不实现、不默认启用。
function answerKeywords(text) {
  var value = String(text || "").toLowerCase();
  var latin = {};
  (value.match(/[a-z_][a-z0-9_]{2,}/g) || []).forEach(function (token) { latin[token] = true; });
  var trigrams = {};
  value.replace(/[^一-鿿]+/g, " ").split(/\s+/).forEach(function (run) {
    for (var i = 0; i + 3 <= run.length; i++) trigrams[run.slice(i, i + 3)] = true;
  });
  return { latin: Object.keys(latin), trigrams: Object.keys(trigrams) };
}

function answerMatchesCard(userText, card) {
  var haystack = String(userText || "").toLowerCase();
  if (!isSubstantiveAnswer(userText) || !card) return false;
  var pairs = Array.isArray(card.qa_pairs) ? card.qa_pairs : [];
  for (var i = 0; i < pairs.length; i++) {
    var kws = answerKeywords(pairs[i] && pairs[i].a);
    var latinHits = 0;
    kws.latin.forEach(function (token) { if (haystack.indexOf(token) >= 0) latinHits++; });
    var trigramHits = 0;
    kws.trigrams.forEach(function (gram) { if (haystack.indexOf(gram) >= 0) trigramHits++; });
    // 两个独立证据才算命中：两个拉丁标识符，或一个标识符 + 一个三字片段，或两个三字片段。
    if (latinHits >= 2) return true;
    if (latinHits >= 1 && trigramHits >= 1) return true;
    if (trigramHits >= 2) return true;
  }
  return false;
}

// R1-3：drift 指标 + 看门狗。每轮把「游标页 vs 已验证教到页」追加到
// logs/cursor-drift.jsonl（纯观测）；同一会话连续 3 轮滞后或记账失败 ⇒ console.warn
// 并给出对账命令。任何失败都吞掉：观测绝不能让回复出错。
var CURSOR_DRIFT_LOG = "cursor-drift.jsonl";
var cursorDriftStreaks = Object.create(null);
function noteCursorDrift(context, info) {
  try {
    if (!cursorDriftEnabled()) return;
    var paths = context && context.paths;
    if (!paths || !paths.textbookDir) return;
    var committed = info && info.committed || {};
    var state = Resume.readState(paths.textbookDir) || {};
    var activeId = String(state.activeConceptId || "");
    var cursorFirstPage = activeId ? firstSourcePage(readCardFileSafe(paths.textbookDir, activeId)) : 0;
    var lastTaughtPage = normalizePage(state.lastTaughtPage) || normalizePage(state.currentPage) || 0;
    var drift = cursorFirstPage && lastTaughtPage ? lastTaughtPage - cursorFirstPage : 0;
    var lagging = drift > 1;
    var commitReason = committed.ok ? "ok" : String(committed.reason || "unknown");
    var telemetry = RejectionTelemetry && typeof RejectionTelemetry.appendJsonl === "function" ? RejectionTelemetry : null;
    var row = {
      time: new Date().toISOString(),
      conversationId: String(paths.conversationId || ""),
      textbookId: String(paths.textbookId || ""),
      activeConceptId: activeId,
      cursorFirstPage: cursorFirstPage,
      lastTaughtPage: lastTaughtPage,
      drift: drift,
      laggingCard: lagging,
      commitReason: commitReason,
      derivedMarker: !!(info && info.derivedMarker),
      questionRail: !!(info && info.questionRail)
    };
    if (telemetry) telemetry.appendJsonl(CURSOR_DRIFT_LOG, row);
    var key = String(paths.conversationId || paths.textbookDir);
    var streak = cursorDriftStreaks[key] || { count: 0, warned: false };
    if (lagging || !committed.ok) {
      streak.count += 1;
      if (streak.count >= 3 && !streak.warned) {
        streak.warned = true;
        var command = "node tools/repair-concept-cursor.js --world=" + String(context.body && context.body.worldId || "?") +
          " --textbook=" + String(paths.textbookId || "?");
        console.warn("[kb-progress][cursor-drift] 概念游标连续 " + streak.count + " 轮异常（lagging=" + lagging +
          "，commit=" + commitReason + "，游标第 " + cursorFirstPage + " 页 / 已验证教到第 " + lastTaughtPage +
          " 页）。诊断：" + command + "；修复：" + command + " --apply");
        if (telemetry) telemetry.appendJsonl(CURSOR_DRIFT_LOG, Object.assign({ type: "watchdog", command: command }, row));
      }
    } else {
      streak.count = 0;
      streak.warned = false;
    }
    cursorDriftStreaks[key] = streak;
  } catch (e) {
    // 观测绝不能让回复出错。
  }
}

// C3 stage 1: no usable concept-card queue (never built, or build not done)
// switches to page-level progress instead of dropping every marker.
function warnPageOnlyMode(textbookId, conversationId, mode) {
  warnOnce(pageModeNotices, String(textbookId || "") + "\u001f" + String(conversationId || ""),
    "[kb-progress][C3] 教材没有可用的概念卡队列，已切换为页级进度模式（只记录位置，不判定窗口完成）", {
      textbookId: textbookId,
      conversationId: conversationId,
      mode: mode,
      cause: "loadQueue 找不到可用的 knowledge_base（未构建，或 build_status.state !== done）",
      effect: "lastTaughtPage / currentPage 现在可以提交，窗口定位头会显示真实页码；windowComplete 在报到窗口末页时提交（阶段二已于 2026-12-01 开启）",
      stage2: "阶段二已开启：lastTaughtPage >= 窗口末页时提交 windowComplete，下一轮即可通过 pendingAdvance 验证换窗",
    });
}

// Data exists but cannot be used: a real failure, keep rejecting loudly.
function warnKbUnavailable(textbookId, conversationId) {
  warnOnce(kbUnavailableWarnings, String(textbookId || "") + "\u001f" + String(conversationId || ""),
    "[kb-progress] 知识库数据存在但不可用（empty_queue / kb_broken）：进度标记继续拒签", {
      textbookId: textbookId,
      conversationId: conversationId,
      cause: "knowledge_base/ 目录存在，但 index.json / teaching_map.json 读不出来，或卡片全部对不上（loadQueue 判定 kb_broken）",
      background: "这是知识库构建或蒸馏损坏，不是「从未构建」；按页级降级会掩盖真实故障，因此保持拒签",
      harm: "该教材的 lastTaughtPage / windowComplete 无法提交，PDF 的 pendingAdvance 无法通过验证",
      workaround: "重建知识库；期间可依赖显式跳页（/api/jump-page）与窗口定位头",
    });
}

// Stage 2 observation: the model claims it finished the whole loaded window.
// Logged once per (textbook, conversation, range) so the decision to enable
// stage 2 has data instead of guesswork.
function notePageWindowCompleteCandidate(textbookId, conversationId, loadedRange) {
  loadedRange = loadedRange || {};
  var range = String(loadedRange.startPage) + "-" + String(loadedRange.endPage);
  warnOnce(pageWindowCompleteObservations, String(textbookId || "") + "\u001f" + String(conversationId || "") + "\u001f" + range,
    "[kb-progress][C3] 页级进度已讲到窗口末页（阶段二未放行本轮，仅观测）", {
      textbookId: textbookId,
      conversationId: conversationId,
      loadedRange: range,
      meaning: "阶段二开启后（2026-12-01 起默认开启）本轮即提交 windowComplete 并通过 pendingAdvance 验证；此提示仅在未放行时出现",
    });
}

function normalizePage(value) {
  var page = Number(value);
  return Number.isFinite(page) && page > 0 ? Math.floor(page) : null;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf-8")); } catch (e) { return null; }
}

function parseLoadedRangeText(text) {
  var match = String(text || "").match(/<!--\s*startPage:\s*(\d+)\s+endPage:\s*(\d+)[^>]*-->/i);
  if (!match) return null;
  var startPage = normalizePage(match[1]);
  var endPage = normalizePage(match[2]);
  if (!startPage || !endPage || endPage < startPage) return null;
  return { startPage: startPage, endPage: endPage };
}

function conversationReadingPath(paths) {
  if (!paths || !paths.worldDir || !paths.conversationId) return null;
  return path.join(paths.worldDir, "conversations", paths.conversationId, "current_reading.md");
}

function resolveLoadedRange(paths, state, overrideRange) {
  var overrideStart = normalizePage(overrideRange && overrideRange.startPage);
  var overrideEnd = normalizePage(overrideRange && overrideRange.endPage);
  if (overrideStart && overrideEnd && overrideEnd >= overrideStart) {
    return { startPage: overrideStart, endPage: overrideEnd, source: "response" };
  }
  var readingPath = conversationReadingPath(paths);
  if (readingPath) {
    try {
      var fromConversation = parseLoadedRangeText(fs.readFileSync(readingPath, "utf-8"));
      if (fromConversation) return Object.assign(fromConversation, { source: "conversation_current_reading" });
    } catch (e) {}
  }
  var loaded = state && state.loadedCursor || {};
  var startPage = normalizePage(loaded.startPage || state && (state.currentPage || state.lastTaughtPage));
  var endPage = normalizePage(loaded.endPage || loaded.startPage || state && (state.currentPage || state.lastTaughtPage));
  return startPage && endPage && endPage >= startPage
    ? { startPage: startPage, endPage: endPage, source: "progress_state" }
    : null;
}

function parseProgressMarker(text) {
  text = String(text || "");
  var found = null;
  var match;
  MARKER_RE.lastIndex = 0;
  while ((match = MARKER_RE.exec(text)) !== null) {
    try {
      var parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === "object") found = parsed;
    } catch (e) {}
  }
  return found;
}

function stripProgressMarkers(text) {
  return String(text || "")
    .replace(/<!--\s*(?:kbProgress|mdProgress|TURN_STATE)\s*:[\s\S]*?-->/g, "")
    .trimEnd();
}

function createStreamStripper() {
  var buffer = "";
  var dropping = false;

  function commentPrefixLength(value) {
    var open = "<!--";
    for (var len = Math.min(open.length - 1, value.length); len > 0; len--) {
      if (value.endsWith(open.slice(0, len))) return len;
    }
    return 0;
  }

  function closePrefixLength(value) {
    var close = "-->";
    for (var len = Math.min(close.length - 1, value.length); len > 0; len--) {
      if (value.endsWith(close.slice(0, len))) return len;
    }
    return 0;
  }

  function classifyCandidate(value) {
    if (!value.startsWith("<!--")) return "none";
    var rest = value.slice(4).replace(/^\s+/, "");
    var names = ["kbProgress", "mdProgress", "TURN_STATE"];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (name.startsWith(rest)) return "partial";
      if (rest.startsWith(name)) {
        var afterName = rest.slice(name.length);
        if (!afterName || /^\s*$/.test(afterName)) return "partial";
        if (/^\s*:/.test(afterName)) return "marker";
      }
    }
    return "none";
  }

  return {
    push: function (chunk) {
      buffer += String(chunk || "");
      var out = "";
      for (;;) {
        if (dropping) {
          var close = buffer.indexOf("-->");
          if (close < 0) {
            var closeKeep = closePrefixLength(buffer);
            buffer = closeKeep ? buffer.slice(-closeKeep) : "";
            return out;
          }
          buffer = buffer.slice(close + 3);
          dropping = false;
          continue;
        }
        var markerAt = buffer.indexOf("<!--");
        if (markerAt >= 0) {
          out += buffer.slice(0, markerAt);
          buffer = buffer.slice(markerAt);
          var classification = classifyCandidate(buffer);
          if (classification === "partial") return out;
          if (classification === "marker") {
            buffer = buffer.slice(buffer.indexOf(":") + 1);
            dropping = true;
            continue;
          }
          out += buffer.slice(0, 1);
          buffer = buffer.slice(1);
          continue;
        }
        var keep = commentPrefixLength(buffer);
        if (keep) {
          out += buffer.slice(0, -keep);
          buffer = buffer.slice(-keep);
        } else {
          out += buffer;
          buffer = "";
        }
        return out;
      }
    },
    flush: function () {
      if (dropping) { buffer = ""; return ""; }
      var out = buffer;
      buffer = "";
      return out;
    },
  };
}

// mode:
//   "kb"        — a usable concept-card queue was built
//   "page_only" — no knowledge base was ever built (or the build is not done);
//                 page-level progress is legitimate, see validatePageMarker
//   "kb_broken" — knowledge-base data exists but cannot be used; keep rejecting
function loadQueue(textbookDir) {
  var kbDir = path.join(String(textbookDir || ""), "knowledge_base");
  var status = readJson(path.join(kbDir, "build_status.json"));
  if (status && (status.state !== "done" || status.activationEligible === false)) {
    return { mode: "page_only", queue: [], cardMap: {}, teachingMap: null };
  }
  var teachingMap = readJson(path.join(kbDir, "teaching_map.json"));
  var index = readJson(path.join(kbDir, "index.json"));
  if (!teachingMap || !index) {
    return { mode: status && status.state === "done" ? "kb_broken" : "page_only", queue: [], cardMap: {}, teachingMap: teachingMap };
  }
  var summaries = Array.isArray(index.cards) ? index.cards : [];
  var cardMap = {};
  summaries.forEach(function (summary) {
    var id = summary && summary.concept_id;
    if (!id) return;
    var full = readJson(path.join(kbDir, "cards", id + ".json")) || summary;
    cardMap[String(id)] = full;
    if (full.title) cardMap[String(full.title)] = full;
  });

  var phaseGroups = [];
  if (Array.isArray(teachingMap.sequence)) phaseGroups.push({ segmentIndex: 0, sequence: teachingMap.sequence });
  if (Array.isArray(teachingMap.segments)) {
    teachingMap.segments.forEach(function (segment, segmentIndex) {
      if (segment && Array.isArray(segment.sequence)) phaseGroups.push({ segmentIndex: segmentIndex, sequence: segment.sequence });
    });
  }
  var queue = [];
  var globalPhase = 0;
  phaseGroups.forEach(function (group) {
    group.sequence.forEach(function (phase, localPhase) {
      (phase.card_ids || []).forEach(function (cardId, cardIndex) {
        var card = cardMap[String(cardId)] || null;
        if (!card) return;
        queue.push({
          queueIndex: queue.length,
          segmentIndex: group.segmentIndex,
          phaseIndex: globalPhase,
          localPhaseIndex: localPhase,
          cardIndex: cardIndex,
          cardId: String(cardId),
          conceptId: String(card.concept_id || cardId),
          title: String(card.title || cardId),
          sourcePages: Array.isArray(card.source_pages) ? card.source_pages.map(Number) : [],
          card: card,
        });
      });
      globalPhase++;
    });
  });
  return { mode: queue.length ? "kb" : "kb_broken", queue: queue, cardMap: cardMap, teachingMap: teachingMap };
}

function queueAliases(queue) {
  var aliases = {};
  queue.forEach(function (entry, index) {
    [entry.cardId, entry.conceptId, entry.title].forEach(function (value) {
      if (value != null && aliases[String(value)] === undefined) aliases[String(value)] = index;
    });
  });
  return aliases;
}

function completedLookup(state) {
  var done = {};
  (state.completedConceptIds || []).forEach(function (id) { done[String(id)] = true; });
  (state.completedTitles || []).forEach(function (id) { done[String(id)] = true; });
  return done;
}

function entryIntersectsRange(entry, loadedStart, loadedEnd) {
  var pages = entry && entry.sourcePages;
  return !!(loadedStart && loadedEnd && Array.isArray(pages) && pages.length >= 2 &&
    pages[0] <= loadedEnd && pages[pages.length - 1] >= loadedStart);
}

// Tier 3b helper: the newest card that is at/behind the learner's page.
//
// A knowledge base can have a hole right where the learner is (KUnc 2026-11-15:
// cards for pages 44/45 and 49/50, nothing for 46/47/48). The "card covers the
// learner's page" tier then matches nothing, and the "first card inside the
// loaded window" tier jumps the tutor forward to the p.49 card — a forward jump
// that afterwards reports itself as taught and drags the position forward with
// it. When the queue has no card for the learner's page, staying at/behind that
// page is correct; jumping ahead is not.
//
// The card must still belong to the loaded window or to the pages right before
// it (at most MAX_STAY_BEHIND_PAGES before the window start), and it must not
// be more than MAX_STAY_BEHIND_PAGES behind the learner's page. Ties on the end
// page keep the earlier queue entry, so the queue stays contiguous.
function stayBehindIndex(queue, done, page, loadedStart, loadedEnd) {
  if (!stayBehindEnabled()) return null;
  if (!page || !loadedStart || !loadedEnd) return null;
  var bestIndex = null;
  var bestEnd = 0;
  for (var i = 0; i < queue.length; i++) {
    var entry = queue[i];
    if (done[entry.conceptId] || done[entry.cardId] || done[entry.title]) continue;
    var pages = entry.sourcePages;
    if (!Array.isArray(pages) || pages.length < 2) continue;
    var start = pages[0];
    var end = pages[pages.length - 1];
    if (end > page) continue;                                 // ahead of the learner
    if (page - end > MAX_STAY_BEHIND_PAGES) continue;         // too old to teach
    if (start > loadedEnd) continue;                          // outside the window
    if (end < loadedStart - MAX_STAY_BEHIND_PAGES) continue;  // too far before the window
    if (end > bestEnd) { bestIndex = i; bestEnd = end; }       // newest at/behind the page
  }
  return bestIndex;
}

function initialQueueIndex(queue, state, loadedRange, options) {
  options = options || {};
  if (!queue.length) return null;
  var aliases = queueAliases(queue);
  var loadedStart = normalizePage(loadedRange && loadedRange.startPage);
  var loadedEnd = normalizePage(loadedRange && loadedRange.endPage);
  if (state.nextConceptId && aliases[String(state.nextConceptId)] !== undefined) {
    var deferredIndex = aliases[String(state.nextConceptId)];
    if (!loadedStart || !loadedEnd || entryIntersectsRange(queue[deferredIndex], loadedStart, loadedEnd)) return deferredIndex;
  }
  if (state.activeConceptId && aliases[String(state.activeConceptId)] !== undefined) {
    var activeIndex = aliases[String(state.activeConceptId)];
    if (!loadedStart || !loadedEnd || entryIntersectsRange(queue[activeIndex], loadedStart, loadedEnd)) return activeIndex;
  }
  var done = completedLookup(state);
  var page = normalizePage(state.lastTaughtPage || state.currentPage);
  for (var i = 0; i < queue.length; i++) {
    var entry = queue[i];
    if (done[entry.conceptId] || done[entry.cardId] || done[entry.title]) continue;
    var pages = entry.sourcePages;
    if (page && pages.length >= 2 && pages[0] <= page && pages[pages.length - 1] >= page &&
        (!loadedStart || !loadedEnd || entryIntersectsRange(entry, loadedStart, loadedEnd))) return i;
  }
  // Tier 3b — stay behind. Only consulted when the tier above found no card
  // covering the learner's page (the knowledge base has a hole around it):
  // then the newest card at/behind that page is used instead of jumping ahead
  // to the first card inside the loaded window.
  //
  // Skipped when the caller says the page window has just moved
  // (skipStayBehind, passed by prepareProgressContext): a card behind the new
  // window can never pass validateProgressMarker, so re-selecting it would
  // freeze the cursor and reject every marker for the rest of the lesson.
  var stayIndex = options.skipStayBehind ? null : stayBehindIndex(queue, done, page, loadedStart, loadedEnd);
  if (stayIndex !== null) return stayIndex;
  if (loadedStart && loadedEnd) {
    for (var j = 0; j < queue.length; j++) {
      if (entryIntersectsRange(queue[j], loadedStart, loadedEnd)) return j;
    }
  }
  for (var k = 0; k < queue.length; k++) {
    var q = queue[k];
    if (!done[q.conceptId] && !done[q.cardId] && !done[q.title]) return k;
  }
  return queue.length - 1;
}

function loadedCursor(range, previous) {
  previous = previous || {};
  return {
    chunkId: previous.chunkId || "loaded-" + String(range.startPage).padStart(4, "0"),
    ordinal: previous.ordinal || range.startPage,
    startPage: range.startPage,
    endPage: range.endPage,
    updatedAt: new Date().toISOString(),
  };
}

function prepareProgressContext(paths, overrideRange, opts) {
  opts = opts || {};
  if (!paths || !paths.textbookDir) return null;
  var loaded = loadQueue(paths.textbookDir);
  var queue = loaded.queue;
  var state = Resume.readState(paths.textbookDir) || {};
  var range = resolveLoadedRange(paths, state, overrideRange);
  if (!range || !queue.length) return { progressMode: loaded.mode, state: state, loadedRange: range, queue: queue, currentIndex: null, visible: [], exerciseMode: !!opts.exerciseMode, lastRejection: recentMarkerRejection(state, paths.conversationId) };

  if (opts.exerciseMode) {
    // Exercise training (2026-09-13): the learner's exercise queue, not the
    // concept queue, decides the teaching direction. The KB stays searchable
    // as evidence for the current exercise, so this path is read-only: no
    // rebase, no check-counter reset, and no forced next card.
    var exerciseIndex = initialQueueIndex(queue, state, range);
    return {
      progressMode: loaded.mode,
      state: state,
      loadedRange: range,
      queue: queue,
      currentIndex: null,
      activeConceptId: null,
      visible: exerciseIndex === null ? [] : [queue[exerciseIndex]],
      nextConceptId: null,
      forcedFrom: null,
      exerciseMode: true,
    };
  }

  var currentIndex = initialQueueIndex(queue, state, range);
  if (currentIndex === null) return { progressMode: loaded.mode, state: state, loadedRange: range, queue: queue, currentIndex: null, visible: [], exerciseMode: false, lastRejection: recentMarkerRejection(state, paths.conversationId) };
  var current = queue[currentIndex];
  var aliases = queueAliases(queue);
  var oldActiveIndex = state.activeConceptId ? aliases[String(state.activeConceptId)] : undefined;
  var oldActiveInWindow = oldActiveIndex !== undefined && entryIntersectsRange(queue[oldActiveIndex], range.startPage, range.endPage);
  var sameLesson = String(state.sourceConversationId || "") === String(paths.conversationId || "");
  var cursor = state.loadedCursor || {};
  var cursorChanged = normalizePage(cursor.startPage) !== range.startPage || normalizePage(cursor.endPage) !== range.endPage;
  var needsRebase = !sameLesson || !oldActiveInWindow;

  // A current card that does not intersect the loaded window can never pass
  // validateProgressMarker, so rebasing onto the first intersecting card is
  // always the right repair. Tier 3b ("stay behind the learner's page") is
  // meant for a knowledge-base hole *inside* the window, not for a cursor left
  // behind a window that already moved (KUnc 2026-11-24/25: every marker was
  // rejected with current_concept_outside_loaded_range while the learner kept
  // reading 85-87 and the cursor sat on the p.84 card).
  //
  // The cursorChanged check alone is not enough: the previous rebase already
  // wrote loadedCursor = this window, so the next turn sees no change while the
  // active card is still out of window.
  var movedWindow = !entryIntersectsRange(current, range.startPage, range.endPage);
  if (movedWindow) {
    var windowIndex = initialQueueIndex(queue, state, range, { skipStayBehind: true });
    if (windowIndex !== null && windowIndex !== currentIndex &&
        entryIntersectsRange(queue[windowIndex], range.startPage, range.endPage)) {
      console.warn("[kb-progress] cursor outside window: rebasing past the stay-behind card:", {
        conversationId: paths.conversationId,
        stayBehindConceptId: current.conceptId,
        windowConceptId: queue[windowIndex].conceptId,
        loadedRange: range.startPage + "-" + range.endPage,
        rangeSource: range.source,
      });
      currentIndex = windowIndex;
      current = queue[currentIndex];
      needsRebase = true;
    }
  }

  if (needsRebase || cursorChanged) {
    if (needsRebase) {
      console.warn("[kb-progress] rebase current window:", {
        conversationId: paths.conversationId,
        oldActiveConceptId: state.activeConceptId || null,
        newActiveConceptId: current.conceptId,
        loadedRange: range.startPage + "-" + range.endPage,
        rangeSource: range.source,
      });
    }
    state = Resume.writeState(paths.textbookDir, {
      textbookId: paths.textbookId,
      sourceConversationId: paths.conversationId,
      lessonStartPage: sameLesson ? state.lessonStartPage : range.startPage,
      activeConceptId: needsRebase ? current.conceptId : state.activeConceptId,
      nextConceptId: needsRebase ? null : state.nextConceptId,
      windowComplete: needsRebase ? false : state.windowComplete,
      loadedCursor: loadedCursor(range, cursorChanged ? null : cursor),
      activeConceptCheckId: needsRebase ? current.conceptId : state.activeConceptCheckId,
      activeConceptCheckCount: needsRebase ? 0 : Number(state.activeConceptCheckCount || 0),
    }) || state;
    currentIndex = initialQueueIndex(queue, state, range);
    current = currentIndex === null ? null : queue[currentIndex];
  }

  if (current && String(state.activeConceptCheckId || "") !== current.conceptId) {
    state = Resume.writeState(paths.textbookDir, {
      activeConceptCheckId: current.conceptId,
      activeConceptCheckCount: 0,
    }) || state;
  }

  var forcedFrom = null;
  var checkCount = Number(state.activeConceptCheckCount || 0);
  var nextIndex = currentIndex === null ? null : currentIndex + 1;
  if (current && checkCount >= 2 && nextIndex < queue.length && entryIntersectsRange(queue[nextIndex], range.startPage, range.endPage)) {
    forcedFrom = current;
    var next = queue[nextIndex];
    console.warn("[kb-progress] two-check cap reached:", {
      conversationId: paths.conversationId,
      completedConceptId: current.conceptId,
      nextConceptId: next.conceptId,
    });
    currentIndex = nextIndex;
    current = next;
  }

  var visible = [];
  if (currentIndex !== null) {
    for (var i = currentIndex; i < queue.length && visible.length < windowCards(); i++) {
      if (!entryIntersectsRange(queue[i], range.startPage, range.endPage)) break;
      visible.push(queue[i]);
    }
  }
  var nextConceptIndex = currentIndex === null ? null : currentIndex + visible.length;
  var nextConcept = nextConceptIndex !== null && nextConceptIndex < queue.length &&
    !entryIntersectsRange(queue[nextConceptIndex], range.startPage, range.endPage)
    ? queue[nextConceptIndex] : null;
  return {
    state: state,
    loadedRange: range,
    queue: queue,
    currentIndex: currentIndex,
    activeConceptId: current ? current.conceptId : null,
    visible: visible,
    nextConceptId: nextConcept ? nextConcept.conceptId : null,
    forcedFrom: forcedFrom,
    progressMode: loaded.mode,
    exerciseMode: false,
    // The previous turn's refusal, if it belongs to this conversation and can
    // still be repaired. It travels through the directive, not through state.
    lastRejection: recentMarkerRejection(state, paths.conversationId),
  };
}

function validateProgressMarker(marker, opts) {
  opts = opts || {};
  var queue = opts.queue || [];
  var state = opts.state || {};
  var textbookId = String(opts.textbookId || "");
  var conversationId = String(opts.conversationId || "");
  var loadedStart = normalizePage(opts.loadedRange && opts.loadedRange.startPage);
  var loadedEnd = normalizePage(opts.loadedRange && opts.loadedRange.endPage);
  function reject(reason, detail) { return { ok: false, reason: reason, detail: detail || null }; }

  if (!marker || typeof marker !== "object") return reject("missing_marker");
  if (!textbookId || String(marker.textbookId || "") !== textbookId) return reject("textbook_mismatch");
  if (!conversationId || String(marker.sourceConversationId || "") !== conversationId) return reject("conversation_mismatch");
  if (!loadedStart || !loadedEnd || loadedEnd < loadedStart) return reject("invalid_loaded_range");
  if (!queue.length) {
    if (opts.mode === "page_only") return validatePageMarker(marker, opts);
    warnKbUnavailable(textbookId, conversationId);
    return reject("empty_queue");
  }

  var aliases = queueAliases(queue);
  var currentIndex = initialQueueIndex(queue, state, opts.loadedRange);
  if (currentIndex === null) return reject("cannot_locate_current_card");
  // A cursor at most MAX_STAY_BEHIND_PAGES behind the window is what Tier 3b
  // legitimately produces when the knowledge base has a hole around the
  // learner's page. Rejecting it here froze the cursor: the learner kept reading
  // the loaded pages while every marker failed with
  // current_concept_outside_loaded_range and lastTaughtPage never moved
  // (KUnc 2026-11-24 08:18 onward, 2026-11-25 three turns in a row).
  var behindWindow = false;
  if (!entryIntersectsRange(queue[currentIndex], loadedStart, loadedEnd)) {
    var currentPages = queue[currentIndex].sourcePages || [];
    var currentEnd = currentPages.length ? normalizePage(currentPages[currentPages.length - 1]) : null;
    var reportedPage = normalizePage(marker.lastTaughtPage);
    var lagging = !!currentEnd && currentEnd < loadedStart &&
      (loadedStart - currentEnd) <= MAX_STAY_BEHIND_PAGES &&
      reportedPage >= loadedStart && reportedPage <= loadedEnd;
    if (!lagging) return reject("current_concept_outside_loaded_range");
    behindWindow = true;
  }
  var completed = Array.isArray(marker.newlyCompletedConceptIds)
    ? marker.newlyCompletedConceptIds
    : Array.isArray(marker.completedConceptIds) ? marker.completedConceptIds : [];
  var doneAlready = completedLookup(state);
  var novel = [];
  var seen = {};
  completed.forEach(function (id) {
    var key = String(id || "");
    var index = aliases[key];
    if (index === undefined) { novel.push({ invalid: key }); return; }
    var canonical = queue[index].conceptId;
    if (doneAlready[canonical] || doneAlready[queue[index].title] || doneAlready[queue[index].cardId]) return;
    if (!seen[canonical]) { seen[canonical] = true; novel.push({ index: index, id: canonical }); }
  });
  if (novel.some(function (item) { return item.invalid !== undefined; })) return reject("unknown_completed_concept");
  if (novel.length > 3) return reject("pace_limit_exceeded");
  for (var ni = 0; ni < novel.length; ni++) {
    if (novel[ni].index !== currentIndex + ni) return reject("non_contiguous_completion");
  }

  if (behindWindow) {
    // Only a marker that claims no new completion can be repaired here: a
    // completion of a card behind the window cannot be checked against the pages
    // that were just taught, so it stays a rejection. The cursor itself moves to
    // the first card that intersects the window — that is what the next turn
    // needs to build a visible queue and a real L2 frame again.
    if (novel.length) return reject("current_concept_outside_loaded_range");
    var repairedIndex = null;
    for (var ri = 0; ri < queue.length; ri++) {
      if (entryIntersectsRange(queue[ri], loadedStart, loadedEnd)) { repairedIndex = ri; break; }
    }
    if (repairedIndex === null) return reject("current_concept_outside_loaded_range");
    console.warn("[kb-progress] behind-window marker repaired:", {
      textbookId: textbookId,
      conversationId: conversationId,
      reportedPage: normalizePage(marker.lastTaughtPage),
      repairedFrom: queue[currentIndex].conceptId,
      repairedTo: queue[repairedIndex].conceptId,
      loadedRange: loadedStart + "-" + loadedEnd,
    });
    return {
      ok: true,
      reason: "accepted_behind_window",
      currentIndex: currentIndex,
      activeIndex: repairedIndex,
      activeConceptId: queue[repairedIndex].conceptId,
      nextConceptId: repairedIndex + 1 < queue.length ? queue[repairedIndex + 1].conceptId : null,
      newlyCompletedConceptIds: [],
      newlyCompletedTitles: [],
      lastTaughtPage: normalizePage(marker.lastTaughtPage),
      windowComplete: false,
      textbookComplete: false,
      behindWindow: true,
      repairedFrom: queue[currentIndex].conceptId,
    };
  }

  var requestedActive = String(marker.activeConceptId || queue[currentIndex].conceptId);
  var activeIndex = aliases[requestedActive];
  if (activeIndex === undefined) return reject("unknown_active_concept");
  var expectedIndex = Math.min(queue.length - 1, currentIndex + novel.length);
  // "I finished everything up to here" is also a legal cursor report: the tutor
  // names the last card it closed instead of the next one. boundaryCompletion
  // below is built for exactly that shape, so it must not be rejected here.
  var tailClaimIndex = novel.length ? currentIndex + novel.length - 1 : null;
  var tailClaim = tailClaimIndex !== null && activeIndex === tailClaimIndex && tailClaimIndex < queue.length;
  if (activeIndex !== currentIndex && activeIndex !== expectedIndex && !tailClaim) return reject("non_contiguous_active_concept");
  // A tutor that closes several cards in one turn routinely omits the cursor
  // move: it lists the completions and leaves activeConceptId on the card it
  // just finished. Rejecting that froze the window at the last taught page
  // (KUnc 2026-11-25 14:38: completed 274/275/276 with active still 274 →
  // completed_card_still_active, windowComplete never committed, the page
  // window stayed on 85-87 and nothing advanced). The completion claim itself
  // already says where the cursor goes, so take the implied index instead of
  // dropping the whole marker. `activeAdvancedFrom` keeps the change visible in
  // the log and in the commit result.
  var activeAdvancedFrom = null;
  if (novel.length && activeIndex === currentIndex && currentIndex < queue.length - 1) {
    activeAdvancedFrom = queue[currentIndex].conceptId;
    activeIndex = expectedIndex;
    console.warn("[kb-progress] marker omitted the cursor move: advancing active card with the completion claim", {
      textbookId: textbookId,
      conversationId: conversationId,
      completed: novel.map(function (item) { return item.id; }),
      advancedFrom: activeAdvancedFrom,
      advancedTo: queue[activeIndex].conceptId,
      loadedRange: loadedStart + "-" + loadedEnd,
    });
  }

  var lastPage = normalizePage(marker.lastTaughtPage);
  if (!lastPage || lastPage < loadedStart || lastPage > loadedEnd) {
    return reject("taught_page_outside_loaded_range", {
      reportedPage: lastPage || null,
      loadedRange: loadedStart + "-" + loadedEnd,
    });
  }
  for (var ci = 0; ci < novel.length; ci++) {
    if (!entryIntersectsRange(queue[novel[ci].index], loadedStart, loadedEnd)) {
      return reject("completed_concept_outside_loaded_range");
    }
  }
  var lastLoadedIndex = currentIndex;
  for (var li = currentIndex; li < queue.length; li++) {
    if (entryIntersectsRange(queue[li], loadedStart, loadedEnd)) lastLoadedIndex = li;
  }
  var completedThroughIndex = novel.length ? currentIndex + novel.length - 1 : currentIndex - 1;
  var windowComplete = novel.length > 0 && completedThroughIndex >= lastLoadedIndex;
  var boundaryCompletion = windowComplete && activeIndex === completedThroughIndex && currentIndex < queue.length - 1;
  if (novel.length && activeIndex === currentIndex && currentIndex < queue.length - 1 && !boundaryCompletion) {
    return reject("completed_card_still_active");
  }
  var deferredNext = windowComplete &&
    activeIndex === completedThroughIndex + 1 && activeIndex < queue.length &&
    !entryIntersectsRange(queue[activeIndex], loadedStart, loadedEnd);
  if (!entryIntersectsRange(queue[activeIndex], loadedStart, loadedEnd) && !deferredNext) {
    return reject("active_concept_outside_loaded_range");
  }
  var effectiveActiveIndex = deferredNext ? completedThroughIndex : activeIndex;
  var nextIndex = boundaryCompletion ? completedThroughIndex + 1 : deferredNext ? activeIndex : null;

  return {
    ok: true,
    reason: "accepted",
    currentIndex: currentIndex,
    activeIndex: effectiveActiveIndex,
    activeConceptId: queue[effectiveActiveIndex].conceptId,
    nextConceptId: nextIndex !== null && nextIndex < queue.length ? queue[nextIndex].conceptId : null,
    newlyCompletedConceptIds: novel.map(function (item) { return item.id; }),
    newlyCompletedTitles: novel.map(function (item) { return queue[item.index].title; }),
    lastTaughtPage: lastPage,
    windowComplete: windowComplete,
    textbookComplete: windowComplete && completedThroughIndex >= queue.length - 1,
    activeAdvancedFrom: activeAdvancedFrom,
  };
}

// C3 stage 1: page-level marker for textbooks without a concept-card queue.
// Concept fields in the marker (activeConceptId and friends, possibly left over
// from earlier prompts) are ignored — they cannot be validated without a queue
// and must not leak back into the concept state. Only the position is trusted.
function validatePageMarker(marker, opts) {
  opts = opts || {};
  var textbookId = String(opts.textbookId || "");
  var conversationId = String(opts.conversationId || "");
  var state = opts.state || {};
  var loadedStart = normalizePage(opts.loadedRange && opts.loadedRange.startPage);
  var loadedEnd = normalizePage(opts.loadedRange && opts.loadedRange.endPage);
  function reject(reason, detail) { return { ok: false, reason: reason, detail: detail || null, progressMode: "page_only" }; }

  if (!marker || typeof marker !== "object") return reject("missing_marker");
  if (!textbookId || String(marker.textbookId || "") !== textbookId) return reject("textbook_mismatch");
  if (!conversationId || String(marker.sourceConversationId || "") !== conversationId) return reject("conversation_mismatch");
  if (!loadedStart || !loadedEnd || loadedEnd < loadedStart) return reject("invalid_loaded_range");

  var lastPage = normalizePage(marker.lastTaughtPage);
  // BUG-0016: carry both sides of every page comparison in `detail`, so a
  // rejection is diagnosable from the log alone. Previously the log was a bare
  // `marker rejected: taught_page_regressed` with no numbers, which made a
  // 6-in-a-row page regression impossible to root-cause.
  var previousPage = String(state.sourceConversationId || "") === conversationId ? normalizePage(state.lastTaughtPage) : null;
  var reportedPage = lastPage;
  var normalizedFromPage = null;
  // BUG-0017: with no concept queue there is no carrier for "this window is
  // finished" other than the page number, and once the model has taught the last
  // loaded page it naturally reports the next one. That report used to be rejected
  // whole — which also dropped its windowComplete claim. Clamp only the exact
  // end+1 case, and only when the completion is claimed explicitly; the regression
  // guard below then runs on the clamped value.
  if (lastPage === loadedEnd + WINDOW_END_SIGNAL_PAGE_OFFSET && marker.windowComplete === true) {
    normalizedFromPage = lastPage;
    lastPage = loadedEnd;
  }
  var pageDetail = {
    reportedPage: reportedPage || null,
    normalizedFromPage: normalizedFromPage,
    recordedPage: previousPage || null,
    loadedRange: loadedStart + "-" + loadedEnd,
  };
  if (!lastPage || lastPage < loadedStart || lastPage > loadedEnd) {
    return reject("taught_page_outside_loaded_range", pageDetail);
  }

  // Within one lesson window the reported position may not walk backwards; a
  // moved window (explicit jump) resets the constraint.
  if (previousPage && previousPage >= loadedStart && previousPage <= loadedEnd && lastPage < previousPage) {
    return reject("taught_page_regressed", pageDetail);
  }

  var reachedWindowEnd = lastPage >= loadedEnd;
  var windowComplete = reachedWindowEnd && opts.allowWindowComplete === true;
  if (reachedWindowEnd && !windowComplete) notePageWindowCompleteCandidate(textbookId, conversationId, opts.loadedRange);

  return {
    ok: true,
    reason: "accepted",
    progressMode: "page_only",
    activeConceptId: null,
    nextConceptId: null,
    activeIndex: 0,
    newlyCompletedConceptIds: [],
    newlyCompletedTitles: [],
    lastTaughtPage: lastPage,
    normalizedFromPage: normalizedFromPage,
    windowComplete: windowComplete,
    textbookComplete: false,
  };
}

// The server's own translation of the TURN_STATE envelope into the fields the
// progress state already understands (plan R1.3: the model never writes a page
// number, a completed prefix or an id — the server derives all of them).
//
//   advance: the cards from the current one up to the reported concept are
//            done, the active card becomes the next one;
//   hold:    nothing is completed, the active card stays where it is.
//
// A hard failure is a hold by definition: the server never fakes an advance.
function markerFromTurnState(turnVerdict, loaded, opts) {
  opts = opts || {};
  if (!turnVerdict || !turnVerdict.envelope) return null;
  var queue = loaded && loaded.queue || [];
  if (!queue.length) return null;
  var aliases = queueAliases(queue);
  var envelopeIndex = aliases[String(turnVerdict.envelope.concept || "")];
  if (envelopeIndex === undefined) return null;
  var state = opts.state || {};
  var range = opts.loadedRange || {};
  var loadedStart = normalizePage(range.startPage);
  var loadedEnd = normalizePage(range.endPage);
  if (!loadedStart || !loadedEnd) return null;
  var currentIndex = initialQueueIndex(queue, state, range);
  if (currentIndex === null) return null;
  if (envelopeIndex < currentIndex) return null; // a stale concept completes nothing
  // The verdict travels inside the envelope (R1.2); the top-level verdict is
  // only the derived copy, so the envelope wins when the two disagree.
  var verdict = String(turnVerdict.verdict || (turnVerdict.envelope && turnVerdict.envelope.verdict) || "")
    .toLowerCase();
  var advance = verdict === "advance" && !turnVerdict.degraded;
  var completed = [];
  var activeIndex = currentIndex;
  var lastIndex = currentIndex;
  if (advance) {
    for (var i = currentIndex; i <= envelopeIndex; i++) completed.push(queue[i].conceptId);
    lastIndex = envelopeIndex;
    // The next card becomes the active one — unless it is not loaded yet, in
    // which case the completed card stays active and the server relocates it
    // after the next window is loaded.
    activeIndex = envelopeIndex + 1 < queue.length &&
      entryIntersectsRange(queue[envelopeIndex + 1], loadedStart, loadedEnd)
      ? envelopeIndex + 1
      : envelopeIndex;
  }
  // The page comes from the card the turn was about, never from the model.
  var previousPage = normalizePage(state.lastTaughtPage);
  var candidates = (queue[lastIndex].sourcePages || []).map(normalizePage).filter(function (value) {
    return value && value >= loadedStart && value <= loadedEnd;
  }).sort(function (a, b) { return a - b; });
  var page = null;
  if (candidates.length) {
    if (previousPage && previousPage >= loadedStart && previousPage <= loadedEnd) {
      var forward = candidates.filter(function (value) { return value >= previousPage; });
      page = forward.length ? forward[0] : candidates[candidates.length - 1];
    } else {
      page = candidates[0];
    }
  }
  if (!page) page = loadedStart;
  // The page cursor never walks backwards inside a loaded window: a hold on the
  // current card must not undo the page the tutor already reached.
  if (previousPage && previousPage >= loadedStart && previousPage <= loadedEnd && page < previousPage) {
    page = previousPage;
  }
  return {
    schemaVersion: 3,
    textbookId: String(opts.textbookId || ""),
    sourceConversationId: String(opts.conversationId || ""),
    activeConceptId: queue[activeIndex].conceptId,
    nextConceptId: null,
    newlyCompletedConceptIds: completed,
    lastTaughtPage: page,
  };
}

function commitAssistantProgress(textbookDir, opts) {
  opts = opts || {};
  var loaded = loadQueue(textbookDir);
  var state = Resume.readState(textbookDir) || {};
  var turnStateMarker = null;
  if (opts.turnVerdict && loaded.mode !== "page_only" && turnStateEnabled()) {
    turnStateMarker = markerFromTurnState(opts.turnVerdict, loaded, {
      state: state,
      textbookId: opts.textbookId,
      conversationId: opts.conversationId,
      loadedRange: opts.loadedRange,
    });
  }
  // The envelope wins when it is there; the old six-field marker stays the
  // fallback (dual read) so a rollout can always be reversed.
  var marker = opts.marker || turnStateMarker || parseProgressMarker(opts.responseText);
  // R0-2：模型忘写标记时，从回复里引用过的页码推导一份保守 marker（只记页、
  // 不记概念），照常走 validate 的全部校验；开关 SOCRATOPIA_DERIVED_MARKER=0 关闭。
  var derivedMarker = false;
  if (!marker && derivedMarkerEnabled() && opts.responseText && opts.loadedRange) {
    marker = deriveMarkerFromReply(opts.responseText, {
      state: state,
      textbookId: opts.textbookId,
      conversationId: opts.conversationId,
      loadedRange: opts.loadedRange,
    });
    derivedMarker = !!marker;
  }
  if (!marker) {
    if (opts.turnVerdict && turnStateEnabled()) {
      return { ok: false, reason: "missing_turn_state", unchanged: true };
    }
    return { ok: false, reason: "missing_marker", unchanged: true };
  }
  if (loaded.mode === "page_only") warnPageOnlyMode(opts.textbookId, opts.conversationId, loaded.mode);
  var decision = validateProgressMarker(marker, {
    queue: loaded.queue,
    mode: loaded.mode,
    state: state,
    textbookId: opts.textbookId,
    conversationId: opts.conversationId,
    loadedRange: opts.loadedRange,
    allowWindowComplete: loaded.mode === "page_only" && PAGE_LEVEL_WINDOW_COMPLETE_ENABLED,
  });
  if (!decision.ok) return Object.assign({ unchanged: true }, decision);
  // 推导 marker 走完全部校验才算数，并在结果里留痕，供遥测区分「模型自己写的」与「服务器推导的」。
  if (derivedMarker) decision.derivedMarker = true;
  if (opts.write === false) return Object.assign({ unchanged: true, validatedOnly: true }, decision);
  var now = new Date().toISOString();
  var sameLesson = String(state.sourceConversationId || "") === String(opts.conversationId || "");
  var lessonStartPage = sameLesson
    ? normalizePage(state.lessonStartPage) || normalizePage(opts.loadedRange && opts.loadedRange.startPage) || decision.lastTaughtPage
    : normalizePage(opts.loadedRange && opts.loadedRange.startPage) || decision.lastTaughtPage;
  var loadedStartPage = normalizePage(opts.loadedRange && opts.loadedRange.startPage) || decision.lastTaughtPage;
  var loadedEndPage = normalizePage(opts.loadedRange && opts.loadedRange.endPage) || decision.lastTaughtPage;
  if (decision.progressMode === "page_only") {
    if (decision.normalizedFromPage) {
      // BUG-0017 observation: the model reported the page right after the window end
      // together with a completion claim. Read this bucket before flipping
      // PAGE_LEVEL_WINDOW_COMPLETE_ENABLED.
      warnOnce(windowEndSignalObservations, String(opts.textbookId || "") + "\u001f" + String(opts.conversationId || "") + "\u001f" + loadedStartPage + "-" + loadedEndPage,
        "[kb-progress][BUG-0017] 页级 marker 申报窗口末页+1 且声明 windowComplete，已归一化进窗口", {
        textbookId: opts.textbookId,
        conversationId: opts.conversationId,
        reportedPage: decision.normalizedFromPage,
        normalizedPage: decision.lastTaughtPage,
        recordedPage: normalizePage(state.lastTaughtPage) || null,
        loadedRange: loadedStartPage + "-" + loadedEndPage,
        meaning: "阶段二已开启（2026-12-01）：该 marker 本轮即提交 windowComplete，下一轮通过 pendingAdvance 验证换窗",
      });
    }
    var pageState = Resume.writeState(textbookDir, {
      textbookId: String(opts.textbookId || ""),
      sourceConversationId: String(opts.conversationId || ""),
      progressMode: "page_only",
      lessonStartPage: lessonStartPage,
      lastTaughtPage: decision.lastTaughtPage,
      currentPage: decision.lastTaughtPage,
      windowComplete: decision.windowComplete,
      taughtCursor: {
        chunkId: "page-" + decision.lastTaughtPage,
        ordinal: decision.lastTaughtPage,
        startPage: decision.lastTaughtPage,
        endPage: decision.lastTaughtPage,
        status: "active",
        ready: true,
        committedAt: now,
        reason: "validated_page_marker",
      },
      loadedCursor: loadedCursor({ startPage: loadedStartPage, endPage: loadedEndPage }, state.loadedCursor),
    });
    if (!pageState) return { ok: false, reason: "state_write_failed", unchanged: true };
    return Object.assign({ state: pageState }, decision);
  }
  var next = Resume.writeState(textbookDir, {
    textbookId: String(opts.textbookId || ""),
    sourceConversationId: String(opts.conversationId || ""),
    progressMode: "kb",
    lessonStartPage: lessonStartPage,
    activeConceptId: decision.activeConceptId,
    nextConceptId: decision.nextConceptId,
    completedConceptIds: decision.newlyCompletedConceptIds,
    completedTitles: decision.newlyCompletedTitles,
    lastTaughtPage: decision.lastTaughtPage,
    currentPage: decision.lastTaughtPage,
    windowComplete: decision.windowComplete,
    textbookComplete: decision.textbookComplete,
    loadedCursor: loadedCursor({
      startPage: normalizePage(opts.loadedRange && opts.loadedRange.startPage) || decision.lastTaughtPage,
      endPage: normalizePage(opts.loadedRange && opts.loadedRange.endPage) || decision.lastTaughtPage,
    }, state.loadedCursor),
    taughtCursor: {
      chunkId: "concept-" + decision.activeConceptId,
      ordinal: decision.activeIndex,
      startPage: decision.lastTaughtPage,
      endPage: decision.lastTaughtPage,
      status: "active",
      ready: true,
      committedAt: now,
      reason: "validated_kb_marker",
    },
  });
  if (!next) return { ok: false, reason: "state_write_failed", unchanged: true };
  return Object.assign({ state: next }, decision);
}

// Exercise training (2026-09-13): the exercise marker carries a page and an
// exercise id, never a concept completion. KB card state is left untouched, so
// answering one exercise question cannot mark an unrelated card as learned.
// Position may revisit earlier exercises inside the window, so this path does
// not enforce the page-monotonic guard used for lecture progress.
function commitExerciseProgress(textbookDir, opts) {
  opts = opts || {};
  var marker = opts.marker || parseProgressMarker(opts.responseText);
  var exerciseId = marker ? String(marker.exerciseId || "").trim() : "";
  var exerciseComplete = !!(marker && marker.exerciseComplete === true);
  if (!marker) return { ok: false, reason: "missing_marker", unchanged: true, exerciseMode: true };
  var textbookId = String(opts.textbookId || "");
  var conversationId = String(opts.conversationId || "");
  if (!textbookId || String(marker.textbookId || "") !== textbookId) {
    return { ok: false, reason: "textbook_mismatch", unchanged: true, exerciseMode: true };
  }
  if (!conversationId || String(marker.sourceConversationId || "") !== conversationId) {
    return { ok: false, reason: "conversation_mismatch", unchanged: true, exerciseMode: true };
  }
  var loadedStart = normalizePage(opts.loadedRange && opts.loadedRange.startPage);
  var loadedEnd = normalizePage(opts.loadedRange && opts.loadedRange.endPage);
  if (!loadedStart || !loadedEnd || loadedEnd < loadedStart) {
    return { ok: false, reason: "invalid_loaded_range", unchanged: true, exerciseMode: true };
  }
  var lastPage = normalizePage(marker.lastTaughtPage);
  if (!lastPage || lastPage < loadedStart || lastPage > loadedEnd) {
    return { ok: false, reason: "taught_page_outside_loaded_range", unchanged: true, exerciseMode: true };
  }
  var decision = {
    ok: true,
    reason: "accepted",
    exerciseMode: true,
    exerciseId: exerciseId,
    exerciseComplete: exerciseComplete,
    newlyCompletedConceptIds: [],
    newlyCompletedTitles: [],
    lastTaughtPage: lastPage,
    windowComplete: false,
    textbookComplete: false,
  };
  if (opts.write === false) return Object.assign({ unchanged: true, validatedOnly: true }, decision);
  var state = Resume.readState(textbookDir) || {};
  var next = Resume.writeState(textbookDir, {
    textbookId: textbookId,
    sourceConversationId: conversationId,
    lastTaughtPage: lastPage,
    currentPage: lastPage,
    loadedCursor: loadedCursor({ startPage: loadedStart, endPage: loadedEnd }, state.loadedCursor),
    taughtCursor: {
      chunkId: "exercise-" + (exerciseId || "page-" + lastPage),
      ordinal: lastPage,
      startPage: lastPage,
      endPage: lastPage,
      status: "active",
      ready: true,
      committedAt: new Date().toISOString(),
      reason: "exercise_training_marker",
    },
  });
  if (!next) return { ok: false, reason: "state_write_failed", unchanged: true, exerciseMode: true };
  return Object.assign({ state: next }, decision);
}

// The page-level marker of a textbook without a concept-card queue. It stays
// English on purpose: the model writes it verbatim, and the server reads the
// page out of it.
function legacyPageDirective(opts) {
  opts = opts || {};
  var textbookId = String(opts.textbookId || "");
  var conversationId = String(opts.conversationId || "");
  return "This textbook has no concept-card knowledge base, so there is no concept queue to follow. " +
    "At the very end of every teaching reply, append exactly one hidden progress line: <!-- kbProgress:{\"schemaVersion\":1,\"textbookId\":\"" +
    textbookId + "\",\"sourceConversationId\":\"" + conversationId +
    "\",\"lastTaughtPage\":ACTUAL_PAGE_NUMBER,\"windowComplete\":true|false} -->. " +
    "lastTaughtPage must be the last page you actually taught and must fall inside the loaded window. " +
    "Set windowComplete to true only when you have finished all the content in the current window; otherwise use false. " +
    "Do not invent concept ids or report a page outside the loaded window." +
    rejectionDirectiveLine(opts, false);
}

// The six-field English marker of the old protocol. It stays available as the
// fallback while TURN_STATE_V3 is off (and as the dual-read fallback next to
// it), so a rollout can always be reversed without a new build.
function legacyConceptDirective(opts) {
  opts = opts || {};
  var textbookId = String(opts.textbookId || "");
  var conversationId = String(opts.conversationId || "");
  var visible = (opts.visibleConceptIds || []).map(String).filter(Boolean).slice(0, 3);
  var active = String(opts.activeConceptId || visible[0] || "");
  var nextConcept = opts.nextConceptId ? JSON.stringify(String(opts.nextConceptId)) : "null";
  var completedTemplate = opts.forcedFrom ? JSON.stringify([String(opts.forcedFrom.conceptId)]) : "[]";
  var forced = opts.forcedFrom
    ? "TWO_CHECK_LIMIT_REACHED: briefly summarize \"" + String(opts.forcedFrom.title || opts.forcedFrom.conceptId) +
      "\" in one sentence, then immediately teach activeConceptId \"" + active +
      "\". Do not ask another question about the previous concept. The hidden marker must complete the previous concept exactly as shown. "
    : "A concept may be checked for at most two assistant turns. After that, summarize it and advance to the next visible concept. ";
  return forced + "At the very end of every teaching reply, append exactly one hidden progress line: <!-- kbProgress:{\"schemaVersion\":1,\"textbookId\":\"" +
    textbookId + "\",\"sourceConversationId\":\"" + conversationId +
    "\",\"activeConceptId\":\"" + active +
    "\",\"nextConceptId\":" + nextConcept + ",\"newlyCompletedConceptIds\":" + completedTemplate + ",\"lastTaughtPage\":ACTUAL_PAGE_NUMBER} -->. " +
    "The allowed contiguous concept order for this turn is [" + visible.join(", ") + "]. " +
    "activeConceptId may stay on the concept you are teaching now, or move to any concept you have just finished as long as every concept before it in the newlyCompletedConceptIds prefix is listed too; the server advances the cursor for you. " +
    (opts.nextConceptId ? "If the current concept is the last loaded concept, complete it once, keep activeConceptId at \"" + active + "\", set nextConceptId to \"" + String(opts.nextConceptId) + "\", and do not claim the next concept was taught; the server will relocate it after the next window is loaded. " : "") +
    "Complete at most three concepts. Never skip, reverse, invent an id, or report a page outside the loaded window." +
    rejectionDirectiveLine(opts, false);
}

// The two-field envelope of the new protocol (plan R1 / §5.3). The model only
// reports which concept the turn was about and whether it advanced; every page
// number, textbook id and conversation id is derived by the server.
function turnStateDirective(opts) {
  opts = opts || {};
  var visible = (opts.visibleConceptIds || []).map(String).filter(Boolean).slice(0, 3);
  var active = String(opts.activeConceptId || visible[0] || "");
  var forced = opts.forcedFrom
    ? "上一张卡「" + String(opts.forcedFrom.title || opts.forcedFrom.conceptId) +
      "」已经检查过两轮，这一轮先用一句话总结它，再讲「" + active + "」；不要再问上一张卡的问题。\n"
    : "";
  return forced +
    "本轮教学状态（每轮恰好写一次，学员看不到）：\n" +
    "在可见正文的最后一句之后，追加恰好一行：\n" +
    '<!-- TURN_STATE: {"concept":"' + active + '","verdict":"advance"} -->\n' +
    "规则：\n" +
    "1. concept 必须与教学地图里 `*[本轮可见队列 …· concept_id: X]*` 的 X 逐字一致，不改写、不翻译、不缩写。\n" +
    "2. verdict 只取两个值：advance（讲完并问了检查问题）或 hold（没讲或没问）。\n" +
    "3. 不要写页码、不要写教材 id、不要写对话 id——这些服务器自己知道。\n" +
    "4. 这一行不算「后面再写别的」：它是隐藏注释，不进入可见文本，学员看不到。\n" +
    (opts.nextConceptId ? "5. 如果本轮讲完了最后一张已加载的卡，verdict 用 advance，服务器会自己加载下一个窗口。\n" : "") +
    "本轮允许的概念顺序：" + (visible.length ? visible.join(" → ") : active) + "。\n" +
    rejectionDirectiveLine(opts, true);
}

// The dispatcher. A textbook without a concept queue keeps the page marker —
// it must never receive the envelope, or every one of its turns would look
// like a missing envelope and the whole book would stall.
function markerDirective(opts) {
  opts = opts || {};
  if (opts.progressMode === "page_only") return legacyPageDirective(opts);
  // Without a concept to report there is no envelope to write; an empty
  // concept id would make every turn look degraded.  Keep the old instruction.
  var visibleIds = (opts.visibleConceptIds || []).map(String).filter(Boolean);
  var activeConcept = String(opts.activeConceptId || visibleIds[0] || "");
  if (!activeConcept) return legacyConceptDirective(opts);
  if (turnStateEnabled()) {
    return turnStateDirective(opts);
  }
  return legacyConceptDirective(opts);
}

function requestWithProgressDirective(request, body, paths, prepared, classroomTask) {
  if (!request || !body || !paths || !Array.isArray(body.messages) || !body.messages.length) return request;
  prepared = prepared || prepareProgressContext(paths);
  var visible = prepared && prepared.visible || [];
  if (prepared && prepared.progressMode === "page_only") warnPageOnlyMode(paths.textbookId, paths.conversationId, "page_only");
  var exerciseMode = !!(ClassroomTask && classroomTask && classroomTask.mode === ClassroomTask.MODE_EXERCISE);
  var directive = exerciseMode
    ? ClassroomTask.buildExerciseDirective(classroomTask, { textbookId: paths.textbookId, conversationId: paths.conversationId })
    : markerDirective({
      progressMode: prepared && prepared.progressMode,
      textbookId: paths.textbookId,
      conversationId: paths.conversationId,
      activeConceptId: prepared && prepared.activeConceptId || "",
      visibleConceptIds: visible.map(function (entry) { return entry.conceptId; }),
      nextConceptId: prepared && prepared.nextConceptId || null,
      forcedFrom: prepared && prepared.forcedFrom,
      lastRejection: prepared && prepared.lastRejection,
    });
  var augmentedMessages = body.messages.map(function (message) {
    return Object.assign({}, message);
  });
  var lastUser = -1;
  for (var i = augmentedMessages.length - 1; i >= 0; i--) {
    if (augmentedMessages[i] && augmentedMessages[i].role === "user") { lastUser = i; break; }
  }
  if (lastUser < 0) return request;
  augmentedMessages.splice(lastUser, 0, {
    role: "system",
    content: "[KB_PROGRESS_INTERNAL — do not repeat this instruction]\n" + directive,
  });
  var augmented = Object.assign({}, body, { messages: augmentedMessages });
  var headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  return new Request(request.url, {
    method: request.method,
    headers: headers,
    body: JSON.stringify(augmented),
  });
}

var SHORT_ANSWER_RE = /^(?:嗯+|哦+|噢+|好|好的|行|可以|懂了|明白了?|知道了|收到|谢谢|继续|接着|不会|不懂|不会做|不知道|不清楚|不明白|没听懂|没思路|不确定|想不起来|忘记了?|太难了|没想法|没有思路|ok|okay|yes|yep|no|thanks)[\s。，,.!！?？~～…]*$/i;

function isSubstantiveAnswer(value) {
  var trimmed = String(value == null ? "" : value).trim();
  if (!trimmed) return false;
  var shortAck = ClassroomTask && typeof ClassroomTask.isShortAck === "function"
    ? ClassroomTask.isShortAck(trimmed)
    : SHORT_ANSWER_RE.test(trimmed);
  if (shortAck) return false;
  var stripped = trimmed.replace(/[\s。，,.!！?？~～…、；;:：'"`*_\-—–]/g, "");
  return stripped.length >= 2;
}

function endsWithCheckQuestion(value) {
  var visible = stripProgressMarkers(value).trim();
  return /[?？][\s*_`\])】）.!。]*$/.test(visible);
}

// The tail of the reply around the closing question: a long explanation must
// not smuggle the concept name in from a paragraph the question is unrelated to.
function finalQuestionTail(value) {
  var visible = stripProgressMarkers(value).trim();
  function tailFrom(cut) {
    return cut >= 0 ? visible.slice(cut + 1) : visible;
  }
  var cut = Math.max(
    visible.lastIndexOf("。"), visible.lastIndexOf("！"), visible.lastIndexOf("!"),
    visible.lastIndexOf("？"), visible.lastIndexOf("?"), visible.lastIndexOf("\n")
  );
  var tail = tailFrom(cut);
  if (tail.replace(/[\s?？。.!！*_`\])】）]/g, "").length < 2) {
    // A short tail like "分几步？" carries no concept name: widen to the
    // previous sentence, excluding the closing question mark itself.
    var before = visible.slice(0, Math.max(0, cut));
    var cut2 = Math.max(before.lastIndexOf("。"), before.lastIndexOf("\n"), before.lastIndexOf("？"), before.lastIndexOf("?"));
    tail = tailFrom(cut2);
  }
  return tail.slice(-240);
}

// Evidence that a real concept check happened. A trailing question mark alone is
// NOT evidence — on 2026-09-13 that inference capped a concept the exercise turn
// never touched and forced the model onto the next card mid-exercise. A check
// counts only when the closing question is bound to this concept (its id, card
// id or title appears in the question tail) AND the learner actually answered it.
function checkEvidence(opts) {
  opts = opts || {};
  var visible = stripProgressMarkers(opts.responseText).trim();
  var question = endsWithCheckQuestion(visible);
  var tail = question ? finalQuestionTail(visible) : "";
  var haystack = tail.toLowerCase();
  var aliases = [opts.conceptId, opts.cardId, opts.title].map(function (value) {
    return String(value == null ? "" : value).trim();
  }).filter(function (value) { return value.length >= 2; });
  var bound = question && aliases.some(function (alias) { return haystack.indexOf(alias.toLowerCase()) >= 0; });
  var answered = isSubstantiveAnswer(opts.userText);
  return {
    question: question,
    conceptBound: bound,
    studentAnswered: answered,
    counted: bound && answered,
    tail: tail,
  };
}

function recordConceptCheck(textbookDir, opts) {
  opts = opts || {};
  var state = Resume.readState(textbookDir) || {};
  var expected = String(opts.expectedConceptId || "");
  var active = String(state.activeConceptId || "");
  if (!expected || !active) return state;
  if (active !== expected) {
    return Resume.writeState(textbookDir, {
      activeConceptCheckId: active,
      activeConceptCheckCount: 0,
    }) || state;
  }
  var previous = String(state.activeConceptCheckId || "") === expected
    ? Number(state.activeConceptCheckCount || 0)
    : 0;
  var evidence = opts.evidence || checkEvidence({
    responseText: opts.responseText,
    userText: opts.userText,
    conceptId: expected,
    cardId: opts.cardId,
    title: opts.conceptTitle,
  });
  // R1-1 观察式记账（关键词通道）：收尾问句没点名概念，但学员的回话命中了当前
  // 概念卡自测题答案的要点（两个独立关键词证据），也算一次概念检查。
  // 开关 SOCRATOPIA_ANSWER_CHANNEL=0 关闭；语义判定通道按成本护栏不实现。
  if (evidence && !evidence.counted && evidence.studentAnswered && answerChannelEnabled() && !opts.evidence) {
    var answerCard = readCardFileSafe(textbookDir, expected);
    if (answerCard && answerMatchesCard(opts.userText, answerCard)) {
      evidence = Object.assign({}, evidence, { counted: true, answerChannel: true });
    }
  }
  var nextCount = evidence && evidence.counted ? Math.min(2, previous + 1) : previous;
  return Resume.writeState(textbookDir, {
    activeConceptCheckId: expected,
    activeConceptCheckCount: nextCount,
  }) || state;
}

function isRecoverableForcedReason(reason) {
  return reason === "missing_marker" || reason === "non_contiguous_active_concept" || reason === "completed_card_still_active";
}

function isRecoverableForcedMarker(reason, marker, paths, range) {
  if (!isRecoverableForcedReason(reason)) return false;
  if (reason === "missing_marker") return !marker;
  if (!marker || !paths || !range) return false;
  if (String(marker.textbookId || "") !== String(paths.textbookId || "")) return false;
  if (String(marker.sourceConversationId || "") !== String(paths.conversationId || "")) return false;
  var page = normalizePage(marker.lastTaughtPage);
  var startPage = normalizePage(range.startPage);
  var endPage = normalizePage(range.endPage);
  return !!(page && startPage && endPage && page >= startPage && page <= endPage);
}

// The forced-recovery marker used to be forged here after a rejected marker:
// the server invented a completion for the card the learner was pinned on and
// wrote it to the progress state as if the tutor had reported it. It is gone
// (plan R1.4): a turn either carries a verifiable envelope or it completes
// nothing. isRecoverableForcedReason / isRecoverableForcedMarker stay — they
// describe the old protocol and the smoke test pins their behaviour.

// Rejection telemetry (2026-11-25). A refused marker changes no state at all,
// so before this the only trace was a free-text warn line — and `missing_marker`
// did not even get that. A stall could therefore run for days with nobody able
// to count it or compare reasons across lessons. One JSON object per line in
// <logs>/kb-progress-rejections.jsonl, rotated at 8 MB, and every failure is
// swallowed: telemetry must never cost a reply.
var RejectionTelemetry = (function () {
  try { return require("../adaptive/reply-backstop-telemetry.js"); } catch (e) { return null; }
})();
var REJECTION_LOG = "kb-progress-rejections.jsonl";
var REJECTION_LOG_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Appends one rejection row. Returns the file path, or null when it could not
 * be written (missing telemetry module, read-only logs dir, bad payload).
 */
function logMarkerRejection(opts) {
  opts = opts || {};
  try {
    if (!RejectionTelemetry || typeof RejectionTelemetry.appendJsonl !== "function") return null;
    var file = path.join(RejectionTelemetry.resolveLogDir(), REJECTION_LOG);
    try {
      if (fs.statSync(file).size > REJECTION_LOG_MAX_BYTES) fs.renameSync(file, file + ".1");
    } catch (_) { /* no file yet, or rename raced another process */ }
    var range = opts.range || {};
    var detail = opts.detail || {};
    var startPage = normalizePage(range.startPage);
    var endPage = normalizePage(range.endPage);
    return RejectionTelemetry.appendJsonl(REJECTION_LOG, {
      time: new Date().toISOString(),
      stage: "post_response",
      reason: String(opts.reason || ""),
      textbookId: String(opts.textbookId || ""),
      conversationId: String(opts.conversationId || ""),
      loadedRange: startPage && endPage ? startPage + "-" + endPage : "",
      activeConceptId: String(opts.activeConceptId || ""),
      reportedPage: detail.reportedPage != null ? normalizePage(detail.reportedPage) : null,
      // "The model wrote nothing" and "the model wrote something we refused"
      // are different failures; the boolean keeps them separable in a count.
      markerPresent: opts.markerPresent !== undefined
        ? !!opts.markerPresent
        : String(opts.reason || "") !== "missing_marker",
      detail: detail
    });
  } catch (_) {
    return null;
  }
}

// Next-turn feedback (2026-11-25, owner: give the model the authority to fix
// its own marker). A refused marker is the one signal the tutor never sees:
// the server drops it, writes nothing, and the next prompt looks identical, so
// the model repeats the same shape until the lesson stalls. Remember the
// refusal in progress_state.json and say it once in the next directive.
var REJECTION_FEEDBACK_MAX_AGE_MS = 6 * 60 * 60 * 1000;

var REJECTION_HINTS = {
  current_concept_outside_loaded_range: "只报已载窗口内的页码，并把 activeConceptId 写成窗口内正在讲的那张卡",
  taught_page_outside_loaded_range: "lastTaughtPage 必须落在已载窗口内，不要报窗口外的页",
  completed_card_still_active: "讲完当前卡就把 activeConceptId 前移到下一张，或在完成集合里连续写下去",
  non_contiguous_active_concept: "只能按队列顺序连续推进，不能跳卡，也不能倒回",
  non_contiguous_completion: "完成集合必须是当前卡起的连续前缀",
  unknown_active_concept: "概念 id 必须逐字取自可见队列，不能改写、翻译或缩写",
  unknown_completed_concept: "完成集合里的 id 必须逐字取自可见队列",
  missing_marker: "每轮正文最后必须追加那一行隐藏进度注释",
  pace_limit_exceeded: "一轮最多申报三张卡完成",
  textbook_mismatch: "textbookId 必须与本教材一致",
  conversation_mismatch: "sourceConversationId 必须与本会话一致",
};

function markerRejectionHint(reason) {
  return REJECTION_HINTS[String(reason || "")] || "按上面的格式重写进度行";
}

function rememberMarkerRejection(paths, committed, range) {
  if (!paths || !paths.textbookDir || !committed || committed.ok) return null;
  try {
    var detail = committed.detail || {};
    var startPage = normalizePage(range && range.startPage);
    var endPage = normalizePage(range && range.endPage);
    return Resume.writeState(paths.textbookDir, {
      lastMarkerRejection: {
        reason: String(committed.reason || "unknown"),
        at: new Date().toISOString(),
        conversationId: String(paths.conversationId || ""),
        loadedRange: startPage && endPage ? startPage + "-" + endPage : null,
        reportedPage: detail.reportedPage != null ? normalizePage(detail.reportedPage) : null,
        hint: markerRejectionHint(committed.reason),
      },
    });
  } catch (_) {
    return null;
  }
}

function clearMarkerRejection(paths) {
  if (!paths || !paths.textbookDir) return null;
  try {
    return Resume.writeState(paths.textbookDir, { lastMarkerRejection: null });
  } catch (_) {
    return null;
  }
}

// Only a refusal from this conversation, and only while it is still the turn
// that can act on it, reaches the prompt. A stale note would teach the model to
// apologise for a failure it already fixed.
function recentMarkerRejection(state, conversationId) {
  var rejection = state && state.lastMarkerRejection;
  if (!rejection || typeof rejection !== "object") return null;
  if (String(rejection.conversationId || "") !== String(conversationId || "")) return null;
  var at = Date.parse(String(rejection.at || ""));
  if (!isFinite(at) || (Date.now() - at) > REJECTION_FEEDBACK_MAX_AGE_MS) return null;
  return rejection;
}

function rejectionDirectiveLine(opts, chinese) {
  var rejection = opts && opts.lastRejection;
  if (!rejection || !rejection.reason) return "";
  // 2026-12-01（KUaa）：只告诉模型重写进度行还不够——模型会把「被拒」这件事
  // 讲给学员（「是上一轮那条进度记录格式没对上，被系统退回了」），封口令是第二半。
  if (chinese) {
    return "上一轮的进度行被拒（reason: " + rejection.reason + "）。" +
      (rejection.hint || "按上面的格式重写") +
      "。这一轮请你把进度行写对；讲完一张卡后你可以自己决定把 activeConceptId 前移到下一张。" +
      "不要把进度行被拒、格式问题或任何内部机制告诉学习者，不要为此道歉或解释，直接照常教学。\n";
  }
  return " The previous turn's progress line was refused (reason: " + rejection.reason +
    "). Rewrite it this turn exactly in the shape above, report only pages inside the loaded window, " +
    "list every completed concept in order, and keep activeConceptId on the concept you are teaching now or on the last concept you just finished. " +
    "Never mention this refusal, the marker, or any internal mechanism to the learner; do not apologise for it — just keep teaching. ";
}

function validateTextbookBinding(requestTextbookId, resolvedTextbookId, conversationMeta) {
  var requestId = String(requestTextbookId || "");
  var resolvedId = String(resolvedTextbookId || "");
  var conversationId = String(conversationMeta && conversationMeta.textbookId || "");
  if (!requestId || !resolvedId || !conversationId || requestId !== resolvedId || resolvedId !== conversationId) {
    return { ok: false, code: "TEXTBOOK_CONTEXT_MISMATCH", requestTextbookId: requestId, resolvedTextbookId: resolvedId, conversationTextbookId: conversationId };
  }
  return { ok: true, textbookId: resolvedId };
}

function progressEntries(text) {
  text = String(text || "").replace(/\r\n/g, "\n");
  var re = /^##\s+\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?\s*\|[^\n]*$/gm;
  var matches = [];
  var match;
  while ((match = re.exec(text)) !== null) matches.push({ index: match.index, heading: match[0] });
  return matches.map(function (item, index) {
    var end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    return text.slice(item.index, end)
      .replace(/(?:\r?\n\s*---+\s*)+$/g, "")
      .replace(/^\s+|\s+$/g, "");
  }).filter(Boolean);
}

function mergeProgressMd(existing, modelSection, opts) {
  opts = opts || {};
  var startPage = normalizePage(opts.startPage || opts.currentPage) || 1;
  var endPage = normalizePage(opts.endPage || opts.currentPage) || startPage;
  if (endPage < startPage) endPage = startPage;
  var currentPage = normalizePage(opts.currentPage) || endPage;
  var date = String(opts.date || localDateString());
  var companionName = String(opts.companionName || "学习伙伴").replace(/[\r\n|]/g, " ").trim();
  var sessionId = String(opts.sessionId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
  var sectionEntries = progressEntries(modelSection);
  var section = sectionEntries.length ? sectionEntries[0] : String(modelSection || "").trim();
  section = section
    .replace(/^#(?!#).*$/gm, "")
    .replace(/^p\.\s*\d+\s*-\s*\d+\s*\|.*$/gim, "")
    .replace(/^---+$/gm, "")
    .trim();
  if (/^##\s+/m.test(section)) section = section.replace(/^##[^\n]*\n?/, "").trim();
  if (!section) section = opts.emptySummary || "本节课未产生可验证的新教学进度。";
  var title = String(opts.title || "本节课学习记录").replace(/[\r\n]/g, " ").trim();
  var sessionMarker = sessionId ? "<!-- sourceConversationId:" + sessionId + " -->\n" : "";
  var entry = "## " + date + " | " + companionName + "\n" + sessionMarker +
    "p." + startPage + "-" + endPage + " | " + title + "\n" + section;
  var prior = progressEntries(existing).filter(function (old) {
    if (sessionId) return old.indexOf("<!-- sourceConversationId:" + sessionId + " -->") < 0;
    return old.trim() !== entry.trim();
  });
  var all = [entry].concat(prior).slice(0, 5);
  var header = opts.lang === "english" ? "# Current Page: Page " + currentPage
    : opts.lang === "chinese-traditional" ? "# 當前頁碼：第 " + currentPage + " 頁"
    : "# 当前页码：第 " + currentPage + " 页";
  return header + "\n\n---\n\n" + all.join("\n\n---\n\n") + "\n";
}

function localDateString(value) {
  var d = value instanceof Date ? value : new Date();
  return String(d.getFullYear()).padStart(4, "0") + "-" +
    String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0");
}

function findConcept(textbookDir, patterns, startPage, endPage) {
  var loaded = loadQueue(textbookDir);
  patterns = (patterns || []).map(function (p) { return p instanceof RegExp ? p : new RegExp(String(p), "i"); });
  startPage = normalizePage(startPage) || 1;
  endPage = normalizePage(endPage) || startPage;
  var inRange = loaded.queue.filter(function (entry) {
    var pages = entry.sourcePages;
    return pages.length >= 2 && pages[0] <= endPage && pages[pages.length - 1] >= startPage;
  });
  for (var i = 0; i < inRange.length; i++) {
    var haystack = [inRange[i].title, inRange[i].card && inRange[i].card.definition]
      .concat(inRange[i].card && inRange[i].card.key_points || []).join("\n");
    if (patterns.some(function (pattern) { pattern.lastIndex = 0; return pattern.test(haystack); })) return inRange[i];
  }
  return inRange[0] || null;
}

function safeSegment(value) {
  value = String(value || "");
  if (!localAuth.validIdentifier(value)) return null;
  return value;
}

function requestPaths(request, body) {
  var profileId = safeSegment(body.profileId || "default");
  var worldId = safeSegment(body.worldId);
  var textbookId = safeSegment(body.textbookId);
  var conversationId = safeSegment(body.conversationId);
  if (!profileId || !worldId || !textbookId || !conversationId) return null;
  var root = path.resolve(process.env.PROJECT_ROOT || "");
  if (!root) return null;
  var contextStore = global.__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__;
  var accountId = contextStore && typeof contextStore.getAccountId === "function" ? safeSegment(contextStore.getAccountId()) : null;
  // A missing trusted context is not an invitation to use the old shared
  // `profiles/` tree. Legacy files are projections and are reachable only
  // after a capability-authenticated request has established this account.
  if (!accountId) return null;
  var worldDir = path.join(root, "accounts", accountId, "profiles", profileId, "worlds", worldId);
  return {
    root: root,
    worldDir: worldDir,
    textbookDir: path.join(worldDir, "textbooks", textbookId),
    textbookId: textbookId,
    conversationId: conversationId,
    textbookIndex: path.join(worldDir, "textbooks", "textbook_index.json"),
    worldConfig: path.join(worldDir, "world.json"),
  };
}

function loadConversationMeta(paths) {
  if (!paths) return null;
  var candidates = [
    path.join(paths.worldDir, "chats", paths.conversationId + ".json"),
    path.join(paths.worldDir, "conversations", paths.conversationId + ".json"),
    path.join(paths.worldDir, "conversation_meta", paths.conversationId + ".json"),
  ];
  for (var i = 0; i < candidates.length; i++) {
    var value = readJson(candidates[i]);
    if (value && typeof value === "object") return value;
  }
  return null;
}

function isEndClassRequest(body) {
  var messages = body && body.messages;
  if (!Array.isArray(messages) || !messages.length) return false;
  var content = String(messages[messages.length - 1] && messages[messages.length - 1].content || "").trim();
  return /^\[(?:下课|下課|结束课程|結束課程|end\s*(?:class|lesson))\]/i.test(content) || /^\/end[-_ ]?(?:class|lesson)(?:\s|$)/i.test(content);
}

function lastUserText(body) {
  var messages = body && Array.isArray(body.messages) ? body.messages : [];
  for (var i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === "user") return String(messages[i].content == null ? "" : messages[i].content);
  }
  return "";
}

function shouldTrackTeachingProgress(body, endClass) {
  body = body || {};
  var messages = Array.isArray(body.messages) ? body.messages : [];
  var last = messages[messages.length - 1];
  if (last && last.role === "user" && global.__CLOSE_READING__ &&
      typeof global.__CLOSE_READING__.isCommand === "function" &&
      global.__CLOSE_READING__.isCommand(last.content)) return false;
  return !endClass && !body.autoReply && !body.nuwaMode;
}

function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  var tmp = file + ".tmp";
  fs.writeFileSync(tmp, content, "utf-8");
  for (var attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (error) {
      var code = error && error.code;
      // Windows: renaming onto a file that another handle currently has open
      // throws EPERM/EACCES/EBUSY. progress_state.json is also written by the
      // auto-advance runtime, so this contention is expected; retry briefly
      // instead of losing the post-response progress save.
      if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") throw error;
      if (attempt >= 9) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

function syncTextbookCurrentPage(paths, page) {
  page = normalizePage(page);
  if (!paths || !page) return false;
  var index = readJson(paths.textbookIndex);
  if (!index || !Array.isArray(index.textbooks)) return false;
  var changed = false;
  index.textbooks.forEach(function (book) {
    if (book && String(book.id) === paths.textbookId && book.currentPage !== page) {
      book.currentPage = page;
      changed = true;
    }
  });
  if (!changed) return false;
  index.updatedAt = new Date().toISOString();
  atomicWrite(paths.textbookIndex, JSON.stringify(index, null, 2));
  return true;
}

function companionName(paths, body) {
  var fallback = String(body.character || "学习伙伴");
  var config = readJson(paths && paths.worldConfig) ||
    readJson(paths && path.join(paths.worldDir, "world_meta.json")) ||
    readJson(paths && path.join(paths.worldDir, "world.json"));
  var companions = config && config.companions;
  if (!Array.isArray(companions)) return fallback;
  var slots = ["a", "b", "c", "d", "npc_a", "npc_b", "npc_c", "npc_d"];
  var raw = String(body.character || "");
  var index = slots.indexOf(raw);
  if (index >= 4) index -= 4;
  var companion = index >= 0 ? companions[index] : null;
  return String(companion && (companion.customName || companion.name) || fallback);
}

function textbookTitle(paths) {
  var index = readJson(paths && paths.textbookIndex);
  var books = index && index.textbooks;
  if (Array.isArray(books)) {
    for (var i = 0; i < books.length; i++) {
      if (books[i] && String(books[i].id) === paths.textbookId) {
        return String(books[i].title || books[i].fileName || paths.textbookId).trim() || paths.textbookId;
      }
    }
  }
  return paths ? paths.textbookId : "教材";
}

function rewriteEndClassProgress(context, latestLoadedRange) {
  var paths = context.paths;
  if (!paths) return;
  var preState = context.preState || {};
  var currentPage = normalizePage(preState.lastTaughtPage || preState.currentPage) ||
    Resume.parseProgressPage(context.previousProgress) ||
    normalizePage(latestLoadedRange && latestLoadedRange.startPage) || 1;
  var sameLesson = String(preState.sourceConversationId || "") === paths.conversationId;
  var startPage = sameLesson ? normalizePage(preState.lessonStartPage) : null;
  startPage = startPage || normalizePage(latestLoadedRange && latestLoadedRange.startPage) || currentPage;
  if (startPage > currentPage) startPage = currentPage;
  var progressPath = path.join(paths.textbookDir, "progress.md");
  var generated = "";
  try { generated = fs.readFileSync(progressPath, "utf-8"); } catch (e) {}
  var merged = mergeProgressMd(context.previousProgress, generated, {
    startPage: startPage,
    endPage: currentPage,
    currentPage: currentPage,
    date: localDateString(),
    companionName: companionName(paths, context.body),
    title: textbookTitle(paths) + " - 本节课",
    lang: context.body.teachingLanguage || "chinese",
    sessionId: paths.conversationId,
  });
  atomicWrite(progressPath, merged);
  Resume.writeState(paths.textbookDir, {
    textbookId: paths.textbookId,
    sourceConversationId: paths.conversationId,
    lessonStartPage: startPage,
    activeConceptId: preState.activeConceptId,
    completedConceptIds: preState.completedConceptIds || [],
    completedTitles: preState.completedTitles || [],
    resetCompleted: true,
    lastTaughtPage: currentPage,
    currentPage: currentPage,
    loadedCursor: preState.loadedCursor,
    taughtCursor: preState.taughtCursor || {
      chunkId: "end-class-" + String(currentPage).padStart(4, "0"),
      ordinal: currentPage,
      startPage: currentPage,
      endPage: currentPage,
      status: "active",
      ready: true,
      committedAt: new Date().toISOString(),
      reason: "end_class_backend_merge",
    },
  });
  syncTextbookCurrentPage(paths, currentPage);
}

// True when the learner asked for the original quote to stand out in bold
// ("原文这里你可以加点 Markdown 效果").  Reads the world's render rules; a
// missing store, a missing rule or a broken file all mean "no emphasis".
function wantsBoldOriginal(worldDir) {
  if (!worldDir) return false;
  try {
    var store = global.__CLASSROOM_AGREEMENT_STORE__ || require("../adaptive/classroom-agreement-store.js");
    if (!store || typeof store.readFormatRules !== "function") return false;
    var rules = store.readFormatRules(worldDir) || [];
    for (var i = 0; i < rules.length; i++) {
      if (rules[i] && rules[i].key === "citation.emphasizeOriginal") return rules[i].value === true;
    }
  } catch (e) {
    // A broken agreement store must never break the reply stream.
  }
  return false;
}

// The adaptive family is the only lane that carries the classroom citation
// contract, so it is also the only lane whose wire text may be normalised.
// Every other model family keeps the byte-identical reply (pinned by
// chat-reply-clamp-smoke-test.js).
function isAdaptiveModel(model) {
  try {
    var frame = require("../adaptive/classroom-frame.js");
    if (frame && typeof frame.isAdaptive === "function") return frame.isAdaptive(model);
  } catch (e) {
    // fall through to the inline predicate
  }
  return /^minimax-m3/i.test(String(model == null ? "" : model));
}

function createCitationRewriter(context) {
  try {
    if (!ClassroomFeatures || !ClassroomFeatures.isEnabled("CITATION_LIVE_REWRITE")) return null;
    var model = context && context.body ? context.body.model : "";
    if (!isAdaptiveModel(model)) return null;
    var mod = require("../classroom/citation-stream.js");
    if (!mod || typeof mod.createCitationRewriter !== "function") return null;
    var worldDir = context && context.paths ? context.paths.worldDir : "";
    return mod.createCitationRewriter({
      enabled: true,
      emphasis: wantsBoldOriginal(worldDir) ? "bold" : "",
    });
  } catch (e) {
    return null;
  }
}

function transformSseResponse(response, context) {
  if (!response || !response.body) return response;
  var contentType = String(response.headers && response.headers.get("content-type") || "");
  if (contentType.indexOf("text/event-stream") < 0) return response;
  var reader = response.body.getReader();
  var decoder = new TextDecoder();
  var encoder = new TextEncoder();
  var stripper = createStreamStripper();
  // Display-side canonical citations (plan R4 / P9, owner decision m01220).
  // The rewriter only gets the text the stripper already let through, so the
  // hidden TURN_STATE marker is gone before any line is held.
  var rewriter = createCitationRewriter(context);
  var rawAssistant = "";
  // R0-1：服务器补写的收尾问句（输出轨），流尾单独推给客户端，同时并进
  // rawAssistant 让记账与保存看到同一份文本。
  var questionRailText = "";
  var pending = "";
  var pendingDone = null;
  var sawError = false;
  var upstreamComplete = false;
  var firstLoadedRange = null;
  var latestLoadedRange = null;

  function eventText(obj) { return "data: " + JSON.stringify(obj) + "\n\n"; }
  function handleEvent(raw) {
    var lines = String(raw || "").split(/\r?\n/);
    var data = lines.filter(function (line) { return line.startsWith("data:"); })
      .map(function (line) { return line.slice(5).trim(); }).join("\n");
    if (!data) return raw + "\n\n";
    var obj;
    try { obj = JSON.parse(data); } catch (e) { return raw + "\n\n"; }
    if (obj.type === "text" && typeof obj.text === "string") {
      rawAssistant += obj.text;
      var visible = stripper.push(obj.text);
      if (rewriter) visible = rewriter.push(visible);
      if (!visible) return "";
      obj.text = visible;
      return eventText(obj);
    }
    if (obj.type === "reading_range" && obj.startPage != null && obj.endPage != null) {
      latestLoadedRange = { startPage: obj.loadedStartPage || obj.startPage, endPage: obj.loadedEndPage || obj.endPage };
      if (!firstLoadedRange) firstLoadedRange = latestLoadedRange;
    }
    if (obj.type === "error") sawError = true;
    if (obj.type === "done") { pendingDone = obj; return ""; }
    return eventText(obj);
  }

  var stream = new ReadableStream({
    async start(controller) {
      try {
        for (;;) {
          var result = await reader.read();
          if (result.done) break;
          pending += decoder.decode(result.value, { stream: true });
          var parts = pending.split(/\r?\n\r?\n/);
          pending = parts.pop() || "";
          for (var i = 0; i < parts.length; i++) {
            var output = handleEvent(parts[i]);
            if (output) controller.enqueue(encoder.encode(output));
          }
        }
        pending += decoder.decode();
        if (pending.trim()) {
          var tailEvent = handleEvent(pending);
          if (tailEvent) controller.enqueue(encoder.encode(tailEvent));
        }
        var flushed = stripper.flush();
        if (rewriter) flushed = rewriter.push(flushed) + rewriter.flush();
        if (flushed) controller.enqueue(encoder.encode(eventText({ type: "text", text: flushed })));
        upstreamComplete = true;

        if (!sawError) {
          if (context.closeReadingMemory && context.paths && global.__CLOSE_READING__ &&
              typeof global.__CLOSE_READING__.rememberResponse === "function") {
            try { global.__CLOSE_READING__.rememberResponse(context.paths, rawAssistant); }
            catch (closeReadingMemoryError) { console.warn("[close-reading] memory candidate save failed:", closeReadingMemoryError && closeReadingMemoryError.message); }
          }
          if (context.endClass) {
            rewriteEndClassProgress(context, latestLoadedRange);
          } else if (context.paths && context.trackProgress !== false) {
            var meta = context.conversationMeta || loadConversationMeta(context.paths);
            var binding = validateTextbookBinding(context.body.textbookId, context.paths.textbookId, meta);
            if (binding.ok && context.exerciseMode && ClassroomTask) {
              // Exercise training: page position moves, the KB concept queue does
              // not. Concept completions reported in this mode are ignored, and
              // the learner's exercise queue advances only on an explicit
              // completion report for the current exercise.
              var exerciseState = Resume.readState(context.paths.textbookDir) || {};
              var exerciseRange = firstLoadedRange || latestLoadedRange || context.progressContext && context.progressContext.loadedRange || exerciseState.loadedCursor;
              var exerciseCommitted = commitExerciseProgress(context.paths.textbookDir, {
                responseText: rawAssistant,
                textbookId: context.paths.textbookId,
                conversationId: context.paths.conversationId,
                loadedRange: exerciseRange,
              });
              if (exerciseCommitted.ok) {
                syncTextbookCurrentPage(context.paths, exerciseCommitted.lastTaughtPage);
                context.classroomTask = ClassroomTask.commitResponse({
                  paths: context.paths,
                  task: context.classroomTask && context.classroomTask.task,
                  responseText: rawAssistant,
                });
              } else if (exerciseCommitted.reason !== "missing_marker") {
                console.warn("[classroom-task] exercise marker rejected:", exerciseCommitted.reason);
              }
            } else if (binding.ok) {
              var authoritativeProgress = Number(context.body.advanceProtocolVersion) === 2 && global.__AUTO_ADVANCE__ && global.__AUTO_ADVANCE__.version === 2 && typeof global.__AUTO_ADVANCE__.commitTeachingProgress === "function";
              var existingState = Resume.readState(context.paths.textbookDir) || {};
              var range = firstLoadedRange || latestLoadedRange || context.progressContext && context.progressContext.loadedRange || existingState.loadedCursor;
              if (authoritativeProgress && typeof global.__AUTO_ADVANCE__.readSnapshot === "function") {
                try {
                  var authoritativeSnapshot = await global.__AUTO_ADVANCE__.readSnapshot({
                    profileId: context.body.profileId,
                    worldId: context.body.worldId,
                    textbookId: context.paths.textbookId,
                    conversationId: context.paths.conversationId,
                  });
                  if (authoritativeSnapshot && authoritativeSnapshot.readingRange) range = authoritativeSnapshot.readingRange;
                } catch (snapshotError) {
                  console.warn("[kb-progress] authoritative range refresh failed:", snapshotError && snapshotError.code || snapshotError && snapshotError.message || snapshotError);
                }
              }
              // TurnGuard (plan R1): the tutor states what it did in a hidden
              // TURN_STATE envelope; the server validates it, records the turn
              // and books the outcome in logs/turn-verdict.jsonl. While the
              // rollout switch is off the guard only observes.
              var turnVerdict = null;
              var turnGuard = global.__TURN_STATE_V3__;
              if (turnGuard && typeof turnGuard.validateTurn === "function") {
                var turnContext = context.progressContext || {};
                var visibleCards = turnContext.visible || [];
                var turnFrame = {
                  conceptId: turnContext.activeConceptId || "",
                  title: visibleCards.length ? visibleCards[0].title || "" : "",
                  allowedConceptIds: visibleCards.map(function (entry) { return entry.conceptId; }),
                  pageRange: range && range.startPage ? { startPage: range.startPage, endPage: range.endPage } : null,
                  // A textbook without a concept-card queue never writes an
                  // envelope; asking it to would mark every turn degraded
                  // (plan review G5/P4).
                  mode: String(turnContext.progressMode || "") || loadedModeSafe(context.paths.textbookDir),
                };
                try {
                  turnVerdict = turnGuard.validateTurn({ rawText: rawAssistant, frame: turnFrame });
                } catch (guardError) {
                  console.warn("[kb-progress] turn guard failed:", guardError && guardError.message);
                  turnVerdict = null;
                }
                // Typed recovery (plan review G6/P5): when the tutor was forced
                // to move on but wrote no envelope, the target concept is known
                // from the instruction.  Synthesize it — labelled as such in
                // the log — instead of silently stalling the queue.
                if (turnStateEnabled() && turnVerdict && !turnVerdict.envelope) {
                  var forcedConcept = context.progressContext && context.progressContext.forcedFrom;
                  if (forcedConcept) {
                    turnVerdict.envelope = { concept: String(forcedConcept), verdict: "advance" };
                    turnVerdict.repair = turnVerdict.repair || "synthetic_envelope";
                    turnVerdict.issues = (turnVerdict.issues || []).filter(function (code) {
                      return code !== "missing_turn_state";
                    });
                    turnVerdict.degraded = (turnVerdict.issues || []).some(function (code) {
                      return (turnGuard.HARD_ISSUES || []).indexOf(code) >= 0;
                    });
                  }
                }
                // One line per turn (plan R5.2): the KPI baselines need the
                // denominator, so a clean turn is written down too.
                if (turnVerdict) {
                  var loggedIssues = turnVerdict.issues.slice();
                  if (!turnStateEnabled() && loggedIssues.indexOf("missing_turn_state") >= 0) {
                    loggedIssues.splice(loggedIssues.indexOf("missing_turn_state"), 1);
                  }
                  var hardIssues = (turnGuard.HARD_ISSUES || []).filter(function (code) {
                    return loggedIssues.indexOf(code) >= 0;
                  });
                  turnGuard.logVerdict({
                    time: new Date().toISOString(),
                    conversationId: context.paths.conversationId || "",
                    conceptId: (turnVerdict.envelope && turnVerdict.envelope.concept) || turnFrame.conceptId || "",
                    issues: loggedIssues,
                    repair: turnVerdict.repair || null,
                    degraded: hardIssues.length > 0,
                    // The metric looks at the text the learner saw; the repair
                    // result is counted separately (plan review P3).
                    proseChars: Number(turnVerdict.rawProseChars || 0) || 0,
                    shownChars: String(turnVerdict.visible || "").length,
                    // Shadow metric (plan review §8): was the model actually
                    // able to write the envelope?  A turn without one is
                    // counted separately from a turn whose envelope was
                    // synthesised from the forcedFrom concept.
                    envelopePresent: !!(turnVerdict.envelope),
                  });
                }
              }
              // R0-1 输出轨：收尾问句没点名当前概念时，服务器在流尾补一句该概念卡
              // 自带的自测题，「每轮以当前概念的问句收尾」这条课堂不变量不再只靠
              // 模型自觉。三种情况不补：游标已滞后（先按页推进，别拿滞后概念追问）、
              // 模型自己已点名、本轮下课。开关 SOCRATOPIA_QUESTION_RAIL=0 关闭。
              if (questionRailEnabled()) {
                try {
                  var railActiveId = String(context.progressContext && context.progressContext.activeConceptId
                    || existingState.activeConceptId || "");
                  var railCard = railActiveId ? readCardFileSafe(context.paths.textbookDir, railActiveId) : null;
                  var railQa = railCard && Array.isArray(railCard.qa_pairs) ? railCard.qa_pairs[0] : null;
                  var railTitle = String(railCard && railCard.title
                    || (context.progressContext && context.progressContext.visible
                        && context.progressContext.visible[0] && context.progressContext.visible[0].title)
                    || "");
                  if (railCard && railQa && railQa.q && railTitle) {
                    var railTaught = normalizePage(existingState.lastTaughtPage || existingState.currentPage) || 0;
                    var railCursorPage = firstSourcePage(railCard);
                    var railLagging = railCursorPage > 0 && railTaught > 0 && railCursorPage < railTaught - 1;
                    var railBound = checkEvidence({
                      responseText: rawAssistant,
                      userText: lastUserText(context.body),
                      conceptId: railActiveId,
                      cardId: railCard.concept_id,
                      title: railTitle,
                    }).conceptBound;
                    var railClassOver = rawAssistant.indexOf("[下课]") >= 0;
                    if (!railLagging && !railBound && !railClassOver) {
                      questionRailText = "\n\n关于「" + railTitle + "」，" + String(railQa.q).trim();
                      rawAssistant += questionRailText;
                    }
                  }
                } catch (railError) {
                  console.warn("[kb-progress] question rail failed:", railError && railError.message);
                }
              }
              // Reading-snapshot bridge (plan R2.3 / review G3): the L2 window
              // lives in the compiled chat route, which cannot be given a
              // snapshot argument.  The authoritative window this turn ended
              // on is therefore left behind for the next turn of the same
              // conversation.
              // 2026-11-30（P3）：快照携带 lastTaughtPage 作为下一轮锚点的硬下限。
              // 记账前先写一版（旧值），记账成功后再用新值覆写 —— 桥不能因为
              // marker 被拒（missing_marker 等）而断开。
              cacheReadingSnapshot(context.paths && context.paths.conversationId, Object.assign({}, range, {
                lastTaughtPage: normalizePage(existingState.lastTaughtPage || existingState.currentPage) || 0
              }));
              var committed = commitAssistantProgress(context.paths.textbookDir, {
                responseText: rawAssistant,
                textbookId: context.paths.textbookId,
                conversationId: context.paths.conversationId,
                loadedRange: range,
                write: !authoritativeProgress,
                turnVerdict: turnVerdict,
              });
              if (committed.ok) clearMarkerRejection(context.paths);
              if (committed.ok) {
                // 2026-11-30（P3）：记账成功 ⇒ 用新的已验证教到页覆写快照，
                // 下一轮锚点的硬下限立即跟上（先写旧值的原因见上面注释）。
                cacheReadingSnapshot(context.paths && context.paths.conversationId, Object.assign({}, range, {
                  lastTaughtPage: normalizePage(committed.lastTaughtPage)
                    || normalizePage(existingState.lastTaughtPage || existingState.currentPage) || 0
                }));
              }
              if (committed.ok && authoritativeProgress) {
                await global.__AUTO_ADVANCE__.commitTeachingProgress({
                  profileId: context.body.profileId,
                  worldId: context.body.worldId,
                  textbookId: context.paths.textbookId,
                  conversationId: context.paths.conversationId,
                  clientTurnId: context.body.clientTurnId,
                  progressMode: committed.progressMode || "kb",
                  activeConceptId: committed.activeConceptId,
                  activeIndex: committed.activeIndex,
                  nextConceptId: committed.nextConceptId,
                  newlyCompletedConceptIds: committed.newlyCompletedConceptIds,
                  newlyCompletedTitles: committed.newlyCompletedTitles,
                  lastTaughtPage: committed.lastTaughtPage,
                  loadedRange: range,
                  windowComplete: committed.windowComplete,
                  textbookComplete: committed.textbookComplete,
                });
              } else if (committed.ok) syncTextbookCurrentPage(context.paths, committed.lastTaughtPage);
              else {
                // Refused (or absent) marker: nothing was written, so the row in
                // kb-progress-rejections.jsonl is the only durable trace of this
                // turn's failure. Log every reason here — including
                // `missing_marker`, which the warn line below deliberately
                // skips because it is too common to print on every reel.
                logMarkerRejection({
                  reason: committed.reason,
                  detail: committed.detail,
                  textbookId: context.paths.textbookId,
                  conversationId: context.paths.conversationId,
                  range: range,
                  activeConceptId: committed.activeConceptId
                    || (context.progressContext && context.progressContext.activeConceptId)
                    || "",
                  markerPresent: committed.reason !== "missing_marker",
                });
                // Tell the next turn what went wrong; without this the model
                // repeats the same refused shape until the lesson stalls.
                rememberMarkerRejection(context.paths, committed, range);
                if (committed.reason !== "missing_marker") {
                  // BUG-0016: log the comparison detail (reported vs recorded page,
                  // loaded range), not just the reason, so a rejection is actionable.
                  console.warn("[kb-progress] marker rejected:", committed.reason, committed.detail || {
                    textbookId: context.paths.textbookId,
                    conversationId: context.paths.conversationId,
                    loadedRange: range && (range.startPage + "-" + range.endPage),
                  });
                }
              }
              // Only one authority may count concept checks: with the v3
              // envelope the server owns the completion state, so the old v1
              // counter must not keep running next to it (plan review G6/P5).
              var v1Counting = !turnStateEnabled();
              if (v1Counting && (!context.progressContext || !context.progressContext.forcedFrom || committed.ok)) {
                var progressEntry = context.progressContext && context.progressContext.visible && context.progressContext.visible[0] || null;
                recordConceptCheck(context.paths.textbookDir, {
                  expectedConceptId: context.progressContext && context.progressContext.activeConceptId,
                  responseText: rawAssistant,
                  userText: lastUserText(context.body),
                  cardId: progressEntry && progressEntry.cardId,
                  conceptTitle: progressEntry && progressEntry.title,
                });
              }
              // R1-3：drift 观测 + 看门狗。纯观测，内部吞掉一切失败。
              noteCursorDrift(context, {
                committed: committed,
                questionRail: !!questionRailText,
                derivedMarker: !!(committed && committed.derivedMarker),
              });
            }
          }
        }
        // R0-1：服务器补写的收尾问句在 done 之前推给客户端，追加进同一条气泡。
        if (questionRailText) controller.enqueue(encoder.encode(eventText({ type: "text", text: questionRailText })));
        if (pendingDone) controller.enqueue(encoder.encode(eventText(pendingDone)));
        controller.close();
      } catch (error) {
        if (!upstreamComplete) {
          controller.error(error);
          return;
        }
        // Progress is post-processing; the answer has already been delivered.
        // Erroring the stream here discards queued text and appears as a network failure.
        console.warn("[kb-progress] post-response progress save failed:", error && error.code || "unknown", error && error.message);
        try {
          controller.enqueue(encoder.encode(eventText({
            type: "warning",
            code: "PROGRESS_SAVE_FAILED",
            message: "回答已生成，但学习进度暂未同步。",
          })));
          if (pendingDone) controller.enqueue(encoder.encode(eventText(pendingDone)));
          controller.close();
        } catch (_) { /* The client may have cancelled after receiving the answer. */ }
      }
    },
    cancel(reason) { try { return reader.cancel(reason); } catch (e) {} },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function installRouteWrapper(exported) {
  if (!exported || exported.__kbProgressWrapped) return exported;
  try { Object.defineProperty(exported, "__kbProgressWrapped", { value: true }); } catch (e) {}
  Promise.resolve(exported).then(function (resolved) {
    var routeModule = resolved && resolved.routeModule;
    var methods = routeModule && routeModule.methods;
    if (!methods || typeof methods.POST !== "function" || methods.POST.__kbProgressWrapped) return;
    var originalPost = methods.POST;
    var routeAuthRequests = new WeakSet();
    var wrapped = async function (request, routeContext) {
      // The progress hook runs outside the compiled route's pW decorator. Put
      // it under the same verified capability/ALS first, otherwise path
      // helpers would fall back to the bootstrap account while an SSE request
      // is still in flight. The WeakSet prevents recursion when dispatch calls
      // this wrapper again.
      if (request && (typeof request.url === "string" || request.nextUrl) && !routeAuthRequests.has(request) && global.__SOCRATOPIA_ROUTE_AUTH__ && typeof global.__SOCRATOPIA_ROUTE_AUTH__.dispatch === "function") {
        routeAuthRequests.add(request);
        try {
          return await global.__SOCRATOPIA_ROUTE_AUTH__.dispatch(wrapped, request, [routeContext], "/api/chat");
        } finally {
          routeAuthRequests.delete(request);
        }
      }
      var body = null;
      try { body = await request.clone().json(); } catch (e) {}
      if (!body || typeof body !== "object") return originalPost.call(this, request, routeContext);
      var paths = requestPaths(request, body);
      var closeReadingMemory = false;
      if (paths && global.__CLOSE_READING__ && typeof global.__CLOSE_READING__.prepareMemoryRequest === "function") {
        try { closeReadingMemory = global.__CLOSE_READING__.prepareMemoryRequest(body, paths); }
        catch (closeReadingMemoryError) { console.warn("[close-reading] memory request preparation failed:", closeReadingMemoryError && closeReadingMemoryError.message); }
      }
      if (global.__CLOSE_READING__ && typeof global.__CLOSE_READING__.interceptRequest === "function") {
        try {
          var closeReadingResponse = await global.__CLOSE_READING__.interceptRequest({ request: request, body: body, paths: paths });
          if (closeReadingResponse) return closeReadingResponse;
        } catch (closeReadingError) {
          console.warn("[close-reading] route interception failed:", closeReadingError && closeReadingError.message);
        }
      }
      var endClass = isEndClassRequest(body);
      var trackProgress = shouldTrackTeachingProgress(body, endClass);
      var conversationMeta = paths ? loadConversationMeta(paths) : null;
      var textbookBinding = paths ? validateTextbookBinding(body.textbookId, paths.textbookId, conversationMeta) : null;
      if (endClass) {
        if (!textbookBinding || !textbookBinding.ok) {
          return new Response(JSON.stringify({ error: "Textbook context mismatch; no post-class files were written.", code: textbookBinding && textbookBinding.code || "TEXTBOOK_CONTEXT_MISMATCH" }), {
            status: 409,
            headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
          });
        }
      }
      trackProgress = !!(trackProgress && textbookBinding && textbookBinding.ok);
      // The classroom task (lecture vs. chapter-end exercise practice) is read
      // before progress planning: in exercise mode the KB queue must not choose
      // the teaching direction for this turn.
      var classroomTask = trackProgress && paths && ClassroomTask
        ? ClassroomTask.resolveForRequest({ paths: paths, body: body })
        : null;
      var exerciseMode = !!(classroomTask && classroomTask.task && classroomTask.task.mode === ClassroomTask.MODE_EXERCISE);
      var progressContext = trackProgress && paths ? prepareProgressContext(paths, undefined, { exerciseMode: exerciseMode }) : null;
      var context = { body: body, paths: paths, endClass: endClass, trackProgress: trackProgress, closeReadingMemory: closeReadingMemory, conversationMeta: conversationMeta, progressContext: progressContext, classroomTask: classroomTask, exerciseMode: exerciseMode };
      if (endClass && paths) {
        context.preState = Resume.readState(paths.textbookDir) || null;
        try { context.previousProgress = fs.readFileSync(path.join(paths.textbookDir, "progress.md"), "utf-8"); } catch (e) { context.previousProgress = ""; }
      }
      var requestForRoute = request;
      if (endClass && paths && global.__CLOSE_READING__ && typeof global.__CLOSE_READING__.augmentEndClassRequest === "function") {
        try { requestForRoute = global.__CLOSE_READING__.augmentEndClassRequest(requestForRoute, body, paths); }
        catch (closeReadingMemoryError) { console.warn("[close-reading] memory candidate injection failed:", closeReadingMemoryError && closeReadingMemoryError.message); }
      }
      if (trackProgress && paths) requestForRoute = requestWithProgressDirective(requestForRoute, body, paths, progressContext, classroomTask && classroomTask.task);
      var invokeRoute = function () { return originalPost.call(this, requestForRoute, routeContext); }.bind(this);
      var response = closeReadingMemory && global.__CLOSE_READING__ && typeof global.__CLOSE_READING__.runWithMemoryRequest === "function"
        ? await global.__CLOSE_READING__.runWithMemoryRequest(closeReadingMemory, invokeRoute)
        : await invokeRoute();
      return transformSseResponse(response, context);
    };
    Object.defineProperty(wrapped, "__kbProgressWrapped", { value: true });
    methods.POST = wrapped;
  }).catch(function (error) { console.warn("[kb-progress] route wrapper install failed:", error && error.message); });
  return exported;
}

function installRouteRequireHook() {
  if (global.__KB_PROGRESS_ROUTE_HOOK__) return;
  global.__KB_PROGRESS_ROUTE_HOOK__ = true;
  var Module = require("module");
  var originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    var exported = originalLoad.apply(this, arguments);
    var normalized = String(request || "").replace(/\\/g, "/");
    if (/\/app\/api\/chat\/route\.js$/.test(normalized)) {
      Module._load = originalLoad;
      installRouteWrapper(exported);
    }
    return exported;
  };
}

module.exports = {
  MARKER_OPEN: MARKER_OPEN,
  parseProgressMarker: parseProgressMarker,
  stripProgressMarkers: stripProgressMarkers,
  createStreamStripper: createStreamStripper,
  parseLoadedRangeText: parseLoadedRangeText,
  resolveLoadedRange: resolveLoadedRange,
  loadQueue: loadQueue,
  initialQueueIndex: initialQueueIndex,
  prepareProgressContext: prepareProgressContext,
  validateProgressMarker: validateProgressMarker,
  validatePageMarker: validatePageMarker,
  commitAssistantProgress: commitAssistantProgress,
  markerDirective: markerDirective,
  requestWithProgressDirective: requestWithProgressDirective,
  endsWithCheckQuestion: endsWithCheckQuestion,
  finalQuestionTail: finalQuestionTail,
  isSubstantiveAnswer: isSubstantiveAnswer,
  checkEvidence: checkEvidence,
  recordConceptCheck: recordConceptCheck,
  commitExerciseProgress: commitExerciseProgress,
  isRecoverableForcedReason: isRecoverableForcedReason,
  isRecoverableForcedMarker: isRecoverableForcedMarker,
  logMarkerRejection: logMarkerRejection,
  markerRejectionHint: markerRejectionHint,
  rememberMarkerRejection: rememberMarkerRejection,
  clearMarkerRejection: clearMarkerRejection,
  recentMarkerRejection: recentMarkerRejection,
  rejectionDirectiveLine: rejectionDirectiveLine,
  validateTextbookBinding: validateTextbookBinding,
  progressEntries: progressEntries,
  mergeProgressMd: mergeProgressMd,
  localDateString: localDateString,
  findConcept: findConcept,
  requestPaths: requestPaths,
  loadConversationMeta: loadConversationMeta,
  isEndClassRequest: isEndClassRequest,
  shouldTrackTeachingProgress: shouldTrackTeachingProgress,
  companionName: companionName,
  transformSseResponse: transformSseResponse,
  installRouteWrapper: installRouteWrapper,
  installRouteRequireHook: installRouteRequireHook,
  // Minimal test hooks (plan review P7): they expose the two pure functions
  // of the v3 path so a smoke test can assert the dispatch and the hold /
  // advance translation without booting a server.  They change no runtime
  // behaviour.
  _markerDirectiveForTest: markerDirective,
  _markerFromTurnStateForTest: markerFromTurnState,
  _windowCardsForTest: windowCards,
  // 2026-11-30 加固（R0-1/R0-2/R1-1/R1-3）的测试钩子，同样不改变运行时行为。
  _deriveMarkerFromReplyForTest: deriveMarkerFromReply,
  _answerMatchesCardForTest: answerMatchesCard,
  _noteCursorDriftForTest: noteCursorDrift,
};
