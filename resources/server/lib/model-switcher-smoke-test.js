// model-switcher-smoke-test.js — self-contained tests for lib/model-switcher.js.
// Run: node <this file>
"use strict";

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var TMP = fs.mkdtempSync(path.join(os.tmpdir(), "model-switcher-"));
// model-switcher resolves configs as CONTENT_ROOT/../<file>
var CONTENT_ROOT = path.join(TMP, "bundled-content");
fs.mkdirSync(CONTENT_ROOT, { recursive: true });

var SETTINGS = {
  endpoint: "https://api.example.test/v1",
  apiKeys: "secret",
  gpt: {
    apiKeyGroup: "secret",
    models: {
      gpt: "model-a",
      openai: "model-a",
      strong: "model-b",
      kb: "model-c",
      weak: "model-c",
      premium: "model-c"
    }
  },
  proxyUrl: ""
};

var SET = {
  strong: { group: "gpt", model: "model-b" },
  kb: { group: "gpt", model: "model-c", maxInputPages: 30 },
  weak: { group: "gpt", model: "model-c" },
  premium: { group: "gpt", model: "model-c" },
  routing: { defaultQualityMode: "auto" }
};

function writeConfigs() {
  fs.writeFileSync(path.join(TMP, "settings.json"), JSON.stringify(SETTINGS, null, 2));
  fs.writeFileSync(path.join(TMP, "set.json"), JSON.stringify(SET, null, 2));
}

process.env.CONTENT_ROOT = CONTENT_ROOT;
var reloadCount = 0;
global.__SOCRATOPIA_SET_RELOAD__ = function () { reloadCount += 1; };

var sw = require("./model-switcher.js");

var results = [];
function t(name, fn) {
  try {
    fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", name + " :: " + (e && e.message)]);
  }
}

writeConfigs();

t("list scans settings.json models, unique, first-seen order", function () {
  var r = sw.list();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.endpoint, "https://api.example.test/v1");
  assert.deepStrictEqual(r.models, ["model-a", "model-b", "model-c"]);
});

t("list reports weak role as current and detects mixed roles", function () {
  var r = sw.list();
  assert.strictEqual(r.current, "model-c");
  assert.deepStrictEqual(r.roles, { strong: "model-b", kb: "model-c", weak: "model-c", premium: "model-c" });
  assert.strictEqual(r.mixed, true);
});

t("apply writes every role, preserves other keys, hot-reloads", function () {
  var before = reloadCount;
  var r = sw.apply("model-a");
  assert.deepStrictEqual(r.roles, ["strong", "kb", "weak", "premium"]);
  assert.strictEqual(r.reloaded, true);
  assert.strictEqual(reloadCount, before + 1);
  var cfg = JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
  assert.strictEqual(cfg.strong.model, "model-a");
  assert.strictEqual(cfg.kb.model, "model-a");
  assert.strictEqual(cfg.weak.model, "model-a");
  assert.strictEqual(cfg.premium.model, "model-a");
  assert.strictEqual(cfg.kb.maxInputPages, 30);
  assert.deepStrictEqual(cfg.routing, { defaultQualityMode: "auto" });
  var after = sw.list();
  assert.strictEqual(after.current, "model-a");
  assert.strictEqual(after.mixed, false);
});

t("apply rejects bad input without touching the file", function () {
  var before = fs.readFileSync(path.join(TMP, "set.json"), "utf-8");
  assert.throws(function () { sw.apply(""); });
  assert.throws(function () { sw.apply("a\nb"); });
  assert.throws(function () { sw.apply(null); });
  assert.strictEqual(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"), before);
});

t("apply leaves no temp file behind", function () {
  sw.apply("model-b");
  assert.strictEqual(fs.existsSync(path.join(TMP, "set.json.tmp-model-switch")), false);
});

t("list still works when set.json is missing", function () {
  fs.unlinkSync(path.join(TMP, "set.json"));
  var r = sw.list();
  assert.strictEqual(r.ok, false);
  assert.ok(/set\.json/.test(r.error));
  assert.deepStrictEqual(r.models, ["model-a", "model-b", "model-c"]);
  writeConfigs();
});

t("multi-provider apply updates group, baseUrl, apiKey across all roles while keeping kb.maxInputPages and routing", function () {
  var MULTI_SETTINGS = {
    endpoint: "https://api.deepseek.com/v1",
    apiKeys: {
      codex: "ds-test-key",
      gemini: "gem-test-key"
    },
    gpt: {
      baseUrl: "https://api.deepseek.com/v1",
      apiKeyGroup: "codex",
      models: {
        strong: "deepseek-flash",
        kb: "deepseek-flash",
        weak: "deepseek-flash",
        premium: "deepseek-flash"
      }
    },
    gemini: {
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKeyGroup: "gemini",
      models: {
        weak: "gemini-3.8-flash"
      }
    }
  };
  var HYBRID_SET = {
    strong: { group: "gpt", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1", baseURL: "https://stale.example/v1", apiKey: "ds-test-key" },
    kb: { group: "gpt", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1", apiKey: "ds-test-key", maxInputPages: 30 },
    weak: { group: "gemini", model: "gemini-3.8-flash", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: "gem-test-key" },
    premium: { group: "gpt", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1", apiKey: "ds-test-key" },
    routing: { defaultQualityMode: "auto" }
  };
  fs.writeFileSync(path.join(TMP, "settings.json"), JSON.stringify(MULTI_SETTINGS, null, 2));
  fs.writeFileSync(path.join(TMP, "set.json"), JSON.stringify(HYBRID_SET, null, 2));

  sw.apply("gemini-3.8-flash");
  var cfgGem = JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
  ["strong", "kb", "weak", "premium"].forEach(function (role) {
    assert.strictEqual(cfgGem[role].group, "gpt", role + " group");
    assert.strictEqual(cfgGem[role].model, "gemini-3.8-flash", role + " model");
    assert.strictEqual(cfgGem[role].baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai", role + " baseUrl");
    assert.strictEqual(cfgGem[role].apiKey, "gem-test-key", role + " apiKey");
    assert.strictEqual("baseURL" in cfgGem[role], false, role + " stale baseURL removed");
  });
  assert.strictEqual(cfgGem.kb.maxInputPages, 30);
  assert.deepStrictEqual(cfgGem.routing, { defaultQualityMode: "auto" });

  sw.apply("deepseek-flash");
  var cfgDs = JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
  ["strong", "kb", "weak", "premium"].forEach(function (role) {
    assert.strictEqual(cfgDs[role].group, "gpt", role + " group");
    assert.strictEqual(cfgDs[role].model, "deepseek-flash", role + " model");
    assert.strictEqual(cfgDs[role].baseUrl, "https://api.deepseek.com/v1", role + " baseUrl");
    assert.strictEqual(cfgDs[role].apiKey, "ds-test-key", role + " apiKey");
  });
  assert.strictEqual(cfgDs.kb.maxInputPages, 30);
  assert.deepStrictEqual(cfgDs.routing, { defaultQualityMode: "auto" });
  writeConfigs();
});

t("apply handles missing or unreadable settings.json gracefully", function () {
  fs.unlinkSync(path.join(TMP, "settings.json"));
  var r1 = sw.apply("model-a");
  assert.strictEqual(r1.model, "model-a");
  var cfg1 = JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
  assert.strictEqual(cfg1.weak.model, "model-a");

  fs.writeFileSync(path.join(TMP, "settings.json"), "{invalid-json");
  var r2 = sw.apply("model-b");
  assert.strictEqual(r2.model, "model-b");
  var cfg2 = JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
  assert.strictEqual(cfg2.strong.model, "model-b");
  writeConfigs();
});

t("apply handles non-object apiKeys safely and clears stale apiKey when matched provider resolves to empty string", function () {
  var EDGE_SETTINGS = {
    endpoint: "https://api.deepseek.com/v1",
    apiKeys: "secret",
    gpt: {
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "",
      apiKeyGroup: "codex",
      models: {
        strong: "deepseek-flash",
        kb: "deepseek-flash",
        weak: "deepseek-flash",
        premium: "deepseek-flash"
      }
    },
    gemini: {
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "inline-gem-key",
      models: {
        weak: "gemini-3.8-flash"
      }
    }
  };
  var EDGE_SET = {
    strong: { group: "gpt", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1" },
    kb: { group: "gpt", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1", maxInputPages: 30 },
    weak: { group: "gpt", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1" },
    premium: { group: "gpt", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1" }
  };
  fs.writeFileSync(path.join(TMP, "settings.json"), JSON.stringify(EDGE_SETTINGS, null, 2));
  fs.writeFileSync(path.join(TMP, "set.json"), JSON.stringify(EDGE_SET, null, 2));

  sw.apply("gemini-3.8-flash");
  var cfgGem = JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
  ["strong", "kb", "weak", "premium"].forEach(function (role) {
    assert.strictEqual(cfgGem[role].apiKey, "inline-gem-key");
  });

  // Also test array apiKeys (non-plain-object) + empty resolved apiKey clearing stale key
  EDGE_SETTINGS.apiKeys = ["not-an-object"];
  fs.writeFileSync(path.join(TMP, "settings.json"), JSON.stringify(EDGE_SETTINGS, null, 2));
  sw.apply("deepseek-flash");
  var cfgDs = JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
  ["strong", "kb", "weak", "premium"].forEach(function (role) {
    assert.strictEqual("apiKey" in cfgDs[role], false, role + " stale apiKey should be deleted when resolved key is empty");
    assert.strictEqual(cfgDs[role].baseUrl, "https://api.deepseek.com/v1");
  });
  assert.strictEqual(cfgDs.kb.maxInputPages, 30);
  writeConfigs();
});

var failed = results.filter(function (r) { return r[0] === "FAIL"; });
results.forEach(function (r) { console.log(r[0] + " " + r[1]); });
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
if (failed.length) {
  console.error(failed.length + " FAILED");
  process.exit(1);
}
console.log("ALL PASS (" + results.length + ")");
