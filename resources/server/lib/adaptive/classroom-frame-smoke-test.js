"use strict";

/**
 * classroom-frame-smoke-test.js — 课堂框架块的自检。
 * 运行： node resources/server/lib/adaptive/classroom-frame-smoke-test.js
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Frame = require("./classroom-frame.js");

let checks = 0;
function ok(condition, label) {
  checks += 1;
  assert.ok(condition, label);
}

/* --- 夹具：一段 renderCards 风格的提示词 --- */
const PROMPT = [
  "## 教学地图（第 42-44 页）",
  "### 阶段 3: 第 38-43 页",
  "**[当前教学焦点 / 队列起点]** 目标: 讲清 asyncio 的取消语义",
  "#### asyncio Task 的取消机制",
  "*[本轮可见队列 1/3 · concept_id: 043_asyncio_task_的取消机制]*",
  "Task 被取消时 CancelledError 在 await 点抛出。",
  "要点:",
  "- cancel() 请求取消，CancelledError 在挂起点抛出",
  "- uncancel() 只能抵消一次请求",
  "示例:",
  "- task.cancel() 之后 await task 会抛 CancelledError",
  "常见误区:",
  "- 取消不会立即中断同步代码",
  "自测:",
  "Q: Task 被 cancel() 之后，await 它会发生什么？",
  "A: 抛出 CancelledError。",
  "Q: 取消请求什么时候真正生效？",
  "A: 在下一个挂起点。",
  "#### asyncio.wait 的完成条件",
  "*[本轮可见队列 2/3 · concept_id: 044_asyncio_wait_的完成条件]*",
  "wait() 在任一完成或全部完成时返回。",
  "要点:",
  "- return_when 决定何时返回",
  "自测:",
  "Q: asyncio.wait 默认在什么情况下返回？",
  "A: 任一 future 完成或全部完成。",
  "### 阶段 4: 第 44 页",
  "*(完成当前可见队列后再展开)*"
].join("\n");

const queue = Frame.parseVisibleQueue(PROMPT);
ok(queue.length === 2, "解析出 2 张可见卡片，实际 " + queue.length);
ok(queue[0].conceptId === "043_asyncio_task_的取消机制", "concept_id 正确");
ok(queue[0].queueIndex === 1 && queue[1].queueIndex === 2, "队列序号正确");
ok(queue[0].qaPairs.length === 2, "自测题解析出 2 道，实际 " + queue[0].qaPairs.length);
ok(/CancelledError/.test(queue[0].qaPairs[0].a), "自测答案正确");
ok(queue[0].keyPoints.length === 2, "要点解析正确");
ok(queue[0].examples.length === 1, "示例解析正确");
ok(queue[1].qaPairs.length === 1, "第二张卡的自测题解析正确");

ok(Frame.parseVisibleQueue("没有卡片的提示词").length === 0, "无卡片时返回空数组");
ok(Frame.parseVisibleQueue(null).length === 0, "null 安全");

/* --- 选问题：优先检索，其次兜底 --- */
const hit = Frame.chooseQuestion(queue, "我调用 task.cancel() 之后 await 它会怎样？");
ok(hit.source === "retrieval", "贴题时走检索优先，实际 " + hit.source);
ok(/CancelledError/.test(hit.question + hit.answer), "选中的是 Task 取消那题");

const miss = Frame.chooseQuestion(queue, "zzz 完全无关的字符串");
ok(miss.source === "fallback", "对不上时走兜底，实际 " + miss.source);
ok(miss.question === queue[0].qaPairs[0].q, "兜底取队列起点卡片的第一道自测题");

ok(Frame.chooseQuestion([], "x") === null, "空队列安全");
ok(Frame.chooseQuestion(queue, "") !== null, "空学员消息走兜底而不是崩");

/* --- 页面原文与卡片元数据 --- */
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "socratopia-frame-"));
const worldDir = path.join(tmpRoot, "worlds", "KU");
const textbookDir = path.join(worldDir, "textbooks", "KUnc");
fs.mkdirSync(path.join(textbookDir, "knowledge_base"), { recursive: true });
fs.mkdirSync(path.join(textbookDir, ".reading-state-v2", "blobs"), { recursive: true });
fs.writeFileSync(
  path.join(textbookDir, "knowledge_base", "index.json"),
  JSON.stringify({
    cards: [
      { concept_id: "043_asyncio_task_的取消机制", title: "asyncio Task 的取消机制", source_pages: [42, 42], difficulty: 2 },
      { concept_id: "044_asyncio_wait_的完成条件", title: "asyncio.wait 的完成条件", source_pages: [43, 43], difficulty: 2 }
    ]
  })
);
fs.writeFileSync(
  path.join(textbookDir, ".reading-state-v2", "blobs", "b1.bin"),
  "<!-- startPage: 42 endPage: 43 -->\r\n--- 第 42 页 ---\nThe await is implicit when the context manager exits.\r\n--- 第 43 页 ---\nTaskGroup provides stronger safety guarantees than gather.\r\n"
);
const page = Frame.pageText(textbookDir, 42);
ok(/context manager exits/.test(page), "从 blob 取到第 42 页正文，实际：" + page.slice(0, 40));
ok(!/TaskGroup/.test(page), "不会串到第 43 页");
ok(Frame.pageText(textbookDir, 99) === "", "不存在的页返回空串");
ok(Frame.pageText("", 42) === "", "无教材目录安全");
const meta = Frame.cardMeta(textbookDir);
ok(meta["043_asyncio_task_的取消机制"].source_pages[0] === 42, "卡片元数据含 source_pages");

/* --- 框架块 --- */
const FrameContract = require("./classroom-contract.js");
FrameContract.rememberContext({
  conversationId: "conv-1",
  worldDir: worldDir,
  textbookId: "KUnc"
});
const built = Frame.frameBlock({
  model: "MiniMax-M3.1-Flash",
  promptText: PROMPT,
  learnerText: "我调用 task.cancel() 之后 await 它会怎样？",
  conversationId: "conv-1"
});
ok(built.text.indexOf("## 本轮教学框架") === 0, "框架块以标题开头");
ok(/唯一知识点：asyncio Task 的取消机制/.test(built.text), "写明唯一知识点");
ok(/本轮那一个问题：/.test(built.text), "写明本轮那一个问题");
ok(/完成判据：/.test(built.text), "写明完成判据");
ok(/必引页：第 42/.test(built.text), "写明必引页");
ok(/### 必引页原文（第 42 页）/.test(built.text), "附上那一页的原文");
ok(/context manager exits/.test(built.text), "原文内容进块");
ok(/只讲上面这一个知识点/.test(built.text), "写明纪律");
ok(built.meta.questionSource === "retrieval", "meta 记录问题来源");
ok(built.meta.pages[0] === 42, "meta 记录必引页");

const fallbackBuilt = Frame.frameBlock({
  model: "MiniMax-M3.1-Flash",
  promptText: PROMPT,
  learnerText: "完全无关的内容",
  conversationId: "conv-1"
});
ok(fallbackBuilt.meta.questionSource === "fallback", "兜底路径也被记录");

/* --- 模型闸门：DeepSeek 必须拿到空块 --- */
const deepseek = Frame.frameBlock({
  model: "DeepSeek-V4.1-Flash",
  promptText: PROMPT,
  learnerText: "我调用 task.cancel() 之后 await 它会怎样？",
  conversationId: "conv-1"
});
ok(deepseek.text === "", "非 adaptive 模型不注入任何内容");
ok(Frame.frameBlock({ model: "deepseek-v4-flash" }).text === "", "小写模型名同样被挡");
ok(Frame.frameBlock({}).text === "", "缺模型名同样被挡");
ok(Frame.frameBlock({ model: "MiniMax-M3.1-Flash", promptText: "无卡片", conversationId: "conv-1" }).text === "", "无可见队列时不注入");

/* --- 最后一条学员消息 --- */
ok(Frame.lastUserText([{ role: "user", content: "你好" }]) === "你好", "字符串内容");
ok(Frame.lastUserText([{ role: "system", content: "s" }, { role: "user", content: [{ type: "text", text: "分块" }] }]) === "分块", "数组内容");
ok(Frame.lastUserText([{ role: "assistant", content: "a" }]) === "", "没有 user 消息返回空");
ok(Frame.lastUserText(null) === "", "null 安全");

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log("classroom-frame-smoke-test: " + checks + " checks PASS");
