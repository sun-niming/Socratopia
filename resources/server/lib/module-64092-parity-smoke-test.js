"use strict";

// Parity lock for all 6 compiled copies of module 64092 (callLLM) and all
// [direct-llm-cache] telemetry sites across resources/server/.
//
// Run: node resources/server/lib/module-64092-parity-smoke-test.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SERVER_ROOT = path.join(__dirname, "..");

const MODULE_64092_FILES = [
  ".next/server/chunks/1576.js",
  ".next/server/chunks/4092.js",
  ".next/server/app/api/flashcard/route.js",
  ".next/server/app/api/concept-summary/route.js",
  ".next/server/app/api/companion/reconcile-persona/route.js",
  ".next/server/app/api/custom-companions/merge-persona/route.js"
];

const DIRECT_CACHE_FILES = [
  "server.js",
  "lib/kb-builder.mjs",
  "lib/close-reading/excerpt-reader-coordinator.js",
  "lib/close-reading/vision-transcriber.js",
  ".next/server/app/api/chat/route.js",
  ".next/server/app/api/groupchat/route.js",
  ".next/server/app/api/practice/route.js",
  ".next/server/app/api/adaptive-concept-graph/route.js",
  ".next/server/app/api/adaptive-diagnosis/route.js"
];

function extract64092(source, label) {
  const idx = source.indexOf("64092:");
  assert(idx >= 0, label + ": missing module 64092");
  const end = source.indexOf("[callLLM-cache]", idx);
  assert(end >= 0, label + ": missing [callLLM-cache] inside module 64092");
  return source.slice(idx, end + 420);
}

for (const rel of MODULE_64092_FILES) {
  const full = path.join(SERVER_ROOT, rel);
  const src = fs.readFileSync(full, "utf8");
  const chunk = extract64092(src, rel);

  assert(
    chunk.includes('gemini:"gemini-3.5-flash"'),
    rel + ": module 64092 must default gemini to gemini-3.5-flash"
  );
  assert(
    chunk.includes('"openai"===a||"gpt"===a?"gpt":"deepseek"===a||"gemini"===a||"other"===a?"other":""'),
    rel + ": module 64092 provider normalizer h(a) drifted"
  );
  assert(
    chunk.includes("keys[u.apiKeyGroup]") && chunk.includes("u.baseUrl||s.endpoint"),
    rel + ": module 64092 must support apiKeys[apiKeyGroup] and s.endpoint fallback"
  );
  assert(
    chunk.includes("a.baseURL&&(q.baseURL=a.baseURL,q.apiKey=c||q.apiKey,q.isHosted=!1)"),
    rel + ": module 64092 must honor explicit a.baseURL override"
  );
  assert(
    chunk.includes("global.__SOCRATOPIA_SET__"),
    rel + ": module 64092 must fall back to __SOCRATOPIA_SET__ model when d is omitted"
  );
  assert(
    chunk.includes("cacheHitTokens:i.usage.prompt_cache_hit_tokens||0") &&
      chunk.includes("cacheMissTokens:i.usage.prompt_cache_miss_tokens||0"),
    rel + ": module 64092 [callLLM-cache] must log DeepSeek cacheHitTokens & cacheMissTokens"
  );
}

for (const rel of DIRECT_CACHE_FILES) {
  const full = path.join(SERVER_ROOT, rel);
  const src = fs.readFileSync(full, "utf8");
  const idx = src.indexOf("[direct-llm-cache]");
  assert(idx >= 0, rel + ": missing [direct-llm-cache]");
  const slice = src.slice(idx, idx + 400);
  assert(
    slice.includes("cacheHitTokens") && slice.includes("prompt_cache_hit_tokens"),
    rel + ": [direct-llm-cache] missing cacheHitTokens"
  );
  assert(
    slice.includes("cacheMissTokens") && slice.includes("prompt_cache_miss_tokens"),
    rel + ": [direct-llm-cache] missing cacheMissTokens"
  );
}

console.log(
  "module-64092 parity smoke: PASS (" +
    MODULE_64092_FILES.length +
    " module copies + " +
    DIRECT_CACHE_FILES.length +
    " direct cache sites verified)"
);
