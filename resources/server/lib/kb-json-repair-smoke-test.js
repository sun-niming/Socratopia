"use strict";

var assert = require("assert");
var repair = require("./kb-json-repair.js");

function main() {
  // 1. plain JSON still parses
  var plain = '{"cards":[{"title":"A"}]}';
  assert.deepStrictEqual(repair.parseJsonTolerant(plain), { cards: [{ title: "A" }] });

  // 2. markdown fence is stripped
  var fenced = "```json\n" + plain + "\n```";
  assert.deepStrictEqual(repair.parseJsonTolerant(fenced), { cards: [{ title: "A" }] });

  // 3. trailing comma before a closing brace
  var trailing = '{"cards":[{"title":"A"},]}';
  assert.deepStrictEqual(repair.parseJsonTolerant(trailing), { cards: [{ title: "A" }] });

  // 4. invalid escape sequence still yields a card
  var badEscape = '{"cards":[{"definition":"a\\qb"}]}';
  var parsed = repair.parseJsonTolerant(badEscape);
  assert(parsed && parsed.cards && parsed.cards.length === 1, "invalid escape must still yield a card");
  assert.strictEqual(parsed.cards[0].definition, "aqb", "invalid escape must be dropped, not kept as a backslash");

  // 5. smart quotes around a key
  var smart = '{"cards":[{"title":"A"}]}'.replace('"title"', '\u201ctitle\u201d');
  assert.deepStrictEqual(repair.parseJsonTolerant(smart), { cards: [{ title: "A" }] });

  // 6. unparseable garbage returns null instead of throwing
  assert.strictEqual(repair.parseJsonTolerant("not json at all"), null);
  assert.strictEqual(repair.parseJsonTolerant(""), null);
  assert.strictEqual(repair.parseJsonTolerant(null), null);

  // 7. repairJsonText is idempotent for already-valid JSON
  assert.strictEqual(repair.repairJsonText(plain), plain);

  // 8. per-item salvage: one broken card must not cost the whole chunk
  var brokenCard = '{"q":`坏卡片`,"definition":`x` 与 `y`}';
  var mixed = '{"cards":[{"title":"好卡片","definition":"d"},' + brokenCard +
    ',{"title":"另一张好卡","definition":"d2"}]}';
  var salvaged = repair.salvageArrayItems(mixed, ["title", "definition"]);
  assert(salvaged.length >= 2, "salvage must keep the two well-formed cards, got " + salvaged.length);
  assert(salvaged.some(function (c) { return c.title === "好卡片"; }), "salvage must keep the first good card");
  assert(salvaged.some(function (c) { return c.title === "另一张好卡"; }), "salvage must keep the second good card");

  // 9. balanced blocks ignore braces inside strings
  var blocks = repair.balancedBlocks('{"a":"}{\\"x\\""}');
  assert.strictEqual(blocks.length, 1, "string braces must not split blocks");

  console.log("KB JSON repair smoke: PASS");
}

main();
