"use strict";

/**
 * local-retrieval-smoke-test.js — 零依赖检索核心的自检。
 * 运行： node resources/server/lib/adaptive/local-retrieval-smoke-test.js
 */

const assert = require("assert");
const Retrieval = require("./local-retrieval.js");

let checks = 0;
function ok(condition, label) {
  checks += 1;
  assert.ok(condition, label);
}

/* --- 分词 --- */
const zh = Retrieval.tokenize("事件循环");
ok(zh.includes("事") && zh.includes("件") && zh.includes("事件"), "中文单字与二元组都要进 token");
ok(!zh.includes("的"), "停用词被剔除");

const en = Retrieval.tokenize("The event Loop and the Timer");
ok(en.includes("event") && en.includes("loop") && en.includes("timer"), "拉丁词小写化并保留");
ok(!en.includes("the") && !en.includes("and"), "英文停用词被剔除");
ok(!en.includes("t"), "单字母被剔除");

ok(Retrieval.tokenize("").length === 0, "空串产出空 token");
ok(Retrieval.tokenize(null).length === 0, "null 安全");

/* --- BM25 --- */
const docs = [
  { id: "a", text: "asyncio 的 TaskGroup 在任一协程抛异常时会取消其余任务" },
  { id: "b", text: "Node.js 的事件循环分为 timers poll check close 几个阶段" },
  { id: "c", text: "asyncio 的 timeout 上下文管理器会取消内部 await" }
];
const index = Retrieval.buildIndex(docs);
ok(index.docCount === 3, "索引文档数正确");
ok(index.avgLen > 0, "平均长度已计算");
ok(Array.isArray(index.lengths) && index.lengths.length === 3, "逐文档长度已保存");

const hits = Retrieval.search(index, "TaskGroup 取消任务", 2);
ok(hits.length === 2, "返回 topK 条");
ok(hits[0].id === "a", "最相关的是 TaskGroup 那条，实际：" + hits[0].id);
ok(hits[0].score > hits[1].score, "按分数降序");

ok(Retrieval.search(index, "", 3).length === 0, "空查询不返回结果");
ok(Retrieval.search(null, "x", 3).length === 0, "空索引安全");
ok(Retrieval.search(Retrieval.buildIndex([]), "x", 3).length === 0, "空文档集安全");

/* --- 重合度 --- */
const overlap = Retrieval.overlapScore(
  Retrieval.tokenize("asyncio TaskGroup 取消"),
  Retrieval.tokenize("asyncio 的 TaskGroup 会取消其余任务")
);
ok(overlap.hits >= 3, "命中 token 数正确，实际 " + overlap.hits);
ok(overlap.ratio > 0 && overlap.ratio <= 1, "比例落在 (0,1]");
ok(Retrieval.overlapScore([], []).hits === 0, "空输入安全");

console.log("local-retrieval-smoke-test: " + checks + " checks PASS");
