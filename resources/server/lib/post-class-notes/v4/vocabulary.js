"use strict";

// Post-class notes 2.0 — the lesson's concept vocabulary.
//
// §4.4 step 1 assumes the extractor names concepts in the *course*
// vocabulary, because the concept graph and the KB queue are keyed by those
// names.  The extractor only sees the transcript, so it invents its own
// words: the real sample produced the hint "会被捕获进RED中" for the atoms
// about Python's `as` capture pattern.  Such a hint matches no candidate, so
// the cluster keeps no concept id, loses its textbook centrality, drops out
// of the core set, and the lesson's central topic never reaches the note.
//
// This module closes that gap deterministically.  The candidate titles whose
// *distinctive* terms actually occur in this lesson are collected and handed
// to the extractor, which is then told to reuse those names.  The extractor
// still decides what fits; it just stops guessing the vocabulary.
//
// The same document frequency drives the aligner's fit check: a segment that
// hundreds of KB cards use ("模块", "字典") cannot identify a concept, so it
// may not rescue a binding; a segment that two cards use ("捕获子模式") can.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.4 step 1.

var SEGMENT_SPLIT = /[\s_、，,。；;：:（）()【】\[\]／/·—\-的与和及]+/;

// A segment is distinctive when only a handful of candidate titles use it.
// A segment that only one card uses is always identifying; beyond that the
// share decides — 2 % of the vocabulary, so "模块" or "字典" (hundreds of
// cards) can never rescue a binding while "捕获子模式" (two cards) can.
var RARE_RATIO = 0.02;

// How many concept names the extractor may see.  The list is a hint, not a
// menu: 60 names cost ~400 tokens per chunk and cover every lesson's real
// topics with room to spare.
var VOCABULARY_LIMIT = 60;

function normalize(value) {
  return String(value == null ? "" : value).toLowerCase().replace(/\s+/g, "");
}

function segmentsOf(title) {
  return String(title == null ? "" : title)
    .split(SEGMENT_SPLIT)
    .map(function (part) { return part.trim(); })
    .filter(function (part) { return part.length >= 2; });
}

// How many candidate titles use each segment.  Built once per lesson.
function buildDocumentFrequency(candidates) {
  var df = {};
  var total = 0;
  (candidates || []).forEach(function (candidate) {
    if (!candidate) return;
    var title = normalize(candidate.title || candidate.conceptId);
    if (!title) return;
    total += 1;
    var seen = {};
    segmentsOf(candidate.title || candidate.conceptId).forEach(function (segment) {
      var key = normalize(segment);
      if (!key || seen[key]) return;
      seen[key] = true;
      df[key] = (df[key] || 0) + 1;
    });
  });
  return { df: df, total: total };
}

function isDistinctive(segment, documentFrequency, options) {
  var opts = options || {};
  var ratio = opts.rareRatio === undefined ? RARE_RATIO : opts.rareRatio;
  var frequency = documentFrequency || { df: {}, total: 0 };
  var count = (frequency.df && frequency.df[segment]) || 0;
  // Only this one card uses the term — it identifies the concept by itself.
  if (count <= 1) return true;
  var total = frequency.total || 0;
  if (!total) return true;
  return count / total <= ratio;
}

// The concept names this lesson can plausibly talk about: the candidate
// titles with a distinctive term that occurs in the transcript.
function lessonVocabulary(candidates, corpusText, options) {
  var opts = options || {};
  var limit = opts.limit || VOCABULARY_LIMIT;
  var documentFrequency = buildDocumentFrequency(candidates);
  var corpus = normalize(corpusText);
  var scored = [];

  (candidates || []).forEach(function (candidate) {
    if (!candidate) return;
    var title = String(candidate.title || "").trim();
    if (!title) return;
    var hits = 0;
    var distinctive = false;
    segmentsOf(title).forEach(function (segment) {
      var key = normalize(segment);
      if (!key || corpus.indexOf(key) < 0) return;
      hits += 1;
      if (isDistinctive(key, documentFrequency, opts)) distinctive = true;
    });
    var full = normalize(title);
    if (full && corpus.indexOf(full) >= 0) {
      hits += 2;
      distinctive = true;
    }
    if (!distinctive) return;
    scored.push({
      conceptId: candidate.conceptId || "",
      title: title,
      hits: hits,
      source: candidate.source || ""
    });
  });

  scored.sort(function (a, b) {
    if (b.hits !== a.hits) return b.hits - a.hits;
    return a.title.length - b.title.length;
  });

  var kept = scored.slice(0, limit);
  return {
    names: kept.map(function (entry) { return entry.title; }),
    entries: kept,
    df: documentFrequency.df,
    total: documentFrequency.total,
    documentFrequency: documentFrequency
  };
}

module.exports = {
  RARE_RATIO: RARE_RATIO,
  VOCABULARY_LIMIT: VOCABULARY_LIMIT,
  SEGMENT_SPLIT: SEGMENT_SPLIT,
  normalize: normalize,
  segmentsOf: segmentsOf,
  buildDocumentFrequency: buildDocumentFrequency,
  isDistinctive: isDistinctive,
  lessonVocabulary: lessonVocabulary
};
