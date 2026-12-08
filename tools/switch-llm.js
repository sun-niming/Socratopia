#!/usr/bin/env node
// switch-llm.js — switch Socratopia's teaching models between the providers in
// resources/settings.json, e.g.
//
//   node tools/switch-llm.js deepseek
//   node tools/switch-llm.js gemini
//   node tools/switch-llm.js --list
//
// It rewrites resources/set.json only. A running Socratopia reloads it within
// about a second (resources/server/lib/config-watch.js), so no restart and no
// file copying is involved. The compiled bundles are never touched.
"use strict";

var path = require("path");

var root = path.resolve(__dirname, "..");
// Same convention as server.js: config files live one level above CONTENT_ROOT.
process.env.CONTENT_ROOT = process.env.CONTENT_ROOT || path.join(root, "resources", "bundled-content");

var lib = require(path.join(root, "resources", "server", "lib", "provider-switch.js"));

var argv = process.argv.slice(2);
var force = argv.indexOf("--force") >= 0;
var wantList = argv.indexOf("--list") >= 0 || argv.indexOf("-l") >= 0;
var name = argv.filter(function (a) { return a !== "--force" && a !== "--list" && a !== "-l"; })[0];

function printList() {
  var providers;
  try {
    providers = lib.listProviders(JSON.parse(require("fs").readFileSync(lib.settingsPath(), "utf-8")));
  } catch (e) {
    console.error("读取 settings.json 失败: " + (e && e.message));
    process.exitCode = 1;
    return;
  }
  console.log("可用供应商（resources/settings.json）:");
  providers.forEach(function (p) {
    console.log("  " + p.name.padEnd(8) + p.baseUrl);
    console.log("  " + "".padEnd(8) + "models: " + p.models.join(", ") +
      "    key: " + (p.keyPresent ? "已配置" : "未配置"));
  });
  console.log("  hybrid  weak(课堂主对话)=Gemini, strong/kb/premium(提炼/总结)=DeepSeek");
  console.log("");
  console.log("切换: node tools/switch-llm.js <供应商|模型名|hybrid>");
}

if (wantList || !name) {
  printList();
  if (!name && !wantList) process.exitCode = 2;
} else {
  try {
    var r = lib.switchTo(name, { force: force });
    if (r.provider === "hybrid") {
      console.log("已切换为混合省钱模式 (hybrid):");
      console.log("  课堂主对话 (weak)              : " + r.chatTarget.provider + " · " + r.chatTarget.model + " (" + r.chatTarget.key + ")");
      console.log("  后台提炼/总结 (strong/kb/premium): " + r.bgTarget.provider + " · " + r.bgTarget.model + " (" + r.bgTarget.key + ")");
    } else {
      console.log("已切换教学模型 -> " + r.provider + " · " + r.model);
      console.log("  endpoint : " + r.baseUrl + "/chat/completions");
      console.log("  key      : " + r.key + (r.keyPresent ? "" : "   <-- 占位符！请先改 resources/settings.json 的 apiKeys." + r.keyGroup));
      console.log("  roles    : " + r.roles.join(", "));
    }
    console.log("");
    console.log("正在运行的 Socratopia 约 1 秒后自动重载 set.json；没生效就重启一次应用（首次加载 config-watch）。");
  } catch (e) {
    console.error("切换失败: " + (e && e.message));
    process.exitCode = 1;
  }
}
