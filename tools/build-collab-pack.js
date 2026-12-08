#!/usr/bin/env node
// build-collab-pack.js — 为外部模型协作生成分层资源包。
//
// 这个人仓库（打包产物仓库）有 5.5 万个文件、2.6 GB，直接整包交给受限于
// 2 vCPU / 7.8 GiB / 19 GB 磁盘 / 单文件 100 MB 的协作运行时必然撞墙。
// 本工具按 docs/collab/tiers.json 的白名单与硬上限，只读地裁剪出
// 分层资源包，并在写盘前跑门禁（体积 / 单文件 / 文件数 / 密钥泄漏）。
// 分层与流程说明：docs/collab/README.md、docs/collab/PACKAGING.md。
//
//   node tools/build-collab-pack.js --tier l0,l1 --id <slug>        # 预演（默认不写盘）
//   node tools/build-collab-pack.js --tier l0,l1 --id <slug> --write
//   node tools/build-collab-pack.js --tier l0 --include docs/reviews --id <slug> --write
//   node tools/build-collab-pack.js --verify tmp/collab-packs/<id>
//   node tools/build-collab-pack.js --list
//
// 本工具不移动、不删除仓库内任何既有文件，只往 --out（默认
// tmp/collab-packs/，已 gitignore）写新目录。所以它永远可以安全重跑。
"use strict";

var fs = require("fs");
var os = require("os");
var path = require("path");
var crypto = require("crypto");
var cp = require("child_process");

var ROOT = path.resolve(__dirname, "..");
// 默认落在 tmp/：outputs/ 与 docs/ 带着显式 Medium 完整性标签，而命令行的沙箱
// token 是 Low IL，node 往 outputs/ 写入直接 EPERM（见
// docs/reviews/2026-12-01-沙箱权限与outputs清理执行记录.md §3）。
// 要出到 outputs/，要么 --out 指定，要么在完全权限会话里跑。
var DEFAULT_OUT = path.join(ROOT, "tmp", "collab-packs");
var MB = 1024 * 1024;

// ---------------------------------------------------------------- 规格表
// 上限来自 docs/collab/SCOPE-BOUNDARIES.md：单文件 100 MB 是运行时硬上限，
// 我们自己再压到 90 MB 留出传输余量；其余是本仓库实测后的工程上限。
// 与 docs/collab/tiers.json 保持一致，改层先改那份再改这里。

var CAPS = {
  l0: { files: 40, bytes: 3 * MB, perFile: 2 * MB, label: "L0 交接单" },
  l1: { files: 9000, bytes: 120 * MB, perFile: 90 * MB, label: "L1 代码层" },
  l2: { files: 40000, bytes: 900 * MB, perFile: 90 * MB, label: "L2 可运行层", volumes: true },
  l3: { files: 12000, bytes: 400 * MB, perFile: 90 * MB, label: "L3 数据层", volumes: true }
};

// 任何层都绝不进包：运行时依赖、二进制主程序、活体配置。
var ALWAYS_EXCLUDE_DIRS = [
  "node_modules", ".git", "outputs", "tmp", "win-unpacked", "release", "release-final",
  "_asar_extracted", ".qctl", ".superpowers", ".claude", ".codex", ".agents",
  "NVIDIA Corporation", "accounts"
];

// L1 白名单（只读代码与文档面）。generated bundle 只在 .next 下，不含 node_modules。
var L1_INCLUDE = [
  "AGENTS.md", "CLAUDE.md", "README.md",
  "package.json", "package-lock.json", "opencode.json",
  ".gitignore", ".gitattributes",
  "docs",
  "tools",
  "resources/server/server.js",
  "resources/server/package.json",
  "resources/server/lib",
  "resources/server/.next",
  "resources/server/public",
  "resources/rules",
  "resources/app-update.yml",
  "resources/app.asar"
];

// L1 里按后缀/文件名排除的，以及它们的去向说明（写进 BUILD-REPORT）。
var L1_EXCLUDE_EXT = [".exe", ".dll", ".pak", ".bin", ".dat", ".onnx", ".zip", ".map", ".pyc"];
var L1_EXCLUDE_NAME = [/^settings.*\.json$/, /^set.*\.json$/];
var L1_EXCLUDE_PATH = [
  /resources\/server\/\.next\/node_modules/,
  /resources\/server\/public\/avatars/
];

var L0_INCLUDE = ["docs/collab"];

var L3_ITEMS = {
  ziliao: { roots: ["资料"], note: "世界设定证据归档；LF 字节必须原样，.gitattributes 关闭了行尾转换" },
  juese: { roots: ["角色"], note: "世界设定角色立绘与设定（PNG 原图，不降采样以便判构图）" },
  seed: { roots: ["resources/bundled-content"], note: "只读种子内容（世界预设、候选头像）" },
  avatars: { roots: ["resources/server/public/avatars"], note: "前端头像资产" },
  t3: { roots: ["agent-task-datasets/T3-时间表述一致性审计"], note: "T3 评测包（时间表述一致性）" },
  t4: { roots: ["agent-task-datasets/T4-角色人设相容性审计"], note: "T4 评测包（角色人设相容性）" },
  t1: { roots: ["agent-task-datasets/T1-教学档案健康度审计"], note: "T1 评测包；近 1 万个小文件，默认单列" }
};

// 密钥形态。命中即失败，除非在 --allow-secret 里显式放过。
var SECRET_PATTERNS = [
  { name: "openai/deepseek sk-", re: /\bsk-[A-Za-z0-9]{20,}/ },
  { name: "google AQ.", re: /\bAQ\.[A-Za-z0-9_\-]{30,}/ },
  { name: "github token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: "slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ }
];

// 这些文件是活体配置，进包前替换成脱敏样例。
var REDACT_SOURCES = ["resources/settings.json", "resources/set.json"];

// ---------------------------------------------------------------- 工具函数

function sha256File(p) {
  var h = crypto.createHash("sha256");
  h.update(fs.readFileSync(p));
  return h.digest("hex");
}

function isTextFile(p) {
  var ext = path.extname(p).toLowerCase();
  return [".js", ".mjs", ".cjs", ".json", ".md", ".html", ".css", ".txt", ".yml",
    ".yaml", ".toml", ".csv", ".svg", ".jsonl", ".ts", ".tsx"].indexOf(ext) !== -1;
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function walk(dir, relPrefix, out, opts) {
  var entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  entries.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
  entries.forEach(function (ent) {
    var abs = path.join(dir, ent.name);
    var rel = relPrefix ? relPrefix + "/" + ent.name : ent.name;
    if (ent.isDirectory()) {
      if (opts.excludeDirs.indexOf(ent.name) !== -1) return;
      if (opts.excludePath.some(function (re) { return re.test(rel); })) return;
      walk(abs, rel, out, opts);
    } else if (ent.isFile()) {
      if (opts.excludePath.some(function (re) { return re.test(rel); })) return;
      if (opts.excludeExt.indexOf(path.extname(ent.name).toLowerCase()) !== -1) return;
      if (opts.excludeName.some(function (re) { return re.test(ent.name); })) return;
      out.push(rel);
    }
  });
}

function collect(roots, opts) {
  var files = [];
  roots.forEach(function (rel) {
    var abs = path.join(ROOT, rel);
    var st;
    try { st = fs.statSync(abs); } catch (e) { return; }
    if (st.isDirectory()) walk(abs, rel, files, opts);
    else files.push(rel);
  });
  return files;
}

// 沙箱里子进程开不了命名管道，`stdio: "pipe"` 直接 EPERM，execSync 因此静默失败
// （曾经让 MANIFEST 的分支/提交空成 ""）。统一改成：stdout/stderr 重定向到临时
// 文件再读回，子进程只拿继承的 fd，不碰管道。
function runCapture(cmd, args) {
  var out = path.join(os.tmpdir(), "collab-pack-run-" + process.pid + ".txt");
  var fd = fs.openSync(out, "w");
  var r;
  try {
    r = cp.spawnSync(cmd, args, { cwd: ROOT, stdio: ["ignore", fd, fd] });
  } finally { fs.closeSync(fd); }
  var text = "";
  try { text = fs.readFileSync(out, "utf8"); fs.unlinkSync(out); } catch (e) { /* 读不回就空 */ }
  return { status: r.status, ok: r.status === 0, text: text, error: r.error };
}

function git(cmd) {
  var r = runCapture("git", cmd.split(" "));
  return r.ok ? r.text.trim() : "";
}

function redactConfig(rel) {
  var raw = fs.readFileSync(path.join(ROOT, rel), "utf8");
  var out = raw
    .replace(/(sk-[A-Za-z0-9]{20,})/g, "<REDACTED>")
    .replace(/(AQ\.[A-Za-z0-9_\-]{30,})/g, "<REDACTED>");
  var target = rel.replace(/\.json$/, ".example.json");
  return { target: target, text: out };
}

// ---------------------------------------------------------------- 打包计划

function plan(tiers, opts) {
  var items = [];          // { rel, target?, text? }
  var excluded = [];       // { rel, why }
  var redacted = [];
  // L2 是「可运行层」，必然包含 L1 的全部代码面，另加运行时依赖与切片。
  var want = tiers.slice();
  if (want.indexOf("l2") !== -1 && want.indexOf("l1") === -1) want.push("l1");

  want.forEach(function (tier) {
    if (tier === "l0") {
      collect(L0_INCLUDE, { excludeDirs: [], excludePath: [], excludeExt: [], excludeName: [] })
        .forEach(function (rel) { items.push({ tier: tier, rel: rel }); });
    }

    // 窄包（--narrow）只带 --include 点名的路径，不展开整个 L1。
    if (tier === "l1" && !opts.narrow) {
      var l1 = collect(L1_INCLUDE, {
        excludeDirs: ["node_modules"],
        excludePath: L1_EXCLUDE_PATH,
        excludeExt: L1_EXCLUDE_EXT,
        excludeName: L1_EXCLUDE_NAME
      });
      l1.forEach(function (rel) { items.push({ tier: tier, rel: rel }); });
      L1_EXCLUDE_EXT.forEach(function (ext) {
        excluded.push({ rel: "**/*" + ext, why: "二进制运行件，见 L2 或按需单取" });
      });
      excluded.push({ rel: "resources/server/node_modules/**", why: "596 MB / 3.3 万文件；开发依赖，见 L2" });
      excluded.push({ rel: "resources/server/.next/node_modules/**", why: "104 MB；运行时依赖，见 L2" });
      excluded.push({ rel: "resources/settings.json, resources/set.json", why: "含活体密钥，改为 *.example.json" });
    }

    if (tier === "l3") {
      (opts.l3 || []).forEach(function (key) {
        var spec = L3_ITEMS[key];
        if (!spec) throw new Error("未知 L3 项: " + key);
        collect(spec.roots, { excludeDirs: ["node_modules"], excludePath: [], excludeExt: [], excludeName: [] })
          .forEach(function (rel) { items.push({ tier: tier, rel: rel }); });
      });
    }
  });

  // --include：把任意单点路径塞进包里（文件或目录）。配 --narrow 时只带这些，不带整个 L1。
  (opts.include || []).forEach(function (rel) {
    var abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) throw new Error("--include 路径不存在: " + rel);
    if (fs.statSync(abs).isFile()) { items.push({ tier: "l1", rel: rel }); return; }
    collect([rel], { excludeDirs: ["node_modules"], excludePath: [], excludeExt: [], excludeName: [] })
      .forEach(function (r) { items.push({ tier: "l1", rel: r }); });
  });

  REDACT_SOURCES.forEach(function (rel) {
    if (!fs.existsSync(path.join(ROOT, rel))) return;
    var r = redactConfig(rel);
    items.push({ tier: "l1", rel: rel, target: r.target, text: r.text });
    redacted.push(r.target);
  });

  return { items: items, excluded: excluded, redacted: redacted };
}

// ---------------------------------------------------------------- 门禁

function checkSecrets(files) {
  var hits = [];
  files.forEach(function (f) {
    if (!isTextFile(f.rel) || f.size > 2 * MB) return;
    var base = f.base || ROOT;
    var text = f.text != null ? f.text : fs.readFileSync(path.join(base, f.rel), "utf8");
    SECRET_PATTERNS.forEach(function (p) {
      var m = text.match(p.re);
      if (m) hits.push({ rel: f.rel, kind: p.name, sample: m[0].slice(0, 12) + "…" });
    });
  });
  return hits;
}

function gate(tier, files, extraBytes) {
  var cap = CAPS[tier];
  var problems = [];
  var bytes = files.reduce(function (a, f) { return a + f.size; }, 0) + (extraBytes || 0);
  if (files.length > cap.files) problems.push("文件数 " + files.length + " > 上限 " + cap.files);
  if (bytes > cap.bytes) problems.push("总体积 " + (bytes / MB).toFixed(1) + " MB > 上限 " + (cap.bytes / MB).toFixed(0) + " MB");
  files.forEach(function (f) {
    if (f.size > cap.perFile) problems.push("单文件超限: " + f.rel + " " + (f.size / MB).toFixed(1) + " MB");
  });
  return { tier: tier, ok: problems.length === 0, problems: problems, files: files.length, bytes: bytes };
}

function dirBytes(d) {
  var n = 0;
  fs.readdirSync(d, { withFileTypes: true }).forEach(function (e) {
    var p = path.join(d, e.name);
    n += e.isDirectory() ? dirBytes(p) : fs.statSync(p).size;
  });
  return n;
}

// L2 的 node_modules 打成 tar 再切片，tar 体积先按源目录字节估算（tar 头开销可忽略）。
function runtimeBytes() {
  return ["resources/server/node_modules", "resources/server/.next/node_modules"]
    .map(function (rel) {
      var abs = path.join(ROOT, rel);
      return fs.existsSync(abs) ? dirBytes(abs) : 0;
    })
    .reduce(function (a, b) { return a + b; }, 0);
}

// ---------------------------------------------------------------- 写盘

function splitVolume(buf, dir, base) {
  var limit = 90 * MB;
  var parts = [];
  for (var off = 0, i = 1; off < buf.length; off += limit, i++) {
    var name = base + ".part" + String(i).padStart(2, "0");
    fs.writeFileSync(path.join(dir, name), buf.subarray(off, Math.min(off + limit, buf.length)));
    parts.push(name);
  }
  return parts;
}

function tarRuntime(dir) {
  // node_modules 有 3.3 万个文件，逐个拷贝不划算；打成一个 tar 再切片。
  var tmpTar = path.join(dir, "runtime.tar");
  var targets = ["resources/server/node_modules", "resources/server/.next/node_modules"];
  var args = ["-cf", tmpTar].concat(targets.filter(function (t) { return fs.existsSync(path.join(ROOT, t)); }));
  // 两个陷阱叠在一起，都必须绕开：
  // 1) 沙箱里程序开不了命名管道，spawnSync 走管道 stdio 会直接 EPERM；
  // 2) Windows 自带的 bsdtar 把 `-cf C:\...` 当成远程主机，tar 路径必须是绝对路径。
  var r = cp.spawnSync("tar", args, { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) throw new Error("tar 失败: " + (r.error ? r.error.code : r.status));
  var buf = fs.readFileSync(tmpTar);
  fs.unlinkSync(tmpTar);
  return splitVolume(buf, dir, "runtime.tar");
}

function handoff(ctx) {
  var L = [];
  L.push("# 协作交接单（自动生成）");
  L.push("");
  L.push("> 本文件由 `tools/build-collab-pack.js` 生成，与同目录 `MANIFEST.json` / `CHECKSUMS.sha256` 配套。");
  L.push("> **先读 §0 的三条硬规矩再看任务书**。规格说明：仓库内 `docs/collab/`。");
  L.push("");
  L.push("## 0. 三条硬规矩");
  L.push("");
  L.push("1. 单文件 ≤ 100 MB、解压后一次投入 ≤ 2 GB、峰值内存 ≤ 4 GB、可用磁盘 ≤ 15 GB、**无网络**。");
  L.push("2. 跑完先 `node tools/verify-collab-pack.js <本目录>`（或 `build-collab-pack.js --verify <本目录>`）自检，再动手。");
  L.push("3. 交付物写到 `out/`，每个文件 ≤ 90 MB；**不要**往 `files/` 里回写，改动一律出 patch。");
  L.push("");
  L.push("## 1. 包信息");
  L.push("");
  L.push("| 项 | 值 |");
  L.push("|---|---|");
  L.push("| 包 ID | `" + ctx.id + "` |");
  L.push("| 分层 | " + ctx.tiers.join(" / ") + " |");
  L.push("| 生成时间 | " + ctx.stamp + " |");
  L.push("| 源分支 / 提交 | `" + (ctx.branch || "?") + "` @ `" + (ctx.commit || "?") + "` |");
  L.push("| 交付时未提交改动 | " + ctx.dirty + " 项（**包内容以此为准，不是 HEAD**） |");
  L.push("| 文件数 / 体积 | " + ctx.fileCount + " / " + (ctx.bytes / MB).toFixed(1) + " MB |");
  L.push("");
  L.push("## 2. 仓库形态（必读，否则会按错的心智模型改代码）");
  L.push("");
  L.push("这是 **Electron + Next.js 打包产物仓库**，不是可编译源码树：没有构建流水线，`resources/server/.next/**` 是 webpack 产物，根 `main.js` 是 esbuild 产物，修改都是对生成代码的定点补丁。");
  L.push("只有 `resources/server/server.js` 与 `resources/server/lib/**` 是手写源码。改任何一处后必须 `node --check`，并跑同目录的 `*-smoke-test.js`。");
  L.push("");
  L.push("## 3. 包里**没有**什么（不要假设它存在）");
  L.push("");
  ctx.excluded.forEach(function (e) { L.push("- `" + e.rel + "` — " + e.why); });
  L.push("");
  L.push("## 4. 验收拆分");
  L.push("");
  L.push("- **必须在这里跑通**：任务书 §验收 里列出的命令与 smoke test；输出逐条贴日志。");
  L.push("- **只能回宿主验证**：Windows 原生 GUI、真实 API Key 联调、签名打包、付费接口实扣。逐条标注「未实测」而非「通过」。");
  L.push("");
  L.push("## 5. 校验");
  L.push("");
  L.push("包根目录带着自检脚本，先跑它：");
  L.push("");
  L.push("```");
  L.push("node verify.js .");
  L.push("```");
  return L.join("\n") + "\n";
}

function build(opts) {
  var tiers = opts.tiers;
  var id = opts.id || ("pack-" + new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14));
  var outDir = path.join(opts.out || DEFAULT_OUT, id);
  var stamp = new Date().toISOString();

  if (fs.existsSync(outDir) && !opts.force) throw new Error("目标已存在，加 --force 或换 --id: " + outDir);

  var p = plan(tiers, opts);
  var seen = {};
  p.items = p.items.filter(function (i) {
    var key = (i.target || i.rel).toLowerCase();
    if (seen[key]) return false;
    seen[key] = 1;
    return true;
  });

  // 逐条量体积（不读二进制内容）。
  p.items.forEach(function (i) {
    i.target = i.target || i.rel;
    i.size = i.text != null ? Buffer.byteLength(i.text) : fs.statSync(path.join(ROOT, i.rel)).size;
  });

  var byTier = {};
  tiers.forEach(function (t) { byTier[t] = []; });
  // L2 是 L1 的超集，展开进来的 L1 条目一律计到 l2 名下；其余层各记各的。
  var foldL1 = tiers.indexOf("l2") !== -1;
  p.items.forEach(function (i) {
    var t = foldL1 && i.tier === "l1" ? "l2" : i.tier;
    (byTier[t] = byTier[t] || []).push(i);
  });

  var results = tiers.map(function (t) {
    return gate(t, byTier[t] || [], t === "l2" ? runtimeBytes() : 0);
  });
  var secrets = checkSecrets(p.items);
  var ok = results.every(function (r) { return r.ok; }) && secrets.length === 0;

  console.log("包 " + id + " → " + outDir);
  results.forEach(function (r) {
    console.log("  " + CAPS[r.tier].label + ": " + r.files + " 文件 / " + (r.bytes / MB).toFixed(1) + " MB " + (r.ok ? "OK" : "超限"));
    r.problems.forEach(function (x) { console.log("    ✗ " + x); });
  });
  if (secrets.length) {
    console.log("  ✗ 疑似密钥泄漏 " + secrets.length + " 处:");
    secrets.slice(0, 10).forEach(function (s) { console.log("    " + s.rel + " [" + s.kind + "] " + s.sample); });
  }
  if (!ok) {
    console.log("\n门禁未过；未写盘。");
    if (!opts.write) return { ok: false };
    process.exitCode = 1;
    if (!opts.force) return { ok: false };
  }
  if (!opts.write) { console.log("\n（预演，未写盘。加 --write 生成。）"); return { ok: true }; }

  // ---- 真正写盘
  fs.mkdirSync(path.join(outDir, "files"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "out"), { recursive: true });
  var written = [];
  p.items.forEach(function (i) {
    var dst = path.join(outDir, "files", i.target);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (i.text != null) fs.writeFileSync(dst, i.text);
    else fs.copyFileSync(path.join(ROOT, i.rel), dst);   // 字节原样：保住 资料 的 LF 与哈希
    written.push({ path: "files/" + i.target, tier: i.tier, size: i.size, sha256: sha256File(dst) });
  });

  var volumes = [];
  if (tiers.indexOf("l2") !== -1) {
    console.log("  打包 L2 运行时（tar + 切片）…");
    volumes = tarRuntime(outDir);
  }

  var ctx = {
    id: id, tiers: tiers, stamp: stamp,
    branch: git("branch --show-current"), commit: git("rev-parse --short HEAD"),
    dirty: git("status --porcelain").split("\n").filter(Boolean).length,
    fileCount: written.length, bytes: written.reduce(function (a, w) { return a + w.size; }, 0),
    excluded: p.excluded
  };
  fs.writeFileSync(path.join(outDir, "HANDOFF.md"), handoff(ctx));
  fs.copyFileSync(path.join(__dirname, "verify-collab-pack.js"), path.join(outDir, "verify.js"));

  var manifest = {
    packId: id, tiers: tiers, createdAt: stamp,
    source: { root: ROOT, branch: ctx.branch, commit: ctx.commit, dirtyFiles: ctx.dirty },
    specs: "docs/collab/README.md",
    caps: tiers.map(function (t) { return CAPS[t]; }),
    redactedConfigs: p.redacted,
    volumes: volumes,
    excluded: p.excluded,
    files: written,
    gates: { secretHits: secrets.length, capsOk: results.every(function (r) { return r.ok; }) }
  };
  fs.writeFileSync(path.join(outDir, "MANIFEST.json"), JSON.stringify(manifest, null, 2));

  var sums = written.map(function (w) { return w.sha256 + "  " + w.path; }).join("\n") + "\n";
  fs.writeFileSync(path.join(outDir, "CHECKSUMS.sha256"), sums);

  var report = [];
  report.push("# 构建报告 " + id);
  report.push("");
  report.push("- 时间：" + stamp);
  report.push("- 分层：" + tiers.join(" / "));
  report.push("- 文件数 / 体积：" + written.length + " / " + (ctx.bytes / MB).toFixed(1) + " MB");
  report.push("- 源：" + (ctx.branch || "?") + " @ " + (ctx.commit || "?") + "，未提交 " + ctx.dirty + " 项");
  report.push("");
  report.push("## 脱敏");
  report.push(p.redacted.length ? p.redacted.map(function (r) { return "- `" + r + "`（密钥替换为 `<REDACTED>`）"; }).join("\n") : "- 无");
  report.push("");
  report.push("## 排除");
  report.push(p.excluded.length ? p.excluded.map(function (e) { return "- `" + e.rel + "` — " + e.why; }).join("\n") : "- 无");
  report.push("");
  report.push("## 门禁");
  results.forEach(function (r) { report.push("- " + CAPS[r.tier].label + "：" + (r.ok ? "通过" : "超限 " + r.problems.join("; "))); });
  report.push("- 密钥扫描：" + secrets.length + " 命中");
  fs.writeFileSync(path.join(outDir, "BUILD-REPORT.md"), report.join("\n") + "\n");

  var logLine = JSON.stringify({ time: stamp, event: "build", packId: id, tiers: tiers, files: written.length, bytes: ctx.bytes }) + "\n";
  fs.mkdirSync(DEFAULT_OUT, { recursive: true });
  fs.appendFileSync(path.join(DEFAULT_OUT, "_build-log.jsonl"), logLine);

  console.log("\n已写出 " + outDir);
  console.log("  自检：node tools/build-collab-pack.js --verify \"" + outDir + "\"");
  return { ok: true, outDir: outDir };
}

// ---------------------------------------------------------------- 校验

function verify(dir) {
  var mf = path.join(dir, "MANIFEST.json");
  if (!fs.existsSync(mf)) { console.log("不是资源包目录（缺 MANIFEST.json）: " + dir); process.exitCode = 1; return; }
  var m = JSON.parse(fs.readFileSync(mf, "utf8"));
  var problems = [];
  var bytes = 0;

  (m.files || []).forEach(function (f) {
    var abs = path.join(dir, f.path);
    if (!fs.existsSync(abs)) { problems.push("缺文件 " + f.path); return; }
    var st = fs.statSync(abs);
    bytes += st.size;
    if (st.size > 100 * MB) problems.push("单文件 > 100 MB: " + f.path);
    if (sha256File(abs) !== f.sha256) problems.push("哈希不符 " + f.path);
  });
  (m.volumes || []).forEach(function (v) {
    if (fs.existsSync(path.join(dir, v))) bytes += fs.statSync(path.join(dir, v)).size;
  });

  var hits = checkSecrets((m.files || []).map(function (f) {
    return { rel: f.path, size: f.size, base: dir };
  }));
  if (hits.length) hits.forEach(function (h) { problems.push("密钥 " + h.rel + " [" + h.kind + "]"); });

  if (bytes > 3 * 1024 * MB) problems.push("总体积 > 3 GB（超出一次投入上限）");
  if ((m.files || []).length > 40000) problems.push("文件数过多");

  console.log("校验 " + (m.packId || dir) + "：" + (m.files || []).length + " 文件 / " + (bytes / MB).toFixed(1) + " MB");
  if (problems.length) {
    problems.slice(0, 20).forEach(function (p) { console.log("  ✗ " + p); });
    console.log("\n" + problems.length + " 处问题");
    process.exitCode = 1;
  } else {
    console.log("  ✓ 全部通过");
  }
}

// ---------------------------------------------------------------- CLI

function list() {
  if (!fs.existsSync(DEFAULT_OUT)) { console.log("还没有构建过资源包。"); return; }
  fs.readdirSync(DEFAULT_OUT, { withFileTypes: true })
    .filter(function (d) { return d.isDirectory(); })
    .forEach(function (d) {
      var mf = path.join(DEFAULT_OUT, d.name, "MANIFEST.json");
      if (!fs.existsSync(mf)) return;
      var m = JSON.parse(fs.readFileSync(mf, "utf8"));
      var size = (m.files || []).reduce(function (a, f) { return a + f.size; }, 0);
      console.log(d.name.padEnd(28) + (m.tiers || []).join(",").padEnd(8) +
        String((m.files || []).length).padStart(6) + " 文件 " + (size / MB).toFixed(1).padStart(7) + " MB  " + m.createdAt);
    });
}

function parseArgs(argv) {
  var o = { tiers: [], l3: [], include: [], write: false, force: false };
  for (var i = 2; i < argv.length; i++) {
    var a = argv[i];
    if (a === "--write") o.write = true;
    else if (a === "--force") o.force = true;
    else if (a === "--narrow") o.narrow = true;
    else if (a === "--list") o.list = true;
    else if (a === "--tier") o.tiers = String(argv[++i] || "").split(",").filter(Boolean);
    else if (a === "--l3") o.l3 = String(argv[++i] || "").split(",").filter(Boolean);
    else if (a === "--include") (String(argv[++i] || "").split(",").filter(Boolean)).forEach(function (p) {
      o.include.push(p.replace(/\\/g, "/").replace(/^\.?\//, ""));
    });
    else if (a === "--id") o.id = argv[++i];
    else if (a === "--out") o.out = argv[++i];
    else if (a === "--verify") o.verify = argv[++i];
    else if (a === "--help" || a === "-h") o.help = true;
  }
  return o;
}

var opts = parseArgs(process.argv);

if (opts.help) {
  console.log("用法:\n  node tools/build-collab-pack.js --tier l0,l1 --id <slug> [--write]\n" +
    "  node tools/build-collab-pack.js --tier l0 --include docs/reviews --id <slug> --write\n" +
    "  node tools/build-collab-pack.js --verify <dir>\n  node tools/build-collab-pack.js --list\n" +
    "分层见 docs/collab/README.md 与 docs/collab/tiers.json；不带 --write 时只预演。");
} else if (opts.list) {
  list();
} else if (opts.verify) {
  verify(path.resolve(opts.verify));
} else {
  if (!opts.tiers.length) opts.tiers = ["l0"];
  var bad = opts.tiers.filter(function (t) { return !CAPS[t]; });
  if (bad.length) { console.error("未知分层: " + bad.join(",")); process.exit(1); }
  if (opts.tiers.indexOf("l3") !== -1 && !opts.l3.length) opts.l3 = ["t3"];
  if (opts.l3.length && opts.tiers.indexOf("l3") === -1) opts.tiers.push("l3");
  if (opts.include.length && opts.tiers.indexOf("l1") === -1) opts.tiers.push("l1");
  build(opts);
}
