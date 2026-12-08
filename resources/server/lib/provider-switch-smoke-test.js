// provider-switch-smoke-test.js — self-contained tests for lib/provider-switch.js.
// Run: node <this file>
"use strict";

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");

var TMP = fs.mkdtempSync(path.join(os.tmpdir(), "provider-switch-"));
var CONTENT_ROOT = path.join(TMP, "bundled-content");
fs.mkdirSync(CONTENT_ROOT, { recursive: true });
process.env.CONTENT_ROOT = CONTENT_ROOT;

var SETTINGS = {
  endpoint: "https://api.deepseek.com/v1",
  apiKeys: { codex: "sk-deepseek-test", gemini: "gemini-test-key" },
  gpt: {
    apiKeyGroup: "codex",
    models: {
      gpt: "deepseek-flash",
      openai: "deepseek-flash",
      strong: "deepseek-flash",
      kb: "deepseek-flash",
      weak: "deepseek-flash",
      premium: "deepseek-flash"
    }
  },
  gemini: {
    apiKeyGroup: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: {
      gpt: "gemini-3.8-flash",
      openai: "gemini-3.8-flash",
      strong: "gemini-3.8-flash",
      kb: "gemini-3.8-flash",
      weak: "gemini-3.8-flash",
      premium: "gemini-3.8-flash"
    }
  },
  proxyUrl: ""
};

var SET = {
  strong: { group: "gpt", model: "deepseek-flash" },
  kb: { group: "gpt", model: "deepseek-flash", maxInputPages: 30 },
  weak: { group: "gpt", model: "deepseek-flash" },
  premium: { group: "gpt", model: "deepseek-flash" },
  routing: { defaultQualityMode: "auto" },
  assets: { visionEnabled: true }
};

function writeSettings(s) {
  fs.writeFileSync(path.join(TMP, "settings.json"), JSON.stringify(s, null, 2));
}
function writeSet(s) {
  fs.writeFileSync(path.join(TMP, "set.json"), JSON.stringify(s, null, 2));
}
function readSet() {
  return JSON.parse(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"));
}

writeSettings(SETTINGS);
writeSet(SET);

var ps = require("./provider-switch.js");

var results = [];
function t(name, fn) {
  try {
    fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", name + " :: " + (e && e.message)]);
  }
}

t("listProviders exposes gpt and gemini with their models", function () {
  var list = ps.listProviders(SETTINGS);
  assert.deepStrictEqual(list.map(function (p) { return p.name; }), ["gpt", "gemini"]);
  assert.deepStrictEqual(list[1].models, ["gemini-3.8-flash"]);
  assert.strictEqual(list[0].keyPresent, true);
  assert.strictEqual(list[1].baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
});

t("resolveTarget accepts block name, model prefix and exact model", function () {
  assert.strictEqual(ps.resolveTarget(SETTINGS, "deepseek").provider, "gpt");
  assert.strictEqual(ps.resolveTarget(SETTINGS, "deepseek").model, "deepseek-flash");
  assert.strictEqual(ps.resolveTarget(SETTINGS, "gemini").provider, "gemini");
  assert.strictEqual(ps.resolveTarget(SETTINGS, "gemini-3.8-flash").model, "gemini-3.8-flash");
  assert.strictEqual(ps.resolveTarget(SETTINGS, "gemini").apiKey, "gemini-test-key");
});

t("resolveTarget rejects unknown names", function () {
  assert.throws(function () { ps.resolveTarget(SETTINGS, "nope"); }, /no provider block/);
  assert.throws(function () { ps.resolveTarget(SETTINGS, ""); }, /missing provider/);
});

t("switchTo gemini rewrites all roles and preserves unrelated keys", function () {
  var r = ps.switchTo("gemini");
  assert.deepStrictEqual(r.roles, ["strong", "kb", "weak", "premium"]);
  var cfg = readSet();
  ["strong", "kb", "weak", "premium"].forEach(function (role) {
    assert.strictEqual(cfg[role].model, "gemini-3.8-flash");
    assert.strictEqual(cfg[role].group, "gpt");
    assert.strictEqual(cfg[role].baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
    assert.strictEqual(cfg[role].apiKey, "gemini-test-key");
  });
  assert.strictEqual(cfg.kb.maxInputPages, 30);
  assert.deepStrictEqual(cfg.routing, { defaultQualityMode: "auto" });
  assert.deepStrictEqual(cfg.assets, { visionEnabled: true });
});

t("switchTo deepseek switches back to the gpt block", function () {
  ps.switchTo("deepseek");
  var cfg = readSet();
  assert.strictEqual(cfg.weak.model, "deepseek-flash");
  assert.strictEqual(cfg.weak.baseUrl, "https://api.deepseek.com/v1");
  assert.strictEqual(cfg.weak.apiKey, "sk-deepseek-test");
});

t("placeholder key is refused without --force", function () {
  var withPlaceholder = JSON.parse(JSON.stringify(SETTINGS));
  withPlaceholder.apiKeys.gemini = "PASTE_YOUR_GEMINI_API_KEY_HERE";
  writeSettings(withPlaceholder);
  var before = fs.readFileSync(path.join(TMP, "set.json"), "utf-8");
  assert.throws(function () { ps.switchTo("gemini"); }, /no usable API key/);
  assert.strictEqual(fs.readFileSync(path.join(TMP, "set.json"), "utf-8"), before);
  var r = ps.switchTo("gemini", { force: true });
  assert.strictEqual(r.keyPresent, false);
  assert.strictEqual(readSet().weak.apiKey, "PASTE_YOUR_GEMINI_API_KEY_HERE");
  writeSettings(SETTINGS);
});

t("switchTo leaves no temp file behind", function () {
  ps.switchTo("gemini");
  assert.strictEqual(fs.existsSync(path.join(TMP, "set.json.tmp-provider-switch")), false);
});

t("roles missing from set.json are created", function () {
  writeSet({ routing: { defaultQualityMode: "auto" } });
  ps.switchTo("gemini");
  var cfg = readSet();
  assert.deepStrictEqual(Object.keys(cfg).sort(), ["kb", "premium", "routing", "strong", "weak"]);
  assert.strictEqual(cfg.strong.model, "gemini-3.8-flash");
  writeSet(SET);
});

var failed = results.filter(function (r) { return r[0] === "FAIL"; });
results.forEach(function (r) { console.log(r[0] + " " + r[1]); });
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
if (failed.length) {
  console.error(failed.length + " FAILED");
  process.exit(1);
}
console.log("ALL PASS (" + results.length + ")");
