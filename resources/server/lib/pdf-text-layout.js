"use strict";

/**
 * PDF text layout recovery.
 *
 * The naive extractor groups pdfjs text items by Y and concatenates item.str.
 * That throws away everything the page encodes in X:
 *
 *   - code indentation (a monospace listing shifted right by N characters)
 *   - the gap between two separate text runs on the same line
 *
 * Both extractors (lib/pdf-worker.mjs and lib/kb-builder.mjs) used that naive
 * version, so every Python/JS listing reached the tutor unindented and
 * therefore syntactically invalid - the model then quoted the broken listing
 * back at the learner.
 *
 * This module rebuilds the X information:
 *   - indentation for lines drawn in a monospace font (code blocks),
 *   - intra-line gaps, filled with spaces measured in character widths.
 *
 * Pages whose fonts are proportional keep the legacy concatenation, so prose
 * extraction does not change.
 *
 * Measurements come from the KUnc textbook (365-page "LLM应用工程 原文全文汇编"):
 * body font is monospace with charWidth 3.669pt, indent step 14.65pt = 4 chars.
 */

var MIN_MONO_SAMPLES = 3;      // long strings needed before a font counts as monospace
var MONO_SPREAD_LIMIT = 1.25;  // max/min char-width ratio for a monospace font
var BAND_RATIO = 0.04;         // header/footer band, as a share of page height
var MARGIN_CLUSTER_TOLERANCE = 6; // pt around the mode that still counts as body margin
var MAX_INDENT_CHARS = 40;     // deeper than this is a footer, not code
var MIN_BODY_Y = 25;           // pt from the page bottom below which text is a footer

function charWidthOf(item) {
  if (!item || typeof item.str !== "string" || !item.str.length) return 0;
  var width = Number(item.width) || 0;
  if (!(width > 0)) return 0;
  return width / item.str.length;
}

/**
 * Per-font character width and a monospace verdict.
 * A font counts as monospace when its long strings all report the same
 * width-per-character (proportional fonts vary strongly with the sample).
 */
function collectFontStats(items) {
  var byFont = new Map();
  var list = items || [];
  for (var i = 0; i < list.length; i += 1) {
    var item = list[i];
    if (!item || typeof item.str !== "string" || !item.str.length) continue;
    var name = String(item.fontName || "");
    var bucket = byFont.get(name);
    if (!bucket) {
      bucket = [];
      byFont.set(name, bucket);
    }
    bucket.push({ ratio: charWidthOf(item), len: item.str.length });
  }
  var stats = new Map();
  byFont.forEach(function (samples, name) {
    var long = samples.filter(function (s) { return s.len >= 3 && s.ratio > 0; });
    var mono = false;
    var charWidth = 0;
    if (long.length >= MIN_MONO_SAMPLES) {
      var ratios = long.map(function (s) { return s.ratio; }).sort(function (a, b) { return a - b; });
      var min = ratios[0];
      var max = ratios[ratios.length - 1];
      if (max / min < MONO_SPREAD_LIMIT) {
        mono = true;
        charWidth = ratios[Math.floor(ratios.length / 2)];
      }
    }
    stats.set(name, { mono: mono, charWidth: charWidth, count: samples.length });
  });
  return stats;
}

/**
 * Group pdfjs text items into visual lines by Y position.
 * Items keep their original reading order inside a line.
 */
function groupLines(items, yTolerance) {
  var tolerance = Number(yTolerance) > 0 ? Number(yTolerance) : 2;
  var lines = [];
  var lastY = null;
  var current = null;
  var list = items || [];
  for (var i = 0; i < list.length; i += 1) {
    var item = list[i];
    if (!item || !("str" in item)) continue;
    var transform = item.transform || [];
    var y = Number(transform[5]);
    var x = Number(transform[4]);
    if (!isFinite(y)) continue;
    if (lastY === null || Math.abs(y - lastY) > tolerance) {
      current = { y: y, items: [] };
      lines.push(current);
      lastY = y;
    }
    current.items.push({ str: item.str, x: isFinite(x) ? x : 0, width: Number(item.width) || 0, fontName: String(item.fontName || "") });
  }
  return lines;
}

/**
 * Left margin of the page body.
 *
 * The margin is the most common line-start X (the body text sits there) and
 * the cluster around it, so a single outdented line or a centred footer
 * cannot drag the whole page's indentation off.
 */
function bodyLeftMargin(lines) {
  var counts = new Map();
  for (var i = 0; i < lines.length; i += 1) {
    var start = lineStartX(lines[i]);
    if (!isFinite(start)) continue;
    var key = Math.round(start * 10) / 10;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!counts.size) return 0;
  var mode = null;
  var modeCount = -1;
  counts.forEach(function (count, key) {
    if (count > modeCount || (count === modeCount && key < mode)) {
      mode = key;
      modeCount = count;
    }
  });
  var left = Infinity;
  for (var j = 0; j < lines.length; j += 1) {
    var x = lineStartX(lines[j]);
    if (!isFinite(x)) continue;
    if (x > mode + MARGIN_CLUSTER_TOLERANCE) continue;
    if (x < left) left = x;
  }
  return isFinite(left) ? left : mode;
}

function lineStartX(line) {
  var x = Infinity;
  for (var i = 0; i < line.items.length; i += 1) {
    if (line.items[i].x < x) x = line.items[i].x;
  }
  return x;
}

/**
 * Character width of one line, or 0 when the line is not monospace.
 * A line is monospace when its own runs report a stable width-per-character,
 * or when its font is monospace according to the page-level statistics.
 */
function lineCharWidth(line, fonts) {
  var ratios = [];
  for (var i = 0; i < line.items.length; i += 1) {
    var item = line.items[i];
    if (!item.str || item.str.length < 2) continue;
    var ratio = charWidthOf(item);
    if (ratio > 0) ratios.push(ratio);
  }
  if (ratios.length >= 2) {
    var sorted = ratios.slice().sort(function (a, b) { return a - b; });
    if (sorted[sorted.length - 1] / sorted[0] < MONO_SPREAD_LIMIT) {
      return sorted[Math.floor(sorted.length / 2)];
    }
    return 0;
  }
  var font = fonts.get(line.items.length ? line.items[0].fontName : "");
  if (font && font.mono && font.charWidth > 0) return font.charWidth;
  return 0;
}

function renderLine(line, fonts, pageLeft, indentAllowed) {
  var legacy = "";
  for (var i = 0; i < line.items.length; i += 1) legacy += line.items[i].str;

  var meaningful = line.items.filter(function (it) { return it.str && it.str.trim().length; });
  if (!meaningful.length) return legacy;

  var charWidth = lineCharWidth(line, fonts);
  if (!charWidth) return legacy;

  var body = "";
  var previous = null;
  for (var k = 0; k < line.items.length; k += 1) {
    var item = line.items[k];
    if (previous) {
      var gap = item.x - (previous.x + previous.width);
      if (gap > charWidth * 0.5 && !/\s$/.test(body)) {
        body += " ".repeat(Math.max(1, Math.round(gap / charWidth)));
      }
    }
    body += item.str;
    previous = item;
  }
  if (!indentAllowed) return body;

  var lineX = lineStartX(line);
  var indent = Math.max(0, Math.round((lineX - pageLeft) / charWidth));
  // A line that starts far to the right of the text margin is a footer, a
  // page number or a figure caption - not an indented code line.
  if (indent > MAX_INDENT_CHARS) return body;
  if (line.y < MIN_BODY_Y) return body;
  return " ".repeat(indent) + body;
}

/**
 * Assemble one page of pdfjs text items into a string, recovering the
 * indentation and intra-line gaps that the Y-only grouping throws away.
 */
function assemblePageText(items, options) {
  var opts = options || {};
  var lines = groupLines(items, opts.yTolerance);
  if (!lines.length) return "";
  var fonts = collectFontStats(items);
  var pageLeft = bodyLeftMargin(lines);

  var out = [];
  for (var j = 0; j < lines.length; j += 1) {
    var line = lines[j];
    var text = renderLine(line, fonts, pageLeft, true);
    if (text.length) out.push(text);
  }
  return out.join("\n").trim();
}

module.exports = {
  assemblePageText: assemblePageText,
  collectFontStats: collectFontStats,
  groupLines: groupLines,
  bodyLeftMargin: bodyLeftMargin
};
