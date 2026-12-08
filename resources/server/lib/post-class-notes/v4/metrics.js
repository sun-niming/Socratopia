"use strict";

// metrics.js — the counters §7.11 asks for.
//
// The design lists six metric names:
//   post_class_v4_jobs_total{status}
//   post_class_v4_duration_seconds
//   post_class_v4_tokens_total{stage}
//   post_class_v4_gate_failures_total{gate}
//   post_class_v4_partial_ratio
//   post_class_v4_cost_estimate
//
// This app has no metrics backend, so the counters live in the server process
// and are readable through `snapshot()`. The orchestrator observes them; a
// future exporter (Prometheus push, file sink, ...) only has to read the
// snapshot.
//
// Rules that matter here:
//   * counters carry ids and numbers only — never a quote, never a message
//     body, never a key (§7.11 / §7.12);
//   * every observation is defensive: a metric must never break a note.

function cloneMap(map) {
  var out = {};
  Object.keys(map || {}).forEach(function (key) {
    out[key] = map[key];
  });
  return out;
}

function bump(map, key, amount) {
  var name = String(key || "unknown");
  map[name] = (map[name] || 0) + (typeof amount === "number" && isFinite(amount) ? amount : 1);
  return map[name];
}

var state = {
  jobsTotal: {},
  durationSeconds: 0,
  durationCount: 0,
  tokensTotal: {},
  gateFailures: {},
  partialJobs: 0,
  totalJobs: 0,
  costSum: 0,
  costCount: 0
};

function observeJob(status) {
  var name = String(status || "unknown");
  bump(state.jobsTotal, name);
  state.totalJobs += 1;
  if (name === "partial") state.partialJobs += 1;
}

function observeDuration(seconds) {
  var value = Number(seconds);
  if (!isFinite(value) || value < 0) return;
  state.durationSeconds += value;
  state.durationCount += 1;
}

function observeTokens(stage, promptTokens, completionTokens) {
  var name = String(stage || "unknown");
  var prompt = Number(promptTokens);
  var completion = Number(completionTokens);
  if (!isFinite(prompt)) prompt = 0;
  if (!isFinite(completion)) completion = 0;
  if (!state.tokensTotal[name]) state.tokensTotal[name] = { prompt: 0, completion: 0, total: 0 };
  state.tokensTotal[name].prompt += prompt;
  state.tokensTotal[name].completion += completion;
  state.tokensTotal[name].total += prompt + completion;
}

function observeGateFailure(gate) {
  bump(state.gateFailures, gate);
}

function observeCost(cny) {
  var value = Number(cny);
  if (!isFinite(value) || value < 0) return;
  state.costSum += value;
  state.costCount += 1;
}

function snapshot() {
  var tokens = {};
  Object.keys(state.tokensTotal).forEach(function (stage) {
    tokens[stage] = {
      prompt: state.tokensTotal[stage].prompt,
      completion: state.tokensTotal[stage].completion,
      total: state.tokensTotal[stage].total
    };
  });
  return {
    post_class_v4_jobs_total: cloneMap(state.jobsTotal),
    post_class_v4_duration_seconds: state.durationCount ? Number((state.durationSeconds / state.durationCount).toFixed(3)) : 0,
    post_class_v4_tokens_total: tokens,
    post_class_v4_gate_failures_total: cloneMap(state.gateFailures),
    post_class_v4_partial_ratio: state.totalJobs ? Number((state.partialJobs / state.totalJobs).toFixed(4)) : 0,
    post_class_v4_cost_estimate: state.costCount ? Number((state.costSum / state.costCount).toFixed(6)) : 0,
    jobs: state.totalJobs,
    partialJobs: state.partialJobs
  };
}

function reset() {
  state.jobsTotal = {};
  state.durationSeconds = 0;
  state.durationCount = 0;
  state.tokensTotal = {};
  state.gateFailures = {};
  state.partialJobs = 0;
  state.totalJobs = 0;
  state.costSum = 0;
  state.costCount = 0;
}

module.exports = {
  observeJob: observeJob,
  observeDuration: observeDuration,
  observeTokens: observeTokens,
  observeGateFailure: observeGateFailure,
  observeCost: observeCost,
  snapshot: snapshot,
  reset: reset
};
