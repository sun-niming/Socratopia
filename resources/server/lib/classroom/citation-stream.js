"use strict";

/**
 * Display-side citation rewriter for the classroom (plan R4 / P9, solution §6).
 *
 * The SSE stream is a sequence of arbitrary deltas: a citation block can be
 * split across two, three or twenty of them.  The old rewriter flushed every
 * third line, which tore blocks apart — a heading line ("**教材原文**（p.19-20）：")
 * was normalised on its own, the blockquote body lost its ">" markers and the
 * visible bubble kept an orphan ">".
 *
 * This rewriter holds WHOLE blocks instead:
 *
 *   - a heading line, an original line, a translation line, a blockquoted
 *     line, a lone ">" and a lone bold quote belong to one block;
 *   - the block ends at a prose line, a fence line, two consecutive blank
 *     lines, or after MAX_HOLD_LINES lines;
 *   - at the boundary the whole block is normalised once and emitted;
 *   - a block that never reaches a boundary is flushed as it is — no character
 *     is ever dropped;
 *   - text inside a ``` / ~~~ fence and prose lines are passed through byte
 *     for byte.
 *
 * push(delta) -> text that is safe to display now (may be "");
 * flush()     -> the remaining text (call once, right before `done`).
 *
 * The rewrite itself is the same `normalize()` the write path uses, so the
 * live bubble and the saved message cannot drift apart.
 */

var Citation = require("./citation-normalizer.js");

var FENCE_RE = /^\s*(?:```|~~~)/;
var QUOTE_HEAD_RE = /^\s*>\s?/;
var BOLD_QUOTE_PREFIX_RE = /^\*{1,2}[“"「]/;
// A complete citation line: the label, an optional page and the colon.
var CITE_LINE_RE = /^(?:\*\*)?(?:教材原文|课文原文|原文|译文)(?:\*\*)?\s*(?:[（(][^）)]*[）)]|第\s*\d+(?:\s*[-–—~至]\s*\d+)?\s*页)?\s*[:：]/;
// Words that open a citation line; a partial word still counts ("译" -> "译文").
var LABEL_WORDS = ["教材原文", "课文原文", "原文", "译文"];
// A block is never held longer than this; beyond it the text is flushed as it
// is so that the reader never waits for a boundary that may never come.
var MAX_HOLD_LINES = 8;

/** Is `text` the start of a citation line (or of one of its words)? */
function isLabelPrefix(text) {
  var t = String(text == null ? "" : text);
  if (!t) return false;
  for (var i = 0; i < LABEL_WORDS.length; i++) {
    var word = LABEL_WORDS[i];
    if (t.indexOf(word) === 0) return true;   // the line opens with the word
    if (word.indexOf(t) === 0) return true;   // the line is a half typed word
  }
  return false;
}

function createCitationRewriter(options) {
  options = options || {};
  var enabled = options.enabled !== false;
  // "bold" forces emphasis, "plain" strips it, anything else keeps the
  // model's own rendering (learner decision m01220, strategy A).
  var emphasis = options.emphasis === "bold" ? "bold" : options.emphasis === "plain" ? "plain" : "";
  var buffer = [];
  var blankRun = 0;
  var inFence = false;
  var partial = "";

  function rewrite(text) {
    if (!enabled || !text) return text;
    try {
      return Citation.normalize(text, emphasis ? { emphasis: emphasis } : undefined);
    } catch (e) {
      return text;
    }
  }

  /** Emits the held block, normalised as one piece. */
  function flushBuffer() {
    if (!buffer.length) return "";
    var text = rewrite(buffer.join("\n"));
    buffer = [];
    blankRun = 0;
    return text + "\n";
  }

  /** Emits the held block unchanged — the safety valve, never loses a character. */
  function flushBufferRaw() {
    if (!buffer.length) return "";
    var text = buffer.join("\n");
    buffer = [];
    blankRun = 0;
    return text + "\n";
  }

  function classify(line) {
    if (FENCE_RE.test(line)) return "fence";
    if (QUOTE_HEAD_RE.test(line)) return "quote";
    if (CITE_LINE_RE.test(line)) return "cite";
    if (BOLD_QUOTE_PREFIX_RE.test(line)) return "cite";
    if (!line.trim()) return "blank";
    return "text";
  }

  function handleLine(line) {
    var kind = classify(line);
    if (kind === "fence") {
      var beforeFence = flushBuffer();
      inFence = !inFence;
      return beforeFence + line + "\n";
    }
    if (inFence) return line + "\n";
    if (kind === "text") {
      // A prose line ends whatever block was held.
      return flushBuffer() + line + "\n";
    }
    if (kind === "blank") {
      if (!buffer.length) return line + "\n";
      buffer.push(line);
      blankRun++;
      // Two blank lines in a row: the block above them is complete.
      if (blankRun >= 2) return flushBuffer();
      return "";
    }
    buffer.push(line);
    blankRun = 0;
    if (buffer.length >= MAX_HOLD_LINES) return flushBuffer();
    return "";
  }

  /** May the half-received line still become a citation line? */
  function couldBeCitation(text) {
    if (buffer.length) return true;
    var t = String(text == null ? "" : text);
    if (!t) return false;
    if (QUOTE_HEAD_RE.test(t)) return true;
    if (BOLD_QUOTE_PREFIX_RE.test(t)) return true;
    // A half typed label, possibly wrapped in bold: "*", "**", "**教材原文".
    var bare = t.replace(/^\*{1,2}/, "");
    if (bare === "") return /^\*{1,2}$/.test(t);
    return isLabelPrefix(bare);
  }

  if (!enabled) {
    // The kill switch is on: pass everything through, byte for byte.
    return {
      push: function (delta) { return String(delta == null ? "" : delta); },
      flush: function () { return ""; }
    };
  }

  return {
    push: function (delta) {
      var text = partial + String(delta == null ? "" : delta);
      var parts = text.split("\n");
      partial = parts.pop();
      var out = "";
      for (var i = 0; i < parts.length; i++) out += handleLine(parts[i]);
      // A prose line does not have to wait for its newline; only a line that
      // can still turn into a citation is held back.
      if (partial && !couldBeCitation(partial)) {
        out += partial;
        partial = "";
      }
      return out;
    },
    flush: function () {
      var out = "";
      if (partial) {
        out += handleLine(partial);
        partial = "";
      }
      return out + flushBuffer();
    }
  };
}

module.exports = {
  createCitationRewriter: createCitationRewriter,
  LABEL_WORDS: LABEL_WORDS,
  MAX_HOLD_LINES: MAX_HOLD_LINES
};
