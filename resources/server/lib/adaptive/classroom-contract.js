"use strict";

/**
 * Classroom contract + learner memory.
 *
 * Why this exists (see outputs/classroom-error-audit-2026-11-12.md §16):
 * a live lesson on 2026-11-13 (chats/jJvI0uDV6rtvN0x3JFMHo.json) showed two
 * failures at once:
 *
 *  1. "Forgot the rules from memory". The learner's standing agreements
 *     ("every quote must carry 原文 + 译文 + 页码, because English reading is
 *     hard") are recorded in the textbook's progress.md and in the per-
 *     conversation lesson summaries. The teaching prompt only ever loads the
 *     CURRENT conversation's own summary, and progress.md arrives as a 4 KB
 *     lesson log where the agreement is one buried sentence. A new session
 *     therefore starts with the generic rules file only.
 *
 *  2. "Broke the protocol contract". One turn covered two knowledge points,
 *     asked two questions, skipped 原文/译文 and emitted a single-line
 *     `$$…$$` formula that the renderer cannot display.
 *
 * Design constraints (same rule as the reply budget and the auxiliary-lane
 * cap):
 *  - Only the ADAPTIVE family (`/^minimax-m3/i`) is gated. DeepSeek / GPT-5.6
 *    (toggle family) must keep a byte-identical prompt, so buildBlock() returns
 *    an empty block for every other model.
 *  - The block is prepended to the system prompt by the chat route, so it
 *    outranks the textbook window and the live-state blocks.
 *  - The context (world dir / textbook id) is remembered by the prompt
 *    builder, which knows it, and looked up by conversation id, so a
 *    concurrent lesson can never pick up another world's agreements.
 *
 * The learner's agreements live in a dedicated store now
 * (lib/adaptive/classroom-agreement-store.js, world-scoped
 * <worldDir>/classroom_agreements.md).  The textbook files below are the
 * backwards-compatible fallbacks for data written before the store existed:
 *
 *  1. <worldDir>/classroom_agreements.md  — the independent store (verbatim)
 *  2. <textbookDir>/classroom_agreement.md — the hand-curated file
 *  3. <textbookDir>/progress.md            — mined sentences (fallback)
 *  4. <worldDir>/lesson_summaries/*.md     — mined sentences (fallback)
 */

var fs = require("fs");
var path = require("path");
var AgreementStore = require("./classroom-agreement-store.js");

var ADAPTIVE_MODELS = /^minimax-m3/i;
var MAX_ITEMS = AgreementStore.MAX_ITEMS;
var MAX_BLOCK_CHARS = 1400;
var MAX_SUMMARY_FILES = 3;
var MAX_CONTEXT_ENTRIES = 64;

// The agreement store owns the mining rules; the contract only decides in
// which order the sources are consulted.
var AGREEMENT_HINTS = AgreementStore.AGREEMENT_HINTS;
var AGREEMENT_STORE_SOURCE = AgreementStore.AGREEMENT_STORE_SOURCE;

// 2026-11-21（R2.1 / R4.1 / §5.5）：契约改成"抬头 + 7 条"的单块文本，并统一三件事：
//   ①「一轮只讲一个知识点」补上范围限定（当前卡 + 最多 2 张紧邻卡），不再与
//      server.js 教学指令里的「1-3 张紧密相关卡片」各说各的；
//   ②引文形状唯一化（原文行带页码 + 译文行），加粗不得替代标签；
//   ③明确「隐藏注释不进入可见文本」——模型才知道把 TURN_STATE 信封放在最后一句之后
//      不算「后面又写别的」，否则它会把信封藏到看不见的地方或干脆不写。
var CONTRACT_LINES = [
  "【课堂契约（每轮都要遵守；与本块冲突的旧规则一律以本块为准）】",
  "1. 一轮只讲一个知识点（当前卡 + 最多 2 张紧邻卡）；讲完就停，把话头交回学员。",
  "2. 一轮只问一个问题，并且它必须是本轮回复的最后一句可见内容。",
  '3. 引用教材只用一种形状，两行相邻：第一行 原文（第 N 页）："逐字原文"，第二行 译文：中文；页码只写在第一行。',
  "4. 独立公式独立成行：$$ 单独一行、正文单独一行、$$ 单独一行；不要把公式挤在句子里。",
  "5. 讲错了先明确纠正再继续；不要让错误结论被后面的引用继承。",
  "6. 全文最多 1 处破折号；不输出远程图片链接；隐藏注释（<!-- … -->）不进入可见文本，在最后一句之后追加它不算「后面再写别的」。",
  "7. 下方「学习者约定」是学员自己定的规矩，优先于以上 1-6 条，必须照做。",
];

var contexts = new Map();

function modelName(model) {
  return String(model == null ? "" : model);
}

function isAdaptiveModel(model) {
  return ADAPTIVE_MODELS.test(modelName(model));
}

function contractText() {
  return CONTRACT_LINES.join("\n");
}

// The mining rules live in the agreement store so the write side (the
// end-class commit) and this read side can never drift apart.
function cleanLine(line) {
  return AgreementStore.cleanLine(line);
}

function looksLikeAgreement(line) {
  return AgreementStore.looksLikeAgreement(line);
}

/**
 * Pull agreement-shaped sentences out of a markdown blob.
 */
function mineAgreements(text, limit) {
  return AgreementStore.mineAgreements(text, limit);
}

function readTextSafe(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    return "";
  }
}

/**
 * A path segment coming from the outside: only plain ids, never a path.
 * The whitelist is shared with the agreement store, so both modules agree
 * on what a trusted id looks like.
 */
function safeSegment(value) {
  return AgreementStore.safeSegment(value);
}

/**
 * Resolve the world / textbook directories from the ids the chat route knows
 * (profileId, worldId, textbookId). The recipe is the one
 * resources/server/lib/progress/kb-progress.js uses, so both modules agree on
 * the account-scoped tree:
 *   <PROJECT_ROOT>/accounts/<accountId>/profiles/<profileId>/worlds/<worldId>
 * The account id comes from the trusted request context; without it we refuse
 * to guess (the old shared profiles/ tree is a projection, not the live data).
 */
function resolveWorldPaths(profileId, worldId, textbookId) {
  var pid = safeSegment(profileId);
  var wid = safeSegment(worldId);
  var tid = safeSegment(textbookId);
  if (!pid || !wid || !tid) return null;
  var root = path.resolve(process.env.PROJECT_ROOT || "");
  if (!root) return null;
  var store = global.__SOCRATOPIA_ACCOUNT_REQUEST_CONTEXT__;
  var accountId = store && typeof store.getAccountId === "function" ? safeSegment(store.getAccountId()) : "";
  if (!accountId) return null;
  var worldDir = path.join(root, "accounts", accountId, "profiles", pid, "worlds", wid);
  return {
    worldDir: worldDir,
    textbookDir: path.join(worldDir, "textbooks", tid),
    textbookId: tid,
  };
}

function listSummaryFiles(worldDir) {
  var dir = path.join(worldDir, "lesson_summaries");
  var names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    return [];
  }
  var files = [];
  names.forEach(function (name) {
    if (!/\.md$/i.test(name)) return;
    var file = path.join(dir, name);
    var mtime = 0;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch (err) {
      mtime = 0;
    }
    files.push({ file: file, mtime: mtime, name: name });
  });
  files.sort(function (a, b) {
    return b.mtime - a.mtime;
  });
  return files.slice(0, MAX_SUMMARY_FILES);
}

/**
 * Remember where the current prompt's lesson lives. Called by the prompt
 * builder (which knows the world dir and the textbook id) and looked up later
 * by the chat route (which knows the model).
 */
function rememberContext(ctx) {
  ctx = ctx || {};
  var conversationId = String(ctx.conversationId || "");
  var worldDir = String(ctx.worldDir || "");
  var textbookId = safeSegment(ctx.textbookId);
  var textbookDir = String(ctx.textbookDir || "");
  if (worldDir && !textbookDir && textbookId) {
    textbookDir = path.join(worldDir, "textbooks", textbookId);
  }
  if (!worldDir || !textbookDir) {
    var resolved = resolveWorldPaths(ctx.profileId, ctx.worldId, ctx.textbookId);
    if (resolved) {
      worldDir = resolved.worldDir;
      textbookDir = resolved.textbookDir;
      textbookId = resolved.textbookId;
    }
  }
  if (!worldDir || !textbookDir) return "";
  var key = conversationId || worldDir + "|" + textbookId;
  contexts.set(key, {
    worldDir: worldDir,
    textbookDir: textbookDir,
    textbookId: textbookId,
  });
  while (contexts.size > MAX_CONTEXT_ENTRIES) {
    var oldest = contexts.keys().next();
    if (oldest.done) break;
    contexts.delete(oldest.value);
  }
  return key;
}

function contextFor(conversationId) {
  var key = String(conversationId || "");
  if (key && contexts.has(key)) return contexts.get(key);
  return null;
}

/**
 * Build the block that is prepended to the system prompt.
 * Returns { text: "", sources: [] } for every model outside the adaptive
 * family, so the DeepSeek / GPT-5.6 prompt stays byte-identical.
 */
// The learner's rendering preferences, turned into deterministic instructions
// (plan R3.3).  The learner says "原文加点 Markdown 效果"; the model must not
// improvise a quote shape for that (E12) — the contract hands it the fixed way
// to write instead.
var RENDER_INSTRUCTIONS = {
  "citation.emphasizeOriginal": "引文的原文行整体用 `**…**` 包起来（`原文（第 N 页）：` 标签留在行首，不加粗）。",
  "citation.newlineBeforeTranslation": "译文另起一行，紧跟在原文行的下一行。",
  "citation.noBlockquote": "引用不要写成 `>` 引用块。",
  "heading.bold": "小标题用 `**…**` 加粗。",
};

function renderInstructions(worldDir) {
  if (!worldDir) return [];
  var rules = [];
  try {
    rules = AgreementStore.readFormatRules(worldDir) || [];
  } catch (e) {
    return [];
  }
  var out = [];
  rules.forEach(function (rule) {
    if (!rule || !rule.value) return;
    var line = RENDER_INSTRUCTIONS[rule.key];
    if (!line || out.indexOf(line) >= 0) return;
    out.push(line);
  });
  return out.slice(0, 5);
}

function buildBlock(opts) {
  opts = opts || {};
  var model = modelName(opts.model);
  if (!isAdaptiveModel(model)) return { text: "", sources: [], model: model };

  var items = [];
  var sources = [];
  var seen = {};
  function push(line, source) {
    if (!line || seen[line]) return;
    seen[line] = 1;
    items.push({ text: line, source: source });
  }

  var ctx = contextFor(opts.conversationId);
  var worldDir = ctx ? ctx.worldDir : "";
  var textbookId = ctx ? ctx.textbookId : "";
  var textbookDir = ctx ? ctx.textbookDir : "";

  // 1. the independent agreement store (world scope, highest priority).
  //    The learner said these words; they are kept verbatim and they do not
  //    depend on any textbook file being present.
  if (worldDir) {
    var stored = AgreementStore.readAgreements(worldDir);
    if (stored.length) {
      stored.forEach(function (entry) {
        push(entry.text, AGREEMENT_STORE_SOURCE);
      });
      sources.push(AGREEMENT_STORE_SOURCE);
    }
  }

  if (textbookDir) {
    // 2. curated agreement file (per textbook, verbatim)
    var curated = readTextSafe(path.join(textbookDir, "classroom_agreement.md"));
    if (curated.trim()) {
      AgreementStore.curatedAgreementLines(curated).forEach(function (line) {
        push(line, "classroom_agreement.md");
      });
      sources.push("classroom_agreement.md");
    }

    // 3. the textbook lesson log (progress.md) - agreement sentences only
    //    (fallback for data written before the agreement store existed)
    var progress = readTextSafe(path.join(textbookDir, "progress.md"));
    if (progress.trim()) {
      mineAgreements(progress).forEach(function (line) {
        push(line, "progress.md");
      });
      sources.push("progress.md");
    }

    // 4. the most recent lesson summaries of this world (fallback)
    listSummaryFiles(worldDir).forEach(function (entry) {
      mineAgreements(readTextSafe(entry.file), 2).forEach(function (line) {
        push(line, "lesson_summaries/" + entry.name);
      });
      sources.push("lesson_summaries/" + entry.name);
    });
  }

  var text = contractText();
  if (items.length) {
    var bullets = [];
    for (var i = 0; i < items.length && bullets.length < MAX_ITEMS; i++) {
      bullets.push("- " + items[i].text);
    }
    var block = bullets.join("\n");
    if (block.length > MAX_BLOCK_CHARS) block = block.slice(0, MAX_BLOCK_CHARS);
    text += "\n\n## 学习者约定（跨课堂有效，来自学员自己）\n" + block +
      "\n（这些是学员在之前的课堂里定下的规矩，每轮都要遵守；与上文冲突时以这里为准。）";
  }

  // 5. the learner's rendering preferences (plan R3.3).  They are not
  //    agreements, they are a fixed way of writing, so they become
  //    deterministic instructions instead of an invitation to improvise.
  var renderLines = renderInstructions(worldDir);
  if (renderLines.length) {
    text += "\n\n## 渲染偏好（学员指定的固定写法，照做）\n" + renderLines.join("\n");
    sources.push(AGREEMENT_STORE_SOURCE + "#format");
  }

  return { text: text, sources: sources, model: model };
}

module.exports = {
  ADAPTIVE_MODELS: ADAPTIVE_MODELS,
  AGREEMENT_HINTS: AGREEMENT_HINTS,
  AGREEMENT_STORE_SOURCE: AGREEMENT_STORE_SOURCE,
  CONTRACT_LINES: CONTRACT_LINES,
  MAX_ITEMS: MAX_ITEMS,
  buildBlock: buildBlock,
  cleanLine: cleanLine,
  contractText: contractText,
  isAdaptiveModel: isAdaptiveModel,
  looksLikeAgreement: looksLikeAgreement,
  mineAgreements: mineAgreements,
  rememberContext: rememberContext,
  renderInstructions: renderInstructions,
  contextFor: contextFor,
  resolveWorldPaths: resolveWorldPaths,
};
