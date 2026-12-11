import { test } from "node:test";
import assert from "node:assert/strict";
import { BUDGET, EVERY, digest, due, parseCard, promptFor } from "./card.js";
import { HARNESSES } from "./harness.js";
import { emptyLedger } from "./tasks.js";

test("written at the first prompt, then every few", () => {
  assert.equal(due(null, 0), false);
  assert.equal(due(null, 1), true);
  const card = { prompts: 4 };
  assert.equal(due(card, 4 + EVERY - 1), false);
  assert.equal(due(card, 4 + EVERY), true);
});

test("the model reads the newest of the conversation, oldest first", () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ kind: "you", at: i * 60_000, text: `prompt ${i} ${"x".repeat(200)}` }));
  const text = digest(rows);
  assert.ok(text.length <= BUDGET + 500);
  assert.doesNotMatch(text, /prompt 0 /);
  assert.match(text.split("\n").at(-1), /prompt 199/);
  const prompt = promptFor({ rows: rows.slice(-2), links: [{ url: "https://a.dev" }], card: null, title: "Dark mode", status: "working", ledger: emptyLedger(), offered: rows.slice(-1) });
  assert.match(prompt, /The session's title: Dark mode/);
  assert.match(prompt, /Claude is working on it now/);
  assert.match(prompt, /- https:\/\/a\.dev/);
  assert.match(prompt, /Unfiled prompts:\n#1 \[[^\]]+\] prompt 199/);
  assert.match(prompt, /Person #1: prompt 199/);
  assert.doesNotMatch(prompt, /Person #\d+: prompt 198/);
});

test("a long turn goes to the model by its last words, the earlier ones in short", () => {
  const all = [...Array.from({ length: 30 }, (_, i) => `step ${i} ${"y".repeat(400)}`), "Done: the mod is written and its tests pass."];
  const line = digest([{ kind: "claude", at: 0, all }]);
  assert.match(line, /Done: the mod is written and its tests pass\.$/);
  assert.match(line, /earlier in this turn: step 27/);
  assert.doesNotMatch(line, /step 0 /);
});

test("the card in claude's reply, or why there is none", () => {
  const links = [{ url: "https://a.dev" }];
  const parse = (stdout, o) => parseCard(HARNESSES.claude.reply(stdout), o);
  const structured = JSON.stringify({ type: "result", is_error: false, structured_output: { title: "Dark mode", now: "Done", done: true, next: "Open a PR", links: [{ url: "https://a.dev", label: "App" }, { url: "https://made.up", label: "" }] } });
  assert.deepEqual(parse(structured, { prompts: 3, now: 9, links }), { card: { title: "Dark mode", now: "Done", done: true, next: "Open a PR", links: [{ url: "https://a.dev", label: "App" }], prompts: 3, at: 9 }, tasks: [] });
  const fenced = JSON.stringify({ type: "result", result: "```json\n{\"title\":\"T\",\"now\":\"n\",\"done\":false,\"next\":\"\",\"links\":[]}\n```" });
  assert.equal(parse(fenced, { prompts: 1, now: 1, links }).card.title, "T");
  assert.throws(() => parse(JSON.stringify({ is_error: true, result: "Not logged in" }), { prompts: 1, now: 1, links }), /Not logged in/);
  assert.throws(() => parse(JSON.stringify({ result: "no idea" }), { prompts: 1, now: 1, links }), /no JSON/);
  assert.throws(() => parseCard({ now: "x" }, { prompts: 1, now: 1, links }), /no card/);
});
