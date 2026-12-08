"use strict";
// Client-side classroom reply fold — retirement pin.
//
// WP-N2 added a fold in the compiled client chunk
//   resources/server/.next/static/chunks/app/page-87daa6ca210ab9dc.js
// (module 5027, the classroom chat surface): the first ~700 visible characters
// stayed visible behind a gradient and a 「展开全文」 button. It was a defensive
// measure for MiniMax replies that ran far past the teaching budget; the root
// cause has since been fixed on the prompt side, so the owner retired the fold
// on 2026-11-28.
//
// This test now pins the removal instead of the feature. It fails if any part of
// the fold comes back, and it still proves that the retirement touched ONLY the
// classroom assistant bubble: every other `eQ(...)` markdown call site is
// byte-identical to its pre-retirement sha256.
//
// The filename is historical — it used to assert the collapse contract.
//
// Self-contained: no dependencies, no network, no running app.

var assert = require("assert");
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");

var serverRoot = path.resolve(__dirname, "..");
var chunkPath = path.join(
  serverRoot,
  ".next",
  "static",
  "chunks",
  "app",
  "page-87daa6ca210ab9dc.js"
);
var src = fs.readFileSync(chunkPath, "utf8");

var checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.strictEqual(actual, expected, msg);
  checks++;
}
function countOf(text, needle) {
  var n = 0,
    i = -1;
  while ((i = text.indexOf(needle, i + 1)) >= 0) n++;
  return n;
}
function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// 1) nothing of the fold survives
// ---------------------------------------------------------------------------
[
  "SOCRATOPIA_CLASSROOM_COLLAPSE",
  "SOCRATOPIA_COLLAPSE_CHARS",
  "SOCRATOPIA_COLLAPSE_LABEL",
  "SOCRATOPIA_COLLAPSE_STORE_KEY",
  "socratopia_classroom_expanded_msgs",
  "展开全文",
  "展開全文",
  "Show full text"
].forEach(function (marker) {
  eq(src.indexOf(marker), -1, "the retired fold marker " + marker + " must be absent");
});

// the fold's visual contract is gone with it
eq(src.indexOf("maxHeight:_h"), -1, "the collapsed max-height clip is gone");
eq(
  src.indexOf('background:"linear-gradient(to bottom, rgba(0,0,0,0), var(--bubble-assistant))"'),
  -1,
  "the collapsed fade mask is gone"
);
eq(
  countOf(src, '"socratopia_classroom_expanded_msgs"'),
  0,
  "no localStorage key of the fold is read or written any more"
);

// ---------------------------------------------------------------------------
// 2) extract every balanced `<jsx-runtime>(eQ,{...})` markdown call expression
// ---------------------------------------------------------------------------
function extractCalls(text, needle) {
  var calls = [];
  var i = -1;
  while ((i = text.indexOf(needle, i + 1)) >= 0) {
    var start = i + "(0,a.jsx)".length;
    var depth = 0,
      quote = null,
      end = -1;
    for (var j = start; j < text.length; j++) {
      var ch = text[j];
      if (quote) {
        if (ch === "\\") {
          j++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end < 0) continue;
    calls.push(text.slice(start, end));
  }
  return calls;
}

var EQ_NEEDLE = "(0,a.jsx)(eQ,";
var eqCalls = extractCalls(src, EQ_NEEDLE);
var eqHashes = eqCalls.map(sha256);

// ---------------------------------------------------------------------------
// 3) baseline: every OTHER markdown call site must stay byte-identical, so the
//    retirement is provably limited to the classroom bubble.
// ---------------------------------------------------------------------------
var BASELINE_EQ = {
  "82f2f17f3e5dca587a3e820376091b72a84fd2ded93099d6e9750c91400d7a7f": 5,
  "9a1e95f06e9ce914b1984701bb0c344a7d7740ec55a8161f951986086432c319": 1,
  "519f8f1463a26bc7c77359fa7727563c107f34e2fdc1d0921c7f56acfa1ab1ed": 1,
  "b56343462b370f4ac52dd38e3d20dda26cb5accaa3a15cca323a111b59a961d1": 2,
  "ddb1bd6e013760d3bb5bccb9cbe95f2eaf5457c7d962255683ad6a5eb9252353": 1,
  "5a4f94cd2239c3147d9a64b8e1a36c47d389992f1ffe2304c24ae838c19e4b40": 1,
  "d332b5dacffab9de22d64e64d4182cbf71fe0d96662d62b1c1e5c910ca9ad829": 1,
  "38bf069bc765bcece23615a38f629179a1fd0993be4d84556f791f377ee50795": 4,
  "632298128908db257bc6c6368745c769f2e844fa59e12aa6e41cc452e1da6c06": 1,
  "12790847aabc2cd0207940713ed087b5cea565be9612339086a4333d10ef4f18": 1,
  "55151cdd33aa4c38c93cee6880e2d64a3b2a2f533d354074cb3cc06c1b894bff": 1,
  "a55e31abd4fd43f7f9e33425fa6345c2088ab0aaf417142357da29cdd729651a": 1,
  "27e452910b89c71a506b7b674e30f01d8cacfa9445fd90ad45257136f5c1fc68": 1,
  "64bbc787e0160aae9850523ff7d5525bd304de6c822f31c47cb2d232db4b9aee": 1,
  "1a463e5266e96fa5c0142ad854d827b3086bb71c46719532638ef1f23be7bdd9": 1
};
var baselineTotal = 0;
Object.keys(BASELINE_EQ).forEach(function (hash) {
  baselineTotal += BASELINE_EQ[hash];
  var seen = eqHashes.filter(function (h) {
    return h === hash;
  }).length;
  eq(seen, BASELINE_EQ[hash], "markdown call site " + hash.slice(0, 12) + " must stay byte-identical");
});
eq(baselineTotal, 23, "23 non-classroom markdown call sites are pinned by the baseline");

// ---------------------------------------------------------------------------
// 4) the classroom bubble renders its markdown directly again
// ---------------------------------------------------------------------------
var CLASSROOM = sha256("(eQ,{content:_socContent,...(n?{preserveLineBreaks:!0}:{isStreaming:o,preserveLineBreaks:!0})})");
eq(eqHashes.length, 24, "24 markdown call sites, the same count as before the retirement");
eq(
  eqHashes.filter(function (h) {
    return h === CLASSROOM;
  }).length,
  1,
  "the classroom bubble keeps a single unwrapped markdown call with its original prop branches"
);
ok(
  src.indexOf("let _socMd=(0,a.jsx)(eQ,{content:_socContent") > -1,
  "the classroom markdown node is still built once per message"
);
eq(
  countOf(src, "(0,a.jsx)(SOCRATOPIA_"),
  0,
  "no SOCRATOPIA_* wrapper component wraps the classroom markdown any more"
);
ok(
  src.indexOf("children:[c?_socMd:o?(0,a.jsx)(\"span\",{className:\"text-gray-400 animate-pulse\"") > -1,
  "the assistant branch renders the markdown node directly (no fold wrapper, no ternary slot)"
);
ok(
  src.indexOf("data-msg-id") > -1,
  "the classroom row still carries its data-msg-id"
);

// ---------------------------------------------------------------------------
// 5) the rest of the classroom bubble is untouched by the retirement
// ---------------------------------------------------------------------------
ok(
  src.indexOf("!n&&!o&&c&&!p&&(0,a.jsx)(ty,{text:c})") > -1,
  "the copy button is untouched"
);
ok(
  src.indexOf("el.VOICE_ENABLED&&B&&(0,a.jsx)(tp,{trackId:t.id") > -1,
  "the audio button is untouched"
);
ok(
  src.indexOf('"aria-label":G("chat.retry")') > -1,
  "the retry button is untouched"
);
ok(src.indexOf('children:G("chat.thinkingDot")') > -1, "the thinking dot is untouched");
ok(
  src.indexOf('className:"markdown-content"') > -1,
  "the markdown renderer still emits its markdown-content container"
);

console.log("PASS (" + checks + " checks)");
