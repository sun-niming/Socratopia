"use strict";

/**
 * 课堂约定库（独立约定库）
 *
 * Why this module exists (D4 / 约定库独立化):
 *   the learner's standing agreements ("此后每次引用都要附原文—译文—页码")
 *   used to be mined out of textbooks/<id>/progress.md — a per-lesson log.
 *   An agreement is a cross-lesson promise, so parking it inside the lesson
 *   log meant it died with the lesson (progress.md is rewritten every
 *   lesson) and the next teacher had to dig a sentence out of a 4 KB
 *   流水账.  This module owns a dedicated store instead:
 *
 *     <worldDir>/classroom_agreements.md
 *
 *   The store is WORLD-scoped on purpose: an agreement belongs to the
 *   learner + world, not to one textbook, so switching the textbook keeps
 *   it and two textbooks of the same world share it.
 *
 * Independence from the tier mapping (档位与约定库独立化):
 *   this module knows nothing about models, tiers, set.json or the model
 *   router.  Reading and writing the store never consults the tier, and the
 *   tier can never change the store's content.  The classroom contract
 *   module is the only place where the two meet, and they meet in one
 *   direction only: the contract reads the store, the store never reads the
 *   contract.
 *
 * File format:
 *   - one agreement per line, the learner's own words, verbatim
 *   - an optional HTML comment in front of a line records its provenance
 *     (<!-- source: end-class | textbook: book_a | at: 2026-11-17 -->);
 *     comments are stripped on read, so they never reach the prompt
 *   - "# ..." heading lines are structural and ignored
 */

var fs = require("fs");
var path = require("path");

// The store lives on the WORLD scope, so it survives a textbook switch.
var AGREEMENT_STORE_FILE = "classroom_agreements.md";
var AGREEMENT_STORE_SOURCE = "classroom_agreements.md";
var AGREEMENT_STORE_HEADER = "# 课堂约定库（跨课堂有效；一行一条约定，注释行记录来源）";

// Mining limits (shared with the classroom contract so both sides agree).
var MAX_ITEMS = 6;
var MAX_ITEM_CHARS = 240;
// A migration moves everything it finds, not just the first six.
var MAX_MIGRATED_ITEMS = 64;

// Words that mark a line as a standing agreement / classroom rule.
// The format words matter: a learner who asks for "原文 然后换行写译文" or
// "引用时加粗" is stating a rendering rule, and that rule has to reach the
// store — otherwise the contract never learns it (plan R3.1).
var AGREEMENT_HINTS = [
  "规则", "约定", "沿用", "要求", "习惯", "每次引用", "此后", "以后",
  "必须", "重画", "别跳", "不要跳", "记住", "照做", "作为课堂",
  "契约", "格式", "排版", "换行", "引用", "原文", "译文", "页码",
  "加粗", "标题", "编号", "列表", "表格", "代码块", "不要用",
];

// Second gate: the sentence must also read like an instruction / standing
// rule, not like a note about what happened.  Without it the broad format
// words above would turn a lesson log ("这一段只是普通记录，讲了当天的页码
// 范围。") into a classroom rule — the word 页码 is about the topic there,
// not about a rule the learner set.
var AGREEMENT_DIRECTIVES = [
  "规则", "约定", "沿用", "要求", "习惯", "此后", "以后", "每次",
  "必须", "记住", "照做", "作为课堂", "别", "不要", "请", "改成",
  "写成", "加点", "加上", "换行", "分开", "单独", "放在", "格式",
  "排版", "契约", "一律", "统一", "可以",
];

/**
 * Format preferences a learner can state in words ("原文加点 Markdown 效果",
 * "译文另起一行").  They are not agreements — they are rendering rules, so
 * they live in a structured head of the store instead of the agreement list
 * (plan R3.3).  The contract turns them into deterministic rendering
 * instructions, so the model never improvises a quote shape again (E12).
 */
var FORMAT_RULES = [
  { test: /原文.*(加粗|粗体)/, key: "citation.emphasizeOriginal", value: true },
  { test: /(换行|另起一行).*译文/, key: "citation.newlineBeforeTranslation", value: true },
  { test: /(不要|别).*(引用块|blockquote)/, key: "citation.noBlockquote", value: true },
  { test: /(标题|小标题).*加粗/, key: "heading.bold", value: true },
  // "原文这里你可以加点 Markdown 效果" — the learner's own phrasing (E3).
  { test: /原文.*(Markdown|markdown)/, key: "citation.emphasizeOriginal", value: true },
];

function cleanLine(line) {
  return String(line == null ? "" : line)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^[#>*\s\-·]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function hasAgreementHint(line) {
  for (var i = 0; i < AGREEMENT_HINTS.length; i++) {
    if (line.indexOf(AGREEMENT_HINTS[i]) >= 0) return true;
  }
  return false;
}

function hasDirectiveCue(line) {
  for (var i = 0; i < AGREEMENT_DIRECTIVES.length; i++) {
    if (line.indexOf(AGREEMENT_DIRECTIVES[i]) >= 0) return true;
  }
  return false;
}

function looksLikeAgreement(line) {
  if (!line) return false;
  if (line.length < 8 || line.length > MAX_ITEM_CHARS) return false;
  if (!/[㐀-鿿]/.test(line)) return false;
  if (!hasAgreementHint(line)) return false;
  return hasDirectiveCue(line);
}

/**
 * Pull agreement-shaped sentences out of a markdown blob.
 */
function mineAgreements(text, limit) {
  var max = limit || MAX_ITEMS;
  var out = [];
  var seen = {};
  String(text == null ? "" : text).split(/\r?\n/).forEach(function (raw) {
    var line = cleanLine(raw);
    if (!line) return;
    // One lesson-log line can carry several sentences; the agreement is
    // usually one of them, so mine per sentence instead of per line.
    line.split(/(?<=[。；;！!？?])/).forEach(function (part) {
      var sentence = cleanLine(part);
      if (!looksLikeAgreement(sentence)) return;
      if (seen[sentence]) return;
      seen[sentence] = 1;
      out.push(sentence);
    });
  });
  return out.slice(0, max);
}

/**
 * The agreement lines of a hand-curated file (classroom_agreement.md):
 * one agreement per line.  Headings and comment-only lines are structure,
 * not agreements, and are skipped.
 */
function curatedAgreementLines(text) {
  var lines = [];
  String(text == null ? "" : text).split(/\r?\n/).forEach(function (raw) {
    var line = String(raw == null ? "" : raw).trim();
    if (!line) return;
    if (line.charAt(0) === "#") return;              // heading, not an agreement
    if (/^<!--[\s\S]*?-->$/.test(line)) return;      // comment-only line
    var value = cleanLine(line);
    if (!value) return;
    if (!/[㐀-鿿]/.test(value)) return;
    if (lines.indexOf(value) >= 0) return;
    lines.push(value);
  });
  return lines;
}

/**
 * A path segment coming from the outside: only plain ids, never a path.
 * The classroom contract uses the same whitelist, so both modules agree on
 * what a trusted id looks like.
 */
function safeSegment(value) {
  var text = String(value == null ? "" : value).trim();
  if (!text || text.length > 128) return "";
  if (!/^[A-Za-z0-9._-]+$/.test(text)) return "";
  if (text === "." || text === "..") return "";
  return text;
}

function readTextSafe(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    return "";
  }
}

/**
 * The store path.  The world directory is a trusted, already-resolved
 * directory (classroom-contract.resolveWorldPaths / rememberContext build it
 * from whitelisted ids); only the fixed file name is appended here, so no
 * untrusted id can ever become a path segment.
 */
function agreementStorePath(worldDir) {
  var dir = String(worldDir == null ? "" : worldDir).trim();
  if (!dir) return "";
  return path.join(dir, AGREEMENT_STORE_FILE);
}

function readStoreText(worldDir) {
  var file = agreementStorePath(worldDir);
  if (!file) return "";
  return readTextSafe(file);
}

/**
 * Parse the store file.  One agreement per line, kept verbatim; the comment
 * line in front of it is the provenance.  Headings and comment-only lines are
 * structural and never become agreements.
 */
function parseStoreText(text) {
  var entries = [];
  var pendingSource = "";
  String(text == null ? "" : text).split(/\r?\n/).forEach(function (raw) {
    var line = String(raw == null ? "" : raw);
    var comment = /<!--([\s\S]*?)-->/.exec(line);
    var rest = line.replace(/<!--[\s\S]*?-->/g, "").trim();
    if (comment) {
      var note = String(comment[1] || "").trim();
      if (note) pendingSource = note;
      if (!rest) return; // comment-only line: provenance for the next entry
    }
    if (!rest) return;
    if (rest.charAt(0) === "#") return; // heading, not an agreement
    if (!/[㐀-鿿]/.test(rest)) return; // agreements are Chinese sentences
    // A hand-edited list marker is structure, not part of the sentence.
    var value = rest.replace(/^[-*+·]\s+/, "");
    if (!value) return;
    entries.push({ text: value, source: pendingSource || AGREEMENT_STORE_SOURCE });
    pendingSource = "";
  });
  return entries;
}

/**
 * The rendering rules a learner's words imply.
 * @param {string} text the learner's own words
 * @returns {Array} [{ key, value }]
 */
function mineFormatRules(text) {
  var out = [];
  var seen = {};
  var source = String(text == null ? "" : text);
  for (var i = 0; i < FORMAT_RULES.length; i++) {
    if (!FORMAT_RULES[i].test.test(source)) continue;
    if (seen[FORMAT_RULES[i].key]) continue;
    seen[FORMAT_RULES[i].key] = 1;
    out.push({ key: FORMAT_RULES[i].key, value: FORMAT_RULES[i].value });
  }
  return out;
}

/**
 * The structured head of the store file (YAML front matter).  It carries the
 * rendering rules; the agreement lines below it stay human readable.
 */
function formatFrontMatter(rules) {
  if (!rules || !rules.length) return "";
  var out = "---\nformat:\n";
  rules.forEach(function (rule) {
    if (!rule || !rule.key) return;
    out += "  " + rule.key + ": " + (rule.value ? "true" : "false") + "\n";
  });
  out += "---\n";
  return out;
}

/**
 * Split the store file into its front matter and the rest.
 */
function splitFrontMatter(text) {
  var raw = String(text == null ? "" : text);
  var match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(raw);
  if (!match) return { rules: [], body: raw };
  var rules = [];
  String(match[1] || "").split(/\r?\n/).forEach(function (line) {
    var pair = /^\s+([A-Za-z][\w.]*)\s*:\s*(true|false)\s*$/.exec(line);
    if (!pair) return;
    rules.push({ key: pair[1], value: pair[2] === "true" });
  });
  return { rules: rules, body: raw.slice(match[0].length) };
}

function readFormatRules(worldDir) {
  return splitFrontMatter(readStoreText(worldDir)).rules;
}

/**
 * Merge rendering rules into the store head.  Idempotent: the same rule is
 * never written twice, and a write failure never throws.
 */
function writeFormatRules(worldDir, rules) {
  var file = agreementStorePath(worldDir);
  if (!file) return { rules: [], path: "", error: new Error("missing world directory") };
  var list = Array.isArray(rules) ? rules : (rules == null ? [] : [rules]);
  if (!list.length) return { rules: readFormatRules(worldDir), path: file, error: null };
  var split = splitFrontMatter(readStoreText(worldDir));
  var merged = {};
  var order = [];
  split.rules.forEach(function (rule) {
    merged[rule.key] = rule.value;
    order.push(rule.key);
  });
  list.forEach(function (rule) {
    if (!rule || !rule.key) return;
    if (!(rule.key in merged)) order.push(rule.key);
    merged[rule.key] = !!rule.value;
  });
  var rules2 = order.map(function (key) { return { key: key, value: !!merged[key] }; });
  var body = split.body.replace(/^\s+/, "");
  if (!body.trim()) body = AGREEMENT_STORE_HEADER + "\n\n";
  var next = formatFrontMatter(rules2) + body;
  try {
    writeStoreText(file, next);
  } catch (err) {
    return { rules: rules2, path: file, error: err };
  }
  return { rules: rules2, path: file, error: null };
}

/**
 * Read the independent agreement store of a world.
 * Returns [{ text, source }] — the learner's own words, verbatim.
 */
function readAgreements(worldDir) {
  return parseStoreText(readStoreText(worldDir));
}

function writeStoreText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  var temp = file + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(temp, text, "utf8");
  fs.renameSync(temp, file);
}

function itemText(item) {
  if (item && typeof item === "object") return String(item.text == null ? "" : item.text).trim();
  return String(item == null ? "" : item).trim();
}

function itemSource(item, fallback) {
  if (item && typeof item === "object" && item.source) return String(item.source).trim();
  return fallback;
}

/**
 * Append agreements to the independent store.
 *
 * Idempotent: a sentence that is already in the store is never written
 * twice.  A write failure never throws — the caller decides what a failed
 * store means for the lesson (the end-class commit must not fail because of
 * it).
 *
 * @param {string} worldDir  world directory (trusted, already resolved)
 * @param {Array} items      agreement sentences (strings or {text, source})
 * @param {Object} options   { source, at }
 */
function appendAgreements(worldDir, items, options) {
  options = options || {};
  var file = agreementStorePath(worldDir);
  var result = { added: [], skipped: [], path: file, error: null };
  if (!file) {
    result.error = "missing world directory";
    return result;
  }
  var list = Array.isArray(items) ? items : (items == null ? [] : [items]);
  var current = readStoreText(worldDir);
  var seen = {};
  parseStoreText(current).forEach(function (entry) {
    seen[entry.text] = 1;
  });
  var defaultSource = String(options.source || AGREEMENT_STORE_SOURCE);
  var stamp = String(options.at || new Date().toISOString());
  var additions = [];
  list.forEach(function (item) {
    var value = itemText(item);
    if (!value) return;
    if (value.length > MAX_ITEM_CHARS) {
      result.skipped.push(value);
      return;
    }
    if (seen[value]) {
      result.skipped.push(value);
      return;
    }
    seen[value] = 1;
    additions.push({ text: value, source: itemSource(item, defaultSource) });
  });
  if (!additions.length) return result;
  var chunk = "";
  additions.forEach(function (entry) {
    chunk += "<!-- source: " + entry.source + " | at: " + stamp + " -->\n" + entry.text + "\n";
  });
  var next;
  if (current.trim()) {
    next = current.replace(/\s*$/, "") + "\n" + chunk;
  } else {
    next = AGREEMENT_STORE_HEADER + "\n\n" + chunk;
  }
  try {
    writeStoreText(file, next);
  } catch (err) {
    result.error = err;
    return result;
  }
  result.added = additions.map(function (entry) { return entry.text; });
  return result;
}

/**
 * Mine the agreement-shaped sentences out of a markdown blob and store them.
 */
function mineAndAppend(worldDir, text, options) {
  return appendAgreements(worldDir, mineAgreements(text), options);
}

/**
 * Capture the agreements a learner states in the turn that is being written.
 *
 * The old path only mined the end-of-class note, so a rule the learner gives
 * mid-lesson ("原文 然后换行写译文") was known one lesson too late — the
 * contract for the very turn it was asked in did not contain it (plan R3.2).
 *
 * Only the learner's own words of this turn are mined, so nothing the tutor
 * said can turn into a standing rule.  A failure never throws: the lesson
 * continues, the agreement is simply not stored yet.
 *
 * @param {string} worldDir    world directory (trusted, already resolved)
 * @param {string} learnerText the learner's own words of this turn
 * @param {Object} options     { source, at }
 */
function captureTurnAgreements(worldDir, learnerText, options) {
  var text = String(learnerText == null ? "" : learnerText);
  var empty = { added: [], skipped: [], path: agreementStorePath(worldDir), error: null, formatRules: [] };
  if (!text.trim()) return empty;
  try {
    // Rendering preferences go into the structured head, not the list.
    var formatRules = mineFormatRules(text);
    if (formatRules.length) {
      var written = writeFormatRules(worldDir, formatRules);
      empty.formatRules = written.rules || [];
      if (written.error) empty.error = written.error;
    }
    var mined = mineAgreements(text, 2);
    if (!mined.length) return empty;
    var result = appendAgreements(worldDir, mined, options);
    result.formatRules = empty.formatRules;
    return result;
  } catch (err) {
    return { added: [], skipped: [], path: agreementStorePath(worldDir), error: err, formatRules: empty.formatRules };
  }
}

/**
 * One-off migration: move the agreements that today only exist inside a
 * textbook's progress.md / classroom_agreement.md into the independent store.
 *
 * - idempotent: the store dedupes by content, so a second run adds nothing
 * - the source files are never deleted or rewritten (other modules read
 *   progress.md as a lesson log)
 * - the provenance comment records that the entry was migrated
 */
function migrateTextbookAgreements(worldDir, textbookId, options) {
  options = options || {};
  var result = {
    added: [],
    skipped: [],
    textbookId: "",
    scanned: 0,
    path: agreementStorePath(worldDir),
    error: null,
  };
  var dir = String(worldDir == null ? "" : worldDir).trim();
  if (!dir) {
    result.error = "missing world directory";
    return result;
  }
  var tid = safeSegment(textbookId);
  if (!tid) {
    result.error = "invalid textbook id";
    return result;
  }
  result.textbookId = tid;
  var textbookDir = path.join(dir, "textbooks", tid);
  var stamp = String(options.at || new Date().toISOString().slice(0, 10));
  var groups = [];

  // 1. the lesson log: sentence-level mining (the same rule as the read side)
  var progress = readTextSafe(path.join(textbookDir, "progress.md"));
  if (progress.trim()) {
    var mined = mineAgreements(progress, MAX_MIGRATED_ITEMS);
    if (mined.length) {
      groups.push({
        source: "progress.md | textbook: " + tid + " | migrated: " + stamp,
        texts: mined,
      });
    }
  }

  // 2. the hand-curated file: one agreement per line
  var curated = readTextSafe(path.join(textbookDir, "classroom_agreement.md"));
  if (curated.trim()) {
    var lines = curatedAgreementLines(curated);
    if (lines.length) {
      groups.push({
        source: "classroom_agreement.md | textbook: " + tid + " | migrated: " + stamp,
        texts: lines,
      });
    }
  }

  groups.forEach(function (group) {
    var outcome = appendAgreements(dir, group.texts, { source: group.source, at: stamp });
    if (outcome.error) {
      result.error = outcome.error;
      return;
    }
    outcome.added.forEach(function (text) { result.added.push(text); });
    outcome.skipped.forEach(function (text) { result.skipped.push(text); });
  });
  result.scanned = result.added.length + result.skipped.length;
  return result;
}

module.exports = {
  AGREEMENT_DIRECTIVES: AGREEMENT_DIRECTIVES,
  AGREEMENT_HINTS: AGREEMENT_HINTS,
  FORMAT_RULES: FORMAT_RULES,
  AGREEMENT_STORE_FILE: AGREEMENT_STORE_FILE,
  AGREEMENT_STORE_HEADER: AGREEMENT_STORE_HEADER,
  AGREEMENT_STORE_SOURCE: AGREEMENT_STORE_SOURCE,
  MAX_ITEMS: MAX_ITEMS,
  MAX_ITEM_CHARS: MAX_ITEM_CHARS,
  MAX_MIGRATED_ITEMS: MAX_MIGRATED_ITEMS,
  agreementStorePath: agreementStorePath,
  appendAgreements: appendAgreements,
  captureTurnAgreements: captureTurnAgreements,
  cleanLine: cleanLine,
  curatedAgreementLines: curatedAgreementLines,
  formatFrontMatter: formatFrontMatter,
  hasAgreementHint: hasAgreementHint,
  hasDirectiveCue: hasDirectiveCue,
  looksLikeAgreement: looksLikeAgreement,
  mineFormatRules: mineFormatRules,
  readFormatRules: readFormatRules,
  migrateTextbookAgreements: migrateTextbookAgreements,
  mineAgreements: mineAgreements,
  mineAndAppend: mineAndAppend,
  parseStoreText: parseStoreText,
  readAgreements: readAgreements,
  readStoreText: readStoreText,
  safeSegment: safeSegment,
  splitFrontMatter: splitFrontMatter,
  writeFormatRules: writeFormatRules,
};
