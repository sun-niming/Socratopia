"use strict";

// Post-class notes 2.0 — prompt text.
//
// One prompt per role.  The 2.0 design forbids a single "万能" prompt: the
// evidence extractor, the concept aligner and the dossier writer have
// different contracts and different failure modes, and sharing a prompt is
// how the v3 pipeline ended up writing one-line topic cards.
//
// Every prompt states the same two rules that make the hard gates
// enforceable: quote verbatim, and leave a slot empty rather than filling it
// with a generality.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.3, §4.4, §4.5,
// §4.6, §4.7, §4.8, §7.5, §12 C.

// §7.5: the version is bumped whenever the prompts change, so a cached
// extraction or dossier from an older wording is never reused.  A composer
// change that alters the note's content bumps it too — the idempotency key
// must reflect what generated the note, not only what the prompts said.
//
// v4.8 (2026-11-30, acceptance pass): the extract prompt separates an
// unanswered question (open_question) from one the lesson answered
// (learner_question) — the extractor was typing unresolved questions as
// learner_question, which cost the open questions their classroom anchor;
// and a model open question that matches a learner_question atom inherits
// that atom's anchor as a fallback.
// v4.7 (2026-11-30, acceptance pass): evidence open questions are kept first
// and model open questions only fill the remaining slots, inheriting the
// matched evidence atom's anchor — so the note's 待思考 always carries the
// classroom anchor (messageId + conceptId) when one exists.
// v4.6 (2026-11-30, acceptance pass): composer fixes — the hub no longer
// leaks the aligner's scoring rationale into branch relations, and a model
// open question that rewords an evidence atom inherits the atom's anchor
// (messageId + conceptId) instead of shipping without one.
// v4.5 (2026-11-30): the composer now also returns the structured blocks the
// note surface renders — keyPoints (bound to a concept), trajectory (the
// learning journey as 3-5 phases), insights (sourced from learner evidence)
// — and open questions carry their anchor back to the classroom.
// v4.2 (2026-11-21): the judge rules on *support*, not on verbatimness —
// a faithful paraphrase counts as support; verbatimness belongs to G4.
// v4.1 (2026-11-21): the extraction prompt states that salience 5 is rare
// (the previous wording graded almost every atom 4 or 5, which inflated the
// G5 denominator); the dossier prompt keeps the concept identity with the
// plan.
var PROMPT_VERSION = "post-class-v4.9";

var ATOM_VOCAB = "definition | mechanism | example | code | analogy | contrast | misconception | correction | learner_question | learner_explanation | open_question | textbook_quote";

var REVIEW_VOCAB = "recall | explain | apply | discriminate | transfer";

function languageSuffix(language) {
  if (language === "english") return "\n\nWrite every field in English.";
  if (language === "chinese-traditional") return "\n\n請使用繁體中文輸出所有欄位內容。";
  return "\n\n请使用简体中文输出所有字段内容。";
}

function headerLines(input) {
  var opts = input || {};
  var english = opts.language === "english";
  var lines = [];
  if (opts.companionName) lines.push(english ? "Companion: " + opts.companionName : "学习伙伴：" + opts.companionName);
  if (opts.textbookTitle) lines.push(english ? "Textbook: " + opts.textbookTitle : "教材：" + opts.textbookTitle);
  if (opts.chunkId) lines.push(english ? "Slice: " + opts.chunkId : "课堂片段：" + opts.chunkId);
  return lines;
}

// ---- Stage 1: evidence extraction ----------------------------------------

var EXTRACT_ZH = [
  "你是课堂证据提取器，不是总结器。",
  "",
  "只提取课堂中实际出现的内容；quote 必须是原消息的逐字子串，不得改写。",
  "每条 atom 只做一件事：定义、机制、例子、代码、类比、对比、误区、纠正、",
  "学习者提问、学习者解释、未决问题、教材引文。",
  "不要把多个主题合并；不要写「本课讲了……」这种概括。",
  "给每条 atom 标 salience 1-5：5=核心机制/关键误区/关键代码，3=一般例子，1=一带而过。",
  "5 是稀有的：只有「学完之后忘了就没了」的机制、误区、关键代码才给 5；",
  "能说清楚定义但只值 3；顺带提到的名字给 1。一段话里最多一条 atom 给 5。",
  "如果一段话只是过渡语、寒暄、错误提示，不要提取。",
  "conceptHints 写这段证据在讲哪个概念；上面给了本课程的概念名时，用那个名字。",
  "区分两种提问：课堂里得到完整回答的标 learner_question；",
  "到后面也没有被完整回答、或学习者自己说「还不确定」的标 open_question。",
  "",
  "只输出 JSON，形如：",
  '{"atoms":[{"type":"' + ATOM_VOCAB + '","conceptHints":[],"quote":"逐字原文","messageId":"m00012","speaker":"tutor|learner|textbook","page":null,"turnIndex":12,"salience":4,"paraphrase":"可选概括"}]}'
].join("\n");

var EXTRACT_EN = [
  "You are a classroom evidence extractor, not a summariser.",
  "",
  "Extract only what actually happened in the classroom; a quote must be a verbatim substring of the original message and must not be rewritten.",
  "Each atom does exactly one thing: definition, mechanism, example, code, analogy, contrast, misconception, correction, learner question, learner explanation, open question, textbook quote.",
  "Do not merge several topics into one atom; do not write summaries such as \"this lesson covered ...\".",
  "Mark salience 1-5 on every atom: 5=core mechanism / key misconception / key code, 3=ordinary example, 1=name in passing.",
  "5 is rare: give it only to the mechanism, misconception or code you would lose if you forgot it; a clear definition is 3; a name in passing is 1. At most one atom per message may be 5.",
  "Skip transitions, greetings and error notices.",
  "Write in conceptHints which concept the evidence is about; when this course's concept names are given above, use one of those names.",
  "Tell the two question types apart: a question the lesson answered in full is learner_question;",
  "one that was never fully answered, or that the learner themselves marked as unsure, is open_question.",
  "",
  "Output JSON only:",
  '{"atoms":[{"type":"' + ATOM_VOCAB + '","conceptHints":[],"quote":"verbatim text","messageId":"m00012","speaker":"tutor|learner|textbook","page":null,"turnIndex":12,"salience":4,"paraphrase":"optional"}]}'
].join("\n");

function extractUserContent(input) {
  var opts = input || {};
  var english = opts.language === "english";
  var lines = headerLines(opts);
  var vocabulary = Array.isArray(opts.vocabulary) ? opts.vocabulary.slice(0, 60) : [];
  if (vocabulary.length) {
    lines.push(english
      ? "Concept names from this course (reuse one of them in conceptHints when it fits your slice; otherwise use your own accurate wording):"
      : "本课程的概念名（片段对得上哪个，就用哪个填进 conceptHints；都对不上就自己写准确的说法）：");
    lines.push(vocabulary.join("、"));
    lines.push("");
  }
  return lines.concat([
    english ? "Transcript (every line starts with its message id):" : "课堂原文（每行开头是消息编号）：",
    "",
    opts.transcript || ""
  ]).join("\n");
}

// ---- Stage 2: concept alignment ------------------------------------------

var ALIGN_ZH = [
  "你负责把证据原子组织成一份「值得写档案」的概念计划。",
  "",
  "优先使用给定的 concept graph / KB 概念 ID 和别名；不要发明新 ID。",
  "核心概念控制在 6-10 个；其余放 supporting 或 deferred。",
  "每个核心概念必须给出：conceptId、title、atomIds、reason、prerequisites。",
  "合并同一概念的不同说法；不要为了覆盖而拆卡。",
  "只输出 JSON。"
].join("\n");

var ALIGN_EN = [
  "You turn evidence atoms into a plan of concepts that are worth writing a dossier for.",
  "",
  "Prefer the given concept graph / KB concept ids and aliases; do not invent new ids.",
  "Keep 6-10 core concepts; everything else goes to supporting or deferred.",
  "Every core concept needs: conceptId, title, atomIds, reason, prerequisites.",
  "Merge the different names of one concept; do not split a card to raise coverage.",
  "Output JSON only."
].join("\n");

function alignUserContent(input) {
  var opts = input || {};
  var english = opts.language === "english";
  return headerLines(opts).concat([
    english ? "Evidence atoms:" : "证据原子：",
    JSON.stringify(opts.atoms || [], null, 2),
    "",
    english ? "Concept graph / KB candidates:" : "概念图谱 / 知识库候选：",
    JSON.stringify(opts.candidates || [], null, 2),
    "",
    english
      ? "Only decide the merges and the core set that the deterministic pass could not decide. Return {\"merges\":[...],\"core\":[...],\"supporting\":[...],\"deferred\":[...]}. Return {} when there is nothing to decide."
      : "只处理确定性阶段无法决定的合并与核心集合。返回 {\"merges\":[...],\"core\":[...],\"supporting\":[...],\"deferred\":[...]}；没有需要决定的就不输出内容。"
  ]).join("\n");
}

// ---- Stage 3: dossier writer ---------------------------------------------

var DOSSIER_ZH = [
  "你是一名课程笔记编辑，正在为一个核心概念写「复习档案」，不是写课堂摘要。",
  "",
  "只使用给出的证据。每个机制步骤、例子、对比、误区都必须能指回 evidenceId。",
  "没有证据的槽位填 null，并把槽位名写进 gaps；不要用空话填充。",
  "",
  "oneLine 回答「是什么」；why 回答「为什么值得学」；mechanism 回答「怎么运作」；",
  "workedExample 必须是课堂/教材里真实出现过的代码或例子，不得自己新写代码；",
  "contrast 必须点名课堂里出现过的相邻概念；misconception 只写学习者真的说过的错误理解；",
  "learnerVoice 必须逐字引用；checks 出 1-2 道能立即自测的题，答案要能从档案推出。",
  "如果证据少于 3 条且没有教材卡片，只写 oneLine + gaps，不要编造。",
  "",
  "槽位写法：",
  "- oneLine：「X 是……；它解决……；边界是……」",
  "- why：从课堂的真实卡点、对比或动机出发",
  "- mechanism：编号步骤，每步一个动作，条件单列",
  "- workedExample：代码 + 输出 + 一句解释",
  "- contrast：「A 与 B 的分界是……；相同点是……」",
  "- misconception：「学习者原以为……；实际……；证据……」",
  "- learnerVoice：逐字引用 + 它说明了什么",
  "- checks：可回答、可判断、不是 yes/no",
  "",
  "禁止使用「本概念很重要」「这是本章重点」「需要重点掌握」「在实际开发中非常有用」这类空话。",
  "",
  "只输出 JSON：",
  '{"conceptId":"...","title":"...","aliases":[],"oneLine":"...","why":"...",',
  '"mechanism":{"summary":"...","steps":[{"text":"...","evidenceIds":["ev_000001"]}],"conditions":[]},',
  '"workedExample":{"code":"...","output":"...","note":"..."},',
  '"contrast":[{"withConcept":"...","boundary":"...","similarity":"...","evidenceIds":[]}],',
  '"misconception":{"learnerBelief":"...","correction":"...","evidenceIds":[]},',
  '"learnerVoice":[{"quote":"...","messageId":"m00012","note":"..."}],',
  '"textbookAnchor":{"page":59,"original":"...","translation":"..."},',
  '"checks":[{"prompt":"...","answer":"...","rubric":"...","difficulty":2}],',
  '"sources":[{"messageId":"m00012","quote":"..."}],"gaps":[],"confidence":0.8}'
].join("\n");

var DOSSIER_EN = [
  "You are a course-notes editor writing a revision dossier for one core concept — not a class summary.",
  "",
  "Use only the evidence you are given. Every mechanism step, example, contrast and misconception must point back at an evidenceId.",
  "A slot with no evidence is null, and the slot name goes into gaps; never fill it with a generality.",
  "",
  "oneLine answers \"what is it\"; why answers \"why it is worth learning\"; mechanism answers \"how it works\";",
  "workedExample must be code or an example that really appeared in the class or the textbook — never newly written code;",
  "contrast must name a neighbouring concept that appeared in the class; misconception only records an error the learner really made;",
  "learnerVoice must be quoted verbatim; checks are 1-2 questions the learner can answer right now, with an answer derivable from the dossier.",
  "If there are fewer than 3 atoms and no textbook card, write only oneLine + gaps; do not invent.",
  "",
  "How to write each slot:",
  "- oneLine: \"X is ...; it solves ...; the boundary is ...\"",
  "- why: start from the real sticking point, contrast or motivation of the class",
  "- mechanism: numbered steps, one action each, conditions listed separately",
  "- workedExample: code + output + one sentence of explanation",
  "- contrast: \"the line between A and B is ...; what they share is ...\"",
  "- misconception: \"the learner thought ...; actually ...; evidence ...\"",
  "- learnerVoice: the verbatim quote + what it shows",
  "- checks: answerable, judgeable, not yes/no",
  "",
  "Never write filler such as \"this concept is very important\" or \"this is a key point of the chapter\".",
  "",
  "Output JSON only."
].join("\n");

function dossierUserContent(input) {
  var opts = input || {};
  var english = opts.language === "english";
  var lines = headerLines(opts);
  lines.push(english ? "Concept:" : "概念：");
  lines.push(JSON.stringify({
    conceptId: opts.conceptId,
    title: opts.title,
    aliases: opts.aliases || [],
    prerequisites: opts.prerequisites || [],
    reason: opts.reason || ""
  }, null, 2));
  lines.push("");
  lines.push(english ? "Evidence atoms (quote is verbatim; cite their atomId):" : "证据原子（quote 为逐字原文，请引用其 atomId）：");
  lines.push(JSON.stringify(opts.atoms || [], null, 2));
  if (opts.peers && opts.peers.length) {
    lines.push("");
    lines.push(english ? "Neighbouring concepts (for contrast — only use ones that appeared in the class):" : "相邻概念（用于对比，只能用课堂上出现过的）：");
    lines.push(JSON.stringify(opts.peers, null, 2));
  }
  if (opts.textbookCard) {
    lines.push("");
    lines.push(english ? "Textbook card:" : "教材卡片：");
    lines.push(JSON.stringify(opts.textbookCard, null, 2));
  }
  lines.push("");
  lines.push(english
    ? "Write the dossier for this one concept."
    : "只写这一个概念的档案。");
  return lines.join("\n");
}

// ---- Stage 3b: targeted dossier repair ------------------------------------

var REPAIR_ZH = [
  "你刚才写的概念档案没有通过校验。下面给出原始证据和你写坏的 JSON。",
  "",
  "只做定向修复：",
  "1. 引用校验失败的字段：quote 必须逐字复制证据里的原文，messageId 必须来自证据；",
  "2. 缺少必填槽位：证据支持就补上，证据不支持就填 null 并写进 gaps；",
  "3. 不要新增证据里没有的内容；不要改写已经正确的部分。",
  "",
  "只输出修复后的完整档案 JSON。"
].join("\n");

var REPAIR_EN = [
  "The concept dossier you just wrote failed validation. Below are the original evidence and your invalid JSON.",
  "",
  "Apply a targeted repair only:",
  "1. Fix citation fields: a quote must copy the evidence verbatim and the messageId must come from the evidence;",
  "2. Fill missing required slots when the evidence supports them, otherwise set them to null and list them in gaps;",
  "3. Add nothing that is not in the evidence and do not change what is already correct.",
  "",
  "Output ONLY the repaired dossier JSON."
].join("\n");

function repairUserContent(input) {
  var opts = input || {};
  return [
    "# evidence",
    JSON.stringify(opts.atoms || [], null, 2),
    "",
    "# problems",
    (opts.problems || []).join("\n"),
    "",
    "# invalid dossier",
    String(opts.raw || "").slice(0, 12000)
  ].join("\n");
}

// ---- Stage 4: lesson composition ------------------------------------------

var COMPOSE_ZH = [
  "你负责把若干份概念档案组装成一节课的笔记抬头。",
  "",
  "只使用档案里已经出现的内容，不要引入新的概念。",
  "lesson.oneLine 说明「这节课把什么推进到哪里」，不要写「围绕 X 展开」。",
  "lesson.narrative 三段：起点（从哪开始）、卡点（学习者在哪里犹豫/答错/修正）、收束（最后形成什么区分、什么还没解决）；每个转折都要引用真实的 messageId。",
  "lesson.narrative 全文 250-400 字，写长了等于没写。",
  "",
  "lesson.trajectory 把 narrative 拆成 3-5 个学习轨迹片段：phase 取 start|stuck|land|extend；",
  "每段一个 title（不超过 12 字）、一段 text（不超过 80 字）、messageIds 引用真实消息。",
  "trajectory 与 narrative 说的是同一节课，不得出现 narrative 里没有的内容。",
  "",
  "lesson.keyPoints 写 3-5 条本课要点：每条一句话（不超过 40 字），说清「学完应该记住什么」，",
  "并绑定到档案里的 conceptId；不要写「本课很重要」这类空话。",
  "",
  "lesson.insights 写 2-3 条领悟：优先从学习者自己说出的机制和真实纠正里来；",
  "每条注明 source（learner=学习者自己说出的、correction=纠正之后明白的、tutor=伙伴点拨的）和 messageId；",
  "没有真实来源的领悟不要写。",
  "",
  "openQuestions 只从证据里的未决问题来，每条写清「为什么还没解决」。",
  "learnerProfile：strengths 是学习者答对或自己说出的机制；misconceptions 是真实出现过的错误理解；nextSteps 是 2-3 个具体动作。",
  "",
  "只输出 JSON。"
].join("\n");

var COMPOSE_EN = [
  "You assemble several concept dossiers into the header of one lesson note.",
  "",
  "Use only what the dossiers contain; do not introduce new concepts.",
  "lesson.oneLine says where the lesson advanced things to, not \"this lesson covered X\".",
  "lesson.narrative has three parts: the starting point, the sticking point (where the learner hesitated, erred or corrected), and the landing point (what distinction was reached and what is still open); every turn must cite a real messageId.",
  "Keep lesson.narrative between 250 and 400 characters; a longer story is a story nobody reads.",
  "",
  "lesson.trajectory splits the narrative into 3-5 journey segments: phase is start|stuck|land|extend;",
  "each segment has a title (12 characters at most), a text (80 characters at most) and messageIds citing real messages.",
  "The trajectory tells the same lesson as the narrative and may contain nothing the narrative does not say.",
  "",
  "lesson.keyPoints holds 3-5 takeaways: one sentence each (40 characters at most), saying what the learner",
  "should remember after the lesson, each bound to a conceptId from the dossiers; no filler such as \"this lesson is important\".",
  "",
  "lesson.insights holds 2-3 insights: prefer the mechanisms the learner stated themselves and real corrections;",
  "each one names a source (learner = stated by the learner, correction = understood after a correction, tutor = the companion's pointer) and a messageId;",
  "never write an insight without a real source.",
  "",
  "openQuestions come only from the evidence's open questions, each with why it is still open.",
  "learnerProfile: strengths are what the learner got right or stated themselves; misconceptions are errors that really happened; nextSteps are 2-3 concrete actions.",
  "",
  "Output JSON only."
].join("\n");

function composeUserContent(input) {
  var opts = input || {};
  var english = opts.language === "english";
  return headerLines(opts).concat([
    english ? "Dossiers:" : "概念档案：",
    JSON.stringify(opts.dossiers || [], null, 2),
    "",
    english ? "Open-question evidence:" : "未决问题证据：",
    JSON.stringify(opts.openQuestions || [], null, 2),
    "",
    english ? "Learner evidence:" : "学习者证据：",
    JSON.stringify(opts.learnerEvidence || [], null, 2),
    "",
    english
      ? "Output {\"lesson\":{\"title\":\"...\",\"oneLine\":\"...\",\"narrative\":\"...\",\"mentalModel\":[{\"conceptId\":\"...\",\"relation\":\"...\"}],\"trajectory\":[{\"phase\":\"start|stuck|land|extend\",\"title\":\"...\",\"text\":\"...\",\"messageIds\":[\"m00012\"]}],\"keyPoints\":[{\"text\":\"...\",\"conceptId\":\"...\"}],\"insights\":[{\"text\":\"...\",\"source\":\"learner|correction|tutor\",\"messageId\":\"m00012\",\"conceptId\":\"...\"}]},\"openQuestions\":[{\"question\":\"...\",\"reason\":\"...\"}],\"learnerProfile\":{\"strengths\":[],\"misconceptions\":[{\"belief\":\"...\",\"corrected\":true}],\"nextSteps\":[]}}"
      : "输出 {\"lesson\":{\"title\":\"...\",\"oneLine\":\"...\",\"narrative\":\"...\",\"mentalModel\":[{\"conceptId\":\"...\",\"relation\":\"...\"}],\"trajectory\":[{\"phase\":\"start|stuck|land|extend\",\"title\":\"...\",\"text\":\"...\",\"messageIds\":[\"m00012\"]}],\"keyPoints\":[{\"text\":\"...\",\"conceptId\":\"...\"}],\"insights\":[{\"text\":\"...\",\"source\":\"learner|correction|tutor\",\"messageId\":\"m00012\",\"conceptId\":\"...\"}]},\"openQuestions\":[{\"question\":\"...\",\"reason\":\"...\"}],\"learnerProfile\":{\"strengths\":[],\"misconceptions\":[{\"belief\":\"...\",\"corrected\":true}],\"nextSteps\":[]}}"
  ]).join("\n");
}

// ---- Stage 5: sampled claim judge -----------------------------------------

var JUDGE_ZH = [
  "你判断若干条笔记断言是否真的被证据支持。",
  "",
  "逐条回答：给出的证据里有没有对应的事实支持它？",
  "忠实的概括算支持——不要求逐字相同，但事实必须对得上。",
  "证据可能是教材的英文原文，断言是你写的中文摘要：只要事实对得上，就算支持，不要因为语言不同就判不支持。",
  "只有两种情况算不支持：证据里根本没有对应内容，或者断言与证据矛盾。",
  "",
  "只输出 JSON：{\"verdicts\":[{\"claim\":\"原断言\",\"supported\":true,\"reason\":\"一句话\"}]}"
].join("\n");

var JUDGE_EN = [
  "You judge whether several note claims are actually supported by the evidence.",
  "",
  "Answer each one: do the facts in the evidence support it?",
  "A faithful paraphrase counts as support — it does not have to be word for word, but the facts must line up.",
  "The evidence may be an English textbook quote while the claim is a Chinese summary: if the facts line up, that is support — do not mark it unsupported because the wording differs.",
  "Only two things count as unsupported: the evidence has nothing corresponding, or the claim contradicts it.",
  "",
  "Output JSON only: {\"verdicts\":[{\"claim\":\"the original claim\",\"supported\":true,\"reason\":\"one sentence\"}]}"
].join("\n");

function judgeUserContent(input) {
  var opts = input || {};
  var claims = Array.isArray(opts.claims) && opts.claims.length
    ? opts.claims
    : [String(opts.claim || "")];
  return [
    "# claims",
    claims.map(function (claim, index) { return (index + 1) + ". " + String(claim || ""); }).join("\n"),
    "",
    "# evidence",
    JSON.stringify(opts.evidence || [], null, 2)
  ].join("\n");
}

// ---- Stage 6: review builder ----------------------------------------------

var REVIEW_ZH = [
  "你为概念档案出复习题。",
  "",
  "每个概念出 1-2 道题；优先用档案里的 checks，不够时再按类型补齐。",
  "recall 从 oneLine 出；explain 从 why/mechanism 出；apply 从 workedExample 出；discriminate 从 contrast/misconception 出；transfer 从 mechanism 的条件出。",
  "答案必须能从档案推出，不能写「见笔记」；同一概念不要重复同一种类型。",
  "",
  "只输出 JSON：{\"items\":[{\"conceptId\":\"...\",\"type\":\"" + REVIEW_VOCAB + "\",\"prompt\":\"...\",\"answer\":\"...\",\"rubric\":\"...\",\"difficulty\":2,\"sourceMessageIds\":[]}]}"
].join("\n");

var REVIEW_EN = [
  "You write revision questions for concept dossiers.",
  "",
  "Produce 1-2 items per concept; prefer the dossier's own checks and top them up by type when there are not enough.",
  "recall comes from oneLine; explain from why/mechanism; apply from workedExample; discriminate from contrast/misconception; transfer from the mechanism's conditions.",
  "Every answer must be derivable from the dossier and must not say \"see the notes\"; do not repeat one type for the same concept.",
  "",
  "Output JSON only."
].join("\n");

function reviewUserContent(input) {
  var opts = input || {};
  return headerLines(opts).concat([
    english(opts) ? "Dossiers:" : "概念档案：",
    JSON.stringify(opts.dossiers || [], null, 2)
  ]).join("\n");
}

function english(opts) {
  return (opts || {}).language === "english";
}

var SYSTEMS = {
  extract: { chinese: EXTRACT_ZH, "chinese-traditional": EXTRACT_ZH, english: EXTRACT_EN },
  align: { chinese: ALIGN_ZH, "chinese-traditional": ALIGN_ZH, english: ALIGN_EN },
  dossier: { chinese: DOSSIER_ZH, "chinese-traditional": DOSSIER_ZH, english: DOSSIER_EN },
  repair: { chinese: REPAIR_ZH, "chinese-traditional": REPAIR_ZH, english: REPAIR_EN },
  compose: { chinese: COMPOSE_ZH, "chinese-traditional": COMPOSE_ZH, english: COMPOSE_EN },
  judge: { chinese: JUDGE_ZH, "chinese-traditional": JUDGE_ZH, english: JUDGE_EN },
  review: { chinese: REVIEW_ZH, "chinese-traditional": REVIEW_ZH, english: REVIEW_EN }
};

function systemFor(stage, language) {
  var table = SYSTEMS[stage] || SYSTEMS.dossier;
  return (table[language] || table.chinese) + languageSuffix(language);
}

module.exports = {
  PROMPT_VERSION: PROMPT_VERSION,
  ATOM_VOCAB: ATOM_VOCAB,
  REVIEW_VOCAB: REVIEW_VOCAB,
  systemFor: systemFor,
  languageSuffix: languageSuffix,
  extractUserContent: extractUserContent,
  alignUserContent: alignUserContent,
  dossierUserContent: dossierUserContent,
  repairUserContent: repairUserContent,
  composeUserContent: composeUserContent,
  judgeUserContent: judgeUserContent,
  reviewUserContent: reviewUserContent
};
