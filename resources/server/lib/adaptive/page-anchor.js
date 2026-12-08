"use strict";

/**
 * page-anchor.js — 学习者「当前在第几页」的锚点。
 *
 * 起因（2026-11-15）：L2 窗口（l2-window.js）只按概念卡的 source_pages 挑页，
 * 于是同一轮里从 p.47 跳到 p.49/p.50（漂移）。本模块只回答两件事：
 *   1) 学习者此刻真正在哪一页（page）；
 *   2) 这一轮允许碰哪些页（pages：已载入的连续页跨度，升序）。
 *
 * 教材目录解析与 l2-window.js 完全一致（不另造一套）：
 *   classroom-contract.contextFor(conversationId)          —— 提示词构建器记的上下文
 *   classroom-contract.resolveWorldPaths(profileId, worldId, textbookId) —— 同一套账号作用域配方
 *
 * 数据来源（**全部参与「取最小」**，宁旧勿新）：
 *   1) <worldDir>/textbooks/textbook_index.json → textbooks[<textbookId>].currentPage
 *      （教材级，服务端按已验证标记写入；最可信，但也可能滞后）
 *   2) <textbookDir>/.reading-state-v2/current-pointer.json → generations/*.json
 *      → conversations[<本次会话>]：这个会话自己的位置。
 *      页码取 projectionProgress.currentPage / projectionIndex.currentPage /
 *          taughtCursor.startPage / taughtCursor.page / lastTaughtPage 里的**最小值**；
 *          loadedRange.startPage 只是地板，只在这些字段都没有时才兜底。
 *      页跨度 loadedRange.startPage..loadedRange.endPage
 *   3) reading-state 清单的 owner 会话（本会话没有条目时的兜底）
 *   4) <textbookDir>/progress_state.json（教材级，可能停在上一节课）
 *        currentPage / lastTaughtPage / taughtCursor.page / taughtCursor.startPage 取最小；
 *        loadedCursor.startPage / lessonStartPage 只是地板，只兜底。
 *        **只有 sourceConversationId == 本次会话时才算数**；否则是「别家会话」的状态，
 *        绝不参与取最小，只做最终兜底（reason 标 "ok:foreign-textbook-state"）。
 *   5) <textbookDir>/progress.md            —— "# 当前页码：第 50 页"（全角冒号）
 *        模型写的、可能被污染：最低可信度，只在前面都没有可用页码时兜底。
 *
 * 锚点 = 1)~4) 里所有可信候选的**最小值**：落后是安全的（重讲一页），
 * 领先是漂移（2026-11-15 事故：学习者在 p.47，导师一轮里同时引用了 p.49/p.50）。
 *
 * classEndPage 只描述「本节课结束页」，**永远不参与锚点计算**，不得把锚点往前推。
 *
 * 绝不抛错：任何读/解析失败都退到下一个来源，并写进 reason。
 */

var fs = require("fs");
var path = require("path");
var Contract = require("./classroom-contract.js");

var MAX_ANCHOR_PAGES = 12;
var PROGRESS_STATE_FILE = "progress_state.json";
var PROGRESS_MD_FILE = "progress.md";
var TEXTBOOK_INDEX_FILE = "textbook_index.json";
var READING_STATE_DIR = ".reading-state-v2";

// 显式的「本节课结束页」字段名（哪个来源给了就算哪个）。
var CLASS_END_FIELDS = ["classEndPage", "lessonEndPage", "classEnd", "lessonEnd", "windowEndPage"];

// source 串里的固定信任顺序（教材索引 → reading-state → 教材级状态）。
var SOURCE_ORDER = [TEXTBOOK_INDEX_FILE, "reading-state", PROGRESS_STATE_FILE];

// progress.md 里「当前页码」的几种写法（全角冒号 / 半角冒号 / 省略「第…页」）。
var MD_PAGE_PATTERNS = [
  /当前页码\s*[:：]\s*第\s*(\d+)\s*页/,
  /当前页码\s*[:：]\s*(\d+)/,
  /当前页\s*[:：]\s*第\s*(\d+)\s*页/,
  /^#\s*当前页码[^\d]{0,8}(\d+)/m
];

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

function emptyAnchor(reason) {
  return { ok: false, page: null, pages: [], source: "", classEndPage: null, reason: reason };
}

/** 读文件：区分「不存在」与「读不动」。 */
function readFileSafe(file) {
  try {
    return { ok: true, text: fs.readFileSync(file, "utf8"), code: "" };
  } catch (err) {
    return { ok: false, text: "", code: (err && err.code) || "EUNKNOWN" };
  }
}

function readJsonSafe(file) {
  var read = readFileSafe(file);
  if (!read.ok) return null;
  try {
    return JSON.parse(read.text.replace(/^﻿/, ""));
  } catch (err) {
    return null;
  }
}

/** 页码必须是 >= 1 的整数；0 / 负数 / NaN 一律当作「没有」。 */
function toPage(value) {
  var n = Number(value);
  if (!isFinite(n)) return null;
  var i = Math.floor(n);
  return i >= 1 ? i : null;
}

/** 跨度端点：允许 0（之后统一夹到 1），只要是有限数。 */
function toRawPage(value) {
  var n = Number(value);
  if (!isFinite(n)) return null;
  return Math.floor(n);
}

function pageRange(start, end) {
  var list = [];
  for (var p = start; p <= end; p += 1) list.push(p);
  return list;
}

/**
 * 位置字段里挑最保守的一个页码：**取最小**（宁旧勿新）。
 * positions 是真正的「学习者此刻在哪一页」字段；
 * floors 是「地板」字段（loadedRange.startPage / lessonStartPage 这类），
 * 只在 positions 一个都没给时才拿来兜底——它们不是位置，只是下界。
 * @param {Array<[string,any]>} positions
 * @param {Array<[string,any]>} floors
 * @returns {{page:number,field:string,isFloor:boolean}|null}
 */
function pickConservativePage(positions, floors) {
  var page = null;
  var field = "";
  var i = 0;
  for (i = 0; i < positions.length; i += 1) {
    var p = toPage(positions[i][1]);
    if (!p) continue;
    if (page === null || p < page) {
      page = p;
      field = positions[i][0];
    }
  }
  if (page !== null) return { page: page, field: field, isFloor: false };
  for (i = 0; i < floors.length; i += 1) {
    var q = toPage(floors[i][1]);
    if (q) return { page: q, field: floors[i][0], isFloor: true };
  }
  return null;
}

/**
 * 页跨度（已载入的连续页）：夹到 >= 1、升序、最多 MAX_ANCHOR_PAGES 页。
 * 锚点不在跨度里时退回单页——不给出学习者还没到的页。
 * @param {number|null} start
 * @param {number|null} end
 * @param {number} anchor
 */
function rangePages(start, end, anchor) {
  var s = toRawPage(start);
  var e = toRawPage(end);
  if (s == null || e == null) return [];
  var list = clampPages(s, e, anchor);
  if (!list.length) return [];
  if (anchor < list[0] || anchor > list[list.length - 1]) return [anchor];
  return list;
}

/**
 * 页跨度：夹到 >= 1，最多 MAX_ANCHOR_PAGES 页，升序、连续。
 * 跨度太宽时以「当前页」为锚（当前页落在跨度里就围着它取），否则取跨度头。
 */
function clampPages(start, end, page) {
  var s = Number(start);
  var e = Number(end);
  if (!isFinite(s) || !isFinite(e)) return [];
  s = Math.floor(s);
  e = Math.floor(e);
  if (s < 1) s = 1;
  if (e < 1) return [];
  if (e < s) {
    var swap = s;
    s = e;
    e = swap;
  }
  if (e - s + 1 <= MAX_ANCHOR_PAGES) return pageRange(s, e);
  var anchor = page && page >= s && page <= e ? page : s;
  var from = anchor;
  var to = from + MAX_ANCHOR_PAGES - 1;
  if (to > e) {
    to = e;
    from = to - MAX_ANCHOR_PAGES + 1;
  }
  if (from < s) from = s;
  return pageRange(from, to);
}

/* ------------------------------------------------------------------ *
 * 教材目录解析（与 l2-window.js 同一套）
 * ------------------------------------------------------------------ */

/** <worldDir>/textbooks/<textbookId> → worldDir；认不出来就返回 ""。 */
function worldDirFromTextbookDir(textbookDir) {
  var dir = String(textbookDir || "");
  if (!dir) return "";
  var parent = path.dirname(dir);
  if (path.basename(parent) !== "textbooks") return "";
  return path.dirname(parent);
}

/**
 * 解析教材目录。
 * @param {{conversationId?:string,textbookDir?:string,worldDir?:string,profileId?:string,worldId?:string,textbookId?:string}} input
 * @returns {{textbookDir:string,worldDir:string,textbookId:string,source:string}|null}
 */
function resolveTextbookDir(input) {
  var opts = input && typeof input === "object" ? input : {};
  var explicit = String(opts.textbookDir || "").trim();
  if (explicit) {
    return {
      textbookDir: explicit,
      worldDir: String(opts.worldDir || "") || worldDirFromTextbookDir(explicit),
      textbookId: String(opts.textbookId || "") || path.basename(explicit),
      source: "input.textbookDir"
    };
  }

  var conversationId = String(opts.conversationId || "");
  var ctx = null;
  try {
    ctx = Contract.contextFor(conversationId);
  } catch (err) {
    ctx = null;
  }
  if (ctx && ctx.textbookDir) {
    return {
      textbookDir: String(ctx.textbookDir),
      worldDir: String(ctx.worldDir || "") || worldDirFromTextbookDir(ctx.textbookDir),
      textbookId: String(ctx.textbookId || ""),
      source: "classroom-contract.contextFor"
    };
  }

  // classroom-contract.rememberContext 里的同一套配方：worldDir + textbookId。
  var worldDir = String(opts.worldDir || "");
  var textbookId = String(opts.textbookId || "");
  if (worldDir && textbookId) {
    return {
      textbookDir: path.join(worldDir, "textbooks", textbookId),
      worldDir: worldDir,
      textbookId: textbookId,
      source: "input.worldDir+textbookId"
    };
  }

  // 账号作用域配方：<PROJECT_ROOT>/accounts/<accountId>/profiles/<pid>/worlds/<wid>
  var resolved = null;
  try {
    resolved = Contract.resolveWorldPaths(opts.profileId, opts.worldId, opts.textbookId);
  } catch (err) {
    resolved = null;
  }
  if (resolved && resolved.textbookDir) {
    return {
      textbookDir: String(resolved.textbookDir),
      worldDir: String(resolved.worldDir || ""),
      textbookId: String(resolved.textbookId || ""),
      source: "classroom-contract.resolveWorldPaths"
    };
  }

  return null;
}

/* ------------------------------------------------------------------ *
 * 来源 1：progress_state.json
 * ------------------------------------------------------------------ */

/** 状态里的「本节课结束页」。 */
function classEndFromState(state) {
  if (!state || typeof state !== "object") return null;
  for (var i = 0; i < CLASS_END_FIELDS.length; i += 1) {
    var p = toPage(state[CLASS_END_FIELDS[i]]);
    if (p) return p;
  }
  var cursor = state.taughtCursor && typeof state.taughtCursor === "object" ? state.taughtCursor : null;
  if (cursor) {
    var status = String(cursor.status || "").toLowerCase();
    var reason = String(cursor.reason || "");
    if (status === "complete" || reason.indexOf("end_class") >= 0) {
      var end = toPage(cursor.endPage);
      if (end) return end;
    }
  }
  if (state.windowComplete === true) {
    var win = toPage(state.lastTaughtPage) || toPage(state.currentPage);
    if (win) return win;
  }
  return null;
}

/**
 * 从 progress_state.json 里取锚点。
 * 页码：currentPage / lastTaughtPage / taughtCursor.page / taughtCursor.startPage
 *       里的**最小值**（保守：落后安全，领先是漂移）；
 *       loadedCursor.startPage / lessonStartPage 只是地板，只在前面都没有时兜底。
 * @returns {{page:number,pages:number[],pageField:string,classEndPage:number|null,
 *            floor:boolean,rangeStart:number|null,rangeEnd:number|null}|null}
 */
function anchorFromProgressState(state) {
  if (!state || typeof state !== "object") return null;
  var cursor = state.taughtCursor && typeof state.taughtCursor === "object" ? state.taughtCursor : {};
  var loaded = state.loadedCursor && typeof state.loadedCursor === "object" ? state.loadedCursor : {};

  var picked = pickConservativePage(
    [
      ["currentPage", state.currentPage],
      ["lastTaughtPage", state.lastTaughtPage],
      ["taughtCursor.page", cursor.page],
      ["taughtCursor.startPage", cursor.startPage]
    ],
    [
      ["loadedCursor.startPage", loaded.startPage],
      ["lessonStartPage", state.lessonStartPage]
    ]
  );
  if (!picked) return null;
  var page = picked.page;

  // 页跨度：loadedCursor.startPage..endPage；锚点不在跨度里时退回单页。
  var pages = rangePages(loaded.startPage, loaded.endPage, page);
  if (!pages.length) pages = [page];

  return {
    page: page,
    pages: pages,
    pageField: picked.field,
    classEndPage: classEndFromState(state),
    floor: picked.isFloor,
    rangeStart: toRawPage(loaded.startPage),
    rangeEnd: toRawPage(loaded.endPage)
  };
}

/* ------------------------------------------------------------------ *
 * 来源 2：progress.md
 * ------------------------------------------------------------------ */

/**
 * 解析 progress.md。
 * @param {string} text
 * @returns {{page:number|null,pageField:string,classStart:number|null,classEnd:number|null}}
 */
function parseProgressMd(text) {
  var raw = String(text == null ? "" : text);
  var page = null;
  var pageField = "";
  for (var i = 0; i < MD_PAGE_PATTERNS.length; i += 1) {
    var m = raw.match(MD_PAGE_PATTERNS[i]);
    if (!m) continue;
    var p = toPage(m[1]);
    if (p) {
      page = p;
      pageField = "当前页码";
      break;
    }
  }
  // 「p.50-50 | 书名 - 本节课」= 最近一节课的页跨度（文件里第一个即是最近一次）。
  var lesson = raw.match(/^[ \t]*p\.(\d+)\s*[-–—~]\s*(\d+)/m);
  var classStart = null;
  var classEnd = null;
  if (lesson) {
    classStart = toPage(lesson[1]);
    classEnd = toPage(lesson[2]);
  }
  return { page: page, pageField: pageField, classStart: classStart, classEnd: classEnd };
}

/* ------------------------------------------------------------------ *
 * 来源 3：textbook_index.json
 * ------------------------------------------------------------------ */

/**
 * 从教材索引里取锚点（平铺 currentPage，或 textbooks[].currentPage）。
 * @param {object} index
 * @param {string} textbookId
 */
function anchorFromTextbookIndex(index, textbookId) {
  if (!index || typeof index !== "object") return null;
  var page = toPage(index.currentPage);
  var pageField = "currentPage";
  if (!page && Array.isArray(index.textbooks)) {
    var id = String(textbookId || "");
    var picked = null;
    if (id) {
      for (var i = 0; i < index.textbooks.length; i += 1) {
        var entry = index.textbooks[i];
        if (entry && typeof entry === "object" && String(entry.id || "") === id) {
          picked = entry;
          break;
        }
      }
    } else {
      for (var j = 0; j < index.textbooks.length; j += 1) {
        var any = index.textbooks[j];
        if (any && typeof any === "object" && toPage(any.currentPage)) {
          picked = any;
          break;
        }
      }
    }
    if (picked) {
      var p = toPage(picked.currentPage);
      if (p) {
        page = p;
        pageField = "textbooks[" + String(picked.id || "?") + "].currentPage";
      }
    }
  }
  if (!page) return null;
  return { page: page, pages: [page], pageField: pageField, classEndPage: null };
}

/* ------------------------------------------------------------------ *
 * 来源：reading-state-v2 指针 + generations/*.json
 * ------------------------------------------------------------------ */

/**
 * 读 reading-state 清单：current-pointer.json → generations/<manifest>。
 * @param {string} textbookDir
 * @param {string} explicitTextbookId 调用方明确给的教材 id（用来排除别的教材的清单）
 * @returns {{manifest:object|null,unreadable:boolean}}
 */
function readReadingStateManifest(textbookDir, explicitTextbookId) {
  var pointerFile = path.join(textbookDir, READING_STATE_DIR, "current-pointer.json");
  var pointerRead = readFileSafe(pointerFile);
  if (!pointerRead.ok) return { manifest: null, unreadable: pointerRead.code !== "ENOENT" };
  var pointer = null;
  try {
    pointer = JSON.parse(pointerRead.text.replace(/^﻿/, ""));
  } catch (err) {
    pointer = null;
  }
  if (!pointer || typeof pointer !== "object") return { manifest: null, unreadable: true };

  var manifestName = String(pointer.manifest || "");
  if (!manifestName) return { manifest: null, unreadable: false };
  var manifestFile = path.join(textbookDir, READING_STATE_DIR, "generations", path.basename(manifestName));
  var manifestRead = readFileSafe(manifestFile);
  if (!manifestRead.ok) return { manifest: null, unreadable: manifestRead.code !== "ENOENT" };
  var manifest = null;
  try {
    manifest = JSON.parse(manifestRead.text.replace(/^﻿/, ""));
  } catch (err) {
    manifest = null;
  }
  if (!manifest || typeof manifest !== "object") return { manifest: null, unreadable: true };

  // 清单 scope 写的是别的教材 → 不是我们要的清单。
  var scope = manifest.scope && typeof manifest.scope === "object" ? manifest.scope : null;
  if (scope && explicitTextbookId && scope.textbookId && String(scope.textbookId) !== explicitTextbookId) {
    return { manifest: null, unreadable: false };
  }
  return { manifest: manifest, unreadable: false };
}

/**
 * 从清单的某个会话条目里取锚点。
 * 页码：projectionProgress.currentPage / projectionIndex.currentPage /
 *       taughtCursor.startPage / taughtCursor.page / lastTaughtPage 里的**最小值**
 *       （保守：落后安全，领先是漂移）；
 *       loadedRange.startPage 只是地板（不是位置），只在上面都没有时兜底。
 * 页跨度：loadedRange.startPage..loadedRange.endPage（夹到 >= 1、升序、最多 12 页）
 * @param {object} conversations manifest.conversations
 * @param {string} convId
 * @returns {{page:number,pages:number[],pageField:string,classEndPage:null,
 *            rangeStart:number|null,rangeEnd:number|null}|null}
 */
function anchorFromReadingStateEntry(conversations, convId) {
  if (!conversations || typeof conversations !== "object") return null;
  var id = String(convId || "");
  if (!id) return null;
  var entry = conversations[id];
  if (!entry || typeof entry !== "object") return null;

  var cursor = entry.taughtCursor && typeof entry.taughtCursor === "object" ? entry.taughtCursor : {};
  var projection = entry.projectionProgress && typeof entry.projectionProgress === "object" ? entry.projectionProgress : null;
  var projectionIndex = entry.projectionIndex && typeof entry.projectionIndex === "object" ? entry.projectionIndex : null;
  var loadedRange = entry.loadedRange && typeof entry.loadedRange === "object" ? entry.loadedRange : null;

  var picked = pickConservativePage(
    [
      ["projectionProgress.currentPage", projection ? projection.currentPage : null],
      ["projectionIndex.currentPage", projectionIndex ? projectionIndex.currentPage : null],
      ["taughtCursor.startPage", cursor.startPage],
      ["taughtCursor.page", cursor.page],
      ["lastTaughtPage", entry.lastTaughtPage]
    ],
    [
      ["loadedRange.startPage", loadedRange ? loadedRange.startPage : null]
    ]
  );
  if (!picked) return null;   // 条目在，但没有页信息 → 交给下一个来源

  var pages = rangePages(
    loadedRange ? loadedRange.startPage : null,
    loadedRange ? loadedRange.endPage : null,
    picked.page
  );
  if (!pages.length) pages = [picked.page];

  return {
    page: picked.page,
    pages: pages,
    pageField: "conversations[" + id + "]." + picked.field,
    classEndPage: null,
    floor: picked.isFloor,
    rangeStart: toRawPage(loadedRange ? loadedRange.startPage : null),
    rangeEnd: toRawPage(loadedRange ? loadedRange.endPage : null)
  };
}

/**
 * reading-state 锚点：先看调用方给的会话，再看清单 owner 会话（兜底）。
 * @param {string} textbookDir
 * @param {string} conversationId 调用方关心的会话
 * @param {string} stateConversationId progress_state.json 记录的来源会话
 * @param {string} explicitTextbookId 调用方明确给的教材 id
 */
function anchorFromReadingState(textbookDir, conversationId, stateConversationId, explicitTextbookId) {
  var reading = readReadingStateManifest(textbookDir, String(explicitTextbookId || ""));
  if (!reading.manifest) return null;
  var conversations = reading.manifest.conversations;
  var owner = reading.manifest.owner && typeof reading.manifest.owner === "object" ? reading.manifest.owner : {};
  var wanted = [
    String(conversationId || ""),
    String(stateConversationId || ""),
    String(owner.conversationId || "")
  ];
  for (var i = 0; i < wanted.length; i += 1) {
    if (!wanted[i]) continue;
    var anchor = anchorFromReadingStateEntry(conversations, wanted[i]);
    if (anchor) return anchor;
  }
  return null;
}

/**
 * source 串：按固定信任顺序列出各来源给出的页码（锚点 = 它们的最小值）。
 * 例：["textbook_index.json:47", "reading-state:48"]
 * @param {Array<{label:string,page:number}>} candidates
 * @returns {string[]}
 */
function sourceParts(candidates) {
  var parts = [];
  var o = 0;
  for (o = 0; o < SOURCE_ORDER.length; o += 1) {
    var c = 0;
    for (c = 0; c < candidates.length; c += 1) {
      if (candidates[c].label === SOURCE_ORDER[o]) parts.push(SOURCE_ORDER[o] + ":" + candidates[c].page);
    }
  }
  return parts;
}

/* ------------------------------------------------------------------ *
 * 主入口
 * ------------------------------------------------------------------ */

/**
 * 解析学习者当前的页锚点。
 * 保守语义：锚点 = 教材索引 / 本会话 reading-state / 本会话教材级状态里
 * 所有可信位置的**最小值**（落后安全，领先是漂移）；
 * 地板值（loadedRange.startPage / lessonStartPage）只在没有位置时兜底；
 * 别家会话的教材级状态与 progress.md 只做最终兜底。
 * 永远不抛错，失败原因写进 reason。
 * @param {{conversationId?:string,textbookDir?:string,worldDir?:string,profileId?:string,worldId?:string,textbookId?:string}} input
 * @returns {{ok:boolean,page:number|null,pages:number[],source:string,classEndPage:number|null,reason:string}}
 */
function resolveAnchor(input) {
  var opts = input && typeof input === "object" ? input : {};
  var located = resolveTextbookDir(opts);
  if (!located || !located.textbookDir) return emptyAnchor("no-textbook-dir");

  var textbookDir = located.textbookDir;
  var conversationId = String(opts.conversationId || "");
  var explicitTextbookId = String(opts.textbookId || "");
  var textbookId = String(located.textbookId || "");
  var worldDir = String(located.worldDir || "") || worldDirFromTextbookDir(textbookDir);

  var sawUnreadable = false;
  var sawMissingState = false;
  var conversationEntryMissing = false;

  // 教材级状态 progress_state.json（可能是上一节课留下的）。
  var state = null;
  var stateOwner = "";
  var stateRead = readFileSafe(path.join(textbookDir, PROGRESS_STATE_FILE));
  if (stateRead.ok) {
    try {
      var parsed = JSON.parse(stateRead.text.replace(/^﻿/, ""));
      state = parsed && typeof parsed === "object" ? parsed : null;
      if (!state) sawUnreadable = true;
    } catch (err) {
      state = null;
      sawUnreadable = true;
    }
  } else if (stateRead.code === "ENOENT") {
    sawMissingState = true;
  } else {
    sawUnreadable = true;
  }
  if (state && state.sourceConversationId) stateOwner = String(state.sourceConversationId);

  // progress.md 也要读：它给出「本节课结束页」的标记。
  var md = null;
  var mdRead = readFileSafe(path.join(textbookDir, PROGRESS_MD_FILE));
  if (mdRead.ok) {
    md = parseProgressMd(mdRead.text);
  } else if (mdRead.code !== "ENOENT") {
    sawUnreadable = true;
  }

  // reading-state-v2 清单（指针 + generations/*.json）。
  var reading = readReadingStateManifest(textbookDir, explicitTextbookId);
  if (reading.unreadable) sawUnreadable = true;

  /* ------------------------------------------------------------------ *
   * 候选收集：reading-state / 教材索引 / 本会话的教材级状态
   * ------------------------------------------------------------------ */

  // 来源 2：reading-state 里「本次会话」的条目。
  var ownEntry = null;
  if (conversationId) {
    ownEntry = reading.manifest
      ? anchorFromReadingStateEntry(reading.manifest.conversations, conversationId)
      : null;
    if (!ownEntry) conversationEntryMissing = true;
  }

  // 来源 3：reading-state 的 owner 会话（本会话没有条目时的兜底）。
  var ownerEntry = null;
  if (!ownEntry && reading.manifest) {
    var ownerId = String(reading.manifest.owner && reading.manifest.owner.conversationId || "");
    if (ownerId) ownerEntry = anchorFromReadingStateEntry(reading.manifest.conversations, ownerId);
  }
  var readingEntry = ownEntry || ownerEntry;

  // 来源 1：textbook_index.json（教材级）—— 读在下面，结果先放这里。
  var indexAnchor = null;

  // 来源 4：progress_state.json —— 只有属于本会话才算数；别家会话的只做最终兜底。
  var ownState = null;
  var foreignState = null;
  if (state) {
    var fromState = anchorFromProgressState(state);
    if (fromState) {
      var isForeign = !!(conversationId && stateOwner && stateOwner !== conversationId);
      if (isForeign) foreignState = fromState;
      else ownState = fromState;
    }
  }

  // 来源 1：<worldDir>/textbooks/textbook_index.json
  if (worldDir) {
    var indexFile = path.join(worldDir, "textbooks", TEXTBOOK_INDEX_FILE);
    var indexRead = readFileSafe(indexFile);
    if (indexRead.ok) {
      var index = null;
      try {
        index = JSON.parse(indexRead.text.replace(/^﻿/, ""));
      } catch (err) {
        index = null;
      }
      if (!index) sawUnreadable = true;
      var fromIndex = anchorFromTextbookIndex(index, textbookId);
      if (fromIndex) indexAnchor = fromIndex;
    }
  }

  /* ------------------------------------------------------------------ *
   * 聚合：锚点 = 所有可信候选里的**最小**页码
   * ------------------------------------------------------------------ */

  var candidates = [];   // 位置候选：真正可信的「学习者在哪一页」
  var floors = [];       // 地板候选：loadedRange.startPage / lessonStartPage 这类下界
  if (indexAnchor) candidates.push({ label: TEXTBOOK_INDEX_FILE, page: indexAnchor.page });
  if (readingEntry) {
    if (readingEntry.floor) floors.push({ label: "reading-state", page: readingEntry.page });
    else candidates.push({ label: "reading-state", page: readingEntry.page });
  }
  if (ownState) {
    if (ownState.floor) floors.push({ label: PROGRESS_STATE_FILE, page: ownState.page });
    else candidates.push({ label: PROGRESS_STATE_FILE, page: ownState.page });
  }
  // 位置候选一个都没有，才轮到地板值（它们只是下界，不是位置）。
  if (!candidates.length && floors.length) candidates = floors;

  var page = null;
  var source = "";
  var reason = "ok";

  if (candidates.length) {
    // 最小值：落后是安全的（重讲一页），领先是漂移。
    page = candidates[0].page;
    var i = 1;
    for (i = 1; i < candidates.length; i += 1) {
      if (candidates[i].page < page) page = candidates[i].page;
    }
    source = "conservative-min:" + sourceParts(candidates).join("+");
  } else if (foreignState) {
    // 别家会话的教材级状态：只做最终兜底（弱信号，标出来）。
    page = foreignState.page;
    source = PROGRESS_STATE_FILE + ":" + foreignState.page;
    reason = "ok:foreign-textbook-state";
  } else if (md && md.page) {
    // 来源 5：progress.md 是模型写的，可能被污染 —— 最低可信度，最后兜底。
    page = md.page;
    source = PROGRESS_MD_FILE + ":" + md.page;
  } else {
    var failReason = "no-page";
    if (sawUnreadable) failReason = "unreadable";
    else if (conversationEntryMissing) failReason = "no-conversation-state";
    else if (sawMissingState) failReason = "no-progress-state";
    return emptyAnchor(failReason);
  }

  // 页跨度：本会话已载入的连续页；没有就只给锚点页。
  var pages = [];
  if (readingEntry) pages = rangePages(readingEntry.rangeStart, readingEntry.rangeEnd, page);
  else if (ownState) pages = rangePages(ownState.rangeStart, ownState.rangeEnd, page);
  if (!pages.length) pages = [page];

  // 本节课结束页：只描述窗口终点，永远不参与锚点计算。
  var classEnd = null;
  if (ownState) classEnd = ownState.classEndPage;
  if (classEnd == null && md && md.classEnd && md.classStart) {
    if (page >= md.classStart && page <= md.classEnd) classEnd = md.classEnd;
  }

  return {
    ok: true,
    page: page,
    pages: pages,
    source: source,
    classEndPage: classEnd == null ? null : classEnd,
    reason: reason
  };
}

module.exports = {
  MAX_ANCHOR_PAGES: MAX_ANCHOR_PAGES,
  CLASS_END_FIELDS: CLASS_END_FIELDS,
  PROGRESS_STATE_FILE: PROGRESS_STATE_FILE,
  PROGRESS_MD_FILE: PROGRESS_MD_FILE,
  TEXTBOOK_INDEX_FILE: TEXTBOOK_INDEX_FILE,
  READING_STATE_DIR: READING_STATE_DIR,
  resolveAnchor: resolveAnchor,
  resolveTextbookDir: resolveTextbookDir,
  anchorFromProgressState: anchorFromProgressState,
  parseProgressMd: parseProgressMd,
  anchorFromTextbookIndex: anchorFromTextbookIndex,
  anchorFromReadingState: anchorFromReadingState,
  anchorFromReadingStateEntry: anchorFromReadingStateEntry,
  readReadingStateManifest: readReadingStateManifest,
  clampPages: clampPages,
  toPage: toPage
};
