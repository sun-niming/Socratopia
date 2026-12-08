"use strict";

/**
 * Canonical textbook-citation shape for the classroom (plan R4 / solution §5).
 *
 * The classroom quotes the textbook in exactly ONE shape:
 *
 *   原文（第 80 页）："逐字原文"
 *   译文：中文
 *
 * Two adjacent lines, the page number only on the first one, the label never
 * replaced by bold, never a blockquote as the only form.
 *
 * W2 replaced the line-based pairing with a BLOCK parser: a heading line, the
 * original line, the translation line and their blockquote markers belong
 * together, so they are read as one block before anything is rewritten.  The
 * block parser understands the shapes the tutor actually produced:
 *
 *   **教材原文**（p.19-20）：      heading — carries the page
 *   > 原文：*…*                   original (blockquote)
 *   >                              blockquote blank
 *   > 译文：…                      translation (blockquote)
 *
 *   原文（p.32）："…"               p.N label
 *   原文："*…*（p.29）"             page at the end of the quote body
 *   **"…"**  +  译文：…             bold quote paired with a translation
 *
 * Rules that keep the data honest:
 *  - a lone bold quote (a role-play line) is NEVER labelled: without a paired
 *    translation it stays exactly as the model wrote it;
 *  - a page number is never invented: a quote without a page stays without one
 *    and the validator reports it;
 *  - normalize() is idempotent and never touches prose, fences or inline code.
 */

// ---- public regexes (kept for backwards compatibility) ------------------
var PAGE_RE = /第\s*(\d+)\s*页/;
var PAGE_PAREN_RE = /[（(]\s*第\s*(\d+)\s*页\s*[)）]/;
var ORIG_RE = /^(?:\*\*)?原文(?:[（(]\s*第\s*\d+\s*页\s*[)）])?\s*[:：]\s*("|“)?(.+?)(?:"|”)?$/;
var TR_RE = /^(?:\*\*)?译文\s*[:：]\s*(.+)$/;
var BOLD_QUOTE_RE = /^\*\*[“"「]([\s\S]+)[”"」]\*\*$/;
var PLAIN_QUOTE_RE = /^[“"「]([\s\S]+)[”"」]$/;

// ---- block parser -------------------------------------------------------
var FENCE_RE = /^\s*(?:```|~~~)/;
var BLOCKQUOTE_RE = /^\s*>\s?/;
var OPEN_QUOTES = "“\"「";
var CLOSE_QUOTES = "”\"」";
var BOLD_WRAP_RE = /^\*\*([\s\S]+)\*\*$/;
var INLINE_TR_RE = /^(.*?)\s*(译文\s*[:：][\s\S]*)$/;
var LABEL_LINE_RE = /^(\*\*)?(教材原文|课文原文|原文)(\*\*)?\s*(.*?)\s*[:：]\s*([\s\S]*)$/;
var TRANSLATION_LINE_RE = /^(?:\*\*)?译文\s*[:：]\s*([\s\S]*)$/;
var PAGE_SCAN_RE = /第\s*(\d+)\s*(?:[-–—~至]\s*(\d+)\s*)?页|[pP]\s*[.．]\s*(\d+)\s*(?:[-–—~至]\s*(\d+)\s*)?/;
var TAIL_PAGE_RES = [
  /[（(]\s*[pP]\.?\s*(\d+(?:\s*[-–—~至]\s*\d+)?)\s*[)）]\s*$/,
  /[（(]\s*第\s*(\d+(?:\s*[-–—~至]\s*\d+)?)\s*页\s*[)）]\s*$/,
  /第\s*(\d+(?:\s*[-–—~至]\s*\d+)?)\s*页\s*$/
];
var RANGE_SPLIT_RE = /[-–—~至]/;
var MAX_BODY_LINES = 3;
var HEADING_REACH_LINES = 3;

function cleanLine(line) {
  return String(line == null ? "" : line).replace(/\s+$/, "");
}

/** Removes one layer of blockquote markers. */
function stripBlockquote(line) {
  return String(line == null ? "" : line).replace(BLOCKQUOTE_RE, "");
}

/** Removes a matching pair of quote characters around the text. */
function stripQuotes(text) {
  var out = String(text == null ? "" : text).trim();
  while (out.length >= 2
    && OPEN_QUOTES.indexOf(out.charAt(0)) >= 0
    && CLOSE_QUOTES.indexOf(out.charAt(out.length - 1)) >= 0) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

/** Removes the emphasis wrapper, if the quote carries one (learner preference). */
function stripEmphasis(text) {
  var m = BOLD_WRAP_RE.exec(String(text == null ? "" : text).trim());
  return m ? { body: m[1].trim(), emphasized: true } : { body: String(text == null ? "" : text), emphasized: false };
}

/**
 * Splits "原文…：\"…\" 译文：…" written on ONE line into its two lines.
 * The classroom rule is two adjacent lines (learner decision, m01220): the
 * translation must never ride along on the original's line.
 */
function splitInlinePair(line) {
  var raw = String(line == null ? "" : line);
  var plain = raw.replace(BLOCKQUOTE_RE, "");
  if (!/^(?:\*\*)?原文/.test(plain)) return [raw];
  var m = INLINE_TR_RE.exec(raw);
  if (!m) return [raw];
  var head = m[1].replace(/\s+$/, "");
  if (!head) return [raw];
  return [head, m[2]];
}

/** Counts the citation pairs that were written on a single line. */
function countInlinePairs(text) {
  var lines = String(text == null ? "" : text).split(/\r?\n/);
  var count = 0;
  for (var i = 0; i < lines.length; i++) {
    if (splitInlinePair(lines[i]).length > 1) count += 1;
  }
  return count;
}

/**
 * Splits a prose line that ends with an inline citation
 * ("…是关键。原文（第 47 页）："…"") into the prose line and the citation line,
 * so the quote and its translation can pair up again.  Only a label that
 * carries a page token is split — prose that merely mentions "原文：" stays.
 */
var INLINE_CITE_RE = /^(.*?[。！？；;])\s*((?:\*\*)?(?:教材原文|课文原文|原文)(?:\*\*)?\s*[（(][^）)]*[）)]\s*[:：].*)$/;
function splitInlineCitation(line) {
  var raw = String(line == null ? "" : line);
  var plain = raw.replace(BLOCKQUOTE_RE, "");
  if (/^(?:\*\*)?(?:教材原文|课文原文|原文)/.test(plain)) return [raw];
  var m = INLINE_CITE_RE.exec(raw);
  if (!m) return [raw];
  return [m[1], m[2]];
}

// "bold" forces emphasis, "plain" strips it, anything else keeps the line as
// the model wrote it.
function boldFor(mode, existing) {
  if (mode === "bold") return true;
  if (mode === "plain") return false;
  return !!existing;
}

// ---- page tokens --------------------------------------------------------

/** Turns "19" / "19-20" into {page, pageEnd, pageLabel}. */
function rangePageInfo(token) {
  var t = String(token == null ? "" : token).trim();
  if (!t) return null;
  var parts = t.split(RANGE_SPLIT_RE);
  var start = String(parts[0] || "").trim();
  var end = parts.length > 1 ? String(parts[1] || "").trim() : "";
  if (!start) return null;
  return { page: start, pageEnd: end, pageLabel: end ? start + "-" + end : start };
}

/** Finds a page token anywhere in a short string. */
function pageToken(text) {
  var m = PAGE_SCAN_RE.exec(String(text == null ? "" : text));
  if (!m) return null;
  var start = m[1] || m[3];
  var end = m[2] || m[4] || "";
  if (!start) return null;
  return {
    page: String(start),
    pageEnd: end ? String(end) : "",
    pageLabel: end ? String(start) + "-" + String(end) : String(start)
  };
}

/** True when the text holds nothing but the page token (and brackets). */
function onlyPageToken(text, token) {
  var rest = String(text == null ? "" : text).replace(PAGE_SCAN_RE, "");
  return /^[\s（）()]*$/.test(rest);
}

/**
 * The leftover of a label head once the page token is removed: a short marker
 * word ("Important" / "Note" / "要点") the tutor wrote between the page and
 * the colon ("原文（p.34）Important：…").  Returns null when the leftover is
 * prose, i.e. when the line is not a label line at all.
 */
function labelMarker(text) {
  var rest = String(text == null ? "" : text).replace(PAGE_SCAN_RE, "");
  rest = rest.replace(/[（(]\s*[）)]/g, "").trim();
  if (!rest) return "";
  if (/^[A-Za-z]{2,12}$/.test(rest)) return rest;
  if (/^[一-龥]{2,6}$/.test(rest)) return rest;
  return null;
}

/** Page token at the very end of a quote body. */
function tailPageInfo(text) {
  var s = String(text == null ? "" : text);
  for (var i = 0; i < TAIL_PAGE_RES.length; i++) {
    var m = TAIL_PAGE_RES[i].exec(s);
    if (m) return rangePageInfo(m[1]);
  }
  return null;
}

/** Drops the page token from the end of a text. */
function removeTailPage(text) {
  var out = String(text == null ? "" : text);
  for (var i = 0; i < TAIL_PAGE_RES.length; i++) out = out.replace(TAIL_PAGE_RES[i], "");
  return out.replace(/\s+$/, "");
}

// ---- line classification -------------------------------------------------

/** Parses "原文（p.32）：…" / "**教材原文**（p.19-20）：" style lines. */
function parseLabelLine(plain) {
  var m = LABEL_LINE_RE.exec(String(plain == null ? "" : plain));
  if (!m) return null;
  var mid = m[4] || "";
  var pageInfo = null;
  var marker = "";
  if (mid) {
    pageInfo = pageToken(mid);
    if (!pageInfo) return null;
    marker = labelMarker(mid);
    if (marker === null) return null;
  }
  return {
    labeled: true,
    label: m[2],
    marker: marker,
    body: (marker ? marker + "：" : "") + String(m[5] || "").trim(),
    pageInfo: pageInfo
  };
}

/** Parses "译文：…" style lines. */
function parseTranslationLine(plain) {
  var m = TRANSLATION_LINE_RE.exec(String(plain == null ? "" : plain));
  if (!m) return null;
  return { body: String(m[1] || "").trim() };
}

/** A lone bold quote line: "**"…"**" / "**"…"**". */
function isBareQuote(plain) {
  return BOLD_QUOTE_RE.test(cleanLine(String(plain == null ? "" : plain)));
}

/**
 * A quoted line that may be a textbook quote: "**"…"**" (bold) or a plain
 * "…" / "…" line.  A plain quote only becomes a citation when a translation
 * follows it; without one it stays the tutor's own line.
 */
function isQuoteLine(plain) {
  var s = cleanLine(String(plain == null ? "" : plain));
  return BOLD_QUOTE_RE.test(s) || PLAIN_QUOTE_RE.test(s);
}

/** A line the tutor marked as a quotation with a blockquote marker. */
function isQuoteBlockLine(text) {
  return /^\s*>/.test(String(text == null ? "" : text));
}

/** The text inside a quoted line (bold quotes keep their emphasis flag). */
function quoteBody(plain) {
  var s = cleanLine(String(plain == null ? "" : plain));
  var bold = BOLD_QUOTE_RE.exec(s);
  if (bold) return { body: bold[1].trim(), emphasized: true };
  var plain2 = PLAIN_QUOTE_RE.exec(s);
  if (plain2) return { body: plain2[1].trim(), emphasized: false };
  return null;
}

/** A code fence line, optionally quoted ("> ```python"). */
function isQuotedFenceLine(text) {
  return /^\s*(?:>\s*)*(?:```|~~~)/.test(String(text == null ? "" : text));
}

/** A blank line inside a block quote (">" on its own). */
function isQuoteBlankLine(text) {
  var s = String(text == null ? "" : text);
  if (!/^\s*>/.test(s)) return false;
  return !stripBlockquote(s).trim();
}

/**
 * The end (exclusive) of a quoted code fence that starts at `from`.
 * Returns -1 when there is no quoted fence there or it is never closed.
 */
function quotedFenceEnd(lines, from) {
  if (from >= lines.length || !isQuotedFenceLine(lines[from].text)) return -1;
  var i = from + 1;
  while (i < lines.length && !isQuotedFenceLine(lines[i].text)) i++;
  if (i >= lines.length) return -1;
  return i + 1;
}

// ---- block collection ---------------------------------------------------

/**
 * Reads one citation block starting at line `i`.
 * Returns {kind:"block", lines, labeled, label, body, emphasized,
 *          labelPage, trPage, translation, hasTranslation, end}.
 */
function collectBlock(lines, i, label) {
  var block = {
    kind: "block",
    lines: [lines[i].text],
    labeled: !!label,
    label: label ? label.label : "",
    body: "",
    emphasized: false,
    labelPage: label ? label.pageInfo : null,
    headingPage: null,
    trPage: null,
    translation: "",
    hasTranslation: false,
    end: i + 1
  };
  var bodySource = label ? label.body : cleanLine(stripBlockquote(lines[i].text));
  var j = i + 1;
  // A label with an empty body takes its text from the next lines (max 3).
  if (label && !bodySource) {
    var taken = 0;
    while (j < lines.length && taken < MAX_BODY_LINES) {
      var entry = lines[j];
      if (entry.fence) break;
      var plain = stripBlockquote(entry.text);
      if (!plain.trim()) break;
      if (parseTranslationLine(plain)) break;
      bodySource = bodySource ? bodySource + "\n" + plain : plain;
      block.lines.push(entry.text);
      taken++;
      j++;
    }
  }
  if (!label) {
    var quoted = quoteBody(bodySource);
    if (quoted) {
      block.body = quoted.body;
      block.emphasized = quoted.emphasized;
    } else if (isQuoteBlockLine(lines[i].text)) {
      // A quoted line without quote marks still carries the textbook text; it
      // only becomes a citation when a translation follows it.
      block.body = bodySource;
    }
  } else {
    block.body = bodySource;
  }
  // A translation may follow: directly, after one blank line, or after a
  // quoted code block the tutor put between the quote and its translation.
  var k = j;
  var kept = [];
  var found = -1;
  if (k < lines.length && !lines[k].fence && !stripBlockquote(lines[k].text).trim()) {
    var nk = k + 1;
    if (nk < lines.length && !lines[nk].fence && parseTranslationLine(stripBlockquote(lines[nk].text))) {
      found = nk;
    }
  }
  if (found < 0 && k < lines.length && !lines[k].fence && parseTranslationLine(stripBlockquote(lines[k].text))) {
    found = k;
  }
  if (found < 0) {
    // The quoted passage may continue with a code block before its translation.
    // The fence stays verbatim; only the pairing of quote and translation is
    // repaired, so the tutor's own layout survives the normalisation.
    var q = k;
    while (q < lines.length && isQuoteBlankLine(lines[q].text)) q++;
    var fenceEnd = quotedFenceEnd(lines, q);
    if (fenceEnd > q) {
      var after = fenceEnd;
      if (after < lines.length && !stripBlockquote(lines[after].text).trim()) {
        var nafter = after + 1;
        if (nafter < lines.length && parseTranslationLine(stripBlockquote(lines[nafter].text))) after = nafter;
      }
      if (after < lines.length && parseTranslationLine(stripBlockquote(lines[after].text))) {
        found = after;
        for (var t = k; t < fenceEnd; t++) kept.push(lines[t].text);
      }
    }
  }
  if (found >= 0) {
    var tr = parseTranslationLine(stripBlockquote(lines[found].text));
    var trBody = tr.body;
    var tp = tailPageInfo(trBody);
    if (tp) {
      trBody = removeTailPage(trBody);
      block.trPage = tp;
    }
    block.translation = trBody;
    block.hasTranslation = true;
    block.kept = kept;
    for (var c = 0; c < kept.length; c++) block.lines.push(kept[c]);
    block.lines.push(lines[found].text);
    block.end = found + 1;
  }
  return block;
}

/** The next meaningful line after `from` (blank lines and fences are skipped). */
function nextSignificantPlain(lines, from) {
  for (var i = from; i < lines.length; i++) {
    if (lines[i].fence) return null;
    var plain = stripBlockquote(lines[i].text);
    if (plain.trim()) return plain;
  }
  return null;
}

/** Splits a text into raw lines, then into citation blocks. */
function parseBlocks(text) {
  var src = String(text == null ? "" : text);
  var rawLines = src.split(/\r?\n/);
  var lines = [];
  var inFence = false;
  for (var i = 0; i < rawLines.length; i++) {
    var raw = rawLines[i];
    if (FENCE_RE.test(raw)) {
      inFence = !inFence;
      lines.push({ text: raw, fence: true });
      continue;
    }
    if (inFence) {
      lines.push({ text: raw, fence: true });
      continue;
    }
    var parts = splitInlinePair(raw);
    for (var p = 0; p < parts.length; p++) {
      var pieces = splitInlineCitation(parts[p]);
      for (var q = 0; q < pieces.length; q++) lines.push({ text: pieces[q], fence: false });
    }
  }

  var blocks = [];
  var headingBlockIndex = -1;
  var headingLineIndex = -1;
  var headingInfo = null;
  var i2 = 0;
  while (i2 < lines.length) {
    var entry = lines[i2];
    if (entry.fence) {
      blocks.push({ kind: "raw", lines: [entry.text] });
      i2++;
      continue;
    }
    var plain = stripBlockquote(entry.text);
    var label = parseLabelLine(plain);
    if (label && !label.body) {
      // A label line with an empty body is either a heading (it hands its page
      // to the following block, which carries its own label) or the start of
      // a quote whose body sits on the following lines.
      var peekPlain = nextSignificantPlain(lines, i2 + 1);
      if (!peekPlain || !parseLabelLine(peekPlain)) {
        var owned = collectBlock(lines, i2, label);
        blocks.push(owned);
        i2 = owned.end;
        continue;
      }
      // heading: it holds the page for the next block and is merged into it
      blocks.push({ kind: "heading", lines: [entry.text], pageInfo: label.pageInfo });
      headingBlockIndex = blocks.length - 1;
      headingLineIndex = i2;
      headingInfo = label.pageInfo;
      i2++;
      continue;
    }
    var bare = !label && (isQuoteLine(plain) || isQuoteBlockLine(entry.text));
    if (label || bare) {
      var block = collectBlock(lines, i2, label);
      var isCitation = !!block.labeled || block.hasTranslation;
      var reachable = headingBlockIndex >= 0
        && (i2 - headingLineIndex - 1) <= HEADING_REACH_LINES;
      if (headingBlockIndex >= 0 && isCitation && reachable) {
        block.headingPage = headingInfo;
        blocks[headingBlockIndex].consumed = true;
        for (var k = headingBlockIndex + 1; k < blocks.length; k++) {
          if (blocks[k].kind === "raw" && isBlankBlock(blocks[k])) blocks[k].consumed = true;
        }
      }
      headingBlockIndex = -1;
      headingLineIndex = -1;
      headingInfo = null;
      blocks.push(block);
      i2 = block.end;
      continue;
    }
    if (parseTranslationLine(plain)) {
      blocks.push({ kind: "orphanTranslation", lines: [entry.text] });
      i2++;
      continue;
    }
    blocks.push({ kind: "raw", lines: [entry.text] });
    i2++;
  }
  return blocks;
}

function isBlankBlock(block) {
  for (var i = 0; i < block.lines.length; i++) {
    if (block.lines[i].trim()) return false;
  }
  return true;
}

/** The quote body of a block, without its quotes, plus its emphasis flag. */
function blockBodyInfo(block) {
  // A quote body that spans several lines is merged into one line, so the
  // canonical shape stays two adjacent lines and normalize() stays idempotent.
  var trimmed = cleanLine(String(block.body == null ? "" : block.body)).replace(/\s*\r?\n\s*/g, " ");
  var pageInfo = null;
  var tail = tailPageInfo(trimmed);
  if (tail) {
    trimmed = removeTailPage(trimmed);
    pageInfo = tail;
  }
  var emphasized = !!block.emphasized;
  var inner = trimmed;
  var quoted = BOLD_QUOTE_RE.exec(cleanLine(trimmed));
  if (quoted) {
    inner = quoted[1];
    emphasized = true;
  } else {
    inner = stripQuotes(trimmed);
  }
  if (!tail) {
    var innerTail = tailPageInfo(inner);
    if (innerTail) {
      inner = removeTailPage(inner);
      pageInfo = innerTail;
    }
  }
  return { body: String(inner).trim(), emphasized: emphasized, pageInfo: pageInfo };
}

/** The page of a block: label > heading > translation tail > quote tail. */
function resolvePage(block, bodyInfo) {
  return block.labelPage || block.headingPage || block.trPage || (bodyInfo && bodyInfo.pageInfo) || null;
}

/** Emits one canonical original line (labels + page + optional emphasis). */
function emitOriginal(pageInfo, body, emphasis) {
  var quoted = emphasis ? "**\"" + body + "\"**" : "\"" + body + "\"";
  if (pageInfo && pageInfo.pageLabel) return "原文（第 " + pageInfo.pageLabel + " 页）：" + quoted;
  return "原文：" + quoted;
}

/**
 * Rewrites every citation block into the canonical two-line shape.
 * Only citation blocks are touched; prose, code fences and blank lines keep
 * their content.  Returns the rewritten text.
 *
 * options.emphasis === "bold" — the learner asked for the original to stand
 * out ("原文这里你可以加点 Markdown 效果"), so the quote body is emitted as
 * `原文（第 N 页）：**"…"**`.  "plain" forces the opposite (used when the
 * learner explicitly wants no emphasis); omitted, a quote that already was
 * bold stays bold — normalisation never strips a rendering the model chose.
 */
function normalize(text, options) {
  var emphasis = options && options.emphasis === "bold" ? "bold"
    : options && options.emphasis === "plain" ? "plain" : "";
  var src = String(text == null ? "" : text);
  if (!src.trim()) return src;
  var blocks = parseBlocks(src);
  var out = [];
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    if (b.consumed) continue;
    if (b.kind === "raw") {
      out.push(b.lines.join("\n"));
      continue;
    }
    if (b.kind === "heading") {
      out.push(b.lines.join("\n"));
      continue;
    }
    if (b.kind === "orphanTranslation") {
      out.push(stripBlockquote(b.lines.join("\n")));
      continue;
    }
    var info = blockBodyInfo(b);
    // A lone bold quote is a role-play line, not a textbook citation: without
    // a paired translation it keeps its own lines, without a label.
    if (!b.labeled && !b.hasTranslation) {
      out.push(b.lines.join("\n"));
      continue;
    }
    var pageInfo = resolvePage(b, info);
    out.push(emitOriginal(pageInfo, info.body, boldFor(emphasis, info.emphasized)));
    if (b.kept && b.kept.length) out.push(b.kept.join("\n"));
    if (b.hasTranslation) out.push("译文：" + b.translation);
  }
  return out.join("\n");
}

/**
 * Lists the citation blocks of a text (already normalized or not).
 * Returns [{original, translation, page, pageEnd, pageLabel, labeled, canonical}].
 */
function extractCitations(text) {
  var blocks = parseBlocks(String(text == null ? "" : text));
  var list = [];
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    if (b.kind !== "block" || b.consumed) continue;
    var info = blockBodyInfo(b);
    // A lone bold quote is a role-play line, not a citation: without a label
    // and without a paired translation it is not listed at all.
    if (!b.labeled && !b.hasTranslation) continue;
    var pageInfo = resolvePage(b, info);
    list.push({
      original: info.body,
      translation: b.hasTranslation ? b.translation : "",
      page: pageInfo ? pageInfo.page : "",
      pageEnd: pageInfo ? pageInfo.pageEnd : "",
      pageLabel: pageInfo ? pageInfo.pageLabel : "",
      labeled: !!b.labeled,
      canonical: !!(b.labeled && pageInfo && b.hasTranslation)
    });
  }
  return list;
}

/**
 * Shape problems of a text, using the same parser as the repair.
 * Returns an array of issue codes (may be empty).
 */
function shapeIssues(text) {
  var issues = [];
  var blocks = parseBlocks(String(text == null ? "" : text));
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    if (b.kind === "orphanTranslation") {
      issues.push("orphan_translation");
      continue;
    }
    if (b.kind !== "block" || b.consumed) continue;
    var info = blockBodyInfo(b);
    if (!info.body) continue;
    // A lone bold quote is a role-play line, not a citation attempt: it never
    // reports a shape problem.
    if (!b.labeled && !b.hasTranslation) continue;
    // The canonical shape is: labelled original line (with its page) + a
    // translation line right below it.
    if (!b.labeled) issues.push("citation_shape_invalid");
    if (!b.hasTranslation) issues.push("citation_shape_invalid");
    if (!resolvePage(b, info)) issues.push("citation_shape_invalid");
  }
  // "原文… 译文…" glued on one line: the translation must sit on its own line.
  if (countInlinePairs(text) > 0) issues.push("citation_layout_inline");
  return dedupe(issues);
}

function dedupe(list) {
  var out = [];
  for (var i = 0; i < list.length; i++) {
    if (out.indexOf(list[i]) < 0) out.push(list[i]);
  }
  return out;
}

/**
 * Parses a line that is (or pretends to be) the original-quote line.
 * Returns {matched, labeled, body, page}.
 * Kept for backwards compatibility — the block parser above is the real one.
 */
function parseOriginal(line) {
  var raw = cleanLine(line);
  var m = ORIG_RE.exec(raw);
  if (m) {
    var unwrapped = stripEmphasis(m[2]);
    var body = stripQuotes(unwrapped.body);
    var page = "";
    var pm = PAGE_PAREN_RE.exec(raw);
    if (pm) page = pm[1];
    else {
      var pm2 = PAGE_RE.exec(raw);
      if (pm2) page = pm2[1];
    }
    body = body.replace(/[（(]\s*第\s*\d+\s*页\s*[)）]\s*$/, "").replace(/\s*第\s*\d+\s*页\s*$/, "").trim();
    var inner = stripEmphasis(body);
    if (inner.emphasized) body = stripQuotes(inner.body);
    return { matched: true, labeled: true, body: body, page: page, emphasized: unwrapped.emphasized || inner.emphasized };
  }
  var bm = BOLD_QUOTE_RE.exec(raw);
  if (bm) {
    return { matched: true, labeled: false, body: stripQuotes(bm[1]), page: "", emphasized: true };
  }
  return { matched: false, labeled: false, body: "", page: "", emphasized: false };
}

/**
 * Parses a translation line.
 * Returns {matched, body, page}.
 */
function parseTranslation(line) {
  var raw = cleanLine(line);
  var m = TR_RE.exec(raw);
  if (!m) return { matched: false, body: "", page: "" };
  var body = m[1].trim();
  var page = "";
  var pm = PAGE_PAREN_RE.exec(body);
  if (pm) {
    page = pm[1];
    body = body.replace(/[（(]\s*第\s*\d+\s*页\s*[)）]\s*$/, "").trim();
  } else {
    var pm2 = PAGE_RE.exec(body);
    if (pm2) {
      page = pm2[1];
      body = body.replace(/[（(]\s*第\s*\d+\s*页\s*[)）]\s*$/, "").replace(/\s*第\s*\d+\s*页\s*$/, "").trim();
    }
  }
  return { matched: true, body: body, page: page };
}

module.exports = {
  PAGE_RE: PAGE_RE,
  PAGE_PAREN_RE: PAGE_PAREN_RE,
  ORIG_RE: ORIG_RE,
  TR_RE: TR_RE,
  BOLD_QUOTE_RE: BOLD_QUOTE_RE,
  normalize: normalize,
  extractCitations: extractCitations,
  shapeIssues: shapeIssues,
  parseOriginal: parseOriginal,
  parseTranslation: parseTranslation,
  stripBlockquote: stripBlockquote,
  stripQuotes: stripQuotes,
  // block-parser internals, exported for the smoke test and the migration tool
  parseBlocks: parseBlocks,
  blockBodyInfo: blockBodyInfo,
  resolvePage: resolvePage,
  pageToken: pageToken,
  tailPageInfo: tailPageInfo,
  countInlinePairs: countInlinePairs
};
