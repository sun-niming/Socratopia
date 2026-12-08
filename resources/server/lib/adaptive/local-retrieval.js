"use strict";

/**
 * local-retrieval.js — 零依赖的本地检索核心（分词 + BM25）。
 *
 * 为什么自己写而不是用向量库：
 *   - 本仓库随包发布的 onnx 模型只有 RapidOCR，没有 embedding；加一个依赖就要重生成
 *     resources/server/release-runtime-manifest.json 并回填 main.js:35347 的 RUNTIME_MANIFEST_SHA256。
 *   - 实测（审计报告 §18）：以中文概念卡为语料，词法检索 recall@10 = 60.4%（±1 页 72.9%），
 *     而直接检索英文原页只有 10.4%。所以索引对象是「卡」，不是「页」。
 *
 * 分词：拉丁词 + 中文单字 + 中文二元组（bigram）。中文不需要词典即可拿到可用的字面召回。
 */

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "is", "are", "was", "were", "be", "been",
  "it", "its", "this", "that", "these", "those", "for", "on", "with", "as", "at", "by", "from",
  "we", "you", "they", "he", "she", "i", "not", "no", "do", "does", "did", "can", "will",
  "的", "了", "和", "是", "在", "我", "有", "就", "不", "也", "这", "那", "个", "们", "你",
  "他", "她", "它", "要", "会", "对", "把", "被", "让", "给", "与", "或", "但", "而", "及",
  "吗", "呢", "吧", "啊", "呀", "么", "什么", "怎么", "为什么", "请问", "请"
]);

const CJK = /[㐀-䶿一-鿿豈-﫿]/;

function isCjkChar(ch) {
  return CJK.test(ch);
}

/**
 * @param {string} text
 * @returns {string[]} tokens
 */
function tokenize(text) {
  const out = [];
  const str = String(text == null ? "" : text);
  let latin = "";
  const flushLatin = () => {
    if (!latin) return;
    const word = latin.toLowerCase();
    latin = "";
    if (word.length < 2) return;
    if (STOPWORDS.has(word)) return;
    out.push(word);
  };
  const cjkRun = [];
  const flushCjk = () => {
    if (!cjkRun.length) return;
    for (let i = 0; i < cjkRun.length; i += 1) {
      if (!STOPWORDS.has(cjkRun[i])) out.push(cjkRun[i]);
      if (i + 1 < cjkRun.length) out.push(cjkRun[i] + cjkRun[i + 1]);
    }
    cjkRun.length = 0;
  };
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (/[A-Za-z0-9_]/.test(ch)) {
      flushCjk();
      latin += ch;
      continue;
    }
    flushLatin();
    if (isCjkChar(ch)) {
      cjkRun.push(ch);
      continue;
    }
    flushCjk();
  }
  flushLatin();
  flushCjk();
  return out;
}

/**
 * 建 BM25 索引。
 * @param {Array<{id:string,text:string}>} docs
 * @returns {{docCount:number,avgLen:number,ids:string[],postings:Object}}
 */
function buildIndex(docs) {
  const list = Array.isArray(docs) ? docs : [];
  const ids = [];
  const lengths = [];
  const postings = Object.create(null);
  let totalLen = 0;
  for (const doc of list) {
    if (!doc || !doc.id) continue;
    const tokens = tokenize(doc.text);
    const tf = Object.create(null);
    for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
    const docIndex = ids.length;
    ids.push(doc.id);
    lengths.push(tokens.length || 1);
    totalLen += tokens.length || 1;
    for (const t of Object.keys(tf)) {
      if (!postings[t]) postings[t] = [];
      postings[t].push([docIndex, tf[t]]);
    }
  }
  return {
    docCount: ids.length,
    avgLen: ids.length ? totalLen / ids.length : 0,
    ids,
    lengths,
    postings
  };
}

/**
 * @param {object} index
 * @param {string} query
 * @param {number} topK
 * @returns {Array<{id:string,score:number}>}
 */
function search(index, query, topK) {
  if (!index || !index.docCount) return [];
  const k1 = 1.2;
  const b = 0.75;
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  const scores = new Float64Array(index.docCount);
  const seen = new Set();
  for (const token of tokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    const posting = index.postings[token];
    if (!posting) continue;
    const df = posting.length;
    const idf = Math.log(1 + (index.docCount - df + 0.5) / (df + 0.5));
    for (const [docIndex, freq] of posting) {
      const docLen = index.lengths && index.lengths[docIndex] ? index.lengths[docIndex] : index.avgLen || 1;
      const tfPart = (freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (docLen / (index.avgLen || 1))));
      scores[docIndex] += idf * tfPart;
    }
  }
  const out = [];
  for (let i = 0; i < index.docCount; i += 1) {
    if (scores[i] > 0) out.push({ id: index.ids[i], score: scores[i] });
  }
  out.sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : 1));
  return out.slice(0, Math.max(1, topK || 5));
}

/**
 * 轻量重合度：查询 token 在目标文本里的覆盖比例（0..1）+ 命中数。
 * 用于「从学习者这句话里挑最贴题的自测问题」，不需要完整 BM25。
 */
function overlapScore(queryTokens, targetTokens) {
  if (!queryTokens || !queryTokens.length || !targetTokens || !targetTokens.length) {
    return { ratio: 0, hits: 0 };
  }
  const target = new Set(targetTokens);
  let hits = 0;
  for (const t of queryTokens) {
    if (target.has(t)) hits += 1;
  }
  return { ratio: hits / queryTokens.length, hits };
}

module.exports = {
  STOPWORDS,
  tokenize,
  buildIndex,
  search,
  overlapScore,
  isCjkChar
};
