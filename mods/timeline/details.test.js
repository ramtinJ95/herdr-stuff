import { test } from "node:test";
import assert from "node:assert/strict";
import { detailPrompt, parseDetail, turnsOf } from "./details.js";
import { HARNESSES } from "./harness.js";

const T = (hhmm) => Date.parse(`2026-12-10T${hhmm}:00.000Z`);
const claude = (hhmm, ...all) => ({ kind: "claude", at: T(hhmm), all, text: all.at(-1) });

test("Claude's turns while the task was worked on, numbered, newest kept", () => {
  const rows = [claude("16:00", "before"), { kind: "you", at: T("17:00"), text: "build it" }, claude("17:05", "looked", "built"), claude("17:30", "other task"), claude("17:45", "fixed")];
  const turns = turnsOf(rows, [{ from: T("17:00"), to: T("17:20") }, { from: T("17:40"), to: T("18:00") }]);
  assert.deepEqual(turns, [{ n: 1, at: T("17:05"), text: "looked … built" }, { n: 2, at: T("17:45"), text: "fixed" }]);
  const long = Array.from({ length: 40 }, (_, i) => claude(`17:${String(10 + i).padStart(2, "0")}`, "x".repeat(2_000)));
  const kept = turnsOf(long, [{ from: T("17:00"), to: T("18:00") }]);
  assert.ok(kept.length < 40 && kept.at(-1).at === T("17:49") && kept[0].n === 1);
});

test("the prompt names the task, its prompts, what ran and the numbered turns", () => {
  const p = detailPrompt({
    title: "Build the plugin",
    prompts: [{ at: T("17:00"), text: "build  it" }],
    turns: [{ n: 1, at: T("17:05"), text: "built" }],
    evidence: { items: [{ kind: "check", status: "failed", label: "Run tests", detail: "3 pass, 1 fail" }, { kind: "handoff", agent: "verify", report: null }], files: ["a.js"] },
    commits: [{ hash: "70d8902", subject: "feat: x" }],
  });
  for (const part of ["The task: Build the plugin", "] build it", "- check failed: Run tests (3 pass, 1 fail)", "- handed to verify, no report yet", "- commit 70d8902 feat: x", "- files edited: a.js", "#1 [", "] built"]) {
    assert.ok(p.includes(part), part);
  }
});

test("the reply: decisions keep the time of the turn they cite, the rest are dropped", () => {
  const turns = [{ n: 1, at: T("17:05"), text: "" }, { n: 2, at: T("17:45"), text: "" }];
  const reply = (d) => HARNESSES.claude.reply(JSON.stringify({ is_error: false, structured_output: d }));
  const got = parseDetail(reply({ did: "Built  it.", decisions: [{ text: "Kept A", turn: 2 }, { text: "Made up", turn: 9 }, { text: "", turn: 1 }] }), { turns, prompts: [T("17:00")], done: true, now: 5 });
  assert.deepEqual(got, { prompts: [T("17:00")], done: true, did: "Built it.", decisions: [{ text: "Kept A", at: T("17:45") }], at: 5 });
  assert.throws(() => parseDetail(reply({ did: "", decisions: [] }), { turns, prompts: 1, done: false, now: 0 }), /no details/);
  assert.throws(() => HARNESSES.claude.reply(JSON.stringify({ is_error: true, result: "Not logged in" })), /Not logged in/);
});
