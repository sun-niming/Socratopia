// provider-switch.js — switch the teaching roles between the provider blocks
// declared in resources/settings.json (gpt = DeepSeek, gemini = Gemini).
//
// The roles are written to resources/set.json atomically; a running Socratopia
// reloads that file through lib/config-watch.js, so switching providers does not
// need an app restart and does not touch the compiled bundles.
//
// Every role keeps `group: "gpt"` on purpose: server.js maps group gpt to
// apiType "openai", while the compiled chat route rejects apiType "gemini" with
// BYOK_NOT_AVAILABLE. The selected block's endpoint and key are therefore copied
// into each role as explicit baseUrl/apiKey overrides, which server.js' normalize
// step honours (out.baseUrl/apiKey are taken before the block defaults).
"use strict";

var fs = require("fs");
var path = require("path");

var ROLE_KEYS = ["strong", "kb", "weak", "premium"];
// vision/ocrVision are switched only when set.json already defines them; they
// are never created, so a config without them keeps its exact shape.
var OPTIONAL_ROLE_KEYS = ["vision", "ocrVision"];
var PLACEHOLDER_KEY = /PASTE|YOUR[_ ]?KEY|CHANGE[_ ]?ME|^<.*>$/i;

function configDir() {
  // Same convention as server.js / model-switcher.js: CONTENT_ROOT points at
  // resources/bundled-content, so the config files live one level up.
  return path.join(process.env.CONTENT_ROOT || "", "..");
}
function settingsPath() { return path.join(configDir(), "settings.json"); }
function setPath() { return path.join(configDir(), "set.json"); }
function readJson(p) { return JSON.parse(fs.readFileSync(p, "utf-8")); }

function isBlock(v) {
  return !!v && typeof v === "object" && !Array.isArray(v) &&
    !!v.models && typeof v.models === "object" && !Array.isArray(v.models);
}
function tokenMap(settings) {
  var t = settings && settings.apiKeys;
  return t && typeof t === "object" && !Array.isArray(t) ? t : {};
}
function blockBaseUrl(settings, block) {
  return String(block.baseUrl || block.baseURL || settings.endpoint || "").replace(/\/+$/, "");
}
function firstString(obj) {
  var keys = Object.keys(obj || {});
  for (var i = 0; i < keys.length; i += 1) {
    if (typeof obj[keys[i]] === "string" && obj[keys[i]]) return obj[keys[i]];
  }
  return "";
}
function blockModel(block) {
  var m = block.models;
  return m.weak || m.gpt || m.openai || m.deepseek || firstString(m);
}
function keyOf(settings, name, block) {
  var tokens = tokenMap(settings);
  var key = block.apiKey || tokens[block.apiKeyGroup] || "";
  // codex is the historical key slot for the DeepSeek/gpt block only.
  if (!key && name === "gpt") key = tokens.codex || "";
  return key;
}
function maskKey(key) {
  if (!key) return "<empty>";
  if (key.length <= 8) return "***(" + key.length + " chars)";
  return key.slice(0, 4) + "…" + key.slice(-2) + " (" + key.length + " chars)";
}

function listProviders(settings) {
  var out = [];
  Object.keys(settings || {}).forEach(function (name) {
    var block = settings[name];
    if (!isBlock(block)) return;
    var models = [];
    Object.keys(block.models).forEach(function (mk) {
      var v = block.models[mk];
      if (typeof v === "string" && v && models.indexOf(v) < 0) models.push(v);
    });
    var key = keyOf(settings, name, block);
    out.push({
      name: name,
      baseUrl: blockBaseUrl(settings, block),
      models: models,
      keyPresent: !!key && !PLACEHOLDER_KEY.test(key),
    });
  });
  return out;
}

function resolveTarget(settings, name) {
  var query = String(name || "").trim();
  if (!query) throw new Error("missing provider or model name");
  var lower = query.toLowerCase();
  var providers = listProviders(settings);
  var hit = providers.filter(function (p) { return p.name.toLowerCase() === lower; })[0];

  if (!hit) {
    var exact = providers.filter(function (p) {
      return p.models.some(function (m) { return m.toLowerCase() === lower; });
    });
    if (exact.length === 1) hit = exact[0];
  }
  if (!hit) {
    var prefixed = providers.filter(function (p) {
      return p.models.some(function (m) { return m.toLowerCase().indexOf(lower) === 0; });
    });
    if (prefixed.length > 1) {
      throw new Error('"' + query + '" is ambiguous: ' +
        prefixed.map(function (p) { return p.name; }).join(", "));
    }
    hit = prefixed[0];
  }
  if (!hit) {
    throw new Error('no provider block declares "' + query + '"; known: ' +
      providers.map(function (p) { return p.name + " (" + p.models.join(", ") + ")"; }).join(" | "));
  }

  var block = settings[hit.name];
  var key = keyOf(settings, hit.name, block);
  return {
    provider: hit.name,
    model: blockModel(block),
    baseUrl: blockBaseUrl(settings, block),
    apiKey: key,
    keyGroup: block.apiKeyGroup || (hit.name === "gpt" ? "codex" : hit.name),
    keyPresent: !!key && !PLACEHOLDER_KEY.test(key),
  };
}

function atomicWriteJson(p, value) {
  var tmp = p + ".tmp-provider-switch";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, p);
}

function assignRole(cfg, roleName, target) {
  var role = cfg[roleName] && typeof cfg[roleName] === "object" && !Array.isArray(cfg[roleName]) ? cfg[roleName] : {};
  role.group = "gpt"; // apiType "openai"; see the note at the top of this file
  role.model = target.model;
  role.baseUrl = target.baseUrl;
  role.apiKey = target.apiKey;
  delete role.baseURL;
  cfg[roleName] = role;
}

function switchHybrid(settings, opts) {
  var chatTarget = resolveTarget(settings, "gemini");
  var bgTarget = resolveTarget(settings, "gpt");
  if (!chatTarget.keyPresent && !opts.force) {
    throw new Error('no usable API key for "' + chatTarget.provider + '": set apiKeys.' +
      chatTarget.keyGroup + ' in resources/settings.json (or pass --force)');
  }
  if (!bgTarget.keyPresent && !opts.force) {
    throw new Error('no usable API key for "' + bgTarget.provider + '": set apiKeys.' +
      bgTarget.keyGroup + ' in resources/settings.json (or pass --force)');
  }

  var cfg = readJson(setPath());
  var bgRoles = ["strong", "kb", "premium"];
  OPTIONAL_ROLE_KEYS.forEach(function (r) {
    if (cfg[r] && typeof cfg[r] === "object" && !Array.isArray(cfg[r])) bgRoles.push(r);
  });
  bgRoles.forEach(function (r) { assignRole(cfg, r, bgTarget); });
  assignRole(cfg, "weak", chatTarget);
  atomicWriteJson(setPath(), cfg);

  return {
    provider: "hybrid",
    model: "weak=" + chatTarget.model + ", others=" + bgTarget.model,
    baseUrl: chatTarget.baseUrl,
    key: maskKey(chatTarget.apiKey),
    keyGroup: chatTarget.keyGroup,
    keyPresent: chatTarget.keyPresent && bgTarget.keyPresent,
    roles: ["weak"].concat(bgRoles),
    chatTarget: { provider: chatTarget.provider, model: chatTarget.model, baseUrl: chatTarget.baseUrl, key: maskKey(chatTarget.apiKey) },
    bgTarget: { provider: bgTarget.provider, model: bgTarget.model, baseUrl: bgTarget.baseUrl, key: maskKey(bgTarget.apiKey) },
    force: !!opts.force,
  };
}

function switchTo(name, opts) {
  opts = opts || {};
  var settings = readJson(settingsPath());
  var lower = String(name || "").trim().toLowerCase();
  if (lower === "hybrid" || lower === "gemini-chat") {
    return switchHybrid(settings, opts);
  }
  var target = resolveTarget(settings, name);

  if (!target.keyPresent && !opts.force) {
    throw new Error('no usable API key for "' + target.provider + '": set apiKeys.' +
      target.keyGroup + ' in resources/settings.json (or pass --force)');
  }

  var cfg = readJson(setPath());
  var roleKeys = ROLE_KEYS.slice();
  OPTIONAL_ROLE_KEYS.forEach(function (r) {
    if (cfg[r] && typeof cfg[r] === "object" && !Array.isArray(cfg[r])) roleKeys.push(r);
  });
  var roles = [];
  roleKeys.forEach(function (r) {
    assignRole(cfg, r, target);
    roles.push(r);
  });
  atomicWriteJson(setPath(), cfg);

  return {
    provider: target.provider,
    model: target.model,
    baseUrl: target.baseUrl,
    key: maskKey(target.apiKey),
    keyGroup: target.keyGroup,
    keyPresent: target.keyPresent,
    roles: roles,
    force: !!opts.force,
  };
}

module.exports = {
  ROLE_KEYS: ROLE_KEYS,
  listProviders: listProviders,
  resolveTarget: resolveTarget,
  switchTo: switchTo,
  maskKey: maskKey,
  settingsPath: settingsPath,
  setPath: setPath,
};
