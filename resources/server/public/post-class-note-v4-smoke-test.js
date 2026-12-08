#!/usr/bin/env node
/* post-class-note-v4-smoke-test.js — the §8 client surface.
 *
 * The client module is plain DOM (not React) precisely so it can be tested
 * here without a browser: this file builds a small DOM stub, mounts the note
 * and drives the interactions the design asks for.
 *
 * What is pinned down:
 *   * the note reads as one column: masthead, numbered sections, colophon;
 *   * every concept is open, and keeps its dossier slots in reading order;
 *   * internal ids (message ids, ev_ ids) never reach the page;
 *   * a self-check answer is a collapsed disclosure that reports its state;
 *   * a gap footnote offers a self-explaining refill, and a failed refill
 *     keeps the old content and re-arms the button;
 *   * the review session shows the question first, reveals the answer on
 *     demand, rates 1–4 only after the answer is visible, requeues a 1 and
 *     ends on a summary with the rating distribution and weakest concepts;
 *   * closing that session removes its key handler without throwing;
 *   * the PDF HTML escapes everything the model wrote.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const MODULE_PATH = path.join(__dirname, "post-class-note-v4.js");
const noteV4 = require(MODULE_PATH);

// ---------------------------------------------------------------- dom stub

function makeClassList(node) {
  return {
    add(name) {
      const current = node.className ? node.className.split(/\s+/) : [];
      if (current.indexOf(name) < 0) current.push(name);
      node.className = current.join(" ");
    },
    remove(name) {
      const current = node.className ? node.className.split(/\s+/) : [];
      node.className = current.filter((item) => item && item !== name).join(" ");
    },
    contains(name) {
      const current = node.className ? node.className.split(/\s+/) : [];
      return current.indexOf(name) >= 0;
    },
    toggle(name) {
      if (this.contains(name)) {
        this.remove(name);
        return false;
      }
      this.add(name);
      return true;
    }
  };
}

function matchesSimple(node, selector) {
  const parts = selector.match(/^([a-zA-Z][\w-]*)?(?:#([\w-]+))?((?:\.[\w-]+|\[[^\]]+\])*)$/);
  if (!parts) return false;
  const tag = parts[1];
  const id = parts[2];
  const rest = parts[3] || "";
  if (tag && node.tagName.toLowerCase() !== tag.toLowerCase()) return false;
  if (id && node.getAttribute("id") !== id) return false;
  const tokens = rest.match(/\.[\w-]+|\[[^\]]+\]/g) || [];
  for (const token of tokens) {
    if (token[0] === ".") {
      if (!node.classList.contains(token.slice(1))) return false;
      continue;
    }
    const inner = token.slice(1, -1);
    const eq = inner.indexOf("=");
    if (eq < 0) {
      if (!node.hasAttribute(inner)) return false;
      continue;
    }
    const name = inner.slice(0, eq);
    const value = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
    if (node.getAttribute(name) !== value) return false;
  }
  return true;
}

function makeElement(tagName, doc) {
  const node = {
    tagName: String(tagName || "div").toUpperCase(),
    childNodes: [],
    attributes: {},
    dataset: {},
    style: {},
    listeners: {},
    textContent: "",
    className: "",
    ownerDocument: doc,
    classList: null
  };
  node.classList = makeClassList(node);
  Object.defineProperty(node, "firstChild", {
    get() {
      return node.childNodes[0] || null;
    }
  });
  Object.defineProperty(node, "lastChild", {
    get() {
      return node.childNodes[node.childNodes.length - 1] || null;
    }
  });
  node.appendChild = function (child) {
    node.childNodes.push(child);
    child.parentNode = node;
    return child;
  };
  node.removeChild = function (child) {
    const index = node.childNodes.indexOf(child);
    if (index >= 0) node.childNodes.splice(index, 1);
    return child;
  };
  node.insertBefore = function (child) {
    return node.appendChild(child);
  };
  node.setAttribute = function (name, value) {
    node.attributes[name] = String(value);
    if (name === "class") node.className = String(value);
    if (name === "id") node.attributes.id = String(value);
  };
  node.getAttribute = function (name) {
    return Object.prototype.hasOwnProperty.call(node.attributes, name) ? node.attributes[name] : null;
  };
  node.removeAttribute = function (name) {
    delete node.attributes[name];
  };
  node.hasAttribute = function (name) {
    return Object.prototype.hasOwnProperty.call(node.attributes, name);
  };
  node.addEventListener = function (type, handler) {
    (node.listeners[type] = node.listeners[type] || []).push(handler);
  };
  node.removeEventListener = function (type, handler) {
    const list = node.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  };
  node.dispatch = function (type, event) {
    const payload = event || {};
    payload.target = payload.target || node;
    payload.preventDefault = payload.preventDefault || function () {};
    (node.listeners[type] || []).forEach((handler) => handler.call(node, payload));
    return payload;
  };
  node.focus = function () { node.focused = true; };
  node.scrollIntoView = function () { node.scrolled = true; };
  node.contains = function (other) {
    if (other === node) return true;
    return node.childNodes.some((child) => child.contains && child.contains(other));
  };
  node.querySelector = function (selector) {
    const groups = String(selector).trim().split(/\s+/);
    let scope = [node];
    for (const group of groups) {
      const next = [];
      scope.forEach((parent) => {
        collect(parent, group, next);
      });
      scope = next;
    }
    return scope[0] || null;
  };
  node.querySelectorAll = function (selector) {
    const found = [];
    collectAll(node, String(selector).trim(), found);
    return found;
  };
  node.text = function () {
    let out = node.textContent || "";
    node.childNodes.forEach((child) => {
      out += child.text ? child.text() : "";
    });
    return out;
  };
  return node;
}

function collect(parent, selector, out) {
  parent.childNodes.forEach((child) => {
    if (matchesSimple(child, selector)) out.push(child);
    if (child.childNodes && child.childNodes.length) collect(child, selector, out);
  });
}

function collectAll(parent, selector, out) {
  parent.childNodes.forEach((child) => {
    if (matchesSimple(child, selector)) out.push(child);
    if (child.childNodes && child.childNodes.length) collectAll(child, selector, out);
  });
}

function makeDocument() {
  const doc = {
    createElement(tag) {
      return makeElement(tag, doc);
    },
    createTextNode(text) {
      const node = makeElement("#text", doc);
      node.textContent = String(text);
      node.text = function () { return String(text); };
      return node;
    },
    body: null,
    appendChild(child) {
      doc.body = child;
      return child;
    },
    listeners: {},
    addEventListener(type, handler) {
      (doc.listeners[type] = doc.listeners[type] || []).push(handler);
    },
    removeEventListener(type, handler) {
      const list = doc.listeners[type] || [];
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
    dispatch(type, event) {
      const payload = event || {};
      payload.preventDefault = payload.preventDefault || function () {};
      (doc.listeners[type] || []).forEach((handler) => handler(payload));
      return payload;
    }
  };
  return doc;
}

function makeStorage() {
  const data = Object.create(null);
  return {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = String(value);
    },
    removeItem(key) {
      delete data[key];
    },
    dump() {
      return data;
    }
  };
}

// ---------------------------------------------------------------- fixtures

function dossier(overrides) {
  const base = {
    conceptId: "c1",
    title: "元组的基本性质",
    oneLine: "元组是不可原地修改的序列。",
    why: "它决定了字典键是否合法。",
    mechanism: {
      summary: "两步",
      steps: [
        { text: "创建元组", evidenceIds: ["ev_000001"] },
        { text: "尝试修改会报错", evidenceIds: ["ev_000002"] }
      ],
      conditions: []
    },
    workedExample: { code: "t = (1, 2)", output: "TypeError", explanation: "元组不可变。" },
    contrast: [{ concept: "列表", boundary: "列表可改，元组不可改" }],
    misconception: { learnerBelief: "元组就是不能改的列表", correction: "元组更严格。" },
    learnerVoice: [{ quote: "所以元组是不可变的对吧", messageId: "m00069" }],
    textbookAnchor: { page: 73, original: "Tuples are immutable", translation: "元组不可变" },
    checks: [{ prompt: "元组能当字典键吗？", answer: "能，成员不可变时。", rubric: "说出不可变前提" }],
    sources: [{ messageId: "m00070", quote: "Tuples are immutable" }],
    gaps: [],
    confidence: 0.82
  };
  return Object.assign(base, overrides || {});
}

function summary(overrides) {
  const note = {
    schemaVersion: 4,
    conversationId: "conv-1",
    textbook: { id: "KUnc", title: "LLM应用工程" },
    lesson: {
      title: "函数与数据结构",
      oneLine: "这一节讲清了函数调用与容器选择。",
      narrative: "起点：函数定义。卡点：关键字实参。收束：元组与字典的选择。",
      mentalModel: [{ conceptId: "c1", relation: "先有函数，再谈容器" }],
      durationMin: 42,
      teachingTurns: 49
    },
    concepts: [dossier(), dossier({ conceptId: "c2", title: "字典的构造", oneLine: "字典是键值对。" })],
    supporting: [{ title: "return 语句", oneLine: "函数默认返回 None。" }],
    openQuestions: [{ question: "什么时候用 defaultdict？" }],
    learnerProfile: {
      strengths: ["你能自己说出元组不可变"],
      misconceptions: ["你把元组当成了列表"],
      nextSteps: ["把今天的三道自测做完"]
    },
    review: {
      items: [
        {
          itemId: "rv_c1_01",
          conceptId: "c1",
          type: "explain",
          prompt: "为什么元组不能原地修改？",
          answer: "因为它保存的是不可变引用。",
          rubric: "说出不可变",
          difficulty: 2,
          sourceMessageIds: ["m00070"]
        },
        {
          itemId: "rv_c1_02",
          conceptId: "c1",
          type: "apply",
          prompt: "这段代码会报什么错？",
          answer: "TypeError。",
          rubric: "说出 TypeError",
          difficulty: 2,
          sourceMessageIds: ["m00071"]
        }
      ],
      schedule: []
    },
    gaps: [],
    quality: { metrics: { keyEvidenceUtilization: 0.87 } },
    provenance: { sourceHash: "abc", messageCount: 91, generatedAt: "2026-11-21T06:00:00Z", promptVersion: "post-class-v4.4", model: "MiniMax-M3.1-Flash" }
  };
  return Object.assign({
    conversationId: "conv-1",
    schemaVersion: 4,
    note,
    sections: [],
    generationMeta: { pipelineVersion: "post-class-v4.4", decision: "ready" },
    quality: note.quality
  }, overrides || {});
}

function mountNote(options) {
  const doc = makeDocument();
  const container = makeElement("div", doc);
  doc.appendChild(container);
  const storage = options && options.storage ? options.storage : makeStorage();
  const note = options && options.summary ? options.summary : summary();
  const mounted = noteV4.mount(container, {
    summary: note,
    lang: "chinese",
    storage,
    ctx: { conversationId: "conv-1" },
    retryConcept: options && options.retryConcept,
    onExportPdf: options && options.onExportPdf
  });
  return { doc, container, storage, mounted, summary: note };
}

function findByText(root, text) {
  const all = [];
  collectAll(root, "button", all);
  return all.find((node) => node.text().indexOf(text) >= 0) || null;
}


// ---------------------------------------------------------------- scenarios

const scenarios = [];
function scenario(name, fn) {
  scenarios.push({ name, fn });
}

function conceptsOf(container) {
  return container.querySelectorAll(".pcv4__concept");
}

// 1 — the surface is a document: a masthead, numbered sections, a colophon,
//     and none of the dashboard chrome the owner asked to drop.
scenario("the note reads as a document: masthead, numbered concepts, colophon", () => {
  const { container } = mountNote();
  assert.ok(container.querySelector(".pcv4__masthead"), "the masthead is rendered");
  const title = container.querySelector(".pcv4__title");
  assert.ok(title && title.text().indexOf("函数与数据结构") >= 0, "the lesson title heads the document");
  const abstract = container.querySelector(".pcv4__abstract");
  assert.ok(abstract && abstract.text().indexOf("这一节讲清了函数调用与容器选择") >= 0, "the one line reads as the abstract");
  assert.strictEqual(conceptsOf(container).length, 2, "one section per concept");
  assert.ok(!container.querySelector(".pcv4__banner"), "no banner above the document");
  assert.ok(!container.querySelector(".pcv4__toc"), "no concept index column");
  assert.ok(!container.querySelector(".pcv4__metrics"), "no metric strip");
  assert.ok(!container.querySelector(".pcv4__header"), "the module paints no header of its own");
  assert.ok(!findByText(container, "导出 PDF"), "export stays in the app header");
  assert.ok(container.text().indexOf("87%") < 0, "the evidence metric is not on the page");
  assert.ok(container.text().indexOf("2 个概念") >= 0, "the colophon counts the concepts");
  assert.ok(findByText(container, "开始复习"), "the colophon keeps the review entry");
});

// 2 — sections are numbered in reading order, fully expanded, never folded.
scenario("every concept is a numbered, fully open section", () => {
  const { container } = mountNote();
  const sections = conceptsOf(container);
  assert.strictEqual(sections.length, 2, "both concepts are rendered");
  assert.strictEqual(sections[0].querySelector(".pcv4__concept-num").text(), "1", "the first section is numbered 1");
  assert.strictEqual(sections[1].querySelector(".pcv4__concept-num").text(), "2", "the second section is numbered 2");
  assert.ok(sections[0].text().indexOf("元组的基本性质") >= 0, "the first section keeps its title");
  assert.ok(sections[1].text().indexOf("字典的构造") >= 0, "the second section keeps its title");
  assert.ok(!container.querySelector(".pcv4__toggle"), "nothing on the page toggles");
  assert.ok(!container.querySelector(".pcv4__card"), "the old card shell is gone");
  sections.forEach((section) => {
    const body = section.querySelector(".pcv4__concept-body");
    assert.ok(body && body.childNodes.length > 0, "the section body is always unpacked");
  });
});

// 3 — the dossier slots keep the reading order and the paper geometry.
scenario("a section carries every dossier slot in reading order", () => {
  const { container } = mountNote();
  const first = conceptsOf(container)[0];
  const text = first.text();
  assert.ok(text.indexOf("它决定了字典键是否合法") >= 0, "why is shown");
  assert.ok(text.indexOf("创建元组") >= 0, "the mechanism steps are shown");
  assert.ok(text.indexOf("t = (1, 2)") >= 0, "the worked example is shown");
  assert.ok(text.indexOf("列表可改") >= 0, "the contrast is shown");
  assert.ok(text.indexOf("元组就是不能改的列表") >= 0, "the learner belief is quoted");
  assert.ok(text.indexOf("所以元组是不可变的对吧") >= 0, "the learner voice is quoted");
  assert.ok(text.indexOf("Tuples are immutable") >= 0, "the textbook anchor is shown");
  assert.ok(text.indexOf("元组能当字典键吗") >= 0, "the self check is shown");
  assert.ok(first.querySelector(".pcv4__steps"), "the mechanism is a numbered list, not chips");
  assert.ok(first.querySelector(".pcv4__compare"), "the contrast is a booktabs table");
  assert.ok(first.querySelector(".pcv4__quote"), "quotes carry the accent rule");
  assert.ok(first.querySelectorAll(".pcv4__slot").length >= 8, "the labelled slots are all present");
});

// 3b — math prose upgrades through the app's renderer when it is available.
scenario("math prose uses the app renderer when one is exposed", async () => {
  const previous = global.window;
  const seen = [];
  global.window = {
    __SOCRATOPIA_MARKDOWN_HTML__: async (text) => {
      seen.push(text);
      return '<p class="rendered">' + text.replace(/\$/g, "") + "</p>";
    }
  };
  try {
    const withMath = summary();
    withMath.note.concepts[0].why = "设 $v=3\\times10^5$，则结果如下。";
    const { container } = mountNote({ summary: withMath });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(seen.length >= 1, "the app renderer is asked for math prose");
    assert.ok(container.querySelectorAll(".pcv4__rich").length >= 1, "its html replaces the plain fallback");
  } finally {
    global.window = previous;
  }
});

// 4 — the classroom anchors are readable, but the internal ids are gone.
scenario("the learner voice and the sources do not leak message ids", () => {
  const { container } = mountNote();
  const first = conceptsOf(container)[0];
  const text = container.text();
  assert.ok(text.indexOf("m00069") < 0, "the learner voice keeps no message id");
  assert.ok(text.indexOf("m00070") < 0, "the sources keep no message id");
  assert.strictEqual(first.querySelectorAll(".pcv4__source").length, 1, "the source is listed once");
  assert.ok(text.indexOf("回到原文") < 0, "the stale jump link is gone");
  assert.ok(!first.querySelector(".pcv4__source-link"), "the source has no dead affordance");
});

// 4b — evidence ids are internal bookkeeping, never reading text.
scenario("evidence ids are stripped from the prose", () => {
  const withIds = summary();
  withIds.note.concepts[0].why = "课堂上先给出定性（ev_000043），再追问代价（ev_000054）。";
  const { container } = mountNote({ summary: withIds });
  const text = container.text();
  assert.ok(text.indexOf("ev_000") < 0, "no evidence id reaches the page");
  assert.ok(text.indexOf("课堂上先给出定性") >= 0, "the sentence itself survives");
});

// 4c — closing the review overlay must not reference a handler from another scope.
scenario("the review overlay closes without throwing", () => {
  const previous = global.window;
  global.window = { confirm: () => true };
  try {
    const { container, doc } = mountNote();
    findByText(container, "开始复习").dispatch("click");
    findByText(container.querySelector(".pcv4__sheet"), "开始").dispatch("click");
    assert.ok(container.querySelector(".pcv4__overlay"), "the session is open");
    doc.dispatch("keydown", { key: "Escape" });
    assert.ok(!container.querySelector(".pcv4__overlay"), "Escape closes the session");
    assert.strictEqual((doc.listeners.keydown || []).length, 0, "its key handler is removed");
  } finally {
    global.window = previous;
  }
});

// 5 — a self check hides its answer until the reader asks for it.
scenario("a self check reveals its answer on demand", () => {
  const { container } = mountNote();
  const first = conceptsOf(container)[0];
  const answer = first.querySelector(".pcv4__check-answer");
  assert.ok(answer, "the answer block exists");
  assert.ok(answer.hasAttribute("hidden"), "the answer starts hidden");
  const toggle = findByText(first, "显示答案");
  assert.ok(toggle && toggle.getAttribute("aria-expanded") === "false", "the disclosure starts collapsed");
  assert.ok(toggle.getAttribute("aria-controls") === answer.getAttribute("id"), "the disclosure points at its answer");
  toggle.dispatch("click");
  assert.ok(!answer.hasAttribute("hidden"), "the answer is shown after the click");
  assert.ok(toggle.getAttribute("aria-expanded") === "true", "the disclosure reports its open state");
  assert.ok(answer.text().indexOf("能，成员不可变时。") >= 0, "the answer text is the dossier's");
});

// 6 — the gap footnote stays actionable, and a failed refill keeps the section.
scenario("a failed refill keeps the section and re-arms the button", async () => {
  let called = null;
  const withGap = summary();
  withGap.note.concepts[1].gaps = ["workedExample：课堂证据不足"];
  const { container } = mountNote({
    summary: withGap,
    retryConcept: async (conceptId) => {
      called = conceptId;
      throw new Error("boom");
    }
  });
  const gapCard = conceptsOf(container)[1];
  const gap = gapCard.querySelector(".pcv4__concept-gaps");
  assert.ok(gap, "the gap footnote is rendered");
  assert.ok(gap.text().indexOf("这一节的课堂讲解还没补全") >= 0, "the footnote says the section is unfinished");
  assert.ok(gap.text().indexOf("workedExample") < 0, "the footnote keeps internal slot ids out");
  assert.ok(!gapCard.classList.contains("pcv4__card--open"), "it is a footnote, not a closed card");
  const gapButton = findByText(gapCard, "补充这段讲解");
  assert.ok(gapButton && gapButton.getAttribute("title"), "the refill explains itself on hover");
  gapButton.dispatch("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(called, "c2", "the retry is scoped to the one concept");
  const after = conceptsOf(container)[1];
  assert.ok(after.text().indexOf("补充失败") >= 0, "a failed retry says so");
  assert.ok(after.text().indexOf("字典是键值对") >= 0, "the old content is still there");
  const again = findByText(after, "补充失败，重试");
  assert.ok(again && again.disabled !== true, "the button is re-armed after a failure");
});

// 7 — a successful refill replaces the section in place and removes its footnote.
scenario("a successful refill replaces the section", async () => {
  const withGap = summary();
  withGap.note.concepts[1].gaps = ["workedExample：课堂证据不足"];
  const updated = summary();
  updated.note.concepts[1].gaps = [];
  updated.note.concepts[1].oneLine = "字典是一张键值表。";
  const { container } = mountNote({
    summary: withGap,
    retryConcept: async () => ({ ok: true, note: updated.note, summary: updated })
  });
  findByText(conceptsOf(container)[1], "补充这段讲解").dispatch("click");
  await new Promise((resolve) => setImmediate(resolve));
  const after = conceptsOf(container)[1];
  assert.ok(after.text().indexOf("字典是一张键值表") >= 0, "the new content is shown");
  assert.ok(after.text().indexOf("缺少") < 0, "the gap line is gone");
  assert.ok(!after.querySelector(".pcv4__concept-gaps"), "the footnote is removed");
});

// 8 — the review session is still reachable from the colophon and still works.
scenario("the review session reveals, rates and requeues", async () => {
  const { container } = mountNote();
  findByText(container, "开始复习").dispatch("click");
  const sheet = container.querySelector(".pcv4__sheet");
  assert.ok(sheet, "the setup sheet opens");
  assert.ok(sheet.text().indexOf("2 题") >= 0, "the estimate is shown");

  findByText(sheet, "开始").dispatch("click");
  const progress = container.querySelector(".pcv4__review-progress");
  assert.ok(progress.text().indexOf("1 / 2") >= 0, "the progress is shown");

  const rating = container.querySelector(".pcv4__review-rating");
  assert.strictEqual(rating.childNodes.length, 0, "the rating buttons are hidden before the answer");

  findByText(sheet, "显示答案").dispatch("click");
  const ratingAfter = container.querySelector(".pcv4__review-rating");
  assert.strictEqual(ratingAfter.childNodes.length, 4, "the four ratings appear after the answer");
  assert.ok(container.querySelector(".pcv4__review-answer").text().indexOf("不可变引用") >= 0, "the answer is shown");

  ratingAfter.childNodes[0].dispatch("click");
  const footer = container.querySelector(".pcv4__review-footer");
  assert.ok(footer.text().indexOf("下次复习") >= 0, "the next review time is shown");
  assert.ok(footer.text().indexOf("今天再看一次") >= 0, "a rating of 1 comes back today");

  findByText(footer, "下一题").dispatch("click");
  const progress2 = container.querySelector(".pcv4__review-progress");
  assert.ok(progress2.text().indexOf("2 / 3") >= 0, "the requeued item is back in the round");

  const rounds = 6;
  for (let i = 0; i < rounds; i += 1) {
    const reveal = findByText(sheet, "显示答案");
    if (reveal) reveal.dispatch("click");
    const buttons = container.querySelector(".pcv4__review-rating");
    if (buttons && buttons.childNodes.length) buttons.childNodes[2].dispatch("click");
    const next = findByText(sheet, "下一题");
    if (next) next.dispatch("click");
  }
  const done = container.querySelector(".pcv4__review-progress");
  assert.ok(done.text().indexOf("这一轮复习完成") >= 0, "the round ends on a summary");
  assert.ok(done.text().indexOf("自评分布") >= 0, "the summary shows the rating distribution");
  assert.ok(done.text().indexOf("最需要再看的概念") >= 0, "the summary shows the weakest concepts");
  assert.ok(done.text().indexOf("正确率") < 0, "the summary shows no accuracy score");
});

// 9 — the PDF html escapes everything and separates the concept pages.
scenario("the PDF html escapes model text and separates the pages", () => {
  const withHtml = summary();
  withHtml.note.concepts[0].oneLine = "<script>alert(1)</script>";
  withHtml.note.concepts[0].why = "a & b < c";
  const html = noteV4.buildPdfHtml(withHtml, { lang: "chinese" });
  assert.ok(html.indexOf("<script>alert(1)</script>") < 0, "the script tag is escaped");
  assert.ok(html.indexOf("&lt;script&gt;") >= 0, "the script tag is escaped as text");
  assert.ok(html.indexOf("a &amp; b &lt; c") >= 0, "ampersands and brackets are escaped");
  assert.ok(html.indexOf("pd-section--concepts") >= 0, "the concepts start on a new page");
  assert.ok(html.indexOf("pd-section--answers") >= 0, "the answers are on their own page");
  assert.ok(html.indexOf("break-before: page") >= 0, "the page breaks are declared");
  assert.ok(html.indexOf("复习题") >= 0, "the review questions are exported");
});

// 10 — the copy is bilingual and never leaks the internal vocabulary.
scenario("the copy is bilingual and free of internal words", () => {
  const zh = noteV4.t("chinese", "incomplete");
  const en = noteV4.t("english", "incomplete");
  assert.ok(zh && en && zh !== en, "both languages are available");
  assert.ok(noteV4.t("chinese", "refillHint") !== noteV4.t("english", "refillHint"), "the refill hint is localised");
  assert.ok(noteV4.t("chinese", "conceptGap").indexOf("这一节") < 0, "the refill names the explanation, not the section");
  ["partial", "degraded", "gate", "atom", "dossier"].forEach((word) => {
    Object.keys(noteV4.copy.chinese).forEach((key) => {
      assert.ok(String(noteV4.copy.chinese[key]).indexOf(word) < 0, "no internal word in the Chinese copy: " + word);
      assert.ok(String(noteV4.copy.english[key]).indexOf(word) < 0, "no internal word in the English copy: " + word);
    });
  });
  Object.keys(noteV4.copy.chinese).forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(noteV4.copy.english, key), "the English copy carries " + key);
  });
  Object.keys(noteV4.copy.english).forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(noteV4.copy.chinese, key), "the Chinese copy carries " + key);
  });
});

// 11 — the stylesheet stays inside the app theme and paints no box of its own.
scenario("the stylesheet is token-driven and box-free", () => {
  const fs = require("fs");
  const path = require("path");
  const css = fs.readFileSync(path.join(__dirname, "post-class-note-v4.css"), "utf8");
  assert.ok(css.indexOf("--pcv4-measure: 700px") >= 0, "the reading measure is pinned");
  assert.ok(css.indexOf("var(--surface-canvas") >= 0, "the theme tokens are used");
  assert.ok(css.indexOf("--surface-raised") >= 0, "the raised surface is used for the review sheet only");
  assert.ok(css.indexOf("--color-gray-") < 0, "no stray Tailwind palette");
  assert.ok(css.indexOf(".pcv4__block") < 0, "no block container");
  assert.ok(css.indexOf(".pcv4__card") < 0, "no card container");
  assert.ok(css.indexOf(".pcv4__toc") < 0, "no index column");
  assert.ok(css.indexOf(".pcv4__banner") < 0, "no banner box");
});

// 12 — the real shadow note renders every concept without a card shell.
// Skipped when the sample is not on this machine.
scenario("the real shadow note renders every concept", () => {
  const os = require("os");
  const fs = require("fs");
  const path = require("path");
  const sample = path.join(
    os.homedir(),
    "AppData", "Roaming", "socratopia", "project-data", "accounts", "local", "profiles",
    "uolmzgq8", "worlds", "KU", "concept-summaries", ".shadow", "tdiXvGl4lp73neZtWz01B.json"
  );
  if (!fs.existsSync(sample)) {
    console.log("  --   the real sample is not on this machine, skipped");
    return;
  }
  const published = JSON.parse(fs.readFileSync(sample, "utf8"));
  const concepts = (published.note && published.note.concepts) || [];
  assert.ok(concepts.length >= 6, "the sample keeps 6-10 core concepts, got " + concepts.length);

  const container = makeElement("div", makeDocument());
  noteV4.mount(container, { summary: published, lang: "chinese", storage: makeStorage() });
  const sections = conceptsOf(container);
  assert.strictEqual(sections.length, concepts.length, "every concept became a section: " + sections.length + " vs " + concepts.length);
  assert.ok(container.querySelector(".pcv4__masthead"), "the real note gets the same masthead");
  assert.ok(container.text().indexOf(concepts[0].title) >= 0, "the first concept title is on screen");
  assert.ok(!/[ (（]m\d{5}/.test(container.text()), "no raw message id reaches the page");

  const html = noteV4.buildPdfHtml(published, { lang: "chinese" });
  assert.ok(html.indexOf("pd-section--concepts") >= 0, "the pdf has the concept pages");
  assert.ok(html.indexOf(concepts[0].title) >= 0, "the pdf carries the first concept title");

  const quoted = [];
  concepts.forEach((item) => {
    (item.learnerVoice || []).forEach((voice) => quoted.push(voice));
    (item.sources || []).forEach((source) => quoted.push(source));
  });
  assert.ok(quoted.length >= 3, "the sample quotes the classroom: " + quoted.length);
});

// ---------------------------------------------------------------- runner

(async function main() {
  let failed = 0;
  for (const item of scenarios) {
    try {
      await item.fn();
      console.log("  ok  " + item.name);
    } catch (error) {
      failed += 1;
      console.error("  FAIL  " + item.name);
      console.error("        " + (error && error.message ? error.message : error));
      if (error && error.stack) console.error(error.stack.split("\n").slice(1, 4).join("\n"));
    }
  }
  if (failed) {
    console.error("post-class-note-v4 smoke: FAIL (" + failed + "/" + scenarios.length + ")");
    process.exit(1);
  }
  console.log("post-class-note-v4 smoke: PASS (" + scenarios.length + " scenarios)");
})();
