#!/usr/bin/env node
"use strict";

/**
 * classroom-anchor-progress-sim.js — 确定性链路模拟（26 条断言）。
 *
 * 对应 outputs/classroom-error-audit-2026-11-12.md §31.2 的那张表
 * （「确定性链路模拟（tmp/classroom-analysis/anchor-progress-sim.js，无 LLM、无网络、
 * 无随机数）」）以及 2026-11-17 的 WP2 选页硬约束语义。
 *
 * 特点：
 *   - 离线：零网络、零 LLM、零计费调用、零随机数、零服务端（不启动 Next）。
 *   - 被测全是真实实现：lib/progress/kb-progress.js、lib/adaptive/l2-window.js、
 *     lib/resume/progress-resume.js。
 *   - 自带 fixture：在 os.tmpdir() 下造一个教材目录（知识库 + 概念卡 + progress_state
 *     + 会话元数据），跑完 fs.rmSync 清理（与 l2-window-smoke-test.js 同款做法）。
 *
 * 断言口径：每条断言都标了它对应的 §31.2 表格行（R1..R14）或 WP2 新语义，
 * 便于逐条核对原文；26 条不少不多（结尾断言 checks === 26）。
 *
 * §31.2 表格（:1871-1886，共 14 行）→ 本脚本 26 条断言的展开：
 *   R1  控制组（死锁态）：锚点停在第 54 页            → 2 条（锚点/source、计数 0 且 forcedFrom=null）
 *   R2  点名 + 实质回答 ⇒ counted=true               → 1 条
 *   R3  反例：问句结尾但不点名 ⇒ counted=false        → 1 条
 *   R4  反例（旧框架块）：计数停 0、forcedFrom 不出现  → 2 条
 *   R5  两次点名式检查 ⇒ 计数达 2、两问上限生效        → 2 条
 *   R6  跳概念标记（182→184）仍被拒                   → 1 条
 *   R7  该拒绝被判定为可恢复                          → 1 条
 *   R8  生产链路：被拒后自动恢复并提交                → 2 条（182 完成、183 成为当前概念）
 *   R9  恢复后检查计数归零                            → 1 条
 *   R10 不连续完成列表仍被拒                          → 1 条
 *   R11 页码锚点取自绑定概念所在页                    → 1 条
 *   R12 窗口 = 2 页，没有跑飞                         → 1 条
 *   R13 框架块：点名标题 / 不含「不得快进」/ 含上一轮页码记忆 / 问句可计数 → 4 条
 *   R14 生产链路刷新指令后：收尾问句点名 183、锚点仍在 54 页 → 2 条
 *   §31.9 不变量 8（模型族中立：非 adaptive 提示词逐字节不变） → 1 条
 *   WP2（本节课结束页 classEndPage = 选页硬约束上界） → 3 条
 *   —— 合计 26 条。
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const L2 = require(path.join(__dirname, "..", "resources", "server", "lib", "adaptive", "l2-window.js"));
const KB = require(path.join(__dirname, "..", "resources", "server", "lib", "progress", "kb-progress.js"));
const Resume = require(path.join(__dirname, "..", "resources", "server", "lib", "resume", "progress-resume.js"));

let checks = 0;
function ok(condition, label) {
  checks += 1;
  assert.ok(condition, "FAIL: " + label);
  console.log("  ok - " + label);
}

/* ------------------------------------------------------------------ *
 * fixture：一门课（第 52–66 页），三张概念卡（182 / 183 / 184）
 * ------------------------------------------------------------------ */
const TEXTBOOK_ID = "SIMTB";
const CONVERSATION_ID = "conv-sim-1";
const CARD_182 = "182_demo_if_elif_else";
const CARD_183 = "183_demo_match_statement";
const CARD_184 = "184_demo_range";
const TITLE_182 = "if-elif-else条件分支";
const TITLE_183 = "match语句的适用场景";
const LOADED = { startPage: 52, endPage: 66 };
const PAGES = [];
for (let p = LOADED.startPage; p <= LOADED.endPage; p += 1) PAGES.push(p);

const FIXTURE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "anchor-progress-sim-"));
const KB_DIR = path.join(FIXTURE_DIR, "knowledge_base");
const PATHS = {
  textbookDir: FIXTURE_DIR,
  worldDir: FIXTURE_DIR,
  conversationId: CONVERSATION_ID,
  textbookId: TEXTBOOK_ID,
};

function writeCard(id, title, pages, question, definition) {
  fs.writeFileSync(
    path.join(KB_DIR, "cards", id + ".json"),
    JSON.stringify({
      concept_id: id,
      title: title,
      definition: definition,
      qa_pairs: [{ q: question, a: "教材原文的一句话。" }],
      source_pages: pages,
    }),
    "utf-8"
  );
}

function pagePrompt(start, end) {
  const lines = ["## 当前教材内容（本节课已读取）", ""];
  for (let p = start; p <= end; p += 1) {
    lines.push("--- 第 " + p + " 页 ---");
    lines.push("第 " + p + " 页的教材正文（模拟数据）。");
    lines.push("");
  }
  return lines.join("\n");
}

const PROMPT = pagePrompt(52, 62);

fs.mkdirSync(path.join(KB_DIR, "cards"), { recursive: true });
fs.mkdirSync(path.join(FIXTURE_DIR, "chats"), { recursive: true });
fs.writeFileSync(
  path.join(KB_DIR, "build_status.json"),
  JSON.stringify({ state: "done", activationEligible: true }),
  "utf-8"
);
fs.writeFileSync(
  path.join(KB_DIR, "teaching_map.json"),
  JSON.stringify({ sequence: [{ card_ids: [CARD_182, CARD_183, CARD_184] }] }),
  "utf-8"
);
fs.writeFileSync(
  path.join(KB_DIR, "index.json"),
  JSON.stringify({
    cards: [
      { concept_id: CARD_182, title: TITLE_182, source_pages: [54, 54] },
      { concept_id: CARD_183, title: TITLE_183, source_pages: [54, 54] },
      { concept_id: CARD_184, title: "range 函数", source_pages: [55, 55] },
    ],
  }),
  "utf-8"
);
writeCard(CARD_182, TITLE_182, [54, 54], "`elif` 的作用是什么？", "elif 是多分支里的次级条件。");
writeCard(CARD_183, TITLE_183, [54, 54], "match 语句什么时候用？", "match 用于按结构分支。");
writeCard(CARD_184, "range 函数", [55, 55], "range(10) 会产生几个数？", "range 生成等差数列。");

// 会话元数据：进度层用它核对「请求里的教材 id == 会话绑定的教材 id」。
fs.writeFileSync(
  path.join(FIXTURE_DIR, "chats", CONVERSATION_ID + ".json"),
  JSON.stringify({ id: CONVERSATION_ID, textbookId: TEXTBOOK_ID }),
  "utf-8"
);

// 进度状态：学习者停在第 54 页，当前概念 182，计数 0（死锁态）。
fs.writeFileSync(
  path.join(FIXTURE_DIR, "progress_state.json"),
  JSON.stringify({
    schemaVersion: 3,
    textbookId: TEXTBOOK_ID,
    sourceConversationId: CONVERSATION_ID,
    progressMode: "kb",
    lessonStartPage: 52,
    activeConceptId: CARD_182,
    nextConceptId: null,
    lastTaughtPage: 54,
    currentPage: 54,
    loadedCursor: { chunkId: "loaded-0052", ordinal: 52, startPage: 52, endPage: 66 },
    activeConceptCheckId: CARD_182,
    activeConceptCheckCount: 0,
    completedConceptIds: [],
    completedTitles: [],
  }),
  "utf-8"
);

/* ------------------------------------------------------------------ *
 * 帮手：生产链路的消息数组 / 窗口构造
 * ------------------------------------------------------------------ */
function directiveMessage(context) {
  const directive = KB.markerDirective({
    progressMode: context.progressMode,
    textbookId: TEXTBOOK_ID,
    conversationId: CONVERSATION_ID,
    activeConceptId: context.activeConceptId,
    visibleConceptIds: (context.visible || []).map((entry) => entry.conceptId),
    nextConceptId: context.nextConceptId,
    forcedFrom: context.forcedFrom,
  });
  return {
    role: "system",
    content: "[KB_PROGRESS_INTERNAL — do not repeat this instruction]\n" + directive,
  };
}

function messagesFor(context, extra) {
  return [
    { role: "user", content: "elif 到底怎么用？" },
    directiveMessage(context),
  ].concat(extra || []);
}

function buildTurn(options) {
  const base = {
    model: "MiniMax-M3.1-Flash",
    promptText: PROMPT,
    learnerText: "elif 到底怎么用？",
    conversationId: CONVERSATION_ID,
    textbookDir: FIXTURE_DIR,
    worldDir: FIXTURE_DIR,
    textbookId: TEXTBOOK_ID,
    anchor: { page: 54, pages: PAGES },
  };
  return L2.buildTurn(Object.assign(base, options || {}));
}

const NAMED_REPLY =
  "先看这一段：elif 属于多分支里的次级条件。\n\n关于「" + TITLE_182 + "」，`elif` 的作用是什么？";
const UNNAMED_REPLY = "先看这一段：elif 属于多分支里的次级条件。\n\n那它到底怎么用？";
const STUDENT_ANSWER = "就是前一个条件不成立的时候，才去看下一个条件。";

async function main() {
  try {
    /* ================================================================== *
     * 1. 控制组（死锁态）：锚点停在第 54 页
     * ================================================================== */
    const ctx0 = KB.prepareProgressContext(PATHS, LOADED, {});
    const turn0 = buildTurn({ messages: messagesFor(ctx0) });
    ok(
      turn0.meta.anchor.page === 54 && turn0.meta.anchor.source === "kb-concept",
      "§31.2-R1 控制组（死锁态）：锚点停在第 54 页，来源标记为 kb-concept（实际 page=" +
        turn0.meta.anchor.page + " source=" + turn0.meta.anchor.source + "）"
    );
    const state0 = Resume.readState(FIXTURE_DIR) || {};
    ok(
      Number(state0.activeConceptCheckCount || 0) === 0 && ctx0.forcedFrom === null,
      "§31.2-R1 控制组（死锁态）：概念检查计数为 0 且 forcedFrom 为 null（两问上限未触发）"
    );

    /* ================================================================== *
     * 2. 模型族中立（§31.9 不变量 8）：非 adaptive 家族提示词逐字节不变
     * ================================================================== */
    const deepSeek = L2.buildTurn({
      model: "DeepSeek-V4.1-Flash",
      promptText: PROMPT,
      learnerText: "elif 到底怎么用？",
      conversationId: CONVERSATION_ID,
      textbookDir: FIXTURE_DIR,
      worldDir: FIXTURE_DIR,
      textbookId: TEXTBOOK_ID,
      anchor: { page: 54, pages: PAGES },
    });
    ok(
      deepSeek.promptText === PROMPT && deepSeek.frameText === "",
      "模型族中立：非 adaptive 家族（DeepSeek）提示词逐字节不变且不注入框架块"
    );

    /* ================================================================== *
     * 3. 概念检查成立的条件（点名 + 实质回答）与反例
     * ================================================================== */
    const named = KB.checkEvidence({
      responseText: NAMED_REPLY,
      userText: STUDENT_ANSWER,
      conceptId: CARD_182,
      cardId: CARD_182,
      title: TITLE_182,
    });
    ok(
      named.question === true && named.conceptBound === true && named.counted === true,
      "§31.2-R2 收尾问句点名概念 + 学员实质回答 ⇒ counted=true（tail=" + named.tail + "）"
    );

    const unnamed = KB.checkEvidence({
      responseText: UNNAMED_REPLY,
      userText: STUDENT_ANSWER,
      conceptId: CARD_182,
      cardId: CARD_182,
      title: TITLE_182,
    });
    ok(
      unnamed.question === true && unnamed.conceptBound === false && unnamed.counted === false,
      "§31.2-R3 反例：同样以问句结尾但不点名概念 ⇒ question=true / conceptBound=false / counted=false"
    );

    /* ================================================================== *
     * 4. 反例（旧框架块）：两轮都不点名概念 ⇒ 计数停在 0、forcedFrom 不出现
     * ================================================================== */
    for (let i = 0; i < 2; i += 1) {
      KB.recordConceptCheck(FIXTURE_DIR, {
        expectedConceptId: CARD_182,
        responseText: UNNAMED_REPLY,
        userText: STUDENT_ANSWER,
        cardId: CARD_182,
        conceptTitle: TITLE_182,
      });
    }
    const stateDead = Resume.readState(FIXTURE_DIR) || {};
    ok(
      Number(stateDead.activeConceptCheckCount || 0) === 0,
      "§31.2-R4 反例（旧框架块）：两轮都不点名概念 ⇒ 计数停在 0（实际 " +
        Number(stateDead.activeConceptCheckCount || 0) + "）"
    );
    const ctxDead = KB.prepareProgressContext(PATHS, LOADED, {});
    ok(
      ctxDead.forcedFrom === null,
      "§31.2-R4 反例（旧框架块）：计数停在 0 ⇒ forcedFrom 永远不出现（死锁）"
    );

    /* ================================================================== *
     * 5. 两次点名式检查 ⇒ 计数达 2、两问上限生效
     * ================================================================== */
    for (let i = 0; i < 2; i += 1) {
      KB.recordConceptCheck(FIXTURE_DIR, {
        expectedConceptId: CARD_182,
        responseText: NAMED_REPLY,
        userText: STUDENT_ANSWER,
        cardId: CARD_182,
        conceptTitle: TITLE_182,
      });
    }
    const stateTwo = Resume.readState(FIXTURE_DIR) || {};
    ok(
      Number(stateTwo.activeConceptCheckCount || 0) === 2,
      "§31.2-R5 两次点名式检查 ⇒ 计数达 2（实际 " + Number(stateTwo.activeConceptCheckCount || 0) + "）"
    );
    const ctxTwo = KB.prepareProgressContext(PATHS, LOADED, {});
    ok(
      !!ctxTwo.forcedFrom && ctxTwo.forcedFrom.conceptId === CARD_182 && ctxTwo.currentIndex === 1,
      "§31.2-R5 计数达 2 ⇒ 两问上限生效：forcedFrom=" +
        (ctxTwo.forcedFrom ? ctxTwo.forcedFrom.conceptId : "null") +
        "，currentIndex " + ctx0.currentIndex + "→" + ctxTwo.currentIndex +
        "（队列第 182 张 → 第 183 张）"
    );

    /* ================================================================== *
     * 6. 不变量：跳概念标记仍被拒，且该拒绝可恢复
     * ================================================================== */
    const jumpMarker = {
      schemaVersion: 1,
      textbookId: TEXTBOOK_ID,
      sourceConversationId: CONVERSATION_ID,
      activeConceptId: CARD_184,
      nextConceptId: null,
      newlyCompletedConceptIds: [],
      lastTaughtPage: 55,
    };
    const rejected = KB.commitAssistantProgress(FIXTURE_DIR, {
      marker: jumpMarker,
      textbookId: TEXTBOOK_ID,
      conversationId: CONVERSATION_ID,
      loadedRange: LOADED,
      write: false,
    });
    ok(
      rejected.ok === false && rejected.reason === "non_contiguous_active_concept",
      "§31.2-R6 跳概念标记（182→184）仍被拒：reason=non_contiguous_active_concept（实际 reason=" +
        rejected.reason + "）"
    );
    ok(
      KB.isRecoverableForcedReason(rejected.reason) === true &&
        KB.isRecoverableForcedMarker(rejected.reason, jumpMarker, PATHS, LOADED) === true,
      "§31.2-R7 该拒绝被判定为可恢复：isRecoverableForcedReason / isRecoverableForcedMarker 均为 true"
    );

    /* ================================================================== *
     * 7. 生产链路：被拒后自动恢复并提交（182 完成、183 成为当前概念）
     *    走的是真正的生产链路 —— kb-progress 的 SSE 变换器（transformSseResponse）：
     *    第一次提交被拒（非连续）⇒ 两问上限兜底恢复 ⇒ 再提交一次。
     * ================================================================== */
    const JUMP_REPLY = [
      "这一段讲完了第 54 页，下面接着讲下一张卡。",
      "",
      "<!-- kbProgress:{\"schemaVersion\":1,\"textbookId\":\"" + TEXTBOOK_ID +
        "\",\"sourceConversationId\":\"" + CONVERSATION_ID + "\",\"activeConceptId\":\"" +
        CARD_184 + "\",\"nextConceptId\":null,\"newlyCompletedConceptIds\":[],\"lastTaughtPage\":55} -->",
    ].join("\n");

    const sseChunks = [
      "data: " + JSON.stringify({ type: "text", text: JUMP_REPLY }) + "\n\n",
      "data: " + JSON.stringify({
        type: "reading_range",
        startPage: LOADED.startPage,
        endPage: LOADED.endPage,
        loadedStartPage: LOADED.startPage,
        loadedEndPage: LOADED.endPage,
      }) + "\n\n",
      "data: " + JSON.stringify({ type: "done" }) + "\n\n",
    ];
    const upstream = new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
    const transformed = KB.transformSseResponse(upstream, {
      paths: PATHS,
      body: { textbookId: TEXTBOOK_ID, messages: [{ role: "user", content: STUDENT_ANSWER }] },
      progressContext: ctxTwo,
      trackProgress: true,
      endClass: false,
      exerciseMode: false,
    });
    await transformed.text();

    const stateAfter = Resume.readState(FIXTURE_DIR) || {};
    ok(
      (stateAfter.completedConceptIds || []).indexOf(CARD_182) >= 0,
      "§31.2-R8 生产链路：被拒后自动恢复并提交（182 进入 completedConceptIds，实际 " +
        JSON.stringify(stateAfter.completedConceptIds || []) + "）"
    );
    ok(
      String(stateAfter.activeConceptId) === CARD_183,
      "§31.2-R8 生产链路：183 成为当前概念（activeConceptId=" + stateAfter.activeConceptId + "）"
    );

    const ctxAfter = KB.prepareProgressContext(PATHS, LOADED, {});
    const stateReset = Resume.readState(FIXTURE_DIR) || {};
    ok(
      String(stateReset.activeConceptCheckId) === CARD_183 &&
        Number(stateReset.activeConceptCheckCount || 0) === 0 &&
        String(ctxAfter.activeConceptId) === CARD_183,
      "§31.2-R9 恢复后检查计数归零：activeConceptCheckId=" +
        stateReset.activeConceptCheckId + "，count=" + Number(stateReset.activeConceptCheckCount || 0)
    );

    /* ================================================================== *
     * 8. 不变量：不连续完成列表仍被拒
     * ================================================================== */
    const badMarker = {
      schemaVersion: 1,
      textbookId: TEXTBOOK_ID,
      sourceConversationId: CONVERSATION_ID,
      activeConceptId: CARD_183,
      nextConceptId: null,
      newlyCompletedConceptIds: [CARD_184],
      lastTaughtPage: 55,
    };
    const badRejected = KB.commitAssistantProgress(FIXTURE_DIR, {
      marker: badMarker,
      textbookId: TEXTBOOK_ID,
      conversationId: CONVERSATION_ID,
      loadedRange: LOADED,
      write: false,
    });
    ok(
      badRejected.ok === false && badRejected.reason === "non_contiguous_completion",
      "§31.2-R10 不连续完成列表仍被拒：reason=non_contiguous_completion（实际 reason=" +
        badRejected.reason + "）"
    );

    /* ================================================================== *
     * 9. 锚点 / 窗口 / 框架块（生产链路刷新指令之后）
     * ================================================================== */
    const MEMORY_TURN = { role: "assistant", content: "原文（第 54 页）：elif 让多分支继续判断。" };
    const messagesNow = messagesFor(ctxAfter, [MEMORY_TURN]);

    const staleTurn = buildTurn({
      anchor: { page: 50, pages: PAGES },
      messages: messagesNow,
    });
    ok(
      staleTurn.meta.anchor.page === 54 && staleTurn.meta.anchor.source === "kb-concept",
      "§31.2-R11 页码锚点取自绑定概念所在页（注入的旧页 50 被纠正为 54，source=" +
        staleTurn.meta.anchor.source + "）"
    );

    const turnNow = buildTurn({ messages: messagesNow });
    ok(
      turnNow.meta.pages.join(",") === "54,55" &&
        turnNow.meta.pages.length <= 2 &&
        turnNow.meta.pages.every((p) => p <= turnNow.meta.anchor.page + 1),
      "§31.2-R12 窗口 = 2 页，没有跑飞：pages=[" + turnNow.meta.pages.join(",") + "]"
    );

    ok(
      turnNow.frameText.indexOf(TITLE_183) >= 0 && turnNow.meta.concept.id === CARD_183,
      "§31.2-R13 框架块点名当前概念标题（" + TITLE_183 + "）"
    );
    ok(
      turnNow.frameText.indexOf("不得快进") < 0,
      "§31.2-R13 框架块不含「不得快进」（旧框架块的措辞已消失）"
    );
    ok(
      turnNow.frameText.indexOf("上一轮讲到了第 54 页") >= 0,
      "§31.2-R13 框架块含上一轮页码记忆（上一轮讲到了第 54 页）"
    );
    const frameQuestion = (turnNow.frameText.match(/关于「[^」]+」[^（]*[?？]/) || [""])[0];
    const frameEvidence = KB.checkEvidence({
      responseText: "先讲这一段。\n\n" + frameQuestion,
      userText: STUDENT_ANSWER,
      conceptId: CARD_183,
      cardId: CARD_183,
      title: TITLE_183,
    });
    ok(
      !!frameQuestion &&
        frameEvidence.question === true &&
        frameEvidence.conceptBound === true &&
        frameEvidence.counted === true,
      "§31.2-R13 框架块的收尾问句可被进度层计数（counted=true，问句=" + frameQuestion + "）"
    );

    ok(
      turnNow.frameText.indexOf("关于「" + TITLE_183 + "」") >= 0 && turnNow.frameText.indexOf(TITLE_182) < 0,
      "§31.2-R14 生产链路刷新指令后：收尾问句点名推进后的当前概念 183（不再点名 182）"
    );
    ok(
      turnNow.meta.anchor.page === 54,
      "§31.2-R14 刷新指令后锚点仍在 54 页（183 也在 54 页）：anchor.page=" + turnNow.meta.anchor.page
    );

    /* ================================================================== *
     * 10. WP2 选页硬约束（本节课结束页 classEndPage）
     * ================================================================== */
    const classEndTurn = buildTurn({
      anchor: { page: 54, pages: PAGES, classEndPage: 55 },
      messages: messagesNow,
    });
    ok(
      classEndTurn.meta.pages.length > 0 &&
        classEndTurn.meta.pages.every((p) => p <= 55) &&
        classEndTurn.meta.anchor.allowedPages.length > 0 &&
        classEndTurn.meta.anchor.allowedPages.every((p) => p <= 55) &&
        classEndTurn.meta.pages.indexOf(56) < 0 &&
        classEndTurn.frameText.indexOf("本节课到第 55 页为止") >= 0,
      "WP2 本节课结束页 classEndPage 是选页硬约束的上界：窗口/允许页都 <= 55，框架写明下课页"
    );

    const beyondTurn = buildTurn({
      anchor: { page: 54, pages: PAGES, classEndPage: 54 },
      messages: messagesFor(ctxAfter, [
        { role: "assistant", content: "原文（第 56 页）：下一段的原文。" },
      ]),
    });
    ok(
      beyondTurn.meta.anchor.clippedToClassEnd === true &&
        beyondTurn.meta.anchor.allowedPages.length > 0 &&
        beyondTurn.meta.anchor.allowedPages.every((p) => p <= 54) &&
        beyondTurn.meta.pages.length >= 1 &&
        beyondTurn.meta.pages.every((p) => p <= 54) &&
        beyondTurn.frameText.indexOf("本节课到第 54 页为止") >= 0 &&
        beyondTurn.frameText.indexOf("超出本节课") >= 0,
      "WP2 锚点越界（页记忆把锚点推过下课页）⇒ allowedPages/窗口仍裁到 <= 54，框架保留「本节课到第 54 页为止」"
    );

    const jumpTurn = buildTurn({
      learnerText: "请翻到第 60 页",
      anchor: { page: 54, pages: PAGES, classEndPage: 54 },
      messages: messagesNow,
    });
    ok(
      jumpTurn.meta.anchor.jumpPage === 60 &&
        jumpTurn.meta.pages.join(",") === "60,61" &&
        jumpTurn.frameText.indexOf("本节课到第") < 0,
      "WP2 显式翻页越过分课页 ⇒ 下课页视为过期、不裁剪（窗口跟随翻页：" +
        jumpTurn.meta.pages.join(",") + "）"
    );

    assert.strictEqual(checks, 26, "FAIL: 断言数必须正好 26（实际 " + checks + "）");
    console.log("classroom-anchor-progress-sim: PASS (" + checks + " checks)");
  } finally {
    fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
  }
}

main().then(
  function () {
    process.exit(0);
  },
  function (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  }
);
