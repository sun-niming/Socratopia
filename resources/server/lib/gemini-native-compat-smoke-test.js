// gemini-native-compat-smoke-test.js — self-contained zero-network tests for lib/gemini-native-compat.js.
// Uses stubbed baseFetch / globalThis.fetch so no TCP socket connects are attempted.
// Run: node <this file>
"use strict";

var assert = require("assert");
var compat = require("./gemini-native-compat.js");

var results = [];
function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(function () { results.push(["PASS", name]); })
    .catch(function (e) { results.push(["FAIL", name + " :: " + (e && e.stack ? e.message : e)]); });
}

async function main() {
  await t("isGeminiNativeRequest detects generativelanguage and gemini-on-googleapis chat/completions", function () {
    assert.strictEqual(
      compat.isGeminiNativeRequest("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {}),
      true
    );
    assert.strictEqual(
      compat.isGeminiNativeRequest("https://proxy.googleapis.com/v1/chat/completions", { model: "gemini-3.8-flash" }),
      true
    );
    assert.strictEqual(
      compat.isGeminiNativeRequest("https://proxy.googleapis.com/v1/chat/completions", { model: "gpt-5.6" }),
      false
    );
    assert.strictEqual(
      compat.isGeminiNativeRequest("https://generativelanguage.googleapis.com/v1beta/models", { model: "gemini-3.8-flash" }),
      false
    );
    assert.strictEqual(
      compat.isGeminiNativeRequest("https://api.deepseek.com/v1/chat/completions", { model: "gemini-3.8-flash" }),
      false
    );
    assert.strictEqual(compat.isGeminiNativeRequest("not-a-url", { model: "gemini-3.8-flash" }), false);
  });

  await t("chatRequestToGeminiNative maps reasoning_effort, thinking.disabled, response_format, and image truncation", function () {
    var rLow = compat.chatRequestToGeminiNative({
      model: "gemini-3.8-flash",
      reasoning_effort: "low",
      max_completion_tokens: 512,
      temperature: 0.4,
      top_p: 0.9,
      stop: "END",
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "System A" },
        { role: "developer", content: [{ type: "text", text: "System B" }] },
        { role: "user", content: "Hello" },
        { role: "user", content: "Second user line" },
        { role: "assistant", content: "Model reply" }
      ]
    });
    assert.strictEqual(rLow.systemText, "System A\n\nSystem B");
    assert.strictEqual(rLow.nativeBody.contents.length, 2);
    assert.strictEqual(rLow.nativeBody.contents[0].role, "user");
    assert.deepStrictEqual(rLow.nativeBody.contents[0].parts, [{ text: "Hello" }, { text: "Second user line" }]);
    assert.strictEqual(rLow.nativeBody.contents[1].role, "model");
    assert.deepStrictEqual(rLow.nativeBody.generationConfig.thinkingConfig, { thinkingLevel: "LOW" });
    assert.strictEqual(rLow.nativeBody.generationConfig.responseMimeType, "application/json");
    assert.strictEqual(rLow.nativeBody.generationConfig.maxOutputTokens, 512);
    assert.deepStrictEqual(rLow.nativeBody.generationConfig.stopSequences, ["END"]);

    var rNone = compat.chatRequestToGeminiNative({ model: "gemini-3.8-flash", reasoning_effort: "none", messages: [] });
    assert.deepStrictEqual(rNone.nativeBody.generationConfig.thinkingConfig, { thinkingBudget: 0 });

    var rMax = compat.chatRequestToGeminiNative({ model: "gemini-3.8-flash", reasoning_effort: "max", messages: [] });
    assert.deepStrictEqual(rMax.nativeBody.generationConfig.thinkingConfig, { thinkingLevel: "HIGH" });

    var rDisabled = compat.chatRequestToGeminiNative({
      model: "gemini-3.8-flash",
      thinking: { type: "disabled" },
      response_format: { type: "json_schema", json_schema: { schema: { type: "object", properties: { a: { type: "string" } } } } },
      messages: []
    });
    assert.deepStrictEqual(rDisabled.nativeBody.generationConfig.thinkingConfig, { thinkingBudget: 0 });
    assert.strictEqual(rDisabled.nativeBody.generationConfig.responseMimeType, "application/json");
    assert.deepStrictEqual(rDisabled.nativeBody.generationConfig.responseSchema, { type: "object", properties: { a: { type: "string" } } });

    // Image truncation: MAX_RECENT_IMAGE_MESSAGES = 2 (keeps images only in last 2 image-bearing turns)
    var rImages = compat.chatRequestToGeminiNative({
      model: "gemini-3.8-flash",
      messages: [
        { role: "user", content: [{ type: "text", text: "p1" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] },
        { role: "assistant", content: "ok1" },
        { role: "user", content: [{ type: "text", text: "p2" }, { type: "image_url", image_url: "https://example.test/p2.png" }] },
        { role: "assistant", content: "ok2" },
        { role: "user", content: [{ type: "text", text: "p3" }, { type: "image_url", image_url: { url: "data:image/png;base64,CCC" } }] },
        { role: "assistant", content: "ok3" },
        { role: "user", content: [{ type: "text", text: "p4" }, { type: "image_url", image_url: { url: "data:image/png;base64,DDD" } }] }
      ]
    });
    var c = rImages.nativeBody.contents;
    assert.deepStrictEqual(c[0].parts, [{ text: "p1" }, { text: "[历史图片已省略 x1]" }]);
    assert.deepStrictEqual(c[2].parts, [{ text: "p2" }, { text: "[历史图片已省略 x1]" }]);
    assert.ok(c[4].parts.some(function (p) { return p.inlineData && p.inlineData.data === "CCC"; }));
    assert.ok(c[6].parts.some(function (p) { return p.inlineData && p.inlineData.data === "DDD"; }));
  });

  await t("geminiJsonToChat converts parts, thought, finishReason, and usageMetadata", function () {
    var out = compat.geminiJsonToChat({
      candidates: [{
        content: {
          parts: [
            { text: "step 1 ", thought: true },
            { text: "final answer" }
          ]
        },
        finishReason: "MAX_TOKENS"
      }],
      usageMetadata: {
        promptTokenCount: 100,
        candidatesTokenCount: 20,
        thoughtsTokenCount: 10,
        totalTokenCount: 130,
        cachedContentTokenCount: 80
      }
    }, "gemini-3.8-flash");
    assert.strictEqual(out.object, "chat.completion");
    assert.strictEqual(out.model, "gemini-3.8-flash");
    assert.strictEqual(out.choices[0].message.role, "assistant");
    assert.strictEqual(out.choices[0].message.content, "final answer");
    assert.strictEqual(out.choices[0].message.reasoning_content, "step 1 ");
    assert.strictEqual(out.choices[0].finish_reason, "length");
    assert.deepStrictEqual(out.usage, {
      prompt_tokens: 100,
      completion_tokens: 30,
      total_tokens: 130,
      prompt_tokens_details: { cached_tokens: 80 },
      completion_tokens_details: { reasoning_tokens: 10 }
    });
  });

  await t("geminiStreamToChat translates SSE chunks and appends [DONE]", async function () {
    var enc = new TextEncoder();
    var sseChunks = [
      'data: {"candidates":[{"content":{"parts":[{"text":"think","thought":true}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"hello "}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"world"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2,"totalTokenCount":12}}\n\n'
    ];
    // Split mid-line to exercise buffering across chunks
    var combined = sseChunks.join("");
    var cut = Math.floor(combined.length / 2);
    var src = new ReadableStream({
      start: function (controller) {
        controller.enqueue(enc.encode(combined.slice(0, cut)));
        controller.enqueue(enc.encode(combined.slice(cut)));
        controller.close();
      }
    });
    var chatStream = compat.geminiStreamToChat(new Response(src), "gemini-3.8-flash");
    var rawOut = await new Response(chatStream).text();
    var dataLines = rawOut.split("\n").map(function (l) { return l.trim(); }).filter(function (l) { return l.startsWith("data:"); });
    assert.strictEqual(dataLines[dataLines.length - 1], "data: [DONE]");
    var objs = dataLines.slice(0, -1).map(function (l) { return JSON.parse(l.slice(5).trim()); });
    assert.strictEqual(objs.length, 3);
    assert.strictEqual(objs[0].object, "chat.completion.chunk");
    assert.strictEqual(objs[0].choices[0].delta.reasoning_content, "think");
    assert.strictEqual(objs[1].choices[0].delta.content, "hello ");
    assert.strictEqual(objs[2].choices[0].delta.content, "world");
    assert.strictEqual(objs[2].choices[0].finish_reason, "stop");
    assert.strictEqual(objs[2].usage.total_tokens, 12);
  });

  await t("cachedContents creation, reuse, 404 fallback, and non-Gemini passthrough via stubbed baseFetch", async function () {
    compat.clearCacheForTests();
    var calls = [];
    var failNextCachedGenerate = false;

    var baseFetch = async function (url, init) {
      calls.push({ url: String(url), init: init });
      if (String(url).indexOf("/cachedContents") >= 0) {
        return new Response(JSON.stringify({
          name: "cachedContents/cc-123",
          expireTime: new Date(Date.now() + 3600 * 1000).toISOString()
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (String(url).indexOf(":generateContent") >= 0) {
        var reqBody = JSON.parse(init.body);
        if (failNextCachedGenerate && reqBody.cachedContent) {
          failNextCachedGenerate = false;
          return new Response(JSON.stringify({ error: { message: "cachedContent cachedContents/cc-123 not found" } }), {
            status: 404,
            headers: { "content-type": "application/json" }
          });
        }
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: reqBody.cachedContent ? "from-cache" : "inline-fallback" }] }, finishReason: "STOP" }]
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("passthrough:" + url, { status: 200 });
    };

    var silentLogger = { warn: function () {}, log: function () {} };
    var nativeFetch = compat.createGeminiNativeFetch(baseFetch, silentLogger);

    // Non-Gemini URL passes straight through
    var pt = await nativeFetch("https://api.deepseek.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] })
    });
    assert.strictEqual(await pt.text(), "passthrough:https://api.deepseek.com/v1/chat/completions");

    // Missing API key returns 401 without calling baseFetch
    var countBeforeNoKey = calls.length;
    var noKey = await nativeFetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gemini-3.8-flash", messages: [{ role: "user", content: "hi" }] })
    });
    assert.strictEqual(noKey.status, 401);
    assert.strictEqual(calls.length, countBeforeNoKey);

    var staticSys = "S".repeat(1500);
    var sysPrompt = staticSys + "\n\n---\n\n<!--CTX_RESOURCE_BOUNDARY-->\nDynamic note";
    var chatReqInit = {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-gem-key" },
      body: JSON.stringify({
        model: "gemini-3.8-flash",
        messages: [
          { role: "system", content: sysPrompt },
          { role: "user", content: "Question 1" }
        ]
      })
    };

    // 1st call creates cachedContents and uses cachedContent
    var res1 = await nativeFetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", chatReqInit);
    assert.strictEqual(res1.status, 200);
    var json1 = await res1.json();
    assert.strictEqual(json1.choices[0].message.content, "from-cache");
    var cachePosts1 = calls.filter(function (c) { return c.url.indexOf("/cachedContents") >= 0; });
    assert.strictEqual(cachePosts1.length, 1);
    var gen1Body = JSON.parse(calls[calls.length - 1].init.body);
    assert.strictEqual(gen1Body.cachedContent, "cachedContents/cc-123");
    assert.strictEqual(gen1Body.systemInstruction, undefined);
    assert.ok(gen1Body.contents[0].parts[0].text.indexOf("[Context]") === 0);

    // 2nd call reuses cachedContents without another POST to /cachedContents
    var res2 = await nativeFetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", chatReqInit);
    assert.strictEqual(res2.status, 200);
    var json2 = await res2.json();
    assert.strictEqual(json2.choices[0].message.content, "from-cache");
    var cachePosts2 = calls.filter(function (c) { return c.url.indexOf("/cachedContents") >= 0; });
    assert.strictEqual(cachePosts2.length, 1);

    // 3rd call hits 404 on cachedContent -> clears cache entry and falls back to inline systemInstruction
    failNextCachedGenerate = true;
    var res3 = await nativeFetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", chatReqInit);
    assert.strictEqual(res3.status, 200);
    var json3 = await res3.json();
    assert.strictEqual(json3.choices[0].message.content, "inline-fallback");
    var fallbackBody = JSON.parse(calls[calls.length - 1].init.body);
    assert.strictEqual(fallbackBody.cachedContent, undefined);
    assert.ok(fallbackBody.systemInstruction && fallbackBody.systemInstruction.parts[0].text.indexOf(staticSys) === 0);
  });

  await t("installGlobalGeminiNative is idempotent and does not double-wrap globalThis.fetch", function () {
    var origFetch = globalThis.fetch;
    var prevMark = globalThis.__SOCRATOPIA_GEMINI_NATIVE_INSTALLED__;
    try {
      delete globalThis.__SOCRATOPIA_GEMINI_NATIVE_INSTALLED__;
      var stub = async function () { return new Response("ok"); };
      globalThis.fetch = stub;

      assert.strictEqual(compat.installGlobalGeminiNative(), true);
      var wrappedOnce = globalThis.fetch;
      assert.notStrictEqual(wrappedOnce, stub);
      assert.strictEqual(globalThis.__SOCRATOPIA_GEMINI_NATIVE_INSTALLED__, true);

      assert.strictEqual(compat.installGlobalGeminiNative(), false);
      assert.strictEqual(globalThis.fetch, wrappedOnce);
    } finally {
      globalThis.fetch = origFetch;
      if (prevMark === undefined) delete globalThis.__SOCRATOPIA_GEMINI_NATIVE_INSTALLED__;
      else globalThis.__SOCRATOPIA_GEMINI_NATIVE_INSTALLED__ = prevMark;
    }
  });

  await t("postChatCompletionsJson invokes options.onResponse callback", async function () {
    var origFetch = globalThis.fetch;
    var observed = null;
    globalThis.fetch = async function () {
      return new Response(JSON.stringify({
        candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      var res = await compat.postChatCompletionsJson(
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        { model: "gemini-3.5-flash", messages: [{ role: "user", content: "hi" }] },
        {
          headers: { Authorization: "Bearer test-key" },
          onResponse: function (info) { observed = info; }
        }
      );
      assert.strictEqual(res.choices[0].message.content, "ok");
      assert.ok(observed, "onResponse callback must be invoked");
      assert.strictEqual(observed.status, 200);
      assert.strictEqual(observed.statusCode, 200);
      assert.strictEqual(observed.protocol, "gemini-native");
      assert.strictEqual(observed.stage, "gemini-native");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  var failed = results.filter(function (r) { return r[0] === "FAIL"; });
  results.forEach(function (r) { console.log(r[0] + " " + r[1]); });
  if (failed.length) {
    console.error(failed.length + " FAILED");
    process.exit(1);
  }
  console.log("ALL PASS (" + results.length + ")");
}

main().catch(function (e) {
  console.error("FAIL harness: " + (e && e.stack || e));
  process.exit(1);
});
