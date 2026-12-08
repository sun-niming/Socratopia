"use strict";

// Post-class notes 2.0 — stage 6: review builder.
//
// The v3 pipeline appended two questions to the end of the note and called
// that a review layer.  2.0 makes the questions the point: every core
// concept gets at least one item, the five item types have distinct jobs,
// and every answer has to be derivable from the dossier — which is why the
// builder is deterministic rather than a model call.  A generated question
// whose answer cannot be found in the dossier is worse than no question.
//
// The spaced-repetition ladder (1 / 3 / 7 / 21 days, with the self-rating
// rule) is emitted alongside the items; scheduling itself is P3, so the file
// is only written when the caller asks for it.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.8, §3.4.

var schema = require("./schema.js");

var DAY_MS = 24 * 60 * 60 * 1000;
var INTERVALS = [1, 3, 7, 21];
var MAX_ITEMS = 12;
var MIN_TYPES = 3;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

var CONTRAST_MARKERS = /区别|不同|混淆|容易混|对比|区分|vs\.?|versus|differ/i;
var APPLY_MARKERS = /给定|如果|输入|输出|预测|写出|结果|what happens|given|output/i;
var TRANSFER_MARKERS = /三层|嵌套|换|改成|如果.*会|transfer|instead/i;

function inferType(prompt, dossier) {
  var value = String(prompt || "");
  if (CONTRAST_MARKERS.test(value)) return "discriminate";
  if (TRANSFER_MARKERS.test(value)) return "transfer";
  if (APPLY_MARKERS.test(value)) return "apply";
  if (dossier && dossier.mechanism && dossier.mechanism.steps.length) return "explain";
  return "recall";
}

// The answer a question may cite, derived from the dossier itself.
function answerFromDossier(dossier, type) {
  if (!dossier) return "";
  if (type === "recall") return dossier.oneLine;
  if (type === "explain") {
    if (dossier.mechanism && dossier.mechanism.summary) return dossier.mechanism.summary;
    if (dossier.mechanism && dossier.mechanism.steps.length) {
      return dossier.mechanism.steps.map(function (step) { return step.text; }).join(" → ");
    }
    return dossier.why;
  }
  if (type === "apply") {
    if (dossier.workedExample) {
      var parts = [];
      if (dossier.workedExample.code) parts.push(dossier.workedExample.code);
      if (dossier.workedExample.output) parts.push(dossier.workedExample.output);
      if (dossier.workedExample.note) parts.push(dossier.workedExample.note);
      return parts.join(" ");
    }
    return "";
  }
  if (type === "discriminate") {
    if (dossier.contrast && dossier.contrast.length) {
      var contrast = dossier.contrast[0];
      return (contrast.withConcept ? "与 " + contrast.withConcept + " 的分界：" : "") + contrast.boundary
        + (contrast.similarity ? "（相同点：" + contrast.similarity + "）" : "");
    }
    if (dossier.misconception) {
      return (dossier.misconception.learnerBelief ? "学习者原以为：" + dossier.misconception.learnerBelief : "")
        + (dossier.misconception.correction ? "；实际：" + dossier.misconception.correction : "");
    }
    return "";
  }
  if (type === "transfer") {
    if (dossier.mechanism && dossier.mechanism.conditions.length) {
      return dossier.mechanism.conditions.join("；");
    }
    return dossier.why || dossier.oneLine;
  }
  return dossier.oneLine;
}

function promptFor(dossier, type) {
  if (!dossier) return "";
  if (type === "recall") {
    return "不看笔记，用自己的话说出「" + dossier.title + "」是什么。";
  }
  if (type === "explain") {
    return "解释「" + dossier.title + "」是怎么运作的。";
  }
  if (type === "apply") {
    return "把「" + dossier.title + "」用到课堂里的例子上：输入是什么，输出是什么。";
  }
  if (type === "discriminate") {
    var other = dossier.contrast && dossier.contrast.length ? dossier.contrast[0].withConcept : "";
    return other
      ? "「" + dossier.title + "」与「" + other + "」的分界在哪里？"
      : "「" + dossier.title + "」最容易和什么混淆？分界在哪里？";
  }
  if (type === "transfer") {
    var condition = dossier.mechanism && dossier.mechanism.conditions.length ? dossier.mechanism.conditions[0] : "";
    return condition
      ? "把「" + dossier.title + "」放到「" + condition + "」的情形下，会发生什么？"
      : "把「" + dossier.title + "」迁移到一个新情形里，边界还成立吗？";
  }
  return "";
}

// The types a dossier can support, in the order they are preferred when the
// prompt gives no hint.
function availableTypes(dossier) {
  var out = [];
  if (dossier.contrast && dossier.contrast.length) out.push("discriminate");
  else if (dossier.misconception) out.push("discriminate");
  if (dossier.mechanism && dossier.mechanism.conditions.length) out.push("transfer");
  if (dossier.workedExample) out.push("apply");
  if (dossier.mechanism && dossier.mechanism.steps.length) out.push("explain");
  out.push("recall");
  return out;
}

// One concept -> up to `limit` items, each with a distinct type.
//
// The dossier's own `checks` come first: they are the questions the tutor
// already wrote.  When they run out, the remaining types are derived from the
// dossier, so every answer is derivable from the dossier itself.
function itemsForDossier(dossier, limit) {
  var max = Math.max(1, Number(limit) || 2);
  var out = [];
  var usedTypes = {};

  (dossier.checks || []).forEach(function (check) {
    if (out.length >= max) return;
    var type = inferType(check.prompt, dossier);
    if (usedTypes[type]) {
      var fallback = availableTypes(dossier).filter(function (candidate) { return !usedTypes[candidate]; })[0];
      if (!fallback) return;
      type = fallback;
    }
    usedTypes[type] = true;
    var answer = text(check.answer) || answerFromDossier(dossier, type);
    if (!answer) return;
    out.push({
      conceptId: dossier.conceptId,
      type: type,
      prompt: text(check.prompt),
      answer: answer,
      rubric: text(check.rubric),
      difficulty: Math.round(schema.clamp(check.difficulty, 1, 3)),
      sourceMessageIds: (dossier.sources || []).map(function (source) { return source.messageId; }).filter(Boolean).slice(0, 4)
    });
  });

  var order = availableTypes(dossier);
  while (out.length < max) {
    var chosen = null;
    for (var i = 0; i < order.length; i++) {
      if (usedTypes[order[i]]) continue;
      var answer2 = answerFromDossier(dossier, order[i]);
      if (!answer2) continue;
      var prompt2 = promptFor(dossier, order[i]);
      if (!prompt2) continue;
      chosen = { type: order[i], answer: answer2, prompt: prompt2 };
      break;
    }
    if (!chosen) break;
    usedTypes[chosen.type] = true;
    out.push({
      conceptId: dossier.conceptId,
      type: chosen.type,
      prompt: chosen.prompt,
      answer: chosen.answer,
      rubric: "",
      difficulty: chosen.type === "recall" ? 1 : 2,
      sourceMessageIds: (dossier.sources || []).map(function (source) { return source.messageId; }).filter(Boolean).slice(0, 4)
    });
  }

  return out;
}

// §4.8 the spaced-repetition ladder.
function scheduleFor(item, generatedAt) {
  var base = Number(generatedAt) || Date.now();
  var out = [];
  var offset = 0;
  for (var stage = 0; stage < INTERVALS.length; stage++) {
    offset += INTERVALS[stage];
    out.push({
      itemId: item.itemId,
      dueAt: base + offset * DAY_MS,
      intervalDays: INTERVALS[stage],
      stage: stage,
      rating: 0
    });
  }
  return out;
}

// §4.8 `review-builder.buildReview(dossiers, options)`.
//
// Every core concept gets at least one item first; a second item follows
// while the total stays inside the cap, and a third is added only to reach
// the three-type minimum the review gate demands.
function buildReview(dossiers, options) {
  var opts = options || {};
  var generatedAt = Number(opts.generatedAt) || Date.now();
  var maxItems = Number(opts.maxItems) || MAX_ITEMS;

  var perDossier = [];
  (dossiers || []).forEach(function (dossier) {
    if (!dossier || !dossier.conceptId) return;
    perDossier.push(itemsForDossier(dossier, 3));
  });

  var chosen = [];
  perDossier.forEach(function (list) {
    if (list[0]) chosen.push({ order: 0, item: list[0] });
  });
  for (var i = 0; i < perDossier.length && chosen.length < maxItems; i++) {
    if (perDossier[i][1]) chosen.push({ order: 1, item: perDossier[i][1] });
  }

  var types = countTypes(chosen.map(function (entry) { return entry.item; }));
  for (var j = 0; j < perDossier.length && chosen.length < maxItems && types.length < MIN_TYPES; j++) {
    var extra = perDossier[j][2];
    if (!extra) continue;
    if (types.indexOf(extra.type) >= 0) continue;
    chosen.push({ order: 2, item: extra });
    types = countTypes(chosen.map(function (entry) { return entry.item; }));
  }

  var items = chosen
    .sort(function (a, b) { return a.order - b.order; })
    .map(function (entry) { return entry.item; })
    .map(function (item, index) { return schema.normalizeReviewItem(item, index, item.conceptId); })
    .filter(Boolean);

  var schedule = [];
  items.forEach(function (item) {
    if (!opts.withSchedule) return;
    schedule = schedule.concat(scheduleFor(item, generatedAt));
  });

  var finalTypes = countTypes(items);

  return {
    items: items,
    schedule: schedule,
    typeCount: finalTypes.length,
    types: finalTypes
  };
}

function countTypes(items) {
  var types = [];
  (items || []).forEach(function (item) {
    if (item && item.type && types.indexOf(item.type) < 0) types.push(item.type);
  });
  return types;
}

// The self-rating rule from §4.8: 1 halves the interval, 2 keeps it, 3 keeps
// the ladder, 4 doubles it.
function nextIntervalDays(stage, rating) {
  var index = Math.max(0, Math.min(INTERVALS.length - 1, stage));
  var base = INTERVALS[index];
  if (rating === 1) return Math.max(1, Math.round(base / 2));
  if (rating === 2) return base;
  if (rating === 3) return base;
  if (rating === 4) return base * 2;
  return base;
}

module.exports = {
  DAY_MS: DAY_MS,
  INTERVALS: INTERVALS,
  MAX_ITEMS: MAX_ITEMS,
  MIN_TYPES: MIN_TYPES,
  inferType: inferType,
  answerFromDossier: answerFromDossier,
  promptFor: promptFor,
  availableTypes: availableTypes,
  itemsForDossier: itemsForDossier,
  countTypes: countTypes,
  scheduleFor: scheduleFor,
  buildReview: buildReview,
  nextIntervalDays: nextIntervalDays
};
