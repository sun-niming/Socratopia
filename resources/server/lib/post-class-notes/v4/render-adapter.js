"use strict";

// Post-class notes 2.0 — the legacy projection.
//
// The shipped frontend and the PDF renderer read `summary.sections`, an
// eight-type structure.  v4 does not replace that renderer: it projects the
// dossier note back onto the same eight section types, so a v4 note opens in
// the old UI and a v3 note keeps rendering exactly as before.
//
// The projection is lossy on purpose — a dossier is richer than a concept
// card — but it is never *wrong*: the body of a projected concept is the
// dossier's own text, assembled from its slots.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §7.9, §8.5, §8.6.

var schema = require("./schema.js");

var SECTION_TYPES = ["tldr", "narrative", "concepts", "key-insight", "open-question", "key-terms", "review-questions", "notes"];

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

// The legacy sections carry the *original* message index, not the v4
// message id, so old clients keep resolving the same anchors.
function indexOfMessageId(messageId) {
  var match = String(messageId || "").match(/(\d+)\s*$/);
  if (!match) return null;
  var index = Number(match[1]);
  return isFinite(index) ? index : null;
}

function sourceIndexesOf(dossier) {
  var out = [];
  (dossier.sources || []).forEach(function (source) {
    var index = indexOfMessageId(source.messageId);
    if (index !== null && out.indexOf(index) < 0) out.push(index);
  });
  (dossier.learnerVoice || []).forEach(function (item) {
    var index = indexOfMessageId(item.messageId);
    if (index !== null && out.indexOf(index) < 0) out.push(index);
  });
  return out.sort(function (a, b) { return a - b; });
}

// The dossier's own text, as Markdown.  Every part comes from a slot, so the
// projection never invents a sentence.
function dossierBody(dossier) {
  var lines = [];

  if (dossier.oneLine) lines.push(dossier.oneLine);

  if (dossier.why) {
    lines.push("");
    lines.push("**为什么值得学**");
    lines.push(dossier.why);
  }

  if (dossier.mechanism) {
    if (dossier.mechanism.summary) {
      lines.push("");
      lines.push("**机制**");
      lines.push(dossier.mechanism.summary);
    }
    if (dossier.mechanism.steps.length) {
      lines.push("");
      lines.push("**机制**");
      dossier.mechanism.steps.forEach(function (step, index) {
        lines.push((index + 1) + ". " + step.text);
      });
    }
    if (dossier.mechanism.conditions.length) {
      lines.push("");
      lines.push("**条件**");
      dossier.mechanism.conditions.forEach(function (condition) {
        lines.push("- " + condition);
      });
    }
  }

  if (dossier.workedExample) {
    lines.push("");
    lines.push("**例子**");
    if (dossier.workedExample.note) lines.push(dossier.workedExample.note);
    if (dossier.workedExample.code) {
      lines.push("");
      lines.push("```");
      lines.push(dossier.workedExample.code);
      lines.push("```");
    }
    if (dossier.workedExample.output) {
      lines.push("");
      lines.push("```");
      lines.push(dossier.workedExample.output);
      lines.push("```");
    }
  }

  if (dossier.contrast && dossier.contrast.length) {
    lines.push("");
    lines.push("**容易混淆**");
    dossier.contrast.forEach(function (item) {
      var head = item.withConcept ? "**" + item.withConcept + "**" : "";
      var body = item.boundary + (item.similarity ? "（相同点：" + item.similarity + "）" : "");
      lines.push("- " + (head ? head + "：" : "") + body);
    });
  }

  if (dossier.misconception) {
    lines.push("");
    lines.push("**我错在哪**");
    if (dossier.misconception.learnerBelief) lines.push("- 学习者原以为：" + dossier.misconception.learnerBelief);
    if (dossier.misconception.correction) lines.push("- 实际：" + dossier.misconception.correction);
  }

  if (dossier.learnerVoice && dossier.learnerVoice.length) {
    lines.push("");
    lines.push("**我当时怎么说的**");
    dossier.learnerVoice.forEach(function (item) {
      lines.push("- 「" + item.quote + "」" + (item.note ? "（" + item.note + "）" : ""));
    });
  }

  if (dossier.textbookAnchor) {
    lines.push("");
    lines.push("**教材第 " + (dossier.textbookAnchor.page === null ? "?" : dossier.textbookAnchor.page) + " 页**");
    if (dossier.textbookAnchor.original) lines.push(dossier.textbookAnchor.original);
    if (dossier.textbookAnchor.translation) lines.push(dossier.textbookAnchor.translation);
  }

  if (dossier.checks && dossier.checks.length) {
    lines.push("");
    lines.push("**自测**");
    dossier.checks.forEach(function (check, index) {
      lines.push((index + 1) + ". " + check.prompt + (check.answer ? "（答案：" + check.answer + "）" : ""));
    });
  }

  if (dossier.gaps && dossier.gaps.length) {
    lines.push("");
    lines.push("**待补充**");
    dossier.gaps.forEach(function (gap) {
      lines.push("- " + gap);
    });
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function notesSection(note, language) {
  var english = language === "english";
  var lines = [];
  var profile = note.learnerProfile || {};
  var hasProfile = false;

  if ((profile.strengths || []).length) {
    lines.push(english ? "**Strengths**" : "**强项**");
    profile.strengths.forEach(function (item) { lines.push("- " + item); });
    lines.push("");
    hasProfile = true;
  }
  if ((profile.misconceptions || []).length) {
    lines.push(english ? "**Misconceptions**" : "**误区**");
    profile.misconceptions.forEach(function (item) {
      lines.push("- " + item.belief + (item.corrected ? (english ? " (corrected)" : "（已纠正）") : (english ? " (not corrected)" : "（尚未纠正）")));
    });
    lines.push("");
    hasProfile = true;
  }
  if ((profile.nextSteps || []).length) {
    lines.push(english ? "**Next steps**" : "**下一步**");
    profile.nextSteps.forEach(function (item) { lines.push("- " + item); });
    lines.push("");
    hasProfile = true;
  }
  if ((note.gaps || []).length) {
    lines.push(english ? "**Gaps**" : "**待补充**");
    note.gaps.forEach(function (gap) { lines.push("- " + gap); });
    lines.push("");
    hasProfile = true;
  }

  // A note with nothing in it projects nothing: a generation banner on an
  // empty page is noise, not provenance.
  if (!hasProfile && !(note.concepts || []).length) return "";

  var provenance = note.provenance || {};
  lines.push(english
    ? "_Generated with " + (provenance.promptVersion || "post-class-v4") + " · " + (provenance.generatedAt || "") + "_"
    : "_由 " + (provenance.promptVersion || "post-class-v4") + " 生成 · " + (provenance.generatedAt || "") + "_");

  return lines.join("\n").trim();
}

// §7.9: the reading order of the projected cards follows the concept hub
// (2026-11-30) — the central concept first, then its branches — instead of
// the flat plan order.
function hubOrderedDossiers(note) {
  var dossiers = (note.concepts || []).slice();
  var hub = note.lesson && note.lesson.conceptHub;
  if (!hub || !hub.centerId) return dossiers;
  var byId = {};
  dossiers.forEach(function (dossier) { byId[dossier.conceptId] = dossier; });
  if (!byId[hub.centerId]) return dossiers;
  var out = [byId[hub.centerId]];
  (hub.branches || []).forEach(function (branch) {
    var dossier = byId[branch.conceptId];
    if (dossier && out.indexOf(dossier) < 0) out.push(dossier);
  });
  dossiers.forEach(function (dossier) {
    if (out.indexOf(dossier) < 0) out.push(dossier);
  });
  return out;
}

// §7.9 `render-adapter.toLegacySections(note, options)`.
function toLegacySections(note, options) {
  var opts = options || {};
  var language = opts.language || (note && note.language) || "chinese";
  var sections = [];
  if (!note || typeof note !== "object") return sections;

  var lesson = note.lesson || {};

  if (text(lesson.oneLine)) {
    sections.push({ type: "tldr", content: lesson.oneLine });
  }
  if (text(lesson.narrative)) {
    sections.push({ type: "narrative", content: lesson.narrative });
  }

  var concepts = [];
  hubOrderedDossiers(note).forEach(function (dossier) {
    var body = dossierBody(dossier);
    if (!dossier.title || !body) return;
    var item = { name: dossier.title, body: body };
    var indexes = sourceIndexesOf(dossier);
    if (indexes.length) item.sourceMessageIndexes = indexes;
    concepts.push(item);
  });
  if (concepts.length) sections.push({ type: "concepts", items: concepts });

  var insight = null;
  var insights = (lesson && Array.isArray(lesson.insights)) ? lesson.insights : [];
  var strengths = (note.learnerProfile && note.learnerProfile.strengths) || [];
  // 2026-11-30: the insight is what *landed* — an insight sourced from the
  // learner's own words, not the first strength in the profile.
  var insightText = insights.length ? text(insights[0].text) : (strengths.length ? strengths[0] : "");
  if (insightText) {
    insight = { type: "key-insight", content: insightText };
    var anchorDossier = null;
    if (insights.length && insights[0].conceptId) {
      (note.concepts || []).forEach(function (dossier) {
        if (!anchorDossier && dossier.conceptId === insights[0].conceptId) anchorDossier = dossier;
      });
    }
    if (!anchorDossier) anchorDossier = (note.concepts || [])[0];
    var indexes = anchorDossier ? sourceIndexesOf(anchorDossier) : [];
    if (indexes.length) insight.sourceMessageIndexes = indexes;
    sections.push(insight);
  }

  if ((note.openQuestions || []).length) {
    var firstOpen = note.openQuestions[0];
    var openContent = firstOpen.question;
    if (text(firstOpen.reason)) openContent += "（" + text(firstOpen.reason) + "）";
    sections.push({ type: "open-question", content: openContent });
  }

  var terms = [];
  (note.supporting || []).slice().sort(function (a, b) {
    return ((b.atomIds || []).length - (a.atomIds || []).length);
  }).slice(0, 12).forEach(function (entry) {
    if (!entry.title || !entry.oneLine) return;
    terms.push({ term: entry.title, definition: entry.oneLine });
  });
  if (terms.length) sections.push({ type: "key-terms", items: terms });

  var questions = [];
  (((note.review && note.review.items) || [])).slice(0, 5).forEach(function (item) {
    if (!item.prompt) return;
    var question = { question: item.prompt };
    if (item.answer) question.answer = item.answer;
    if (item.rubric) question.hint = item.rubric;
    questions.push(question);
  });
  if (questions.length) sections.push({ type: "review-questions", items: questions });

  var notes = notesSection(note, language);
  if (notes) sections.push({ type: "notes", title: language === "english" ? "Learner profile" : "学习画像", content: notes });

  return sections;
}

// A v4 note and its legacy projection in one object — the shape the
// canonical `concept-summaries/<conversationId>.json` file stores.
function toLegacySummary(note, options) {
  var opts = options || {};
  var provenance = (note && note.provenance) || {};
  return {
    conversationId: (note && note.conversationId) || "",
    generatedAt: provenance.generatedAt || 0,
    pagesRange: null,
    sections: toLegacySections(note, opts),
    generationMeta: Object.assign({}, opts.generationMeta || {}, {
      pipelineVersion: provenance.promptVersion || "post-class-v4.1",
      schemaVersion: schema.SCHEMA_VERSION,
      decision: opts.decision || "ready",
      sourceHash: provenance.sourceHash || "",
      sourceMessageCount: provenance.messageCount || 0,
      generatedAt: provenance.generatedAt || 0
    })
  };
}

// The PDF renderer reads the same section structure; v4 keeps one code path
// for both.
function toPdfSections(note, options) {
  return toLegacySections(note, options);
}

module.exports = {
  SECTION_TYPES: SECTION_TYPES,
  indexOfMessageId: indexOfMessageId,
  sourceIndexesOf: sourceIndexesOf,
  dossierBody: dossierBody,
  notesSection: notesSection,
  hubOrderedDossiers: hubOrderedDossiers,
  toLegacySections: toLegacySections,
  toLegacySummary: toLegacySummary,
  toPdfSections: toPdfSections
};
