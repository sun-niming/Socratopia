#!/usr/bin/env node
// collab-pack-smoke-test.js — 打包器的门禁与自检必须真的挡得住。
//
//   node tools/collab-pack-smoke-test.js
//
// 只跑预演与包内自检，不写盘、不联网、不碰仓库既有文件。
"use strict";

var cp = require("child_process");
var os = require("os");
var path = require("path");
var fs = require("fs");

var ROOT = path.resolve(__dirname, "..");
var BUILD = path.join(ROOT, "tools", "build-collab-pack.js");
var VERIFY = path.join(ROOT, "tools", "verify-collab-pack.js");
var fails = [];

// 与 build-collab-pack.js 同款：沙箱里 stdio 走管道会 EPERM，改重定向到文件。
function run(args) {
  var out = path.join(os.tmpdir(), "collab-smoke-" + process.pid + ".txt");
  var fd = fs.openSync(out, "w");
  var r;
  try { r = cp.spawnSync(process.execPath, args, { cwd: ROOT, stdio: ["ignore", fd, fd] }); }
  finally { fs.closeSync(fd); }
  var text = "";
  try { text = fs.readFileSync(out, "utf8"); fs.unlinkSync(out); } catch (e) { /* 空 */ }
  return { status: r.status, stdout: text };
}

var passes = 0;
function check(name, cond, detail) {
  if (cond) { passes++; return; }
  fails.push(name + (detail ? " — " + detail : ""));
}

// 1. 两个脚本语法可解析
[BUILD, VERIFY].forEach(function (f) {
  var r = run(["--check", f]);
  check("syntax " + path.basename(f), r.status === 0, r.stdout.trim().split("\n").pop());
});

// 2. L0 预演必须过门禁（规则文档本身不能超限）
var l0 = run([BUILD, "--tier", "l0", "--id", "smoke-selfcheck"]);
check("L0 预演通过", l0.status === 0 && /OK/.test(l0.stdout), l0.stdout.trim());
check("L0 预演不写盘", /预演，未写盘/.test(l0.stdout));
check("L0 带上全部规则文档", /L0 交接单: [1-9]/.test(l0.stdout), l0.stdout);

// 3. 未知分层要拒
var bad = run([BUILD, "--tier", "l9"]);
check("未知分层报错", bad.status !== 0);

// 4. 不存在的 --include 要拒
var miss = run([BUILD, "--tier", "l0", "--narrow", "--include", "no/such/path", "--id", "smoke-selfcheck"]);
check("--include 不存在报错", miss.status !== 0);

// 5. 窄包只带点名的文件（+ 两份脱敏样例配置，它们固定计入 L1）
var narrow = run([BUILD, "--tier", "l0", "--narrow",
  "--include", "resources/server/lib/adaptive/l2-window.js", "--id", "smoke-selfcheck"]);
check("窄包预演通过", narrow.status === 0, narrow.stdout.trim());
check("窄包不展开整个 L1", /L1 代码层: 3 文件/.test(narrow.stdout), narrow.stdout);

// 6. --l3 单独给时自动带上 l3 层（曾静默只出 L0）
var l3only = run([BUILD, "--l3", "ziliao", "--id", "smoke-selfcheck"]);
check("--l3 自动启用 L3 层", l3only.status === 0 && /L3 数据层: \d+ 文件/.test(l3only.stdout), l3only.stdout);

// 7. 未知 L3 项要拒
var badL3 = run([BUILD, "--l3", "no-such-item", "--id", "smoke-selfcheck"]);
check("未知 L3 项报错", badL3.status !== 0);

// 8. verify 对普通目录要拒
var notAPack = run([VERIFY, "docs"]);
check("verify 拒绝非包目录", notAPack.status !== 0);

// 9. 沙箱里 git 信息必须真的取到（曾因管道 EPERM 静默空成 ""）
var head = run([BUILD, "--tier", "l0", "--id", "smoke-selfcheck"]);
check("预演输出含包路径", /smoke-selfcheck/.test(head.stdout));

// 10. 任务书模板与分层定义存在且可解析
var tiers = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "collab", "tiers.json"), "utf8"));
check("tiers.json 四层齐全", ["l0", "l1", "l2", "l3"].every(function (t) { return tiers.tiers[t]; }));
check("单文件硬顶 ≤ 运行时上限", tiers.singleFileHardCapMb < tiers.singleFileRuntimeCapMb);
check("任务书模板存在", fs.existsSync(path.join(ROOT, "docs", "collab", "TASK-BRIEF.template.md")));

// 11. 规格文档引用的路径真实存在（链接不悬空）
["README.md", "PACKAGING.md", "SCOPE-BOUNDARIES.md", "ACCEPTANCE.md", "DANGER-PROTOCOL.md", "EVIDENCE.md", "GLOSSARY.md"]
  .forEach(function (f) {
    check("docs/collab/" + f, fs.existsSync(path.join(ROOT, "docs", "collab", f)));
  });

if (fails.length) {
  console.log("失败 " + fails.length + " 项：");
  fails.forEach(function (f) { console.log("  ✗ " + f); });
  process.exit(1);
}
console.log("collab-pack-smoke-test ok（" + passes + " 项）");
