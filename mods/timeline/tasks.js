// The session's tasks: the things the person asked for, each one prompt and the follow-ups that tweak, correct or ask
// about it, done once Claude finished it and the person moved on. The pane keeps the list (per session, in its
// storage); the model that writes the card only files the prompts it has not seen yet into it, so the list never
// reshuffles and outlives the part of the conversation the model reads. Pure, so Node tests it.

/** @typedef {{ id: string, title: string, done: boolean, first: number, last: number, prompts: number[], pinned?: boolean }} Task (prompts: their times; pinned: done set by the person) */
/** @typedef {{ next: number, through: number, list: Task[] }} Ledger (through: the newest prompt filed, by time) */
/** @typedef {{ id: string, title: string, done: boolean, prompts: number[] }} Entry (prompts: numbers of the offered prompts, from 1) */

/** How many of the latest tasks the model is shown, and how many prompts it is offered the first time for a session. */
const SHOWN = 20;
const BACKFILL = 60;
const KEPT = 200;
/** At most one entry per prompt offered. */
const ENTRIES = BACKFILL;
const TITLE = 48;
const PROMPT_CHARS = 300;

const clip = (text, n) => (text.length <= n ? text : `${text.slice(0, n - 1)}…`);
const flat = (text) => text.replace(/\s+/g, " ").trim();

/** @returns {Ledger} */
export const emptyLedger = () => ({ next: 1, through: 0, list: [] });

/** The person's prompts not filed yet, oldest first: on the first run for a session that has gone on a while, its newest BACKFILL. */
export function unfiled(ledger, rows) {
  const prompts = rows.filter((r) => r.kind === "you" && r.at > ledger.through);
  return ledger.through === 0 ? prompts.slice(-BACKFILL) : prompts;
}

/** What the model is told of the list and of the prompts to file: the latest tasks, and the prompts by number. */
export function sections(ledger, offered, clock) {
  const tasks = ledger.list.slice(-SHOWN).map((t) => `- ${t.id} [${t.done ? "done" : "open"}] ${t.title}`);
  const prompts = offered.map((r, i) => `#${i + 1} [${clock(r.at)}] ${clip(flat(r.text), PROMPT_CHARS) || "(an image)"}`);
  return [
    "Tasks so far, oldest first:",
    tasks.length === 0 ? "(none yet)" : tasks.join("\n"),
    "",
    "Unfiled prompts:",
    prompts.length === 0 ? "(none)" : prompts.join("\n"),
  ].join("\n");
}

/**
 * The list with the model's entries filed into it. Every offered prompt counts as seen afterwards, filed or not: one
 * the model left out (a thank-you, a message from a tool) is not offered again, or the card would be rewritten for it
 * forever. An entry with a listed task's id adds its prompts to that task and
 * says whether it is done; any other entry is a new task, kept only when it has prompts, so the model cannot invent
 * work. Each offered prompt goes to the first entry that names it. A listed task is renamed only when it got prompts.
 * A task the person marked open or done keeps that mark until it gets prompts of its own again.
 * @param {Ledger} ledger @param {Entry[]} entries @param {{ at: number, text: string }[]} offered @returns {Ledger}
 */
export function mergeTasks(ledger, entries, offered) {
  const list = ledger.list.map((t) => ({ ...t, prompts: [...t.prompts] }));
  let next = ledger.next;
  const claimed = new Set();
  const fresh = [];
  for (const e of entries.slice(0, ENTRIES)) {
    const nums = [];
    for (const n of Array.isArray(e?.prompts) ? e.prompts : []) {
      if (!Number.isInteger(n) || n < 1 || n > offered.length || claimed.has(n)) continue;
      claimed.add(n);
      nums.push(n);
    }
    const ats = nums.map((n) => offered[n - 1].at);
    const title = clip(flat(String(e?.title ?? "")), TITLE);
    const task = list.find((t) => t.id === e?.id);
    if (task !== undefined) {
      if (ats.length > 0) delete task.pinned;
      if (typeof e.done === "boolean" && task.pinned !== true) task.done = e.done;
      if (ats.length === 0) continue;
      task.prompts = [...task.prompts, ...ats].sort((a, b) => a - b);
      task.first = task.prompts[0];
      task.last = task.prompts.at(-1);
      if (title !== "") task.title = title;
      continue;
    }
    if (ats.length === 0) continue;
    const prompts = [...ats].sort((a, b) => a - b);
    const named = title !== "" ? title : clip(flat(offered[nums[0] - 1].text), TITLE);
    fresh.push({ title: named, done: e?.done === true, first: prompts[0], last: prompts.at(-1), prompts });
  }
  for (const t of fresh.sort((a, b) => a.first - b.first)) list.push({ id: `t${next++}`, ...t });
  const through = offered.reduce((m, r) => Math.max(m, r.at), ledger.through);
  return { next, through, list: list.slice(-KEPT) };
}

/** The list with a task marked open or done by the person, which the model's rewrites leave until it gets prompts again. */
export function setDone(ledger, id, done) {
  return { ...ledger, list: ledger.list.map((t) => (t.id === id ? { ...t, done, pinned: true } : t)) };
}

/** The task the newest prompt went to, or null when it is not filed yet (or there is none). */
export function current(ledger, rows) {
  const newest = rows.findLast((r) => r.kind === "you");
  if (newest === undefined || newest.at > ledger.through) return null;
  return ledger.list.find((t) => t.prompts.includes(newest.at)) ?? null;
}
