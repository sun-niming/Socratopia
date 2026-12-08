"use strict";

// Post-class notes 2.0 — the job state machine.
//
// The pipeline is a chain of checkpointed stages:
//
//   created -> extracting -> aligning -> synthesizing -> composing
//           -> validating -> ready | partial | failed | cancelled
//
// Two properties matter more than anything else here:
//
//  * a stage that finishes writes its result to disk, so a restarted process
//    resumes instead of starting over;
//  * the budget is enforced *before* a call is made, and hitting the soft
//    budget stops new work rather than producing a note that pretends to be
//    complete.
//
// A degraded (thin) note is never published as `ready`.  The only terminal
// states are `ready`, `partial`, `failed` and `cancelled`.
//
// Design: POST_CLASS_NOTES_2_0_CONCEPT_DOSSIER_DESIGN.md §4, §6.3, §7.2,
// §7.3, §7.6, §7.11, §7.12.

var crypto = require("crypto");

var v3errors = require("../errors.js");
var schema = require("./schema.js");
var prompts = require("./prompts.js");
var ingest = require("./ingest.js");
var evidenceExtractor = require("./evidence-extractor.js");
var aligner = require("./concept-aligner.js");
var dossierWriter = require("./dossier-writer.js");
var composer = require("./lesson-composer.js");
var reviewBuilder = require("./review-builder.js");
var validator = require("./validator.js");
var renderAdapter = require("./render-adapter.js");
var storeModule = require("./store.js");
var metrics = require("./metrics.js");

var PIPELINE_VERSION = prompts.PROMPT_VERSION;

var STATUS = {
  created: "created",
  running: "running",
  ready: "ready",
  partial: "partial",
  failed: "failed",
  cancelled: "cancelled"
};

var TERMINAL = { ready: true, partial: true, failed: true, cancelled: true };

var MODES = { fast: "fast", standard: "standard", deep: "deep" };

var DEFAULT_LIMITS = {
  softBudgetMs: 480000,
  hardBudgetMs: 720000,
  maxCallsPerJob: 28,
  maxConcurrentChunks: 2,
  maxConcurrentDossiers: 2,
  minSubstantiveUserTurns: 4,
  mapTimeoutMs: 90000,
  alignTimeoutMs: 90000,
  dossierTimeoutMs: 120000,
  composeTimeoutMs: 120000,
  validateTimeoutMs: 90000,
  // 40 atoms × ~120 tokens does not fit in 4096: three of seven chunks were
  // cut short on the real sample (2026-11-21).
  extractMaxTokens: 8192,
  alignMaxTokens: 2048,
  // The design's §4.4 estimate of 1800 tokens truncates every rich dossier:
  // a full 15-slot answer measured 1871–4131 Chinese characters (≈2500–4500
  // tokens) on the real sample (2026-11-21).  A truncated dossier came back
  // as `schema_invalid`, the single repair truncated too, and the concept
  // degraded into a stub — 8 wasted calls per note.  The cap is a ceiling,
  // not a target: the model stops as soon as the JSON is complete.
  dossierMaxTokens: 6144,
  // The compose JSON grew the trajectory / key-points / insights blocks in
  // v4.5; 2048 tokens truncated it on the real sample.
  composeMaxTokens: 1536,
  validateMaxTokens: 2048,
  tokenScaleOnShorten: 0.9,
  tokenScaleOnGrow: 1.5,
  maxTokenScale: 2
};

// The whole v4 pipeline is an *auxiliary* lane: every stage wants a bounded
// JSON answer inside max_tokens, not a long chain of thought.
//
// That word matters on the wire. `lib/thinking-capability.js` only caps the
// thinking intensity for the auxiliary purposes ("summary", "kb-distill",
// "end-class"). A stage-named purpose ("extract", "dossier", ...) is NOT in
// that list, so the MiniMax-M3 family gets no `reasoning_effort` cap: it
// thinks at full strength, spends the whole output budget on
// reasoning_content and answers with an empty body -- 7 of 7 chunks came
// back `upstream_empty_content` on the real sample (2026-11-21). The v3
// concept-summary route avoided this because its provider is created with
// purpose "summary"; v4 must declare the same lane on every request.
var AUXILIARY_PURPOSE = "summary";

var SHRINK_HINT = {
  chinese: "\n\n比上一次更简短：保持同样的槽位，但每一步只写一句。",
  "chinese-traditional": "\n\n比上一次更簡短：保持同樣的槽位，但每一步只寫一句。",
  english: "\n\nShorter than last time: keep the same slots, one sentence per step."
};

// A truncated answer needs *more* room, not less: v3 shrank the budget on
// truncation, which guarantees the next attempt truncates too (the real
// sample lost 3 of 7 chunks that way).  The hint now asks for fewer items
// instead of shorter text.
var TRUNCATION_HINT = {
  chinese: "\n\n上一次输出被截断了：这一次请只保留最重要的条目，条数减半，其余不要写。",
  "chinese-traditional": "\n\n上一次輸出被截斷了：這一次請只保留最重要的條目，條數減半，其餘不要寫。",
  english: "\n\nThe previous answer was cut short: keep only the most important items, halve the count, and do not write the rest."
};

function normalizeLanguage(value) {
  var language = String(value || "").trim().toLowerCase();
  if (language === "english" || language === "en") return "english";
  if (language === "chinese-traditional" || language === "zh-tw" || language === "traditional") return "chinese-traditional";
  return "chinese";
}

function normalizeMode(value) {
  var mode = String(value || "").trim().toLowerCase();
  if (mode === "fast" || mode === "quick") return MODES.fast;
  if (mode === "deep") return MODES.deep;
  return MODES.standard;
}

function newId(prefix) {
  return prefix + Date.now().toString(36) + crypto.randomBytes(6).toString("hex");
}

function truncate(value, limit) {
  var text = String(value == null ? "" : value);
  return text.length > (limit || 200) ? text.slice(0, limit || 200) : text;
}

function createOrchestrator(deps) {
  var opts = deps || {};
  var store = opts.store || storeModule.createStore(opts.storeRoot);
  var now = opts.now || function () { return Date.now(); };
  var sleep = opts.sleep || function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
  var limits = Object.assign({}, DEFAULT_LIMITS, opts.limits || {});
  var sink = opts.logger || opts.log || function (line) { console.log(line); };

  var runtimes = new Map();
  var jobsById = new Map();
  var defaultLoaders = null;

  // The course structure (concept graph, KB queue) is optional: when the
  // caller does not provide loaders, the best-effort ones read it from the
  // world's textbook directory.
  function loaders() {
    if (defaultLoaders) return defaultLoaders;
    var root = String(opts.storeRoot || (opts.store && opts.store.rootDir) || "");
    defaultLoaders = require("./loaders.js").createLoaders({ storeRoot: root });
    return defaultLoaders;
  }

  function log(job, stage, event, extra) {
    var parts = ["[post-class-v4]", "[job=" + job.jobId + "]", "stage=" + (stage || job.stage), "event=" + event];
    var keys = Object.keys(extra || {});
    for (var i = 0; i < keys.length; i++) parts.push(keys[i] + "=" + extra[keys[i]]);
    sink(parts.join(" "));
  }

  // §7.11: the trace carries counters, stages, tokens and timings — never
  // classroom prose, never a quote, never a key.
  function trace(job, entry) {
    var line = Object.assign({
      at: new Date(now()).toISOString(),
      traceId: job.traceId,
      jobId: job.jobId,
      pipelineVersion: PIPELINE_VERSION,
      stage: job.stage,
      outcome: "ok"
    }, entry || {});
    return store.appendTrace(job.conversationId, job.jobId, line).catch(function () {});
  }

  function conversationHashOf(conversationId) {
    return "sha256:" + crypto.createHash("sha256").update(String(conversationId)).digest("hex").slice(0, 16);
  }

  // §4.9: the idempotency key is the conversation, the last message, the mode
  // and the prompt version.
  function idempotencyKeyOf(scope, normalized, mode) {
    var messages = normalized.messages || [];
    var lastMessageId = messages.length ? messages[messages.length - 1].messageId : "";
    return crypto.createHash("sha256")
      .update([scope.accountId || "local", scope.profileId || "", scope.worldId || "", scope.conversationId || "", lastMessageId, mode, PIPELINE_VERSION].join("|"))
      .digest("hex");
  }

  function requireScope(input) {
    var scope = {
      accountId: (input && input.accountId) || "local",
      profileId: (input && input.profileId) || "",
      worldId: (input && input.worldId) || "",
      conversationId: (input && input.conversationId) || ""
    };
    if (!scope.conversationId) throw v3errors.codedError(v3errors.CODES.upstream_bad_request, "conversationId is required");
    return scope;
  }

  function progressFor(job) {
    if (job.status === STATUS.ready || job.status === STATUS.partial) return 1;
    if (job.status === STATUS.failed || job.status === STATUS.cancelled) return Number(job.progress) || 0;
    var total = job.totalConcepts || 0;
    var done = job.completedConcepts || 0;
    switch (job.stage) {
      case "created": return 0.02;
      case "extracting": return 0.05 + 0.25 * ((job.completedChunks || 0) / Math.max(1, job.totalChunks || 1));
      case "aligning": return 0.32;
      case "synthesizing": return 0.35 + 0.4 * (total ? done / total : 0);
      case "composing": return 0.78;
      case "validating": return 0.9;
      case "persisting": return 0.97;
      default: return 0.5;
    }
  }

  function view(job, extra) {
    return Object.assign({
      jobId: job.jobId,
      traceId: job.traceId,
      status: job.status,
      stage: job.stage,
      mode: job.mode,
      schemaVersion: schema.SCHEMA_VERSION,
      completedConcepts: job.completedConcepts || 0,
      totalConcepts: job.totalConcepts || 0,
      completedChunks: job.completedChunks || 0,
      totalChunks: job.totalChunks || 0,
      progress: progressFor(job),
      partial: job.status === STATUS.partial,
      gaps: job.gaps || [],
      shadow: !!job.shadow,
      degraded: job.status === STATUS.partial,
      modelCalls: job.modelCalls || 0,
      promptTokens: job.promptTokens || 0,
      completionTokens: job.completionTokens || 0,
      reused: false,
      error: job.error || null
    }, extra || {});
  }

  function persistJob(job, ctx) {
    if (superseded(job, ctx)) return Promise.resolve();
    job.updatedAt = now();
    job.progress = progressFor(job);
    return store.writeJob(job.conversationId, job.jobId, job);
  }

  function superseded(job, ctx) {
    return !!(ctx && ctx.token && ctx.token !== job.runToken);
  }

  function takeOwnership(job) {
    job.runToken = {};
    return job.runToken;
  }

  function isActivelyRunning(job) {
    return runtimes.has(job.jobId) && !TERMINAL[job.status];
  }

  async function updateStage(job, status, stage, ctx) {
    if (superseded(job, ctx)) return job;
    // A cancelled job stays cancelled: the run that was winding down must
    // not put it back to work.
    if (job.status === STATUS.cancelled && status === STATUS.running) return job;
    job.status = status;
    job.stage = stage;
    await persistJob(job, ctx);
    return job;
  }

  // ---- model calls -------------------------------------------------------

  function buildContext(job, runtime, extra) {
    var startedAt = now();
    var hardBudget = Number(limits.hardBudgetMs) > 0 ? Number(limits.hardBudgetMs) : DEFAULT_LIMITS.hardBudgetMs;
    var ctx = Object.assign({
      runtime: runtime,
      token: runtime.token,
      callModel: runtime.callModel,
      controller: runtime.controller,
      startedAt: startedAt,
      deadlineSoft: startedAt + limits.softBudgetMs,
      deadlineHard: startedAt + hardBudget,
      limits: limits,
      trace: function (entry) { return trace(job, entry); }
    }, extra || {});
    // Every stage asks for JSON through the same wrapper, so the budget and
    // the call accounting live in one place.
    ctx.requestJson = function (request) { return requestJson(job, ctx, request); };
    return ctx;
  }

  function ensureNotCancelled(ctx) {
    if (ctx.controller.signal.aborted) throw v3errors.codedError(v3errors.CODES.cancelled, "job cancelled");
  }

  function ensureBudget(job, ctx) {
    ensureNotCancelled(ctx);
    if (now() > ctx.deadlineHard) throw v3errors.codedError(v3errors.CODES.budget_exceeded, "hard job budget reached");
    if (job.modelCalls >= limits.maxCallsPerJob) throw v3errors.codedError(v3errors.CODES.budget_exceeded, "model call budget reached");
  }

  // §6.3: at the soft budget the pipeline stops *starting* work; it does not
  // cut an answer in half.
  function softBudgetReached(job, ctx) {
    return now() >= ctx.deadlineSoft;
  }

  function canRetry(ctx, error, attempt) {
    if (ctx.controller.signal.aborted) return false;
    if (now() > ctx.deadlineSoft) return false;
    var plan = v3errors.retryPlan(error);
    return plan.retry && attempt < plan.attempts;
  }

  async function backoff(ctx, error) {
    var plan = v3errors.retryPlan(error);
    if (!plan.delayMs) return;
    await sleep(plan.delayMs);
  }

  function tryReasoningJson(reasoning) {
    var value = String(reasoning || "").trim();
    if (!value) return null;
    var parsed = schema.parseJsonLoose(value);
    if (!parsed.ok) return null;
    if (!parsed.value || typeof parsed.value !== "object" || parsed.truncated) return null;
    return parsed;
  }

  // §7.6: v4 owns its budget, but the transport and the retry matrix are the
  // ones v3 already proved.
  async function requestJson(job, ctx, request) {
    var attempt = 0;
    var scale = 1;
    var extraInstruction = "";

    for (;;) {
      ensureBudget(job, ctx);
      var callRequest = {
        stage: request.stage,
        purpose: request.purpose || AUXILIARY_PURPOSE,
        systemPrompt: request.systemPrompt,
        userContent: request.userContent + extraInstruction,
        maxTokens: Math.max(512, Math.floor(request.maxTokens * scale)),
        responseFormat: "json_object",
        thinking: false,
        timeoutMs: request.timeoutMs,
        deadlineAt: Math.min(request.deadlineAt || ctx.deadlineHard, ctx.deadlineHard),
        signal: ctx.controller.signal
      };
      job.modelCalls += 1;
      var startedAt = now();
      await trace(job, { stage: request.stage, event: "provider_request", attempt: attempt + 1, maxTokens: callRequest.maxTokens });

      var result;
      try {
        result = await ctx.callModel(callRequest);
      } catch (error) {
        var coded = v3errors.isCodedError(error) ? error : v3errors.classifyNetwork(error);
        await trace(job, { stage: request.stage, event: "provider_error", attempt: attempt + 1, elapsedMs: now() - startedAt, outcome: coded.code });
        if (canRetry(ctx, coded, attempt)) { attempt += 1; await backoff(ctx, coded); continue; }
        throw coded;
      }

      await trace(job, {
        stage: request.stage,
        event: "provider_response",
        attempt: attempt + 1,
        elapsedMs: result.elapsedMs || (now() - startedAt),
        httpStatus: result.httpStatus || 0,
        promptTokens: result.promptTokens || 0,
        completionTokens: result.completionTokens || 0,
        contentChars: String(result.content || "").length,
        finishReason: result.finishReason || "",
        outcome: "ok"
      });
      job.promptTokens = (job.promptTokens || 0) + (result.promptTokens || 0);
      job.completionTokens = (job.completionTokens || 0) + (result.completionTokens || 0);
      // §7.11: token counters carry the stage and the numbers only.
      metrics.observeTokens(request.stage, result.promptTokens || 0, result.completionTokens || 0);

      var body = String(result.content || "").trim();
      if (!body) {
        var recovered = tryReasoningJson(result.reasoning);
        if (recovered) {
          return { ok: true, value: recovered.value, raw: "", meta: { attempts: attempt + 1, recoveredFromReasoning: true } };
        }
        var emptyError = v3errors.codedError(v3errors.CODES.upstream_empty_content, "model returned empty content", { httpStatus: result.httpStatus || 0 });
        await trace(job, { stage: request.stage, event: "empty_content", attempt: attempt + 1, outcome: emptyError.code });
        if (canRetry(ctx, emptyError, attempt)) {
          attempt += 1;
          scale = Math.min(limits.maxTokenScale, Math.max(0.6, scale * limits.tokenScaleOnShorten));
          extraInstruction = SHRINK_HINT[job.language] || SHRINK_HINT.chinese;
          await backoff(ctx, emptyError);
          continue;
        }
        throw emptyError;
      }

      var parsed = schema.parseJsonLoose(body);
      if (!parsed.ok) {
        // The caller owns the single targeted repair.
        await trace(job, { stage: request.stage, event: "schema_invalid", attempt: attempt + 1, outcome: v3errors.CODES.schema_invalid });
        return { ok: false, reason: v3errors.CODES.schema_invalid, raw: body, meta: { attempts: attempt + 1 } };
      }
      if (parsed.truncated) {
        var truncatedError = v3errors.codedError(v3errors.CODES.output_truncated, "model output was cut short", { rawChars: body.length });
        await trace(job, { stage: request.stage, event: "output_truncated", attempt: attempt + 1, outcome: truncatedError.code });
        // A repaired-but-truncated *list* is still usable evidence (the
        // caller validates each atom), so the extraction lane keeps it.
        if (request.allowTruncated && parsed.ok) {
          return { ok: true, value: parsed.value, raw: body, meta: { attempts: attempt + 1, truncated: true } };
        }
        if (canRetry(ctx, truncatedError, attempt)) {
          attempt += 1;
          scale = Math.min(limits.maxTokenScale, Math.max(1, scale * (limits.tokenScaleOnGrow || 1.5)));
          extraInstruction = TRUNCATION_HINT[job.language] || TRUNCATION_HINT.chinese;
          await backoff(ctx, truncatedError);
          continue;
        }
        return { ok: false, reason: v3errors.CODES.output_truncated, raw: body, meta: { attempts: attempt + 1 } };
      }
      return { ok: true, value: parsed.value, raw: body, meta: { attempts: attempt + 1 } };
    }
  }

  async function runPool(items, limit, worker) {
    var index = 0;
    var size = Math.max(1, Math.min(limit, items.length));
    var workers = [];
    for (var i = 0; i < size; i++) {
      workers.push((async function () {
        for (;;) {
          var at = index;
          index += 1;
          if (at >= items.length) return;
          await worker(items[at], at);
        }
      })());
    }
    await Promise.all(workers);
  }

  // ---- stages ------------------------------------------------------------

  async function runExtracting(job, ctx, normalized, chunks) {
    await updateStage(job, STATUS.running, "extracting", ctx);
    job.completedChunks = 0;
    job.totalChunks = chunks.length;

    var extraction = await evidenceExtractor.extractAll(chunks, Object.assign({}, ctx, {
      lesson: normalized,
      maxPage: normalized.maxPage,
      vocabulary: normalized.vocabulary || null,
      onChunk: function (result) {
        job.completedChunks += 1;
        persistJob(job, ctx);
        log(job, "extracting", "chunk_completed", { chunk: result.chunkId, atoms: (result.atoms || []).length, outcome: result.ok ? "ok" : result.reason });
      }
    }));

    await store.writeEvidence(job.conversationId, job.jobId, {
      atoms: extraction.atoms,
      messageById: normalized.messageById || {},
      chunkResults: extraction.results.map(function (result) {
        return {
          chunkId: result.chunkId,
          ok: !!result.ok,
          atomCount: (result.atoms || []).length,
          dropped: result.dropped || null,
          dropRate: typeof result.dropRate === "number" ? Number(result.dropRate.toFixed(3)) : null
        };
      })
    });

    await trace(job, {
      stage: "extracting",
      event: "extracting_completed",
      chunks: chunks.length,
      atoms: extraction.atoms.length,
      outcome: extraction.atoms.length ? "ok" : "empty"
    });
    log(job, "extracting", "extracting_completed", { chunks: chunks.length, atoms: extraction.atoms.length });

    return extraction.atoms;
  }

  async function runAligning(job, ctx, atoms, normalized) {
    await updateStage(job, STATUS.running, "aligning", ctx);
    var plan = await aligner.alignConcepts(atoms, {
      language: job.language,
      mode: job.mode,
      teachingTurns: normalized.substantiveLearnerTurns,
      candidates: normalized.candidates,
      vocabulary: normalized.vocabulary || null,
      conceptGraph: normalized.conceptGraph,
      textbookCards: normalized.textbookCards,
      requestJson: function (request) { return requestJson(job, ctx, request); },
      limits: limits,
      allowAdjudication: job.mode !== MODES.fast
    });

    await store.writePlan(job.conversationId, job.jobId, plan);
    await trace(job, { stage: "aligning", event: "aligning_completed", core: plan.core.length, supporting: plan.supporting.length, merges: plan.merges.length });
    log(job, "aligning", "aligning_completed", { core: plan.core.length, supporting: plan.supporting.length, merges: plan.merges.length });
    return plan;
  }

  async function runSynthesizing(job, ctx, plan, atoms, normalized) {
    await updateStage(job, STATUS.running, "synthesizing", ctx);
    job.totalConcepts = plan.core.length;
    job.completedConcepts = 0;

    var dossiers = [];
    var failed = [];

    await runPool(plan.core, limits.maxConcurrentDossiers, async function (item) {
      if (superseded(job, ctx)) return;
      if (softBudgetReached(job, ctx)) {
        failed.push({ conceptId: item.conceptId, code: v3errors.CODES.budget_exceeded, reason: "budget_exceeded" });
        return;
      }
      var startedAt = now();
      var result = null;
      try {
        result = await dossierWriter.writeDossier(item, atoms, {
          language: job.language,
          companionName: normalized.companionName,
          textbookTitle: normalized.textbookTitle,
          textbookCards: normalized.textbookCards,
          messageById: normalized.messageById,
          peers: dossierWriter.peersFor(item, plan, [], 5),
          requestJson: function (request) { return requestJson(job, ctx, request); },
          limits: limits
        });
      } catch (error) {
        var coded = v3errors.isCodedError(error) ? error : v3errors.classifyNetwork(error);
        failed.push({ conceptId: item.conceptId, code: coded.code, reason: truncate(coded.message, 120) });
        await trace(job, { stage: "synthesizing", event: "dossier_failed", concept: item.conceptId, outcome: coded.code });
        return;
      }

      if (result && result.dossier) {
        await store.writeDossier(job.conversationId, job.jobId, result.conceptId, result.dossier);
        dossiers.push(result.dossier);
        job.completedConcepts += 1;
        await persistJob(job, ctx);
        await trace(job, {
          stage: "synthesizing",
          event: "dossier_completed",
          concept: result.conceptId,
          atoms: result.atomCount || 0,
          elapsedMs: now() - startedAt,
          outcome: result.ok ? "ok" : "partial"
        });
      } else {
        failed.push({ conceptId: item.conceptId, code: v3errors.CODES.schema_invalid, reason: "no dossier" });
      }
    });

    // Keep the plan order — the mental model and the learning order depend on
    // it.
    var byId = {};
    dossiers.forEach(function (dossier) { byId[dossier.conceptId] = dossier; });
    var ordered = [];
    plan.core.forEach(function (item) {
      if (byId[item.conceptId]) ordered.push(byId[item.conceptId]);
    });

    return { dossiers: ordered, failed: failed };
  }

  async function runComposing(job, ctx, plan, synthesis, atoms, normalized) {
    await updateStage(job, STATUS.running, "composing", ctx);
    var composed = await composer.composeLesson(plan, synthesis.dossiers, atoms, {
      language: job.language,
      companionName: normalized.companionName,
      textbookTitle: normalized.textbookTitle,
      lesson: { messages: normalized.messages, title: normalized.textbookTitle },
      requestJson: job.mode === MODES.fast ? null : function (request) { return requestJson(job, ctx, request); },
      limits: limits
    });
    await trace(job, { stage: "composing", event: "composing_completed", concepts: synthesis.dossiers.length, outcome: "ok" });
    return composed;
  }

  // §4.7 step 3: a sampled judge, not a rewrite.
  async function runJudge(job, ctx, note, atoms, normalized, plan) {
    if (job.mode === MODES.fast) return [];
    var claims = [];
    (note.concepts || []).forEach(function (dossier) {
      // One headline claim per core concept: nine concepts give the nine
      // claims the design asks the judge to sample.
      if (dossier.oneLine) claims.push({ conceptId: dossier.conceptId, claim: dossier.oneLine });
    });
    if (!claims.length) return [];
    var sample = claims.slice(0, 12);

    // The judge must see the evidence *of the concepts it rules on*.  An
    // earlier version handed it the first 60 atoms of the lesson, so a claim
    // about the ninth concept had no evidence in the window and was ruled
    // unsupported no matter how well it was written.
    var atomsById = {};
    atoms.forEach(function (atom) { atomsById[atom.atomId] = atom; });
    var coreById = {};
    ((plan && plan.core) || []).forEach(function (entry) { coreById[entry.conceptId] = entry; });
    var evidence = [];
    var seen = {};
    var dossiersById = {};
    (note.concepts || []).forEach(function (dossier) { dossiersById[dossier.conceptId] = dossier; });
    sample.forEach(function (entry) {
      var planEntry = coreById[entry.conceptId];
      var atomIds = (planEntry && planEntry.atomIds) || [];
      atomIds.forEach(function (atomId) {
        var atom = atomsById[atomId];
        if (!atom || seen[atom.atomId]) return;
        seen[atom.atomId] = true;
        evidence.push({ atomId: atom.atomId, type: atom.type, quote: atom.quote, messageId: atom.messageId });
      });
      // The dossier's own citations are evidence too.  A textbook quote is
      // often English while the claim is a Chinese summary; without the
      // citation in the window the judge had nothing to match against and
      // ruled a supported claim unsupported (real sample, 2026-11-21).
      var dossier = dossiersById[entry.conceptId];
      if (!dossier) return;
      var citations = [];
      (dossier.sources || []).forEach(function (source) { citations.push(source); });
      (dossier.learnerVoice || []).forEach(function (voice) { citations.push(voice); });
      if (dossier.misconception) citations.push(dossier.misconception);
      citations.forEach(function (citation, index) {
        var quote = String((citation && citation.quote) || "").trim();
        if (!quote) return;
        var key = "cite:" + entry.conceptId + ":" + index;
        if (seen[key]) return;
        seen[key] = true;
        evidence.push({
          atomId: key,
          type: "citation",
          quote: quote,
          messageId: String((citation && citation.messageId) || "")
        });
      });
    });
    if (!evidence.length) {
      evidence = atoms.slice(0, 60).map(function (atom) {
        return { atomId: atom.atomId, type: atom.type, quote: atom.quote, messageId: atom.messageId };
      });
    }
    evidence = evidence.slice(0, 120);

    var attempt = null;
    try {
      attempt = await requestJson(job, ctx, {
        stage: "validate",
        systemPrompt: prompts.systemFor("judge", job.language),
        userContent: prompts.judgeUserContent({
          language: job.language,
          claims: sample.map(function (entry) { return entry.claim; }),
          evidence: evidence
        }),
        maxTokens: limits.validateMaxTokens,
        timeoutMs: limits.validateTimeoutMs
      });
    } catch (_) {
      attempt = null;
    }
    if (!attempt || !attempt.ok) return [];

    var verdicts = attempt.value && Array.isArray(attempt.value.verdicts) ? attempt.value.verdicts : [];
    var judged = [];
    verdicts.forEach(function (verdict) {
      if (!verdict || typeof verdict !== "object") return;
      var claim = String(verdict.claim || "");
      if (!claim) return;
      judged.push({ claim: claim, supported: verdict.supported === true, reason: String(verdict.reason || "") });
    });
    await trace(job, { stage: "validating", event: "judge_completed", claims: sample.length, verdicts: judged.length });
    return judged;
  }

  // §4.3 / G5: evidence that no dossier cited must not vanish.  It becomes a
  // supporting entry under the concept it belongs to, so the learner can
  // still find it and G5 sees it as used.  (Real sample: 28 key atoms were
  // assigned to a core concept but never quoted, so the gate read them as
  // "unused" — dead evidence.)
  function foldUncitedEvidence(note, plan, atoms) {
    if (!note || !plan) return 0;
    var used = validator.referencedAtomIds(note, atoms);
    var atomsById = {};
    (atoms || []).forEach(function (atom) { atomsById[atom.atomId] = atom; });
    var folded = [];
    (plan.core || []).forEach(function (item) {
      var rest = (item.atomIds || [])
        .filter(function (id) { return !used[id]; })
        .map(function (id) { return atomsById[id]; })
        .filter(Boolean);
      if (!rest.length) return;
      var best = rest.slice().sort(function (a, b) {
        return Number(b.salience || 0) - Number(a.salience || 0);
      })[0];
      var quote = String((best && best.quote) || "").replace(/\s+/g, " ").trim();
      if (quote.length > 90) quote = quote.slice(0, 88) + "…";
      folded.push({
        title: (item.title || item.conceptId) + "（档案未引用的证据）",
        oneLine: quote,
        atomIds: rest.map(function (atom) { return atom.atomId; })
      });
    });
    if (folded.length) note.supporting = (note.supporting || []).concat(folded);
    return folded.length;
  }

  // Coverage (2026-11-30): the aligner parks the clusters it could not raise
  // to a dossier in `deferred`, and until now they vanished from the note.
  // They belong in the supporting index — one quiet line each, built from
  // their own best atom — so the note covers everything the lesson touched.
  var SUPPORTING_TITLE_TYPES = ["definition", "mechanism", "learner_explanation"];

  function oneLineFromAtoms(atoms) {
    if (!atoms.length) return "";
    var best = null;
    atoms.forEach(function (atom) {
      if (!best) { best = atom; return; }
      var rankOf = function (a) {
        var index = SUPPORTING_TITLE_TYPES.indexOf(a.type);
        return index < 0 ? SUPPORTING_TITLE_TYPES.length : index;
      };
      var rankDiff = rankOf(atom) - rankOf(best);
      if (rankDiff < 0 || (rankDiff === 0 && Number(atom.salience || 0) > Number(best.salience || 0))) best = atom;
    });
    var quote = String((best && best.quote) || "").replace(/\s+/g, " ").trim();
    if (quote.length > 90) quote = quote.slice(0, 88) + "…";
    return quote;
  }

  function foldDeferred(plan, atoms, existing) {
    var atomsById = {};
    (atoms || []).forEach(function (atom) { atomsById[atom.atomId] = atom; });
    var seen = {};
    (existing || []).forEach(function (entry) {
      seen[String(entry.title || "").toLowerCase().replace(/\s+/g, "")] = true;
    });
    var folded = [];
    ((plan && plan.deferred) || []).forEach(function (entry) {
      var title = String((entry && entry.title) || "").trim();
      if (!title) return;
      var key = title.toLowerCase().replace(/\s+/g, "");
      if (seen[key]) return;
      seen[key] = true;
      var atomIds = ((entry && entry.atomIds) || []).filter(Boolean);
      if (!atomIds.length) return;
      var atomsOf = atomIds.map(function (id) { return atomsById[id]; }).filter(Boolean);
      folded.push({
        title: title,
        oneLine: oneLineFromAtoms(atomsOf),
        atomIds: atomIds,
        tier: "deferred"
      });
    });
    return folded;
  }

  function buildNote(job, normalized, plan, synthesis, composed, review, atoms) {
    var provenance = {
      sourceHash: normalized.sourceHash,
      messageCount: normalized.messages.length,
      generatedAt: now(),
      promptVersion: PIPELINE_VERSION,
      model: job.model || ""
    };

    var note = {
      schemaVersion: schema.SCHEMA_VERSION,
      conversationId: job.conversationId,
      textbook: { id: normalized.textbookId || "", title: normalized.textbookTitle || "" },
      lesson: {
        title: composed.lesson.title || normalized.textbookTitle || "",
        oneLine: composed.lesson.oneLine,
        narrative: composed.lesson.narrative,
        mentalModel: composed.lesson.mentalModel,
        conceptHub: composed.lesson.conceptHub,
        keyPoints: composed.lesson.keyPoints,
        trajectory: composed.lesson.trajectory,
        insights: composed.lesson.insights,
        durationMin: composed.lesson.durationMin,
        teachingTurns: composed.lesson.teachingTurns || normalized.substantiveLearnerTurns
      },
      concepts: synthesis.dossiers,
      supporting: (plan.supporting || []).map(function (entry) {
        return {
          title: entry.title,
          oneLine: entry.oneLine || "",
          atomIds: entry.atomIds || []
        };
      }).concat(foldDeferred(plan, atoms, plan.supporting)),
      openQuestions: composed.openQuestions,
      learnerProfile: composed.learnerProfile,
      review: { items: review.items, schedule: review.schedule },
      gaps: [],
      quality: {},
      provenance: provenance
    };

    var built = schema.normalizeNote(note);
    foldUncitedEvidence(built, plan, atoms);
    return built;
  }

  // §7.9: the canonical file keeps the v4 note *and* the legacy projection,
  // so an old client keeps reading `sections`.
  function buildCanonicalPayload(job, note, validation, extra) {
    var opts = extra || {};
    var generationMeta = {
      pipelineVersion: PIPELINE_VERSION,
      schemaVersion: schema.SCHEMA_VERSION,
      mode: job.mode,
      jobId: job.jobId,
      traceId: job.traceId,
      sourceHash: note.provenance.sourceHash,
      sourceMessageCount: note.provenance.messageCount,
      chunkCount: job.totalChunks || 0,
      conceptCount: (note.concepts || []).length,
      atomCount: job.atomCount || 0,
      generatedAt: now(),
      decision: opts.decision || "ready",
      promptTokens: job.promptTokens || 0,
      completionTokens: job.completionTokens || 0,
      estimatedCost: estimateCost(job),
      quality: validation ? { score: validation.score, gates: validation.gates } : null,
      warnings: opts.warnings || [],
      degradedReason: opts.degradedReason || null
    };

    var payload = {
      conversationId: job.conversationId,
      generatedAt: note.provenance.generatedAt,
      pagesRange: null,
      sections: renderAdapter.toLegacySections(note, { language: job.language }),
      generationMeta: generationMeta,
      schemaVersion: schema.SCHEMA_VERSION,
      note: note,
      gaps: validation && validation.gaps ? validation.gaps : [],
      quality: validation ? { score: validation.score, gates: validation.gates, metrics: validation.metrics } : {}
    };
    return payload;
  }

  // §6.5: the cost estimate travels with the note.
  function estimateCost(job) {
    var promptTokens = job.promptTokens || 0;
    var completionTokens = job.completionTokens || 0;
    var inPrice = 1 / 1000000;
    var outPrice = 4 / 1000000;
    var cost = promptTokens * inPrice + completionTokens * outPrice;
    return { currency: "CNY", estimate: Number(cost.toFixed(6)), promptTokens: promptTokens, completionTokens: completionTokens, pricePerMillion: { input: 1, output: 4 }, priceDate: "2026-11-03" };
  }

  // §7.11: the terminal counters. Numbers and ids only — a metric must never
  // break a note, so every observation is guarded.
  function observeTerminal(job, validation) {
    try {
      metrics.observeJob(job.status);
      var started = Number(job.createdAt) || 0;
      if (started) metrics.observeDuration((now() - started) / 1000);
      metrics.observeCost(estimateCost(job).estimate);
      var gates = (validation && validation.gates) || [];
      for (var i = 0; i < gates.length; i++) {
        if (gates[i] && gates[i].ok === false) metrics.observeGateFailure(gates[i].id);
      }
    } catch (error) {
      // A metric must never break a note.
    }
  }

  async function persistNote(job, ctx, note, validation, terminalStatus, extra) {
    if (superseded(job, ctx)) return view(job);
    // A cancelled job publishes nothing.
    if (job.status === STATUS.cancelled) return view(job);
    await persistJob(job, ctx);    var opts = extra || {};
    var payload = buildCanonicalPayload(job, note, validation, Object.assign({}, opts, { decision: terminalStatus === STATUS.partial ? "partial" : "ready" }));
    await store.writeNote(job.conversationId, job.jobId, note);
    await store.writeValidation(job.conversationId, job.jobId, validation);

    if (job.shadow) {
      // §7.10: a shadow run writes beside the published note and leaves it
      // alone.  The view carries no summary, so the learner keeps seeing the
      // note that is actually published.
      await store.writeShadow(job.conversationId, payload);
      await trace(job, { stage: "persisting", event: "shadow_written", status: terminalStatus, concepts: (note.concepts || []).length, outcome: "ok" });
      job.status = terminalStatus;
      job.stage = terminalStatus;
      job.gaps = validation && validation.gaps ? validation.gaps : [];
      job.quality = validation ? { score: validation.score } : null;
      await persistJob(job, ctx);
      log(job, terminalStatus, "shadow_written", { concepts: (note.concepts || []).length });
      observeTerminal(job, validation);
      sweepCheckpoints(job);
      return view(job);
    }

    await store.writeFinal(job.conversationId, payload);
    await store.updateIndexEntry(job.conversationId, {
      schemaVersion: schema.SCHEMA_VERSION,
      lessonTitle: note.lesson.title || "",
      conceptCount: (note.concepts || []).length,
      status: terminalStatus,
      generatedAt: note.provenance.generatedAt
    });

    await trace(job, { stage: "persisting", event: "persist_completed", status: terminalStatus, concepts: (note.concepts || []).length, outcome: "ok" });
    await trace(job, { stage: terminalStatus, event: "job_" + terminalStatus, outcome: terminalStatus });

    job.status = terminalStatus;
    job.stage = terminalStatus;
    job.gaps = validation && validation.gaps ? validation.gaps : [];
    job.quality = validation ? { score: validation.score } : null;
    await persistJob(job, ctx);
    log(job, terminalStatus, "job_" + terminalStatus, { concepts: (note.concepts || []).length, score: validation ? validation.score : "-" });
    observeTerminal(job, validation);
    sweepCheckpoints(job);
    return view(job, { summary: payload });
  }

  function sweepCheckpoints(job) {
    Promise.resolve()
      .then(function () { return store.cleanup({ now: now() }); })
      .then(function () {})
      .catch(function () {});
  }

  async function failJob(job, ctx, error) {
    var coded = v3errors.isCodedError(error) ? error : v3errors.classifyNetwork(error);
    if (superseded(job, ctx)) return view(job);
    // A job the user cancelled keeps its cancelled status even if the run
    // that was winding down reports a failure.
    if (job.status === STATUS.cancelled) {
      await persistJob(job, ctx);
      return view(job);
    }
    job.status = coded.code === v3errors.CODES.cancelled ? STATUS.cancelled : STATUS.failed;
    job.stage = job.status;
    job.error = { code: coded.code, detail: truncate(coded.message, 200) };
    job.resumable = true;
    await persistJob(job, ctx);
    await trace(job, { stage: job.stage, event: "job_failed", outcome: coded.code });
    log(job, job.stage, "job_failed", { code: coded.code });
    observeTerminal(job, null);
    sweepCheckpoints(job);
    return view(job);
  }

  async function runPipeline(job, ctx, normalized, chunks) {
    var atoms = [];
    var plan = null;
    var synthesis = { dossiers: [], failed: [] };
    var composed = null;
    var review = { items: [], schedule: [] };
    var validation = null;
    var note = null;
    var budgetPartial = false;

    try {
      atoms = await runExtracting(job, ctx, normalized, chunks);
      job.atomCount = atoms.length;
      if (!atoms.length) {
        throw v3errors.codedError(v3errors.CODES.quality_rejected, "no classroom evidence could be extracted");
      }

      plan = await runAligning(job, ctx, atoms, normalized);
      if (!plan.core.length) {
        throw v3errors.codedError(v3errors.CODES.quality_rejected, "no core concept could be aligned");
      }

      synthesis = await runSynthesizing(job, ctx, plan, atoms, normalized);
      if (!synthesis.dossiers.length) {
        throw v3errors.codedError(v3errors.CODES.quality_rejected, "no dossier could be written");
      }
      if (synthesis.failed.length) budgetPartial = synthesis.failed.some(function (failure) { return failure.code === v3errors.CODES.budget_exceeded; });

      composed = await runComposing(job, ctx, plan, synthesis, atoms, normalized);
      review = reviewBuilder.buildReview(synthesis.dossiers, { generatedAt: now(), withSchedule: true });

      note = buildNote(job, normalized, plan, synthesis, composed, review, atoms);

      await updateStage(job, STATUS.running, "validating", ctx);
      var judged = await runJudge(job, ctx, note, atoms, normalized, plan);
      validation = validator.validateNote(note, atoms, plan, {
        messageById: normalized.messageById,
        corpus: evidenceExtractor.formatTranscript(normalized.messages, {}),
        judgedClaims: judged
      });

      await store.writeValidation(job.conversationId, job.jobId, validation);
      await trace(job, {
        stage: "validating",
        event: "gates_evaluated",
        status: validation.status,
        score: validation.score,
        failedGates: validation.gaps.map(function (gap) { return gap.gate; }).join(",") || "none"
      });
      log(job, "validating", "gates_evaluated", { status: validation.status, score: validation.score, gaps: validation.gaps.length });

      var warnings = [];
      synthesis.failed.forEach(function (failure) {
        warnings.push("concept " + failure.conceptId + " missing (" + failure.code + ")");
      });

      await updateStage(job, STATUS.running, "persisting", ctx);
      var terminalStatus = validation.status === "ready" && !budgetPartial && !synthesis.failed.length ? STATUS.ready : STATUS.partial;
      return await persistNote(job, ctx, note, validation, terminalStatus, {
        warnings: warnings,
        degradedReason: terminalStatus === STATUS.partial ? (synthesis.failed.length ? "dossier_failures" : "quality_rejected") : null
      });
    } catch (error) {
      return failJob(job, ctx, error);
    }
  }

  // A lesson the learner barely touched has no concept to write a dossier
  // about.  v3 published a placeholder note for it; 2.0 publishes one too,
  // but marked `partial` with the reason attached — a short lesson is a
  // fact, not a failure.
  function buildPlaceholder(job, normalized) {
    var companion = normalized.companionName || (job.language === "english" ? "the companion" : "伙伴");
    var oneLine = job.language === "english"
      ? "This lesson was too short to summarise: the learner did not engage substantially."
      : "本次对话过短，学习者未充分参与，主要由" + companion + "抛出话题后即下课。";
    var note = schema.normalizeNote({
      schemaVersion: schema.SCHEMA_VERSION,
      conversationId: job.conversationId,
      textbook: { id: normalized.textbookId || "", title: normalized.textbookTitle || "" },
      lesson: {
        title: normalized.textbookTitle || "",
        oneLine: oneLine,
        narrative: "",
        mentalModel: [],
        durationMin: 0,
        teachingTurns: normalized.substantiveLearnerTurns
      },
      concepts: [],
      supporting: [],
      openQuestions: [],
      learnerProfile: { strengths: [], misconceptions: [], nextSteps: [] },
      review: { items: [], schedule: [] },
      gaps: ["lesson_too_short"],
      quality: {},
      provenance: {
        sourceHash: normalized.sourceHash,
        messageCount: normalized.messages.length,
        generatedAt: now(),
        promptVersion: PIPELINE_VERSION,
        model: job.model || ""
      }
    });
    return note;
  }

  async function persistPlaceholder(job, ctx, normalized) {
    var note = buildPlaceholder(job, normalized);
    var validation = {
      status: STATUS.partial,
      gates: { schema: { id: "G1", ok: false, value: 0, threshold: 1, detail: "the lesson is too short to summarise" } },
      score: 0,
      gaps: [{ gate: "G1", conceptId: "", detail: "lesson_too_short" }],
      retryable: true
    };
    return persistNote(job, ctx, note, validation, STATUS.partial, {
      warnings: ["the lesson is too short to summarise"],
      degradedReason: "lesson_too_short"
    });
  }

  // ---- public API --------------------------------------------------------

  async function start(input, deps) {
    var request = input || {};
    var scope = requireScope(request);
    var callModel = request.callModel || (deps && deps.callModel) || opts.callModel;
    if (typeof callModel !== "function") throw v3errors.codedError(v3errors.CODES.missing_dependency, "callModel is required");

    var mode = normalizeMode(request.mode);
    var language = normalizeLanguage(request.language);

    // The orchestrator-level dependencies (loaders, limits) are the defaults;
    // a per-call `deps` overrides them.
    var mergedDeps = Object.assign({}, opts, deps || {});
    if (typeof mergedDeps.loadConceptGraph !== "function" || typeof mergedDeps.loadKbQueue !== "function") {
      var fallback = loaders();
      if (typeof mergedDeps.loadConceptGraph !== "function") mergedDeps.loadConceptGraph = fallback.loadConceptGraph;
      if (typeof mergedDeps.loadKbQueue !== "function") mergedDeps.loadKbQueue = fallback.loadKbQueue;
    }
    var loadDeps = Object.assign({}, mergedDeps, {
      messages: request.messages || mergedDeps.messages,
      language: language,
      companionName: request.companionName,
      textbookTitle: request.textbookTitle
    });

    var normalized = await ingest.load(scope, loadDeps);
    if (!normalized.messages.length) {
      throw v3errors.codedError(v3errors.CODES.upstream_bad_request, "no usable messages");
    }

    var idempotencyKey = idempotencyKeyOf(scope, normalized, mode);

    var existing = await store.listJobs(scope.conversationId);
    var adopted = null;
    // §9: "升级为 2.0" and a forced re-run both ask for a *new* job even when
    // an identical one already finished.  `force` is that switch; without it
    // a finished job is reused (the idempotency contract).
    var force = request.force === true;
    for (var i = 0; i < existing.length; i++) {
      var candidate = existing[i];
      if (candidate.idempotencyKey !== idempotencyKey) continue;
      var live = jobsById.get(candidate.jobId) || candidate;
      if (!force && (live.status === STATUS.ready || live.status === STATUS.partial)) {
        var finalNote = await store.readFinal(scope.conversationId);
        if (finalNote) return view(live, { reused: true, summary: finalNote });
        adopted = live;
        break;
      }
      if (!force && isActivelyRunning(live)) return view(live, { reused: true });
      adopted = live;
      break;
    }

    var job;
    if (adopted) {
      job = adopted;
      job.status = STATUS.created;
      job.stage = "created";
      job.error = null;
      job.modelCalls = 0;
      job.promptTokens = 0;
      job.completionTokens = 0;
      job.updatedAt = now();
      jobsById.set(job.jobId, job);
    } else {
      job = {
        jobId: newId("pn4_"),
        traceId: newId("tr4_"),
        conversationId: scope.conversationId,
        accountId: scope.accountId,
        profileId: scope.profileId,
        worldId: scope.worldId,
        idempotencyKey: idempotencyKey,
        sourceHash: normalized.sourceHash,
        pipelineVersion: PIPELINE_VERSION,
        status: STATUS.created,
        stage: "created",
        createdAt: now(),
        updatedAt: now(),
        mode: mode,
        language: language,
        model: request.model || "",
        completedChunks: 0,
        totalChunks: 0,
        completedConcepts: 0,
        totalConcepts: 0,
        atomCount: 0,
        modelCalls: 0,
        promptTokens: 0,
        completionTokens: 0,
        quality: null,
        gaps: [],
        error: null
      };
      jobsById.set(job.jobId, job);
    }

    job.mode = mode;
    job.language = language;
    job.sourceHash = normalized.sourceHash;
    job.shadow = !!request.shadow;
    job.conversationHash = conversationHashOf(scope.conversationId);
    job.totalChunks = 0;
    job.completedChunks = 0;
    job.completedConcepts = 0;
    job.totalConcepts = 0;
    job.atomCount = 0;
    job.gaps = [];
    takeOwnership(job);

    await updateStage(job, STATUS.created, "created");
    await trace(job, {
      stage: "created",
      event: "job_created",
      mode: mode,
      messageCount: normalized.messages.length,
      teachingTurns: normalized.substantiveLearnerTurns,
      outcome: "ok"
    });

    var chunks = evidenceExtractor.chunkMessages(normalized.messages, {});
    job.totalChunks = chunks.length;
    await persistJob(job);
    await trace(job, { stage: "created", event: "partition_completed", chunkCount: chunks.length, outcome: "ok" });

    // A lesson the learner barely touched gets a placeholder, published as
    // `partial` with the reason attached.
    if (normalized.substantiveLearnerTurns < limits.minSubstantiveUserTurns) {
      var placeholderRuntime = { token: job.runToken, callModel: callModel, controller: new AbortController() };
      var placeholderCtx = buildContext(job, placeholderRuntime);
      await updateStage(job, STATUS.running, "persisting", placeholderCtx);
      await trace(job, { stage: "created", event: "lesson_too_short", teachingTurns: normalized.substantiveLearnerTurns, outcome: "partial" });
      return persistPlaceholder(job, placeholderCtx, normalized);
    }

    launch(job, callModel, normalized, chunks);
    return view(job);
  }

  function launch(job, callModel, normalized, chunks) {
    var runtime = { token: job.runToken, callModel: callModel, controller: new AbortController() };
    runtimes.set(job.jobId, runtime);
    jobsById.set(job.jobId, job);
    Promise.resolve()
      .then(function () {
        var ctx = buildContext(job, runtime);
        return runPipeline(job, ctx, normalized, chunks);
      })
      .catch(function (error) {
        return failJob(job, buildContext(job, runtime), error);
      })
      .then(function () {
        runtimes.delete(job.jobId);
      }, function () {
        runtimes.delete(job.jobId);
      });
  }

  async function status(input) {
    var scope = requireScope(input || {});
    var jobId = String(input.jobId || "");
    if (!jobId) throw v3errors.codedError(v3errors.CODES.upstream_bad_request, "jobId is required");
    var job = jobsById.get(jobId) || await store.readJob(scope.conversationId, jobId);
    if (!job) throw v3errors.codedError(v3errors.CODES.not_found, "no such job");
    var extra = {};
    if (job.status === STATUS.ready || job.status === STATUS.partial) {
      var finalNote = await store.readFinal(scope.conversationId);
      if (finalNote) extra.summary = finalNote;
    }
    return view(job, extra);
  }

  async function latest(input) {
    var scope = requireScope(input || {});
    var jobs = await store.listJobs(scope.conversationId);
    if (!jobs.length) return null;
    var running = jobs.filter(function (job) { return isActivelyRunning(job); })[0];
    var job = running || jobs[0];
    var live = jobsById.get(job.jobId) || job;
    var extra = {};
    if (live.status === STATUS.ready || live.status === STATUS.partial) {
      var finalNote = await store.readFinal(scope.conversationId);
      if (finalNote) extra.summary = finalNote;
    }
    return view(live, extra);
  }

  async function cancel(input) {
    var scope = requireScope(input || {});
    var jobId = String(input.jobId || "");
    var runtime = runtimes.get(jobId);
    if (runtime) runtime.controller.abort(v3errors.codedError(v3errors.CODES.cancelled, "cancelled by user"));
    var job = jobsById.get(jobId) || await store.readJob(scope.conversationId, jobId);
    if (!job) throw v3errors.codedError(v3errors.CODES.not_found, "no such job");
    if (!TERMINAL[job.status]) {
      job.status = STATUS.cancelled;
      job.stage = "cancelled";
      job.error = { code: v3errors.CODES.cancelled, detail: "cancelled by user" };
      await persistJob(job);
      await trace(job, { stage: "cancelled", event: "job_cancelled", outcome: "cancelled" });
    }
    return view(job);
  }

  // §4.8 / §8.4: "补充这一节" reruns one dossier, then the composition and
  // the gates — never the extraction.
  //
  // The learner clicks "补充这一节" in a note they opened later, so the client
  // usually does not know which job produced it. When no jobId arrives, the
  // newest checkpointed job whose plan still holds the concept is used.
  async function findRetryJob(scope, conceptId) {
    var jobs = [];
    try {
      jobs = (await store.listJobs(scope.conversationId)) || [];
    } catch (error) {
      jobs = [];
    }
    // listJobs() is sorted newest first, so the first hit is the latest job
    // that still holds this concept.
    for (var i = 0; i < jobs.length; i++) {
      var candidate = jobsById.get(jobs[i].jobId) || jobs[i];
      if (!candidate || !candidate.jobId) continue;
      if (candidate.conversationId && candidate.conversationId !== scope.conversationId) continue;
      var plan = await store.readPlan(scope.conversationId, candidate.jobId);
      if (!plan || !Array.isArray(plan.core)) continue;
      var holds = false;
      plan.core.forEach(function (entry) {
        if (entry && entry.conceptId === conceptId) holds = true;
      });
      if (holds) return candidate;
    }
    return null;
  }

  async function retryConcept(input) {
    var scope = requireScope(input || {});
    var jobId = String(input.jobId || "");
    var conceptId = String(input.conceptId || "").trim();
    if (!conceptId) throw v3errors.codedError(v3errors.CODES.upstream_bad_request, "conceptId is required");
    var callModel = input.callModel || (input.deps && input.deps.callModel);
    if (typeof callModel !== "function") throw v3errors.codedError(v3errors.CODES.missing_dependency, "callModel is required to retry a concept");

    var job = jobId ? (jobsById.get(jobId) || await store.readJob(scope.conversationId, jobId)) : null;
    if (!job) job = await findRetryJob(scope, conceptId);
    if (!job) throw v3errors.codedError(v3errors.CODES.not_found, "no checkpointed job holds that concept");
    jobId = job.jobId;
    if (isActivelyRunning(job)) return view(job, { reused: true });

    var evidence = await store.readEvidence(scope.conversationId, jobId);
    var plan = await store.readPlan(scope.conversationId, jobId);
    if (!evidence || !plan) throw v3errors.codedError(v3errors.CODES.not_found, "the job has no checkpoint to retry from");

    var atoms = evidence.atoms || [];
    var item = null;
    (plan.core || []).forEach(function (entry) {
      if (entry.conceptId === conceptId) item = entry;
    });
    if (!item) throw v3errors.codedError(v3errors.CODES.not_found, "that concept is not part of the plan");

    takeOwnership(job);
    var runtime = { token: job.runToken, callModel: callModel, controller: new AbortController() };
    runtimes.set(job.jobId, runtime);
    var ctx = buildContext(job, runtime);

    // v4.9: restore real classroom context so retryConcept never wipes
    // workedExample / sources / learnerVoice with an empty messageById.
    var hydratedMessageById = (input.messageById && Object.keys(input.messageById).length)
      ? input.messageById
      : (Array.isArray(input.messages) && input.messages.length
          ? ingest.normalizeMessages(input.messages).messageById
          : (evidence.messageById || {}));
    var hydratedTextbookCards = Array.isArray(input.textbookCards) ? input.textbookCards : [];
    if (!hydratedTextbookCards.length) {
      try {
        var loadedCards = await loaders().loadTextbookCards(scope);
        if (Array.isArray(loadedCards)) hydratedTextbookCards = loadedCards;
      } catch (_) {}
    }
    var hydratedPeers = dossierWriter.peersFor(item, plan, [], 5);

    await updateStage(job, STATUS.running, "synthesizing", ctx);
    var result = await dossierWriter.writeDossier(item, atoms, {
      language: job.language,
      textbookCards: hydratedTextbookCards,
      messageById: hydratedMessageById,
      peers: hydratedPeers,
      requestJson: function (request) { return requestJson(job, ctx, request); },
      limits: limits
    });

    if (!result || !result.dossier) {
      runtimes.delete(job.jobId);
      job.status = STATUS.partial;
      job.stage = "partial";
      await persistJob(job, ctx);
      return view(job);
    }

    await store.writeDossier(job.conversationId, job.jobId, result.conceptId, result.dossier);

    var dossiers = await store.listDossiers(scope.conversationId, jobId);
    var planItems = plan.core || [];
    var ordered = [];
    planItems.forEach(function (entry) {
      dossiers.forEach(function (dossier) {
        if (dossier.conceptId === entry.conceptId) ordered.push(dossier);
      });
    });

    var note = await store.readNote(scope.conversationId, jobId);
    if (!note) {
      runtimes.delete(job.jobId);
      return view(job);
    }

    // Keep the existing lesson masthead/narrative intact — re-running
    // composeLesson with empty messages degraded the whole lesson header.
    var review = reviewBuilder.buildReview(ordered, { generatedAt: now(), withSchedule: true });
    note.concepts = ordered;
    note.review = { items: review.items, schedule: review.schedule };

    var normalized = schema.normalizeNote(note);
    foldUncitedEvidence(normalized, plan, atoms);
    var hydratedCorpus = dossierWriter.classroomCorpus({
      messageById: hydratedMessageById,
      textbookCards: hydratedTextbookCards
    });
    var validation = validator.validateNote(normalized, atoms, plan, {
      messageById: hydratedMessageById,
      corpus: hydratedCorpus
    });

    runtimes.delete(job.jobId);
    return await persistNote(job, ctx, normalized, validation, validation.status === "ready" ? STATUS.ready : STATUS.partial, {
      warnings: ["concept " + conceptId + " was regenerated"]
    });
  }

  async function retry(input) {
    var scope = requireScope(input || {});
    var jobId = String(input.jobId || "");
    var job = jobsById.get(jobId) || await store.readJob(scope.conversationId, jobId);
    if (!job) throw v3errors.codedError(v3errors.CODES.not_found, "no such job");
    if (typeof input.callModel !== "function") throw v3errors.codedError(v3errors.CODES.missing_dependency, "callModel is required to retry");
    if (isActivelyRunning(job)) return view(job, { reused: true });
    takeOwnership(job);
    job.status = STATUS.created;
    job.stage = "created";
    job.error = null;
    job.modelCalls = 0;
    job.promptTokens = 0;
    job.completionTokens = 0;
    await persistJob(job);
    await trace(job, { stage: "created", event: "job_retry_requested", outcome: "ok" });
    return start(Object.assign({}, input, { jobId: job.jobId }));
  }

  async function cleanup(options) {
    return store.cleanup(options);
  }

  return {
    pipelineVersion: PIPELINE_VERSION,
    schemaVersion: schema.SCHEMA_VERSION,
    status: STATUS,
    terminal: TERMINAL,
    modes: MODES,
    limits: limits,
    start: start,
    status: status,
    status_: status,
    getStatus: status,
    latest: latest,
    cancel: cancel,
    retry: retry,
    retryConcept: retryConcept,
    cleanup: cleanup,
    isRunning: function (jobId) { var job = jobsById.get(jobId); return !!job && isActivelyRunning(job); }
  };
}

var orchestratorsByRoot = new Map();

function getOrchestrator(options) {
  var opts = options || {};
  var rootDir = String(opts.storeRoot || "");
  if (!rootDir) throw v3errors.codedError(v3errors.CODES.missing_dependency, "storeRoot is required");
  if (orchestratorsByRoot.has(rootDir)) return orchestratorsByRoot.get(rootDir);
  var created = createOrchestrator(Object.assign({}, opts, {
    store: opts.store || storeModule.createStore(rootDir)
  }));
  orchestratorsByRoot.set(rootDir, created);
  return created;
}

function forgetOrchestrators() {
  orchestratorsByRoot.clear();
}

module.exports = {
  PIPELINE_VERSION: PIPELINE_VERSION,
  STATUS: STATUS,
  TERMINAL: TERMINAL,
  MODES: MODES,
  DEFAULT_LIMITS: DEFAULT_LIMITS,
  CODES: v3errors.CODES,
  errors: v3errors,
  createOrchestrator: createOrchestrator,
  getOrchestrator: getOrchestrator,
  forgetOrchestrators: forgetOrchestrators,
  createStore: storeModule.createStore
};
