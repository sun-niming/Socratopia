"use strict";

/**
 * Tolerant JSON handling for LLM card/map responses.
 *
 * Why: the card model (MiniMax-M3.1-Flash at effort=low) occasionally emits a
 * response that is *almost* JSON — a markdown fence, a backtick-quoted value,
 * a smart quote, a trailing comma, a stray backslash escape, or one broken
 * card inside an otherwise valid array. The builder used to throw the whole
 * chunk away on the first parse error, which cost a 6-page chunk and therefore
 * the whole KB activation (the build ends in state "partial" as soon as one
 * chunk terminally fails).
 *
 * Two layers:
 *   1. repairJsonText / parseJsonTolerant — conservative text-level repairs.
 *   2. salvageArrayItems — per-item salvage: scan every balanced {...} block
 *      and keep the ones that parse, so one malformed card no longer costs the
 *      whole chunk.
 */

function stripFences(text) {
  return String(text == null ? "" : text)
    .replace(/^\s*```[a-zA-Z0-9_-]*[ \t]*\r?\n?/, "")
    .replace(/\r?\n?\s*```\s*$/, "");
}

// `value` -> "value"  (JSON has no backtick strings)
function backtickStrings(text) {
  return String(text).replace(/`([^`\n]{0,600})`/g, function (_, inner) {
    return JSON.stringify(inner);
  });
}

// Smart quotes -> ASCII quotes.
function smartQuotes(text) {
  return String(text)
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
}

// Remove backslashes that start an invalid JSON escape (e.g. "\p", "\.").
function invalidEscapes(text) {
  return String(text).replace(/\\(?!["\\/bfnrtu])/g, "");
}

// Trailing commas before } or ].
function trailingCommas(text) {
  return String(text).replace(/,(\s*[}\]])/g, "$1");
}

function repairJsonText(text) {
  var s = stripFences(text);
  s = backtickStrings(s);
  s = smartQuotes(s);
  s = invalidEscapes(s);
  s = trailingCommas(s);
  return s;
}

// Parses the raw text or the repaired text; returns null when neither works.
function parseJsonTolerant(text) {
  var raw = String(text == null ? "" : text);
  var candidates = [raw, repairJsonText(raw)];
  for (var i = 0; i < candidates.length; i++) {
    var trimmed = candidates[i].trim();
    if (!trimmed) continue;
    try {
      return JSON.parse(trimmed);
    } catch (e) { /* try the next variant */ }
  }
  return null;
}

// Walks the text and yields every balanced {...} block at any nesting depth,
// skipping braces that live inside JSON string literals.
function balancedBlocks(text) {
  var s = String(text == null ? "" : text);
  var blocks = [];
  var stack = [];
  var inString = false;
  var escaped = false;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === "{") { stack.push(i); continue; }
    if (ch === "}") {
      if (!stack.length) continue;
      var start = stack.pop();
      blocks.push(s.slice(start, i + 1));
    }
  }
  return blocks;
}

// Keeps every block that parses and looks like a card (has a title or a
// definition). Nested objects (qa_pairs entries etc.) are ignored.
function salvageArrayItems(text, requiredKeys) {
  var keys = Array.isArray(requiredKeys) && requiredKeys.length ? requiredKeys : ["title"];
  var out = [];
  var blocks = balancedBlocks(text);
  for (var i = 0; i < blocks.length; i++) {
    var parsed = parseJsonTolerant(blocks[i]);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    var ok = false;
    for (var k = 0; k < keys.length; k++) {
      if (typeof parsed[keys[k]] === "string" && parsed[keys[k]].trim()) { ok = true; break; }
    }
    if (!ok) continue;
    out.push(parsed);
  }
  return out;
}

module.exports = {
  repairJsonText: repairJsonText,
  parseJsonTolerant: parseJsonTolerant,
  balancedBlocks: balancedBlocks,
  salvageArrayItems: salvageArrayItems,
};
