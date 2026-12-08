#!/usr/bin/env node
// verify-collab-pack.js — 协作端的包自检（零依赖，可脱离仓库单独运行）。
//
//   node verify.js <包目录>
//
// 校验：文件齐、哈希对、单文件 ≤ 100 MB、总体积 ≤ 3 GB、没有明文密钥。
// 由 tools/build-collab-pack.js 复制进每个包的根目录。退出码 1 = 不能开工。
"use strict";

var fs = require("fs");
var path = require("path");
var crypto = require("crypto");

var MB = 1024 * 1024;
var PATTERNS = [
  ["openai/deepseek sk-", /\bsk-[A-Za-z0-9]{20,}/],
  ["google AQ.", /\bAQ\.[A-Za-z0-9_\-]{30,}/],
  ["github token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/]
];
var TEXT_EXT = [".js", ".mjs", ".cjs", ".json", ".md", ".html", ".css", ".txt", ".yml",
  ".yaml", ".toml", ".csv", ".svg", ".jsonl", ".ts", ".tsx"];

var dir = path.resolve(process.argv[2] || ".");
var manifest = path.join(dir, "MANIFEST.json");
if (!fs.existsSync(manifest)) {
  console.error("不是资源包目录（缺 MANIFEST.json）: " + dir);
  process.exit(1);
}

var m = JSON.parse(fs.readFileSync(manifest, "utf8"));
var problems = [];
var bytes = 0;

(m.files || []).forEach(function (f) {
  var abs = path.join(dir, f.path);
  if (!fs.existsSync(abs)) { problems.push("缺文件 " + f.path); return; }
  var st = fs.statSync(abs);
  bytes += st.size;
  if (st.size > 100 * MB) problems.push("单文件 > 100 MB: " + f.path);
  var h = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
  if (h !== f.sha256) problems.push("哈希不符 " + f.path);

  if (TEXT_EXT.indexOf(path.extname(abs).toLowerCase()) !== -1 && st.size <= 2 * MB) {
    var text = fs.readFileSync(abs, "utf8");
    PATTERNS.forEach(function (p) {
      if (p[1].test(text)) problems.push("疑似密钥 " + f.path + " [" + p[0] + "]");
    });
  }
});

(m.volumes || []).forEach(function (v) {
  var abs = path.join(dir, v);
  if (!fs.existsSync(abs)) problems.push("缺运行时切片 " + v);
  else bytes += fs.statSync(abs).size;
});

if (bytes > 3 * 1024 * MB) problems.push("总体积 " + (bytes / MB).toFixed(0) + " MB > 3 GB");

console.log("包 " + (m.packId || "?") + "：" + (m.files || []).length + " 文件 / " + (bytes / MB).toFixed(1) + " MB");
if (problems.length) {
  problems.slice(0, 25).forEach(function (p) { console.log("  ✗ " + p); });
  console.log("\n" + problems.length + " 处问题，先修再开工。");
  process.exit(1);
}
console.log("  ✓ 全部通过，可以开工。");
