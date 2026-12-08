"use strict";

// selection-dock-smoke-test.js — behavioural test for the selection dock's split
// layout (public/selection-dock.js).
//
// Why this file exists: the P1 fix taught the dock to dock the side panel BESIDE
// the main column instead of over it, and to narrow the React-owned app root IN
// PLACE (moving it makes Chromium rebuild the subtree and resets every
// descendant scrollTop — the chat jumps back to the first message).
// lib/selection-dock-smoke-test.js only asserts the shipped strings, so the
// behaviour itself was never executed.
//
// This test drives the real script against a tiny DOM stub: select a passage,
// press 解释, and then check
//   1. the React-owned app root was never re-parented,
//   2. the chat column keeps its scroll position,
//   3. the docked panel does not overlap the main column (overlap === 0).
//
// Run by hand or through the matrix (the matrix walks resources/server/):
//   node resources/server/public/selection-dock-smoke-test.js

var assert = require("assert");
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var DOCK_SCRIPT = path.join(__dirname, "selection-dock.js");
var VIEWPORT = { width: 1280, height: 900 };

// ---- tiny DOM stub ---------------------------------------------------------

function resolveWidth(value) {
  if (value === undefined || value === null) return 0;
  var text = String(value).trim();
  if (!text) return 0;
  var calc = /^calc\(([^)]*)\)$/.exec(text);
  if (calc) {
    var total = 0;
    calc[1].replace(/([+-]?)\s*([\d.]+)(px|%)/g, function (_all, sign, num, unit) {
      var n = parseFloat(num);
      if (unit === "%") n = (n / 100) * VIEWPORT.width;
      total += (sign === "-" ? -1 : 1) * n;
      return "";
    });
    return total;
  }
  if (text.indexOf("%") >= 0) return (parseFloat(text) / 100) * VIEWPORT.width;
  var px = parseFloat(text);
  return isNaN(px) ? 0 : px;
}

function matchesSelector(element, selector) {
  var text = String(selector || "").trim();
  if (!text) return false;
  if (text === "*") return true;
  var attr = /\[([\w-]+)(?:([~^$*|]?=)"([^"]*)")?\]/.exec(text);
  var rest = text;
  if (attr) {
    rest = text.replace(attr[0], "");
    var name = attr[1];
    if (!element.attributes.hasOwnProperty(name)) return false;
    if (attr[2] && attr[3] !== undefined) {
      var value = String(element.attributes[name]);
      if (attr[2] === "=" && value !== attr[3]) return false;
      if (attr[2] === "^=" && value.indexOf(attr[3]) !== 0) return false;
      if (attr[2] === "$=" && value.slice(-attr[3].length) !== attr[3]) return false;
      if (attr[2] === "*=" && value.indexOf(attr[3]) === -1) return false;
    }
  }
  rest = rest.trim();
  if (rest) {
    var tag = /^([\w-]+)$/.exec(rest);
    if (tag) {
      if (element.tagName !== tag[1].toUpperCase()) return false;
    } else if (rest.charAt(0) === ".") {
      var cls = rest.slice(1);
      var classes = String(element.className || "").split(/\s+/);
      if (classes.indexOf(cls) === -1) return false;
    } else {
      return false;
    }
  }
  return true;
}

function makeText(data) {
  return {
    nodeType: 3,
    data: String(data),
    textContent: String(data),
    parentNode: null,
  };
}

function makeDom() {
  var timers = [];
  var moves = { reparented: 0, removed: 0 };

  var document = {
    readyState: "complete",
    listeners: {},
    createElement: function (tag) { return makeElement(tag); },
    createTextNode: function (text) { return makeText(text); },
    getElementById: function (id) {
      var found = null;
      walk(document.documentElement, function (node) {
        if (!found && node.getAttribute && node.getAttribute("id") === id) found = node;
      });
      return found;
    },
    querySelector: function (selector) { return queryAll(selector, true)[0] || null; },
    querySelectorAll: function (selector) { return queryAll(selector, false); },
    addEventListener: function (name, fn) {
      (document.listeners[name] = document.listeners[name] || []).push(fn);
    },
    removeEventListener: function (name, fn) {
      document.listeners[name] = (document.listeners[name] || []).filter(function (f) { return f !== fn; });
    },
    dispatchEvent: function (event) {
      event.target = event.target || document;
      (document.listeners[event.type] || []).slice().forEach(function (fn) { fn(event); });
      return true;
    },
    execCommand: function () { return true; },
    activeElement: null,
  };

  var body = makeElement("body");
  var head = makeElement("head");
  var documentElement = makeElement("html");
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  document.body = body;
  document.head = head;
  document.documentElement = documentElement;

  function walk(root, visit) {
    if (!root || !root.childNodes) return;
    root.childNodes.forEach(function (child) {
      visit(child);
      walk(child, visit);
    });
  }

  function queryAll(selector, first) {
    var out = [];
    walk(documentElement, function (node) {
      if (out.length && first) return;
      if (node.nodeType === 1 && matchesSelector(node, selector)) out.push(node);
    });
    return out;
  }

  function makeElement(tag) {
    var element = {
      nodeType: 1,
      tagName: String(tag || "div").toUpperCase(),
      childNodes: [],
      attributes: {},
      listeners: {},
      style: { cssText: "" },
      dataset: {},
      className: "",
      parentNode: null,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      clientWidth: 0,
      offsetWidth: 0,
      offsetHeight: 0,
      value: "",
      placeholder: "",
      type: "",
      title: "",
    };

    Object.defineProperty(element, "children", {
      configurable: true,
      get: function () { return element.childNodes; },
    });
    Object.defineProperty(element, "isConnected", {
      configurable: true,
      get: function () {
        var node = element;
        while (node && node.parentNode) node = node.parentNode;
        return node === documentElement;
      },
    });
    Object.defineProperty(element, "textContent", {
      configurable: true,
      get: function () {
        return element.childNodes.map(function (child) {
          return child.nodeType === 3 ? child.data : child.textContent;
        }).join("");
      },
      set: function (value) {
        element.childNodes = [];
        if (value !== "" && value !== null && value !== undefined) {
          var node = makeText(value);
          node.parentNode = element;
          element.childNodes.push(node);
        }
      },
    });

    element.setAttribute = function (name, value) { element.attributes[name] = String(value); };
    element.getAttribute = function (name) {
      return Object.prototype.hasOwnProperty.call(element.attributes, name) ? element.attributes[name] : null;
    };
    element.hasAttribute = function (name) {
      return Object.prototype.hasOwnProperty.call(element.attributes, name);
    };
    element.removeAttribute = function (name) { delete element.attributes[name]; };
    element.appendChild = function (child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
        if (child.__tracked) moves.reparented += 1;
      }
      child.parentNode = element;
      element.childNodes.push(child);
      return child;
    };
    element.removeChild = function (child) {
      element.childNodes = element.childNodes.filter(function (c) { return c !== child; });
      child.parentNode = null;
      if (child.__tracked) moves.removed += 1;
      return child;
    };
    element.insertBefore = function (child, ref) {
      if (!ref) return element.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      var index = element.childNodes.indexOf(ref);
      child.parentNode = element;
      element.childNodes.splice(index < 0 ? element.childNodes.length : index, 0, child);
      return child;
    };
    element.replaceChild = function (fresh, old) {
      var index = element.childNodes.indexOf(old);
      if (old.parentNode) old.parentNode.removeChild(old);
      fresh.parentNode = element;
      if (index < 0) element.childNodes.push(fresh);
      else element.childNodes[index] = fresh;
      return old;
    };
    element.remove = function () { if (element.parentNode) element.parentNode.removeChild(element); };
    element.contains = function (node) {
      var current = node;
      while (current) {
        if (current === element) return true;
        current = current.parentNode;
      }
      return false;
    };
    element.addEventListener = function (name, fn) {
      (element.listeners[name] = element.listeners[name] || []).push(fn);
    };
    element.removeEventListener = function (name, fn) {
      element.listeners[name] = (element.listeners[name] || []).filter(function (f) { return f !== fn; });
    };
    element.dispatchEvent = function (event) {
      event.target = event.target || element;
      var node = element;
      while (node) {
        (node.listeners[event.type] || []).slice().forEach(function (fn) { fn.call(node, event); });
        if (event.bubbles === false) break;
        node = node.parentNode;
      }
      return true;
    };
    element.click = function () {
      element.dispatchEvent({ type: "click", bubbles: true, target: element, preventDefault: function () {}, stopPropagation: function () {} });
    };
    element.matches = function (selector) { return matchesSelector(element, selector); };
    element.closest = function (selector) {
      var node = element;
      while (node && node.nodeType === 1) {
        if (matchesSelector(node, selector)) return node;
        node = node.parentNode;
      }
      return null;
    };
    element.querySelector = function (selector) {
      var out = [];
      walk(element, function (node) {
        if (out.length) return;
        if (node.nodeType === 1 && node !== element && matchesSelector(node, selector)) out.push(node);
      });
      return out[0] || null;
    };
    element.querySelectorAll = function (selector) {
      var out = [];
      walk(element, function (node) {
        if (node.nodeType === 1 && node !== element && matchesSelector(node, selector)) out.push(node);
      });
      return out;
    };
    element.getBoundingClientRect = function () {
      var width = resolveWidth(element.style.width);
      var height = parseFloat(element.style.height) || VIEWPORT.height;
      var left = 0;
      var top = 0;
      if (element.style.position === "fixed") {
        left = parseFloat(element.style.left) || 0;
        top = parseFloat(element.style.top) || 0;
      } else if (element.getAttribute && element.getAttribute("data-socratopia-split-pane")) {
        left = Math.max(0, VIEWPORT.width - width);
      }
      return {
        left: left,
        top: top,
        right: left + width,
        bottom: top + height,
        width: width,
        height: height,
      };
    };
    element.focus = function () {};
    element.select = function () {};
    element.scrollIntoView = function () {};
    return element;
  }

  var selection = {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: function () { return range; },
    removeAllRanges: function () { selection.rangeCount = 0; },
    toString: function () { return "事件循环"; },
  };

  var range = {
    collapsed: false,
    commonAncestorContainer: null,
    cloneContents: function () { return makeText("事件循环"); },
    getBoundingClientRect: function () {
      return { left: 120, top: 220, right: 240, bottom: 244, width: 120, height: 24 };
    },
    toString: function () { return "事件循环"; },
  };

  var storage = {};
  var window = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    document: document,
    navigator: { language: "zh-CN", languages: ["zh-CN"], clipboard: null },
    localStorage: {
      getItem: function (key) { return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null; },
      setItem: function (key, value) { storage[key] = String(value); },
      removeItem: function (key) { delete storage[key]; },
    },
    getSelection: function () { return selection; },
    listeners: {},
    addEventListener: function (name, fn) {
      (window.listeners[name] = window.listeners[name] || []).push(fn);
    },
    removeEventListener: function (name, fn) {
      window.listeners[name] = (window.listeners[name] || []).filter(function (f) { return f !== fn; });
    },
    dispatchEvent: function (event) {
      (window.listeners[event.type] || []).slice().forEach(function (fn) { fn(event); });
      return true;
    },
    requestAnimationFrame: function (fn) { fn(); return 1; },
    setTimeout: function (fn) { timers.push(fn); return timers.length; },
    clearTimeout: function (id) { if (timers[id - 1]) timers[id - 1] = null; },
    // The panel asks the tutor; the test never needs the answer.
    fetch: function () { return new Promise(function () {}); },
    AbortController: AbortController,
    console: console,
  };

  document.defaultView = window;

  return {
    window: window,
    document: document,
    body: body,
    head: head,
    range: range,
    selection: selection,
    moves: moves,
    flushTimers: function () {
      var pending = timers.slice();
      timers.length = 0;
      pending.forEach(function (fn) { if (fn) fn(); });
    },
  };
}

// ---- the test --------------------------------------------------------------

var results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name: name, ok: true });
    console.log("  PASS  " + name);
  } catch (error) {
    results.push({ name: name, ok: false });
    console.log("  FAIL  " + name);
    console.log("        " + (error && error.stack ? error.stack.split("\n").slice(0, 6).join("\n        ") : error));
  }
}

function boot() {
  var dom = makeDom();

  // The React-owned app root: a wide div that the dock must narrow IN PLACE.
  var appRoot = dom.document.createElement("div");
  appRoot.setAttribute("id", "app-root");
  appRoot.style.width = "100%";
  appRoot.offsetWidth = 900;
  appRoot.__tracked = true;

  // The chat column: a scrolled descendant. Its scrollTop is the thing the
  // Chromium rebuild would reset.
  var chatColumn = dom.document.createElement("div");
  chatColumn.setAttribute("data-testid", "chat-scroll");
  chatColumn.scrollTop = 240;
  chatColumn.scrollHeight = 2000;
  chatColumn.clientHeight = 600;
  appRoot.appendChild(chatColumn);
  dom.body.appendChild(appRoot);

  dom.range.commonAncestorContainer = chatColumn;

  var source = fs.readFileSync(DOCK_SCRIPT, "utf8");
  var sandbox = {
    window: dom.window,
    document: dom.document,
    navigator: dom.window.navigator,
    console: console,
    AbortController: AbortController,
    setTimeout: dom.window.setTimeout,
    clearTimeout: dom.window.clearTimeout,
    fetch: dom.window.fetch,
    Promise: Promise,
    JSON: JSON,
    Math: Math,
    Date: Date,
    RegExp: RegExp,
    Object: Object,
    Array: Array,
    String: String,
    Number: Number,
    Boolean: Boolean,
    Error: Error,
    parseInt: parseInt,
    parseFloat: parseFloat,
    isNaN: isNaN,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: DOCK_SCRIPT });

  return { dom: dom, appRoot: appRoot, chatColumn: chatColumn };
}

test("selecting a passage opens the dock, and 解释 opens the side panel", function () {
  var boot_ = boot();
  var dom = boot_.dom;

  dom.document.dispatchEvent({ type: "selectionchange" });
  dom.flushTimers();

  var dock = dom.document.querySelector("[data-socratopia-selection-dock]");
  assert.ok(dock, "the dock did not appear for the selection");
  assert.strictEqual(dock.style.display, "flex", "the dock must be visible");

  var explain = dock.querySelector("[data-socratopia-selection-action=\"explain\"]");
  assert.ok(explain, "the dock has no 解释 button");
  explain.click();

  var panel = dom.document.querySelector("[data-socratopia-selection-panel]");
  assert.ok(panel, "the side panel did not open");
  var splitPane = dom.document.querySelector("[data-socratopia-split-pane]");
  assert.ok(splitPane, "no split pane was created");
  assert.ok(splitPane.contains(panel), "the panel must live inside the split pane");
});

test("ensureSplit never re-parents the React-owned app root", function () {
  var boot_ = boot();
  var dom = boot_.dom;
  var appRoot = boot_.appRoot;

  dom.document.dispatchEvent({ type: "selectionchange" });
  dom.flushTimers();
  dom.document.querySelector("[data-socratopia-selection-dock]")
    .querySelector("[data-socratopia-selection-action=\"explain\"]").click();

  var split = dom.document.querySelector("[data-socratopia-split]");
  assert.ok(split, "no split wrapper was created");
  assert.strictEqual(split.__socratopiaApp, appRoot, "the split must remember the app root");
  // Moving the root would make Chromium rebuild the subtree and reset every
  // descendant scrollTop - the chat jumps back to the first message.
  assert.strictEqual(appRoot.parentNode, dom.body, "the app root left document.body");
  assert.strictEqual(dom.moves.reparented, 0, "the app root was removed and re-inserted");
  assert.strictEqual(dom.moves.removed, 0, "the app root was detached from document.body");
});

test("opening the panel keeps the chat column's scroll position", function () {
  var boot_ = boot();
  var dom = boot_.dom;
  var chatColumn = boot_.chatColumn;

  dom.document.dispatchEvent({ type: "selectionchange" });
  dom.flushTimers();
  dom.document.querySelector("[data-socratopia-selection-dock]")
    .querySelector("[data-socratopia-selection-action=\"explain\"]").click();

  assert.strictEqual(chatColumn.scrollTop, 240, "the chat column jumped back to the top");
});

test("the docked panel does not overlap the main column", function () {
  var boot_ = boot();
  var dom = boot_.dom;
  var appRoot = boot_.appRoot;

  dom.document.dispatchEvent({ type: "selectionchange" });
  dom.flushTimers();
  dom.document.querySelector("[data-socratopia-selection-dock]")
    .querySelector("[data-socratopia-selection-action=\"explain\"]").click();

  var split = dom.document.querySelector("[data-socratopia-split]");
  var splitPane = dom.document.querySelector("[data-socratopia-split-pane]");
  assert.strictEqual(split.style.justifyContent, "flex-end", "the pane must be docked to the right edge");

  var paneWidth = resolveWidth(splitPane.style.width);
  assert.ok(paneWidth > 0, "the pane has no width");
  // The main column gives up exactly the pane's width plus the gap, so the two
  // never share a pixel.
  assert.ok(
    /^calc\(100% - \d+px\)$/.test(String(appRoot.style.width)),
    "the app root was not narrowed: " + appRoot.style.width
  );
  var appWidth = resolveWidth(appRoot.style.width);
  var paneLeft = VIEWPORT.width - paneWidth;
  var overlap = Math.max(0, appWidth - paneLeft);
  assert.strictEqual(overlap, 0, "the panel overlaps the main column by " + overlap + "px");
});

console.log("");
var passed = results.filter(function (r) { return r.ok; }).length;
var failed = results.length - passed;
console.log("selection-dock behavioural: " + passed + " passed, " + failed + " failed");
if (failed) process.exit(1);
