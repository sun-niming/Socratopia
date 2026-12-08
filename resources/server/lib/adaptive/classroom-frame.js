"use strict";

/**
 * classroom-frame.js — 课堂「本轮框架」（SAG 骨架层）。
 *
 * 职责：把「这一轮该干什么」从软约束变成硬结构，交给模型一句话回答的问题。
 *
 * 设计依据（审计报告 §14/§16/§17/§18）：
 *   - 现场课堂的失败不是「模型不知道」，而是「这一轮到底该讲哪一页、问哪一个问题」没人钉死：
 *     于是出现一轮两问、跨讲 p.36-38、原文/译文缺失、公式露源码。
 *   - 概念卡里已经有自测题（qa_pairs）和 source_pages，教学地图已经给出队列顺序；
 *     我们只需要把它们「取出来、钉住、连同那一页的原文一起放进提示词」。
 *
 * 取问题的优先级（用户 2026-11-13 拍板：「前者兜底，后者优先」）：
 *   1) 优先：用学习者这句话去检索可见队列卡片里的自测题，选最贴题的那一道（questionSource = "retrieval"）。
 *   2) 兜底：学习者这句话与任何自测题都对不上时，用队列起点卡片的第一道自测题（questionSource = "fallback"）。
 *
 * 模型闸门：只对 adaptive 家族（/^minimax-m3/i）生效；其它模型拿到空块 ⇒ 提示词字节不变（DeepSeek 链路零影响）。
 */

const fs = require("fs");
const path = require("path");
const Retrieval = require("./local-retrieval.js");
const Contract = require("./classroom-contract.js");

const ADAPTIVE_MODELS = /^minimax-m3/i;
const MAX_QUESTION_CHARS = 160;
const MAX_PAGE_CHARS = 4000;
const MAX_KEY_POINTS = 3;
const MAX_EXAMPLE_CHARS = 600;
const PAGE_CACHE_TTL_MS = 30 * 1000;
const META_CACHE_TTL_MS = 60 * 1000;
const MATCH_MIN_RATIO = 0.12;
const MATCH_MIN_HITS = 2;

function modelName(model) {
  return String(model == null ? "" : model).trim();
}

function isAdaptive(model) {
  return ADAPTIVE_MODELS.test(modelName(model));
}

function clip(text, max) {
  const str = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  return str.length > max ? str.slice(0, max) + "…" : str;
}

/**
 * 从渲染后的提示词里解析「本轮可见队列」的卡片（renderCards 的输出格式）。
 * @param {string} promptText
 * @returns {Array<{title:string,conceptId:string,queueIndex:number,queueTotal:number,definition:string,keyPoints:string[],examples:string[],qaPairs:Array<{q:string,a:string}>}>}
 */
function parseVisibleQueue(promptText) {
  const text = String(promptText == null ? "" : promptText);
  const marker = /\*\[本轮可见队列\s+(\d+)\/(\d+)\s*·\s*concept_id:\s*([^\]\s]+)\]/g;
  const hits = [];
  let m;
  while ((m = marker.exec(text)) !== null) {
    hits.push({
      index: m.index,
      queueIndex: Number(m[1]) || 0,
      queueTotal: Number(m[2]) || 0,
      conceptId: String(m[3] || "")
    });
  }
  if (!hits.length) return [];
  const cards = [];
  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    const head = text.lastIndexOf("\n#### ", hit.index);
    const title = head >= 0
      ? text.slice(head + 6, hit.index).replace(/\s+$/, "")
      : "";
    const blockEnd = i + 1 < hits.length
      ? hits[i + 1].index
      : text.length;
    let block = text.slice(hit.index, blockEnd);
    const stop = block.search(/\n###\s|\n<TEACHING_DIRECTIVE|\n##\s/);
    if (stop > 0) block = block.slice(0, stop);
    const qaStart = block.indexOf("自测:");
    const qaBlock = qaStart >= 0 ? block.slice(qaStart + 3) : "";
    const qaPairs = [];
    if (qaBlock) {
      const chunks = qaBlock.split(/\nQ:\s*/).filter(Boolean);
      for (const chunk of chunks) {
        const qa = chunk.split(/\nA:\s*/);
        const q = clip(qa[0], MAX_QUESTION_CHARS);
        const a = clip(qa[1] || "", MAX_QUESTION_CHARS * 2);
        if (q) qaPairs.push({ q, a });
      }
    }
    const definition = clip(
      (block.split(/\n要点:/)[0] || "").replace(/^\*\[本轮可见队列[^\]]*\]\s*/, "").trim(),
      MAX_QUESTION_CHARS * 2
    );
    const keyPoints = ((block.split(/\n要点:/)[1] || "").split(/\n示例:/)[0] || "")
      .split("\n")
      .map((line) => line.replace(/^-\s*/, "").trim())
      .filter(Boolean)
      .slice(0, MAX_KEY_POINTS);
    const examples = ((block.split(/\n示例:/)[1] || "").split(/\n常见误区:/)[0] || "")
      .split("\n")
      .map((line) => line.replace(/^-\s*/, "").trim())
      .filter(Boolean);
    cards.push({
      title,
      conceptId: hit.conceptId,
      queueIndex: hit.queueIndex,
      queueTotal: hit.queueTotal,
      definition,
      keyPoints,
      examples,
      qaPairs
    });
  }
  cards.sort((a, b) => a.queueIndex - b.queueIndex);
  return cards;
}

/**
 * 选这一轮的问题：优先用学习者这句话检索可见卡片的自测题；兜底用队列起点卡片的第一道自测题。
 * @param {Array} queue
 * @param {string} learnerText
 * @returns {{question:string,answer:string,card:object,source:string,score:number}}
 */
function chooseQuestion(queue, learnerText) {
  const cards = Array.isArray(queue) ? queue : [];
  if (!cards.length) return null;
  const queryTokens = Retrieval.tokenize(learnerText);
  let best = null;
  for (const card of cards) {
    for (const pair of card.qaPairs) {
      const targetTokens = Retrieval.tokenize(pair.q + " " + card.title);
      const { ratio, hits } = Retrieval.overlapScore(queryTokens, targetTokens);
      const score = ratio + Math.min(hits, 8) * 0.01;
      if (!best || score > best.score) {
        best = { question: pair.q, answer: pair.a, card, source: "retrieval", score, ratio, hits };
      }
    }
  }
  if (best) {
    // 判定门槛：命中 2 个以上 token 且覆盖率达到 12%（或命中 ≥3，或单个 token 覆盖率过半）。
    // 单字偶然重合（例如「完」同时出现在「完全」和「完成条件」里）不得触发检索优先。
    const strongEnough =
      (best.hits >= MATCH_MIN_HITS && best.ratio >= MATCH_MIN_RATIO) ||
      best.hits >= 3 ||
      (best.hits >= 1 && best.ratio >= 0.5);
    if (strongEnough) return best;
  }
  const head = cards[0];
  const fallback = head.qaPairs && head.qaPairs.length ? head.qaPairs[0] : null;
  if (!fallback) return null;
  return {
    question: fallback.q,
    answer: fallback.a,
    card: head,
    source: "fallback",
    score: best ? best.score : 0,
    ratio: best ? best.ratio : 0,
    hits: best ? best.hits : 0
  };
}

/* ------------------------------------------------------------------ *
 * 卡片元数据（source_pages）与页面原文
 * ------------------------------------------------------------------ */

const metaCache = new Map();
const pageCache = new Map();

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8").replace(/^﻿/, ""));
  } catch (e) {
    return null;
  }
}

function cardMeta(textbookDir) {
  if (!textbookDir) return {};
  const now = Date.now();
  const hit = metaCache.get(textbookDir);
  if (hit && now - hit.at < META_CACHE_TTL_MS) return hit.meta;
  const index = readJsonSafe(path.join(textbookDir, "knowledge_base", "index.json"));
  const meta = {};
  if (index && Array.isArray(index.cards)) {
    for (const card of index.cards) {
      if (card && card.concept_id) meta[card.concept_id] = card;
    }
  }
  metaCache.set(textbookDir, { at: now, meta });
  return meta;
}

function blobSignature(blobDir) {
  let names;
  try {
    names = fs.readdirSync(blobDir).filter((n) => n.endsWith(".bin")).sort();
  } catch (e) {
    return "";
  }
  const parts = [];
  for (const name of names) {
    try {
      const stat = fs.statSync(path.join(blobDir, name));
      parts.push(name + ":" + stat.size + ":" + Math.floor(stat.mtimeMs));
    } catch (e) {
      parts.push(name + ":?");
    }
  }
  return parts.join("|");
}

/**
 * 从教材 blob 缓存里取某一页的正文（blob 格式： `--- 第 N 页 ---\n<正文>`）。
 * @returns {string}
 */
function pageText(textbookDir, pageNo) {
  if (!textbookDir || !pageNo) return "";
  const blobDir = path.join(textbookDir, ".reading-state-v2", "blobs");
  const now = Date.now();
  const key = textbookDir + "|" + blobDir;
  const cached = pageCache.get(key);
  let pages = cached && now - cached.at < PAGE_CACHE_TTL_MS ? cached.pages : null;
  if (!pages) {
    pages = new Map();
    const signature = blobSignature(blobDir);
    if (signature) {
      let names = [];
      try {
        names = fs.readdirSync(blobDir).filter((n) => n.endsWith(".bin"));
      } catch (e) {
        names = [];
      }
      for (const name of names) {
        let raw = "";
        try {
          raw = fs.readFileSync(path.join(blobDir, name), "utf-8");
        } catch (e) {
          continue;
        }
        const re = /--- 第 (\d+) 页 ---\r?\n([\s\S]*?)(?=\r?\n--- 第 \d+ 页 ---|\s*$)/g;
        let m;
        while ((m = re.exec(raw)) !== null) {
          pages.set(Number(m[1]), m[2]);
        }
      }
    }
    pageCache.set(key, { at: now, pages, signature: blobSignature(blobDir) });
  }
  const text = pages.get(Number(pageNo));
  return text ? String(text).trim() : "";
}

/**
 * 取消息数组里最后一条 user 消息的纯文本。
 */
function lastUserText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (!message || message.role !== "user") continue;
    const content = message.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      let text = "";
      for (const part of content) {
        if (!part) continue;
        if (typeof part === "string") text += part;
        else if (part && typeof part.text === "string") text += part.text;
      }
      return text;
    }
    return "";
  }
  return "";
}

/**
 * 组装这一轮的框架块。
 * @param {{model:string,promptText:string,learnerText:string,conversationId:string}} input
 * @returns {{text:string,meta:object}}
 */
function frameBlock(input) {
  const options = input || {};
  const model = modelName(options.model);
  const empty = { text: "", meta: { reason: "model-not-adaptive" } };
  if (!isAdaptive(model)) return empty;

  const promptText = String(options.promptText || "");
  const queue = parseVisibleQueue(promptText);
  if (!queue.length) return { text: "", meta: { reason: "no-visible-queue" } };

  const learnerText = String(options.learnerText || "");
  const picked = chooseQuestion(queue, learnerText);
  if (!picked) return { text: "", meta: { reason: "no-question" } };

  const card = picked.card;
  const context = Contract.contextFor(String(options.conversationId || ""));
  const textbookDir = context && context.textbookDir ? context.textbookDir : "";
  const meta = textbookDir ? cardMeta(textbookDir)[card.conceptId] : null;
  const pages = meta && Array.isArray(meta.source_pages) ? meta.source_pages.filter((n) => Number.isFinite(n)) : [];

  const lines = [];
  lines.push("## 本轮教学框架（这一轮只做这一件事）");
  lines.push("唯一知识点：" + (card.title || card.conceptId) + "（concept_id: " + card.conceptId + "）");
  lines.push("本轮那一个问题：" + picked.question);
  lines.push("完成判据：学员能用自己的话答出上面的问题；答对就立刻推进，不要再追问同一知识点。");
  if (pages.length) {
    lines.push("必引页：第 " + pages.slice(0, 2).join("、") + " 页（原文已附在下方，逐字引用，不要改写、不要合并、不要编页码）");
  }
  if (card.keyPoints && card.keyPoints.length) {
    lines.push("本卡要点：");
    for (const point of card.keyPoints) lines.push("- " + point);
  }
  if (card.examples && card.examples.length) {
    lines.push("本卡示例（教材已核实）：" + clip(card.examples[0], MAX_EXAMPLE_CHARS));
  }
  lines.push("纪律：只讲上面这一个知识点，只问上面这一个问题；学员若问了别的，先一句话作答再回到上面的问题；引教材必须给「原文一句 + 译文 + 页码」。");

  let text = lines.join("\n");
  if (textbookDir && pages.length) {
    const pageNo = pages[0];
    const body = pageText(textbookDir, pageNo);
    if (body) {
      text += "\n\n### 必引页原文（第 " + pageNo + " 页）\n" + body.slice(0, MAX_PAGE_CHARS);
    }
  }

  return {
    text,
    meta: {
      conceptId: card.conceptId,
      title: card.title,
      question: picked.question,
      questionSource: picked.source,
      score: picked.score,
      pages,
      queueSize: queue.length
    }
  };
}

module.exports = {
  ADAPTIVE_MODELS,
  isAdaptive,
  modelName,
  parseVisibleQueue,
  chooseQuestion,
  cardMeta,
  pageText,
  lastUserText,
  frameBlock
};
