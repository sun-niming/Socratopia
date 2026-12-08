"use strict";

/**
 * Reply sanitizer for assistant messages.
 *
 * Why (see outputs/classroom-error-audit-2026-11-12.md §14):
 * in a 24-call A/B replay of real classroom turns, MiniMax-M3.1-Flash produced
 * one degenerate reply: 8,622 chars where a 4-character phrase repeated 31
 * times in a row ("发生之后发生之后…"), a stray `</think>` tag and the token
 * "Forschungsbefund". A second reply (16,927 chars) started with a quote whose
 * tokens repeated 30 times and then leaked the model's English planning notes.
 * Both failures grow with reply length, and the learner sees them verbatim.
 *
 * What this module does — and what it deliberately does NOT do:
 *  - It never touches normal prose. A reply without a repetition loop, without
 *    model tags and below the cap is returned byte-identical.
 *  - It is model-agnostic and prompt-free: it cannot change what DeepSeek or
 *    MiniMax sends or receives. It only cleans text that is already broken.
 *  - It is conservative: a repetition must be CONSECUTIVE (the same unit
 *    repeated back to back at least 5 times) before anything is cut.
 */

var DEFAULT_MAX_CHARS = 4000;
var MAX_CHARS_ENV = "SOCRATOPIA_REPLY_MAX_CHARS";
var LOOP_MIN_REPEATS = 5;
var LOOP_MIN_UNIT = 4;
var LOOP_MAX_UNIT = 24;
// A paragraph repeated verbatim inside one reply is a defect: the 2026-11-13
// classroom session repeated whole paragraphs (not single tokens), and the
// token loop below cannot see it because the unit is longer than
// LOOP_MAX_UNIT. Paragraphs shorter than this are left alone — a short line
// ("好的。", "记下了。") may legitimately repeat.
var PARAGRAPH_MIN_CHARS = 40;
// Retired 2026-11-17 (WP-N1 of outputs/课堂回复体验修复方案-2026-11-17.md).
// The visible clamp of WP3 cut the reply in front of the learner and left this
// label in the middle of the teaching text. The learner now always sees the
// whole reply, so the label must never reach a user-visible string again. The
// constant stays exported so a stale caller fails loudly instead of silently
// re-adding the label.
var TRUNCATION_MARK = "\n\n…（回复过长，已截断）";
var TRUNCATION_MARK_RETIRED = true;

// --- invisible backstop (2026-11-17, WP-N1) ---
//
// The visible clamp is gone. What is left is a high-threshold guard that
// bounds the COPY of the reply the teaching state machine works with, so a
// runaway answer cannot flood the state. It is invisible by construction: no
// label, no marker, no change to the streamed text and no change to the stored
// chat message. The threshold is deliberately high (1500 chars of teacher
// prose) — the 2026-11-17 field run measured 0/318/403/187 chars of prose in
// four classroom turns, so a normal reply never comes close to it.
//
// The value must stay in sync with teaching-length-budget.js
// (BACKSTOP_CHARS / SOCRATOPIA_TEACHING_BACKSTOP_CHARS); the smoke test
// pins both numbers together.
var CLAMP_BACKSTOP_CHARS = 1500;

// --- hard output clamp (WP3 of outputs/课堂修复收尾执行方案-2026-11-16.md) ---
//
// The prompt-side budget (lib/adaptive/teaching-length-budget.js) is guidance
// only: the classroom audit (outputs/classroom-error-audit-2026-11-12.md
// §1141 / §1455) measured 725-3158 chars against a 600-char budget, 4 of 6
// replay turns over budget. This clamp turns the budget into a guarantee and
// obeys four rules:
//
//   1. Fence aware - a ``` block is atomic. The cut never lands inside one and
//      an oversized fence is dropped whole instead of being cut in half.
//   2. Protocol aware - the [下课] marker and the asset:// / interactive://
//      anchors stay whole; an anchor line does not consume the budget.
//   3. Quote aware - a textbook quote (原文 + 译文 + 页码) does not consume the
//      budget: the budget measures the teacher's own prose.
//   4. Tail aware - the closing question stays the LAST thing in the reply, so
//      lib/progress/kb-progress.js still finds it (endsWithCheckQuestion only
//      looks at the tail). The truncation notice goes BEFORE the question.
//   5. Marker aware - the hidden progress line (<!-- kbProgress: {...} -->)
//      is protocol, not prose: it survives the cut whole and does not consume
//      the budget. A cut inside it would leave the marker unterminated, and
//      lib/progress/kb-progress.js could then neither parse the marker nor
//      find the closing question behind it - the concept check would silently
//      stop counting and the teaching window would never advance.
//
// The body is capped at maxChars; the preserved question adds at most
// CLAMP_TAIL_RESERVE more, so a 600-char budget yields a 600-800 char reply.
var CLAMP_TAIL_RESERVE = 200;
var CLAMP_FENCE_CAP = 4000;
var CLAMP_FENCE_RE = /```[\s\S]*?(?:```|$)/g;
var CLAMP_MARKER_RE = /<!--\s*(?:kbProgress|mdProgress)\s*:[\s\S]*?(?:-->|$)/g;
var CLAMP_QUOTE_RE = /原文|译文/;
var CLAMP_ANCHOR_RE = /^(?:asset|interactive):\/\//;
var CLAMP_PROTECTED_RE = /\[(?:下课|下課|End Class)\]|(?:asset|interactive):\/\/[^\s)\]，。；、]+/gi;

/** Model artifacts that must never reach the learner. */
var TAG_PATTERNS = [
  /<\/?mm:think[^>]*>/gi,
  /<\|im_end\|>/gi,
  /<\|im_start\|>/gi,
  /<\|endoftext\|>/gi,
  /<\/?think>/gi,
];

function resolveMaxChars() {
  var raw = String(process.env[MAX_CHARS_ENV] || "").trim();
  if (!raw) return DEFAULT_MAX_CHARS;
  var n = parseInt(raw, 10);
  if (!isFinite(n) || n <= 0) return DEFAULT_MAX_CHARS;
  return n;
}

/**
 * Finds the first consecutive repetition loop.
 * Returns { at, unit, repeats } or null.
 */
function findRepetitionLoop(text) {
  for (var len = LOOP_MIN_UNIT; len <= LOOP_MAX_UNIT; len++) {
    var i = 0;
    while (i + len <= text.length) {
      var unit = text.slice(i, i + len);
      var n = 1;
      while (i + (n + 1) * len <= text.length && text.slice(i + n * len, i + (n + 1) * len) === unit) n++;
      if (n >= LOOP_MIN_REPEATS) return { at: i, unit: unit, repeats: n };
      i += 1;
    }
  }
  return null;
}

/**
 * Normalizes one block for duplicate detection: fenced code is ignored, the
 * leading markdown markers of every line are dropped, whitespace is collapsed.
 * Text inside words is never touched (so `foo_bar` and `foobar` stay distinct).
 */
function normalizeBlock(block) {
  var s = String(block == null ? "" : block);
  s = s.replace(/```[\s\S]*?```/g, " ");
  s = s
    .split("\n")
    .map(function (line) {
      return line
        .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s*|>\s?)+/, "")
        .replace(/\*\*/g, "");
    })
    .join("\n");
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Removes a paragraph that repeats verbatim earlier in the same reply.
 * Only blocks of at least PARAGRAPH_MIN_CHARS characters qualify, and fenced
 * code blocks are never removed. Returns { text, removed }.
 */
function dedupeParagraphs(text) {
  if (typeof text !== "string" || !text) return { text: text, removed: 0 };
  var blocks = text.split(/\n{2,}/);
  if (blocks.length < 2) return { text: text, removed: 0 };
  var seen = Object.create(null);
  var kept = [];
  var removed = 0;
  for (var i = 0; i < blocks.length; i++) {
    var block = blocks[i];
    if (/^\s*```/.test(block)) {
      kept.push(block);
      continue;
    }
    var key = normalizeBlock(block);
    if (key.length >= PARAGRAPH_MIN_CHARS) {
      if (seen[key]) {
        removed += 1;
        continue;
      }
      seen[key] = true;
    }
    kept.push(block);
  }
  if (!removed) return { text: text, removed: 0 };
  return { text: kept.join("\n\n"), removed: removed };
}

/**
 * Classifies one prose block for the hard clamp.
 *  - "quote"  : a textbook citation (原文 / 译文) — exempt from the budget.
 *  - "anchor" : a protocol anchor line (asset:// / interactive://) — exempt.
 *  - "prose"  : the teacher's own words — this is what the budget measures.
 */
function clampBlockKind(chunk) {
  if (CLAMP_QUOTE_RE.test(chunk)) return "quote";
  if (CLAMP_ANCHOR_RE.test(String(chunk || "").trim())) return "anchor";
  return "prose";
}

function pushProseBlocks(blocks, text, from, to) {
  if (from >= to) return;
  var re = /\n{2,}/g;
  re.lastIndex = from;
  var start = from;
  var m;
  while ((m = re.exec(text)) !== null) {
    if (m.index >= to) break;
    if (m.index > start) {
      blocks.push({ kind: clampBlockKind(text.slice(start, m.index)), start: start, end: m.index });
    }
    start = Math.min(to, m.index + m[0].length);
    if (start >= to) break;
  }
  if (start < to) {
    blocks.push({ kind: clampBlockKind(text.slice(start, to)), start: start, end: to });
  }
}

/**
 * Splits a reply into clamp blocks: fenced blocks are atomic, progress markers
 * are atomic protocol, prose is split on blank lines.
 */
function splitClampBlocks(text) {
  var blocks = [];
  var fenceRe = new RegExp(CLAMP_FENCE_RE.source, "g");
  var markerRe = new RegExp(CLAMP_MARKER_RE.source, "g");
  var pos = 0;
  var fenceM = fenceRe.exec(text);
  var markerM = markerRe.exec(text);
  for (;;) {
    var next = null;
    var isFence = false;
    if (fenceM && markerM) {
      if (fenceM.index <= markerM.index) { next = fenceM; isFence = true; }
      else next = markerM;
    } else if (fenceM) { next = fenceM; isFence = true; }
    else if (markerM) { next = markerM; }
    else break;
    if (next.index > pos) pushProseBlocks(blocks, text, pos, next.index);
    var end = next.index + next[0].length;
    blocks.push({ kind: isFence ? "fence" : "marker", start: next.index, end: end });
    pos = end;
    if (isFence) {
      if (next[0].indexOf("```", 3) < 0) break; // unterminated fence, it ran to the end
      fenceM = fenceRe.exec(text);
    } else {
      markerM = markerRe.exec(text);
    }
  }
  if (pos < text.length) pushProseBlocks(blocks, text, pos, text.length);
  return blocks;
}

/**
 * The hidden progress lines of a reply, kept whole. A marker that falls behind
 * the cut is re-appended at the very end, so the protocol survives a clamp.
 */
function clampMarkerTail(text, cut) {
  var out = "";
  var blocks = splitClampBlocks(String(text == null ? "" : text));
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    if (b.kind !== "marker") continue;
    if (b.start < cut) continue; // it is already part of the kept body
    out += text.slice(b.start, b.end);
  }
  return out;
}

/** The reply without its hidden progress lines. */
function clampStripMarkers(text) {
  return String(text == null ? "" : text).replace(new RegExp(CLAMP_MARKER_RE.source, "g"), "");
}

/** Index just after the last sentence terminator in `s` (0 when there is none). */
function clampLastSentenceEnd(s) {
  for (var i = s.length - 1; i >= 0; i--) {
    var c = s.charAt(i);
    if (c === "。" || c === "！" || c === "？" || c === "!" || c === "?" || c === "\n") return i + 1;
  }
  return 0;
}

/**
 * Keeps a protected token whole: the [下课] marker and the asset:// /
 * interactive:// anchors must never be cut in half.
 */
function adjustForProtectedTokens(text, cut) {
  if (cut <= 0 || cut >= text.length) return cut;
  var re = new RegExp(CLAMP_PROTECTED_RE.source, "gi");
  var m;
  while ((m = re.exec(text)) !== null) {
    var s = m.index;
    var e = m.index + m[0].length;
    if (s >= cut) break;
    if (cut < e) return e - s <= 40 ? e : s;
  }
  return cut;
}

/**
 * The cut index for a reply that must fit into `maxChars` of teacher prose.
 *
 * The result is monotonic: the cost of the blocks that already exist never
 * changes as the reply grows, so the cut only ever moves forward. The chat
 * route relies on that to stream a prefix first and the remainder later.
 */
function clampCutIndex(text, options) {
  var opts = options || {};
  var maxChars = opts.maxChars > 0 ? Math.floor(opts.maxChars) : resolveMaxChars();
  if (typeof text !== "string" || !text) return 0;
  if (text.length <= maxChars) return text.length;
  var blocks = splitClampBlocks(text);
  var used = 0;
  var cut = 0;
  var prevEnd = 0;
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    var cost = b.end - b.start;
    var gap = b.start - prevEnd;
    if (b.kind === "fence") {
      // 2026-11-17 (WP-N4, defect P2-7): a runaway fence used to abort this
      // walk with `return prevEnd`, so the cut jumped BACKWARDS (3987 -> 4 in
      // the field run) and everything already streamed was lost. A fence is
      // atomic and exempt from the budget, so an oversized one is kept whole
      // like any other fence — the cut only ever moves forward.
      cut = b.end; // a fenced block is atomic and does not consume the budget
      prevEnd = b.end;
      continue;
    }
    if (b.kind === "marker") {
      // The hidden progress line is protocol: it stays whole and it does not
      // consume the teacher's budget.
      cut = b.end;
      prevEnd = b.end;
      continue;
    }
    if (b.kind === "quote" || b.kind === "anchor") {
      // exempt from the budget, but a huge one may not swallow the reply
      used += Math.max(0, cost - maxChars) + gap;
      cut = b.end;
      prevEnd = b.end;
      if (used >= maxChars) break;
      continue;
    }
    if (used + gap + cost <= maxChars) {
      used += gap + cost;
      cut = b.end;
      prevEnd = b.end;
      continue;
    }
    var room = maxChars - used - gap;
    if (room > 0) {
      var head = text.slice(b.start, b.start + room);
      var at = clampLastSentenceEnd(head);
      if (at > 0) {
        cut = b.start + at;
        used += gap + at;
      }
    }
    break;
  }
  return adjustForProtectedTokens(text, cut);
}

/**
 * The characters that count against the teaching budget.
 *
 * The teacher's own prose counts; a fenced block (a figure or a code sample)
 * and a citation triple (原文 + 译文 + 页码) do not — they are not the
 * teacher's words, and the plan asks for both to survive the cut. A quote that
 * is bigger than the whole budget still pushes the reply over it; a fence
 * never does, not even a runaway one (2026-11-17, WP-N4, defect P2-7 — the old
 * code counted the whole fence and aborted the cut walk with it).
 * The accounting mirrors clampCutIndex() exactly, so "over budget" and "the
 * cut" always agree.
 */
function countBudgetChars(text, options) {
  var opts = options || {};
  var maxChars = opts.maxChars > 0 ? Math.floor(opts.maxChars) : resolveMaxChars();
  if (typeof text !== "string" || !text) return 0;
  var blocks = splitClampBlocks(text);
  var used = 0;
  var prevEnd = 0;
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    var cost = b.end - b.start;
    var gap = b.start - prevEnd;
    if (b.kind === "fence") {
      // A fence is never prose — not even a runaway one (WP-N4, P2-7). This
      // mirrors clampCutIndex(), so "over budget" and "the cut" agree.
      prevEnd = b.end;
      continue;
    }
    if (b.kind === "marker") {
      // The hidden progress line is protocol, not prose: it never counts.
      prevEnd = b.end;
      continue;
    }
    if (b.kind === "quote" || b.kind === "anchor") {
      used += Math.max(0, cost - maxChars) + gap;
      prevEnd = b.end;
      continue;
    }
    used += gap + cost;
    prevEnd = b.end;
  }
  return used;
}

/**
 * The closing question of a reply: the last question of the tail. It is kept
 * as the last thing in the reply so lib/progress/kb-progress.js still finds it.
 */
function clampClosingQuestion(rest, reserve) {
  var s = String(rest == null ? "" : rest);
  var q = -1;
  for (var i = s.length - 1; i >= 0; i--) {
    var c = s.charAt(i);
    if (c === "？" || c === "?") {
      q = i;
      break;
    }
  }
  if (q < 0) return "";
  var start = 0;
  for (var j = q - 1; j >= 0; j--) {
    var c2 = s.charAt(j);
    if (c2 === "。" || c2 === "！" || c2 === "？" || c2 === "!" || c2 === "?" || c2 === "\n") {
      start = j + 1;
      break;
    }
  }
  var tail = s.slice(start, q + 1).trim();
  if (!tail) return "";
  if (tail.length > reserve) {
    var at = -1;
    for (var k = 0; k < tail.length; k++) {
      var c3 = tail.charAt(k);
      if (c3 === "。" || c3 === "！" || c3 === "？" || c3 === "!" || c3 === "?") {
        at = k;
        break;
      }
    }
    tail = at > 0 ? tail.slice(0, at + 1).trim() : tail.slice(0, reserve).trim();
  }
  return tail;
}

/**
 * Hard output clamp. Returns { text, changed, cut, kept, tail, reasons }.
 * The body is capped at maxChars; the preserved closing question adds up to
 * CLAMP_TAIL_RESERVE more, so a 600-char budget yields a 600-800 char reply.
 *
 * Two rules the field run taught us (2026-11-17):
 *  - the budget measures the teacher's prose, not the raw reply: a reply whose
 *    length comes from a figure or a citation is left alone;
 *  - the truncation notice never lands behind the closing question, because
 *    lib/progress/kb-progress.js only looks at the end of the reply and a
 *    trailing notice would silently kill the concept check.
 */
function clampToBudget(text, options) {
  var opts = options || {};
  var maxChars = opts.maxChars > 0 ? Math.floor(opts.maxChars) : resolveMaxChars();
  var reserve = opts.reserve > 0 ? Math.floor(opts.reserve) : CLAMP_TAIL_RESERVE;
  var reasons = [];
  if (typeof text !== "string" || !text) {
    return { text: text, changed: false, cut: 0, kept: "", tail: "", reasons: reasons };
  }
  var counted = countBudgetChars(text, { maxChars: maxChars });
  if (counted <= maxChars) {
    return { text: text, changed: false, cut: text.length, kept: text, tail: "", reasons: reasons, counted: counted };
  }
  var cut = clampCutIndex(text, { maxChars: maxChars });
  // 2026-11-17 (WP-N4, defect P2-8): a citation triple is kept whole or
  // dropped whole — a cut that would land inside one moves back to its start.
  cut = clampCitationSafeCut(text, cut);
  var kept = text.slice(0, cut);
  var tail = clampClosingQuestion(clampStripMarkers(text.slice(cut)), reserve);
  // 2026-11-17 (WP-N1): the notice is gone. A caller may still pass one
  // explicitly, but the default is an empty string — a learner must never see
  // a governance label in the middle of a teaching reply.
  var notice = opts.notice != null ? String(opts.notice) : "";
  var body = kept;
  var question = "";
  if (tail) {
    question = tail;
  } else {
    // The closing question is already the last thing in the body: it is pulled
    // out so the protocol can be re-appended before it — the question stays
    // the last sentence, because lib/progress/kb-progress.js only looks at
    // the end of the reply.
    var q = clampClosingQuestion(clampStripMarkers(kept), reserve);
    var at = q ? kept.lastIndexOf(q) : -1;
    if (at >= 0 && kept.slice(at + q.length).trim() === "") {
      question = q;
      body = kept.slice(0, at).replace(/\s+$/, "");
    }
  }
  var out = body;
  if (notice) out += notice;
  // The protocol is re-appended whole: the visible anchors / [下课] / citations
  // in front of the question, the hidden progress line last (an unterminated
  // marker swallows everything behind it, so it may not sit in front of the
  // closing question).
  var protocol = clampProtocolTail(text, cut);
  if (protocol) out += (out ? "\n\n" : "") + protocol.replace(/\s+$/, "");
  if (question) out += (out ? "\n\n" : "") + question;
  var marker = clampMarkerTail(text, cut).replace(/\s+$/, "");
  if (marker) out += (out ? "\n\n" : "") + marker;
  reasons.push("truncated");
  return { text: out, changed: out !== text, cut: cut, kept: kept, tail: tail, reasons: reasons, counted: counted };
}

/**
 * The citation groups of a reply: runs of consecutive citation blocks
 * (原文 / 译文 / 页码).
 *
 * 2026-11-17 (WP-N4, defect P2-8): a citation triple is a unit. The learner
 * must never see 原文 without its 译文, so the group is kept whole or dropped
 * whole — never cut in the middle.
 */
function clampCitationGroups(text) {
  var t = String(text == null ? "" : text);
  var blocks = splitClampBlocks(t);
  var groups = [];
  var cur = null;
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    if (b.kind === "quote") {
      if (!cur) cur = { start: b.start, end: b.end };
      else cur.end = b.end;
      continue;
    }
    if (cur) { groups.push(cur); cur = null; }
  }
  if (cur) groups.push(cur);
  return groups;
}

/**
 * Moves a cut back to the start of a citation group it would split.
 * Returns the (possibly unchanged) cut index.
 */
function clampCitationSafeCut(text, cut) {
  var at = cut > 0 ? cut : 0;
  var groups = clampCitationGroups(text);
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i];
    if (g.start < at && at < g.end) return g.start;
  }
  return at;
}

/**
 * The VISIBLE protocol blocks that fell behind a cut: the [下课] / asset:// /
 * interactive:// anchors and the citation triples. They are re-appended whole,
 * so a cut can never eat the protocol, break an anchor in half or leave a
 * citation without its translation.
 *
 * 2026-11-17 (WP-N4, defect P2-8): the old clampMarkerTail() only re-appended
 * the progress marker, so an anchor that fell behind the cut was lost.
 */
function clampProtocolTail(text, cut) {
  var t = String(text == null ? "" : text);
  var at = cut > 0 ? cut : 0;
  var parts = [];
  var blocks = splitClampBlocks(t);
  var groups = clampCitationGroups(t);
  var groupByStart = {};
  for (var gi = 0; gi < groups.length; gi++) groupByStart[groups[gi].start] = groups[gi];
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    if (b.start < at) continue; // still part of the kept body
    if (b.kind === "quote") {
      // a citation triple is re-appended as a whole group
      var g = groupByStart[b.start];
      if (g) {
        parts.push(t.slice(g.start, g.end).replace(/\s+$/, ""));
        while (i + 1 < blocks.length && blocks[i + 1].kind === "quote") i++;
      }
      continue;
    }
    if (b.kind === "marker") continue; // the hidden progress line has its own place
    if (b.kind === "anchor") {
      parts.push(t.slice(b.start, b.end).replace(/\s+$/, ""));
      continue;
    }
    // a [下课] marker that sits inside a prose block
    var chunk = t.slice(b.start, b.end);
    var re = new RegExp(CLAMP_PROTECTED_RE.source, "gi");
    var m;
    while ((m = re.exec(chunk)) !== null) {
      if (m[0].charAt(0) === "[") parts.push(m[0]);
    }
  }
  return parts.join("\n");
}

/**
 * Everything a cut may have left behind: the visible protocol (the anchors,
 * the [下课] marker and the citation triples) and the hidden progress line.
 *
 * The visible protocol comes first and the hidden progress line comes LAST:
 * an unterminated marker swallows everything behind it, so the closing
 * question would disappear from the text the progress reader sees.
 */
function clampProtectedTail(text, cut) {
  var visible = clampProtocolTail(text, cut);
  var marker = clampMarkerTail(text, cut).replace(/\s+$/, "");
  var parts = [];
  if (visible) parts.push(visible.replace(/\s+$/, ""));
  if (marker) parts.push(marker);
  return parts.join("\n\n");
}

/**
 * A paragraph-aware cut index for the invisible backstop.
 *
 * Unlike clampCutIndex() — which cuts inside a paragraph at the last sentence
 * end — this one stops BEFORE the first paragraph that does not fit, so the
 * kept body always ends on a paragraph boundary. When even the first paragraph
 * is over the budget it falls back to a sentence end, and to the first
 * sentence when even that does not fit.
 */
function clampParagraphCut(text, maxChars) {
  var t = String(text == null ? "" : text);
  var blocks = splitClampBlocks(t);
  var used = 0;
  var prevEnd = 0;
  var cut = 0;
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    var cost = b.end - b.start;
    var gap = b.start - prevEnd;
    if (b.kind === "fence" || b.kind === "marker") {
      cut = b.end; // atomic, does not consume the budget
      prevEnd = b.end;
      continue;
    }
    if (b.kind === "quote" || b.kind === "anchor") {
      used += Math.max(0, cost - maxChars) + gap;
      cut = b.end;
      prevEnd = b.end;
      if (used >= maxChars) break;
      continue;
    }
    if (used + gap + cost <= maxChars) {
      used += gap + cost;
      cut = b.end;
      prevEnd = b.end;
      continue;
    }
    break; // this paragraph does not fit: stop on the paragraph boundary
  }
  if (cut <= 0) {
    cut = clampCutIndex(t, { maxChars: maxChars });
    if (cut <= 0) {
      var sentence = clampLastSentenceEnd(t);
      cut = sentence > 0 ? sentence : Math.min(t.length, maxChars);
    }
  }
  return cut;
}

/**
 * The invisible backstop (2026-11-17, WP-N1).
 *
 * Returns { text, changed, fired, counted, kept, cut, tail }.
 *  - fired: false means the reply was inside the budget and nothing happened;
 *  - the cut lands on a paragraph boundary, the closing question stays the
 *    last visible sentence and the protocol (progress marker, [下课] and the
 *    asset:// / interactive:// anchors) is re-appended whole;
 *  - there is NO notice: the output is shorter, not annotated.
 *
 * The caller decides where this copy goes. The chat route uses it for the
 * teaching-state copy only — the streamed text and the stored chat message
 * always carry the full reply.
 */
function clampInvisible(text, options) {
  var opts = options || {};
  var maxChars = opts.maxChars > 0 ? Math.floor(opts.maxChars) : CLAMP_BACKSTOP_CHARS;
  var t = String(text == null ? "" : text);
  if (!t) {
    return { text: text, changed: false, fired: false, counted: 0, kept: "", cut: 0, tail: "" };
  }
  var counted = countBudgetChars(t, { maxChars: maxChars });
  if (counted <= maxChars) {
    return { text: t, changed: false, fired: false, counted: counted, kept: t, cut: t.length, tail: "" };
  }
  var cut = clampParagraphCut(t, maxChars);
  // A citation triple is kept whole or dropped whole (WP-N4, defect P2-8).
  cut = clampCitationSafeCut(t, cut);
  var kept = t.slice(0, cut).replace(/\s+$/, "");
  var question = clampClosingQuestion(clampStripMarkers(t.slice(cut)), CLAMP_TAIL_RESERVE);
  // The closing question must be the last visible sentence: pull it out of the
  // body when the body still ends with it, so it can be re-appended last.
  var at = question ? kept.lastIndexOf(question) : -1;
  if (at >= 0 && kept.slice(at + question.length).trim() === "") {
    kept = kept.slice(0, at).replace(/\s+$/, "");
  }
  var protocol = clampProtocolTail(t, cut);
  var out = kept;
  if (protocol) out += "\n\n" + protocol.replace(/\s+$/, "");
  if (question) out += "\n\n" + question;
  // The hidden progress line stays last: an unterminated marker swallows
  // everything behind it, and the closing question must survive that.
  var marker = clampMarkerTail(t, cut).replace(/\s+$/, "");
  if (marker) out += "\n\n" + marker;
  return { text: out, changed: out !== t, fired: true, counted: counted, kept: kept, cut: cut, tail: question };
}

/**
 * Sanitizes an assistant reply.
 * Returns { text, changed, reasons } — `text` is byte-identical to the input
 * when nothing had to be repaired.
 */
function sanitizeReply(text, options) {
  var opts = options || {};
  var reasons = [];
  if (typeof text !== "string" || !text) {
    return { text: text, changed: false, reasons: reasons };
  }

  var out = text;

  // 1. consecutive repetition loop -> cut from the loop start
  var loop = findRepetitionLoop(out);
  if (loop) {
    out = out.slice(0, loop.at) + "…（此处出现异常重复，已截断）";
    reasons.push("repetition:" + loop.unit.slice(0, 8) + "x" + loop.repeats);
  }

  // 2. stray model tags
  for (var i = 0; i < TAG_PATTERNS.length; i++) {
    if (TAG_PATTERNS[i].test(out)) {
      out = out.replace(TAG_PATTERNS[i], "");
      reasons.push("tag");
    }
    TAG_PATTERNS[i].lastIndex = 0;
  }

  // 3. a whole paragraph repeated verbatim (the token loop above cannot see it)
  var deduped = dedupeParagraphs(out);
  if (deduped.removed > 0) {
    out = deduped.text;
    reasons.push("paragraph-dup:" + deduped.removed);
  }

  // 4. hard cap — fence aware, quote aware, closing question kept last.
  //    2026-11-17 (WP-N1): the cap only applies when the caller asks for one.
  //    The write path (lib/assets/intents.js) stores the FULL reply, so the
  //    old default cap of 4000 no longer truncates a stored message.
  var cap = opts.maxChars > 0 ? Math.floor(opts.maxChars) : 0;
  if (cap > 0 && countBudgetChars(out, { maxChars: cap }) > cap) {
    var clamped = clampToBudget(out, { maxChars: cap });
    out = clamped.text;
    reasons.push("truncated");
  }

  return { text: out, changed: out !== text, reasons: reasons };
}

module.exports = {
  DEFAULT_MAX_CHARS: DEFAULT_MAX_CHARS,
  MAX_CHARS_ENV: MAX_CHARS_ENV,
  LOOP_MIN_REPEATS: LOOP_MIN_REPEATS,
  PARAGRAPH_MIN_CHARS: PARAGRAPH_MIN_CHARS,
  CLAMP_TAIL_RESERVE: CLAMP_TAIL_RESERVE,
  CLAMP_BACKSTOP_CHARS: CLAMP_BACKSTOP_CHARS,
  TRUNCATION_MARK: TRUNCATION_MARK,
  TRUNCATION_MARK_RETIRED: TRUNCATION_MARK_RETIRED,
  clampClosingQuestion: clampClosingQuestion,
  clampCitationGroups: clampCitationGroups,
  clampCitationSafeCut: clampCitationSafeCut,
  clampCutIndex: clampCutIndex,
  clampMarkerTail: clampMarkerTail,
  clampParagraphCut: clampParagraphCut,
  clampProtectedTail: clampProtectedTail,
  clampProtocolTail: clampProtocolTail,
  clampStripMarkers: clampStripMarkers,
  clampToBudget: clampToBudget,
  clampInvisible: clampInvisible,
  countBudgetChars: countBudgetChars,
  dedupeParagraphs: dedupeParagraphs,
  findRepetitionLoop: findRepetitionLoop,
  normalizeBlock: normalizeBlock,
  resolveMaxChars: resolveMaxChars,
  sanitizeReply: sanitizeReply,
};
