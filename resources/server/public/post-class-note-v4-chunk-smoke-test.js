// Smoke test: the compiled page chunk routes a schemaVersion-4 note through the
// new §8 client module, and the shell loads the module + its stylesheet.
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CHUNK = path.join(ROOT, ".next", "static", "chunks", "app", "page-87daa6ca210ab9dc.js");
const INDEX = path.join(ROOT, ".next", "server", "app", "index.html");
const CLIENT = path.join(ROOT, "public", "post-class-note-v4.js");
const CSS = path.join(ROOT, "public", "post-class-note-v4.css");

let failures = 0;
function check(label, condition) {
  if (condition) {
    console.log("  ok   " + label);
  } else {
    failures += 1;
    console.log("  FAIL " + label);
  }
}

const chunk = fs.readFileSync(CHUNK, "utf8");
const index = fs.readFileSync(INDEX, "utf8");

console.log("post-class-note-v4 chunk smoke");

console.log("the chunk hands a v4 note to the new renderer");
check(
  "the note renderer checks the schema version",
  chunk.indexOf("4===e.schemaVersion&&e.note") >= 0
);
check("the note renderer takes a v4 context", chunk.indexOf("v4ctx:V") >= 0);
check("the v4 host component exists", chunk.indexOf("function nV4(") >= 0);
check("the v4 host mounts the public module", chunk.indexOf("window.__SOCRATOPIA_NOTE_V4__") >= 0);
check("the module is loaded from the public folder", chunk.indexOf("/post-class-note-v4.js?v=") >= 0);
check("the render call site passes the context", chunk.indexOf("v4ctx:{profileId:e,worldId:t,") >= 0);

console.log("the retry action is wired");
check("the client can ask for one concept", chunk.indexOf('"retryConcept"') >= 0);
check("the retry reads the published note afterwards", chunk.indexOf("/api/concept-summary?type=single") >= 0);
check("the pdf export goes through the electron bridge", chunk.indexOf("window.electronAPI.exportPdf") >= 0);
check(
  "the sanitised markdown renderer is exposed to the client",
  chunk.indexOf("window.__SOCRATOPIA_MARKDOWN_HTML__=ac") >= 0
);
const assetVersion = (index.match(/post-class-note-v4\.js\?v=([\w.-]+)/) || [])[1];
check(
  "the shell and the chunk agree on the cache version",
  !!assetVersion && chunk.indexOf("/post-class-note-v4.js?v=" + assetVersion) >= 0
);

console.log("the shell loads the module and the stylesheet");
check("index.html loads the client module", index.indexOf("/post-class-note-v4.js?v=") >= 0);
check("index.html loads the stylesheet", index.indexOf("/post-class-note-v4.css?v=") >= 0);
check("the module is still after asset-capture.js", index.indexOf("/asset-capture.js") < index.indexOf("/post-class-note-v4.js"));
check("the existing script order is untouched", index.indexOf("/asset-capture.js") < index.indexOf("/selection-dock.js") && index.indexOf("/selection-dock.js") < index.indexOf("/model-switch.js"));

console.log("the client module is complete");
const client = require(CLIENT);
check("the client exports mount", typeof client.mount === "function");
check("the client exports the pdf builder", typeof client.buildPdfHtml === "function");
check("the client escapes html", typeof client.escapeHtml === "function");
check("the stylesheet exists", fs.existsSync(CSS));

console.log(failures === 0 ? "post-class-note-v4 chunk smoke: PASS" : "post-class-note-v4 chunk smoke: FAIL");
if (failures > 0) process.exit(1);
