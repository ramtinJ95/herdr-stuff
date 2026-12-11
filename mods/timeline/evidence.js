// What a task's details show as evidence: what ran while it was worked on, read from the transcript rather than from
// anyone's account of it. The tests and checks run and what their runners reported, the files edited and whether an
// edit came after the last check that passed, the work handed to other agents and their reports, and the commits made.
// A commit is one git knows that the task's commands named (in what they ran or printed) and that was made while the
// task was worked on: a script that commits quietly still prints the hashes it checks.
// A model writes none of this. Pure, so Node tests it; scripts.js finds the lines and source.js runs it.

/** @typedef {{ from: number, to: number }} Segment  A stretch of the conversation the task was worked in. */
/** @typedef {{ kind: "run", id: string, at: number, command: string, description: string }
 *   | { kind: "result", id: string, at: number, out: string, failed: boolean }
 *   | { kind: "edit", id: string, at: number, file: string }
 *   | { kind: "handoff", at: number, agent: string, message: string }
 *   | { kind: "report", at: number, agent: string, text: string }} Record */
/** @typedef {{ kind: "check", at: number, label: string, status: "passed" | "failed" | "ran", detail: string }
 *   | { kind: "handoff", at: number, agent: string, report: string | null }} Item */

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const HANDOFF = /^mcp__.*agents$|^Agent$/;
/** A shell command that edits a file in place: what the edit tools leave out. */
const SHELL_EDIT = /\bsed\s+-i\b|\bperl\s+-p?i\b|(?:^|[^<>&2])>\s*["']?([\w./~-]+\.(?:js|ts|tsx|jsx|mjs|py|md|json|css|html|svg|sh|toml|yaml|yml))\b/;
const FILE = /[\w./~${}*-]+\.(?:js|ts|tsx|jsx|mjs|py|md|json|css|html|svg|sh|toml|yaml|yml)\b/g;
/** Scratch files written by a shell command, which are not the work, and globs, which are no one file. */
const SCRATCH = /^(?:\/private)?\/tmp\/|^\/var\/folders\/|^\$\{?(?:TMPDIR|TMP)\b|\*/;
/** A command without its heredocs' bodies, which are files and scripts it writes rather than what it runs. */
const bare = (command) => command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, "");
const unquoted = (command) => bare(command).replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
const clip = (text, n) => (text.length <= n ? text : `${text.slice(0, n - 1)}…`);
const flat = (text) => text.replace(/\s+/g, " ").trim();

/** One transcript line as the records it holds, from the lines scripts.js's DETAIL keeps. */
export function recordsOf(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return [];
  }
  const at = Date.parse(o?.timestamp);
  if (Number.isNaN(at) || o.isSidechain === true) return [];
  const content = o.message?.content;
  if (o.type === "assistant" && Array.isArray(content)) {
    return content.flatMap((p) => {
      if (p?.type !== "tool_use") return [];
      const input = p.input ?? {};
      if (p.name === "Bash") {
        const command = String(input.command ?? "");
        const run = { kind: "run", id: p.id, at, command, description: String(input.description ?? "") };
        const edited = SHELL_EDIT.exec(command);
        // A redirect names the file after the >; sed -i and perl -i name it last in their part of the command, which
        // is found with quoted text (a sed expression with a | in it) and heredocs taken out.
        const part = unquoted(command).split(/&&|\|\||[;|\n]/).find((p) => SHELL_EDIT.test(p)) ?? command;
        const file = edited === null ? null : edited[1] ?? [...part.matchAll(FILE)].at(-1)?.[0] ?? "(a file, by a shell command)";
        return file === null || SCRATCH.test(file) ? [run] : [run, { kind: "edit", id: p.id, at, file }];
      }
      const path = input.file_path ?? input.notebook_path;
      if (EDIT_TOOLS.has(p.name) && typeof path === "string") return SCRATCH.test(path) ? [] : [{ kind: "edit", id: p.id, at, file: path }];
      if (HANDOFF.test(p.name) && (p.name === "Agent" || input.action === "assign" || input.action === "spawn")) {
        const agent = String(input.target ?? input.name ?? input.label ?? input.subagent_type ?? input.description ?? "an agent");
        return [{ kind: "handoff", at, agent, message: String(input.message ?? input.prompt ?? "") }];
      }
      return [];
    });
  }
  const result = o.type === "user" && Array.isArray(content) ? content.find((p) => p?.type === "tool_result") : undefined;
  if (result !== undefined) {
    const r = o.toolUseResult;
    // A command's output, or a tool's failure (a command that exited non-zero, an edit that did not apply): its text.
    if (r !== null && typeof r === "object" && typeof r.stdout === "string") {
      const out = [r.stdout, r.stderr].filter((x) => typeof x === "string" && x !== "").join("\n");
      return [{ kind: "result", id: result.tool_use_id, at, out, failed: result.is_error === true || r.interrupted === true }];
    }
    // A hand-off that waited for the agent has its report as its result.
    if (result.is_error !== true) return reportIn(textOf(result.content), at, o);
    const out = typeof r === "string" ? r : typeof result.content === "string" ? result.content : "";
    return [{ kind: "result", id: result.tool_use_id, at, out, failed: true }];
  }
  // A report that came while Claude was at work is a note attached to the turn rather than a message.
  const note = o.attachment?.type === "plugin_note" && Array.isArray(o.attachment.content) ? o.attachment.content.filter((x) => typeof x === "string").join("\n") : null;
  return reportIn(textOf(content) ?? note, at, o);
}

/** Text sent as a string or as text parts. */
const textOf = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("\n") : null);

/** The agent's report in some text, unless the person typed it. */
function reportIn(text, at, o) {
  const m = text === null ? null : /<agent_report[^>]*\bname="([^"]*)"[^>]*>\n?([\s\S]*?)(?:<\/agent_report>|$)/.exec(text);
  return m === null || o.origin?.kind === "human" ? [] : [{ kind: "report", at, agent: m[1], text: m[2] }];
}

/**
 * What a test runner or a check said of itself, from its output: a summary line with the counts, or null when the
 * output holds none (a command piped through `tail` or `grep` says nothing by its exit code, so only this counts).
 * Passed takes both counts, every fail count 0: output cut down to its pass lines may have dropped a failure.
 */
export function verdict(out) {
  const fails = [...out.matchAll(/(?:^|\s)(?:ℹ|#) fail (\d+)/gm)].map((m) => Number(m[1]));
  const passes = [...out.matchAll(/(?:^|\s)(?:ℹ|#) pass (\d+)/gm)].map((m) => Number(m[1]));
  const runs = fails.length > 1 ? ` (${fails.length} runs)` : "";
  if (fails.some((n) => n > 0)) return { passed: false, detail: `${passes.at(-1) ?? "?"} pass, ${fails.at(-1)} fail${runs}` };
  if (/\bcheck failed\b/i.test(out)) return { passed: false, detail: "check failed" };
  if (fails.length > 0 && passes.length > 0) return { passed: true, detail: `${passes.at(-1)} pass, 0 fail${runs}` };
  if (/\bcheck passed\b/.test(out)) return { passed: true, detail: "check passed" };
  return null;
}

/** A command that runs tests or checks, by what it runs. */
const CHECK = /\b(node\s+--test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|lint|typecheck)|bun\s+test|deno\s+test|make\s+(?:test|check)|just\s+(?:test|check)|vitest|jest|playwright\s+test|pytest|ruff|mypy|cargo\s+(?:test|check|clippy)|go\s+(?:test|vet)|herdr-app\s+check|tsc\b|eslint)\b/;
/** A word that may be a commit hash: hex, with a digit and a letter, so neither a number nor a word like "facade". */
const HASH = /\b(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g;
const HASHES = 300;

const key = (agent) => agent.toLowerCase().replace(/[\s_-]+/g, "-");
const inside = (segments, at) => segments.some((s) => s.from <= at && at < s.to);

/** The text of an agent's report, without the task it echoes first. */
function reportText(text, message) {
  let body = text.trim();
  if (message !== "" && body.startsWith(`Task: ${message}`)) body = body.slice(`Task: ${message}`.length);
  // A worker that ran out of room says so first, before what it did.
  const lines = body.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("Task:") && !l.startsWith("```") && l !== "Starting a new context window.");
  // A first line that leads into what follows ("Check passed, exit 0:") is shown with the line after it.
  const first = lines.length > 1 && lines[0].endsWith(":") ? `${lines[0]} ${lines[1]}` : lines[0] ?? "";
  return clip(flat(first.replace(/\*\*|`/g, "")), 140);
}

/**
 * The evidence for a task, from the records of its time: checks with what their runners said (newest last), the work
 * handed off with the first line of the report that came back, the files edited, whether one was edited after the
 * last check that passed, and the words that may name the commits made (source.js asks git, `commitsOf` keeps the task's).
 * @param {Record[]} records @param {Segment[]} segments
 */
export function evidence(records, segments) {
  const mine = records.filter((r) => inside(segments, r.at));
  const results = new Map(records.filter((r) => r.kind === "result").map((r) => [r.id, r]));
  /** @type {Item[]} */
  const items = [];
  const hashes = new Set();
  for (const r of mine) {
    if (r.kind === "run") {
      const res = results.get(r.id);
      for (const text of [r.command, res?.out ?? ""]) for (const [h] of text.matchAll(HASH)) hashes.add(h);
      if (!CHECK.test(bare(r.command))) continue;
      const v = res === undefined ? null : verdict(res.out);
      const label = r.description !== "" ? r.description : clip(flat(r.command), 80);
      if (res === undefined) items.push({ kind: "check", at: r.at, label, status: "ran", detail: "no result in the transcript" });
      else if (res.failed || (v !== null && !v.passed)) items.push({ kind: "check", at: r.at, label, status: "failed", detail: v?.detail ?? lastLine(res.out) });
      else items.push({ kind: "check", at: r.at, label, status: v === null ? "ran" : "passed", detail: v?.detail ?? lastLine(res.out) });
    } else if (r.kind === "handoff") {
      // The report that repeats the hand-off's task, else the first one after it that repeats none: an agent given
      // several tasks reports on each, and a report on a later one is not this one's.
      // An agent is named as it was labelled ("timeline verify") or by its name ("timeline-verify").
      const same = (agent) => key(agent) === key(r.agent) || key(r.agent).includes(key(agent));
      const theirs = records.filter((x) => x.kind === "report" && x.at >= r.at && same(x.agent));
      const echo = `Task: ${flat(r.message).slice(0, 80)}`;
      // One that repeats no task is the latest hand-off's before it.
      const latest = (x) => !records.some((h) => h.kind === "handoff" && h.at > r.at && h.at < x.at && same(h.agent));
      const texts = [...theirs.filter((x) => flat(x.text).startsWith(echo)), ...theirs.filter((x) => !/^\s*Task:/.test(x.text) && latest(x))].map((x) => reportText(x.text, r.message));
      // A worker that only said it ran out of room reported nothing yet; its next report on the task is the one.
      const report = texts.find((x) => x !== "") ?? (texts.length > 0 ? "" : null);
      items.push({ kind: "handoff", at: r.at, agent: r.agent, report });
    }
  }
  const edits = mine.filter((r) => r.kind === "edit" && results.get(r.id)?.failed !== true);
  const lastPass = items.filter((i) => i.kind === "check" && i.status === "passed").at(-1)?.at ?? null;
  const after = lastPass === null ? [] : edits.filter((e) => e.at > lastPass);
  return {
    items,
    files: [...new Set(edits.map((e) => e.file.split("/").at(-1)))],
    editedAfter: after.length === 0 ? null : { at: after[0].at, files: [...new Set(after.map((e) => e.file.split("/").at(-1)))] },
    checked: items.some((i) => i.kind === "check"),
    hashes: [...hashes].slice(-HASHES),
  };
}

/**
 * The commits git knows of among a task's hashes (lines as COMMITS prints them), those made while the task was worked
 * on, oldest first, each once.
 */
export function commitsOf(listing, segments) {
  const seen = new Set();
  return listing.split("\n").flatMap((l) => {
    const [hash, seconds, depth, ...subject] = l.split("\t");
    const at = Number(seconds) * 1000;
    if (!hash || seen.has(hash) || !Number.isFinite(at) || !inside(segments, at)) return [];
    seen.add(hash);
    return [{ hash, at, depth: Number(depth), subject: subject.join("\t") }];
  }).sort((a, b) => a.at - b.at || a.depth - b.depth).map(({ depth: _, ...c }) => c);
}

const lastLine = (out) => clip(flat(out.trim().split("\n").filter((l) => l.trim() !== "").at(-1) ?? ""), 100);

/**
 * The stretches a task was worked in: from each of its prompts to the next prompt of any task, or to `now`. Work
 * between two prompts belongs to the first; a report that arrives after the person moved on lands on the later task.
 * @param {number[]} prompts the task's prompt times @param {number[]} all every prompt's time
 */
export function segmentsOf(prompts, all, now) {
  const sorted = [...all].sort((a, b) => a - b);
  return prompts.map((at) => ({ from: at, to: sorted.find((x) => x > at) ?? now }));
}
