"use strict";

// Post-class notes 2.0 — stage 2: concept alignment.
//
// The pipeline's central move happens here.  v3 asked the model to merge 54
// topics into 10-16 concepts and the model answered with 54 one-line cards,
// because the coverage pressure was higher than the depth incentive.  2.0
// inverts the order: the *core set is chosen first*, deterministically, from
// the evidence itself — and only then does anything get written.
//
// Deterministic first, LLM second: clustering, salience and the core count
// are computed from the atoms, the concept graph and the KB queue.  The model
// is consulted at most once, and only about the groups the deterministic pass
// could not decide.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4.4.

var prompts = require("./prompts.js");
var schema = require("./schema.js");
var vocabularyModule = require("./vocabulary.js");

var CORE_MIN = 6;
var CORE_MAX = 10;
var CORE_MIN_DEEP = 8;
var CORE_MAX_DEEP = 12;
// §4.4 step 3: the leftovers are written up as *supporting* concepts, not
// thrown away.  The UI shows a collapsed index of them, so the list is
// longer than the "5-15" the information architecture suggests for the
// visible index — but every key atom has to land somewhere, or G5 (key
// evidence utilization) can never pass.
var SUPPORTING_MAX = 30;

var MERGE_THRESHOLD = 0.8;
var AMBIGUOUS_THRESHOLD = 0.6;
var MAX_AMBIGUOUS_GROUPS = 5;

var LEARNER_TYPES = { misconception: true, correction: true };
var CODE_TYPES = { code: true, example: true };
var SOFT_CODE_TYPES = { analogy: true, contrast: true };

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

// §4.4 step 1.3: normalized title clustering (no spaces, no punctuation, no
// case).
function normalizeTitle(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[「」『』《》()（）\[\]【】"'“”‘’,.。;；:：!！?？、\-—_/\\|]+/g, "");
}

function bigrams(value) {
  var out = {};
  var source = String(value || "").replace(/\s+/g, "");
  if (source.length < 2) {
    if (source) out[source] = true;
    return out;
  }
  for (var i = 0; i < source.length - 1; i++) out[source.slice(i, i + 2)] = true;
  return out;
}

function jaccard(a, b) {
  var keysA = Object.keys(a);
  var keysB = Object.keys(b);
  if (!keysA.length || !keysB.length) return 0;
  var hits = 0;
  for (var i = 0; i < keysA.length; i++) if (b[keysA[i]]) hits += 1;
  return hits / (keysA.length + keysB.length - hits);
}

function similar(a, b) {
  var left = String(a || "").trim();
  var right = String(b || "").trim();
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.indexOf(right) >= 0 || right.indexOf(left) >= 0) return 0.9;
  return jaccard(bigrams(left), bigrams(right));
}

// A deterministic title for an atom that carries no usable hint.
function deriveTitle(quote) {
  var value = String(quote || "").trim();
  if (!value) return "";
  var clause = value.split(/[，。；;,:：\n]/)[0] || value;
  clause = clause.replace(/^(所谓|简单说|也就是说|这里|因此|所以|另外|首先|其次|最后)/, "");
  clause = clause.replace(/\s+/g, " ").trim();
  if (clause.length > 28) clause = clause.slice(0, 28);
  return clause;
}

function candidateIndex(candidates) {
  var index = {};
  function add(key, entry) {
    var normalized = normalizeTitle(key);
    if (!normalized) return;
    if (!index[normalized]) index[normalized] = entry;
  }
  (candidates || []).forEach(function (candidate) {
    var entry = {
      conceptId: candidate.conceptId || "",
      title: candidate.title || "",
      aliases: candidate.aliases || [],
      source: candidate.source || "",
      sourcePages: candidate.sourcePages || [],
      prerequisites: candidate.prerequisites || []
    };
    add(entry.conceptId, entry);
    add(entry.title, entry);
    (entry.aliases || []).forEach(function (alias) { add(alias, entry); });
  });
  return index;
}

// The concept-graph entry behind a candidate, used for prerequisites and
// textbook centrality.
function conceptGraphIndex(conceptGraph) {
  var index = {};
  if (!conceptGraph || !Array.isArray(conceptGraph.concepts)) return index;
  conceptGraph.concepts.forEach(function (concept) {
    index[concept.conceptId] = concept;
    (concept.aliases || []).forEach(function (alias) {
      var key = normalizeTitle(alias);
      if (key && !index[key]) index[key] = concept;
    });
    var titleKey = normalizeTitle(concept.title);
    if (titleKey && !index[titleKey]) index[titleKey] = concept;
  });
  return index;
}

function matchCandidate(hints, quote, index) {
  var best = null;
  var bestScore = 0;
  (hints || []).forEach(function (hint) {
    var key = normalizeTitle(hint);
    if (key && index[key]) {
      if (1 > bestScore) { best = index[key]; bestScore = 1; }
      return;
    }
    Object.keys(index).forEach(function (candidateKey) {
      var score = similar(key, candidateKey);
      if (score > bestScore && score >= 0.85) {
        best = index[candidateKey];
        bestScore = score;
      }
    });
  });
  if (best) return best;

  // A candidate named inside the quote itself is still a match.
  var haystack = normalizeTitle(quote);
  if (haystack) {
    Object.keys(index).forEach(function (candidateKey) {
      if (candidateKey.length < 3) return;
      if (haystack.indexOf(candidateKey) >= 0) {
        var score = similar(candidateKey, haystack);
        if (score > bestScore) { best = index[candidateKey]; bestScore = score; }
      }
    });
  }
  return best;
}

// §4.4 step 1: deterministic clustering.
function clusterAtoms(atoms, ctx) {
  var options = ctx || {};
  var index = candidateIndex(options.candidates);
  var clusters = [];
  var byKey = {};

  function clusterFor(key, seed) {
    if (!byKey[key]) {
      byKey[key] = {
        key: key,
        conceptId: (seed && seed.conceptId) || "",
        title: (seed && seed.title) || "",
        aliases: (seed && seed.aliases) || [],
        source: (seed && seed.source) || "",
        sourcePages: (seed && seed.sourcePages) || [],
        prerequisites: (seed && seed.prerequisites) || [],
        atoms: []
      };
      clusters.push(byKey[key]);
    } else if (seed) {
      if (!byKey[key].conceptId && seed.conceptId) byKey[key].conceptId = seed.conceptId;
      if (!byKey[key].title && seed.title) byKey[key].title = seed.title;
      if (!byKey[key].source && seed.source) byKey[key].source = seed.source;
    }
    return byKey[key];
  }

  (atoms || []).forEach(function (atom) {
    var hints = atom.conceptHints || [];
    var candidate = matchCandidate(hints, atom.quote, index);
    if (candidate) {
      var cluster = clusterFor(candidate.conceptId || candidate.title, candidate);
      cluster.atoms.push(atom);
      return;
    }
    var title = "";
    hints.forEach(function (hint) {
      var value = text(hint);
      if (value && value.length > title.length) title = value;
    });
    if (!title) title = deriveTitle(atom.quote);
    if (!title) return;
    var cluster2 = clusterFor(normalizeTitle(title) || title, { title: title });
    cluster2.atoms.push(atom);
  });

  return clusters;
}

// The atom that names the cluster best: a definition says what the thing
// *is*, a mechanism says how it works.  Both beat an example or a question.
var TITLE_ATOM_TYPES = ["definition", "mechanism", "learner_explanation"];

function titleAtomOf(cluster) {
  var atoms = cluster.atoms || [];
  for (var i = 0; i < TITLE_ATOM_TYPES.length; i++) {
    for (var j = 0; j < atoms.length; j++) {
      if (atoms[j] && atoms[j].type === TITLE_ATOM_TYPES[i]) return atoms[j];
    }
  }
  return atoms[0] || {};
}

// A concept-graph entry is only *this* concept's name when the classroom
// evidence actually talks about it.  The extractor proposes a concept hint
// per atom, and a hint can be wrong: the real sample produced a
// "random 模块的随机选择与采样" dossier whose evidence was about
// short-circuit evaluation.  §3.2 ("every claim must point back to an
// evidenceId") and G10 both break on such a mismatch, so the fit is checked
// here and the cluster is unbound — provisional identity, title re-derived
// from the evidence — when it fails.
var TITLE_SEGMENT_SPLIT = /[\s_、，,。；;：:（）()【】\[\]／/·—\-的与和及]+/;
var FIT_BIGRAM_MIN = 0.4;

function titleSegments(value) {
  return String(value == null ? "" : value)
    .split(TITLE_SEGMENT_SPLIT)
    .map(function (part) { return part.trim(); })
    .filter(function (part) { return part.length >= 2; });
}

function clusterCorpus(cluster) {
  return normalizeTitle((cluster.atoms || []).map(function (atom) {
    return String(atom.quote || "");
  }).join(" "));
}

// How much of the name's character bigrams show up in the evidence?
function bigramCoverage(name, corpus) {
  var grams = bigrams(normalizeTitle(name));
  var keys = Object.keys(grams);
  if (!keys.length) return 0;
  var hits = 0;
  keys.forEach(function (gram) {
    if (corpus.indexOf(gram) >= 0) hits += 1;
  });
  return hits / keys.length;
}

// A segment only identifies a concept when few course concepts use it.
// "模块" and "字典" appear in hundreds of KB cards, so they may never rescue
// a binding; "捕获子模式" appears in two, so it may.
function segmentIsDistinctive(segment, ctx) {
  var vocabulary = ctx && ctx.vocabulary;
  if (!vocabulary || !vocabulary.df) return true;
  return vocabularyModule.isDistinctive(segment, {
    df: vocabulary.df,
    total: vocabulary.total || 0
  }, {});
}

function conceptFitsCluster(cluster, ctx) {
  if (!cluster.conceptId) return true;
  // One atom is not enough evidence to condemn a binding: a single quote
  // may simply not repeat the concept's name.
  if ((cluster.atoms || []).length < 2) return true;
  var corpus = clusterCorpus(cluster);
  if (!corpus) return true;
  var names = [cluster.title].concat(cluster.aliases || []);
  for (var n = 0; n < names.length; n++) {
    var name = names[n];
    var key = normalizeTitle(name);
    if (!key || key.length < 2) continue;
    // The evidence names the concept outright — the strongest signal there is.
    if (corpus.indexOf(key) >= 0) return true;
    var segments = titleSegments(name);
    for (var i = 0; i < segments.length; i++) {
      var segment = normalizeTitle(segments[i]);
      if (segment.length < 2) continue;
      if (corpus.indexOf(segment) < 0) continue;
      if (!segmentIsDistinctive(segment, ctx)) continue;
      return true;
    }
    if (bigramCoverage(name, corpus) >= FIT_BIGRAM_MIN) return true;
  }
  return false;
}

// Drop the graph identity of a cluster whose evidence does not mention the
// concept.  The cluster keeps its atoms and gets a title derived from the
// evidence itself, so it still reaches the note — just without a borrowed
// concept id.
function unbindMismatchedClusters(clusters, ctx) {
  var used = {};
  var unbound = [];
  clusters.forEach(function (cluster) {
    if (used[cluster.key]) used[cluster.key] = (used[cluster.key] || 0) + 1;
    else used[cluster.key] = 1;
  });
  clusters.forEach(function (cluster) {
    if (!cluster.conceptId) return;
    if (conceptFitsCluster(cluster, ctx)) return;
    cluster.conceptId = "";
    cluster.source = "";
    cluster.aliases = [];
    // The pages belonged to the concept we just disowned; the atom's own
    // `page` field is the reliable anchor.
    cluster.sourcePages = [];
    cluster.title = deriveTitle(titleAtomOf(cluster).quote) || cluster.title;
    var key = normalizeTitle(cluster.title) || cluster.key;
    while (used[key]) { used[key] += 1; key = key + "-2"; }
    used[key] = 1;
    cluster.key = key;
    cluster.unbound = true;
    unbound.push(cluster.title);
  });
  return unbound;
}

// §4.4 step 4: merge clusters that are the same concept under two names.
function mergeClusters(clusters) {  var merged = [];
  clusters.forEach(function (cluster) {
    var target = null;
    for (var i = 0; i < merged.length; i++) {
      var score = Math.max(
        similar(cluster.title, merged[i].title),
        similar(normalizeTitle(cluster.title), normalizeTitle(merged[i].title))
      );
      if (score >= MERGE_THRESHOLD) { target = merged[i]; break; }
    }
    if (!target) {
      merged.push({
        key: cluster.key,
        conceptId: cluster.conceptId || "",
        title: cluster.title || "",
        aliases: (cluster.aliases || []).slice(),
        source: cluster.source || "",
        sourcePages: (cluster.sourcePages || []).slice(),
        prerequisites: (cluster.prerequisites || []).slice(),
        atoms: (cluster.atoms || []).slice()
      });
      return;
    }
    target.atoms = target.atoms.concat(cluster.atoms || []);
    if (!target.conceptId && cluster.conceptId) target.conceptId = cluster.conceptId;
    (cluster.aliases || []).forEach(function (alias) {
      if (alias && target.aliases.indexOf(alias) < 0) target.aliases.push(alias);
    });
    if (cluster.source && !target.source) target.source = cluster.source;
  });
  return merged;
}

// §4.4 step 2: the salience formula.
function scoreCluster(cluster, ctx) {
  var options = ctx || {};
  var atoms = cluster.atoms || [];
  var atomCount = atoms.length;

  var learnerSignal = 0;
  var codeOrExample = 0;
  var pages = [];
  atoms.forEach(function (atom) {
    if (LEARNER_TYPES[atom.type]) learnerSignal = 1;
    else if (atom.type === "learner_explanation" && learnerSignal < 0.5) learnerSignal = 0.5;
    if (CODE_TYPES[atom.type]) codeOrExample = 1;
    else if (SOFT_CODE_TYPES[atom.type] && codeOrExample < 0.5) codeOrExample = 0.5;
    if (atom.page) pages.push(atom.page);
  });

  var textbookCentrality = 0;
  if (cluster.source === "concept-graph" || cluster.source === "kb-queue") {
    textbookCentrality = 1;
  } else if (pages.length && (options.textbookCards || []).length) {
    var overlap = pages.some(function (page) {
      return (options.textbookCards || []).some(function (card) {
        return (card.sourcePages || []).indexOf(page) >= 0;
      });
    });
    textbookCentrality = overlap ? 0.5 : 0;
  }

  return {
    atomDensity: Math.min(1, atomCount / 8),
    learnerSignal: learnerSignal,
    textbookCentrality: textbookCentrality,
    codeOrExample: codeOrExample,
    prerequisiteCentrality: 0
  };
}

function salienceOf(scores) {
  return 0.30 * scores.atomDensity
    + 0.20 * scores.learnerSignal
    + 0.20 * scores.textbookCentrality
    + 0.15 * scores.codeOrExample
    + 0.15 * scores.prerequisiteCentrality;
}

// §4.4 step 3: how many core concepts a lesson gets.
function coreCountFor(teachingTurns, mode) {
  // Fast mode trades depth for latency: five dossiers instead of nine.
  if (mode === "fast") return 5;
  var turns = Math.max(0, Number(teachingTurns) || 0);
  var base = Math.ceil(Math.sqrt(turns)) + 2;
  var count = Math.max(CORE_MIN, Math.min(CORE_MAX, base));
  if (mode === "deep") count = Math.max(CORE_MIN_DEEP, Math.min(CORE_MAX_DEEP, count + 2));
  return count;
}

// §4.4 step 3: prerequisite closure.  A selected concept whose dependency is
// missing is either promoted (max +2) or demoted to supporting.
function applyPrerequisiteClosure(core, clusters, options) {
  var opts = options || {};
  var byId = {};
  clusters.forEach(function (cluster) {
    if (cluster.conceptId) byId[cluster.conceptId] = cluster;
  });
  var promoted = [];
  var demoted = [];

  core.forEach(function (item) {
    var cluster = byId[item.conceptId] || byId[item.title];
    var prerequisites = (cluster && cluster.prerequisites) || item.prerequisites || [];
    prerequisites.forEach(function (prerequisiteId) {
      var dependency = byId[prerequisiteId];
      if (!dependency) return;
      var already = core.some(function (entry) { return entry.conceptId === dependency.conceptId; });
      if (already) return;
      if (promoted.length < 2) {
        promoted.push({
          conceptId: dependency.conceptId || ("prov:" + schema.slug(dependency.title)),
          title: dependency.title,
          aliases: (dependency.aliases || []).slice(),
          salience: opts.salienceOf ? opts.salienceOf(dependency) : 0,
          atomIds: (dependency.atoms || []).map(function (atom) { return atom.atomId; }),
          reason: "prerequisite of " + item.title,
          prerequisites: (dependency.prerequisites || []).slice()
        });
        return;
      }
      demoted.push(dependency);
    });
  });

  return { promoted: promoted, demoted: demoted };
}

// The groups the deterministic pass could not decide.
function findAmbiguousGroups(clusters) {
  var groups = [];
  for (var i = 0; i < clusters.length; i++) {
    for (var j = i + 1; j < clusters.length; j++) {
      var score = similar(clusters[i].title, clusters[j].title);
      if (score >= AMBIGUOUS_THRESHOLD && score < MERGE_THRESHOLD) {
        groups.push({ a: clusters[i], b: clusters[j], score: score });
      }
    }
  }
  return groups.slice(0, MAX_AMBIGUOUS_GROUPS);
}

// §4.4 step 5: at most one LLM adjudication.
async function adjudicate(clusters, groups, ctx) {
  var context = ctx || {};
  if (!groups.length) return null;
  if (typeof context.requestJson !== "function") return null;

  var payload = groups.map(function (group) {
    return {
      a: { conceptId: group.a.conceptId, title: group.a.title, atoms: group.a.atoms.slice(0, 6) },
      b: { conceptId: group.b.conceptId, title: group.b.title, atoms: group.b.atoms.slice(0, 6) }
    };
  });

  var attempt = await context.requestJson({
    stage: "align",
    systemPrompt: prompts.systemFor("align", context.language || "chinese"),
    userContent: prompts.alignUserContent({
      language: context.language,
      atoms: payload,
      candidates: context.candidates || []
    }),
    maxTokens: (context.limits && context.limits.alignMaxTokens) || 2048,
    timeoutMs: (context.limits && context.limits.alignTimeoutMs) || 90000
  });

  if (!attempt || !attempt.ok) return null;
  var decision = attempt.value && typeof attempt.value === "object" ? attempt.value : {};
  return {
    merges: Array.isArray(decision.merges) ? decision.merges : [],
    core: Array.isArray(decision.core) ? decision.core : [],
    supporting: Array.isArray(decision.supporting) ? decision.supporting : [],
    deferred: Array.isArray(decision.deferred) ? decision.deferred : []
  };
}

function applyMerges(clusters, merges) {
  if (!Array.isArray(merges) || !merges.length) return clusters;
  var byKey = {};
  clusters.forEach(function (cluster) { byKey[cluster.key] = cluster; });
  var byConcept = {};
  clusters.forEach(function (cluster) { if (cluster.conceptId) byConcept[cluster.conceptId] = cluster; });
  var byTitle = {};
  clusters.forEach(function (cluster) { byTitle[normalizeTitle(cluster.title)] = cluster; });

  merges.forEach(function (merge) {
    if (!merge || !Array.isArray(merge.from) || !merge.from.length) return;
    var target = null;
    merge.from.forEach(function (id) {
      var cluster = byConcept[id] || byTitle[normalizeTitle(id)] || byKey[normalizeTitle(id)];
      if (!cluster) return;
      if (!target) { target = cluster; return; }
      target.atoms = target.atoms.concat(cluster.atoms);
      if (!target.conceptId && cluster.conceptId) target.conceptId = cluster.conceptId;
      cluster.aliases.forEach(function (alias) {
        if (alias && target.aliases.indexOf(alias) < 0) target.aliases.push(alias);
      });
      var index = clusters.indexOf(cluster);
      if (index >= 0) clusters.splice(index, 1);
    });
    if (target && merge.to) {
      var named = byConcept[merge.to] || byTitle[normalizeTitle(merge.to)];
      if (named && named !== target) {
        target.atoms = target.atoms.concat(named.atoms);
        var index2 = clusters.indexOf(named);
        if (index2 >= 0) clusters.splice(index2, 1);
      }
      if (!target.conceptId) target.conceptId = merge.to;
    }
  });

  return clusters;
}

function planItemOf(cluster, scores, reason) {
  return {
    conceptId: cluster.conceptId || ("prov:" + schema.slug(cluster.title)),
    title: cluster.title || cluster.conceptId,
    aliases: cluster.aliases.slice(),
    salience: Number(salienceOf(scores).toFixed(4)),
    atomIds: cluster.atoms.map(function (atom) { return atom.atomId; }),
    reason: reason || "",
    prerequisites: cluster.prerequisites.slice()
  };
}

// A supporting entry is one line of evidence, not a summary written by the
// model: the best atom of the cluster, clipped.  §3.2 `supporting[]`.
function oneLineOf(cluster) {
  var atoms = cluster.atoms || [];
  if (!atoms.length) return "";
  var best = null;
  atoms.forEach(function (atom) {
    if (!best) { best = atom; return; }
    var preferred = ["definition", "mechanism", "learner_explanation"];
    var rank = function (a) { var i = preferred.indexOf(a.type); return i < 0 ? preferred.length : i; };
    if (rank(atom) < rank(best)) best = atom;
  });
  var quote = String(best.quote || "").replace(/\s+/g, " ").trim();
  if (quote.length > 90) quote = quote.slice(0, 88) + "…";
  return quote;
}

// §4.4 `concept-aligner.alignConcepts(atoms, ctx)`.
async function alignConcepts(atoms, ctx) {
  var context = ctx || {};
  var clusters = mergeClusters(clusterAtoms(atoms, context));
  if (!clusters.length) {
    return { core: [], supporting: [], deferred: [], merges: [], clusters: [] };
  }

  // §4.4: an evidence/concept mismatch is repaired here, before any score
  // is computed, so the salience formula sees the concept the evidence
  // actually talks about.
  var unbound = unbindMismatchedClusters(clusters, context);
  if (unbound.length && context.logger && typeof context.logger.info === "function") {
    context.logger.info("[post-class-v4] stage=aligning unbound=" + unbound.length);
  }

  var groups = findAmbiguousGroups(clusters);
  var decision = null;
  if (groups.length && context.allowAdjudication !== false) {
    decision = await adjudicate(clusters, groups, context);
    if (decision && decision.merges.length) {
      clusters = applyMerges(clusters, decision.merges);
    }
  }

  var graphIndex = conceptGraphIndex(context.conceptGraph);
  var scores = {};
  clusters.forEach(function (cluster) {
    var clusterScores = scoreCluster(cluster, context);
    var graphConcept = cluster.conceptId ? graphIndex[cluster.conceptId] : null;
    if (graphConcept) {
      cluster.prerequisites = (graphConcept.prerequisites || []).slice();
      cluster.aliases = (graphConcept.aliases || []).slice();
      cluster.commonMisconceptions = (graphConcept.commonMisconceptions || []).slice();
    }
    scores[cluster.key] = clusterScores;
  });

  // §4.4 step 2 last term: a concept another core depends on.
  var coreCandidates = clusters.slice().sort(function (a, b) {
    return salienceOf(scores[b.key]) - salienceOf(scores[a.key]);
  });
  var target = coreCountFor(context.teachingTurns, context.mode);
  var prelim = coreCandidates.slice(0, target);
  var prelimIds = {};
  prelim.forEach(function (cluster) { if (cluster.conceptId) prelimIds[cluster.conceptId] = true; });
  coreCandidates.forEach(function (cluster) {
    (cluster.prerequisites || []).forEach(function (prerequisiteId) {
      if (prelimIds[prerequisiteId]) {
        scores[cluster.key].prerequisiteCentrality = 1;
      }
    });
  });

  coreCandidates.sort(function (a, b) {
    return salienceOf(scores[b.key]) - salienceOf(scores[a.key]);
  });

  var core = coreCandidates.slice(0, target).map(function (cluster) {
    return planItemOf(cluster, scores[cluster.key], reasonFor(cluster, scores[cluster.key]));
  });

  var closure = applyPrerequisiteClosure(core, coreCandidates, {
    salienceOf: function (cluster) { return scores[cluster.key] ? salienceOf(scores[cluster.key]) : 0; }
  });

  core = core.concat(closure.promoted);

  // v4.9: order core concepts in pedagogical learning order — prerequisites
  // first (topological sort), with ties broken by the earliest classroom turn
  // where each concept appeared (instead of raw salience descending).
  core = orderCoreConcepts(core, atoms);

  // §4.4: one dossier is written from at most ~30 atoms / 4000 tokens.  A
  // cluster that swallowed 27 atoms cannot be written into a single dossier,
  // so its tail was "assigned but never cited" — dead evidence that G5
  // counts as unused (real sample: 28 key atoms unused).  The cap keeps the
  // most salient atoms on the core concept and parks the rest as a
  // supporting entry, where G5 sees them and the learner can still find
  // them.
  var CORE_ATOM_LIMIT = 12;
  var atomsById = {};
  (atoms || []).forEach(function (atom) { atomsById[atom.atomId] = atom; });
  var coreTail = [];
  core.forEach(function (item) {
    if (!item.atomIds || item.atomIds.length <= CORE_ATOM_LIMIT) return;
    var objects = item.atomIds.map(function (id) { return atomsById[id]; }).filter(Boolean);
    var ranked = objects.slice().sort(function (a, b) {
      var diff = Number(b.salience || 0) - Number(a.salience || 0);
      if (diff) return diff;
      return String(a.atomId).localeCompare(String(b.atomId));
    });
    var kept = ranked.slice(0, CORE_ATOM_LIMIT);
    var keptIds = {};
    kept.forEach(function (atom) { keptIds[atom.atomId] = true; });
    item.atomIds = kept.map(function (atom) { return atom.atomId; });
    coreTail.push({ title: item.title, atoms: ranked.slice(CORE_ATOM_LIMIT) });
  });

  var coreKeys = {};
  core.forEach(function (item) {
    coreKeys[item.conceptId] = true;
    coreKeys[normalizeTitle(item.title)] = true;
  });

  var llmCore = {};
  if (decision) {
    decision.core.forEach(function (entry) {
      var id = text(entry && entry.conceptId);
      if (id) llmCore[id] = text(entry.reason);
    });
  }

  var rest = coreCandidates.filter(function (cluster) {
    return !coreKeys[cluster.conceptId] && !coreKeys[normalizeTitle(cluster.title)];
  });

  var llmSupporting = {};
  var llmDeferred = {};
  if (decision) {
    decision.supporting.forEach(function (id) { llmSupporting[text(id)] = true; });
    decision.deferred.forEach(function (id) { llmDeferred[text(id)] = true; });
  }

  var supporting = [];
  var deferred = [];

  // §4.3 / G5: a leftover that holds a *key* atom (salience ≥ 4) must not
  // fall off the end — it becomes a supporting entry instead of a deferred
  // cluster whose evidence nothing references.  The order of `rest` is kept
  // inside each group, so the score ranking still decides who comes first.
  var KEY_SALIENCE = 4;
  var holdsKeyAtom = function (cluster) {
    return (cluster.atoms || []).some(function (atom) { return Number(atom.salience) >= KEY_SALIENCE; });
  };
  var ordered = rest.filter(holdsKeyAtom).concat(rest.filter(function (cluster) { return !holdsKeyAtom(cluster); }));

  ordered.forEach(function (cluster) {
    var item = planItemOf(cluster, scores[cluster.key], "");
    if (llmDeferred[cluster.conceptId] || llmDeferred[normalizeTitle(cluster.title)]) {
      deferred.push({ title: item.title, reason: "deferred by adjudication", atomIds: item.atomIds });
      return;
    }
    if (llmSupporting[cluster.conceptId] || llmSupporting[normalizeTitle(cluster.title)]) {
      supporting.push({ title: item.title, oneLine: oneLineOf(cluster), atomIds: item.atomIds });
      return;
    }
    if (supporting.length < SUPPORTING_MAX || holdsKeyAtom(cluster)) {
      supporting.push({ title: item.title, oneLine: oneLineOf(cluster), atomIds: item.atomIds });
    } else {
      deferred.push({ title: item.title, reason: "not core for this lesson", atomIds: item.atomIds });
    }
  });

  // The parked tail of a core concept is supporting evidence, not a gap.
  coreTail.forEach(function (entry) {
    if (!entry.atoms.length) return;
    supporting.push({
      title: entry.title + "（其余课堂证据）",
      oneLine: oneLineOf({ atoms: entry.atoms }),
      atomIds: entry.atoms.map(function (atom) { return atom.atomId; })
    });
  });

  return {
    core: core,
    supporting: supporting,
    deferred: deferred,
    merges: (decision && decision.merges) || [],
    unbound: unbound,
    clusters: clusters.map(function (cluster) {
      return {
        conceptId: cluster.conceptId || ("prov:" + schema.slug(cluster.title)),
        title: cluster.title,
        atomIds: cluster.atoms.map(function (atom) { return atom.atomId; }),
        salience: scores[cluster.key] ? Number(salienceOf(scores[cluster.key]).toFixed(4)) : 0
      };
    })
  };
}

function reasonFor(cluster, scores) {
  var reasons = [];
  if (scores.learnerSignal >= 1) reasons.push("学习者在这里有真实误区或纠正");
  else if (scores.learnerSignal > 0) reasons.push("学习者自己说出了机制");
  if (scores.textbookCentrality >= 1) reasons.push("对齐概念图谱/知识库");
  if (scores.codeOrExample >= 1) reasons.push("有代码或例子");
  else if (scores.codeOrExample > 0) reasons.push("有类比或对比");
  if (scores.atomDensity >= 1) reasons.push("证据密度高");
  if (!reasons.length) reasons.push("证据集中");
  return reasons.join("；");
}


function messageSeqOf(messageId) {
  var match = /(\d+)/.exec(String(messageId || ""));
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function firstAnchorOf(item, atomsById) {
  var minTurn = Number.MAX_SAFE_INTEGER;
  var minSeq = Number.MAX_SAFE_INTEGER;
  (item.atomIds || []).forEach(function (id) {
    var atom = atomsById[id];
    if (!atom) return;
    var turn = Number(atom.turnIndex);
    if (isFinite(turn) && turn >= 0 && turn < minTurn) minTurn = turn;
    var seq = messageSeqOf(atom.messageId);
    if (seq < minSeq) minSeq = seq;
  });
  return { turn: minTurn, seq: minSeq };
}

function orderCoreConcepts(core, atoms) {
  if (!Array.isArray(core) || core.length <= 1) return core || [];
  var atomsById = {};
  (atoms || []).forEach(function (atom) {
    if (atom && atom.atomId) atomsById[atom.atomId] = atom;
  });

  var byId = {};
  var meta = {};
  core.forEach(function (item, idx) {
    var anchor = firstAnchorOf(item, atomsById);
    byId[item.conceptId] = item;
    meta[item.conceptId] = {
      turn: anchor.turn,
      seq: anchor.seq,
      salience: Number(item.salience || 0),
      idx: idx
    };
  });

  var indegree = {};
  var dependents = {};
  core.forEach(function (item) {
    indegree[item.conceptId] = 0;
    dependents[item.conceptId] = [];
  });
  core.forEach(function (item) {
    var seenPrereq = {};
    (item.prerequisites || []).forEach(function (preId) {
      if (!byId[preId] || preId === item.conceptId || seenPrereq[preId]) return;
      seenPrereq[preId] = true;
      indegree[item.conceptId] += 1;
      dependents[preId].push(item.conceptId);
    });
  });

  function compareIds(a, b) {
    var ma = meta[a];
    var mb = meta[b];
    if (ma.turn !== mb.turn) return ma.turn - mb.turn;
    if (ma.seq !== mb.seq) return ma.seq - mb.seq;
    if (ma.salience !== mb.salience) return mb.salience - ma.salience;
    return ma.idx - mb.idx;
  }

  var ready = core.map(function (item) { return item.conceptId; })
    .filter(function (id) { return indegree[id] === 0; })
    .sort(compareIds);

  var ordered = [];
  var emitted = {};
  while (ready.length) {
    var current = ready.shift();
    if (emitted[current]) continue;
    emitted[current] = true;
    ordered.push(byId[current]);
    dependents[current].forEach(function (nextId) {
      indegree[nextId] -= 1;
      if (indegree[nextId] === 0) {
        ready.push(nextId);
        ready.sort(compareIds);
      }
    });
  }

  if (ordered.length < core.length) {
    var rest = core.map(function (item) { return item.conceptId; })
      .filter(function (id) { return !emitted[id]; })
      .sort(compareIds);
    rest.forEach(function (id) { ordered.push(byId[id]); });
  }
  return ordered;
}

module.exports = {
  CORE_MIN: CORE_MIN,
  CORE_MAX: CORE_MAX,
  CORE_MIN_DEEP: CORE_MIN_DEEP,
  CORE_MAX_DEEP: CORE_MAX_DEEP,
  SUPPORTING_MAX: SUPPORTING_MAX,
  MERGE_THRESHOLD: MERGE_THRESHOLD,
  AMBIGUOUS_THRESHOLD: AMBIGUOUS_THRESHOLD,
  normalizeTitle: normalizeTitle,
  similar: similar,
  deriveTitle: deriveTitle,
  candidateIndex: candidateIndex,
  clusterAtoms: clusterAtoms,
  mergeClusters: mergeClusters,
  titleSegments: titleSegments,
  titleAtomOf: titleAtomOf,
  conceptFitsCluster: conceptFitsCluster,
  unbindMismatchedClusters: unbindMismatchedClusters,
  scoreCluster: scoreCluster,
  salienceOf: salienceOf,
  coreCountFor: coreCountFor,
  applyPrerequisiteClosure: applyPrerequisiteClosure,
  findAmbiguousGroups: findAmbiguousGroups,
  applyMerges: applyMerges,
  orderCoreConcepts: orderCoreConcepts,
  alignConcepts: alignConcepts
};
