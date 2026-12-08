/* First-hand probe: WP1 (page memory advances the anchor) x WP2 (classEndPage clipping). */
const L2 = require("../resources/server/lib/adaptive/l2-window.js");

const PROMPT = [
  "### 阶段 1: 事件循环基础",
  "",
  "**[当前教学焦点 / 队列起点]** 目标: 讲清事件循环的阶段顺序",
  "",
  "#### 事件循环阶段顺序",
  "*[本轮可见队列 1/3 · concept_id: 002_事件循环阶段顺序]*",
  "定义: 事件循环按固定阶段推进。",
  "自测:",
  "Q: 事件循环的阶段顺序是什么？",
  "A: timers → poll → check → close。",
  "",
  "#### poll 阶段",
  "*[本轮可见队列 2/3 · concept_id: 004_poll_阶段]*",
  "定义: poll 阶段检查 I/O 事件。",
  "自测:",
  "Q: poll 阶段做什么？",
  "A: 检查 I/O 事件。",
].join("\n");

const ANCHOR = { page: 47, pages: [47, 48, 49, 55, 56], classEndPage: 47, source: "injected" };

function run(label, messages) {
  const turn = L2.buildTurn({
    model: "MiniMax-M3.1-Flash",
    promptText: PROMPT,
    learnerText: "poll 阶段做什么？",
    anchor: ANCHOR,
    messages: messages,
  });
  const m = turn.meta || {};
  const frame = turn.frameText || "";
  console.log("===", label);
  console.log("meta:", JSON.stringify(m, null, 1));
  console.log("frame lines:");
  for (const line of frame.split("\n")) {
    if (/锚点|本节课|窗口|页/.test(line)) console.log("   |", line);
  }
  console.log("");
}

run("A. control (no page memory)", []);
run("B. WP1 memory: last turn taught page 55", [
  { role: "assistant", content: "我们上一轮讲到了第 55 页，继续往下。" },
]);
