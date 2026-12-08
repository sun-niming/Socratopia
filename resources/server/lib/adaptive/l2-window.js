"use strict";

/**
 * l2-window.js — L2 窗口：每轮真正进入模型上下文的内容。
 *
 * 用户定义（2026-11-14，m04519/m04528）：
 *   L0 = 全文教材的概念卡队列；
 *   L1 = 用户 UI 上直接展示的窗口（模型"可立即读取"的层，不该每轮进提示词）；
 *   L2 = 模型每轮上下文载入的窗口：在 L1 内按顺序滑动，只装这一轮要用的东西。
 *   L2 = 游标卡全文 + 最多两张后续卡 + 当前 phase 的页跨度原文（≤3 页 / ≤6000 字符）
 *        + 当前 phase 的教学地图摘录。
 *
 * 两处硬规则：
 *   1) 检索只在本轮 phase 内挑题；越出 phase 就退回游标卡自己的自测题（教学目标永远是游标卡）。
 *   2) L1 的页文本与「非 L2 卡片正文」必须离开每轮提示词（否则漂移/快进必然发生）。
 *
 * 2026-11-15：页锚点接线（page anchor）。
 *   现场证据：学习者在 p.47 问「多行注释？」，老师一句回复里报了 p.47 + p.49 + p.50（跨两页）。
 *   根因：窗口只按概念卡的 source_pages 挑页，没有任何东西把页码钉在学习者身上。
 *   现在：窗口以「学习者当前页」为锚点 —— 只讲锚点页 + 下一页；锚点之后的页本轮一律不得引用。
 *
 * 模型闸门：只对 adaptive 家族（/^minimax-m3/i）生效；其它模型原样返回，提示词字节不变
 * （DeepSeek 链路零影响）。
 */

const fs = require("fs");
const path = require("path");
const Frame = require("./classroom-frame.js");
const Contract = require("./classroom-contract.js");
const WindowPolicy = require("./window-policy.js");

const ADAPTIVE_MODELS = Frame.ADAPTIVE_MODELS;
// The window size has one home: lib/adaptive/window-policy.js (plan R2.2).
// The teaching map in server.js and the visible queue in kb-progress.js read
// the same numbers, so "1-3 cards" can no longer mean three different things.
// resolve() (not the constant) so SOCRATOPIA_KB_WINDOW_CARDS actually reaches
// this file — otherwise the env knob only moved the server side (review G2).
const WINDOW = WindowPolicy.resolve(process.env);
const MAX_L2_CARDS = WINDOW.windowCards; // 游标卡 + 最多两张后续卡
const MAX_L2_PAGES = 3; // 页跨度上限（无锚点且没有卡片元数据时的兜底上限）
const MAX_L2_PAGE_CHARS = 6000; // 原文总量上限
const MAX_ANCHOR_WINDOW_PAGES = 2; // 有锚点：锚点页 + 下一页
const MAX_NO_ANCHOR_PAGES = 2; // 无锚点：必引页 + 最多一个相邻页（保守兜底）
const OUT_OF_WINDOW_NOTE = "（本轮窗口之外：本轮不引用、不要提前讲；学习者明确要求翻页时再读）";
const OUT_OF_WINDOW_NOTE_ANCHORED = "（本轮窗口之外：本轮不引用、不要提前讲；锚点之后的页本轮同样不得引用，除非学习者明确要求翻页）";
const L2_POINTER_NOTE = "（本轮原文见本提示词末尾的「## 本轮原文（只讲这几页）」小节）";
const FOCUS_MARKER = "**[当前教学焦点 / 队列起点]**";
const QUEUE_MARKER = /\*\[本轮可见队列\s+(\d+)\/(\d+)\s*·\s*concept_id:\s*([^\]\s]+)\]/g;
const PAGE_MARKER = /---\s*(?:第\s*(\d+)\s*[页頁]|Page\s*(\d+))\s*---/g;

// 学习者明确要求翻页：「请翻到第 50 页」「翻页到第 50 页」「从第 50 页开始」「jump to page 50」。
// 关键词必须与页码同处一个短语，否则「第 50 页讲了什么」这种普通提问也会被误判成翻页。
const JUMP_PAGE_ZH = /(?:请\s*|帮我\s*|麻烦\s*)?(?:跳转到|跳到|跳至|翻页到|翻页|翻到|翻阅|切到|换到|从)(?:\s*PDF)?\s*[，,、]?\s*第?\s*(\d+)\s*页(?:开始|看起|继续|讲起)?/i;
const JUMP_PAGE_EN = /(?:please\s+)?(?:go|jump|move|turn|flip)\s+to\s+(?:page\s+)?(\d+)/i;

// —— 2026-11-15：last 记忆回调（进度层 → L2 的双向记忆）——
// 现场事故：学习者已经被带到第 58 页，重启后 L2 锚点却回到状态文件里的第 54 页，
// 老师连续五轮重复讲第 54 页（用户原话："模型被硬约束卡死推进逻辑"）。
// 根因：L2 只读状态文件的 currentPage/lastTaughtPage，没有"上一轮讲到哪里"的记忆回调；
// 而 page-only 模式里也没有任何概念绑定 ⇒ 老师的收尾问题不再点名概念 ⇒ 进度层的
// 概念检查永远凑不满两次 ⇒ 队列不前进 ⇒ 锚点永远不动（死锁）。
// 现在：① 从对话消息里解析进度层的 KB_PROGRESS_INTERNAL 指令，取当前概念 id；
//      ② 读该概念卡（knowledge_base/cards/<id>.json）拿到标题与自测题，钉进本轮框架；
//      ③ 从历史回复里算出"上一轮讲到了第几页"，写进框架并禁止重讲。
const PROGRESS_DIRECTIVE_TAG = "[KB_PROGRESS_INTERNAL";
const DIRECTIVE_ACTIVE_RE = /"activeConceptId":"([^"]*)"/;
const DIRECTIVE_NEXT_RE = /"nextConceptId":(?:"([^"]*)"|null)/;
const DIRECTIVE_ALLOWED_RE = /The allowed contiguous concept order for this turn is \[([^\]]*)\]/;
const DIRECTIVE_FORCED_RE = /TWO_CHECK_LIMIT_REACHED/;
// 中文版 TURN_STATE 指令（plan R1/R2）：旧的四个英文正则只认旧协议，
// 换成中文指令后必须同时认新协议，否则 L2 框架读不到本轮的概念与允许顺序。
const DIRECTIVE_V3_CONCEPT_RE = /"concept"\s*:\s*"([^"]*)"/;
const DIRECTIVE_V3_ALLOWED_RE = /本轮允许的概念顺序[：:]\s*([^\n。]*)。/;
const DIRECTIVE_V3_FORCED_RE = /已经检查过两轮/;
const CITED_PAGE_ZH_RE = /第\s*(\d{1,4})\s*[页頁]/g;
const CITED_PAGE_EN_RE = /\bp\.?\s*(\d{1,4})\b/gi;
const HISTORY_TURNS = 8; // 只看最近若干轮的历史，避免早期插页把锚点顶到很后面

function isAdaptive(model) {
  return ADAPTIVE_MODELS.test(String(model == null ? "" : model).trim());
}

function clip(text, max) {
  const str = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  return str.length > max ? str.slice(0, max) + "…" : str;
}

/** 页码列表清洗：升序、去重、只留 >= 1 的整数。 */
function sanitizePages(list) {
  const out = [];
  const arr = Array.isArray(list) ? list : [];
  for (const item of arr) {
    const n = Number(item);
    if (!Number.isFinite(n)) continue;
    const i = Math.floor(n);
    if (i < 1) continue;
    if (out.indexOf(i) < 0) out.push(i);
  }
  out.sort((a, b) => a - b);
  return out;
}

/** 「第 47–48 页」/「第 47 页」。 */
function pageRangeText(pages) {
  const list = sanitizePages(pages);
  if (!list.length) return "";
  if (list.length === 1) return "第 " + list[0] + " 页";
  return "第 " + list[0] + "–" + list[list.length - 1] + " 页";
}

/**
 * 队列标记的位置扫描（带正文块边界）。
 */
function scanQueue(text) {
  const hits = [];
  QUEUE_MARKER.lastIndex = 0;
  let m;
  while ((m = QUEUE_MARKER.exec(text)) !== null) {
    hits.push({
      markerIndex: m.index,
      markerEnd: m.index + m[0].length,
      queueIndex: Number(m[1]) || 0,
      queueTotal: Number(m[2]) || 0,
      conceptId: String(m[3] || "")
    });
  }
  const bounds = [];
  for (let i = 0; i < hits.length; i += 1) {
    const head = text.lastIndexOf("\n#### ", hits[i].markerIndex);
    const start = head >= 0 ? head + 1 : hits[i].markerIndex;
    let end = i + 1 < hits.length ? hits[i + 1].markerIndex : text.length;
    const stop = text.slice(hits[i].markerEnd, end).search(/\n###\s|\n##\s|\n---\s*第\s*\d+\s*页/);
    if (stop >= 0) end = hits[i].markerEnd + stop;
    const title = head >= 0 ? text.slice(head + 6, hits[i].markerIndex).replace(/\s+$/, "") : "";
    const markerText = text.slice(hits[i].markerIndex, hits[i].markerEnd + (text[hits[i].markerEnd] === "*" ? 1 : 0));
    bounds.push({ start, end, title, markerText, hit: hits[i] });
  }
  return bounds;
}

/** 提示词里所有 "--- 第 N 页 ---" 正文块（实时抽取的页面文本）。 */
function scanPages(text) {
  const marks = [];
  PAGE_MARKER.lastIndex = 0;
  let m;
  while ((m = PAGE_MARKER.exec(text)) !== null) {
    marks.push({ page: Number(m[1] || m[2]) || 0, index: m.index, end: m.index + m[0].length });
  }
  const pages = [];
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].end;
    const limit = i + 1 < marks.length ? marks[i + 1].index : text.length;
    let end = limit;
    const stop = text.slice(start, limit).search(/\n####\s|\n###\s|\n##\s/);
    if (stop >= 0) end = start + stop;
    pages.push({ page: marks[i].page, start, end, body: text.slice(start, end).trim() });
  }
  return pages;
}

/** 当前教学焦点 phase 的边界。 */
function focusPhase(text, queue) {
  const focusAt = text.indexOf(FOCUS_MARKER);
  if (focusAt < 0) {
    return { focusAt: -1, phaseEnd: text.length, cards: queue.slice(0, 1) };
  }
  const phaseHead = text.lastIndexOf("\n### ", focusAt);
  const nextPhase = text.indexOf("\n### ", focusAt);
  const phaseEnd = nextPhase >= 0 ? nextPhase : text.length;
  const cards = queue.filter((c) => c.hit.markerIndex > focusAt && c.hit.markerIndex < phaseEnd);
  return { focusAt, phaseHead, phaseEnd, cards: cards.length ? cards : queue.slice(0, 1) };
}

/**
 * 解析学习者明确要求翻到的页码（「请翻到第 50 页」/「从第 50 页开始」/「jump to page 50」）。
 * 没有明确翻页意图时返回 null（普通提到「第 N 页」不算翻页）。
 * @param {string} text
 * @returns {number|null}
 */
function parseJumpPage(text) {
  const raw = String(text == null ? "" : text);
  if (!raw) return null;
  const zh = raw.match(JUMP_PAGE_ZH);
  if (zh) {
    const n = Number(zh[1]);
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  }
  const en = raw.match(JUMP_PAGE_EN);
  if (en) {
    const n = Number(en[1]);
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  }
  return null;
}

/**
 * 从对话消息里找出进度层注入的 KB_PROGRESS_INTERNAL 指令。
 * 进度层（resources/server/lib/progress/kb-progress.js 的 route wrapper）在每轮
 * 把「当前概念 id / 允许的概念顺序 / 两问上限」写进一条独立的 system 消息 ——
 * 那条消息就在 L2 拿到的消息数组里（路由把消息数组传进来）。
 *
 * @param {Array<{role?:string,content?:string}>} messages
 * @returns {{activeConceptId:string,nextConceptId:string,allowed:string[],forced:boolean}|null}
 */
function findProgressDirective(messages) {
  if (!Array.isArray(messages)) return null;
  for (const message of messages) {
    if (!message || typeof message.content !== "string") continue;
    if (message.content.indexOf(PROGRESS_DIRECTIVE_TAG) < 0) continue;
    const text = message.content;
    // 中文版 TURN_STATE 指令（plan R1/R2）：concept 来自信封那两字段。
    const v3Concept = (text.match(DIRECTIVE_V3_CONCEPT_RE) || [])[1] || "";
    if (v3Concept) {
      const v3Allowed = (text.match(DIRECTIVE_V3_ALLOWED_RE) || [])[1] || "";
      return {
        activeConceptId: String(v3Concept),
        nextConceptId: "",
        allowed: v3Allowed.split(/[→,，、]/).map((item) => item.trim()).filter(Boolean),
        forced: DIRECTIVE_V3_FORCED_RE.test(text)
      };
    }
    // 旧英文六字段指令（回滚路径）。
    const active = (text.match(DIRECTIVE_ACTIVE_RE) || [])[1] || "";
    const nextMatch = text.match(DIRECTIVE_NEXT_RE);
    const allowedText = (text.match(DIRECTIVE_ALLOWED_RE) || [])[1] || "";
    return {
      activeConceptId: String(active || ""),
      nextConceptId: String((nextMatch && nextMatch[1]) || ""),
      allowed: allowedText.split(",").map((item) => item.trim()).filter(Boolean),
      forced: DIRECTIVE_FORCED_RE.test(text)
    };
  }
  return null;
}

/** 一段文字里引用到的教材页码（「第 54 页」/「p.54」）。 */
function citedPages(text) {
  const out = [];
  const push = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1) return;
    const page = Math.floor(n);
    if (out.indexOf(page) < 0) out.push(page);
  };
  const raw = String(text == null ? "" : text);
  let m;
  CITED_PAGE_ZH_RE.lastIndex = 0;
  while ((m = CITED_PAGE_ZH_RE.exec(raw)) !== null) push(m[1]);
  CITED_PAGE_EN_RE.lastIndex = 0;
  while ((m = CITED_PAGE_EN_RE.exec(raw)) !== null) push(m[1]);
  return out.sort((a, b) => a - b);
}

/**
 * last 记忆回调：从历史回复里算出老师讲过哪些页。
 * @returns {{lastPage:number,highWater:number,turns:Array<{page:number,pages:number[]}>}}
 */
function historyPageMemory(messages) {
  const turns = [];
  if (!Array.isArray(messages)) return { lastPage: 0, highWater: 0, turns: [] };
  for (const message of messages) {
    if (!message || message.role !== "assistant" || typeof message.content !== "string") continue;
    const pages = citedPages(message.content);
    if (!pages.length) continue;
    turns.push({ page: pages[pages.length - 1], pages });
  }
  const recent = turns.slice(-HISTORY_TURNS);
  let highWater = 0;
  for (const turn of recent) highWater = Math.max(highWater, turn.page);
  const lastPage = turns.length ? turns[turns.length - 1].page : 0;
  return { lastPage, highWater, turns: recent };
}

/**
 * 读当前概念卡（knowledge_base/cards/<conceptId>.json）。
 * 只读一张卡，不扫全库 —— 全库有上千张卡，逐轮扫描会拖慢每一轮。
 * @returns {{conceptId:string,title:string,definition:string,question:string,pages:number[]}|null}
 */
function readCardFile(textbookDir, conceptId) {
  const id = String(conceptId == null ? "" : conceptId).trim();
  if (!textbookDir || !id) return null;
  if (!/^[A-Za-z0-9_.\-]+$/.test(id) && !/^[A-Za-z0-9_.\-\u4e00-\u9fff]+$/.test(id)) return null;
  try {
    const raw = fs.readFileSync(path.join(textbookDir, "knowledge_base", "cards", id + ".json"), "utf-8");
    const card = JSON.parse(raw);
    if (!card || typeof card !== "object") return null;
    const qa = Array.isArray(card.qa_pairs) ? card.qa_pairs : [];
    const pages = Array.isArray(card.source_pages)
      ? card.source_pages.map(Number).filter((n) => Number.isFinite(n) && n >= 1).sort((a, b) => a - b)
      : [];
    const firstQuestion = qa.length && qa[0] && typeof qa[0].q === "string" ? qa[0].q : "";
    return {
      conceptId: String(card.concept_id || id),
      title: String(card.title || ""),
      definition: String(card.definition || ""),
      question: firstQuestion,
      pages: pages
    };
  } catch (e) {
    return null;
  }
}

/**
 * 一张概念卡是否落在本轮窗口（锚点页或它的下一页）里。
 */
function cardInWindow(card, anchorPage) {
  if (!card || !card.pages.length || !anchorPage) return false;
  return card.pages[0] >= anchorPage && card.pages[0] <= anchorPage + 1;
}

/**
 * 从进度层允许的概念顺序里挑一张落在本轮窗口里的卡。
 * 进度层给的「当前概念」优先；它已经落在窗口外（过期卡）时，才用下一张候选。
 * @returns {{conceptId:string,title:string,definition:string,question:string,pages:number[]}|null}
 */
function pickConceptCard(textbookDir, directive, anchorPage) {
  if (!directive || !anchorPage) return null;
  const ids = [];
  if (directive.activeConceptId) ids.push(directive.activeConceptId);
  for (const id of directive.allowed) if (ids.indexOf(id) < 0) ids.push(id);
  for (const id of ids.slice(0, 6)) {
    const candidate = readCardFile(textbookDir, id);
    if (cardInWindow(candidate, anchorPage)) return candidate;
  }
  return null;
}

/**
 * 取这一轮的页锚点（学习者此刻在哪一页）。
 *
 * - input.anchor 显式注入优先（复现/测试用）：{page, pages} 覆盖 resolveAnchor 的结果；
 *   input.anchor === null 表示「显式没有锚点」（跳过 resolveAnchor，走保守兜底）。
 * - 否则惰性 require("./page-anchor.js")。模块不存在 / 抛错 / ok !== true ⇒ 没有锚点。
 *
 * @param {object} options buildTurn 的入参
 * @param {string} textbookDir 教材目录（与 classroom-contract.contextFor 同一套）
 * @param {string} worldDir 世界目录
 * @param {string} textbookId 教材 id
 * @returns {{ok:boolean,page:number,pages:number[],source:string,classEndPage:number|null,reason:string}|null}
 */
// 阅读快照桥接（plan R2.3 / review G3）：编译产物里的 chat route 不会给
// buildTurn 传 readingSnapshot，于是 options.readingSnapshot 永远是死分支。
// kb-progress 在每一轮结束时把本会话的权威窗口写进 global.__READING_SNAPSHOT_CACHE__，
// 下一轮同一会话从这里取回来 ⇒ 「单一页面真相」终于接上了生产端。
// 超过 30 分钟的缓存视为过期（换书、长时间离开），宁可回退到保守兜底。
function cachedReadingSnapshot(options) {
  try {
    const cache = global.__READING_SNAPSHOT_CACHE__;
    const id = options && options.conversationId ? String(options.conversationId) : "";
    if (!cache || !id || !cache[id]) return null;
    const hit = cache[id];
    if (!hit || !hit.startPage) return null;
    if (Date.now() - (hit.at || 0) > 30 * 60 * 1000) return null;
    // 2026-11-30（P3）：快照携带 lastTaughtPage（kb-progress 每轮写入），
    // 给锚点一个硬下限；老缓存没有该字段时按 0 处理（不下限，行为同旧版）。
    return {
      loadedRange: { startPage: hit.startPage, endPage: hit.endPage },
      lastTaughtPage: Number(hit.lastTaughtPage) || 0
    };
  } catch (e) {
    return null;
  }
}

function resolveTurnAnchor(options, textbookDir, worldDir, textbookId) {
  const injected = options.anchor;
  if (injected === null) return null; // 显式声明「没有锚点」
  if (injected && typeof injected === "object") {
    const page = Number(injected.page);
    if (!Number.isFinite(page) || page < 1) return null;
    return {
      ok: true,
      page: Math.floor(page),
      pages: sanitizePages(injected.pages),
      source: String(injected.source || "injected"),
      classEndPage: injected.classEndPage == null ? null : Number(injected.classEndPage),
      taughtPage: Number(injected.taughtPage) || 0,
      reason: "injected"
    };
  }
  // R2.3：一个提示词里只能有一个页真相。v2 阅读快照（.reading-state-v2）是权威，
  // 它说学习者加载了哪几页；page-anchor 只是调用方给不出快照时的兜底。以前两处
  // 各算各的 ⇒ 同一轮提示词出现两个页号（框架说必引 78、正文引 80）。
  // 编译产物里的 chat route 不会给 buildTurn 传快照（review G3），所以这里先读
  // 同一会话上一轮留下的权威窗口（kb-progress 写入 global 缓存）。
  const snapshot = options.readingSnapshot || cachedReadingSnapshot(options);
  const snapshotRange = snapshot && (snapshot.loadedRange || snapshot.readingRange);
  if (snapshotRange) {
    const start = Number(snapshotRange.startPage);
    const end = Number(snapshotRange.endPage);
    if (isFinite(start) && isFinite(end) && start >= 1 && end >= start) {
      const span = snapshotRange.pages
        ? sanitizePages(snapshotRange.pages)
        : sanitizePages([start, end]);
      return {
        ok: true,
        page: Math.floor(start),
        pages: span.length ? span : sanitizePages([start, end]),
        source: "reading-state-v2",
        classEndPage: snapshot.classEndPage == null ? null : Number(snapshot.classEndPage),
        // 2026-11-30（P3）：快照携带的已验证教到页，buildTurn 用它给锚点设硬下限。
        taughtPage: Number(snapshot.lastTaughtPage) || 0,
        reason: "reading-snapshot"
      };
    }
  }
  let anchor = null;
  try {
    anchor = require("./page-anchor.js").resolveAnchor({
      conversationId: String(options.conversationId || ""),
      profileId: options.profileId,
      worldId: options.worldId,
      textbookId: options.textbookId || textbookId,
      textbookDir: textbookDir || undefined,
      worldDir: worldDir || undefined
    });
  } catch (e) {
    anchor = null; // page-anchor 模块缺失或抛错 ⇒ 没有锚点
  }
  if (!anchor || anchor.ok === false) return null;
  const page = Number(anchor.page);
  if (!Number.isFinite(page) || page < 1) return null;
  return {
    ok: true,
    page: Math.floor(page),
    pages: sanitizePages(anchor.pages),
    source: String(anchor.source || "page-anchor"),
    classEndPage: anchor.classEndPage == null ? null : Number(anchor.classEndPage),
    taughtPage: 0, // 兜底分支没有已验证进度可凭，不下限（行为同旧版）
    reason: String(anchor.reason || "ok")
  };
}

/**
 * page-only 模式：提示词里没有"本轮可见队列"标记时的兜底。
 *
 * 现场事实（2026-11-15）：会话投影 current_reading.md 只有纯页文本（KB 卡片正文只在
 * commitAdvance 时由 route 写回），所以提示词里根本没有队列标记 —— buildTurn 早退 ⇒
 * L2 形同虚设，页面选取完全由 route 的 12000 字符切片决定（一次看到 4~5 页 ⇒ 必然快进）。
 *
 * 这里按"页锚点"裁出本轮窗口：锚点页 + 下一页；其余页正文折叠成窗口外说明。
 */
function buildPageOnlyTurn(options) {
  const promptText = String(options.promptText || "");
  const learnerText = String(options.learnerText || "");

  const context = Contract.contextFor(String(options.conversationId || ""));
  const textbookDir = String(options.textbookDir || (context && context.textbookDir) || "");
  const worldDir = String(options.worldDir || (context && context.worldDir) || "");
  const textbookId = String(options.textbookId || (context && context.textbookId) || "");

  // last 记忆回调（2026-11-15）：进度层的当前概念 + 上一轮讲到的页。
  const messages = Array.isArray(options.messages) ? options.messages : [];
  const directive = findProgressDirective(messages);
  const memory = historyPageMemory(messages);

  const anchor = resolveTurnAnchor(options, textbookDir, worldDir, textbookId);
  const jumpPage = parseJumpPage(learnerText);
  const statePage = anchor ? anchor.page : 0;
  const loadedPages = anchor ? sanitizePages(anchor.pages) : [];
  const loadedEnd = loadedPages.length ? loadedPages[loadedPages.length - 1] : 0;

  // 进度层给的「当前概念」：它落在哪一页，进度层就认为我们讲到哪一页。
  const activeCard = directive && directive.activeConceptId ? readCardFile(textbookDir, directive.activeConceptId) : null;
  const activeCardPage = activeCard && activeCard.pages.length ? activeCard.pages[0] : 0;

  // 锚点 = 学习者明确翻页 > 进度层的当前概念页 > 状态文件的已教页 > 上一轮实际讲到的页。
  // 绝不让锚点倒退（上一轮讲过的页不会退回去重讲），也不让它跑到已加载窗口之外。
  const anchorBase = Math.max(activeCardPage, statePage);
  let anchorPage = jumpPage || Math.max(anchorBase, memory.lastPage || 0);
  if (loadedEnd && anchorPage > loadedEnd) anchorPage = loadedEnd;
  // 2026-11-30（P3）：锚点硬下限 = 上一轮已验证教到页（快照桥携带，kb-progress 写入）。
  // 页记忆只许前进，不许把锚点拖回已验证进度之前 —— 现场事故（2026-11-30 回讲事故）：
  // 概念队列死锁在 p.89 的旧卡上，异常章讲完后模型服从冻结游标回讲 p.88，页记忆把
  // 锚点合法化到 88。学习者显式翻页豁免（翻页是学习者意志，永远优先）。
  let taughtFloor = 0;
  if (!jumpPage && anchor && Number(anchor.taughtPage) >= 1) {
    taughtFloor = Math.floor(Number(anchor.taughtPage));
    if (loadedEnd && taughtFloor > loadedEnd) taughtFloor = loadedEnd;
    if (anchorPage && anchorPage < taughtFloor) anchorPage = taughtFloor;
    else taughtFloor = 0; // 没有生效就不上报，避免 meta 误导排查
  }
  // 页记忆（软信号）有没有把锚点推到"权威来源"之外。
  const memoryAdvanced = !jumpPage && !!memory.lastPage && memory.lastPage > anchorBase;
  let anchorSource = jumpPage
    ? "learner-jump"
    : (activeCardPage && activeCardPage >= statePage ? "kb-concept" : (anchor ? anchor.source : ""));
  if (taughtFloor) anchorSource += "+floor";
  // 2026-11-17（WP2）：本节课结束页 = 选页硬约束的上界（下课页之后的页属于下一节课）。
  // 2026-11-17（P0-2 修法①）：下课页不再被"锚点越界"解除 —— 页记忆（软信号）把锚点
  // 推过下课页时，裁剪必须照样生效；只有学习者显式翻页、或权威进度状态本身就落在
  // 下课页之后（学习者已经换课）时，才把下课页当成过期。
  const classEndRaw = anchor && anchor.classEndPage != null ? Number(anchor.classEndPage) : 0;
  const classEndDeclared = Number.isFinite(classEndRaw) && classEndRaw >= 1 ? Math.floor(classEndRaw) : 0;
  const jumpedBeyondClassEnd = !!(jumpPage && classEndDeclared && jumpPage > classEndDeclared);
  const anchorBeyondClassEnd = !!(anchorPage && classEndDeclared && anchorPage > classEndDeclared);
  const classEnd = (jumpedBeyondClassEnd || (anchorBeyondClassEnd && !memoryAdvanced))
    ? 0
    : classEndDeclared;
  const withinClassEnd = (page) => !classEnd || page <= classEnd;
  const anchorInClass = !anchorPage ? true : withinClassEnd(anchorPage);
  // 本轮要讲哪一张概念卡：优先「当前概念」；它已经不在窗口里时，从允许的概念顺序里
  // 挑第一张落在窗口里的卡（点名概念 ⇒ 进度层的概念检查才成立 ⇒ 队列才能前进）。
  const card = pickConceptCard(textbookDir, directive, anchorPage) || (cardInWindow(activeCard, anchorPage) ? activeCard : null);
  const cardMatchesWindow = !!(card && card.pages.length);

  const promptPages = scanPages(promptText);
  const pageMap = {};
  for (const entry of promptPages) pageMap[entry.page] = entry;

  // 正文优先取提示词里的实时文本，其次回退到 blob 缓存。
  const bodyOf = (page) => {
    const live = pageMap[page];
    let body = live ? live.body : "";
    if (!body && textbookDir) body = Frame.pageText(textbookDir, page);
    return String(body || "").trim();
  };
  const hasText = (page) => !!bodyOf(page);

  const order = [];
  const pushOrder = (page) => {
    const n = Number(page);
    if (!Number.isFinite(n) || n < 1) return;
    const i = Math.floor(n);
    if (order.indexOf(i) < 0) order.push(i);
  };

  if (anchorPage) {
    // 锚点页 + 下一页；正文不在提示词也不在缓存里的页直接跳过。
    // 2026-11-17（WP2）：下一页必须落在本节课（classEndPage）之内。
    // 2026-11-17（P0-2）：锚点本身越出下课页时也不许进窗口（页记忆推进过头的情况）。
    if (anchorInClass && hasText(anchorPage)) pushOrder(anchorPage);
    if (withinClassEnd(anchorPage + 1) && hasText(anchorPage + 1)) pushOrder(anchorPage + 1);
    if (!order.length) {
      // 锚点页在提示词里没有正文（route 的切片可能没覆盖到）：
      // 优先退到锚点**之前**最近的、有正文的页 —— 绝不能退到锚点之后的页（那是快进）。
      // 也不能退到下课页之外（那是提前讲下一节课）。
      const withText = promptPages.map((entry) => entry.page).filter((page) => hasText(page));
      const below = withText.filter((page) => page <= anchorPage && withinClassEnd(page)).sort((a, b) => b - a);
      if (below.length) pushOrder(below[0]);
      else {
        const above = withText.filter((page) => withinClassEnd(page)).sort((a, b) => a - b);
        if (above.length) pushOrder(above[0]);
      }
    }
  } else {
    // 没有锚点：只取提示词里最靠前的一页（宁可慢，绝不快进）。
    for (const entry of promptPages) {
      if (hasText(entry.page)) {
        pushOrder(entry.page);
        break;
      }
    }
  }

  const pageBodies = {};
  let used = 0;
  for (const page of order) {
    const body = bodyOf(page);
    if (!body) continue;
    const room = MAX_L2_PAGE_CHARS - used;
    if (room <= 0) break;
    pageBodies[page] = body.length > room ? body.slice(0, room) : body;
    used += pageBodies[page].length;
  }
  const keptPages = Object.keys(pageBodies).map(Number).sort((a, b) => a - b);

  // —— 折叠提示词里的 L1 内容（窗口外的页正文）——
  let rewritten = promptText;
  const edits = [];
  const outNote = anchorPage ? OUT_OF_WINDOW_NOTE_ANCHORED : OUT_OF_WINDOW_NOTE;
  for (const entry of promptPages) {
    const inL2 = keptPages.indexOf(entry.page) >= 0;
    edits.push({ start: entry.start, end: entry.end, text: (inL2 ? L2_POINTER_NOTE : outNote) + "\n" });
  }
  edits.sort((a, b) => b.start - a.start);
  for (const edit of edits) {
    rewritten = rewritten.slice(0, edit.start) + edit.text + rewritten.slice(edit.end);
  }

  // —— 尾部框架块（page-only 版：没有概念卡可用，只有页锚点与原文）——
  const lines = [];
  lines.push("## 本轮教学框架（这一轮只做这一件事）");
  if (cardMatchesWindow) {
    lines.push("唯一知识点：" + (card.title || card.conceptId) + "（第 " + card.pages[0] + " 页的教材原文；只讲这一个概念）");
  } else if (keptPages.length) {
    lines.push("唯一知识点：第 " + keptPages[0] + " 页（教材原文；本轮没有可用的概念卡，只用本轮窗口里的原文讲）");
  } else {
    lines.push("唯一知识点：本轮窗口里没有教材原文（不要凭印象讲，先说明这一页暂时读不到）");
  }
  if (cardMatchesWindow) {
    const cardTitle = card.title || card.conceptId;
    const parts = ["本轮概念卡：" + card.conceptId + (card.title ? "（" + card.title + "）" : "") + "（第 " + card.pages[0] + " 页）"];
    if (card.question) {
      // 进度层的"概念检查"只认"收尾那句问句里点了这个概念的名字" ⇒ 这里把名字嵌进问句，
      // 老师照着问，检查才成立，两问上限才会触发，队列才能往前走。
      parts.push(
        "收尾时原样问这一句（句子里已经点了概念名，学员回答后这一张就算讲完）：" +
        "关于「" + cardTitle + "」，" + card.question +
        "（这句必须是本轮回复的最后一句内容，后面不要再写别的）"
      );
    }
    if (directive && directive.forced) {
      parts.push("进度层已到两问上限：先用一句话收尾当前概念，然后立刻讲下一张，不要再问同一个问题。");
    }
    lines.push(parts.join(" "));
  }
  if (anchorPage) {
    // 锚点越出下课页时（页记忆/概念页推进过头），对外报的锚点页 = 窗口实际落在的那一页。
    const effectiveAnchor = anchorInClass ? anchorPage : (keptPages[0] || classEnd || anchorPage);
    const scope = keptPages.length ? keptPages : [effectiveAnchor];
    const memoryNote = memory.lastPage
      ? (anchorInClass
        ? "（上一轮讲到了第 " + memory.lastPage + " 页" +
          (memory.lastPage !== anchorPage ? "，本轮从第 " + anchorPage + " 页继续" : "，这一页正在收尾") + "）"
        : "（上一轮讲到了第 " + memory.lastPage + " 页，但那已经超出本节课 ⇒ 本轮回到第 " + effectiveAnchor + " 页收尾）")
      : "";
    lines.push(
      "当前页锚点：第 " + effectiveAnchor + " 页" + memoryNote + "（本轮讲" + pageRangeText(scope) +
        "；讲完这一页/这一张就往下推进，不要在同一页上反复问同一件事；本轮窗口之外的页不要引用）"
    );
  } else if (keptPages.length) {
    lines.push("当前页锚点未知（本轮只讲第 " + keptPages[0] + " 页，讲完就往下推进）");
  } else {
    lines.push("当前页锚点未知（本轮不要引用任何页码、不要编页码）");
  }
  if (classEnd) {
    lines.push("本节课到第 " + classEnd + " 页为止（第 " + classEnd + " 页之后的页属于下一节课，本轮不许引用、不许提前讲）");
  }
  if (keptPages.length) {
    lines.push("必引页：第 " + keptPages.join("、") + " 页（原文在本提示词末尾的「## 本轮原文（只讲这几页）」小节里，逐字引用，不要改写、不要合并、不要编页码）");
  }
  const outPages = promptPages.map((p) => p.page).filter((p) => keptPages.indexOf(p) < 0);
  if (outPages.length) {
    lines.push("本轮窗口之外的页（不要引用、不要提前讲）：第 " + outPages.join("、") + " 页");
  }
  lines.push(
    "回答规则：先直接回答学员刚才问的问题（只能用本轮窗口里的原文）；学员问的内容若不在本轮窗口内，" +
    "就明说这一部分在后面几页（本轮看不到原文），并问学员要不要翻过去讲；不要编造原文，也不要编页码。"
  );
  lines.push(
    "输出结构（照这个顺序写，不要另起段落）：① 讲解最多 3 段，每段最多 2 句；" +
    "② 引教材给「原文一句 + 译文 + 页码」；③ 最后一句只问上面那一个问题（点名概念名，后面不要再写别的）。" +
    "纪律：只讲本轮窗口里的页；不要引用本轮窗口之外的页；讲完这一页/这一张就往下推进，不要在同一页上原地打转。"
  );

  const frameText = lines.join("\n");
  const l2Section = keptPages.length
    ? "\n\n## 本轮原文（只讲这几页）\n" +
      keptPages
        .map((page) => "### 第 " + page + " 页\n" + pageBodies[page])
        .join("\n\n")
    : "";

  return {
    promptText: rewritten,
    frameText: frameText + l2Section,
    meta: {
      reason: "page-only",
      conceptId: "",
      title: "",
      question: "",
      questionSource: "page-only",
      pages: keptPages,
      outOfWindowPages: outPages,
      l2Cards: [],
      phaseCards: 0,
      foldedPages: outPages.length,
      foldedCards: 0,
      concept: {
        id: cardMatchesWindow ? card.conceptId : "",
        title: cardMatchesWindow ? card.title : "",
        question: cardMatchesWindow ? card.question : "",
        pages: cardMatchesWindow ? card.pages.slice() : [],
        bound: cardMatchesWindow
      },
      memory: {
        lastPage: memory.lastPage || 0,
        highWater: memory.highWater || 0,
        turns: memory.turns.length
      },
      anchor: {
        ok: !!anchorPage,
        page: anchorPage,
        effectivePage: anchorPage ? (anchorInClass ? anchorPage : (keptPages[0] || classEnd || 0)) : 0,
        clippedToClassEnd: !!(anchorPage && !anchorInClass),
        pages: anchor ? sanitizePages(anchor.pages) : [],
        source: anchorSource,
        jumpPage: jumpPage || 0,
        taughtFloor: taughtFloor,
        classEndPage: anchor && anchor.classEndPage != null ? anchor.classEndPage : 0,
        allowedPages: keptPages.slice(),
        mustCite: keptPages.length ? keptPages[0] : 0,
        outOfBoundsCard: false,
        mode: anchorPage ? "anchored-page-only" : "no-anchor-page-only"
      }
    }
  };
}

/**
 * 组装这一轮的 L2 窗口 + 框架块，并把提示词里的 L1 内容（窗口外的页正文、非 L2 卡片正文）折叠掉。
 *
 * 入参额外支持（正式链路用不到，测试/复现用）：
 *   anchor: {page, pages?}  注入页锚点，覆盖 resolveAnchor 的结果；anchor === null ⇒ 强制无锚点。
 *   textbookDir / worldDir / textbookId  覆盖 classroom-contract.contextFor 的目录。
 *
 * @param {{model:string,promptText:string,learnerText:string,conversationId:string,
 *          anchor?:{page:number,pages?:number[]}|null,
 *          textbookDir?:string,worldDir?:string,textbookId?:string}} input
 * @returns {{promptText:string,frameText:string,meta:object}}
 */
function buildTurn(input) {
  const options = input || {};
  const promptText = String(options.promptText || "");
  const model = String(options.model == null ? "" : options.model).trim();
  const noop = { promptText, frameText: "", meta: { reason: "model-not-adaptive" } };
  if (!isAdaptive(model)) return noop;

  const queue = Frame.parseVisibleQueue(promptText);
  // 2026-11-15：提示词里没有"本轮可见队列"标记时不再放弃 —— 现场会话投影是纯页文本
  // （KB 卡片正文只在 commitAdvance 时写回），早退等于 L2 完全失效、页面选取全交给
  // route 的 12000 字符切片 ⇒ 一次看到 4~5 页 ⇒ 必然快进。改走 page-only 模式。
  if (!queue.length) return buildPageOnlyTurn(options);

  const positions = scanQueue(promptText);
  const byId = {};
  for (const card of queue) byId[card.conceptId] = card;

  const focus = focusPhase(promptText, positions);
  const phaseCards = focus.cards
    .map((entry) => byId[entry.hit.conceptId])
    .filter(Boolean);
  const cursor = phaseCards[0] || queue[0];
  const l2Cards = phaseCards.slice(0, MAX_L2_CARDS);

  // 检索只在本 phase 内挑题；越出 phase 退回游标卡自己的自测题。
  const learnerText = String(options.learnerText || "");
  let picked = Frame.chooseQuestion(phaseCards.length ? phaseCards : [cursor], learnerText);

  // 2026-11-17（WP1）：页记忆回调 —— 队列路径也要知道"上一轮讲到第几页"。
  // 现场事故：学习者已经被带到第 58 页，状态文件还停在第 54 页 ⇒ 老师连续五轮
  // 重复讲第 54 页（用户原话："模型被硬约束卡死推进逻辑"）。
  // 队列路径以前完全不读历史消息：既不把记忆写进框架，也不让锚点跟着记忆往前走。
  const messages = Array.isArray(options.messages) ? options.messages : [];
  const memory = historyPageMemory(messages);

  // 教材目录：与 prompt 构建器记的是同一套（classroom-contract.contextFor），
  // 这样 page-anchor 读到的进度状态与卡片元数据一定来自同一个教材。
  const context = Contract.contextFor(String(options.conversationId || ""));
  const textbookDir = String(options.textbookDir || (context && context.textbookDir) || "");
  const worldDir = String(options.worldDir || (context && context.worldDir) || "");
  const textbookId = String(options.textbookId || (context && context.textbookId) || "");
  const metaIndex = textbookDir ? Frame.cardMeta(textbookDir) : {};

  const pagesOf = (card) => {
    if (!card) return [];
    const meta = metaIndex[card.conceptId];
    const pages = meta && Array.isArray(meta.source_pages) ? meta.source_pages : [];
    return sanitizePages(pages);
  };

  /* ------------------------------------------------------------------ *
   * 1. 页锚点（学习者此刻在哪一页）
   * ------------------------------------------------------------------ */
  const anchor = resolveTurnAnchor(options, textbookDir, worldDir, textbookId);
  // 学习者明确要求翻页时，那一页就是本轮的锚点（覆盖 anchor.page）。
  const jumpPage = parseJumpPage(learnerText);
  // 明确翻页 = 重新开一扇干净的窗（跳到哪页就只讲那页和下一页），不再沿用旧跨度。
  const anchorRange = jumpPage ? [] : (anchor ? sanitizePages(anchor.pages) : []);
  let anchorPage = jumpPage || (anchor ? anchor.page : 0);
  let anchorSource = jumpPage ? "learner-jump" : (anchor ? anchor.source : "");
  // 2026-11-17（WP1）：锚点跟着页记忆往前走。
  // 规则：锚点 = max(状态页, 上一轮真正讲到的页)；不许跑出学习者已加载的窗口（loadedEnd），
  // 也不许压过学习者明确要求的翻页。锚点语义本身不变（仍然是"学习者此刻在哪一页"）。
  // memoryAdvanced = 锚点是被"页记忆"这个软信号推进的（不是进度状态给的）。
  let memoryAdvanced = false;
  if (!jumpPage && memory.lastPage > anchorPage) {
    const loadedEnd = anchorRange.length ? anchorRange[anchorRange.length - 1] : 0;
    if (!loadedEnd || memory.lastPage <= loadedEnd) {
      anchorPage = memory.lastPage;
      anchorSource = anchorSource ? anchorSource + "+memory" : "history-memory";
      memoryAdvanced = true;
    }
  }
  // 2026-11-30（P3）：锚点硬下限 = 上一轮已验证教到页（快照桥携带，kb-progress 写入
  // global.__READING_SNAPSHOT_CACHE__）。页记忆是把"模型写了什么页码"合法化的软信号，
  // 绝不许它把锚点拖回服务器已验证的进度之前 —— 现场事故（2026-11-30 回讲事故）：
  // 概念队列死锁在 p.89 的旧卡上，异常章（88–95）讲完后模型服从冻结游标回讲 p.88，
  // 页记忆随即将锚点合法化到 88。学习者显式翻页豁免（翻页是学习者意志，永远优先）。
  let taughtFloor = 0;
  if (!jumpPage && anchor && Number(anchor.taughtPage) >= 1) {
    const floorLoadedEnd = anchorRange.length ? anchorRange[anchorRange.length - 1] : 0;
    taughtFloor = Math.floor(Number(anchor.taughtPage));
    if (floorLoadedEnd && taughtFloor > floorLoadedEnd) taughtFloor = floorLoadedEnd;
    if (anchorPage && anchorPage < taughtFloor) {
      anchorPage = taughtFloor;
      anchorSource += "+floor";
    } else {
      taughtFloor = 0; // 没有生效就不上报，避免 meta 误导排查
    }
  }
  // 2026-11-30（P1）：概念游标落后锚点超过 1 页 ⇒ 游标卡是旧页卡，钉它只会把老师
  // 拽回旧页（回讲事故根因：模型服从冻结游标回讲 p.88）。本轮框架降级为按页推进：
  // 不点名概念、不嵌概念问句 ⇒ 概念检查不成立 ⇒ 队列本轮不动，由上面的硬下限保住
  // 锚点不倒退，等进度层修复工具（repair-concept-cursor）把游标追上来。
  const cursorFirstPage = pagesOf(cursor)[0] || 0;
  const laggingCard = !!(anchorPage && cursorFirstPage && cursorFirstPage < anchorPage - 1);

  /* ------------------------------------------------------------------ *
   * 2. 允许引用的页
   *    allowed  = 锚点页 ∪ 下一页 ∪ 锚点跨度（学习者已经载入过的页）
   *    forward  = 锚点页 ∪ 下一页（本轮窗口真正允许出现的页：不许快进）
   *
   *    2026-11-17（WP2）选页硬约束：本节课结束页（classEndPage）是选页上界。
   *    classEndPage > 0 时，allowed / forward / 窗口一律裁到它为止 ——
   *    下课页之后的页属于下一节课，不许选进本轮窗口，也不许引用。
   * ------------------------------------------------------------------ */
  const classEndRaw = anchor && anchor.classEndPage != null ? Number(anchor.classEndPage) : 0;
  const classEndDeclared = Number.isFinite(classEndRaw) && classEndRaw >= 1 ? Math.floor(classEndRaw) : 0;
  // 2026-11-17（P0-2 修法①）：classEndPage 不再被"锚点越界"这件事解除。
  // 旧写法 `classEndDeclared && (!anchorPage || anchorPage <= classEndDeclared) ? classEndDeclared : 0`
  // 会被 WP1 的页记忆打穿：锚点被推进到下课页之后 ⇒ classEnd 归 0 ⇒ 越界页（48/49/55/56）
  // 进入 allowed/forward，"本节课到第 N 页为止"整行从框架里消失 ⇒ 老师提前讲下一节课。
  // 现在下课页一旦声明就照常生效；只有两种情况算"过期"：
  //   ① 学习者自己显式翻页越过了下课页（= 已经自己换课）；
  //   ② 锚点本来就落在下课页之后，而且它来自权威进度状态（不是页记忆这个软信号）
  //      —— 这种情况下学习者确实已经换课，下课页是旧的；不裁剪，否则会把学习者拽回旧页。
  const jumpedBeyondClassEnd = !!(jumpPage && classEndDeclared && jumpPage > classEndDeclared);
  const anchorBeyondClassEnd = !!(anchorPage && classEndDeclared && anchorPage > classEndDeclared);
  const classEnd = (jumpedBeyondClassEnd || (anchorBeyondClassEnd && !memoryAdvanced))
    ? 0
    : classEndDeclared;
  const withinClassEnd = (page) => !classEnd || page <= classEnd;
  // 锚点是否还落在本节课里（页记忆把锚点推过下课页时为 false）。
  const anchorInClass = !anchorPage ? true : withinClassEnd(anchorPage);
  const allowed = [];
  const allowedSet = {};
  const addAllowed = (page) => {
    const n = Number(page);
    if (!Number.isFinite(n) || n < 1) return;
    const i = Math.floor(n);
    if (!withinClassEnd(i)) return; // 越出本节课的页一律不进允许范围（锚点页也不例外）
    if (allowedSet[i]) return;
    allowedSet[i] = true;
    allowed.push(i);
  };
  const forward = {};
  if (anchorPage) {
    // 锚点越出下课页（页记忆推进过头）时：锚点本身也不许进允许范围，
    // 窗口退回本节课内最近的、有正文的页（见下面的 windowFallback）。
    addAllowed(anchorPage);
    if (withinClassEnd(anchorPage + 1)) addAllowed(anchorPage + 1);
    if (withinClassEnd(anchorPage)) {
      forward[anchorPage] = true;
      if (withinClassEnd(anchorPage + 1)) forward[anchorPage + 1] = true;
    }
    for (const page of anchorRange) addAllowed(page);
  }

  /* ------------------------------------------------------------------ *
   * 3. 挑题：越界就退回游标卡自测题
   * ------------------------------------------------------------------ */
  let taughtCard = picked ? picked.card : cursor;
  let questionSource = picked ? picked.source : "none";
  let outOfBoundsCard = false;
  if (anchorPage && picked && picked.card) {
    const cardPages = pagesOf(picked.card);
    const inWindow = cardPages.some((page) => forward[page]);
    const inAllowed = cardPages.some((page) => allowedSet[page]);
    if (!inWindow && !inAllowed) {
      // 这张卡只存在于学习者够不着的地方（锚点页之后 / 跨度之外）⇒ 不用它：
      // 退回游标卡，问题也从游标卡自己的自测题里出（越界则退回游标卡自测题）。
      outOfBoundsCard = true;
      taughtCard = cursor;
      picked = Frame.chooseQuestion([cursor], learnerText);
      questionSource = picked
        ? (picked.source === "retrieval" ? "cursor-retrieval" : "cursor-fallback")
        : "none";
    }
  }

  /* ------------------------------------------------------------------ *
   * 4. 正文来源 + 窗口页
   * ------------------------------------------------------------------ */
  const promptPages = scanPages(promptText);
  const pageMap = {};
  for (const entry of promptPages) pageMap[entry.page] = entry;

  // 正文优先取提示词里的实时文本，其次回退到 blob 缓存。
  const bodyOf = (page) => {
    const live = pageMap[page];
    let body = live ? live.body : "";
    if (!body && textbookDir) body = Frame.pageText(textbookDir, page);
    return String(body || "").trim();
  };
  const hasText = (page) => !!bodyOf(page);

  const order = [];
  const pushOrder = (page) => {
    const n = Number(page);
    if (!Number.isFinite(n) || n < 1) return;
    const i = Math.floor(n);
    if (order.indexOf(i) < 0) order.push(i);
  };

  let mustCite = 0;
  let windowFallback = 0;
  if (anchorPage) {
    // ——— 有锚点：窗口 = 锚点页 + 下一页（最多两页）————
    // 2026-11-17（WP2）：窗口长度只跟随教学进度 —— 锚点页 + 下一页。
    // 以前这里是"退到允许范围里最近的、有正文的页"，KB 缓冲跨度一大就把窗口往后拉
    // ⇒ 窗口末页领先锚点好几页（2026-11-16 现场观感）。现在先用锚点页，其次下一页；
    // 下一页还必须落在本节课（classEndPage）之内。
    const nextPage = withinClassEnd(anchorPage + 1) ? anchorPage + 1 : 0;
    // 锚点页没有可抽取的正文时，退到允许范围里最近的、有正文的页（同距离优先向前）。
    const nearestAllowedWithText = (from) => {
      const others = allowed
        .filter((page) => page !== from)
        .sort((a, b) => {
          const da = Math.abs(a - from);
          const db = Math.abs(b - from);
          if (da !== db) return da - db;
          return b - a; // 同距离优先向前（下一页优先于上一页）
        });
      for (const page of others) if (hasText(page)) return page;
      return 0;
    };
    let first = 0;
    if (anchorInClass && hasText(anchorPage)) first = anchorPage;
    else if (nextPage && hasText(nextPage)) first = nextPage;
    if (!first) {
      // 锚点附近都没有正文（或者锚点被页记忆推到了下课页之外）：
      // 仍不越出允许范围与本节课，退到最近的有正文的页。
      first = nearestAllowedWithText(anchorPage);
      windowFallback = first;
    }
    if (first) pushOrder(first);
    if (!windowFallback && nextPage && nextPage !== first && hasText(nextPage)) pushOrder(nextPage);
    // 必引页：锚点页最安全；这张卡自己的首页正好落在窗口内时才用它（永远不超过 anchorPage+1）。
    const taughtFirst = pagesOf(taughtCard)[0] || 0;
    mustCite = taughtFirst && forward[taughtFirst]
      ? taughtFirst
      : (anchorInClass ? anchorPage : (first || 0));
  } else {
    // ——— 无锚点（保守兜底）：必引页 + 最多一个相邻页，页码保持连续 ————
    // 学习者位置未知时不敢多讲：只讲必引页和它旁边的一页，绝不跨两页。
    const taughtFirst = pagesOf(taughtCard)[0] || 0;
    mustCite = taughtFirst;
    if (mustCite) {
      const first = hasText(mustCite)
        ? mustCite
        : (hasText(mustCite + 1) ? mustCite + 1 : (hasText(mustCite - 1) ? mustCite - 1 : 0));
      if (first) pushOrder(first);
      const neighbour = hasText(mustCite + 1) ? mustCite + 1 : (hasText(mustCite - 1) ? mustCite - 1 : 0);
      if (neighbour && neighbour !== first) pushOrder(neighbour);
    }
  }

  if (!order.length) {
    // 没有知识库元数据（页模式 / 还没建卡）且没有锚点：退化为提示词里最靠前的几页。
    // 2026-11-17（WP2）：这个兜底也不许越出本节课（classEndPage）。
    for (const entry of promptPages) {
      if (order.length >= MAX_L2_PAGES) break;
      if (!withinClassEnd(entry.page)) continue;
      pushOrder(entry.page);
    }
  }

  const pageBodies = {};
  let used = 0;
  for (const page of order) {
    const body = bodyOf(page);
    if (!body) continue;
    const room = MAX_L2_PAGE_CHARS - used;
    if (room <= 0) break;
    pageBodies[page] = body.length > room ? body.slice(0, room) : body;
    used += pageBodies[page].length;
  }
  const keptPages = Object.keys(pageBodies).map(Number).sort((a, b) => a - b);

  // —— 折叠提示词里的 L1 内容 ——
  let rewritten = promptText;
  const edits = [];
  const outNote = anchorPage ? OUT_OF_WINDOW_NOTE_ANCHORED : OUT_OF_WINDOW_NOTE;
  for (const entry of promptPages) {
    const inL2 = keptPages.indexOf(entry.page) >= 0;
    edits.push({ start: entry.start, end: entry.end, text: (inL2 ? L2_POINTER_NOTE : outNote) + "\n" });
  }
  const l2Ids = l2Cards.map((c) => c.conceptId);
  for (const entry of positions) {
    if (l2Ids.indexOf(entry.hit.conceptId) >= 0) continue;
    edits.push({ start: entry.start, end: entry.end, text: entry.title ? "#### " + entry.title + "\n" + entry.markerText : "" });
  }
  edits.sort((a, b) => b.start - a.start);
  for (const edit of edits) {
    rewritten = rewritten.slice(0, edit.start) + edit.text + rewritten.slice(edit.end);
  }

  // —— 尾部框架块（不再重复页正文，只给指针与纪律）——
  const lines = [];
  lines.push("## 本轮教学框架（这一轮只做这一件事）");
  const conceptTitle = cursor.title || cursor.conceptId || "";
  if (laggingCard) {
    // P1 降级：唯一知识点是"页"而不是"卡"，并明说不要回头讲旧卡。
    lines.push(
      "唯一知识点：第 " + anchorPage + " 页（概念队列落后于页码：当前概念卡「" + conceptTitle +
      "」在第 " + cursorFirstPage + " 页，锚点在第 " + anchorPage + " 页；本轮只按页推进，" +
      "不点名概念、不做概念检查，不要回头讲概念队列里的旧卡）"
    );
  } else {
    lines.push("唯一知识点：" + (cursor.title || cursor.conceptId) + "（concept_id: " + cursor.conceptId + "）");
  }
  if (!laggingCard && picked && picked.question) {
    lines.push("本轮那一个问题：" + picked.question);
    lines.push("完成判据：学员能用自己的话答出上面的问题；答对就立刻推进，不要再追问同一知识点。");
    // 进度层的"概念检查"只认"收尾那句问句里点了这个概念的名字" ⇒ 把概念名嵌进问句，
    // 老师照着问，检查才成立，两问上限才会触发，队列才能往前走（队列路径以前从不点名，
    // 概念检查永远不成立 ⇒ 队列冻住 ⇒ 锚点冻住）。
    if (conceptTitle) {
      lines.push(
        "收尾时原样问这一句（句子里已经点了概念名，学员回答后这一张就算讲完）：" +
        "关于「" + conceptTitle + "」，" + picked.question +
        "（这句必须是本轮回复的最后一句内容，后面不要再写别的）"
      );
    }
  }
  if (anchorPage) {
    // 锚点越出下课页时（页记忆推进过头），对外报的锚点页 = 窗口实际落在的那一页，
    // 免得框架里出现"锚点 55 页、只讲第 47 页"这种自相矛盾的说法。
    const effectiveAnchor = anchorInClass ? anchorPage : (keptPages[0] || classEnd || anchorPage);
    const scope = keptPages.length ? keptPages : [effectiveAnchor];
    const memoryNote = memory.lastPage
      ? (anchorInClass
        ? "（上一轮讲到了第 " + memory.lastPage + " 页" +
          (memory.lastPage !== anchorPage ? "，本轮从第 " + anchorPage + " 页继续" : "，这一页正在收尾") + "）"
        : "（上一轮讲到了第 " + memory.lastPage + " 页，但那已经超出本节课 ⇒ 本轮回到第 " + effectiveAnchor + " 页收尾）")
      : "";
    lines.push(
      "当前页锚点：第 " + effectiveAnchor + " 页" + memoryNote + "（本轮讲" + pageRangeText(scope) +
        "；讲完这一页/这一张就往下推进，不要在同一页上反复问同一件事；本轮窗口之外的页不要引用）"
    );
  } else if (keptPages.length === 2 && keptPages[1] === keptPages[0] + 1) {
    lines.push("当前页锚点未知（本轮只讲第 " + keptPages[0] + " 页及其后一页，讲完就往下推进）");
  } else if (keptPages.length) {
    lines.push("当前页锚点未知（本轮只讲" + pageRangeText(keptPages) + "，讲完就往下推进）");
  } else {
    lines.push("当前页锚点未知（本轮不要引用任何页码、不要编页码）");
  }
  if (classEnd) {
    // 选页硬约束写进提示词（不只写在代码里）：下课页之后的页属于下一节课。
    lines.push("本节课到第 " + classEnd + " 页为止（第 " + classEnd + " 页之后的页属于下一节课，本轮不许引用、不许提前讲）");
  }
  if (keptPages.length) {
    lines.push("必引页：第 " + keptPages.join("、") + " 页（原文在本提示词末尾的「## 本轮原文（只讲这几页）」小节里，逐字引用，不要改写、不要合并、不要编页码）");
  }
  const outPages = promptPages.map((p) => p.page).filter((p) => keptPages.indexOf(p) < 0);
  if (outPages.length) {
    lines.push("本轮窗口之外的页（不要引用、不要提前讲）：第 " + outPages.join("、") + " 页");
  }
  if (!laggingCard && cursor.keyPoints && cursor.keyPoints.length) {
    lines.push("本卡要点：");
    for (const point of cursor.keyPoints) lines.push("- " + point);
  }
  if (!laggingCard && cursor.examples && cursor.examples.length) {
    lines.push("本卡示例（教材已核实）：" + clip(cursor.examples[0], 600));
  }
  if (laggingCard) {
    // P1 降级：收尾问句只问本页内容（不点名旧概念），纪律改成"只讲本轮窗口里的页"。
    lines.push(
      "输出结构（照这个顺序写，不要另起段落）：① 讲解最多 3 段，每段最多 2 句；" +
      "② 引教材只用一种形状，两行相邻：第一行 原文（第 N 页）：\"逐字原文\"，第二行 译文：中文（页码只写在第一行）；" +
      "③ 最后一句只问一个关于本页内容的问题（后面不要再写别的）。" +
      "纪律：只讲本轮窗口里的页，讲完这一页就往下推进，不要回头讲概念队列里的旧卡；" +
      "学员若问了别的，先一句话作答再回到本页；不要引用本轮窗口之外的页" +
      (anchorPage ? "，也不要引用锚点之后的页（锚点见上）" : "") + "；" +
      "隐藏注释（<!-- … -->）不进入可见文本，在最后一句之后追加它不算「后面再写别的」。"
    );
  } else {
    lines.push(
      "输出结构（照这个顺序写，不要另起段落）：① 讲解最多 3 段，每段最多 2 句；" +
      "② 引教材只用一种形状，两行相邻：第一行 原文（第 N 页）：\"逐字原文\"，第二行 译文：中文（页码只写在第一行）；" +
      "③ 最后一句只问上面那一个问题（点名概念名，后面不要再写别的）。" +
      "纪律：只讲上面这一个知识点，只问上面这一个问题；学员若问了别的，先一句话作答再回到上面的问题；" +
      "不要引用本轮窗口之外的页" +
      (anchorPage ? "，也不要引用锚点之后的页（锚点见上）" : "") + "；" +
      "隐藏注释（<!-- … -->）不进入可见文本，在最后一句之后追加它不算「后面再写别的」。"
    );
  }

  const frameText = lines.join("\n");
  const l2Section = keptPages.length
    ? "\n\n## 本轮原文（只讲这几页）\n" +
      keptPages
        .map((page) => "### 第 " + page + " 页\n" + pageBodies[page])
        .join("\n\n")
    : "";

  return {
    promptText: rewritten,
    frameText: frameText + l2Section,
    meta: {
      conceptId: cursor.conceptId,
      title: cursor.title,
      question: picked ? picked.question : "",
      questionSource: questionSource,
      pages: keptPages,
      outOfWindowPages: outPages,
      l2Cards: l2Ids,
      phaseCards: phaseCards.length,
      foldedPages: outPages.length,
      foldedCards: positions.length - l2Ids.length,
      memory: {
        lastPage: memory.lastPage || 0,
        highWater: memory.highWater || 0,
        turns: memory.turns.length
      },
      anchor: {
        ok: !!anchorPage,
        page: anchorPage,
        effectivePage: anchorPage ? (anchorInClass ? anchorPage : (keptPages[0] || classEnd || 0)) : 0,
        clippedToClassEnd: !!(anchorPage && !anchorInClass),
        pages: anchorRange,
        source: anchorSource,
        jumpPage: jumpPage || 0,
        taughtFloor: taughtFloor,
        laggingCard: laggingCard,
        classEndPage: anchor && anchor.classEndPage != null ? anchor.classEndPage : 0,
        allowedPages: allowed.slice().sort((a, b) => a - b),
        mustCite: mustCite,
        outOfBoundsCard: outOfBoundsCard,
        windowFallback: windowFallback,
        mode: anchorPage ? "anchored" : (mustCite ? "no-anchor" : "no-anchor-fallback")
      }
    }
  };
}

module.exports = {
  ADAPTIVE_MODELS,
  isAdaptive,
  buildTurn,
  buildPageOnlyTurn,
  scanQueue,
  scanPages,
  focusPhase,
  parseJumpPage,
  sanitizePages,
  pageRangeText,
  findProgressDirective,
  citedPages,
  historyPageMemory,
  readCardFile,
  lastUserText: Frame.lastUserText
};
