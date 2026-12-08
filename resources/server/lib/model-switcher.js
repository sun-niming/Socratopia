// model-switcher.js — chat-bar model picker backend.
// Scans resources/settings.json for the models available on the active
// endpoint, applies a pick into resources/set.json (all teaching roles),
// then hot-reloads global.__SOCRATOPIA_SET__ so the next request uses it.
"use strict";

var fs = require("fs");
var path = require("path");

var ROLE_KEYS = ["strong", "kb", "weak", "premium"];

// Same convention as server.js: CONTENT_ROOT points at
// resources/bundled-content, so the config files live one level up.
function configDir() {
  return path.join(process.env.CONTENT_ROOT || "", "..");
}
function settingsPath() { return path.join(configDir(), "settings.json"); }
function setPath() { return path.join(configDir(), "set.json"); }

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

// Collect unique model names from every provider block's `models` map,
// in first-seen order.
function listModels(settings) {
  var seen = {};
  var out = [];
  Object.keys(settings || {}).forEach(function (k) {
    var block = settings[k];
    if (!block || typeof block !== "object" || Array.isArray(block)) return;
    var models = block.models;
    if (!models || typeof models !== "object" || Array.isArray(models)) return;
    Object.keys(models).forEach(function (mk) {
      var v = models[mk];
      if (typeof v === "string" && v && !seen[v]) {
        seen[v] = 1;
        out.push(v);
      }
    });
  });
  return out;
}

function list() {
  var out = { ok: true, endpoint: "", models: [], current: "", roles: {}, mixed: false };
  try {
    var settings = readJson(settingsPath());
    out.endpoint = settings.endpoint || "";
    out.models = listModels(settings);
  } catch (e) {
    out.ok = false;
    out.error = "settings.json: " + (e && e.message);
  }
  try {
    var set = readJson(setPath());
    var distinct = {};
    var n = 0;
    ROLE_KEYS.forEach(function (r) {
      var m = set[r] && typeof set[r] === "object" ? set[r].model : "";
      if (typeof m === "string" && m) {
        out.roles[r] = m;
        if (out.models.indexOf(m) < 0) out.models.push(m);
        if (!distinct[m]) { distinct[m] = 1; n += 1; }
      }
    });
    out.mixed = n > 1;
    // The chat lane runs on `weak`; that is the model this bar reports.
    out.current = out.roles.weak || out.roles.strong || out.models[0] || "";
  } catch (e) {
    out.ok = false;
    out.error = (out.error ? out.error + "; " : "") + "set.json: " + (e && e.message);
  }
  return out;
}

function atomicWriteJson(p, value) {
  var tmp = p + ".tmp-model-switch";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, p);
}

function reload() {
  if (typeof global.__SOCRATOPIA_SET_RELOAD__ === "function") {
    global.__SOCRATOPIA_SET_RELOAD__();
    return true;
  }
  return false;
}

function resolveProviderForModel(model) {
  var settings;
  try {
    settings = readJson(settingsPath());
  } catch (e) {
    return null;
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  var apiKeysMap = settings.apiKeys && typeof settings.apiKeys === "object" && !Array.isArray(settings.apiKeys)
    ? settings.apiKeys
    : {};
  var keys = Object.keys(settings);
  for (var i = 0; i < keys.length; i++) {
    var blockName = keys[i];
    var block = settings[blockName];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    var models = block.models;
    if (!models || typeof models !== "object" || Array.isArray(models)) continue;
    var modelKeys = Object.keys(models);
    var matched = false;
    for (var j = 0; j < modelKeys.length; j++) {
      if (models[modelKeys[j]] === model) {
        matched = true;
        break;
      }
    }
    if (!matched) continue;
    var rawBaseUrl = block.baseUrl || block.baseURL || settings.endpoint || "";
    var baseUrl = typeof rawBaseUrl === "string" ? rawBaseUrl.trim().replace(/\/+$/, "") : "";
    var rawApiKey = block.apiKey || (block.apiKeyGroup ? apiKeysMap[block.apiKeyGroup] : "") || (blockName === "gpt" ? apiKeysMap.codex : "") || "";
    var apiKey = typeof rawApiKey === "string" ? rawApiKey : "";
    return { provider: blockName, baseUrl: baseUrl, apiKey: apiKey };
  }
  return null;
}

function applyRoleUpdate(roleObj, model, provider) {
  roleObj.model = model;
  if (provider) {
    roleObj.group = "gpt";
    if (provider.baseUrl) roleObj.baseUrl = provider.baseUrl;
    if (provider.apiKey) roleObj.apiKey = provider.apiKey;
    else delete roleObj.apiKey;
    delete roleObj.baseURL;
  }
}

function apply(model) {
  if (typeof model !== "string") throw new Error("model must be a string");
  model = model.trim();
  if (!model || model.length > 128 || /[\r\n]/.test(model)) throw new Error("invalid model");
  var p = setPath();
  var cfg = readJson(p);
  var provider = resolveProviderForModel(model);
  var touched = [];
  ROLE_KEYS.forEach(function (r) {
    if (cfg[r] && typeof cfg[r] === "object" && !Array.isArray(cfg[r])) {
      applyRoleUpdate(cfg[r], model, provider);
      touched.push(r);
    }
  });
  if (!touched.length) {
    cfg.weak = { group: "gpt", model: model };
    cfg.strong = { group: "gpt", model: model };
    applyRoleUpdate(cfg.weak, model, provider);
    applyRoleUpdate(cfg.strong, model, provider);
    touched = ["weak", "strong"];
  }
  atomicWriteJson(p, cfg);
  var reloaded = reload();
  return { model: model, roles: touched, reloaded: reloaded };
}

module.exports = { list: list, apply: apply, ROLE_KEYS: ROLE_KEYS };
