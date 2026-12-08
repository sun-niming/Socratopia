// config-watch.js — hot-apply resources/set.json edits made outside the server.
//
// server.js loads set.json once at boot (`global.__SOCRATOPIA_SET_RELOAD__`).
// tools/switch-llm.js rewrites that file from a separate process, so without a
// watcher every provider switch would need an app restart. This watcher polls
// the file (fs.watchFile survives atomic replace) and re-runs the same loader,
// swapping the in-memory config object between requests.
//
// Kill switch: SOCRATOPIA_SET_WATCH=0.
"use strict";

var fs = require("fs");
var path = require("path");

function setPath() {
  return path.join(process.env.CONTENT_ROOT || "", "..", "set.json");
}

function install(opts) {
  opts = opts || {};
  if (process.env.SOCRATOPIA_SET_WATCH === "0") return null;

  var file = opts.path || setPath();
  var debounceMs = Math.max(50, Number(opts.debounceMs) || 150);
  var timer = null;

  var watcher = fs.watchFile(file, { interval: 500 }, function () {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      try {
        if (typeof global.__SOCRATOPIA_SET_RELOAD__ !== "function") return;
        global.__SOCRATOPIA_SET_RELOAD__();
        console.log("[settings] set.json changed -> reloaded");
      } catch (e) {
        console.warn("[settings] set.json reload failed: " + (e && e.message));
      }
    }, debounceMs);
    if (timer.unref) timer.unref();
  });

  if (watcher && watcher.unref) watcher.unref();
  return {
    path: file,
    stop: function () {
      if (timer) { clearTimeout(timer); timer = null; }
      fs.unwatchFile(file);
    },
  };
}

module.exports = { install: install, setPath: setPath };
