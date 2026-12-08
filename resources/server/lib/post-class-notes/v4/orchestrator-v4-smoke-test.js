"use strict";

// Post-class notes 2.0 — the job state machine.
//
// The orchestrator owns the promises the design makes to the user: a job
// checkpoints after every stage, a failed concept does not sink the note, the
// soft budget stops new work instead of shipping a hollow note, and a second
// start on the same lesson reuses the finished job.
//
//   node resources/server/lib/post-class-notes/v4/orchestrator-v4-smoke-test.js

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var orchestratorModule = require("./orchestrator.js");
var schema = require("./schema.js");
var fixture = require("./fixtures/lesson.js");

async function scenario(name, body) {
  try {
    await body();
    console.log("  ok   " + name);
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}

console.log("v4 orchestrator smoke:");

var roots = [];

function tempRoot(label) {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), "socratopia-v4-" + label + "-"));
  roots.push(dir);
  return dir;
}

function cleanup() {
  roots.forEach(function (dir) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
}

function depsFor(root, options) {
  var opts = options || {};
  var mock = fixture.createMockLLM(opts.mock);
  return {
    storeRoot: root,
    logger: function () {},
    now: opts.now,
    limits: opts.limits,
    loadConceptGraph: async function () { return fixture.CONCEPT_GRAPH; },
    loadKbQueue: async function () { return fixture.KB_QUEUE; },
    callModel: mock
  };
}

function scopeFor(conversationId) {
  return { accountId: "local", profileId: "p1", worldId: "w1", conversationId: conversationId };
}

async function waitForTerminal(orchestrator, scope, jobId) {
  for (var i = 0; i < 200; i++) {
    var view = await orchestrator.status({ conversationId: scope.conversationId, jobId: jobId });
    if (["ready", "partial", "failed", "cancelled"].indexOf(view.status) >= 0) return view;
    await new Promise(function (resolve) { setTimeout(resolve, 5); });
  }
  throw new Error("the job never reached a terminal state");
}

async function main() {
  // --- a full run -----------------------------------------------------------

  await scenario("a full run reaches a terminal state and writes a note", async function () {
    var root = tempRoot("full");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-full");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      companionName: "风堇",
      textbookTitle: "LLM应用工程 原文全文汇编",
      callModel: fixture.createMockLLM()
    }));
    assert.strictEqual(started.schemaVersion, 4, "the job view carries the schema version");
    assert.strictEqual(started.stage, "created");

    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.ok(["ready", "partial"].indexOf(view.status) >= 0, "the job finished: " + view.status + " " + JSON.stringify(view.gaps));
    assert.ok(view.summary, "a summary is published");
    assert.strictEqual(view.summary.schemaVersion, 4);
    assert.ok(Array.isArray(view.summary.sections), "the legacy projection is there");
    assert.ok(view.summary.sections.length > 0, "and it is not empty");
    assert.ok(view.summary.note, "the v4 note is stored next to it");
    assert.strictEqual(view.summary.note.concepts.length, 1, "the fixture has one core concept");
  });

  // --- the evidence a dossier never quoted ---------------------------------
  //
  // §4.3 / G5: key evidence that no dossier cited must not vanish.  It is
  // parked in the supporting index under the concept it belongs to, so the
  // learner can still find it (real sample: 28 key atoms were "assigned but
  // never cited" and the gate read them as unused).

  await scenario("evidence no dossier cited is folded into the supporting index", async function () {
    var root = tempRoot("fold");
    var silent = function () {
      var payload = fixture.dossierPayload();
      payload.sources = [];
      payload.learnerVoice = [];
      payload.contrast = [];
      payload.misconception = null;
      payload.mechanism = { summary: "", steps: [], conditions: "" };
      return payload;
    };
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root, {
      mock: { overrides: { dossier: silent, repair: silent } }
    }));
    var scope = scopeFor("conv-fold");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      companionName: "风堇",
      textbookTitle: "LLM应用工程 原文全文汇编",
      callModel: fixture.createMockLLM({ overrides: { dossier: silent, repair: silent } })
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.ok(view.summary, "a note is published: " + view.status);
    var note = view.summary.note;
    var parked = (note.supporting || []).filter(function (entry) {
      return /（档案未引用的证据）$/.test(entry.title);
    });
    assert.strictEqual(parked.length, 1, "the uncited atoms are parked once: " + JSON.stringify((note.supporting || []).map(function (e) { return e.title; })));
    assert.ok(parked[0].atomIds.length > 0, "and they are listed: " + JSON.stringify(parked[0]));
    assert.ok(parked[0].oneLine, "with the classroom line they came from");
  });

  // --- the clusters the aligner parked -------------------------------------
  //
  // Coverage (2026-11-30): a cluster the adjudication deferred never became a
  // dossier, and until now it vanished from the note.  It belongs in the
  // supporting index — one quiet line built from its own atom, marked with
  // its tier so the surface can label it 「带过」.

  await scenario("a deferred cluster is folded into the supporting index with its tier", async function () {
    var root = tempRoot("deferred");
    // The aligner keeps at least six core slots, so a deferred verdict can
    // only stick to a cluster that falls out of the core: five fillers take
    // the slots, the least salient one is left for the adjudication to park.
    // Two of the fillers are similar enough (0.6-0.8 by bigrams) to make the
    // adjudication run at all.
    var fillers = ["填充概念甲乙", "填充概念甲子", "旁听课概念一", "旁听课概念二", "旁听课概念三"].map(function (hint, index) {
      return {
        type: "definition",
        conceptHints: [hint],
        quote: hint + "：这是第" + (index + 1) + "条填充定义。",
        messageId: "m0001" + index,
        speaker: "tutor",
        salience: 2,
        confidence: 0.6
      };
    });
    var deferredAtom = {
      type: "definition",
      conceptHints: ["元组的不可变约束"],
      quote: "不可变约束指任何原地修改都会报错。",
      messageId: "m00015",
      speaker: "tutor",
      salience: 1,
      confidence: 0.6
    };
    // The quotes must be verbatim slices of real messages — the extractor
    // discards anything it cannot find in the message the atom cites.
    var extraMessages = fillers.map(function (atom) {
      return { role: "assistant", content: atom.quote };
    }).concat([{ role: "assistant", content: deferredAtom.quote }]);
    var messages = fixture.MESSAGES.concat(extraMessages);
    var mockOptions = {
      overrides: {
        extract: { atoms: fixture.ATOMS.slice().concat(fillers).concat([deferredAtom]) },
        align: {
          merges: [],
          core: [{ conceptId: "pattern-capture", reason: "本课的起点概念" }],
          supporting: [],
          deferred: ["元组的不可变约束"]
        }
      }
    };
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root, { mock: mockOptions }));
    var scope = scopeFor("conv-deferred");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: messages,
      language: "chinese",
      companionName: "风堇",
      textbookTitle: "LLM应用工程 原文全文汇编",
      callModel: fixture.createMockLLM(mockOptions)
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.ok(view.summary, "a note is published: " + view.status);
    var folded = (view.summary.note.supporting || []).filter(function (entry) {
      return entry.title === "元组的不可变约束";
    });
    assert.strictEqual(folded.length, 1, "the deferred cluster is folded once: " + JSON.stringify((view.summary.note.supporting || []).map(function (e) { return e.title; })));
    assert.strictEqual(folded[0].tier, "deferred", "and it keeps its tier");
    assert.strictEqual(folded[0].atomIds.length, 1, "its atom is listed");
    assert.ok(folded[0].oneLine.indexOf("不可变约束") >= 0, "its one line comes from its own atom");
  });

  // --- the auxiliary lane --------------------------------------------------
  //
  // Regression guard for the real-sample failure (2026-11-21): every v4 chunk
  // came back `upstream_empty_content` because the request purpose was the
  // stage name ("extract"), which is NOT an auxiliary purpose -- so
  // `lib/thinking-capability.js` applied no `reasoning_effort` cap, the
  // MiniMax-M3 family thought at full strength and spent the whole output
  // budget on reasoning_content.  Every request must run on an auxiliary lane.

  await scenario("every model request runs on an auxiliary lane so the thinking cap applies", async function () {
    var capability = require("../../thinking-capability.js");
    var root = tempRoot("lane");
    var requests = [];
    var inner = fixture.createMockLLM();
    var orchestrator = orchestratorModule.createOrchestrator({
      storeRoot: root,
      logger: function () {},
      loadConceptGraph: async function () { return fixture.CONCEPT_GRAPH; },
      loadKbQueue: async function () { return fixture.KB_QUEUE; },
      callModel: async function (request) {
        requests.push(request);
        return inner(request);
      }
    });
    var scope = scopeFor("conv-lane");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      companionName: "风堇",
      textbookTitle: "LLM应用工程 原文全文汇编"
    }));
    await waitForTerminal(orchestrator, scope, started.jobId);

    assert.ok(requests.length > 0, "the pipeline called the model");
    requests.forEach(function (request) {
      assert.ok(
        capability.isAuxiliaryPurpose(request.purpose),
        "the purpose must be an auxiliary lane, got: " + request.purpose
      );
      var lane = capability.auxiliaryLaneOptions("MiniMax-M3.1-Flash", request.purpose);
      assert.strictEqual(
        lane.reasoning_effort,
        capability.auxiliaryIntensity(),
        "the adaptive family must get an intensity cap for " + request.purpose
      );
    });
  });

  await scenario("the checkpoints are written for every stage", async function () {
    var root = tempRoot("checkpoint");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-checkpoint");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: fixture.createMockLLM()
    }));
    await waitForTerminal(orchestrator, scope, started.jobId);

    var jobDir = path.join(root, ".jobs", scope.conversationId, started.jobId);
    ["job.json", "evidence.json", "plan.json", "note.json", "validation.json", "trace.jsonl"].forEach(function (name) {
      assert.ok(fs.existsSync(path.join(jobDir, name)), name + " is checkpointed");
    });
    var dossiers = path.join(jobDir, "dossiers");
    assert.ok(fs.existsSync(dossiers), "the dossiers directory exists");
    assert.ok(fs.readdirSync(dossiers).length >= 1, "at least one dossier is checkpointed");
  });

  await scenario("the trace carries counters but no classroom prose", async function () {
    var root = tempRoot("trace");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-trace");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: fixture.createMockLLM()
    }));
    await waitForTerminal(orchestrator, scope, started.jobId);

    var tracePath = path.join(root, ".jobs", scope.conversationId, started.jobId, "trace.jsonl");
    var raw = fs.readFileSync(tracePath, "utf8");
    assert.ok(raw.indexOf("as 将已经匹配成功的子模式") < 0, "no quote is written to the trace");
    assert.ok(raw.indexOf("表示 Point(x2, y2) 匹配到的结果") < 0, "no learner words are written to the trace");
    var lines = raw.split("\n").filter(Boolean).map(function (line) { return JSON.parse(line); });
    assert.ok(lines.length > 3, "the trace has entries");
    assert.ok(lines.some(function (line) { return line.stage === "extracting"; }), "including the extracting stage");
  });

  await scenario("the index lists the finished note", async function () {
    var root = tempRoot("index");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-index");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: fixture.createMockLLM()
    }));
    await waitForTerminal(orchestrator, scope, started.jobId);

    var index = JSON.parse(fs.readFileSync(path.join(root, "index.json"), "utf8"));
    assert.ok(index[scope.conversationId], "the conversation is listed");
    assert.strictEqual(index[scope.conversationId].schemaVersion, 4);
    assert.strictEqual(index[scope.conversationId].conceptCount, 1);
    assert.ok(["ready", "partial"].indexOf(index[scope.conversationId].status) >= 0);
  });

  // --- idempotency ----------------------------------------------------------

  await scenario("a second start on the same lesson reuses the finished job", async function () {
    var root = tempRoot("reuse");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-reuse");
    var payload = Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: fixture.createMockLLM()
    });
    var first = await orchestrator.start(payload);
    await waitForTerminal(orchestrator, scope, first.jobId);

    var second = await orchestrator.start(payload);
    assert.strictEqual(second.reused, true, "the second start reuses the job");
    assert.strictEqual(second.jobId, first.jobId);
    assert.ok(second.summary, "and returns the published note");
  });

  // --- failure isolation ----------------------------------------------------

  await scenario("a failing concept leaves the note partial, not ready", async function () {
    var root = tempRoot("partial");
    var broken = function () {
      var payload = fixture.dossierPayload();
      payload.sources = [];
      payload.checks = [];
      return payload;
    };
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root, {
      mock: { overrides: { dossier: broken, repair: broken } }
    }));
    var scope = scopeFor("conv-partial");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: fixture.createMockLLM({ overrides: { dossier: broken, repair: broken } })
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.notStrictEqual(view.status, "ready", "a broken dossier never publishes as ready");
    assert.ok(["partial", "failed"].indexOf(view.status) >= 0, "the job is partial: " + view.status);
    if (view.status === "partial") {
      assert.ok(view.gaps.length > 0, "and the gaps are published");
    }
  });

  await scenario("a repair that fixes the dossier lets the note publish", async function () {
    var root = tempRoot("repaired");
    var broken = function () {
      var payload = fixture.dossierPayload();
      payload.sources = [];
      payload.checks = [];
      return payload;
    };
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-repaired");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      // The dossier is broken, the repair is not.
      callModel: fixture.createMockLLM({ overrides: { dossier: broken } })
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.strictEqual(view.status, "ready", "the repair saved the note: " + view.status);
  });

  await scenario("a model that returns nothing fails the job without a note", async function () {
    var root = tempRoot("empty");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-empty");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: async function () { return { content: "", promptTokens: 0, completionTokens: 0, httpStatus: 200 }; }
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.strictEqual(view.status, "failed");
    assert.ok(view.error && view.error.code, "the failure carries a code");
    assert.ok(!view.summary, "and no half-finished note is published");
  });

  // --- budgets --------------------------------------------------------------

  await scenario("the soft budget stops new work and the note stays partial", async function () {
    var root = tempRoot("budget");
    var startedAt = Date.now();
    var ticks = 0;
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root, {
      limits: { softBudgetMs: 1, hardBudgetMs: 600000 },
      // A clock that keeps moving, so the job's own soft budget runs out
      // while it is still working.
      now: function () { ticks += 1; return startedAt + ticks * 50; }
    }));
    var scope = scopeFor("conv-budget");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: fixture.createMockLLM()
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.ok(["partial", "failed"].indexOf(view.status) >= 0, "the job does not claim to be ready: " + view.status);
    assert.ok(!view.summary || !view.summary.note || !view.summary.note.concepts.length,
      "and no hollow note is published as if it were complete");
  });

  await scenario("the model-call budget is enforced", async function () {
    var root = tempRoot("calls");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root, { limits: { maxCallsPerJob: 1 } }));
    var scope = scopeFor("conv-calls");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: fixture.createMockLLM()
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.ok(["partial", "failed"].indexOf(view.status) >= 0, "the job stops when the call budget runs out: " + view.status);
  });

  // --- cancellation ---------------------------------------------------------

  await scenario("a cancelled job stops and keeps its checkpoint", async function () {
    var root = tempRoot("cancel");
    var release = null;
    var slowMock = async function (request) {
      await new Promise(function (resolve) { release = resolve; });
      return { content: "{}", promptTokens: 0, completionTokens: 0, httpStatus: 200 };
    };
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-cancel");
    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      callModel: slowMock
    }));

    // Wait until the pipeline is actually in flight.
    for (var i = 0; i < 100 && !release; i++) {
      await new Promise(function (resolve) { setTimeout(resolve, 5); });
    }
    assert.ok(release, "the job started a model call");

    var cancelled = await orchestrator.cancel({ conversationId: scope.conversationId, jobId: started.jobId });
    assert.strictEqual(cancelled.status, "cancelled");
    if (release) release();
    await new Promise(function (resolve) { setTimeout(resolve, 20); });

    var jobDir = path.join(root, ".jobs", scope.conversationId, started.jobId);
    assert.ok(fs.existsSync(path.join(jobDir, "job.json")), "the checkpoint is kept");
    var after = await orchestrator.status({ conversationId: scope.conversationId, jobId: started.jobId });
    assert.strictEqual(after.status, "cancelled", "and the job stays cancelled");
  });

  // --- the feature flag -----------------------------------------------------

  await scenario("the feature flag keeps v3 the default", function () {
    var v4 = require("./index.js");
    assert.strictEqual(v4.resolveFeatureFlag(undefined, {}).enabled, false, "no config means v3");
    assert.strictEqual(v4.resolveFeatureFlag({}, {}).version, 3);
    assert.strictEqual(v4.resolveFeatureFlag({ postClassNotes: { version: 4 } }, {}).enabled, true);
    assert.strictEqual(v4.resolveFeatureFlag({ postClassNotes: { version: 4 } }, { SOCRATOPIA_POST_CLASS_NOTES_V4: "0" }).enabled, false, "the env var forces v3");
    assert.strictEqual(v4.resolveFeatureFlag({ postClassNotes: { version: 3 } }, { SOCRATOPIA_POST_CLASS_NOTES_V4: "1" }).enabled, true, "the env var forces v4");
    assert.strictEqual(v4.resolveFeatureFlag({ postClassNotes: { version: 4, mode: "deep" } }, {}).mode, "deep");
    assert.strictEqual(v4.resolveFeatureFlag({ postClassNotes: { version: 4, shadow: true } }, {}).shadow, true);
  });

  // --- the modes ------------------------------------------------------------

  await scenario("fast mode makes fewer calls than standard mode", async function () {
    var fastRoot = tempRoot("fast");
    var fastMock = fixture.createMockLLM();
    var fast = orchestratorModule.createOrchestrator(depsFor(fastRoot, { mock: { overrides: {} } }));
    var fastScope = scopeFor("conv-fast");
    var fastStarted = await fast.start(Object.assign({}, fastScope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      mode: "fast",
      callModel: fastMock
    }));
    await waitForTerminal(fast, fastScope, fastStarted.jobId);

    var standardMock = fixture.createMockLLM();
    var standardRoot = tempRoot("standard");
    var standard = orchestratorModule.createOrchestrator(depsFor(standardRoot, { mock: { overrides: {} } }));
    var standardScope = scopeFor("conv-standard");
    var standardStarted = await standard.start(Object.assign({}, standardScope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      mode: "standard",
      callModel: standardMock
    }));
    await waitForTerminal(standard, standardScope, standardStarted.jobId);

    assert.ok(fastMock.calls.length < standardMock.calls.length,
      "fast mode makes fewer calls: " + fastMock.calls.length + " vs " + standardMock.calls.length);
    assert.strictEqual(fastMock.calls.filter(function (call) { return call.stage === "align"; }).length, 0, "and no adjudication");
  });

  // --- shadow mode ----------------------------------------------------------

  await scenario("a shadow run writes beside the published note instead of over it", async function () {
    var root = tempRoot("shadow");
    var orchestrator = orchestratorModule.createOrchestrator(depsFor(root));
    var scope = scopeFor("conv-shadow");

    // A published note from an earlier run stays where it is.
    var published = { schemaVersion: 3, conversationId: scope.conversationId, sections: [{ type: "tldr", body: "旧笔记" }] };
    fs.writeFileSync(path.join(root, scope.conversationId + ".json"), JSON.stringify(published), "utf8");

    var started = await orchestrator.start(Object.assign({}, scope, {
      messages: fixture.MESSAGES,
      language: "chinese",
      shadow: true,
      callModel: fixture.createMockLLM()
    }));
    var view = await waitForTerminal(orchestrator, scope, started.jobId);
    assert.ok(["ready", "partial"].indexOf(view.status) >= 0, "the shadow job finished: " + view.status);
    assert.strictEqual(view.shadow, true, "the view says it was a shadow run");
    assert.ok(!view.summary || view.summary.schemaVersion === 3,
      "a shadow run never publishes its own note: " + JSON.stringify(view.summary && view.summary.schemaVersion));

    var shadowFile = path.join(root, ".shadow", scope.conversationId + ".json");
    assert.ok(fs.existsSync(shadowFile), "the v4 note is written to the shadow directory");
    var shadow = JSON.parse(fs.readFileSync(shadowFile, "utf8"));
    assert.strictEqual(shadow.schemaVersion, 4, "and it is a v4 note");
    assert.ok(shadow.note, "with the v4 body");

    var still = JSON.parse(fs.readFileSync(path.join(root, scope.conversationId + ".json"), "utf8"));
    assert.strictEqual(still.schemaVersion, 3, "the published note is untouched");
    assert.strictEqual(still.sections[0].body, "旧笔记", "and still says what it said");

    var indexPath = path.join(root, "index.json");
    var index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, "utf8")) : {};
    assert.strictEqual(index[scope.conversationId], undefined, "a shadow run does not touch the index");
  });

  console.log("v4 orchestrator smoke: PASS");
}

main()
  .catch(function (error) {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  })
  .then(function () { cleanup(); });
