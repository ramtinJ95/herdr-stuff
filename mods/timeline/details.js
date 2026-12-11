// A task's details as the model writes them: what was done, in a few sentences, and the decisions taken on the way,
// each tied to the turn of Claude's it came from. The model reads the task's prompts and what Claude said while it was
// worked on; it is not asked whether the work works, which the evidence shows from what ran (evidence.js). Pure, so
// Node tests it; source.js runs claude.

import { clock } from "./timeline.js";

/** @typedef {{ text: string, at: number }} Decision (at: the time of the turn it came from) */
/** @typedef {{ prompts: number[], done: boolean, did: string, decisions: Decision[], at: number }} Detail (prompts, done: the task's when written) */

/** How much of what Claude said the model reads, in characters, newest kept. */
const BUDGET = 24_000;
const TURN_CHARS = 1_600;
const DECISIONS = 6;

export const DETAIL_SCHEMA = {
  type: "object",
  properties: {
    did: { type: "string" },
    decisions: { type: "array", items: { type: "object", properties: { text: { type: "string" }, turn: { type: "integer" } }, required: ["text", "turn"] } },
  },
  required: ["did", "decisions"],
};

const clip = (text, n) => (text.length <= n ? text : `${text.slice(0, n - 1)}…`);
const flat = (text) => text.replace(/\s+/g, " ").trim();

/** Claude's turns while the task was worked on, oldest first, as many as fit BUDGET, numbered from 1. */
export function turnsOf(rows, segments) {
  const inside = (at) => segments.some((s) => s.from <= at && at < s.to);
  const mine = rows.filter((r) => r.kind === "claude" && inside(r.at));
  const kept = [];
  let used = 0;
  for (let i = mine.length - 1; i >= 0; i--) {
    const text = clip(flat(mine[i].all.join(" … ")), TURN_CHARS);
    if (used + text.length > BUDGET && kept.length > 0) break;
    kept.push({ at: mine[i].at, text });
    used += text.length;
  }
  return kept.reverse().map((t, i) => ({ n: i + 1, ...t }));
}

/** The evidence in a line each, so the model does not say a check passed that failed. */
function evidenceLines(ev, commits) {
  const lines = ev.items.map((i) => (i.kind === "check" ? `- check ${i.status}: ${i.label} (${i.detail})` : `- handed to ${i.agent}${i.report === null ? ", no report yet" : `: ${i.report}`}`));
  for (const c of commits) lines.push(`- commit ${c.hash} ${c.subject}`);
  if (ev.files.length > 0) lines.push(`- files edited: ${ev.files.join(", ")}`);
  return lines.length === 0 ? "(nothing ran)" : lines.join("\n");
}

/**
 * What the model is asked about a task: its prompts, Claude's turns while it was worked on (numbered), and the evidence.
 * @param {{ title: string, prompts: { at: number, text: string }[], turns: { n: number, at: number, text: string }[], evidence: any, commits: any[] }} input
 */
export function detailPrompt({ title, prompts, turns, evidence, commits }) {
  return [
    "A person asked their coding agent, Claude, for a piece of work. Read what they asked and what Claude said while working on it, and write the task's details for the person to look back on.",
    "",
    "- did: what was done, in 2 to 4 plain sentences: what was built or changed or answered, and where it ended up. Name files, commands or numbers when they help. Do not say that the work was tested, verified or works: the evidence below is shown to the person on its own, from what ran.",
    `- decisions: up to ${DECISIONS} choices made on the way that the person may want to know or undo later: something done one way rather than another, left out, or kept on purpose, each one sentence with its reason ("Kept offered prompts as seen, so a thank-you does not rewrite the card forever"). turn: the number of Claude's turn where it was decided or said. Leave out what is not a choice. [] if there were none.`,
    "",
    "Write plainly, in the conversation's own terms. No markdown.",
    "",
    `The task: ${title}`,
    "",
    "What the person asked, oldest first:",
    prompts.map((p) => `[${clock(p.at)}] ${clip(flat(p.text), 1_200) || "(an image)"}`).join("\n"),
    "",
    "What ran (from the transcript, not Claude's words):",
    evidenceLines(evidence, commits),
    "",
    "What Claude said while working on it, oldest first:",
    turns.length === 0 ? "(nothing)" : turns.map((t) => `#${t.n} [${clock(t.at)}] ${t.text}`).join("\n"),
  ].join("\n");
}

/**
 * The details in `claude -p --output-format json`'s reply. A decision that names no turn the model was shown is
 * dropped, so each one shown has the time it was taken. Throws with what went wrong.
 * @returns {Detail}
 */
export function parseDetail(stdout, { turns, prompts, done, now }) {
  const reply = JSON.parse(stdout);
  if (reply.is_error === true) throw new Error(flat(String(reply.result ?? reply.subtype ?? "claude failed")));
  const d = reply.structured_output;
  if (d === null || typeof d !== "object" || typeof d.did !== "string" || d.did.trim() === "") throw new Error("The model's reply had no details in it");
  const at = new Map(turns.map((t) => [t.n, t.at]));
  const decisions = (Array.isArray(d.decisions) ? d.decisions : []).flatMap((x) => {
    const text = clip(flat(String(x?.text ?? "")), 240);
    return text === "" || !at.has(x?.turn) ? [] : [{ text, at: at.get(x.turn) }];
  });
  return { prompts, done, did: clip(flat(d.did), 900), decisions: decisions.slice(0, DECISIONS), at: now };
}
