"use strict";

// ---------------------------------------------------------------------------
// interactive-runtime.js — the runtime shell around a teaching animation.
//
// A teaching animation is a self-contained HTML document that exposes
//   window.__frame = function (t) { ... }   // deterministic redraw at time t
//   window.__beats = [0, 1.8, ...]           // optional: the key-beat times
// The tutor writes that document; this module wraps it into the artifact the
// student actually sees: the same 1280x720 stage, scaled to the column width,
// plus a control bar (play/pause, step to the next key beat, scrub, speed) and
// a small controller API.
//
// The controller is deliberately script-light and talks to the host page over
// postMessage, because the animation is served into a sandboxed iframe that
// runs under an opaque origin: the host cannot reach into the document, so
// commands travel by message and state travels back the same way.  That keeps
// model-written HTML out of the app's own origin.
//
// The document carries its own restrictive CSP (INTERACTIVE_DOC_CSP below),
// both as a response header (lib/assets/http.js) and as a <meta> tag inside the
// document, because the app embeds it as a data: URL - a data: URL has no
// response headers of its own, so the <meta> tag is what actually holds the
// line there.
//
// Isolation model (verified in outputs/teaching-visual-test/scripts/e2e-interactive.mjs
// and tmp/exp-iso*.mjs):
//   * the app page fetches the document and embeds it as a data: URL, so the
//     document's origin is opaque ("null") - it cannot read the app DOM, the
//     app's cookies or its storage;
//   * the iframe is sandboxed (allow-scripts allow-same-origin): Chrome refuses
//     to load a same-origin document in a sandboxed frame that has no
//     allow-same-origin, and a data: URL keeps the opaque origin anyway, so the
//     flag grants nothing;
//   * the document's own policy closes the network (connect-src 'none') and
//     forbids frames, objects and form posts.
// ---------------------------------------------------------------------------

var MAX_INTERACTIVE_BYTES = 256 * 1024;
var STAGE_WIDTH = 1280;
var STAGE_HEIGHT = 720;

// The policy the animation document runs under, in the form that can live in a
// <meta> element (that is what holds the line in the data: URL embedding:
// a data: URL has no response headers).  `frame-ancestors` is IGNORED when it
// arrives in a <meta> element - Chrome logs "frame-ancestors is ignored when
// delivered via a <meta> element" - so it only exists in the header form
// below.  Every other directive survives the <meta> delivery and is combined
// with the app policy Chrome inherits for data: URL documents (the stricter of
// the two wins, so `connect-src 'none'` really does close the network).
var INTERACTIVE_DOC_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "media-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join("; ");

// The same policy as an HTTP response header (lib/assets/http.js).  Here
// `frame-ancestors` does apply, so only the app itself may frame the document
// when it is opened directly instead of being embedded as a data: URL.
var INTERACTIVE_CSP = INTERACTIVE_DOC_CSP + "; frame-ancestors 'self'";

// Absolute URLs are refused; the SVG namespace is the only exception (it is an
// identifier, never a fetch).
var ABSOLUTE_URL_RE = /https?:\/\/[^\s"'<>)]+/gi;
var ALLOWED_ABSOLUTE_HOSTS = ["http://www.w3.org/"];

var FORBIDDEN_PATTERNS = [
  { re: /<script\b[^>]*\bsrc\s*=/i, why: "loads an external script" },
  { re: /<link\b[^>]*\bhref\s*=/i, why: "loads an external stylesheet" },
  { re: /<iframe\b/i, why: "contains an iframe" },
  { re: /<object\b/i, why: "contains an object" },
  { re: /<embed\b/i, why: "contains an embed" },
  { re: /<base\b/i, why: "declares a base URL" },
  { re: /\bfetch\s*\(/i, why: "calls fetch()" },
  { re: /\bXMLHttpRequest\b/i, why: "uses XMLHttpRequest" },
  { re: /\bWebSocket\b/i, why: "opens a WebSocket" },
  { re: /\bEventSource\b/i, why: "opens an EventSource" },
  { re: /\bsendBeacon\b/i, why: "calls sendBeacon" },
  { re: /\bimport\s*\(/i, why: "uses dynamic import()" },
  { re: /@import\b/i, why: "uses @import" },
  { re: /url\(\s*['"]?https?:/i, why: "references a remote url()" },
  { re: /\b(?:src|href)\s*=\s*['"]\/\//i, why: "references a protocol-relative url" },
  { re: /data:text\/html/i, why: "inlines an html document" },
];

function byteLength(text) {
  return Buffer.byteLength(text, "utf8");
}

// Validates a model-written animation before it is ever stored or served.
// Returns { value } when the document may be wrapped, { invalid } otherwise.
function validateInteractiveHtml(source) {
  if (typeof source !== "string" || !source.trim()) return { invalid: "empty document" };
  var doc = source.trim();
  var bytes = byteLength(doc);
  if (bytes > MAX_INTERACTIVE_BYTES) return { invalid: "larger than 256 KB" };
  if (!/<html\b/i.test(doc) && !/<!doctype\s+html/i.test(doc)) {
    return { invalid: "no <html> root" };
  }
  if (!/__frame\b/.test(doc)) return { invalid: "does not expose window.__frame(t)" };
  for (var i = 0; i < FORBIDDEN_PATTERNS.length; i += 1) {
    if (FORBIDDEN_PATTERNS[i].re.test(doc)) {
      return { invalid: FORBIDDEN_PATTERNS[i].why };
    }
  }
  var urls = doc.match(ABSOLUTE_URL_RE) || [];
  for (var j = 0; j < urls.length; j += 1) {
    var url = urls[j];
    var allowed = false;
    for (var k = 0; k < ALLOWED_ABSOLUTE_HOSTS.length; k += 1) {
      if (url.indexOf(ALLOWED_ABSOLUTE_HOSTS[k]) === 0) { allowed = true; break; }
    }
    if (!allowed) return { invalid: "references the external url " + url.slice(0, 48) };
  }
  return { value: doc };
}

var BAR_HTML = [
  "<style id=\"__socratopia_ctl_style\">",
  "  html, body { height: auto !important; overflow: visible !important; }",
  "  body { width: 100% !important; margin: 0 !important; background: #eef1f5 !important;",
  "    font-family: \"Microsoft YaHei\", \"PingFang SC\", sans-serif; }",
  "  #__socratopia_stage { width: " + STAGE_WIDTH + "px; height: " + STAGE_HEIGHT + "px;",
  "    transform-origin: top left; position: relative; overflow: hidden; margin: 0 auto; }",
  "  #__socratopia_ctl { position: sticky; bottom: 0; width: 100%; box-sizing: border-box;",
  "    display: flex; align-items: center; gap: 8px; padding: 6px 10px; flex-wrap: wrap;",
  "    background: #1f2937; color: #e5e7eb; font-size: 13px; }",
  "  #__socratopia_ctl button { background: #374151; color: #f9fafb; border: 0; border-radius: 6px;",
  "    padding: 4px 10px; font-size: 13px; cursor: pointer; font-family: inherit; }",
  "  #__socratopia_ctl button:hover { background: #4b5563; }",
  "  #__socratopia_ctl button.primary { background: #2563eb; }",
  "  #__socratopia_ctl input[type=range] { flex: 1 1 140px; min-width: 120px; }",
  "  #__socratopia_ctl select { background: #374151; color: #f9fafb; border: 0; border-radius: 6px;",
  "    padding: 3px; font-family: inherit; }",
  "  #__socratopia_ctl .t { font-variant-numeric: tabular-nums; white-space: nowrap; }",
  "  #__socratopia_ctl .hint { color: #9ca3af; font-size: 11px; }",
  "</style>",
  "<div id=\"__socratopia_ctl\">",
  "  <button id=\"__soc_play\" class=\"primary\">▶ 播放</button>",
  "  <button id=\"__soc_prev\">⏮ 上一步</button>",
  "  <button id=\"__soc_next\">⏭ 下一步</button>",
  "  <input id=\"__soc_seek\" type=\"range\" min=\"0\" max=\"1000\" value=\"0\">",
  "  <span class=\"t\" id=\"__soc_time\">0.00 / 10.00s</span>",
  "  <select id=\"__soc_speed\">",
  "    <option value=\"0.25\">0.25×</option>",
  "    <option value=\"0.5\" selected>0.5×</option>",
  "    <option value=\"1\">1×</option>",
  "    <option value=\"2\">2×</option>",
  "  </select>",
  "  <button id=\"__soc_loop\">循环 开</button>",
  "  <span class=\"hint\">空格=播放/暂停 · ←→=±0.5s · Shift+←→=按关键步</span>",
  "</div>",
].join("\n");

var CONTROLLER_JS = [
  "<script>",
  "(function () {",
  "  var DUR = " + STAGE_WIDTH + " === 1280 ? 10 : 10;",
  "  var t = 0, playing = false, speed = 0.5, loop = true;",
  "  var lastTs = 0, detected = [], lastHash = \"\";",
  "  var declared = (Array.isArray(window.__beats) ? window.__beats : []).map(Number).filter(Number.isFinite);",
  "  function allBeats() {",
  "    var seen = {}, out = [];",
  "    declared.concat(detected).forEach(function (b) { if (!seen[b]) { seen[b] = 1; out.push(b); } });",
  "    return out.sort(function (a, b) { return a - b; });",
  "  }",
  "  function svgOf() { return document.getElementById(\"diagram\") || document.querySelector(\"svg\"); }",
  "  function hashOf() {",
  "    var s = svgOf();",
  "    var body = s ? s.innerHTML : document.body.innerHTML;",
  "    var h = 5381;",
  "    for (var i = 0; i < body.length; i++) { h = ((h * 33) ^ body.charCodeAt(i)) >>> 0; }",
  "    return h + \":\" + body.length;",
  "  }",
  "  function render() {",
  "    if (typeof window.__frame === \"function\") window.__frame(t);",
  "    var seek = document.getElementById(\"__soc_seek\");",
  "    if (seek) seek.value = String(Math.round((t / DUR) * 1000));",
  "    var time = document.getElementById(\"__soc_time\");",
  "    if (time) time.textContent = t.toFixed(2) + \" / \" + DUR.toFixed(2) + \"s  (步 \" + (allBeats().length + 1) + \")\";",
  "    if (playing) {",
  "      var h = hashOf();",
  "      if (h !== lastHash) {",
  "        lastHash = h;",
  "        if (detected.length === 0 || t - detected[detected.length - 1] > 0.12) detected.push(+t.toFixed(2));",
  "      }",
  "    }",
  "    publish();",
  "  }",
  "  function publish() {",
  "    try {",
  "      if (window.parent && window.parent !== window) {",
  "        window.parent.postMessage({ source: \"socratopia-interactive\", type: \"state\",",
  "          t: t, playing: playing, beats: allBeats(), duration: DUR }, \"*\");",
  "      }",
  "    } catch (_) { /* the host page may be gone */ }",
  "  }",
  "  function tick(ts) {",
  "    if (!playing) { lastTs = ts; requestAnimationFrame(tick); return; }",
  "    var dt = lastTs ? (ts - lastTs) / 1000 : 0;",
  "    lastTs = ts;",
  "    t += dt * speed;",
  "    if (t >= DUR) { if (loop) t = 0; else { t = DUR; setPlaying(false); } }",
  "    render();",
  "    requestAnimationFrame(tick);",
  "  }",
  "  function setPlaying(p) {",
  "    playing = p;",
  "    var b = document.getElementById(\"__soc_play\");",
  "    if (b) { b.textContent = p ? \"⏸ 暂停\" : \"▶ 播放\"; b.className = p ? \"\" : \"primary\"; }",
  "    if (p) { lastTs = 0; lastHash = hashOf(); }",
  "    render();",
  "  }",
  "  function seekTo(v) { t = Math.max(0, Math.min(DUR, v)); render(); }",
  "  function nextBeat() {",
  "    var bs = allBeats();",
  "    for (var i = 0; i < bs.length; i++) if (bs[i] > t + 0.01) { seekTo(bs[i]); return; }",
  "    seekTo(DUR);",
  "  }",
  "  function prevBeat() {",
  "    var bs = allBeats();",
  "    for (var i = bs.length - 1; i >= 0; i--) if (bs[i] < t - 0.05) { seekTo(bs[i]); return; }",
  "    seekTo(0);",
  "  }",
  "  function fit() {",
  "    var stage = document.getElementById(\"__socratopia_stage\");",
  "    if (!stage) return;",
  "    // The figure itself usually pins html/body to a fixed 1280x720 canvas,",
  "    // so the viewport (not the body) is the honest scale reference.",
  "    var width = window.innerWidth || document.documentElement.clientWidth || " + STAGE_WIDTH + ";",
  "    var height = window.innerHeight || document.documentElement.clientHeight || " + STAGE_HEIGHT + ";",
  "    // The control bar lives under the figure, so the figure gets the rest of",
  "    // the height - otherwise the sticky bar would cover the bottom row.",
  "    var bar = 56;",
  "    var k = Math.min(1, width / " + STAGE_WIDTH + ", (height - bar) / " + STAGE_HEIGHT + ");",
  "    if (!(k > 0.05)) k = Math.min(1, width / " + STAGE_WIDTH + ");",
  "    stage.style.transform = \"scale(\" + k + \")\";",
  "    // The stage keeps its design-size layout box; the scaled picture is",
  "    // " + STAGE_HEIGHT + "*k tall, so the bar gets exactly the room it needs.",
  "    stage.style.marginBottom = (" + STAGE_HEIGHT + " * k - " + STAGE_HEIGHT + " + bar) + \"px\";",
  "  }",
  "  function mount() {",
  "    var stage = document.createElement(\"div\");",
  "    stage.id = \"__socratopia_stage\";",
  "    var nodes = Array.prototype.slice.call(document.body.childNodes);",
  "    nodes.forEach(function (node) {",
  "      if (node && node.nodeType === 1 && (node.id === \"__socratopia_ctl\" || node.tagName === \"SCRIPT\")) return;",
  "      stage.appendChild(node);",
  "    });",
  "    // The stage goes before the control bar, so the bar never covers the",
  "    // bottom of the figure.",
  "    var ctl = document.getElementById(\"__socratopia_ctl\");",
  "    // The animation ships its own fixed-canvas CSS (html, body { width: 1280px })",
  "    // in most briefs. That would freeze the page shell and break the",
  "    // scale-to-fit behaviour, so the shell is reset here and the stage keeps",
  "    // the 1280x720 design size while the transform scales it down.",
  "    var root = document.documentElement;",
  "    root.style.width = \"100%\";",
  "    root.style.height = \"auto\";",
  "    root.style.overflowX = \"hidden\";",
  "    root.style.overflowY = \"auto\";",
  "    document.body.style.width = \"100%\";",
  "    document.body.style.height = \"auto\";",
  "    document.body.style.margin = \"0\";",
  "    document.body.style.overflow = \"hidden\";",
  "    stage.style.width = " + STAGE_WIDTH + " + \"px\";",
  "    stage.style.height = " + STAGE_HEIGHT + " + \"px\";",
  "    stage.style.transformOrigin = \"top left\";",
  "    if (ctl && ctl.parentNode === document.body) document.body.insertBefore(stage, ctl);",
  "    else document.body.appendChild(stage);",
  "    fit();",
  "    window.addEventListener(\"resize\", fit);",
  "  }",
  "  document.addEventListener(\"DOMContentLoaded\", function () {",
  "    mount();",
  "    var play = document.getElementById(\"__soc_play\");",
  "    var prev = document.getElementById(\"__soc_prev\");",
  "    var next = document.getElementById(\"__soc_next\");",
  "    var seek = document.getElementById(\"__soc_seek\");",
  "    var speed = document.getElementById(\"__soc_speed\");",
  "    var loopBtn = document.getElementById(\"__soc_loop\");",
  "    if (play) play.addEventListener(\"click\", function () { setPlaying(!playing); });",
  "    if (next) next.addEventListener(\"click\", nextBeat);",
  "    if (prev) prev.addEventListener(\"click\", prevBeat);",
  "    if (seek) seek.addEventListener(\"input\", function (e) { setPlaying(false); seekTo((Number(e.target.value) / 1000) * DUR); });",
  "    if (speed) speed.addEventListener(\"change\", function (e) { speed = Number(e.target.value); render(); });",
  "    if (loopBtn) loopBtn.addEventListener(\"click\", function (e) { loop = !loop; e.target.textContent = \"循环 \" + (loop ? \"开\" : \"关\"); });",
  "    document.addEventListener(\"keydown\", function (e) {",
  "      if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;",
  "      if (e.code === \"Space\") { e.preventDefault(); setPlaying(!playing); }",
  "      else if (e.key === \"ArrowRight\") { e.preventDefault(); setPlaying(false); if (e.shiftKey) nextBeat(); else seekTo(t + 0.5); }",
  "      else if (e.key === \"ArrowLeft\") { e.preventDefault(); setPlaying(false); if (e.shiftKey) prevBeat(); else seekTo(t - 0.5); }",
  "    });",
  "    window.addEventListener(\"message\", function (e) {",
  "      var d = e.data;",
  "      if (!d || d.source !== \"socratopia-host\") return;",
  "      if (d.type === \"seek\") { setPlaying(false); seekTo(Number(d.t) || 0); }",
  "      else if (d.type === \"play\") setPlaying(true);",
  "      else if (d.type === \"pause\") setPlaying(false);",
  "      else if (d.type === \"next\") nextBeat();",
  "      else if (d.type === \"prev\") prevBeat();",
  "      else if (d.type === \"speed\") { speed = Number(d.speed) || 1; render(); }",
  "    });",
  "    window.__ctl = {",
  "      seek: seekTo, play: function () { setPlaying(true); }, pause: function () { setPlaying(false); },",
  "      nextBeat: nextBeat, prevBeat: prevBeat,",
  "      state: function () { return { t: t, playing: playing, beats: allBeats(), duration: DUR }; }",
  "    };",
  "    window.__tutorSeek = seekTo;",
  "    setPlaying(true);",
  "    requestAnimationFrame(tick);",
  "  });",
  "})();",
  "</script>",
].join("\n");

// Puts the document policy inside the document itself.  The app embeds the
// animation as a data: URL, and a data: URL has no response headers - so this
// <meta> tag is what keeps the animation from reaching the network.
function injectDocCsp(doc) {
  var tag = '<meta http-equiv="Content-Security-Policy" content="' + INTERACTIVE_DOC_CSP + '">';
  var head = /<head\b[^>]*>/i.exec(doc);
  if (head) {
    var at = head.index + head[0].length;
    return doc.slice(0, at) + "\n" + tag + doc.slice(at);
  }
  var html = /<html\b[^>]*>/i.exec(doc);
  if (html) {
    var cut = html.index + html[0].length;
    return doc.slice(0, cut) + "\n<head>" + tag + "</head>" + doc.slice(cut);
  }
  return tag + "\n" + doc;
}

// Wraps a validated animation into the served artifact: the original document
// plus the control bar and the controller.
function wrapInteractiveHtml(source) {
  var check = validateInteractiveHtml(source);
  if (check.invalid) return null;
  var doc = injectDocCsp(check.value);
  if (/<\/body>/i.test(doc)) {
    return doc.replace(/<\/body>/i, BAR_HTML + "\n" + CONTROLLER_JS + "\n</body>");
  }
  return doc + "\n" + BAR_HTML + "\n" + CONTROLLER_JS;
}

module.exports = {
  MAX_INTERACTIVE_BYTES: MAX_INTERACTIVE_BYTES,
  STAGE_WIDTH: STAGE_WIDTH,
  STAGE_HEIGHT: STAGE_HEIGHT,
  INTERACTIVE_DOC_CSP: INTERACTIVE_DOC_CSP,
  INTERACTIVE_CSP: INTERACTIVE_CSP,
  validateInteractiveHtml: validateInteractiveHtml,
  wrapInteractiveHtml: wrapInteractiveHtml,
};
