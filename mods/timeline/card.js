// The info card on top of the timeline: what the session is about, what happened last and what comes next, and the
// session's tasks, written by Claude Sonnet through `claude -p` with the login the person already has. It is written
// again every EVERY prompts the person sends, and when the agent has gone idle with prompts the tasks have not taken in
// (main.js), only while someone looks at the pane. Pure, so Node tests it; source.js runs claude.

import { clock } from "./timeline.js";
import { sections } from "./tasks.js";

/** @typedef {{ title: string, now: string, done: boolean, next: string, links: { url: string, label: string }[], prompts: number, at: number }} Card */

export const EVERY = 3;
/** How much of the conversation the model reads, in characters, newest kept. */
export const BUDGET = 32_000;
const ROW_CHARS = 700;

/** Whether the card is to be written now: there is none yet, or the person has sent EVERY prompts since. */
export const due = (card, prompts) => prompts > 0 && (card === null || prompts - card.prompts >= EVERY);

export const SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    now: { type: "string" },
    done: { type: "boolean" },
    next: { type: "string" },
    links: { type: "array", items: { type: "object", properties: { url: { type: "string" }, label: { type: "string" } }, required: ["url", "label"] } },
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, title: { type: "string" }, done: { type: "boolean" }, prompts: { type: "array", items: { type: "integer" } } },
        required: ["id", "title", "done", "prompts"],
      },
    },
  },
  required: ["title", "now", "done", "next", "links", "tasks"],
};

const clip = (text, n) => (text.length <= n ? text : `${text.slice(0, n - 1)}…`);
const flat = (text) => text.replace(/\s+/g, " ").trim();

/** One row of the conversation as the model reads it; an unfiled prompt carries its number. */
function rowLine(row, numbers) {
  const at = `[${clock(row.at)}]`;
  switch (row.kind) {
    case "you": return `${at} Person${numbers.has(row.at) ? ` #${numbers.get(row.at)}` : ""}: ${clip(flat(row.text), ROW_CHARS)}`;
    case "claude": {
      // A long turn's last words are where it ended up: they go whole, the few before them in short.
      const earlier = row.all.slice(0, -1).slice(-3).map((t) => clip(flat(t), 160));
      const lead = earlier.length === 0 ? "" : ` (earlier in this turn: ${earlier.join(" … ")}; then, last:)`;
      return `${at} Claude${lead}: ${clip(flat(row.all[row.all.length - 1]), ROW_CHARS * 2)}`;
    }
    case "ask": return `${at} Claude asked: ${clip(flat(row.text), ROW_CHARS)}${row.answer ? ` Person answered: ${clip(flat(row.answer), 200)}` : ""}`;
    case "shot": return `${at} Screenshot "${row.shot.title}": ${clip(flat(row.shot.note), 200)}`;
    default: return null;
  }
}

/** The conversation's latest rows, oldest first, as many as fit BUDGET. `numbers`: unfiled prompts' numbers, by time. */
export function digest(rows, numbers = new Map()) {
  const out = [];
  let used = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const line = rowLine(rows[i], numbers);
    if (line === null) continue;
    if (used + line.length > BUDGET && out.length > 0) break;
    out.push(line);
    used += line.length + 1;
  }
  return out.reverse().join("\n");
}

const STATUS = { working: "working on it", blocked: "waiting on the person", done: "finished and idle", idle: "idle" };

/**
 * What the model is asked. `ledger` is the session's task list and `offered` the prompts it has not taken in, oldest
 * first (tasks.js).
 * @param {{ rows: any[], links: { url: string }[], card: Card | null, title: string | null, status: string | null, ledger: import("./tasks.js").Ledger, offered: any[] }} input
 */
export function promptFor({ rows, links, card, title, status, ledger, offered }) {
  return [
    "You keep a short status card for a coding session between a person and their coding agent, Claude, so the person sees at a glance what it is about when they come back to it. Read the conversation and fill in the card.",
    "",
    "- title: what the session is working on, as a task name of 3 to 7 words (\"Redesign the pricing page\"). No period.",
    "- now: one line of at most 80 characters: what happened most recently and where it stands (\"Merged #131; checking checkout with the new plan names\").",
    "- done: true if the latest piece of work is finished and nothing is in progress, false while Claude is working on it or waiting on the person.",
    "- next: one line of at most 80 characters: the next step, as an instruction (\"Open a pull request for review\"). Empty if there is none.",
    "- links: up to 4 of the candidate links that matter most to the work now, most important first, each with a label of one or two words where it helps tell them apart (\"Preview\", \"Staging\"), else an empty label. Only URLs from the candidates.",
    "- tasks: changes to the list under \"Tasks so far\". A task is one thing the person asked for: a feature, a fix or a question, usually one prompt and the follow-ups that tweak, correct or ask about it. Give an entry for each task an unfiled prompt belongs to, and for each listed task that is now finished or no longer finished. Leave the rest out.",
    "  - id: the task's id from the list, or \"\" for a new task.",
    "  - title: 2 to 6 words naming the piece of work (\"Make the rail one line\"), at most 48 characters, no period. For a listed task repeat its title, unless the follow-ups changed what the task is.",
    "  - prompts: the numbers of the unfiled prompts that belong to it, each number in one task only. [] if only done changed.",
    "  - done: true once Claude reported it finished and the person has not asked for more. False while it is being worked on, waits on the person, or the person asked for a change that is not made yet.",
    "  A follow-up belongs to the task it is about, even with other tasks in between and even if that task was done: use its id, and set done to false if it asks for more work. A follow-up corrects, tweaks, answers or shows something about what its task asked for (\"make it smaller\", \"this is what I meant\", \"yes, keep that\"). Asking for a different kind of work on the same thing is a new task, whether or not the first is finished: reviewing it, testing it, committing it, documenting it or explaining it (\"have a designer review it\" after \"build the plugin\" is a new task). A question and the change it leads to are two tasks. When unsure, start a new task. Messages from tools or other agents are not the person's prompts.",
    "",
    "Write plainly, in the conversation's own terms. No markdown.",
    "",
    title === null ? "" : `Claude Code titled the session: ${title}`,
    STATUS[status] === undefined ? "" : `Claude is ${STATUS[status]} now.`,
    card === null ? "" : `The card as it was (keep the title unless the work has changed): ${JSON.stringify({ title: card.title, now: card.now, next: card.next })}`,
    "",
    sections(ledger, offered, clock),
    "",
    "Candidate links:",
    links.length === 0 ? "(none)" : links.slice(0, 12).map((l) => `- ${l.url}`).join("\n"),
    "",
    "The conversation, oldest first (the unfiled prompts are numbered in it):",
    digest(rows, new Map(offered.map((r, i) => [r.at, i + 1]))),
  ].join("\n");
}

/** The first JSON object in some text: a reply that wrapped it in a fence or a sentence. */
function objectIn(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The model's reply had no card in it");
  return JSON.parse(text.slice(start, end + 1));
}

/**
 * The card in `claude -p --output-format json`'s reply, and its changes to the task list (filed by tasks.js). Throws
 * with what went wrong: Claude's own error, or a reply that is not a card. Links are kept only when they were among
 * the candidates.
 * @returns {{ card: Card, tasks: import("./tasks.js").Entry[] }}
 */
export function parseCard(stdout, { prompts, now, links }) {
  const reply = JSON.parse(stdout);
  if (reply.is_error === true) throw new Error(flat(String(reply.result ?? reply.subtype ?? "claude failed")));
  const c = reply.structured_output ?? (typeof reply.result === "string" ? objectIn(reply.result) : null);
  if (c === null || typeof c !== "object" || typeof c.title !== "string" || c.title.trim() === "") throw new Error("The model's reply had no card in it");
  const known = new Set(links.map((l) => l.url));
  const card = {
    title: clip(flat(c.title), 80),
    now: clip(flat(String(c.now ?? "")), 160),
    done: c.done === true,
    next: clip(flat(String(c.next ?? "")), 160),
    links: (Array.isArray(c.links) ? c.links : []).filter((l) => known.has(l?.url)).slice(0, 4).map((l) => ({ url: l.url, label: clip(flat(String(l.label ?? "")), 24) })),
    prompts,
    at: now,
  };
  return { card, tasks: Array.isArray(c.tasks) ? c.tasks : [] };
}
