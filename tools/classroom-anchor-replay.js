"use strict";
/**
 * classroom-anchor-replay.js — the classroom replay (same-textbook A/B re-test).
 *
 * It rebuilds the audit's baseline seed in a sandbox (never touching the live
 * user data), freezes the reading-state MANIFEST (freezing only progress_state
 * is not enough: auto-advance.recover() rewrites the seed from the manifest
 * at boot), then drives real metered turns against the real server and prints
 * every round as it happens.
 *
 * The turns are METERED: every round is a paid model call. Use `--check` for a
 * free dry run (it freezes the seed and boots the server, but sends no turn).
 *
 * Usage: node tools/classroom-anchor-replay.js [--rounds N] [--check]
 *
 * Overridable: SOCRATOPIA_LIVE_ROOT (live user data to copy from),
 * DSH_AB_PORT, DSH_AB_PROFILE / DSH_AB_WORLD / DSH_AB_TEXTBOOK,
 * DSH_AB_SOURCE_CONVERSATION, DSH_AB_SEED_PAGE, DSH_AB_SEED_CONCEPT.
 *
 * DSH_AB_SERVER_DIR / DSH_AB_CONTENT_ROOT / DSH_AB_SCRATCH_DIR / DSH_AB_API_KEY
 * point the same harness at a staged release tree (e.g. win-unpacked/resources/server)
 * instead of the live source tree, and can force a throwaway provider key so the
 * window-assembly evidence can be collected without spending anything.
 *
 * DSH_AB_PROVIDER names the provider the request body carries ("deepseek" by
 * default). Set it to an empty string to omit the field entirely, so the server
 * resolves the teaching model from set.json instead — that is how the adaptive
 * model family (and with it the L2 window) gets selected.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const { fork } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const SERVER_DIR = process.env.DSH_AB_SERVER_DIR || path.join(REPO, "resources", "server");
const SERVER_JS = path.join(SERVER_DIR, "server.js");
const LIVE_ROOT =
  process.env.SOCRATOPIA_LIVE_ROOT ||
  path.join(process.env.APPDATA || path.join(REPO, ".appdata"), "socratopia", "project-data");
const CONTENT_ROOT = process.env.DSH_AB_CONTENT_ROOT || path.join(REPO, "resources", "bundled-content");
const SCRATCH_DIR = process.env.DSH_AB_SCRATCH_DIR || path.join(REPO, "tmp", "classroom-anchor-replay");
const SANDBOX = path.join(SCRATCH_DIR, "replay-sandbox", "project-data");
const PORT = Number(process.env.DSH_AB_PORT || 39473);
const PROFILE = process.env.DSH_AB_PROFILE || "uolmzgq8";
const WORLD = process.env.DSH_AB_WORLD || "KU";
const TEXTBOOK = process.env.DSH_AB_TEXTBOOK || "KUnc";
const ACCOUNT = "local";
const SOURCE_CONVERSATION = process.env.DSH_AB_SOURCE_CONVERSATION || "V7yEQVyMghRk-kYT4u42v";
const SLOT = "npc_c";
const SEED_PAGE = Number(process.env.DSH_AB_SEED_PAGE || 59);
const SEED_CONCEPT = process.env.DSH_AB_SEED_CONCEPT || "194_序列模式与扩展解包";
const NEW_CONVERSATION = "anchor-replay-" + Date.now();
const LOG_DIR = SCRATCH_DIR;
const LOG_FILE = path.join(LOG_DIR, "anchor-replay-server.log");
const OUT_FILE = path.join(LOG_DIR, "anchor-replay.json");

// The chat route refuses a turn without an apiKey in the body (it validates
// before set.json's weak role can supply one). Use the live provider key —
// the same key and endpoint the running app uses.
const LIVE_SETTINGS = JSON.parse(fs.readFileSync(path.join(REPO, "resources", "settings.json"), "utf8"));
const LIVE_API_KEY =
  process.env.DSH_AB_API_KEY ||
  (LIVE_SETTINGS.apiKeys && LIVE_SETTINGS.apiKeys[((LIVE_SETTINGS.gpt || {}).apiKeyGroup || "codex")]) ||
  (LIVE_SETTINGS.gpt || {}).apiKey ||
  "";
const PROVIDER = process.env.DSH_AB_PROVIDER === undefined ? "deepseek" : process.env.DSH_AB_PROVIDER;

const LEARNER_TURNS = [
  "继续讲第 59 页这一节，讲完我们往下走。",
  "好，继续往下讲。",
  "我懂了，那下一页讲什么？",
  "接着讲下一页吧。",
];

function log(line) {
  console.log(line);
}

function copyTree(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyTree(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), "utf8");
}

function worldDir(root) {
  return path.join(root, "accounts", ACCOUNT, "profiles", PROFILE, "worlds", WORLD);
}

/** Copy the live world into the sandbox and add the new conversation file. */
function buildSandbox() {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  const live = worldDir(LIVE_ROOT);
  const box = worldDir(SANDBOX);
  fs.mkdirSync(box, { recursive: true });
  for (const entry of fs.readdirSync(live)) {
    if (entry === "textbooks") continue;
    copyTree(path.join(live, entry), path.join(box, entry));
  }
  // textbook_index.json lives in <world>/textbooks/, next to the textbook dir.
  const liveBooks = path.join(live, "textbooks");
  const boxBooks = path.join(box, "textbooks");
  fs.mkdirSync(boxBooks, { recursive: true });
  for (const entry of fs.readdirSync(liveBooks)) {
    const src = path.join(liveBooks, entry);
    if (fs.statSync(src).isDirectory()) continue;
    fs.copyFileSync(src, path.join(boxBooks, entry));
  }
  copyTree(path.join(liveBooks, TEXTBOOK), path.join(boxBooks, TEXTBOOK));

  // The source chat (its character is the companion slot id).
  const sourceChatFile = path.join(box, "chats", SOURCE_CONVERSATION + ".json");
  const sourceChat = fs.existsSync(sourceChatFile) ? readJson(sourceChatFile) : {};
  const chatFile = path.join(box, "chats", NEW_CONVERSATION + ".json");
  writeJson(chatFile, {
    id: NEW_CONVERSATION,
    createdAt: new Date().toISOString(),
    character: SLOT,
    title: sourceChat.title || "课堂回放",
    messages: [],
    worldId: WORLD,
    profileId: PROFILE,
    textbookTitle: sourceChat.textbookTitle || "",
    textbookId: TEXTBOOK,
  });
  return { box, sourceChat, chatFile };
}

/** The concept ids that come before the seeded one (they stay completed). */
function completedBefore(seedConceptId, kbIndex) {
  const seedNum = Number(String(seedConceptId).split("_")[0]);
  const cards = Array.isArray(kbIndex) ? kbIndex : (kbIndex.cards || kbIndex.concepts || []);
  const ids = [];
  for (const card of cards) {
    const id = String((card && (card.concept_id || card.conceptId || card.id)) || "");
    const num = Number(id.split("_")[0]);
    if (!isFinite(num) || num >= seedNum) continue;
    ids.push({ id: id, title: String((card && (card.title || card.name)) || "") });
  }
  return ids;
}

/**
 * Freeze the reading state: the manifest owner entry, the textbook
 * progress_state.json and the textbook index must all agree, otherwise
 * auto-advance.recover() repairs the projection and the anchor starts
 * somewhere else than the seed.
 */
function freezeSeed(box) {
  const textbookDir = path.join(box, "textbooks", TEXTBOOK);
  const stateDir = path.join(textbookDir, ".reading-state-v2");
  const pointerFile = path.join(stateDir, "current-pointer.json");
  const pointer = readJson(pointerFile);
  const manifestFile = path.join(stateDir, "generations", pointer.manifest);
  const manifest = readJson(manifestFile);

  const kbIndex = readJson(path.join(textbookDir, "knowledge_base", "index.json"));
  const done = completedBefore(SEED_CONCEPT, kbIndex);
  const doneIds = done.map((entry) => entry.id);
  const doneTitles = done.map((entry) => entry.title).filter(Boolean);

  const ownerId = manifest.owner && manifest.owner.conversationId;
  // The manifest keeps one entry per conversation under `conversations`.
  const conversations = manifest.conversations || (manifest.conversations = {});
  const ownerEntry = conversations[ownerId] || {};
  // drop stray top-level entries a previous freeze may have left behind
  Object.keys(manifest).forEach((key) => {
    if (["schemaVersion", "stateGeneration", "scope", "owner", "conversations", "createdAt", "updatedAt"].indexOf(key) < 0) delete manifest[key];
  });
  ownerEntry.lastTaughtPage = SEED_PAGE;
  ownerEntry.activeConceptId = SEED_CONCEPT;
  ownerEntry.structuredTeachingProgress = true;
  ownerEntry.structuredStallWarned = false;
  ownerEntry.pendingAdvance = null;
  ownerEntry.completedConceptIds = doneIds;
  ownerEntry.completedTitles = doneTitles;
  ownerEntry.taughtCursor = {
    chunkId: "concept-" + SEED_CONCEPT.split("_")[0],
    ordinal: SEED_PAGE,
    startPage: SEED_PAGE,
    endPage: SEED_PAGE,
    status: "active",
    ready: true,
  };
  ownerEntry.projectionStatus = "clean";
  ownerEntry.projectionProgress = Object.assign({}, ownerEntry.projectionProgress, {
    present: true,
    currentPage: SEED_PAGE,
  });
  ownerEntry.projectionIndex = Object.assign({}, ownerEntry.projectionIndex, {
    present: true,
    currentPage: SEED_PAGE,
  });
  manifest.conversations[ownerId] = ownerEntry;

  const progressFile = path.join(textbookDir, "progress_state.json");
  const progress = fs.existsSync(progressFile) ? readJson(progressFile) : {};
  progress.currentPage = SEED_PAGE;
  progress.lastTaughtPage = SEED_PAGE;
  progress.activeConceptId = SEED_CONCEPT;
  progress.activeConceptCheckId = SEED_CONCEPT;
  progress.activeConceptCheckCount = 0;
  progress.sourceConversationId = ownerId;
  progress.completedConceptIds = doneIds;
  progress.completedTitles = doneTitles;
  progress.taughtCursor = ownerEntry.taughtCursor;
  progress.structuredTeachingProgress = true;
  writeJson(progressFile, progress);

  const indexFile = path.join(box, "textbooks", "textbook_index.json");
  const index = readJson(indexFile);
  const entry = index[TEXTBOOK] || (index.books && index.books[TEXTBOOK]);
  if (entry) {
    entry.currentPage = SEED_PAGE;
    writeJson(indexFile, index);
  }

  // Re-commit the manifest: the hash covers the serialized state.
  manifest.stateGeneration = Number(pointer.stateGeneration) + 1;
  const serialized = JSON.stringify(manifest, null, 2);
  const hash = crypto.createHash("sha256").update(serialized).digest("hex");
  const name = "generation-" + String(manifest.stateGeneration).padStart(12, "0") + "-" + hash.slice(0, 12) + ".json";
  fs.mkdirSync(path.join(stateDir, "generations"), { recursive: true });
  fs.writeFileSync(path.join(stateDir, "generations", name), serialized, "utf8");
  writeJson(pointerFile, {
    schemaVersion: pointer.schemaVersion || 2,
    stateGeneration: manifest.stateGeneration,
    manifest: name,
    manifestHash: hash,
    committedAt: new Date().toISOString(),
  });
  return { generation: manifest.stateGeneration, manifest: name, owner: ownerId, progress };
}

function readProgress(box) {
  const file = path.join(box, "textbooks", TEXTBOOK, "progress_state.json");
  if (!fs.existsSync(file)) return {};
  const state = readJson(file);
  return {
    currentPage: state.currentPage,
    lastTaughtPage: state.lastTaughtPage,
    activeConceptId: state.activeConceptId,
    activeConceptCheckId: state.activeConceptCheckId,
    activeConceptCheckCount: state.activeConceptCheckCount,
    loadedCursor: state.loadedCursor
      ? state.loadedCursor.startPage + "-" + state.loadedCursor.endPage
      : "",
    taughtCursor: state.taughtCursor
      ? state.taughtCursor.chunkId + " (" + state.taughtCursor.startPage + "-" + state.taughtCursor.endPage + ")"
      : "",
  };
}

/** The budget counts the teacher's prose: no fences, no citation triples. */
function countedProse(reply) {
  let text = String(reply || "").replace(/```[\s\S]*?(?:```|$)/g, "");
  text = text
    .split("\n")
    .filter((line) => !/原文|译文|^\s*>/.test(line))
    .join("\n");
  return text.replace(/\s+/g, "").length;
}

function citedPages(reply) {
  const marks = String(reply || "").match(/第\s*(\d{1,4})\s*[页頁]/g) || [];
  return Array.from(new Set(marks.map((m) => m.replace(/[^0-9]/g, ""))));
}

function conceptAlias(reply) {
  const m = String(reply || "").match(/「([^」]{2,40})」/g) || [];
  return m.map((x) => x.slice(1, -1)).join("|");
}

function substantiveAnswer(text) {
  const s = String(text || "").trim();
  if (!s) return false;
  if (/^(嗯+|哦+|好+|好的|行|行吧|对|对的|是|是的|ok|okay|yes|continue|继续|懂了|明白了)[。.!！~？?]*$/i.test(s)) return false;
  return s.replace(/\s+/g, "").length >= 2;
}

function startServer() {
  const localAuth = require(path.join(SERVER_DIR, "lib", "local-request-auth.js"));
  const secret = Buffer.alloc(32, 0x5a);
  const issuer = localAuth.createInMemoryIssuer({
    testOnly: true,
    issuer: "socratopia-electron",
    audience: "adaptive-teaching",
    secret: secret,
    currentAuthState: { accountId: ACCOUNT, sessionEpoch: 3 },
    scope: { accountId: ACCOUNT, profileId: "*", worldId: "*", textbookId: "*", conversationId: "*" },
  });
  const child = fork(SERVER_JS, [], {
    cwd: SERVER_DIR,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      HOSTNAME: "127.0.0.1",
      CONTENT_ROOT: CONTENT_ROOT,
      PROJECT_ROOT: SANDBOX,
      NODE_PATH: path.join(SERVER_DIR, ".next", "node_modules"),
      SOCRATOPIA_ADAPTIVE_AUTH_SECRET_B64: secret.toString("base64"),
      SOCRATOPIA_ADAPTIVE_AUTH_ISSUER: "socratopia-electron",
    }),
    silent: true,
  });
  const logLines = [];
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.writeFileSync(LOG_FILE, "", "utf8");
  const push = (chunk) => {
    logLines.push(chunk);
    fs.appendFileSync(LOG_FILE, chunk);
  };
  child.stdout.on("data", (d) => push(d.toString()));
  child.stderr.on("data", (d) => push(d.toString()));

  const ready = new Promise((resolve, reject) => {
    let seen = "";
    const timer = setTimeout(() => reject(new Error("server start timeout")), 30000);
    const onData = (d) => {
      seen += d.toString();
      if (seen.includes("Ready in") || seen.includes("✓ Ready")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("server exited before ready: " + code));
    });
  });

  const sendAuthState = (sequence, sessionEpoch) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("auth-state ACK timeout")), 5000);
      const onMessage = (message) => {
        if (!message || message.type !== "socratopia:auth-state-ack:v1") return;
        clearTimeout(timer);
        child.off("message", onMessage);
        resolve(message);
      };
      child.on("message", onMessage);
      child.send({
        type: "socratopia:auth-state:v1",
        sequence: sequence,
        active: true,
        accountId: ACCOUNT,
        sessionEpoch: sessionEpoch,
      });
    });

  return { child, ready, sendAuthState, issuer, logLines };
}

function postTurn(auth, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        path: "/api/chat",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          Authorization: auth,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => {
          const payloads = [];
          let reply = "";
          for (const block of text.split(/\r?\n\r?\n/)) {
            const line = block.split(/\r?\n/).find((l) => l.startsWith("data:"));
            if (!line) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const parsed = JSON.parse(raw);
              payloads.push(parsed);
              if (parsed.type === "text" && typeof parsed.text === "string") reply += parsed.text;
            } catch (e) {}
          }
          resolve({ status: res.statusCode, reply: reply, payloads: payloads, raw: text });
        });
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function main() {
  const argRounds = Number((process.argv.find((a) => a.startsWith("--rounds")) || "").split("=")[1]);
  const rounds = isFinite(argRounds) && argRounds > 0 ? argRounds : 4;

  log("== classroom anchor replay ==");
  log("sandbox      : " + SANDBOX);
  log("conversation : " + NEW_CONVERSATION);

  const built = buildSandbox();
  const frozen = freezeSeed(built.box);
  log("frozen seed  : generation=" + frozen.generation + " anchor=" + SEED_PAGE + " concept=" + SEED_CONCEPT);
  log("seed progress: " + JSON.stringify(readProgress(built.box)));

  const server = startServer();
  await server.ready;
  await server.sendAuthState(1, 2);
  await server.sendAuthState(2, 3);
  await server.sendAuthState(2, 3);
  log("server       : ready on " + PORT);

  const auth = server.issuer.authorizationHeader();
  if (process.argv.indexOf("--check") >= 0) {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    log("progress after boot: " + JSON.stringify(readProgress(built.box)));
    log("server log         : " + LOG_FILE);
    server.child.kill();
    return;
  }
  const turns = [];
  const history = [];
  for (let i = 0; i < rounds; i++) {
    const learner = LEARNER_TURNS[i % LEARNER_TURNS.length];
    const before = readProgress(built.box);
    const clientTurnId = "wp6-" + Date.now() + "-" + i;
    const body = {
      messages: history.concat([{ role: "user", content: learner }]),
      character: SLOT,
      ...(PROVIDER ? { provider: PROVIDER } : {}),
      apiKey: LIVE_API_KEY,
      profileId: PROFILE,
      worldId: WORLD,
      textbookId: TEXTBOOK,
      conversationId: NEW_CONVERSATION,
      teachingLanguage: "chinese",
      advanceProtocolVersion: 2,
      clientTurnId: clientTurnId,
      turnEnvelope: {
        protocolVersion: 2,
        clientTurnId: clientTurnId,
        accountId: ACCOUNT,
        profileId: PROFILE,
        worldId: WORLD,
        textbookId: TEXTBOOK,
        conversationId: NEW_CONVERSATION,
        parentAssistantMessageId: null,
        baseCausalConversationRevision: 0,
        baseReadingVersion: 0,
        sanitizedUserContent: learner,
        attachments: [],
        readingAction: null,
        postJumpAcknowledgement: false,
      },
    };
    // The capability token lives 30 seconds — mint a fresh one per turn.
    const result = await postTurn(server.issuer.authorizationHeader(), body);
    if (result.status !== 200) log("HTTP " + result.status + " body: " + String(result.raw || "").slice(0, 500));
    const reply = result.reply || "";
    const after = readProgress(built.box);
    const row = {
      index: i + 1,
      learner: learner,
      status: result.status,
      chars: reply.length,
      counted: countedProse(reply),
      pages: citedPages(reply),
      alias: conceptAlias(reply),
      endsWithQuestion: /[?？]\s*$/.test(reply.trim()),
      substantive: substantiveAnswer(learner),
      before: before,
      after: after,
      reply: reply,
    };
    turns.push(row);
    log(
      "turn " + row.index +
        " | chars=" + row.chars +
        " counted=" + row.counted +
        " pages=[" + row.pages.join(",") + "]" +
        " alias=" + row.alias +
        " q=" + (row.endsWithQuestion ? "Y" : "n") +
        " | ltp=" + after.lastTaughtPage +
        " concept=" + String(after.activeConceptId || "").split("_")[0] +
        " check=" + String(after.activeConceptCheckId || "").split("_")[0] + "#" + after.activeConceptCheckCount
    );
    history.push({ role: "user", content: learner });
    if (reply) history.push({ role: "assistant", content: reply });
  }

  await new Promise((resolve) => setTimeout(resolve, 1500));
  const finalProgress = readProgress(built.box);
  const logText = server.logLines.join("");
  const l2Lines = logText.split(/\r?\n/).filter((l) => l.indexOf("l2-window applied") >= 0);
  const rejected = logText.split(/\r?\n/).filter((l) => l.indexOf("marker rejected") >= 0);
  const rebases = logText.split(/\r?\n/).filter((l) => l.indexOf("rebase current window") >= 0);

  log("--- l2-window ---");
  l2Lines.forEach((l) => log("  " + l.trim()));
  log("marker rejected: " + rejected.length + "   rebase: " + rebases.length);
  log("--- VERDICT ---");
  const first = turns[0].after.lastTaughtPage;
  const last = turns[turns.length - 1].after.lastTaughtPage;
  log("anchor advanced   : " + (last > first ? "YES " + first + " -> " + last : "NO (" + first + " -> " + last + ")"));
  log("concept advanced  : " + (turns[turns.length - 1].after.activeConceptId !== turns[0].after.activeConceptId ? "YES" : "NO"));
  log("check count       : " + turns.map((t) => t.after.activeConceptCheckCount).join("|"));
  log("marker rejections : " + rejected.length);
  log("counted prose     : " + turns.map((t) => t.counted).join("|") + "   (budget 800)");
  log("raw chars         : " + turns.map((t) => t.chars).join("|"));
  log("page windows      : " + turns.map((t) => t.pages.join(",")).join("|"));
  log("ends with question: " + turns.map((t) => (t.endsWithQuestion ? "Y" : "n")).join("|"));
  log("final progress    : " + JSON.stringify(finalProgress));

  fs.writeFileSync(OUT_FILE, JSON.stringify({ conversation: NEW_CONVERSATION, turns: turns, final: finalProgress }, null, 2), "utf8");
  server.child.kill();
  log("server log        : " + LOG_FILE);
  log("replay json       : " + OUT_FILE);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("classroom-anchor-replay failed: " + (err && err.stack ? err.stack : err));
    process.exit(1);
  });
}

module.exports = { buildSandbox: buildSandbox, freezeSeed: freezeSeed, readProgress: readProgress, countedProse: countedProse };
