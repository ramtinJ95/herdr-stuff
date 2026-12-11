import { test } from "node:test";
import assert from "node:assert/strict";
import { current, emptyLedger, mergeTasks, sections, setDone, unfiled } from "./tasks.js";

const you = (at, text) => ({ kind: "you", at, text });
const clock = (t) => `t${t}`;

test("new prompts become tasks, and a follow-up joins the task it is about", () => {
  const offered = [you(1, "Build the plugin"), you(2, "Add tooltips"), you(3, "make the tooltip shorter")];
  const ledger = mergeTasks(emptyLedger(), [
    { id: "", title: "Build the plugin", done: true, prompts: [1] },
    { id: "", title: "Tooltips on the card", done: false, prompts: [2, 3] },
  ], offered);
  assert.deepEqual(ledger.list.map((t) => [t.id, t.title, t.done, t.prompts]), [["t1", "Build the plugin", true, [1]], ["t2", "Tooltips on the card", false, [2, 3]]]);
  assert.equal(ledger.through, 3);
  assert.equal(ledger.next, 3);
  // Later: a prompt about the first task reopens it, in its place; the second is done.
  const later = mergeTasks(ledger, [{ id: "t1", title: "Build the plugin", done: false, prompts: [1] }, { id: "t2", title: "", done: true, prompts: [] }], [you(4, "the plugin crashes on open")]);
  assert.deepEqual(later.list.map((t) => [t.id, t.done, t.prompts]), [["t1", false, [1, 4]], ["t2", true, [2, 3]]]);
  assert.equal(later.list[1].title, "Tooltips on the card");
});

test("the model cannot invent tasks, file a prompt twice, or rename a task it gave nothing", () => {
  const ledger = mergeTasks(emptyLedger(), [{ id: "", title: "A", done: false, prompts: [1] }], [you(1, "a")]);
  const out = mergeTasks(ledger, [
    { id: "", title: "Made up", done: true, prompts: [] },
    { id: "t9", title: "Unknown id", done: false, prompts: [1, 1, 7, 1.5] },
    { id: "t1", title: "Renamed", done: true, prompts: [1] },
  ], [you(5, "b")]);
  assert.deepEqual(out.list.map((t) => [t.id, t.title, t.done, t.prompts]), [["t1", "A", true, [1]], ["t2", "Unknown id", false, [5]]]);
});

test("what is unfiled, what the model is told, and which task is current", () => {
  const rows = Array.from({ length: 70 }, (_, i) => you(i + 1, `p${i + 1}`));
  assert.equal(unfiled(emptyLedger(), rows).length, 60);
  const ledger = mergeTasks(emptyLedger(), [{ id: "", title: "First", done: true, prompts: [1, 2] }], rows.slice(0, 2));
  assert.deepEqual(unfiled(ledger, rows.slice(0, 3)).map((r) => r.at), [3]);
  assert.equal(current(ledger, rows.slice(0, 2)).id, "t1");
  assert.equal(current(ledger, rows.slice(0, 3)), null);
  assert.equal(sections(ledger, [you(3, "fix  the\nrail")], clock), "Tasks so far, oldest first:\n- t1 [done] First\n\nUnfiled prompts:\n#1 [t3] fix the rail");
});

test("a first run's every prompt can become a task of its own", () => {
  const offered = Array.from({ length: 60 }, (_, i) => you(i + 1, `p${i + 1}`));
  const entries = offered.map((_, i) => ({ id: "", title: `T${i + 1}`, done: true, prompts: [i + 1] }));
  assert.equal(mergeTasks(emptyLedger(), entries, offered).list.length, 60);
});

test("a task the person marked keeps the mark until it gets prompts again", () => {
  const offered = [you(1, "Build the plugin")];
  let ledger = setDone(mergeTasks(emptyLedger(), [{ id: "", title: "Build", done: false, prompts: [1] }], offered), "t1", true);
  assert.equal(ledger.list[0].done, true);
  // A rewrite that only says it is open again does not undo the person's mark.
  ledger = mergeTasks(ledger, [{ id: "t1", title: "Build", done: false, prompts: [] }], []);
  assert.equal(ledger.list[0].done, true);
  // A follow-up filed into it does: the model's word counts again.
  ledger = mergeTasks(ledger, [{ id: "t1", title: "Build", done: false, prompts: [1] }], [you(5, "make it smaller")]);
  assert.deepEqual([ledger.list[0].done, ledger.list[0].pinned, ledger.list[0].prompts], [false, undefined, [1, 5]]);
});
