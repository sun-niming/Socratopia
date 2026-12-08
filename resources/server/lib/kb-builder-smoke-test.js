"use strict";

// End-to-end smoke test for the KB builder's page-budget handling.
//
// The builder runs as a supervised child process: it asks the parent for
// model answers on fd 3/4 and asks for the publish on fd 5/6.  This test
// plays the mock supervisor, so no network and no LLM cost is involved.
//
// Covered behaviour:
//   - a chunk whose text is larger than the model budget is split into blocks
//     of whole pages, so the tail pages still reach the card model and still
//     produce cards with a truthful source_pages;
//   - a page that is longer than the whole budget is split at sentence
//     boundaries (never in the middle of a sentence, never losing text);
//   - "pages of the chunk that the card model never answered for" makes the
//     chunk retryable instead of silently publishing the hole.

var assert = require("assert");
var childProcess = require("child_process");
var fs = require("fs");
var os = require("os");
var path = require("path");
var readline = require("readline");

var workerPath = path.join(__dirname, "kb-builder.mjs");

function workerEnvironment(root, source, extra) {
  var env = {};
  ["SystemRoot", "WINDIR", "PATH", "PATHEXT", "ComSpec", "TEMP", "TMP", "NODE_PATH"].forEach(function (name) {
    if (process.env[name]) env[name] = process.env[name];
  });
  Object.assign(env, {
    KB_SUPERVISED: "1",
    KB_TEXTBOOK_DIR: root,
    KB_SRC_PATH: source,
    KB_FORMAT: "markdown",
    KB_TITLE: "kb-builder-smoke",
    KB_LANG: "chinese",
    KB_CARD_MODEL: "mock-card-model",
    KB_PAGES_PER_CHUNK: "6",
    KB_MAX_CHUNKS: "10",
    KB_CONCURRENCY: "1",
    KB_CHUNK_RETRIES: "1",
  }, extra || {});
  return env;
}

function userPrompt(payload) {
  var messages = (payload && payload.messages) || [];
  for (var i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === "user") {
      var content = messages[i].content;
      return typeof content === "string" ? content : JSON.stringify(content);
    }
  }
  return "";
}

// The builder wraps the source text between two dashed fences.
function promptBody(prompt) {
  var fence = "原文如下:\n----------------\n";
  var start = prompt.lastIndexOf(fence);
  assert.ok(start >= 0, "the card prompt must carry a source text fence");
  var body = prompt.slice(start + fence.length);
  var end = body.lastIndexOf("\n----------------");
  assert.ok(end >= 0, "the card prompt must close the source text fence");
  return body.slice(0, end);
}

function pageMarkers(prompt) {
  var found = [];
  var re = /\[第(\d+)页\]/g;
  var match;
  while ((match = re.exec(prompt)) !== null) {
    var page = Number(match[1]);
    if (found.indexOf(page) < 0) found.push(page);
  }
  return found;
}

function cardAnswer(prompt) {
  return {
    cards: pageMarkers(prompt).map(function (page) {
      return {
        title: "第" + page + "页的知识点",
        definition: "第" + page + "页的定义说明。",
        key_points: ["要点" + page],
        examples: ["示例" + page],
        misconceptions: [],
        qa_pairs: [{ q: "问题" + page, a: "答案" + page }],
        difficulty: 2,
        prerequisites: [],
        source_pages: [page, page],
        needs_verification: false,
        verify_query: "",
      };
    }),
  };
}

function mapAnswer(prompt) {
  var ids = [];
  var re = /^- (\S+) \| /gm;
  var match;
  while ((match = re.exec(prompt)) !== null) ids.push(match[1]);
  return {
    teaching_sequence: [{
      phase: 1, label: "阶段", card_ids: ids, teach_goal: "按页序讲清本阶段知识点。", branches: [],
    }],
  };
}

function runWorker(root, source, extra, handler) {
  return new Promise(function (resolve, reject) {
    var child = childProcess.spawn(process.execPath, [workerPath], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe"],
      env: workerEnvironment(root, source, extra),
    });
    var stdout = "";
    var stderr = "";
    var cardCalls = [];
    var mapCalls = [];
    var timer = setTimeout(function () {
      child.kill();
      reject(new Error("kb-builder smoke timed out"));
    }, 60000);
    child.stdout.on("data", function (chunk) { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", function (chunk) { stderr += chunk.toString("utf8"); });
    var reader = readline.createInterface({ input: child.stdio[3], crlfDelay: Infinity });
    var publishReader = readline.createInterface({ input: child.stdio[5], crlfDelay: Infinity });
    publishReader.on("line", function (line) {
      var message;
      try { message = JSON.parse(line); } catch (error) { return; }
      if (message.type !== "publish") return;
      try {
        var stage = path.join(root, "knowledge_base.__building__");
        var finalDir = path.join(root, "knowledge_base");
        if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
        if (fs.existsSync(stage)) fs.renameSync(stage, finalDir);
      } catch (error) { /* the assertions below report the missing artifact */ }
      child.stdio[6].write(JSON.stringify({ v: 1, ok: true, value: { sealed: true } }) + "\n");
      // The builder keeps its supervisor pipes open until the parent closes
      // them, so the mock closes both ends here; otherwise the child would
      // linger after the seal instead of exiting.
      try { child.stdio[6].destroy(); } catch (error) { /* already closed */ }
      try { child.stdio[4].destroy(); } catch (error) { /* already closed */ }
    });
    reader.on("line", function (line) {
      var message;
      try { message = JSON.parse(line); } catch (error) { return; }
      if (message.type !== "model") return;
      var prompt = userPrompt(message.payload);
      var isMap = prompt.indexOf("teaching_sequence") >= 0;
      if (isMap) mapCalls.push(prompt); else cardCalls.push(prompt);
      var answer = handler ? handler(prompt, isMap, cardCalls) : (isMap ? mapAnswer(prompt) : cardAnswer(prompt));
      if (answer && answer.__fail) {
        child.stdio[4].write(JSON.stringify({ v: 1, id: message.id, ok: false, error: answer.__fail }) + "\n");
        return;
      }
      child.stdio[4].write(JSON.stringify({ v: 1, id: message.id, ok: true, value: { content: JSON.stringify(answer) } }) + "\n");
    });
    child.on("error", function (error) { clearTimeout(timer); reject(error); });
    child.on("close", function (code) {
      clearTimeout(timer);
      try { reader.close(); publishReader.close(); } catch (error) { /* already closed */ }
      resolve({ code: code, stdout: stdout, stderr: stderr, cardCalls: cardCalls, mapCalls: mapCalls });
    });
  });
}

function pad(value) {
  return String(value).padStart(4, "0");
}

function pageText(page, sentences) {
  var parts = ["BEGIN_PAGE_" + page];
  for (var i = 1; i <= sentences; i++) parts.push("句子" + pad(i) + "第" + page + "页的知识内容。");
  parts.push("END_PAGE_" + page);
  return parts.join("");
}

function markdownSource(pages) {
  return pages.map(function (page) {
    return "# Page " + page.number + "\n" + page.text;
  }).join("\n");
}

function readCards(root) {
  var dir = path.join(root, "knowledge_base", "cards");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(function (name) { return name.endsWith(".json"); }).map(function (name) {
    return JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  });
}

function readStatus(root) {
  var file = path.join(root, "knowledge_base", "build_status.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

async function runCase(options) {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-builder-smoke-"));
  var source = path.join(root, "source.md");
  try {
    fs.writeFileSync(source, markdownSource(options.pages), "utf8");
    var result = await runWorker(root, source, options.env, options.handler);
    return {
      root: root,
      result: result,
      cards: readCards(root),
      status: readStatus(root),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// --- case 1: a chunk larger than the budget must still card its tail pages ---
async function caseBudgetSplit() {
  var pages = [];
  for (var page = 1; page <= 4; page++) pages.push({ number: page, text: pageText(page, 200) });
  var run = await runCase({ pages: pages, env: { KB_CARD_MAXINPUT: "8000" } });
  assert.strictEqual(run.result.code, 0, "the builder must finish cleanly\n" + run.result.stderr);
  var seen = [];
  run.result.cardCalls.forEach(function (prompt) {
    pageMarkers(prompt).forEach(function (page) { if (seen.indexOf(page) < 0) seen.push(page); });
  });
  assert.deepStrictEqual(seen, [1, 2, 3, 4],
    "every page of an oversized chunk must reach the card model (tail pages included)");
  assert.strictEqual(run.result.cardCalls.length, 2,
    "an oversized chunk is sent as several whole-page blocks instead of one truncated blob");
  // No page may be cut in the middle: a block body must contain the complete
  // text of every page it carries.
  run.result.cardCalls.forEach(function (prompt) {
    var body = promptBody(prompt);
    pageMarkers(prompt).forEach(function (page) {
      assert.ok(body.indexOf("BEGIN_PAGE_" + page) >= 0, "block body must contain the start of page " + page);
      assert.ok(body.indexOf("END_PAGE_" + page) >= 0, "block body must contain the end of page " + page);
    });
  });
  var cited = run.cards.map(function (card) { return card.source_pages; });
  assert.ok(cited.some(function (range) { return range[0] === 3 && range[1] === 3; }),
    "the tail page 3 must produce a card citing page 3");
  assert.ok(cited.some(function (range) { return range[0] === 4 && range[1] === 4; }),
    "the tail page 4 must produce a card citing page 4");
  run.cards.forEach(function (card) {
    assert.ok(Array.isArray(card.source_pages) && card.source_pages.length === 2,
      "every card keeps a source_pages range");
    assert.ok(card.source_pages[0] >= 1 && card.source_pages[1] <= 4,
      "source_pages must stay inside the source page range");
    assert.ok(typeof card.concept_id === "string" && card.concept_id.length > 0, "cards keep their concept_id");
    assert.ok(typeof card.difficulty === "number", "cards keep their difficulty");
    assert.strictEqual(card.needs_verification, false, "cards keep needs_verification");
  });
  assert.ok(run.status, "the builder must write build_status.json");
  assert.strictEqual(run.status.state, "done", "a fully covered build stays activatable");
  assert.strictEqual(run.status.activationEligible, true);
  assert.strictEqual(run.status.pageCoverageRatio, 1, "every source page carries a card");
  var chunkDone = (run.status.log || []).filter(function (event) { return event.type === "chunk_done"; });
  assert.strictEqual(chunkDone.length, 1);
  assert.strictEqual(chunkDone[0].blockCount, 2, "the build log records how many blocks the chunk was split into");
  assert.deepStrictEqual(chunkDone[0].missingPages, [], "no page may be left unsent");
  assert.deepStrictEqual(chunkDone[0].unansweredPages, [], "no page may be left unanswered");
}

// --- case 2: one page longer than the whole budget is split at boundaries ---
async function caseLongPageSplit() {
  var text = pageText(1, 120);
  var run = await runCase({
    pages: [{ number: 1, text: text }],
    env: { KB_CARD_MAXINPUT: "600" },
  });
  assert.strictEqual(run.result.code, 0, "the builder must finish cleanly\n" + run.result.stderr);
  assert.ok(run.result.cardCalls.length >= 2,
    "a page longer than the budget is split into several blocks");
  var pieces = run.result.cardCalls.map(function (prompt) {
    var body = promptBody(prompt);
    var marker = body.indexOf("[第1页]\n");
    assert.ok(marker >= 0, "every sub-block keeps the page marker");
    return body.slice(marker + "[第1页]\n".length);
  });
  pieces.forEach(function (piece, index) {
    assert.ok(piece.length > 0, "every sub-block carries text");
    if (index < pieces.length - 1) {
      assert.ok(/。$/.test(piece.trim()), "a sub-block must end at a sentence boundary, not mid-sentence");
      assert.ok(/^句子/.test(pieces[index + 1].trim()), "the next sub-block must start at a sentence boundary");
    }
  });
  assert.ok(pieces[0].indexOf("BEGIN_PAGE_1") >= 0 && pieces[0].indexOf("BEGIN_PAGE_1") < 20,
    "the first sub-block starts at the page start");
  assert.ok(pieces[pieces.length - 1].indexOf("END_PAGE_1") >= 0, "the last sub-block reaches the page end");
  var joined = pieces.join("");
  assert.ok(joined.indexOf(text) >= 0,
    "splitting a long page must not lose or duplicate any text");
  assert.strictEqual(joined.replace(/^# Page 1\n/, ""), text,
    "the sub-blocks of a page must rebuild the page text exactly");
  var cited = run.cards.map(function (card) { return card.source_pages; });
  assert.ok(cited.length >= 2, "the split page produces a card per sub-block");
  cited.forEach(function (range) {
    assert.deepStrictEqual(range, [1, 1], "every sub-block of a page keeps the same page number");
  });
}

// --- case 3: a page the model never answered for makes the chunk retryable ---
async function caseVisibilityGapRetry() {
  var pages = [];
  for (var page = 1; page <= 4; page++) pages.push({ number: page, text: pageText(page, 200) });
  var attempts = 0;
  var run = await runCase({
    pages: pages,
    env: { KB_CARD_MAXINPUT: "8000" },
    handler: function (prompt, isMap) {
      if (isMap) return mapAnswer(prompt);
      attempts++;
      // The first card request of the first block fails; the retry must
      // recover it instead of publishing the chunk with a hole.
      if (attempts === 1) return { __fail: "mock_card_failure" };
      return cardAnswer(prompt);
    },
  });
  var retries = (run.status.log || []).filter(function (event) { return event.type === "chunk_retry"; });
  assert.strictEqual(retries.length, 1, "a chunk with an unanswered page must be retried");
  assert.strictEqual(retries[0].reason, "page_visibility_gap",
    "the retry reason must name the page visibility gap");
  assert.ok(retries[0].unansweredPages.length > 0, "the retry records which pages were unanswered");
  var seen = [];
  run.result.cardCalls.forEach(function (prompt) {
    pageMarkers(prompt).forEach(function (page) { if (seen.indexOf(page) < 0) seen.push(page); });
  });
  assert.deepStrictEqual(seen, [1, 2, 3, 4], "the retry must resend the whole chunk");
  assert.strictEqual(run.status.state, "done", "the recovered build is activatable");
  assert.strictEqual(run.status.activationEligible, true);
  assert.strictEqual(run.status.pageCoverageRatio, 1, "the recovered build covers every page");
}

// --- case 4: the old whole-block truncation must be gone ---
function caseNoTruncationLeft() {
  var source = fs.readFileSync(workerPath, "utf8");
  assert.strictEqual(source.includes("body = body.slice(0, CARD.maxInput)"), false,
    "the builder must not cut a chunk body with slice()");
  assert.strictEqual(source.includes("[原文过长,已截断]"), false,
    "the truncation marker must be gone");
  assert.ok(source.includes("planChunkBlocks"), "the builder plans whole-page blocks");
  assert.ok(source.includes("page_visibility_gap"), "the builder retries chunks with a page visibility gap");
  assert.ok(source.includes("splitPageText"), "an oversized page is split at text boundaries");
}

async function main() {
  await caseBudgetSplit();
  await caseLongPageSplit();
  await caseVisibilityGapRetry();
  caseNoTruncationLeft();
  console.log("KB Builder page-budget smoke: PASS");
}

main().catch(function (error) {
  console.error(error.stack || error);
  process.exitCode = 1;
});
