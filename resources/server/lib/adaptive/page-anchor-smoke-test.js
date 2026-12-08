#!/usr/bin/env node
"use strict";

/**
 * page-anchor-smoke-test.js — page-anchor.js 的自包含冒烟测试。
 *
 * 无应用、无网络、无真实用户数据：所有夹具都在 os.tmpdir() 下现造。
 * 每个用例打印 PASS/FAIL，末尾打印汇总；有失败则 exit 1。
 *
 * 核心语义（2026-11-15 事故后）：锚点是**所有可信位置里的最小值**——
 * 落后是安全的（重讲一页），领先是漂移（学习者在 p.47，导师一轮里引用 p.49/p.50）。
 */

var crypto = require("crypto");
var fs = require("fs");
var os = require("os");
var path = require("path");

var Anchor = require("./page-anchor.js");

var PASSED = 0;
var FAILED = 0;

function check(label, condition, detail) {
  if (condition) {
    PASSED += 1;
    console.log("PASS - " + label);
  } else {
    FAILED += 1;
    console.log("FAIL - " + label + (detail ? "  [" + detail + "]" : ""));
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

/**
 * 写 reading-state-v2 清单，格式照抄 resources/server/lib/reading/auto-advance.js：
 * 清单文本 = JSON.stringify(state, null, 2)，manifestHash = sha256(清单文本)，
 * 文件名 = generation-<12 位 generation>-<hash 前 12 位>.json，
 * current-pointer.json 指过去。
 */
function writeReadingState(textbookDir, state) {
  var text = JSON.stringify(state, null, 2);
  var hash = crypto.createHash("sha256").update(text, "utf8").digest("hex");
  var generation = Number(state.stateGeneration) || 0;
  var name =
    "generation-" + String(generation).padStart(12, "0") + "-" + hash.slice(0, 12) + ".json";
  var dir = path.join(textbookDir, ".reading-state-v2");
  fs.mkdirSync(path.join(dir, "generations"), { recursive: true });
  fs.writeFileSync(path.join(dir, "generations", name), text, "utf8");
  writeJson(path.join(dir, "current-pointer.json"), {
    schemaVersion: 2,
    stateGeneration: generation,
    manifest: name,
    manifestHash: hash,
    committedAt: "2026-11-15T00:00:00Z"
  });
  return name;
}

function manifestState(conversations, ownerId, textbookId) {
  return {
    schemaVersion: 2,
    stateGeneration: 1,
    scope: {
      accountId: "local",
      profileId: "uolmzgq8",
      worldId: "KU",
      textbookId: textbookId || "TB8",
      sessionEpoch: 1,
      scopeGeneration: 1
    },
    owner: { conversationId: ownerId, ownerGeneration: 7 },
    conversations: conversations,
    createdAt: "2026-11-15T00:00:00Z",
    updatedAt: "2026-11-15T00:00:00Z"
  };
}

function sameArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (var i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function isAscendingContiguous(list) {
  if (!Array.isArray(list) || !list.length) return false;
  for (var i = 0; i < list.length; i += 1) {
    if (!Number.isInteger(list[i]) || list[i] < 1) return false;
    if (i > 0 && list[i] !== list[i - 1] + 1) return false;
  }
  return true;
}

var EXPECTED_KEYS = ["ok", "page", "pages", "source", "classEndPage", "reason"].sort();

function hasExactKeys(obj) {
  if (!obj || typeof obj !== "object") return false;
  var keys = Object.keys(obj).sort();
  if (keys.length !== EXPECTED_KEYS.length) return false;
  for (var i = 0; i < keys.length; i += 1) {
    if (keys[i] !== EXPECTED_KEYS[i]) return false;
  }
  return true;
}

var ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "page-anchor-smoke-"));

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */

// 1) progress_state.json：真实字段名（currentPage / loadedCursor / taughtCursor / lessonStartPage ...）
var STATE_DIR = path.join(ROOT, "case-state");
writeJson(path.join(STATE_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "TB1",
  sourceConversationId: "conv-1",
  totalPages: 365,
  atEndOfTextbook: false,
  textbookComplete: false,
  activeConceptId: "049_x",
  nextConceptId: "050_x",
  taughtCursor: {
    chunkId: "concept-050",
    ordinal: 49,
    startPage: 50,
    endPage: 50,
    status: "active",
    ready: true,
    committedAt: "2026-11-15T00:00:00Z",
    reason: "validated_kb_marker"
  },
  completedConceptIds: ["042_x", "043_x"],
  completedTitles: ["旧概念"],
  loadedCursor: {
    chunkId: "loaded-0046",
    ordinal: 46,
    startPage: 46,
    endPage: 48,
    updatedAt: "2026-11-15T00:00:00Z"
  },
  currentPage: 47,
  updatedAt: "2026-11-15T00:00:00Z",
  lessonStartPage: 32,
  lastTaughtPage: 47,
  windowComplete: false
});

// 1b) 变体：只有 lastTaughtPage
var LAST_DIR = path.join(ROOT, "case-last-taught");
writeJson(path.join(LAST_DIR, "progress_state.json"), {
  textbookId: "TB1b",
  lastTaughtPage: 61,
  loadedCursor: { startPage: 60, endPage: 63 }
});

// 1c) 变体：只有 taughtCursor.page
var TAUGHT_DIR = path.join(ROOT, "case-taught-cursor");
writeJson(path.join(TAUGHT_DIR, "progress_state.json"), {
  textbookId: "TB1c",
  taughtCursor: { chunkId: "c-9", page: 58, concept_id: "057_x", startPage: 58, endPage: 58, status: "active" }
});

// 1d) 变体：只有 lessonStartPage（地板字段，没有位置字段）
var LESSON_DIR = path.join(ROOT, "case-lesson-start");
writeJson(path.join(LESSON_DIR, "progress_state.json"), {
  textbookId: "TB1d",
  lessonStartPage: 32,
  sourceConversationId: "conv-lesson",
  completedConceptIds: []
});

// 1e) 变体：taughtCursor 已收课 → classEndPage 来自 taughtCursor.endPage
//     （锚点仍取最小值：taughtCursor.startPage 380 拖回锚点，classEndPage 只是窗口终点）
var CLASS_END_DIR = path.join(ROOT, "case-class-end");
writeJson(path.join(CLASS_END_DIR, "progress_state.json"), {
  textbookId: "TB1e",
  currentPage: 387,
  lastTaughtPage: 387,
  taughtCursor: { startPage: 380, endPage: 387, status: "complete", reason: "end_class" }
});

// 2) progress.md 独占
var MD_DIR = path.join(ROOT, "case-md");
writeText(
  path.join(MD_DIR, "progress.md"),
  "# 当前页码：第 50 页\n\n---\n\n## 2026-11-15 | 风堇\n\n" +
    "<!-- sourceConversationId:jJvI0uDV6rtvN0x3JFMHo -->\n\n" +
    "p.50-50 | LLM应用工程 原文全文汇编 - 本节课\n\n" +
    "p.32-50 | 旧课程 - 上一节\n"
);

// 3) textbook_index.json 独占（currentPage 在 textbooks[] 里，按 id 选）
var INDEX_WORLD = path.join(ROOT, "case-index");
var INDEX_DIR = path.join(INDEX_WORLD, "textbooks", "TB3");
writeJson(path.join(INDEX_WORLD, "textbooks", "textbook_index.json"), {
  worldId: "KU",
  updatedAt: "2026-11-15T00:00:00Z",
  textbooks: [
    { id: "TB2", fileName: "TB2.pdf", format: "pdf", title: "别的书", numPages: 120, currentPage: 12 },
    { id: "TB3", fileName: "TB3.pdf", format: "pdf", title: "目标书", numPages: 200, currentPage: 77 }
  ]
});

// 4) 空的教材目录
var EMPTY_DIR = path.join(ROOT, "case-empty");
fs.mkdirSync(EMPTY_DIR, { recursive: true });

// 5) 损坏的 progress_state.json
var GARBAGE_DIR = path.join(ROOT, "case-garbage");
writeText(path.join(GARBAGE_DIR, "progress_state.json"), "{ this is not json ");

// 6) 跨度很宽（1..100）与跨度反了（48..46）与起点为 0
var WIDE_DIR = path.join(ROOT, "case-wide");
writeJson(path.join(WIDE_DIR, "progress_state.json"), {
  textbookId: "TB4",
  currentPage: 50,
  loadedCursor: { startPage: 1, endPage: 100 }
});
var REVERSED_DIR = path.join(ROOT, "case-reversed");
writeJson(path.join(REVERSED_DIR, "progress_state.json"), {
  textbookId: "TB5",
  currentPage: 47,
  loadedCursor: { startPage: 48, endPage: 46 }
});
var ZERO_DIR = path.join(ROOT, "case-zero-start");
writeJson(path.join(ZERO_DIR, "progress_state.json"), {
  textbookId: "TB6",
  currentPage: 2,
  loadedCursor: { startPage: 0, endPage: 3 }
});

// 7) reading-state-v2 指针 + generations（指针里 hash 是假的：只验结构，不验 hash）
var RS_DIR = path.join(ROOT, "case-reading");
var GEN_NAME = "generation-000000000379-9f92a2565401.json";
writeJson(path.join(RS_DIR, ".reading-state-v2", "current-pointer.json"), {
  schemaVersion: 2,
  stateGeneration: 379,
  manifest: GEN_NAME,
  manifestHash: "deadbeef",
  committedAt: "2026-11-15T00:00:00Z"
});
writeJson(path.join(RS_DIR, ".reading-state-v2", "generations", GEN_NAME), {
  schemaVersion: 2,
  stateGeneration: 379,
  scope: { accountId: "local", profileId: "uolmzgq8", worldId: "KU", textbookId: "TB7", sessionEpoch: 1, scopeGeneration: 1 },
  owner: { conversationId: "conv-owner", ownerGeneration: 7 },
  conversations: {
    "conv-owner": {
      conversationId: "conv-owner",
      readingVersion: 2,
      loadedRange: { startPage: 46, endPage: 54 },
      totalPages: 365,
      taughtCursor: { startPage: 50, endPage: 50, status: "active", reason: "validated_kb_marker" },
      lessonStartPage: 32,
      lastTaughtPage: 50,
      projectionProgress: { present: true, sourceConversationId: "conv-owner", startPage: 46, endPage: 54, currentPage: 50 },
      projectionIndex: { present: true, currentPage: 50 }
    }
  },
  createdAt: "2026-11-15T00:00:00Z",
  updatedAt: "2026-11-15T00:00:00Z"
});

// 8) reading-state 里有「本次会话」的条目（权威来源）
var RS_LIVE_DIR = path.join(ROOT, "case-reading-live");
writeReadingState(
  RS_LIVE_DIR,
  manifestState(
    {
      "conv-live": {
        conversationId: "conv-live",
        readingVersion: 2,
        loadedRange: { startPage: 46, endPage: 54 },
        totalPages: 365,
        taughtCursor: { startPage: 47, endPage: 47, status: "active", reason: "validated_kb_marker" },
        lessonStartPage: 32,
        lastTaughtPage: 47,
        projectionProgress: { present: true, sourceConversationId: "conv-live", startPage: 46, endPage: 54, currentPage: 47 },
        projectionIndex: { present: true, currentPage: 47 }
      },
      "conv-old": {
        conversationId: "conv-old",
        readingVersion: 1,
        loadedRange: { startPage: 1, endPage: 7 },
        totalPages: 365,
        taughtCursor: { startPage: 6, endPage: 6, status: "active" },
        lastTaughtPage: 6
      }
    },
    "conv-old",
    "TB8"
  )
);

// 9) reading-state 有本会话条目，但教材级 progress_state.json 停在别的会话/更早的页
var RS_CONFLICT_DIR = path.join(ROOT, "case-reading-conflict");
writeReadingState(
  RS_CONFLICT_DIR,
  manifestState(
    {
      "conv-live": {
        conversationId: "conv-live",
        loadedRange: { startPage: 46, endPage: 54 },
        taughtCursor: { startPage: 47, endPage: 47, status: "active" },
        lastTaughtPage: 47
      }
    },
    "conv-old",
    "TB8"
  )
);
writeJson(path.join(RS_CONFLICT_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "TB8",
  sourceConversationId: "OTHER",
  currentPage: 50,
  lastTaughtPage: 50,
  lessonStartPage: 32,
  loadedCursor: { startPage: 46, endPage: 54 }
});

// 10) 只有「别的会话」的教材级状态 → 弱信号（reason 里标 foreign）
var FOREIGN_DIR = path.join(ROOT, "case-foreign-state");
writeJson(path.join(FOREIGN_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "TB9",
  sourceConversationId: "OTHER",
  currentPage: 50,
  lastTaughtPage: 50,
  loadedCursor: { startPage: 46, endPage: 54 }
});
writeReadingState(
  FOREIGN_DIR,
  manifestState(
    {
      "conv-old": {
        conversationId: "conv-old",
        loadedRange: { startPage: 1, endPage: 7 },
        taughtCursor: { startPage: 6, endPage: 6, status: "active" },
        lastTaughtPage: 6
      }
    },
    "conv-old",
    "TB9"
  )
);

// 11) 清单坏掉 → 不抛，退到下一个来源
var BROKEN_MANIFEST_DIR = path.join(ROOT, "case-broken-manifest");
writeJson(path.join(BROKEN_MANIFEST_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "TB10",
  sourceConversationId: "conv-x",
  currentPage: 33,
  lastTaughtPage: 33
});
writeText(
  path.join(BROKEN_MANIFEST_DIR, ".reading-state-v2", "current-pointer.json"),
  "{ broken pointer "
);
writeText(
  path.join(BROKEN_MANIFEST_DIR, ".reading-state-v2", "generations", "generation-000000000001-deadbeefcafe.json"),
  "{ broken manifest "
);

// 12) 清单在，但没有本会话条目，也没有可用的兜底
var NO_CONV_DIR = path.join(ROOT, "case-no-conversation");
writeReadingState(NO_CONV_DIR, manifestState({}, "conv-owner", "TB11"));

// 13) 事故复刻（2026-11-15，KUnc）：
//     教材索引 47 + 本会话 reading-state 48 + 别家会话的 progress_state 50 + 被污染的 progress.md 50
var INCIDENT_WORLD = path.join(ROOT, "case-incident");
var INCIDENT_DIR = path.join(INCIDENT_WORLD, "textbooks", "KUnc");
writeJson(path.join(INCIDENT_WORLD, "textbooks", "textbook_index.json"), {
  worldId: "KU",
  updatedAt: "2026-11-15T00:00:00Z",
  textbooks: [
    { id: "KUnc", fileName: "LLM应用工程 原文全文汇编.pdf", format: "pdf", title: "LLM应用工程", numPages: 365, currentPage: 47 }
  ]
});
writeReadingState(
  INCIDENT_DIR,
  manifestState(
    {
      "V7yEQVyMghRk-kYT4u42v": {
        conversationId: "V7yEQVyMghRk-kYT4u42v",
        readingVersion: 2,
        loadedRange: { startPage: 46, endPage: 54 },
        totalPages: 365,
        taughtCursor: {
          chunkId: "concept-050_python_字符串索引与负索引",
          ordinal: 49,
          startPage: 48,
          endPage: 48,
          status: "active",
          reason: "validated_kb_marker"
        },
        lessonStartPage: 32,
        lastTaughtPage: 48,
        projectionProgress: {
          present: true,
          sourceConversationId: "V7yEQVyMghRk-kYT4u42v",
          startPage: 46,
          endPage: 54,
          currentPage: 48
        },
        projectionIndex: { present: true, currentPage: 48 }
      }
    },
    "V7yEQVyMghRk-kYT4u42v",
    "KUnc"
  )
);
writeJson(path.join(INCIDENT_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "KUnc",
  sourceConversationId: "jJvI0uDV6rtvN0x3JFMHo",
  currentPage: 50,
  lastTaughtPage: 50,
  taughtCursor: {
    chunkId: "concept-050_python_字符串索引与负索引",
    startPage: 50,
    endPage: 50,
    status: "active",
    reason: "validated_kb_marker"
  },
  loadedCursor: { startPage: 46, endPage: 54 },
  lessonStartPage: 32
});
writeText(
  path.join(INCIDENT_DIR, "progress.md"),
  "# 当前页码：第 50 页\n\n---\n\np.50-50 | LLM应用工程 原文全文汇编 - 本节课\n"
);

// 14) 只有 reading-state（没有教材索引、没有教材级状态）→ 页码就来自它
var RS_ONLY_DIR = path.join(ROOT, "case-reading-only");
writeReadingState(
  RS_ONLY_DIR,
  manifestState(
    {
      "conv-solo": {
        conversationId: "conv-solo",
        loadedRange: { startPage: 46, endPage: 54 },
        taughtCursor: { startPage: 48, endPage: 48, status: "active" },
        lastTaughtPage: 48
      }
    },
    "conv-solo",
    "TB12"
  )
);

// 15) 只有「别家会话」的教材级状态（连 reading-state 都没有）→ 最终兜底 + foreign 标记
var FOREIGN_ONLY_DIR = path.join(ROOT, "case-foreign-only");
writeJson(path.join(FOREIGN_ONLY_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "TB13",
  sourceConversationId: "OTHER",
  currentPage: 50,
  lastTaughtPage: 50,
  taughtCursor: { startPage: 50, endPage: 50, status: "active" },
  loadedCursor: { startPage: 46, endPage: 54 }
});

// 16) 教材索引 47 + 别家会话的教材级状态 50 → 别家会话不参与取最小
var IF_WORLD = path.join(ROOT, "case-index-foreign");
var IF_DIR = path.join(IF_WORLD, "textbooks", "TB14");
writeJson(path.join(IF_WORLD, "textbooks", "textbook_index.json"), {
  worldId: "KU",
  updatedAt: "2026-11-15T00:00:00Z",
  textbooks: [{ id: "TB14", fileName: "TB14.pdf", format: "pdf", title: "目标书", numPages: 365, currentPage: 47 }]
});
writeJson(path.join(IF_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "TB14",
  sourceConversationId: "OTHER",
  currentPage: 50,
  lastTaughtPage: 50,
  taughtCursor: { startPage: 50, endPage: 50, status: "active" }
});

// 17) 本会话的教材级状态比 reading-state 落后 → 取最小（落后安全）
var OWN_OLDER_DIR = path.join(ROOT, "case-own-older");
writeReadingState(
  OWN_OLDER_DIR,
  manifestState(
    {
      "conv-x": {
        conversationId: "conv-x",
        loadedRange: { startPage: 46, endPage: 54 },
        taughtCursor: { startPage: 48, endPage: 48, status: "active" },
        lastTaughtPage: 48
      }
    },
    "conv-x",
    "TB15"
  )
);
writeJson(path.join(OWN_OLDER_DIR, "progress_state.json"), {
  schemaVersion: 3,
  textbookId: "TB15",
  sourceConversationId: "conv-x",
  currentPage: 40,
  lastTaughtPage: 40,
  taughtCursor: { startPage: 40, endPage: 40, status: "active" }
});

// 18) 条目里没有位置字段，只有 loadedRange（地板）→ 地板只做最后兜底
var FLOOR_ONLY_DIR = path.join(ROOT, "case-floor-only");
writeReadingState(
  FLOOR_ONLY_DIR,
  manifestState(
    {
      "conv-floor": {
        conversationId: "conv-floor",
        loadedRange: { startPage: 44, endPage: 52 }
      }
    },
    "conv-floor",
    "TB16"
  )
);

// 19) 地板 + 真实位置（教材索引 47）→ 地板不参与取最小
var FLOOR_INDEX_WORLD = path.join(ROOT, "case-floor-index");
var FLOOR_INDEX_DIR = path.join(FLOOR_INDEX_WORLD, "textbooks", "TB17");
writeJson(path.join(FLOOR_INDEX_WORLD, "textbooks", "textbook_index.json"), {
  worldId: "KU",
  updatedAt: "2026-11-15T00:00:00Z",
  textbooks: [{ id: "TB17", fileName: "TB17.pdf", format: "pdf", title: "目标书", numPages: 365, currentPage: 47 }]
});
writeReadingState(
  FLOOR_INDEX_DIR,
  manifestState(
    {
      "conv-floor2": {
        conversationId: "conv-floor2",
        loadedRange: { startPage: 44, endPage: 52 }
      }
    },
    "conv-floor2",
    "TB17"
  )
);

/* ------------------------------------------------------------------ *
 * 用例
 * ------------------------------------------------------------------ */

console.log("page-anchor-smoke-test");

// --- 导出面 ---
check("exports.resolveAnchor is a function", typeof Anchor.resolveAnchor === "function");
check(
  "exports helper functions are functions",
  ["resolveTextbookDir", "anchorFromProgressState", "parseProgressMd", "anchorFromTextbookIndex", "anchorFromReadingState", "anchorFromReadingStateEntry", "readReadingStateManifest", "clampPages", "toPage"].every(function (name) {
    return typeof Anchor[name] === "function";
  })
);
check("exports.MAX_ANCHOR_PAGES is 12", Anchor.MAX_ANCHOR_PAGES === 12, "got " + Anchor.MAX_ANCHOR_PAGES);
check(
  "exports.CLASS_END_FIELDS lists the class-end field names",
  Array.isArray(Anchor.CLASS_END_FIELDS) &&
    Anchor.CLASS_END_FIELDS.indexOf("classEndPage") >= 0 &&
    Anchor.CLASS_END_FIELDS.indexOf("windowEndPage") >= 0,
  JSON.stringify(Anchor.CLASS_END_FIELDS)
);

// --- progress_state.json 主路径 ---
var stateAnchor = Anchor.resolveAnchor({ textbookDir: STATE_DIR, conversationId: "conv-1" });
check("state: ok is true", stateAnchor.ok === true, JSON.stringify(stateAnchor));
check("state: page is 47", stateAnchor.page === 47, "got " + stateAnchor.page);
check("state: pages cover the loaded range", sameArray(stateAnchor.pages, [46, 47, 48]), JSON.stringify(stateAnchor.pages));
check("state: source names the source file", stateAnchor.source === "conservative-min:progress_state.json:47", "got " + stateAnchor.source);
check("state: classEndPage is null (no class end in state)", stateAnchor.classEndPage === null, "got " + stateAnchor.classEndPage);
check("state: reason is ok", stateAnchor.reason === "ok", "got " + stateAnchor.reason);
check("state: result has exactly the documented keys", hasExactKeys(stateAnchor), Object.keys(stateAnchor).join(","));

// --- 变体字段 ---
var lastAnchor = Anchor.resolveAnchor({ textbookDir: LAST_DIR });
check("variant: lastTaughtPage is used", lastAnchor.page === 61 && lastAnchor.source === "conservative-min:progress_state.json:61", JSON.stringify(lastAnchor));
var taughtAnchor = Anchor.resolveAnchor({ textbookDir: TAUGHT_DIR });
check("variant: taughtCursor.page is used", taughtAnchor.page === 58 && taughtAnchor.source === "conservative-min:progress_state.json:58", JSON.stringify(taughtAnchor));
var lessonAnchor = Anchor.resolveAnchor({ textbookDir: LESSON_DIR });
check("variant: lessonStartPage is the last-resort floor", lessonAnchor.page === 32 && lessonAnchor.source === "conservative-min:progress_state.json:32", JSON.stringify(lessonAnchor));
var classEndAnchor = Anchor.resolveAnchor({ textbookDir: CLASS_END_DIR });
check("variant: ended class exposes classEndPage", classEndAnchor.classEndPage === 387, "got " + classEndAnchor.classEndPage);
check(
  "variant: classEndPage never pushes the anchor forward (min wins)",
  classEndAnchor.page === 380,
  "got " + classEndAnchor.page
);

// --- progress.md 独占 ---
var mdAnchor = Anchor.resolveAnchor({ textbookDir: MD_DIR });
check("md: ok is true", mdAnchor.ok === true, JSON.stringify(mdAnchor));
check("md: page is 50", mdAnchor.page === 50, "got " + mdAnchor.page);
check("md: source names progress.md", mdAnchor.source.indexOf("progress.md") === 0, "got " + mdAnchor.source);
check("md: pages is [50]", sameArray(mdAnchor.pages, [50]), JSON.stringify(mdAnchor.pages));
check("md: classEndPage comes from the p.50-50 marker", mdAnchor.classEndPage === 50, "got " + mdAnchor.classEndPage);

// --- textbook_index.json 独占 ---
var indexAnchor = Anchor.resolveAnchor({ textbookDir: INDEX_DIR, worldDir: INDEX_WORLD, textbookId: "TB3" });
check("index: ok is true", indexAnchor.ok === true, JSON.stringify(indexAnchor));
check("index: page is 77", indexAnchor.page === 77, "got " + indexAnchor.page);
check("index: source names textbook_index.json", indexAnchor.source === "conservative-min:textbook_index.json:77", "got " + indexAnchor.source);
var indexAnchor2 = Anchor.resolveAnchor({ textbookDir: INDEX_DIR });
check("index: worldDir is derived from textbookDir", indexAnchor2.page === 77, "got " + indexAnchor2.page);

// --- 缺失 / 损坏 ---
var emptyAnchor = Anchor.resolveAnchor({ textbookDir: EMPTY_DIR });
check("empty: ok is false", emptyAnchor.ok === false, JSON.stringify(emptyAnchor));
check("empty: page is null", emptyAnchor.page === null, "got " + emptyAnchor.page);
check("empty: pages is empty", sameArray(emptyAnchor.pages, []), JSON.stringify(emptyAnchor.pages));
check("empty: reason is a machine-ish reason", typeof emptyAnchor.reason === "string" && emptyAnchor.reason.length > 0, "got " + emptyAnchor.reason);
check("empty: reason is no-progress-state", emptyAnchor.reason === "no-progress-state", "got " + emptyAnchor.reason);

var garbageAnchor = null;
var threw = false;
try {
  garbageAnchor = Anchor.resolveAnchor({ textbookDir: GARBAGE_DIR });
} catch (err) {
  threw = true;
}
check("garbage: does not throw", threw === false);
check("garbage: ok is false", garbageAnchor && garbageAnchor.ok === false, JSON.stringify(garbageAnchor));
check("garbage: page is null", garbageAnchor && garbageAnchor.page === null, "got " + (garbageAnchor && garbageAnchor.page));
check("garbage: reason is unreadable", garbageAnchor && garbageAnchor.reason === "unreadable", "got " + (garbageAnchor && garbageAnchor.reason));

var noDirAnchor = Anchor.resolveAnchor({});
check("no dir: ok is false with reason no-textbook-dir", noDirAnchor.ok === false && noDirAnchor.reason === "no-textbook-dir", JSON.stringify(noDirAnchor));
check("no dir: source is empty", noDirAnchor.source === "", "got " + noDirAnchor.source);
var nullAnchor = Anchor.resolveAnchor(null);
check("null input: does not throw and reports no-textbook-dir", nullAnchor.ok === false && nullAnchor.reason === "no-textbook-dir", JSON.stringify(nullAnchor));

// --- 夹取 / 升序 / 封顶 ---
var wideAnchor = Anchor.resolveAnchor({ textbookDir: WIDE_DIR });
check("wide: pages are capped at 12", wideAnchor.pages.length === 12, "got " + wideAnchor.pages.length);
check("wide: pages are ascending and contiguous", isAscendingContiguous(wideAnchor.pages), JSON.stringify(wideAnchor.pages));
check("wide: pages still contain the current page", wideAnchor.pages.indexOf(wideAnchor.page) >= 0, JSON.stringify(wideAnchor.pages));

var reversedAnchor = Anchor.resolveAnchor({ textbookDir: REVERSED_DIR });
check("reversed: pages are ascending", isAscendingContiguous(reversedAnchor.pages), JSON.stringify(reversedAnchor.pages));
check("reversed: page is 47", reversedAnchor.page === 47, "got " + reversedAnchor.page);

var zeroAnchor = Anchor.resolveAnchor({ textbookDir: ZERO_DIR });
check("zero start: pages are clamped to >= 1", zeroAnchor.pages.length > 0 && zeroAnchor.pages[0] >= 1, JSON.stringify(zeroAnchor.pages));
check("zero start: pages are ascending and contiguous", isAscendingContiguous(zeroAnchor.pages), JSON.stringify(zeroAnchor.pages));

// --- reading-state 回退（本会话没有条目 → 退回 owner 会话） ---
var readingAnchor = Anchor.resolveAnchor({ textbookDir: RS_DIR, conversationId: "conv-other" });
check("reading-state: ok is true", readingAnchor.ok === true, JSON.stringify(readingAnchor));
check("reading-state: page is 50", readingAnchor.page === 50, "got " + readingAnchor.page);
check("reading-state: pages cover the loaded range", sameArray(readingAnchor.pages, [46, 47, 48, 49, 50, 51, 52, 53, 54]), JSON.stringify(readingAnchor.pages));
check("reading-state: source names the reading-state manifest", readingAnchor.source === "conservative-min:reading-state:50", "got " + readingAnchor.source);

// --- reading-state：本会话条目是权威来源 ---
var liveAnchor = Anchor.resolveAnchor({ textbookDir: RS_LIVE_DIR, conversationId: "conv-live" });
check("reading-state live: ok is true", liveAnchor.ok === true, JSON.stringify(liveAnchor));
check("reading-state live: page is 47", liveAnchor.page === 47, "got " + liveAnchor.page);
check("reading-state live: pages cover loadedRange", sameArray(liveAnchor.pages, [46, 47, 48, 49, 50, 51, 52, 53, 54]), JSON.stringify(liveAnchor.pages));
check("reading-state live: source names the reading-state manifest", liveAnchor.source === "conservative-min:reading-state:47", "got " + liveAnchor.source);
check("reading-state live: reason is ok", liveAnchor.reason === "ok", "got " + liveAnchor.reason);
check("reading-state live: result has exactly the documented keys", hasExactKeys(liveAnchor), Object.keys(liveAnchor).join(","));

// 教材级状态（别的会话、页码 50）不得盖掉本会话的 47
var conflictAnchor = Anchor.resolveAnchor({ textbookDir: RS_CONFLICT_DIR, conversationId: "conv-live" });
check("conflict: per-conversation page beats the textbook-level currentPage", conflictAnchor.page === 47, "got " + conflictAnchor.page);
check("conflict: source is the reading-state manifest", conflictAnchor.source === "conservative-min:reading-state:47", "got " + conflictAnchor.source);
check("conflict: reason is ok", conflictAnchor.reason === "ok", "got " + conflictAnchor.reason);

// 别家会话的教材级状态只做最终兜底：这里 owner 条目（p.6）才是可用的位置
var foreignAnchor = Anchor.resolveAnchor({ textbookDir: FOREIGN_DIR, conversationId: "conv-missing" });
check("foreign: the owner reading-state entry wins over the foreign textbook state", foreignAnchor.page === 6, "got " + foreignAnchor.page);
check("foreign: source names the reading-state manifest", foreignAnchor.source === "conservative-min:reading-state:6", "got " + foreignAnchor.source);
check("foreign: reason is ok", foreignAnchor.reason === "ok", "got " + foreignAnchor.reason);

// 清单坏掉 → 不抛，退到下一个来源
var brokenAnchor = null;
var brokenThrew = false;
try {
  brokenAnchor = Anchor.resolveAnchor({ textbookDir: BROKEN_MANIFEST_DIR, conversationId: "conv-x" });
} catch (err) {
  brokenThrew = true;
}
check("broken manifest: does not throw", brokenThrew === false);
check("broken manifest: falls back to the textbook state", brokenAnchor && brokenAnchor.page === 33, JSON.stringify(brokenAnchor));
check("broken manifest: source names progress_state.json", brokenAnchor && brokenAnchor.source === "conservative-min:progress_state.json:33", brokenAnchor && brokenAnchor.source);

// 清单在，但没有本会话条目，也没有可用的兜底
var noConvAnchor = Anchor.resolveAnchor({ textbookDir: NO_CONV_DIR, conversationId: "conv-nope" });
check("no conversation state: ok is false", noConvAnchor.ok === false, JSON.stringify(noConvAnchor));
check("no conversation state: reason is no-conversation-state", noConvAnchor.reason === "no-conversation-state", "got " + noConvAnchor.reason);
check("no conversation state: page is null", noConvAnchor.page === null, "got " + noConvAnchor.page);

/* ------------------------------------------------------------------ *
 * 事故复刻 + 取最小语义（2026-11-15）
 * ------------------------------------------------------------------ */

// (i) 教材索引 47 + reading-state 48 ⇒ 47（保守取最小）
var incidentAnchor = Anchor.resolveAnchor({
  textbookDir: INCIDENT_DIR,
  worldDir: INCIDENT_WORLD,
  textbookId: "KUnc",
  conversationId: "V7yEQVyMghRk-kYT4u42v"
});
check("incident: ok is true", incidentAnchor.ok === true, JSON.stringify(incidentAnchor));
check("incident: page is 47 (conservative minimum)", incidentAnchor.page === 47, "got " + incidentAnchor.page);
check(
  "incident: source lists the competing sources",
  incidentAnchor.source === "conservative-min:textbook_index.json:47+reading-state:48",
  "got " + incidentAnchor.source
);
check("incident: the foreign textbook state (50) is not used", incidentAnchor.source.indexOf("progress_state.json") < 0, incidentAnchor.source);
check("incident: the polluted progress.md (50) is not used", incidentAnchor.source.indexOf("progress.md") < 0, incidentAnchor.source);
check("incident: reason is ok", incidentAnchor.reason === "ok", "got " + incidentAnchor.reason);
check("incident: pages cover the loaded range of this conversation", sameArray(incidentAnchor.pages, [46, 47, 48, 49, 50, 51, 52, 53, 54]), JSON.stringify(incidentAnchor.pages));
check("incident: result has exactly the documented keys", hasExactKeys(incidentAnchor), Object.keys(incidentAnchor).join(","));

// (ii) 只有 reading-state 48 ⇒ 48
var rsOnlyAnchor = Anchor.resolveAnchor({ textbookDir: RS_ONLY_DIR, conversationId: "conv-solo" });
check("reading-state only: page is 48", rsOnlyAnchor.page === 48, "got " + rsOnlyAnchor.page);
check("reading-state only: source names the reading-state manifest", rsOnlyAnchor.source === "conservative-min:reading-state:48", "got " + rsOnlyAnchor.source);
check("reading-state only: reason is ok", rsOnlyAnchor.reason === "ok", "got " + rsOnlyAnchor.reason);

// (iii) 别家会话的教材级状态 50 + 教材索引 47 ⇒ 47（别家会话不参与取最小）
var indexForeignAnchor = Anchor.resolveAnchor({
  textbookDir: IF_DIR,
  worldDir: IF_WORLD,
  textbookId: "TB14",
  conversationId: "conv-missing"
});
check("index + foreign state: page is 47", indexForeignAnchor.page === 47, "got " + indexForeignAnchor.page);
check("index + foreign state: the foreign state stays out of the minimum", indexForeignAnchor.source === "conservative-min:textbook_index.json:47", "got " + indexForeignAnchor.source);
check("index + foreign state: reason is ok", indexForeignAnchor.reason === "ok", "got " + indexForeignAnchor.reason);

// (iv) 只有别家会话的教材级状态 ⇒ 50 + reason "ok:foreign-textbook-state"
var foreignOnlyAnchor = Anchor.resolveAnchor({ textbookDir: FOREIGN_ONLY_DIR, conversationId: "conv-missing" });
check("foreign state only: page is 50", foreignOnlyAnchor.page === 50, "got " + foreignOnlyAnchor.page);
check("foreign state only: reason flags the foreign textbook state", foreignOnlyAnchor.reason === "ok:foreign-textbook-state", "got " + foreignOnlyAnchor.reason);
check("foreign state only: source names progress_state.json", foreignOnlyAnchor.source === "progress_state.json:50", "got " + foreignOnlyAnchor.source);
check("foreign state only: result has exactly the documented keys", hasExactKeys(foreignOnlyAnchor), Object.keys(foreignOnlyAnchor).join(","));

// 本会话的教材级状态落后 → 取最小（落后安全）
var ownOlderAnchor = Anchor.resolveAnchor({ textbookDir: OWN_OLDER_DIR, conversationId: "conv-x" });
check("own older state: the minimum wins (40)", ownOlderAnchor.page === 40, "got " + ownOlderAnchor.page);
check(
  "own older state: source lists both sources",
  ownOlderAnchor.source === "conservative-min:reading-state:48+progress_state.json:40",
  "got " + ownOlderAnchor.source
);

// 地板（loadedRange.startPage）只在没有位置时兜底
var floorOnlyAnchor = Anchor.resolveAnchor({ textbookDir: FLOOR_ONLY_DIR, conversationId: "conv-floor" });
check("floor only: page falls back to loadedRange.startPage", floorOnlyAnchor.page === 44, "got " + floorOnlyAnchor.page);
check("floor only: source names the reading-state manifest", floorOnlyAnchor.source === "conservative-min:reading-state:44", "got " + floorOnlyAnchor.source);

var floorIndexAnchor = Anchor.resolveAnchor({
  textbookDir: FLOOR_INDEX_DIR,
  worldDir: FLOOR_INDEX_WORLD,
  textbookId: "TB17",
  conversationId: "conv-floor2"
});
check("floor + real position: the floor never becomes the position", floorIndexAnchor.page === 47, "got " + floorIndexAnchor.page);
check(
  "floor + real position: source lists the textbook index only",
  floorIndexAnchor.source === "conservative-min:textbook_index.json:47",
  "got " + floorIndexAnchor.source
);

// (v) 清单缺失 / 坏掉 ⇒ 不抛，退回下一个来源
var missingManifestAnchor = null;
var missingThrew = false;
try {
  missingManifestAnchor = Anchor.resolveAnchor({ textbookDir: RS_ONLY_DIR, conversationId: "conv-solo" });
} catch (err) {
  missingThrew = true;
}
check("missing manifest: does not throw", missingThrew === false);
check("missing manifest: still resolves a page", missingManifestAnchor && missingManifestAnchor.page === 48, JSON.stringify(missingManifestAnchor));

// (vi) pages 最多 12 页、升序
check("incident: pages are ascending", isAscendingContiguous(incidentAnchor.pages), JSON.stringify(incidentAnchor.pages));
check("incident: pages are capped at 12", incidentAnchor.pages.length <= 12, "got " + incidentAnchor.pages.length);
check("wide: pages never exceed MAX_ANCHOR_PAGES", wideAnchor.pages.length <= Anchor.MAX_ANCHOR_PAGES, "got " + wideAnchor.pages.length);

// (vii) 六个键的形状
check(
  "shape: every anchor has exactly the six documented keys",
  [
    stateAnchor, mdAnchor, indexAnchor, emptyAnchor, garbageAnchor, noDirAnchor,
    liveAnchor, conflictAnchor, foreignAnchor, brokenAnchor, noConvAnchor,
    incidentAnchor, rsOnlyAnchor, indexForeignAnchor, foreignOnlyAnchor
  ].every(hasExactKeys)
);

// --- 清单命名/哈希与 reading/auto-advance.js 保持一致 ---
var autoAdvancePath = path.join(__dirname, "..", "reading", "auto-advance.js");
var autoAdvanceText = "";
try {
  autoAdvanceText = fs.readFileSync(autoAdvancePath, "utf8");
} catch (err) {
  autoAdvanceText = "";
}
check(
  "manifest contract: auto-advance.js still uses generation-<12>-<sha256 12>.json",
  autoAdvanceText.indexOf('"generation-"') >= 0 &&
    autoAdvanceText.indexOf('padStart(12, "0")') >= 0 &&
    autoAdvanceText.indexOf("hash.slice(0, 12)") >= 0,
  autoAdvancePath
);
check(
  "manifest contract: auto-advance.js hashes JSON.stringify(state, null, 2)",
  autoAdvanceText.indexOf("JSON.stringify(state, null, 2)") >= 0,
  autoAdvancePath
);
var writtenName = writeReadingState(RS_ONLY_DIR, manifestState({}, "conv-owner", "TB12"));
check(
  "manifest contract: the fixture writer produces the documented file name",
  /^generation-\d{12}-[0-9a-f]{12}\.json$/.test(writtenName),
  writtenName
);

// --- 确定性 ---
var again = Anchor.resolveAnchor({ textbookDir: STATE_DIR, conversationId: "conv-1" });
check("deterministic: same input gives the same anchor", JSON.stringify(again) === JSON.stringify(stateAnchor));
var incidentAgain = Anchor.resolveAnchor({
  textbookDir: INCIDENT_DIR,
  worldDir: INCIDENT_WORLD,
  textbookId: "KUnc",
  conversationId: "V7yEQVyMghRk-kYT4u42v"
});
check("deterministic: the incident anchor is stable", JSON.stringify(incidentAgain) === JSON.stringify(incidentAnchor));

// --- 清理 ---
try {
  fs.rmSync(ROOT, { recursive: true, force: true });
} catch (err) {
  /* 临时目录清理失败不影响结论 */
}

console.log("");
console.log(
  "page-anchor-smoke-test: " + (FAILED === 0 ? "PASS" : "FAIL") + " (" + PASSED + " checks" + (FAILED ? ", " + FAILED + " failed" : "") + ")"
);
if (FAILED > 0) process.exit(1);
