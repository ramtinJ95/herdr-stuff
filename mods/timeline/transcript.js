// A Claude Code session as the timeline reads it: the lines of its transcript that matter, made into events, and the
// events made into the rows the pane shows. Pure, so Node tests it. The lines arrive already filtered on the agent's
// machine (source.js `READ`): a transcript runs to hundreds of MB, and almost all of it is tool output.

/** @typedef {{ kind: "you", at: number, text: string, images: number }
 *   | { kind: "say", at: number, text: string }
 *   | { kind: "ask", at: number, id: string, text: string, more: number }
 *   | { kind: "answer", at: number, id: string, text: string }
 *   | { kind: "end", at: number }
 *   | { kind: "recap", at: number, text: string }
 *   | { kind: "title", at: null, text: string }} Event */

const textParts = (content) => (Array.isArray(content) ? content.filter((p) => p?.type === "text").map((p) => p.text ?? "").join("\n") : "");

/**
 * What a person typed, as they would recognise it: a slash command as `/name args`. Null for what Claude Code itself
 * puts in a person's turn: `!` shell input and output, local command output, caveats.
 */
export function promptText(content) {
  const text = typeof content === "string" ? content : textParts(content);
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text);
  if (command !== null) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? "";
    return `${command[1].trim()} ${args.trim()}`.trim();
  }
  if (text.trimStart().startsWith("<")) return null;
  return text.trim();
}

/** The person's prompt as an event, from its message content (a string, or parts). */
export function prompt(at, content) {
  const raw = promptText(content);
  if (raw === null) return null;
  // A pasted image stands in the text as "[Image #1]": the row says how many instead.
  const placeholders = (raw.match(/\[Image #\d+\]/g) ?? []).length;
  const bare = raw.replace(/\[Image #\d+\]\s*/g, "").trim();
  // Text after a leading placeholder ("[Image #4]. Look at…") loses the punctuation that went with the image.
  const text = /^\s*\[Image #\d+\]/.test(raw) ? bare.replace(/^[.,:;]+\s*/, "") : bare;
  const images = Math.max(placeholders, Array.isArray(content) ? content.filter((p) => p?.type === "image").length : 0);
  return text === "" && images === 0 ? null : { kind: "you", at, text, images };
}

/** One transcript line as an event, or null for a line the timeline has no use for. @returns {Event | null} */
export function parseLine(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null; // a line cut short as it was written, or one the filter let through by its words alone
  }
  if (o === null || typeof o !== "object") return null;
  if (o.type === "ai-title" && typeof o.aiTitle === "string") return { kind: "title", at: null, text: o.aiTitle };
  if (o.isSidechain === true) return null;
  const at = Date.parse(o.timestamp);
  if (Number.isNaN(at)) return null;
  const content = o.message?.content;
  if (o.type === "system") {
    if (o.subtype === "turn_duration") return { kind: "end", at };
    if (o.subtype === "away_summary" && typeof o.content === "string") {
      return { kind: "recap", at, text: o.content.replace(/\s*\(disable recaps in \/config\)\s*$/, "").trim() };
    }
    return null;
  }
  if (o.type === "user") {
    const questions = o.toolUseResult?.questions;
    if (Array.isArray(questions)) {
      const id = Array.isArray(content) ? content.find((p) => p?.type === "tool_result")?.tool_use_id : undefined;
      const answers = o.toolUseResult.answers;
      const first = answers && typeof answers === "object" ? Object.values(answers)[0] : undefined;
      return id === undefined ? null : { kind: "answer", at, id, text: typeof first === "string" ? first : "" };
    }
    const human = o.origin?.kind === "human" || o.turnOrigin === "human";
    if (!human || o.isMeta === true || o.toolUseResult !== undefined) return null;
    if (Array.isArray(content) && content.some((p) => p?.type === "tool_result")) return null;
    return prompt(at, content);
  }
  // A prompt the person sent while the agent was at work: Claude Code queues it and hands it over mid-turn.
  if (o.type === "attachment") {
    const a = o.attachment;
    if (a?.type !== "queued_command" || a.commandMode !== "prompt" || a.origin?.kind !== "human") return null;
    return prompt(at, a.prompt);
  }
  if (o.type === "assistant" && Array.isArray(content)) {
    const ask = content.find((p) => p?.type === "tool_use" && p.name === "AskUserQuestion");
    if (ask !== undefined) {
      const qs = Array.isArray(ask.input?.questions) ? ask.input.questions : [];
      return { kind: "ask", at, id: ask.id, text: qs[0]?.question ?? "", more: Math.max(0, qs.length - 1) };
    }
    const text = textParts(content).trim();
    return text === "" ? null : { kind: "say", at, text };
  }
  return null;
}

/** What tells one event from another: the same line read twice gives the same key. */
const eventKey = (e) => `${e.kind}|${e.at}|${"id" in e ? e.id : "text" in e ? e.text.slice(0, 60) : ""}`;

/**
 * The events read so far, with the new lines added. Events keep the order they were written in; the title is the
 * latest the transcript gave. A line already read is not added again: the first read can overlap the next (READ).
 * `parse` reads a line of the agent's harness (harness.js): Claude Code's by default. `limit` keeps memory bounded on
 * a session that ran for weeks: the oldest go first.
 * @param {(line: string) => Event | Event[] | null} parse
 */
export function addLines(feed, lines, parse = parseLine, limit = 4000) {
  let { title } = feed;
  const events = [...feed.events];
  const recent = new Set(events.slice(-200).map(eventKey));
  for (const e of lines.flatMap((line) => parse(line) ?? [])) {
    if (e.kind === "title") title = e.text;
    else if (!recent.has(eventKey(e))) {
      recent.add(eventKey(e));
      events.push(e);
    }
  }
  return { ...feed, title, events: events.length > limit ? events.slice(events.length - limit) : events };
}

/** @typedef {{ from: number, to: number, state: "working" | "blocked" }} Interval */
/** @typedef {{ kind: "you", key: string, at: number, text: string, images: number }
 *   | { kind: "claude", key: string, at: number, text: string, more: number, all: string[], ongoing: boolean }
 *   | { kind: "ask", key: string, at: number, text: string, more: number, answer: string | null, waiting: boolean }} Row */

/**
 * The rows of the timeline, oldest first, and when the agent was working or waiting on the person.
 *
 * A turn starts at a person's prompt, or at whatever Claude did next after a turn ended (a background task's
 * notification starts one too). It shows as one Claude row: the last thing Claude said in it, at the time it said it,
 * with how many more it said. A question Claude asked shows as its own row, and from it until it is answered the
 * agent is waiting on the person. `status` is the agent's status now, which says whether an open turn still runs.
 *
 * @param {Event[]} events @param {{ now: number, status: string | null }} live
 * @returns {{ rows: Row[], intervals: Interval[], prompts: number, recap: { at: number, text: string } | null }}
 */
export function build(events, { now, status }) {
  /** @type {Row[]} */
  const rows = [];
  /** @type {Interval[]} */
  const intervals = [];
  const asks = new Map();
  let turn = null;
  let prompts = 0;
  let recap = null;
  const last = events.length === 0 ? now : events[events.length - 1].at;

  const close = (end, ongoing) => {
    if (turn === null) return;
    const says = turn.says;
    if (says.length > 0) {
      const latest = says[says.length - 1];
      rows.push({ kind: "claude", key: `c${turn.start}`, at: latest.at, text: latest.text, more: says.length - 1, all: says.map((s) => s.text), ongoing });
    }
    if (end > turn.start) intervals.push({ from: turn.start, to: end, state: "working" });
    turn = null;
  };

  for (const e of events) {
    switch (e.kind) {
      case "you":
        close(e.at, false);
        prompts += 1;
        turn = { start: e.at, says: [] };
        rows.push({ kind: "you", key: `y${e.at}`, at: e.at, text: e.text, images: e.images });
        break;
      case "say":
        turn ??= { start: e.at, says: [] };
        turn.says.push(e);
        break;
      case "ask": {
        turn ??= { start: e.at, says: [] };
        const row = { kind: /** @type {const} */ ("ask"), key: `a${e.id}`, at: e.at, text: e.text, more: e.more, answer: null, waiting: false };
        asks.set(e.id, row);
        rows.push(row);
        break;
      }
      case "answer": {
        const row = asks.get(e.id);
        if (row === undefined) break;
        row.answer = e.text;
        asks.delete(e.id);
        intervals.push({ from: row.at, to: e.at, state: "blocked" });
        break;
      }
      case "end":
        close(e.at, false);
        break;
      case "recap":
        recap = { at: e.at, text: e.text };
        break;
      default:
        break;
    }
  }
  const running = status === "working" || status === "blocked";
  // A question nobody answered: the agent waits on it still, or the person moved on and it was left.
  for (const row of asks.values()) {
    const later = events.find((e) => e.at > row.at && e.kind !== "ask");
    const waiting = later === undefined && running;
    row.waiting = waiting;
    intervals.push({ from: row.at, to: waiting ? now : (later?.at ?? row.at), state: "blocked" });
  }
  close(running ? now : last, running);
  rows.sort((a, b) => a.at - b.at);
  return { rows, intervals, prompts, recap };
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]}|]+|\blocalhost:\d+(?:\/[^\s<>"'`)\]}|]*)?/g;
const GITHUB_REF = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/;

/** The URLs in some text, trimmed of the punctuation a sentence puts after them. */
export function urlsIn(text) {
  return [...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:!?*_]+$/, ""));
}

/**
 * The links shared in the conversation, newest first: each once, at the last time it came up. GitHub pull requests and
 * issues are not among them: they are the refs. `host` and `path` are how a row shows it.
 * @param {Row[]} rows @returns {{ url: string, host: string, path: string, at: number }[]}
 */
export function linksOf(rows) {
  const seen = new Map();
  for (const row of rows) {
    const texts = row.kind === "claude" ? row.all : [row.text];
    for (const text of texts) {
      for (const raw of urlsIn(text)) {
        if (GITHUB_REF.test(raw)) continue;
        const url = raw.startsWith("localhost") ? `http://${raw}` : raw;
        const key = url.replace(/\/$/, "");
        seen.delete(key);
        seen.set(key, { url, ...hostPath(url), at: row.at });
      }
    }
  }
  return [...seen.values()].reverse();
}

/** A URL as host and the rest: `plover.dev` and `/pricing`. */
export function hostPath(url) {
  const m = /^[a-z]+:\/\/([^/?#]+)(.*)$/i.exec(url);
  if (m === null) return { host: url, path: "" };
  const path = m[2] === "/" ? "" : m[2];
  return { host: m[1], path };
}

/**
 * The pull requests and issues the conversation is about, most recently mentioned first: GitHub links to them, and
 * `PR #131`, `pull request #131`, `merged #131`, `opened #131`, `issue #128`, `closes #128` in what was said, which
 * need `repo` (`owner/name`) to link. Several at most, as chips.
 * @returns {{ kind: "pr" | "issue", n: number, url: string | null }[]}
 */
export function refsOf(rows, repo, max = 4) {
  const seen = new Map();
  const add = (kind, n, url) => {
    const key = `${kind}${n}`;
    const known = seen.get(key)?.url ?? null;
    seen.delete(key);
    seen.set(key, { kind, n, url: url ?? known });
  };
  const urlOf = (kind, n) => (repo === null ? null : `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${n}`);
  for (const row of rows) {
    const texts = row.kind === "claude" ? row.all : [row.text];
    for (const text of texts) {
      const found = [];
      for (const m of text.matchAll(/https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/(pull|issues)\/(\d+)/g)) {
        found.push({ index: m.index, kind: m[2] === "pull" ? "pr" : "issue", n: Number(m[3]), url: m[0] });
      }
      for (const m of text.matchAll(/\b(PR|pull request|merged|opened|issue|closes|fixes|resolves)\s+#(\d+)\b/gi)) {
        const kind = /^(pr|pull request|merged|opened)$/i.test(m[1]) ? "pr" : "issue";
        found.push({ index: m.index, kind, n: Number(m[2]), url: urlOf(kind, Number(m[2])) });
      }
      for (const f of found.sort((a, b) => a.index - b.index)) add(f.kind, f.n, f.url);
    }
  }
  return [...seen.values()].reverse().slice(0, max);
}
