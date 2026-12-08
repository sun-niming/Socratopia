"use strict";

/**
 * WindowPolicy —— 教学窗口常量的唯一出处。
 *
 * 2026-11-21（架构师《L1L2结构化导读-勘误与迭代方案》R2.2）：
 * 同一批数字以前散在三个文件里各写各的 env 兜底 —— server.js 的 visibleQueueSize=6、
 * l2-window 的 MAX_L2_CARDS=3、kb-progress 的可见队列硬上限 3，而契约文本写的是
 * "1-3 张紧密相关卡片"。提示词说一套、代码做一套，模型两边都得听 ⇒ 契约失效。
 *
 * 这里把四个数字收成一处：
 *   VISIBLE_QUEUE   = 6   L2 窗口里"给模型看见"的卡片数（看见 ≠ 允许讲解）
 *   TEACHABLE_CARDS = 2   允许讲解的紧邻卡数（当前卡 + 最多 2 张紧邻卡）
 *   WINDOW_CARDS    = 3   一轮窗口的卡片总数（= 当前卡 + TEACHABLE_CARDS）
 *   L1_CARDS        = VISIBLE_QUEUE * 3   L1 缓冲（UI 立刻能读到的卡片量）
 *
 * env 覆盖保持原样（运维手册里的旋钮不能断）：
 *   SOCRATOPIA_KB_VISIBLE_QUEUE  可见队列张数
 *   SOCRATOPIA_KB_L1_CARDS       L1 缓冲张数
 *   SOCRATOPIA_KB_WINDOW_CARDS   一轮窗口卡片总数（新增）
 *   SOCRATOPIA_KB_TEACHABLE_CARDS 可讲的紧邻卡数（新增）
 */

var VISIBLE_QUEUE = 6;
var TEACHABLE_CARDS = 2;
var WINDOW_CARDS = 3;
var L1_CARDS = VISIBLE_QUEUE * 3;

function positiveInt(value, fallback) {
  var n = Number(value);
  if (!isFinite(n)) return fallback;
  n = Math.floor(n);
  return n >= 1 ? n : fallback;
}

/**
 * 解析成"本进程生效"的窗口配置。
 * @param {object} [env] 默认为 process.env
 * @returns {{visibleQueue:number,teachableCards:number,windowCards:number,l1Cards:number}}
 */
function resolve(env) {
  var source = env || process.env || {};
  var visibleQueue = positiveInt(source.SOCRATOPIA_KB_VISIBLE_QUEUE, VISIBLE_QUEUE);
  var windowCards = positiveInt(source.SOCRATOPIA_KB_WINDOW_CARDS, WINDOW_CARDS);
  var teachableCards = positiveInt(source.SOCRATOPIA_KB_TEACHABLE_CARDS, TEACHABLE_CARDS);
  // 「可讲卡数」不能超过窗口容量减一（当前卡永远占一位）。
  if (teachableCards > windowCards - 1) teachableCards = Math.max(1, windowCards - 1);
  var l1Cards = positiveInt(source.SOCRATOPIA_KB_L1_CARDS, visibleQueue * 3);
  if (l1Cards < visibleQueue) l1Cards = visibleQueue;
  return {
    visibleQueue: visibleQueue,
    teachableCards: teachableCards,
    windowCards: windowCards,
    l1Cards: l1Cards
  };
}

/**
 * 校验一份窗口配置自洽，并给出派生的"可讲卡数"。
 * @param {{visibleQueue?:number,windowCards?:number,cards?:number,l1Cards?:number}} [cfg]
 * @returns {{visibleQueue:number,teachable:number,teachableCards:number,windowCards:number,l1Cards:number,issues:string[],ok:boolean}}
 */
function validate(cfg) {
  cfg = cfg || {};
  var visibleQueue = positiveInt(cfg.visibleQueue, VISIBLE_QUEUE);
  var windowCards = positiveInt(cfg.windowCards, WINDOW_CARDS);
  var cards = positiveInt(cfg.cards, windowCards);
  var l1Cards = positiveInt(cfg.l1Cards, visibleQueue * 3);
  var issues = [];
  if (cards < 2) issues.push("window_below_two_cards");
  if (windowCards > visibleQueue) issues.push("window_exceeds_visible_queue");
  if (l1Cards < visibleQueue) issues.push("l1_below_visible_queue");
  return {
    visibleQueue: visibleQueue,
    teachable: Math.max(1, cards - 1),
    teachableCards: Math.max(1, cards - 1),
    windowCards: windowCards,
    l1Cards: l1Cards,
    issues: issues,
    ok: issues.length === 0
  };
}

module.exports = {
  VISIBLE_QUEUE: VISIBLE_QUEUE,
  TEACHABLE_CARDS: TEACHABLE_CARDS,
  WINDOW_CARDS: WINDOW_CARDS,
  L1_CARDS: L1_CARDS,
  resolve: resolve,
  validate: validate
};
