(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.__SOCRATOPIA_NOTE_V4__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // post-class-note-v4.js — the reading and review surface of a 2.0 concept
  // dossier note (design §8).
  //
  // Why a standalone client module instead of React components: this repo has
  // no source tree — the frontend is compiled webpack output.  A hand-written
  // module under resources/server/public/ is ordinary source (the selection
  // dock lives there too), so the whole §8 behaviour is readable, testable
  // with `node --check` and covered by a co-located smoke test.  The compiled
  // chunk only has to hand over the note and the request context.
  //
  // One rule from the design that this file must not break:
  //   * §8.9 安全 — model output reaches innerHTML only through the app's own
  //     renderer (`window.__SOCRATOPIA_MARKDOWN_HTML__`, a sanitised markdown
  //     + KaTeX pipeline whose last stage keeps allowDangerousHtml:false).
  //     Everything else goes through textContent or the escaping markdown
  //     helper below; the plain-text fallback is painted first and stays if
  //     the renderer is absent or rejects.
  //
  // v4.5 (2026-12-02, owner feedback): review exit no longer throws (the key
  // handler is scoped to the open session), the stale "回到原文" links are
  // gone, evidence ids (`ev_…`) are stripped, and LaTeX is rendered through
  // the app pipeline when it is available.  Self-check answers became a
  // numbered editorial disclosure instead of a bare text link.
  //
  // v4.4 (2026-12-01, owner direction): the surface is a reading document,
  // not a dashboard.  The owner reviews concepts — so the page is one
  // column: a masthead (title + the note's one-line abstract), numbered
  // concept sections, a colophon that holds the only two actions (start
  // reviewing / leave), and nothing else.  No banner, no metric strip, no
  // table of contents, no card boxes, no page background of its own: the
  // app's own canvas shows through and only a hairline separates sections.
  // The trajectory / key-points / hub-map / insights / open-question /
  // supporting / profile blocks stay in the note data, off the screen.
  // The data still lives in the note; the review session and PDF keep
  // their job.
  //
  // v4.2 (2026-11-30): the surface grows the blocks the v4.5 pipeline writes —
  // a phase-based learning trajectory, lesson key points, sourced insights,
  // open questions that carry their anchor back to the classroom, and a
  // hub-and-spoke concept area built around the central concept.  Every block
  // degrades to the v4.1 shape when the note has no v4.5 fields.
  //
  // Copy lives in the COPY table; the keys map to the i18n namespace
  // `concept.review.v4.*` (zh + english side by side, never a hardcoded
  // string in the markup).

  var UI_VERSION = "post-class-note-ui-v4.6";

  // ------------------------------------------------------------------ copy

  var COPY = {
    chinese: {
      incomplete: "这节笔记还不完整",
      incompleteBody: "{n} 个概念缺少课堂证据：{titles}",
      kept: "已保留现有内容，并标记为“待补充”。",
      viewGaps: "查看缺口",
      refill: "补充这一节",
      refilling: "正在补充…",
      refillFailed: "补充失败，重试",
      missing: "缺少：{slots}",
      sectionGap: "这一节的课堂讲解还没补全",
      conceptCount: "{count} 个概念",
      missingKept: "缺少：{slots}。已保留现有内容。",
      expand: "展开机制与例子",
      collapse: "收起",
      expandAll: "展开全部",
      collapseAll: "收起全部",
      startReview: "开始复习",
      exportPdf: "导出 PDF",
      coreConcepts: "核心概念",
      evidenceUse: "证据利用",
      todo: "待补充",
      concepts: "个概念",
      story: "这节课的经过",
      trajectory: "学习轨迹",
      keyPoints: "本课要点",
      insights: "这节课的领悟",
      insightLearner: "你自己说出的",
      insightCorrection: "纠正之后",
      insightTutor: "伙伴点拨",
      phaseStart: "起点",
      phaseStuck: "卡点",
      phaseLand: "收束",
      phaseExtend: "延伸",
      mental: "概念地图",
      hubCenter: "核心",
      groupContrast: "与核心对比",
      groupExtends: "由核心展开",
      groupFoundation: "前置基础",
      groupRelated: "相关概念",
      kindContrast: "对比",
      kindExtends: "展开",
      kindFoundation: "前置",
      kindRelated: "相关",
      openWhy: "为什么还没解决",
      relatedConcept: "相关概念",
      jumpBack: "回到课堂",
      tierDeferred: "带过",
      supporting: "其他学到的",
      openQuestions: "还没想明白的",
      learnerProfile: "你的表现",
      strengths: "你讲对了",
      misconceptions: "你卡住的地方",
      nextSteps: "下一步",
      checks: "自测",
      showAnswer: "显示答案",
      answer: "参考答案",
      rubric: "评分要点",
      next: "下一题",
      nextDue: "下次复习：{when}",
      backToNote: "回到档案",
      againToday: "今天再看一次",
      reviewDone: "这一轮复习完成",
      reviewDoneBody: "你复习了 {count} 题。",
      weakest: "最需要再看的概念",
      ratingDistribution: "自评分布",
      exitConfirm: "要退出复习吗？这一轮的进度会保存。",
      exit: "退出复习",
      cancel: "继续复习",
      progress: "{index} / {total}",
      scope: "范围",
      scopeAll: "本课全部",
      scopeWeak: "薄弱概念",
      scopeUnmastered: "仅未掌握",
      order: "顺序",
      orderConcept: "概念顺序",
      orderRandom: "随机",
      start: "开始",
      estimated: "{count} 题 · 约 {minutes} 分钟",
      noItems: "这一节还没有复习题。",
      confidenceHigh: "证据充分",
      confidenceMid: "证据一般",
      confidenceLow: "证据偏少",
      evidenceCount: "{n} 条证据",
      learnerVoice: "你当时说的",
      textbook: "教材",
      sources: "来源",
      slotWhy: "为什么值得学",
      slotMechanism: "机制",
      slotExample: "示例",
      slotConfuse: "易混淆",
      slotStuck: "你卡住的地方",
      conceptGap: "补充这段讲解",
      refillHint: "根据这节课的对话记录重新生成这一节的讲解；已经写好的内容会保留，重新生成的段落替换原来的缺口。",
      pdfTitle: "课后笔记",
      pdfPartial: "部分内容待补充",
      pdfAnswers: "复习题答案",
      pdfQuestions: "复习题"
    },
    english: {
      incomplete: "This note is not complete yet",
      incompleteBody: "{n} concepts are missing classroom evidence: {titles}",
      kept: "What is here is kept, and the gaps are marked for follow-up.",
      viewGaps: "See the gaps",
      refill: "Fill this one in",
      refilling: "Filling it in…",
      refillFailed: "Could not fill it in, retry",
      missing: "Missing: {slots}",
      sectionGap: "The class explanation for this section is still missing",
      refillHint: "Regenerate this section's explanation from this lesson's conversation. What is already written stays; the regenerated passage replaces the gap.",
      conceptCount: "{count} concepts",
      missingKept: "Missing: {slots}. What is here is kept.",
      expand: "Show the details",
      collapse: "Collapse",
      expandAll: "Expand all",
      collapseAll: "Collapse all",
      startReview: "Start reviewing",
      exportPdf: "Export PDF",
      coreConcepts: "Core concepts",
      evidenceUse: "Evidence used",
      todo: "To fill in",
      concepts: "concepts",
      story: "How the lesson went",
      trajectory: "Learning journey",
      keyPoints: "Key points",
      insights: "What landed",
      insightLearner: "You said it yourself",
      insightCorrection: "After the correction",
      insightTutor: "The companion's pointer",
      phaseStart: "Start",
      phaseStuck: "Sticking point",
      phaseLand: "Landing",
      phaseExtend: "Extension",
      mental: "Concept map",
      hubCenter: "Core",
      groupContrast: "Contrasts with the core",
      groupExtends: "Built on the core",
      groupFoundation: "Foundations",
      groupRelated: "Related concepts",
      kindContrast: "contrast",
      kindExtends: "extends",
      kindFoundation: "foundation",
      kindRelated: "related",
      openWhy: "Why it is still open",
      relatedConcept: "Related concept",
      jumpBack: "Back to the lesson",
      tierDeferred: "In passing",
      supporting: "Also covered",
      openQuestions: "Still open",
      learnerProfile: "How you did",
      strengths: "You got these right",
      misconceptions: "Where you got stuck",
      nextSteps: "Next",
      checks: "Self check",
      showAnswer: "Show the answer",
      answer: "Answer",
      rubric: "What to look for",
      next: "Next question",
      nextDue: "Next review: {when}",
      backToNote: "Back to the note",
      againToday: "See it again today",
      reviewDone: "That is this round",
      reviewDoneBody: "You reviewed {count} questions.",
      weakest: "Worth another look",
      ratingDistribution: "How you rated yourself",
      exitConfirm: "Leave the review? This round is saved.",
      exit: "Leave",
      cancel: "Keep going",
      progress: "{index} / {total}",
      scope: "Scope",
      scopeAll: "Everything",
      scopeWeak: "The shaky ones",
      scopeUnmastered: "Not mastered yet",
      order: "Order",
      orderConcept: "Concept order",
      orderRandom: "Random",
      start: "Start",
      estimated: "{count} questions · about {minutes} min",
      noItems: "This note has no review questions yet.",
      confidenceHigh: "Well evidenced",
      confidenceMid: "Partly evidenced",
      confidenceLow: "Thin evidence",
      evidenceCount: "{n} pieces of evidence",
      learnerVoice: "What you said",
      textbook: "Textbook",
      sources: "Sources",
      slotWhy: "Why it matters",
      slotMechanism: "Mechanism",
      slotExample: "Worked example",
      slotConfuse: "Easy to confuse",
      slotStuck: "Where you got stuck",
      conceptGap: "Fill in this explanation",
      refillHint: "Regenerate this section's explanation from this lesson's conversation. What is already written stays; the regenerated passage replaces the gap.",
      pdfTitle: "Lesson notes",
      pdfPartial: "Part of this note still needs filling in",
      pdfAnswers: "Review answers",
      pdfQuestions: "Review questions"
    }
  };

  function pickLang(lang) {
    var value = String(lang || "").toLowerCase();
    if (value.indexOf("en") === 0) return "english";
    return "chinese";
  }

  function t(lang, key, vars) {
    var table = COPY[pickLang(lang)] || COPY.chinese;
    var text = table[key];
    if (text === undefined) text = (COPY.chinese[key] !== undefined ? COPY.chinese[key] : key);
    if (!vars) return text;
    return String(text).replace(/\{(\w+)\}/g, function (_all, name) {
      return vars[name] === undefined || vars[name] === null ? "" : String(vars[name]);
    });
  }

  // ------------------------------------------------------------------ dom

  function docOf(node) {
    if (!node) return null;
    return node.ownerDocument || (typeof document !== "undefined" ? document : null);
  }

  function el(doc, tag, attrs, children) {
    var node = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === "class") node.className = value;
        else if (key === "text") node.textContent = String(value);
        else if (key.slice(0, 2) === "on") node.addEventListener(key.slice(2).toLowerCase(), value);
        else if (key === "dataset" && typeof value === "object") {
          Object.keys(value).forEach(function (dataKey) { node.dataset[dataKey] = value[dataKey]; });
        } else if (value === true) node.setAttribute(key, "");
        else node.setAttribute(key, String(value));
      });
    }
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === "string" || typeof child === "number" ? doc.createTextNode(String(child)) : child);
    });
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function escapeHtml(text) {
    return String(text === undefined || text === null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Evidence ids are bookkeeping, not reading matter: they stay in the stored
  // dossier but never reach the page.  The model writes them as [ev_x], as
  // （ev_x）, and sometimes bare.
  function cleanProse(text) {
    return String(text)
      .replace(/\s*[（(]\s*ev_[A-Za-z0-9_-]+\s*[）)]/g, "")
      .replace(/\s*\[ev_[A-Za-z0-9_-]+\]/g, "")
      .replace(/\s*[，,]?\s*\bev_[A-Za-z0-9_-]+\b/g, "")
      .replace(/[（(]\s*[）)]/g, "")
      .replace(/[，,]\s*([。；;])/g, "$1")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\s+([，。；：、！？])/g, "$1");
  }

  // A deliberately small markdown subset: bold, inline code, fenced code,
  // bullet lists and paragraphs.  Everything is escaped first, so the result
  // can never become live DOM.
  function inlineNodes(doc, text) {
    var nodes = [];
    var source = String(text === undefined || text === null ? "" : text);
    var pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    var last = 0;
    var match;
    while ((match = pattern.exec(source)) !== null) {
      if (match.index > last) nodes.push(doc.createTextNode(cleanProse(source.slice(last, match.index))));
      var token = match[0];
      if (token.slice(0, 2) === "**") nodes.push(el(doc, "strong", { text: cleanProse(token.slice(2, -2)) }));
      else nodes.push(el(doc, "code", { class: "pcv4__inline-code", text: token.slice(1, -1) }));
      last = match.index + token.length;
    }
    if (last < source.length) nodes.push(doc.createTextNode(cleanProse(source.slice(last))));
    return nodes;
  }

  function markdownNodes(doc, text) {
    var source = String(text === undefined || text === null ? "" : text).replace(/\r\n/g, "\n");
    var blocks = source.split(/\n{2,}/);
    var out = [];
    blocks.forEach(function (block) {
      var trimmed = block.replace(/^\s+|\s+$/g, "");
      if (!trimmed) return;
      var fence = /^```([a-zA-Z0-9+#-]*)\n([\s\S]*?)\n?```$/.exec(trimmed);
      if (fence) {
        out.push(el(doc, "pre", { class: "pcv4__code" }, [el(doc, "code", { text: fence[2] })]));
        return;
      }
      var lines = trimmed.split("\n");
      var isList = lines.every(function (line) { return /^\s*([-*•]|\d+[.)])\s+/.test(line); });
      if (isList) {
        var list = el(doc, "ul", { class: "pcv4__list" });
        lines.forEach(function (line) {
          var item = el(doc, "li", {});
          inlineNodes(doc, line.replace(/^\s*([-*•]|\d+[.)])\s+/, "")).forEach(function (node) { item.appendChild(node); });
          list.appendChild(item);
        });
        out.push(list);
        return;
      }
      var paragraph = el(doc, "p", { class: "pcv4__p" });
      lines.forEach(function (line, index) {
        if (index) paragraph.appendChild(doc.createElement("br"));
        inlineNodes(doc, line).forEach(function (node) { paragraph.appendChild(node); });
      });
      out.push(paragraph);
    });
    return out;
  }

  function appendMarkdown(doc, host, text) {
    markdownNodes(doc, text).forEach(function (node) { host.appendChild(node); });
  }

  // The app already owns a sanitised markdown + KaTeX pipeline
  // (window.__SOCRATOPIA_MARKDOWN_HTML__, installed by the page bundle).  Use it
  // only for text that actually carries math: it renders asynchronously, so the
  // plain fallback is painted first and replaced when the HTML arrives.  The
  // HTML is produced by rehype-stringify with allowDangerousHtml:false, so raw
  // model HTML is already escaped.
  function hasMath(text) {
    var source = String(text === undefined || text === null ? "" : text);
    return /\$[^$\n]+\$/.test(source) || /\$\$[\s\S]+?\$\$/.test(source);
  }

  function appendRich(doc, host, text) {
    var source = String(text === undefined || text === null ? "" : text);
    var render = (typeof window !== "undefined") ? window.__SOCRATOPIA_MARKDOWN_HTML__ : null;
    if (typeof render === "function" && hasMath(source)) {
      appendMarkdown(doc, host, source);
      try {
        render(cleanProse(source)).then(function (html) {
          if (typeof html === "string" && html) {
            host.innerHTML = html;
            if (host.classList) host.classList.add("pcv4__rich");
          }
        }).catch(function () {});
      } catch (error) {
        // The plain fallback is already on screen.
      }
      return;
    }
    appendMarkdown(doc, host, source);
  }

  // ------------------------------------------------------------------ data

  function noteOf(summary) {
    if (!summary || typeof summary !== "object") return null;
    if (summary.note && typeof summary.note === "object" && Array.isArray(summary.note.concepts)) return summary.note;
    if (summary.schemaVersion === 4 && Array.isArray(summary.concepts)) return summary;
    return null;
  }

  function conceptsOf(note) {
    return (note && Array.isArray(note.concepts)) ? note.concepts : [];
  }

  function slotNameOf(gap) {
    var text = String(gap === undefined || gap === null ? "" : gap).trim();
    if (!text) return "";
    var match = /^([^:：]{1,24})[:：]/.exec(text);
    return match ? match[1].trim() : text.slice(0, 24);
  }

  function gapsOfDossier(dossier) {
    var gaps = (dossier && Array.isArray(dossier.gaps)) ? dossier.gaps : [];
    return gaps.map(slotNameOf).filter(Boolean);
  }

  function conceptTitle(dossier, index) {
    if (!dossier) return "";
    if (dossier.title) return String(dossier.title);
    return String(index + 1);
  }

  // ---- v4.5 blocks: the hub, the journey, the takeaways, the insights ----

  var HUB_KINDS = ["contrast", "extends", "foundation", "related"];

  function hubOf(note) {
    var lesson = (note && note.lesson) || {};
    var hub = lesson.conceptHub;
    if (!hub || !hub.centerId) return null;
    var byId = {};
    conceptsOf(note).forEach(function (dossier) { byId[dossier.conceptId] = dossier; });
    if (!byId[hub.centerId]) return null;
    var branches = [];
    (Array.isArray(hub.branches) ? hub.branches : []).forEach(function (branch) {
      if (!branch || !branch.conceptId || !byId[branch.conceptId]) return;
      var kind = String(branch.kind || "related");
      if (HUB_KINDS.indexOf(kind) < 0) kind = "related";
      branches.push({ conceptId: branch.conceptId, kind: kind, relation: String(branch.relation || "") });
    });
    return { centerId: hub.centerId, branches: branches, byId: byId };
  }

  // v4.6: keep the canonical pedagogical order produced by concept-aligner
  // (prerequisites first, then classroom chronological order) instead of
  // reshuffling around the retired conceptHub radial map.
  function orderedConcepts(note) {
    return conceptsOf(note).slice();
  }

  function keyPointsOf(note) {
    var lesson = (note && note.lesson) || {};
    return (Array.isArray(lesson.keyPoints) ? lesson.keyPoints : []).filter(function (point) {
      return point && point.text;
    });
  }

  function trajectoryOf(note) {
    var lesson = (note && note.lesson) || {};
    return (Array.isArray(lesson.trajectory) ? lesson.trajectory : []).filter(function (segment) {
      return segment && segment.text;
    });
  }

  function insightsOf(note) {
    var lesson = (note && note.lesson) || {};
    return (Array.isArray(lesson.insights) ? lesson.insights : []).filter(function (insight) {
      return insight && insight.text;
    });
  }

  function noteHashOf(note) {
    var provenance = (note && note.provenance) || {};
    return String(provenance.sourceHash || "") + "|" + String(provenance.generatedAt || "");
  }

  function noteIdOf(note, fallback) {
    if (note && note.conversationId) return String(note.conversationId);
    return String(fallback || "note");
  }

  function storageKey(noteId, kind) {
    return "post-class-note:" + noteId + ":" + kind;
  }

  function readStore(store, key) {
    try {
      if (!store) return null;
      var raw = store.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  }

  function writeStore(store, key, value) {
    try {
      if (!store) return;
      store.setItem(key, JSON.stringify(value));
    } catch (error) {
      // A full or blocked storage must not break the note.
    }
  }

  function confirmLeave(message) {
    try {
      if (typeof window !== "undefined" && typeof window.confirm === "function") return window.confirm(message);
    } catch (error) {
      return false;
    }
    return false;
  }

  // ------------------------------------------------------------------ mount

  function mount(container, options) {
    var opts = options || {};
    var doc = docOf(container);
    if (!doc) return function () {};
    var summary = opts.summary || null;
    var note = noteOf(summary);
    if (!note) return function () {};

    var lang = pickLang(opts.lang);
    var ctx = opts.ctx || {};
    var store = opts.storage || (typeof localStorage !== "undefined" ? localStorage : null);
    var noteId = noteIdOf(note, ctx.conversationId);
    var hash = noteHashOf(note);

    var state = {
      summary: summary,
      note: note,
      concepts: conceptsOf(note),
      pending: Object.create(null),
      review: null
    };
    var closeReview = null;

    // --- the shell --------------------------------------------------------
    // One column, no boxes: masthead, the concept sequence, a colophon.
    clear(container);
    container.className = (container.className ? container.className + " " : "") + "pcv4";

    var root = el(doc, "div", { class: "pcv4__root" });
    container.appendChild(root);

    var masthead = el(doc, "header", { class: "pcv4__masthead" });
    var body = el(doc, "div", { class: "pcv4__body" });
    var colophon = el(doc, "footer", { class: "pcv4__colophon" });
    root.appendChild(masthead);
    root.appendChild(body);
    root.appendChild(colophon);

    // --- the masthead -----------------------------------------------------
    // A paper title block: the lesson title, then its abstract.  Nothing to
    // click, no counters, no badge wall.
    function renderMasthead() {
      clear(masthead);
      var lesson = state.note.lesson || {};
      masthead.appendChild(el(doc, "h1", { class: "pcv4__title", text: lesson.title || t(lang, "coreConcepts") }));
      if (lesson.oneLine) {
        var abstract = el(doc, "div", { class: "pcv4__abstract" });
        appendRich(doc, abstract, lesson.oneLine);
        masthead.appendChild(abstract);
      }
      // A quiet way in for a long document: the same review session as the
      // colophon, without a button wall at the top.
      if (reviewItems().length) {
        masthead.appendChild(el(doc, "button", {
          type: "button",
          class: "pcv4__start",
          text: t(lang, "startReview"),
          onclick: function () { openReview(); }
        }));
      }
    }

    // --- deep link (§8.3) -------------------------------------------------
    function conceptFromHash() {
      var match = /^#concept-(.+)$/.exec(String((ctx.location && ctx.location.hash) || ""));
      if (!match) return null;
      try { return decodeURIComponent(match[1]); } catch (error) { return match[1]; }
    }

    // --- scroll helpers ---------------------------------------------------
    function cssEscape(value) {
      if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") return CSS.escape(String(value));
      return String(value).replace(/["\\]/g, "\\$&");
    }

    function scrollToConcept(conceptId) {
      if (!conceptId) return;
      var node = container.querySelector('[data-concept-id="' + cssEscape(conceptId) + '"]');
      if (node && node.scrollIntoView) node.scrollIntoView({ block: "start" });
    }

    function conceptTitleOfId(conceptId) {
      var title = "";
      state.concepts.forEach(function (dossier) {
        if (dossier.conceptId === conceptId) title = conceptTitle(dossier, 0);
      });
      return title;
    }

    // --- one concept section (paper typesetting, v4.4) ---------------------
    // A numbered section of a reading document: number + title on one line,
    // the lead line below, then the dossier slots in reading order.  Nothing
    // is collapsed and nothing is boxed — the reader asked for a document,
    // not a dashboard.
    function renderCard(dossier, index) {
      var id = String(dossier.conceptId || index);
      var OPTIONAL_GAP_SLOTS = { contrast: true, misconception: true, learnerVoice: true, textbookAnchor: true };
      var rawGaps = gapsOfDossier(dossier);
      var hasMechanism = !!(dossier.mechanism && Array.isArray(dossier.mechanism.steps) && dossier.mechanism.steps.length);
      var gaps = [];
      if (dossier.status === "stub") {
        gaps = rawGaps.length ? rawGaps : ["stub"];
      } else if (dossier.status === "thin") {
        // Classroom only mentioned this concept briefly — retrying the same
        // transcript cannot invent missing lecture evidence, so do not nag.
        gaps = [];
      } else {
        gaps = rawGaps.filter(function (entry) {
          var slot = String(entry || "").split(/[:：]/)[0].trim();
          if (OPTIONAL_GAP_SLOTS[slot]) return false;
          // If the concept already explains its mechanism and simply has no
          // code example in class, do not flag workedExample as unfinished.
          if (slot === "workedExample" && hasMechanism && !dossier.workedExample) return false;
          return true;
        });
      }
      var pendingState = state.pending[id];
      var pending = !!(pendingState && pendingState.promise);
      var failed = !!(pendingState && pendingState.error);

      var card = el(doc, "article", {
        class: "pcv4__concept",
        id: "concept-" + id,
        dataset: { conceptId: id }
      });

      var head = el(doc, "header", { class: "pcv4__concept-head" });
      head.appendChild(el(doc, "h2", { class: "pcv4__concept-title" }, [
        el(doc, "span", { class: "pcv4__concept-num", "aria-hidden": "true", text: String(index + 1) }),
        el(doc, "span", { class: "pcv4__concept-name", text: conceptTitle(dossier, index) })
      ]));
      card.appendChild(head);

      var oneLine = el(doc, "div", { class: "pcv4__lead" });
      appendRich(doc, oneLine, dossier.oneLine || "");
      card.appendChild(oneLine);

      var cardBody = el(doc, "div", {
        class: "pcv4__concept-body",
        id: "pcv4-body-" + id
      });
      cardBody.appendChild(renderCardBody(doc, dossier));
      card.appendChild(cardBody);

      // The gap line stays actionable but says only what the reader needs:
      // this section is unfinished, plus the refill button.
      if (gaps.length) {
        var gapLine = el(doc, "p", { class: "pcv4__concept-gaps" });
        gapLine.appendChild(el(doc, "span", { text: t(lang, "sectionGap") }));
        var refillButton = el(doc, "button", {
          type: "button",
          class: "pcv4__link",
          title: t(lang, "refillHint"),
          text: pending ? t(lang, "refilling") : (failed ? t(lang, "refillFailed") : t(lang, "conceptGap")),
          disabled: pending,
          onclick: function () { refill(id); }
        });
        gapLine.appendChild(refillButton);
        card.appendChild(gapLine);
      }

      return card;
    }

    function section(title, node) {
      var host = el(doc, "section", { class: "pcv4__slot" });
      host.appendChild(el(doc, "h4", { class: "pcv4__slot-label", text: title }));
      host.appendChild(node);
      return host;
    }

    function renderCardBody(doc, dossier) {
      var host = el(doc, "div", { class: "pcv4__slots" });

      if (dossier.why) {
        var why = el(doc, "div", { class: "pcv4__prose" });
        appendRich(doc, why, dossier.why);
        host.appendChild(section(t(lang, "slotWhy"), why));
      }

      if (dossier.mechanism && Array.isArray(dossier.mechanism.steps) && dossier.mechanism.steps.length) {
        var steps = el(doc, "ol", { class: "pcv4__steps" });
        dossier.mechanism.steps.forEach(function (step) {
          var item = el(doc, "li", { class: "pcv4__step" });
          item.appendChild(el(doc, "span", { class: "pcv4__step-dot", "aria-hidden": "true" }));
          var text = el(doc, "div", { class: "pcv4__step-text" });
          appendRich(doc, text, (step && step.text) || "");
          item.appendChild(text);
          steps.appendChild(item);
        });
        host.appendChild(section(t(lang, "slotMechanism"), steps));
      }

      if (dossier.workedExample) {
        var example = el(doc, "div", { class: "pcv4__example" });
        var exampleCode = String(dossier.workedExample.code || "");
        if (exampleCode) {
          if (/^\s*\$\$[\s\S]*\$\$\s*$/.test(exampleCode)) {
            var codeMath = el(doc, "div", { class: "pcv4__math pcv4__math--block" });
            appendRich(doc, codeMath, exampleCode);
            example.appendChild(codeMath);
          } else {
            example.appendChild(el(doc, "pre", { class: "pcv4__code" }, [el(doc, "code", { text: exampleCode })]));
          }
        }
        var exampleOutput = String(dossier.workedExample.output || "");
        if (exampleOutput) {
          if (/^\s*\$\$[\s\S]*\$\$\s*$/.test(exampleOutput)) {
            var outputMath = el(doc, "div", { class: "pcv4__math pcv4__math--block" });
            appendRich(doc, outputMath, exampleOutput);
            example.appendChild(outputMath);
          } else {
            example.appendChild(el(doc, "pre", { class: "pcv4__code pcv4__code--output" }, [el(doc, "code", { text: exampleOutput })]));
          }
        }
        if (dossier.workedExample.explanation) {
          var explain = el(doc, "div", { class: "pcv4__prose" });
          appendRich(doc, explain, dossier.workedExample.explanation);
          example.appendChild(explain);
        }
        host.appendChild(section(t(lang, "slotExample"), example));
      }

      if (Array.isArray(dossier.contrast) && dossier.contrast.length) {
        var table = el(doc, "table", { class: "pcv4__compare" });
        var tbody = el(doc, "tbody", {});
        dossier.contrast.slice(0, 3).forEach(function (pair) {
          var row = el(doc, "tr", {});
          var left = el(doc, "td", { class: "pcv4__compare-left" });
          appendRich(doc, left, (pair && (pair.withConcept || pair.concept || pair.left || pair.name)) || "");
          var right = el(doc, "td", { class: "pcv4__compare-right" });
          appendRich(doc, right, (pair && (pair.boundary || pair.right || pair.detail)) || "");
          row.appendChild(left);
          row.appendChild(right);
          tbody.appendChild(row);
        });
        table.appendChild(tbody);
        host.appendChild(section(t(lang, "slotConfuse"), table));
      }

      if (dossier.misconception) {
        var mis = el(doc, "div", { class: "pcv4__misconception" });
        if (dossier.misconception.learnerBelief) {
          var belief = el(doc, "blockquote", { class: "pcv4__quote" });
          appendRich(doc, belief, String(dossier.misconception.learnerBelief));
          mis.appendChild(belief);
        }
        if (dossier.misconception.correction) {
          var correction = el(doc, "div", { class: "pcv4__prose" });
          appendRich(doc, correction, dossier.misconception.correction);
          mis.appendChild(correction);
        }
        host.appendChild(section(t(lang, "slotStuck"), mis));
      }

      if (Array.isArray(dossier.learnerVoice) && dossier.learnerVoice.length) {
        var voice = el(doc, "ul", { class: "pcv4__voices" });
        dossier.learnerVoice.slice(0, 3).forEach(function (item) {
          var line = el(doc, "li", { class: "pcv4__voice" });
          var voiceQuote = el(doc, "blockquote", { class: "pcv4__quote" });
          appendRich(doc, voiceQuote, String((item && item.quote) || ""));
          line.appendChild(voiceQuote);
          voice.appendChild(line);
        });
        host.appendChild(section(t(lang, "learnerVoice"), voice));
      }

      if (dossier.textbookAnchor) {
        var anchor = el(doc, "div", { class: "pcv4__anchor" });
        if (dossier.textbookAnchor.page !== undefined && dossier.textbookAnchor.page !== null) {
          anchor.appendChild(el(doc, "div", { class: "pcv4__meta", text: "p. " + dossier.textbookAnchor.page }));
        }
        if (dossier.textbookAnchor.original) {
          var original = el(doc, "div", { class: "pcv4__anchor-original" });
          appendRich(doc, original, dossier.textbookAnchor.original);
          anchor.appendChild(original);
        }
        if (dossier.textbookAnchor.translation) {
          var translation = el(doc, "div", { class: "pcv4__anchor-translation" });
          appendRich(doc, translation, dossier.textbookAnchor.translation);
          anchor.appendChild(translation);
        }
        host.appendChild(section(t(lang, "textbook"), anchor));
      }

      if (Array.isArray(dossier.checks) && dossier.checks.length) {
        var checks = el(doc, "div", { class: "pcv4__checks" });
        dossier.checks.slice(0, 2).forEach(function (check, checkIndex) {
          var item = el(doc, "div", { class: "pcv4__check" });
          item.appendChild(el(doc, "span", {
            class: "pcv4__check-index",
            "aria-hidden": "true",
            text: String(checkIndex + 1).padStart(2, "0")
          }));
          var main = el(doc, "div", { class: "pcv4__check-main" });
          var prompt = el(doc, "div", { class: "pcv4__check-prompt" });
          appendRich(doc, prompt, String((check && check.prompt) || ""));
          main.appendChild(prompt);

          var answerId = "pcv4-answer-" + (dossier.id || "concept") + "-" + checkIndex;
          var answer = el(doc, "div", { class: "pcv4__check-answer", id: answerId, hidden: true });
          answer.appendChild(el(doc, "div", { class: "pcv4__check-answer-label", text: t(lang, "answer") }));
          var answerText = el(doc, "div", { class: "pcv4__prose" });
          appendRich(doc, answerText, (check && check.answer) || "");
          answer.appendChild(answerText);
          if (check && check.rubric) {
            var rubric = el(doc, "div", { class: "pcv4__meta" });
            appendRich(doc, rubric, check.rubric);
            answer.appendChild(rubric);
          }

          var answerToggle = el(doc, "button", {
            type: "button",
            class: "pcv4__answer-toggle",
            "aria-expanded": "false",
            "aria-controls": answerId
          });
          var answerToggleText = el(doc, "span", { class: "pcv4__answer-toggle-text", text: t(lang, "showAnswer") });
          answerToggle.appendChild(answerToggleText);
          answerToggle.appendChild(el(doc, "span", { class: "pcv4__chevron", "aria-hidden": "true" }));
          answerToggle.addEventListener("click", function () {
            var opening = answer.hasAttribute("hidden");
            if (opening) answer.removeAttribute("hidden");
            else answer.setAttribute("hidden", "");
            answerToggle.setAttribute("aria-expanded", opening ? "true" : "false");
            if (opening) answerToggle.classList.add("is-open");
            else answerToggle.classList.remove("is-open");
            answerToggleText.textContent = opening ? t(lang, "collapse") : t(lang, "showAnswer");
          });

          main.appendChild(answerToggle);
          main.appendChild(answer);
          item.appendChild(main);
          checks.appendChild(item);
        });
        host.appendChild(section(t(lang, "checks"), checks));
      }

      if (Array.isArray(dossier.sources) && dossier.sources.length) {
        var sources = el(doc, "ul", { class: "pcv4__sources" });
        dossier.sources.slice(0, 8).forEach(function (source, sourceIndex) {
          var item = el(doc, "li", { class: "pcv4__source" });
          item.appendChild(el(doc, "span", { class: "pcv4__source-num", text: String(sourceIndex + 1) + "." }));
          var sourceBody = el(doc, "div", { class: "pcv4__source-body" });
          if (source && source.quote) {
            var sourceQuote = el(doc, "blockquote", { class: "pcv4__quote pcv4__quote--clip" });
            appendRich(doc, sourceQuote, String(source.quote));
            sourceBody.appendChild(sourceQuote);
          }
          item.appendChild(sourceBody);
          sources.appendChild(item);
        });
        host.appendChild(section(t(lang, "sources"), sources));
      }

      return host;
    }

    // --- the body (v4.4: the concept dossiers, nothing else) --------------
    // The owner reviews concepts.  The journey, the takeaways, the hub map,
    // the supporting index, the insights, the open questions and the profile
    // all stay in the note's data — they are just not on this page any more.
    function renderBody() {
      clear(body);
      var concepts = el(doc, "div", { class: "pcv4__concepts" });
      orderedConcepts(state.note).forEach(function (dossier, index) {
        concepts.appendChild(renderCard(dossier, index));
      });
      body.appendChild(concepts);
    }

    // --- the colophon: the review entry, and nothing else -----------------
    function renderColophon() {
      clear(colophon);
      colophon.appendChild(el(doc, "span", {
        class: "pcv4__colophon-meta",
        text: t(lang, "conceptCount", { count: state.concepts.length })
      }));
      if (reviewItems().length) {
        colophon.appendChild(el(doc, "button", {
          type: "button",
          class: "pcv4__btn",
          text: t(lang, "startReview"),
          onclick: function () { openReview(); }
        }));
      }
    }

    function render() {
      renderMasthead();
      renderBody();
      renderColophon();
    }

    // --- 「补充这一节」 (§8.6) -------------------------------------------
    function refill(conceptId) {
      if (!conceptId) return Promise.resolve({ ok: false });
      if (state.pending[conceptId]) return state.pending[conceptId].promise;
      var runner = (typeof opts.retryConcept === "function") ? opts.retryConcept : null;
      if (!runner) return Promise.resolve({ ok: false });
      state.pending[conceptId] = { promise: null, error: null };
      render();
      var promise = Promise.resolve()
        .then(function () { return runner(conceptId); })
        .then(function (result) {
          var updated = result && result.note ? result.note : (result && result.summary && result.summary.note);
          if (updated) {
            state.note = updated;
            state.summary = result.summary || state.summary;
            state.concepts = conceptsOf(state.note);
          }
          delete state.pending[conceptId];
          render();
          return { ok: true, result: result };
        })
        .catch(function (error) {
          // The section keeps its old content; its gap footnote says what happened.
          state.pending[conceptId] = { promise: null, error: error };
          render();
          return { ok: false, error: error };
        });
      state.pending[conceptId].promise = promise;
      return promise;
    }

    // --- the review session (§8.5) ---------------------------------------
    var RATINGS = [
      { value: 1, zh: "忘记了", en: "Forgot", days: 0 },
      { value: 2, zh: "很吃力", en: "Hard", days: 1 },
      { value: 3, zh: "基本掌握", en: "Got it", days: 3 },
      { value: 4, zh: "能讲清楚", en: "Can teach it", days: 7 }
    ];

    function ratingLabel(value) {
      for (var i = 0; i < RATINGS.length; i++) if (RATINGS[i].value === value) return RATINGS[i][pickLang(lang)] || RATINGS[i].zh;
      return "";
    }

    function nextDueLabel(value) {
      var rating = null;
      for (var i = 0; i < RATINGS.length; i++) if (RATINGS[i].value === value) rating = RATINGS[i];
      if (!rating) return "";
      if (rating.value === 1) return t(lang, "againToday");
      if (rating.days === 1) return "明天 / tomorrow";
      return "+" + rating.days + " " + t(lang, "days");
    }

    function reviewItems() {
      var review = state.note.review || {};
      return Array.isArray(review.items) ? review.items : [];
    }

    function weakConceptIds() {
      var ids = {};
      state.concepts.forEach(function (dossier) {
        if (gapsOfDossier(dossier).length || Number(dossier.confidence) < 0.6) ids[dossier.conceptId] = true;
      });
      return ids;
    }

    function unmasteredConceptIds(results) {
      var ids = {};
      (results || []).forEach(function (result) {
        if (result && result.rating <= 2) ids[result.conceptId] = true;
      });
      return ids;
    }

    function openReview() {
      var items = reviewItems();
      if (!items.length) return;
      var overlay = el(doc, "div", { class: "pcv4__overlay", role: "dialog", "aria-modal": "true", "aria-label": t(lang, "startReview") });
      var sheet = el(doc, "div", { class: "pcv4__sheet" });
      overlay.appendChild(sheet);
      container.appendChild(overlay);

      var scope = "all";
      var order = "concept";
      var previous = readStore(store, storageKey(noteId, "review")) || null;
      var results = previous && previous.hash === hash && Array.isArray(previous.results) ? previous.results : [];
      var reviewKeyHandler = null;

      function scopedItems() {
        var list = items.slice();
        if (scope === "weak") {
          var weak = weakConceptIds();
          list = list.filter(function (item) { return weak[item.conceptId]; });
        } else if (scope === "unmastered") {
          var un = unmasteredConceptIds(results);
          list = list.filter(function (item) { return un[item.conceptId]; });
        }
        if (order === "random") {
          list.sort(function () { return Math.random() - 0.5; });
        }
        return list;
      }

      function setup() {
        clear(sheet);
        sheet.appendChild(el(doc, "h3", { class: "pcv4__sheet-title", text: t(lang, "startReview") }));
        var scopeField = el(doc, "fieldset", { class: "pcv4__fieldset" });
        scopeField.appendChild(el(doc, "legend", { class: "pcv4__legend", text: t(lang, "scope") }));
        [["all", t(lang, "scopeAll")], ["weak", t(lang, "scopeWeak")], ["unmastered", t(lang, "scopeUnmastered")]].forEach(function (option) {
          var id = "pcv4-scope-" + option[0];
          var label = el(doc, "label", { class: "pcv4__radio", for: id });
          label.appendChild(el(doc, "input", {
            type: "radio", id: id, name: "pcv4-scope", value: option[0],
            checked: scope === option[0],
            onchange: function () { scope = option[0]; updateEstimate(); }
          }));
          label.appendChild(el(doc, "span", { text: option[1] }));
          scopeField.appendChild(label);
        });
        sheet.appendChild(scopeField);

        var orderField = el(doc, "fieldset", { class: "pcv4__fieldset" });
        orderField.appendChild(el(doc, "legend", { class: "pcv4__legend", text: t(lang, "order") }));
        [["concept", t(lang, "orderConcept")], ["random", t(lang, "orderRandom")]].forEach(function (option) {
          var id = "pcv4-order-" + option[0];
          var label = el(doc, "label", { class: "pcv4__radio", for: id });
          label.appendChild(el(doc, "input", {
            type: "radio", id: id, name: "pcv4-order", value: option[0],
            checked: order === option[0],
            onchange: function () { order = option[0]; updateEstimate(); }
          }));
          label.appendChild(el(doc, "span", { text: option[1] }));
          orderField.appendChild(label);
        });
        sheet.appendChild(orderField);

        var estimate = el(doc, "div", { class: "pcv4__estimate" });
        sheet.appendChild(estimate);
        function updateEstimate() {
          var count = scopedItems().length;
          estimate.textContent = t(lang, "estimated", { count: count, minutes: Math.max(1, Math.round(count * 0.5)) });
        }
        updateEstimate();

        var actions = el(doc, "div", { class: "pcv4__sheet-actions" });
        actions.appendChild(el(doc, "button", {
          type: "button", class: "pcv4__btn", text: t(lang, "cancel"),
          onclick: function () { close(); }
        }));
        actions.appendChild(el(doc, "button", {
          type: "button", class: "pcv4__btn pcv4__btn--primary", text: t(lang, "start"),
          onclick: function () {
            var list = scopedItems();
            if (!list.length) return;
            startSession(list);
          }
        }));
        sheet.appendChild(actions);
      }

      function startSession(list) {
        clear(sheet);
        var session = { list: list, index: 0, results: [], revealed: false, rating: null, queue: list.slice() };
        state.review = session;

        var progress = el(doc, "div", { class: "pcv4__review-progress" });
        var questionHost = el(doc, "div", { class: "pcv4__review-question" });
        var answerHost = el(doc, "div", { class: "pcv4__review-answer", "aria-live": "polite" });
        var ratingHost = el(doc, "div", { class: "pcv4__review-rating", role: "group", "aria-label": t(lang, "startReview") });
        var footer = el(doc, "div", { class: "pcv4__review-footer" });

        sheet.appendChild(progress);
        sheet.appendChild(questionHost);
        sheet.appendChild(answerHost);
        sheet.appendChild(ratingHost);
        sheet.appendChild(footer);

        function current() { return session.queue[session.index]; }

        function conceptTitleOf(conceptId) {
          return conceptTitleOfId(conceptId);
        }

        function draw() {
          var item = current();
          if (!item) return finish();
          clear(progress);
          progress.appendChild(el(doc, "span", { class: "pcv4__review-count", text: t(lang, "progress", { index: session.index + 1, total: session.queue.length }) }));
          progress.appendChild(el(doc, "span", { class: "pcv4__review-concept", text: conceptTitleOf(item.conceptId) }));
          progress.appendChild(el(doc, "span", { class: "pcv4__review-type", text: String(item.type || "") }));

          clear(questionHost);
          var prompt = el(doc, "p", { class: "pcv4__review-prompt" });
          appendRich(doc, prompt, String(item.prompt || ""));
          questionHost.appendChild(prompt);

          clear(answerHost);
          clear(ratingHost);
          clear(footer);
          session.revealed = false;
          session.rating = null;

          var reveal = el(doc, "button", {
            type: "button", class: "pcv4__btn pcv4__btn--primary", text: t(lang, "showAnswer"),
            onclick: function () { revealAnswer(); }
          });
          questionHost.appendChild(reveal);

          function revealAnswer() {
            if (session.revealed) return;
            session.revealed = true;
            clear(questionHost);
            questionHost.appendChild(prompt);
            clear(answerHost);
            var answer = el(doc, "div", { class: "pcv4__review-answer-text" });
            appendRich(doc, answer, item.answer || "");
            answerHost.appendChild(answer);
            if (item.rubric) {
              var rubric = el(doc, "div", { class: "pcv4__meta" });
              appendRich(doc, rubric, item.rubric);
              answerHost.appendChild(rubric);
            }
            if (answerHost.setAttribute) answerHost.setAttribute("aria-live", "polite");
            drawRating();
            if (answerHost.focus) answerHost.focus();
          }

          function drawRating() {
            clear(ratingHost);
            RATINGS.forEach(function (rating) {
              var button = el(doc, "button", {
                type: "button",
                class: "pcv4__rate pcv4__rate--" + rating.value,
                "aria-pressed": "false",
                onclick: function () { rate(rating.value); }
              });
              button.appendChild(el(doc, "span", { class: "pcv4__rate-number", text: String(rating.value) }));
              button.appendChild(el(doc, "span", { class: "pcv4__rate-label", text: ratingLabel(rating.value) }));
              ratingHost.appendChild(button);
            });
          }

          function rate(value) {
            if (!session.revealed) return;
            session.rating = value;
            var item = current();
            session.results.push({ itemId: item.itemId, conceptId: item.conceptId, rating: value });
            if (value <= 2) session.queue.push(item); // 1-2 come back in this round
            writeStore(store, storageKey(noteId, "review"), { hash: hash, results: session.results });
            Array.prototype.forEach.call(ratingHost.childNodes, function (node) {
              var number = node.querySelector ? node.querySelector(".pcv4__rate-number") : null;
              var pressed = number && number.textContent === String(value);
              node.setAttribute("aria-pressed", pressed ? "true" : "false");
            });
            clear(footer);
            footer.appendChild(el(doc, "div", { class: "pcv4__review-due", text: t(lang, "nextDue", { when: nextDueLabel(value) }) }));
            footer.appendChild(el(doc, "button", {
              type: "button", class: "pcv4__btn pcv4__btn--primary", text: t(lang, "next"),
              onclick: function () { session.index += 1; draw(); }
            }));
            footer.appendChild(el(doc, "button", {
              type: "button", class: "pcv4__link", text: t(lang, "backToNote"),
              onclick: function () { close(); }
            }));
          }

          function finish() {
            clear(progress); clear(questionHost); clear(answerHost); clear(ratingHost); clear(footer);
            var counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
            var byConcept = {};
            session.results.forEach(function (result) {
              counts[result.rating] = (counts[result.rating] || 0) + 1;
              if (!byConcept[result.conceptId]) byConcept[result.conceptId] = [];
              byConcept[result.conceptId].push(result.rating);
            });
            progress.appendChild(el(doc, "h3", { class: "pcv4__review-title", text: t(lang, "reviewDone") }));
            progress.appendChild(el(doc, "p", { class: "pcv4__review-body", text: t(lang, "reviewDoneBody", { count: session.results.length }) }));

            var distribution = el(doc, "div", { class: "pcv4__review-distribution" });
            distribution.appendChild(el(doc, "div", { class: "pcv4__review-subtitle", text: t(lang, "ratingDistribution") }));
            RATINGS.forEach(function (rating) {
              var row = el(doc, "div", { class: "pcv4__review-dist-row" });
              row.appendChild(el(doc, "span", { text: ratingLabel(rating.value) }));
              row.appendChild(el(doc, "span", { class: "pcv4__review-dist-count", text: String(counts[rating.value] || 0) }));
              distribution.appendChild(row);
            });
            progress.appendChild(distribution);

            var weakest = el(doc, "div", { class: "pcv4__review-weakest" });
            weakest.appendChild(el(doc, "div", { class: "pcv4__review-subtitle", text: t(lang, "weakest") }));
            var ranked = Object.keys(byConcept).map(function (conceptId) {
              var ratings = byConcept[conceptId];
              var sum = ratings.reduce(function (a, b) { return a + b; }, 0);
              return { conceptId: conceptId, average: sum / ratings.length };
            }).sort(function (a, b) { return a.average - b.average; }).slice(0, 3);
            ranked.forEach(function (entry) {
              var item = el(doc, "div", { class: "pcv4__review-weak-item" });
              item.appendChild(el(doc, "span", { text: conceptTitleOf(entry.conceptId) }));
              var back = el(doc, "button", {
                type: "button", class: "pcv4__link", text: t(lang, "backToNote"),
                onclick: function () {
                  close();
                  scrollToConcept(entry.conceptId);
                }
              });
              item.appendChild(back);
              weakest.appendChild(item);
            });
            progress.appendChild(weakest);

            var actions = el(doc, "div", { class: "pcv4__sheet-actions" });
            actions.appendChild(el(doc, "button", {
              type: "button", class: "pcv4__btn pcv4__btn--primary", text: t(lang, "cancel"),
              onclick: function () { close(); }
            }));
            progress.appendChild(actions);
          }

          if (doc.addEventListener) {
            if (doc.removeEventListener && reviewKeyHandler) {
              doc.removeEventListener("keydown", reviewKeyHandler);
            }
            reviewKeyHandler = onKey;
            doc.addEventListener("keydown", reviewKeyHandler);
          }
          function onKey(event) {
            if (!container.contains(overlay)) return;
            if (event.key === "Escape") {
              if (confirmLeave(t(lang, "exitConfirm"))) close();
              return;
            }
            if (event.key === " " || event.key === "Enter") {
              if (!session.revealed) { event.preventDefault(); revealAnswer(); }
              else if (session.rating && event.key === "Enter") { event.preventDefault(); session.index += 1; draw(); }
              return;
            }
            if (session.revealed && /^[1-4]$/.test(event.key)) {
              event.preventDefault();
              rate(Number(event.key));
            }
          }
        }

        draw();
      }

      function close() {
        if (doc.removeEventListener && reviewKeyHandler) doc.removeEventListener("keydown", reviewKeyHandler);
        reviewKeyHandler = null;
        closeReview = null;
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        state.review = null;
      }
      closeReview = close;

      overlay.addEventListener("click", function (event) {
        if (event.target === overlay && confirmLeave(t(lang, "exitConfirm"))) close();
      });

      setup();
    }

    // --- PDF (§8.8) ------------------------------------------------------
    function exportPdf() {
      if (typeof opts.onExportPdf !== "function") return;
      var html = buildPdfHtml(state.summary, { lang: lang, note: state.note });
      var lesson = state.note.lesson || {};
      var name = t(lang, "pdfTitle") + "-" + String(lesson.title || "note").replace(/[\\/:*?"<>|]/g, "_") + ".pdf";
      opts.onExportPdf(html, name);
    }

    render();

    var deepLink = conceptFromHash();
    if (deepLink) scrollToConcept(deepLink);

    return function cleanup() {
      if (closeReview) closeReview();
      clear(container);
    };
  }

  // ------------------------------------------------------------------ pdf html

  function pdfBlock(title, body) {
    return '<div class="pd-subhead">' + escapeHtml(title) + '</div>' + body;
  }

  function pdfMarkdown(text) {
    // The PDF is a print artefact: escape first, then re-introduce a few tags.
    return escapeHtml(text)
      .replace(/```([a-zA-Z0-9+#-]*)\n?([\s\S]*?)```/g, function (_all, _lang, code) {
        return '<pre class="pd-code">' + code + '</pre>';
      })
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\n{2,}/g, "</p><p>")
      .replace(/\n/g, "<br>");
  }

  function buildPdfHtml(summary, options) {
    var opts = options || {};
    var lang = pickLang(opts.lang);
    var note = (opts && opts.note) || noteOf(summary);
    if (!note) return "";
    var lesson = note.lesson || {};
    var concepts = orderedConcepts(note);

    var html = [];
    html.push('<!doctype html><html><head><meta charset="utf-8"><title>' + escapeHtml(lesson.title || t(lang, "pdfTitle")) + '</title>');
    html.push('<style>@page{size:A4;margin:16mm 14mm 18mm;}' +
      'body{font-family:-apple-system,"Segoe UI",Roboto,"Helvetica Neue","PingFang SC","Microsoft YaHei",sans-serif;color:#1a1a2e;line-height:1.7;font-size:10.5pt;margin:0;}' +
      '.pd-section--concepts,.pd-section--review,.pd-section--answers{break-before: page;}' +
      '.pd-concept{break-inside:auto;margin-bottom:18px;}' +
      '.pd-concept__header,.pd-code,.pd-compare,.pd-check,.pd-source-list{break-inside:avoid;}' +
      '.pd-section__title,.pd-concept__title,.pd-subhead{break-after:avoid;}' +
      '.pd-prose p{orphans:3;widows:3;}' +
      '.pd-title{font-size:20pt;margin:0 0 6px;}.pd-oneline{font-size:12pt;font-weight:600;margin:0 0 14px;}' +
      '.pd-meta{font-size:9pt;color:#6b7280;margin-bottom:18px;}' +
      '.pd-partial{background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:10px 14px;margin:12px 0;font-size:10pt;}' +
      '.pd-section__title{font-size:14pt;margin:0 0 10px;}.pd-subhead{font-size:10.5pt;font-weight:700;margin:12px 0 4px;color:#374151;}' +
      '.pd-code{background:#f6f7f9;border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:9pt;white-space:pre-wrap;word-break:break-word;}' +
      '.pd-compare{width:100%;border-collapse:collapse;margin:6px 0;}.pd-compare td{width:50%;border:1px solid #e5e7eb;padding:6px 8px;vertical-align:top;font-size:9.5pt;}' +
      '.pd-quote{border-left:3px solid #d1d5db;margin:4px 0;padding:2px 0 2px 10px;color:#4b5563;font-size:9.5pt;}' +
      '.pd-source-list{list-style:decimal;padding-left:1.5em;margin:4px 0;}.pd-source-list li{font-size:9pt;color:#4b5563;margin-bottom:5px;}' +
      '.pd-gap{color:#b45309;font-size:9.5pt;margin-top:6px;}' +
      '.pd-review-item{border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px;margin-bottom:8px;break-inside:avoid;}' +
      '.pd-review-q{font-weight:600;}.pd-review-a{color:#374151;margin-top:4px;}' +
      '</style></head><body>');

    // cover
    html.push('<div class="pd-section pd-section--cover">');
    html.push('<h1 class="pd-title">' + escapeHtml(lesson.title || t(lang, "pdfTitle")) + '</h1>');
    html.push('<p class="pd-oneline">' + pdfMarkdown(lesson.oneLine || "") + '</p>');
    html.push('<div class="pd-meta">' + escapeHtml(String((note.textbook && note.textbook.title) || "")) +
      (note.provenance && note.provenance.generatedAt ? " · " + escapeHtml(String(note.provenance.generatedAt).slice(0, 10)) : "") + '</div>');
    html.push('</div>');

    // concepts — a flat numbered paper sequence (v4.3: nothing else).
    html.push('<div class="pd-section pd-section--concepts">');
    html.push('<div class="pd-section__title">' + escapeHtml(t(lang, "coreConcepts")) + '</div>');
    concepts.forEach(function (dossier, index) {
      html.push('<div class="pd-concept" id="pd-concept-' + escapeHtml(dossier.conceptId) + '">');
      html.push('<div class="pd-concept__header"><div class="pd-concept__title">'
        + (index + 1) + ". " + escapeHtml(conceptTitle(dossier, index)) + '</div>');
      html.push('<div class="pd-oneline">' + pdfMarkdown(dossier.oneLine || "") + '</div></div>');
      if (dossier.why) html.push(pdfBlock(t(lang, "slotWhy"), '<div class="pd-prose"><p>' + pdfMarkdown(dossier.why) + '</p></div>'));
      if (dossier.mechanism && Array.isArray(dossier.mechanism.steps)) {
        html.push(pdfBlock(t(lang, "slotMechanism"), "<ol>" + dossier.mechanism.steps.map(function (step) {
          return "<li>" + pdfMarkdown((step && step.text) || "") + "</li>";
        }).join("") + "</ol>"));
      }
      if (dossier.workedExample) {
        var example = "";
        if (dossier.workedExample.code) example += '<pre class="pd-code">' + escapeHtml(dossier.workedExample.code) + "</pre>";
        if (dossier.workedExample.output) example += '<pre class="pd-code">' + escapeHtml(dossier.workedExample.output) + "</pre>";
        if (dossier.workedExample.explanation) example += '<div class="pd-prose"><p>' + pdfMarkdown(dossier.workedExample.explanation) + "</p></div>";
        html.push(pdfBlock(t(lang, "slotExample"), example));
      }
      if (Array.isArray(dossier.contrast) && dossier.contrast.length) {
        html.push(pdfBlock(t(lang, "slotConfuse"), '<table class="pd-compare"><tbody>' + dossier.contrast.slice(0, 3).map(function (pair) {
          return "<tr><td>" + pdfMarkdown((pair && (pair.withConcept || pair.concept || pair.left || pair.name)) || "") + "</td><td>" + pdfMarkdown((pair && (pair.boundary || pair.right || pair.detail)) || "") + "</td></tr>";
        }).join("") + "</tbody></table>"));
      }
      if (dossier.misconception) {
        html.push(pdfBlock(t(lang, "slotStuck"), '<div class="pd-quote"><p>' + pdfMarkdown(dossier.misconception.learnerBelief || "") + '</p></div><div class="pd-prose"><p>' + pdfMarkdown(dossier.misconception.correction || "") + "</p></div>"));
      }
      if (Array.isArray(dossier.learnerVoice) && dossier.learnerVoice.length) {
        html.push(pdfBlock(t(lang, "learnerVoice"), dossier.learnerVoice.map(function (item) {
          return '<div class="pd-quote"><p>' + pdfMarkdown((item && item.quote) || "") + "</p></div>";
        }).join("")));
      }
      if (dossier.textbookAnchor) {
        html.push(pdfBlock(t(lang, "textbook"), '<div class="pd-quote">' + escapeHtml(dossier.textbookAnchor.original || "") + "</div><div class=\"pd-prose\"><p>" + pdfMarkdown(dossier.textbookAnchor.translation || "") + "</p></div>"));
      }
      if (Array.isArray(dossier.checks) && dossier.checks.length) {
        html.push(pdfBlock(t(lang, "checks"), dossier.checks.map(function (check) {
          return '<div class="pd-check"><div class="pd-review-q">' + pdfMarkdown((check && check.prompt) || "") + '</div><div class="pd-review-a">' + pdfMarkdown((check && check.answer) || "") + "</div></div>";
        }).join("")));
      }
      if (Array.isArray(dossier.sources) && dossier.sources.length) {
        html.push(pdfBlock(t(lang, "sources"), '<ol class="pd-source-list">' + dossier.sources.map(function (source) {
          return "<li><p>" + pdfMarkdown((source && source.quote) || "") + "</p></li>";
        }).join("") + "</ol>"));
      }
      var gaps = gapsOfDossier(dossier);
      if (gaps.length) {
        html.push('<div class="pd-gap">' + escapeHtml(t(lang, "sectionGap")) + "</div>");
      }
      html.push("</div>");
    });
    html.push("</div>");

    // review questions and answers on separate pages
    var items = (note.review && Array.isArray(note.review.items)) ? note.review.items : [];
    if (items.length) {
      html.push('<div class="pd-section pd-section--review"><div class="pd-section__title">' + escapeHtml(t(lang, "pdfQuestions")) + "</div>");
      items.forEach(function (item, index) {
        html.push('<div class="pd-review-item"><div class="pd-review-q">' + (index + 1) + ". " + pdfMarkdown(String((item && item.prompt) || "")) + "</div></div>");
      });
      html.push("</div>");
      html.push('<div class="pd-section pd-section--answers"><div class="pd-section__title">' + escapeHtml(t(lang, "pdfAnswers")) + "</div>");
      items.forEach(function (item, index) {
        html.push('<div class="pd-review-item"><div class="pd-review-q">' + (index + 1) + ". " + pdfMarkdown(String((item && item.prompt) || "")) + '</div><div class="pd-review-a">' + pdfMarkdown((item && item.answer) || "") + "</div></div>");
      });
      html.push("</div>");
    }

    html.push("</body></html>");
    return html.join("");
  }

  return {
    version: UI_VERSION,
    mount: mount,
    buildPdfHtml: buildPdfHtml,
    escapeHtml: escapeHtml,
    copy: COPY,
    t: t,
    // exposed for the smoke test: the pure block helpers.
    hubOf: hubOf,
    orderedConcepts: orderedConcepts,
    keyPointsOf: keyPointsOf,
    trajectoryOf: trajectoryOf,
    insightsOf: insightsOf
  };
});
