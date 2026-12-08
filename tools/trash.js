#!/usr/bin/env node
// trash.js — the recoverable delete for this workspace.
//
//   node tools/trash.js <path...>          move files/dirs into tmp/.trash/<batch>/
//   node tools/trash.js --list             list batches (id, age, items, size)
//   node tools/trash.js --restore [id]     put a batch back (default: latest)
//   node tools/trash.js --purge [id|--all] permanently erase a batch (needs --yes)
//
// Why not the Windows Recycle Bin: in this sandbox both SHFileOperation and
// Microsoft.VisualBasic's SendToRecycleBin fall through to a permanent delete —
// verified 2026-12-06, no $I/$R record appears on either volume — so a batch
// directory under the gitignored tmp/ is the only deletion that can be undone.
"use strict";

var fs = require("fs");
var path = require("path");

var ROOT = path.resolve(__dirname, "..");
var TRASH = path.join(ROOT, "tmp", ".trash");
var MANIFEST = "manifest.json";

function stamp() {
  var d = new Date();
  var p = function (n) { return String(n).padStart(2, "0"); };
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
    p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + "-" +
    Math.random().toString(16).slice(2, 6);
}

function bytesOf(p) {
  var st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.size;
  var total = 0;
  fs.readdirSync(p).forEach(function (name) {
    total += bytesOf(path.join(p, name));
  });
  return total;
}

function move(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if (e.code !== "EXDEV") throw e;
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

function batches() {
  if (!fs.existsSync(TRASH)) return [];
  return fs.readdirSync(TRASH, { withFileTypes: true })
    .filter(function (d) { return d.isDirectory(); })
    .map(function (d) {
      var dir = path.join(TRASH, d.name);
      var man = path.join(dir, MANIFEST);
      var data = fs.existsSync(man) ? JSON.parse(fs.readFileSync(man, "utf-8")) : { items: [] };
      return {
        id: d.name,
        dir: dir,
        at: data.at || fs.statSync(dir).mtime.toISOString(),
        items: data.items || []
      };
    })
    .sort(function (a, b) { return a.id < b.id ? 1 : -1; });
}

function latest() {
  var all = batches();
  if (!all.length) {
    console.error("trash is empty");
    process.exit(1);
  }
  return all[0];
}

function trash(paths) {
  var batchId = stamp();
  var dir = path.join(TRASH, batchId);
  var items = [];
  paths.forEach(function (arg) {
    var abs = path.resolve(arg);
    if (!fs.existsSync(abs)) {
      console.error("skip (missing): " + abs);
      return;
    }
    if (abs === TRASH || abs.indexOf(TRASH + path.sep) === 0) {
      console.error("skip (already in trash): " + abs);
      return;
    }
    var rel = path.relative(ROOT, abs);
    if (rel.indexOf("..") === 0 || path.isAbsolute(rel)) {
      console.error("skip (outside workspace): " + abs);
      return;
    }
    var dest = path.join(dir, rel);
    var type = fs.lstatSync(abs).isDirectory() ? "dir" : "file";
    var bytes = bytesOf(abs);
    move(abs, dest);
    items.push({ rel: rel, type: type, bytes: bytes });
    console.log("trashed  " + rel + "  (" + type + ", " + bytes + " B)");
  });
  if (!items.length) {
    console.error("nothing was trashed");
    process.exit(1);
  }
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({
    id: batchId,
    at: new Date().toISOString(),
    workspace: ROOT,
    items: items
  }, null, 2) + "\n");
  var total = items.reduce(function (n, i) { return n + i.bytes; }, 0);
  console.log("");
  console.log("batch " + batchId + ": " + items.length + " item(s), " + total + " B");
  console.log("restore: node tools/trash.js --restore " + batchId);
  console.log("purge:   node tools/trash.js --purge " + batchId + " --yes");
}

function list() {
  var all = batches();
  if (!all.length) {
    console.log("trash is empty");
    return;
  }
  all.forEach(function (b) {
    var total = b.items.reduce(function (n, i) { return n + i.bytes; }, 0);
    console.log(b.id + "  " + b.items.length + " item(s)  " + total + " B");
    b.items.forEach(function (i) {
      console.log("    " + i.rel);
    });
  });
}

function restore(opts) {
  var b = opts.id ? batches().filter(function (x) { return x.id === opts.id; })[0] : latest();
  if (!b) {
    console.error("no such batch: " + opts.id);
    process.exit(1);
  }
  var missing = b.items.filter(function (i) {
    return fs.existsSync(path.join(ROOT, i.rel)) && !opts.force;
  });
  if (missing.length) {
    console.error("refuse to overwrite (pass --force): " + missing.map(function (i) { return i.rel; }).join(", "));
    process.exit(1);
  }
  b.items.forEach(function (i) {
    var src = path.join(b.dir, i.rel);
    if (!fs.existsSync(src)) {
      console.error("missing payload: " + i.rel);
      return;
    }
    move(src, path.join(ROOT, i.rel));
    console.log("restored " + i.rel);
  });
  fs.rmSync(b.dir, { recursive: true, force: true });
  console.log("batch " + b.id + " restored and removed from trash");
}

function purge(opts) {
  var targets = opts.all ? batches() : [opts.id ? batches().filter(function (x) { return x.id === opts.id; })[0] : latest()];
  if (targets.some(function (t) { return !t; })) {
    console.error("no such batch: " + opts.id);
    process.exit(1);
  }
  targets.forEach(function (b) {
    var total = b.items.reduce(function (n, i) { return n + i.bytes; }, 0);
    fs.rmSync(b.dir, { recursive: true, force: true });
    console.log("purged " + b.id + "  (" + b.items.length + " item(s), " + total + " B) — not recoverable");
  });
}

var argv = process.argv.slice(2);
var opts = { force: argv.indexOf("--force") >= 0, yes: argv.indexOf("--yes") >= 0, all: argv.indexOf("--all") >= 0 };
var args = argv.filter(function (a) { return a.charAt(0) !== "-"; });

if (argv.indexOf("--list") >= 0 || argv.indexOf("-l") >= 0) {
  list();
} else if (argv.indexOf("--restore") >= 0) {
  restore({ id: args[0], force: opts.force });
} else if (argv.indexOf("--purge") >= 0) {
  if (!opts.yes) {
    console.error("--purge is permanent: add --yes to confirm");
    process.exit(1);
  }
  purge({ id: args[0], all: opts.all });
} else if (args.length) {
  trash(args);
} else {
  console.error("usage: node tools/trash.js <path...> | --list | --restore [id] | --purge [id|--all] --yes");
  process.exit(2);
}
