// The agent harnesses the timeline follows: Claude Code, Pi and Antigravity. Each writes its session down as JSON
// lines of its own shape; here each is read into the same events (transcript.js) and evidence records (evidence.js),
// told which of its lines to keep on the agent's machine (scripts.js), and asked for the card and the tasks' details
// through its own CLI, with the login the person already has. Pure, so Node tests it; source.js runs the CLIs.

import { parseLine, prompt } from "./transcript.js";
import { recordsOf } from "./evidence.js";

/** @typedef {import("./transcript.js").Event} Event */
/** @typedef {import("./evidence.js").Record} Record */

const parse = (line) => {
  try {
    const o = JSON.parse(line);
    return o !== null && typeof o === "object" ? o : null;
  } catch {
    return null; // a line cut short as it was written, or one the filter let through by its words alone
  }
};
const textOf = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("\n") : "");

/** The first JSON object in some text: a reply that wrapped it in a fence or a sentence. */
export function objectIn(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The model's reply had no JSON in it");
  return JSON.parse(text.slice(start, end + 1));
}

const flat = (text) => text.replace(/\s+/g, " ").trim();

/** A CLI's JSON reply (`--output-format json`): its structured output, else the object in its text. */
function envelope(stdout, cli) {
  const reply = objectIn(stdout);
  if (reply.is_error === true) throw new Error(flat(String(reply.result ?? reply.subtype ?? `${cli} failed`)));
  if (reply.structured_output !== null && typeof reply.structured_output === "object") return reply.structured_output;
  if (typeof reply.result === "string") return objectIn(reply.result);
  throw new Error("The model's reply had no JSON in it");
}

// ── Pi ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where a Pi session ends a turn: its last reply, one cut off at the token limit, an error, or the person stopping it. */
const PI_ENDS = new Set(["stop", "length", "error", "aborted"]);

/**
 * One line of a Pi session as events. The person's prompts are user messages; Herdr's notes (`<hc>…`) and other
 * agents' messages are not. The session's name is its title.
 * @returns {Event[]}
 */
export function piEvents(line) {
  const o = parse(line);
  if (o === null) return [];
  if (o.type === "session_info") return typeof o.name === "string" && o.name.trim() !== "" ? [{ kind: "title", at: null, text: o.name.trim() }] : [];
  if (o.type !== "message") return [];
  const at = Date.parse(o.timestamp);
  if (Number.isNaN(at)) return [];
  const m = o.message ?? {};
  if (m.role === "user") {
    const e = prompt(at, m.content);
    return e === null ? [] : [e];
  }
  if (m.role !== "assistant") return [];
  const text = textOf(m.content).trim();
  return [...(text === "" ? [] : [{ kind: "say", at, text }]), ...(PI_ENDS.has(m.stopReason) ? [{ kind: "end", at }] : [])];
}

/** A JS string literal's value: Pi's code mode runs tools from code the model writes. */
const literal = (s) => {
  if (s.startsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s.slice(1, -1).replace(/\\n/g, "\n").replace(/\\(.)/g, "$1");
};
const STRING = String.raw`("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60)`;
const EXEC_COMMAND = new RegExp(String.raw`exec_command\(\s*\{\s*cmd\s*:\s*${STRING}`, "g");
const PATCHED = /\*\*\* (?:Update|Add) File: ([^\n\\]+)/g;
const field = (code, name) => {
  const m = new RegExp(String.raw`\b${name}\s*:\s*${STRING}`).exec(code);
  return m === null ? null : literal(m[1]);
};

/**
 * A Pi session's lines as evidence records. Pi runs a shell command with its `bash` tool, or in code mode with `exec`
 * code that calls `tools.exec_command`; one call's commands share its result. Code that runs long yields its cell,
 * and its output comes later as the result of a `wait` on that cell: that result is the exec's. Files are edited with
 * `edit` and `write`, or a patch; work is handed off with `tools.agents`. A report comes back as a message.
 * @param {string[]} lines @returns {Record[]}
 */
export function piRecords(lines) {
  const owner = new Map();
  return lines.flatMap(piLine).map(({ cell, tool, ...r }) => {
    if (r.kind !== "result" || cell === undefined) return r;
    if (tool === "exec") owner.set(cell, r.id);
    return tool === "wait" && owner.has(cell) ? { ...r, id: owner.get(cell) } : r;
  });
}

function piLine(line) {
  const o = parse(line);
  if (o === null || o.type === "session_info") return [];
  const at = Date.parse(o.timestamp);
  if (Number.isNaN(at)) return [];
  const m = o.message ?? {};
  if (o.type === "message" && m.role === "assistant" && Array.isArray(m.content)) {
    return m.content.flatMap((p) => {
      if (p?.type !== "toolCall") return [];
      const args = p.arguments ?? {};
      if (p.name === "bash" && typeof args.command === "string") return shell(p.id, at, args.command);
      if ((p.name === "edit" || p.name === "write") && typeof args.path === "string") return [{ kind: "edit", id: p.id, at, file: args.path }];
      if (p.name !== "exec" || typeof args.code !== "string") return [];
      const code = args.code;
      const commands = [...code.matchAll(EXEC_COMMAND)].map((x) => literal(x[1]));
      const out = commands.length === 0 ? [] : shell(p.id, at, commands.join("\n"));
      for (const x of code.matchAll(PATCHED)) out.push({ kind: "edit", id: p.id, at, file: x[1].trim() });
      for (const call of code.split(/tools\.agents\(/).slice(1)) {
        if (!/\baction\s*:\s*["'](?:assign|spawn)["']/.test(call)) continue;
        const agent = field(call, "target") ?? field(call, "label") ?? field(call, "name") ?? "an agent";
        out.push({ kind: "handoff", at, agent, message: field(call, "message") ?? "" });
      }
      return out.filter((r) => r.kind !== "edit" || !SCRATCH.test(r.file));
    });
  }
  if (o.type === "message" && m.role === "toolResult") {
    const cell = m.details?.cellId === undefined ? undefined : String(m.details.cellId);
    return [{ kind: "result", id: m.toolCallId, at, out: resultText(m.content), failed: m.isError === true || /"exit_code":\s*[1-9]/.test(textOf(m.content)), cell, tool: m.toolName }];
  }
  return reports(o.type === "custom_message" ? textOf(o.content) : textOf(m.content), at);
}

/** A Pi tool result's text, with code mode's JSON outputs (`{"output": "…"}`) as their text. */
function resultText(content) {
  return textOf(content).split("\n").map((l) => {
    const j = l.startsWith("{") ? parse(l) : null;
    return j !== null && typeof j.output === "string" ? j.output : l;
  }).join("\n");
}

// ── Antigravity ─────────────────────────────────────────────────────────────────────────────────────────────────

/** What the person typed, inside Antigravity's wrapping; null for another agent's message. */
function agyPrompt(content) {
  const m = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(String(content ?? ""));
  return m === null || m[1].trimStart().startsWith("<") ? null : m[1];
}

/** The step a tool call's result is written in: the steps after the model's, one a call, in order. */
const stepOf = (o, k) => String(o.step_index + 1 + k);

/**
 * A step's time. Antigravity writes them to the second, so the step's number is added in thousandths of a millisecond:
 * two requests in one second stay two, in order (rows and tasks know a prompt by its time), and no time moves by a
 * second or more.
 */
const agyAt = (o) => Date.parse(o.created_at) + Math.min(o.step_index, 999_999) / 1000;

/**
 * One step of an Antigravity conversation as events: the person's request, the model's words, its questions (a
 * question's answer is the step after it), and the end of a turn, a reply that calls no tools.
 * @returns {Event[]}
 */
export function agyEvents(line) {
  const o = parse(line);
  if (o === null || typeof o.step_index !== "number") return [];
  const at = agyAt(o);
  if (Number.isNaN(at)) return [];
  if (o.type === "USER_INPUT") {
    const text = agyPrompt(o.content);
    const e = text === null ? null : prompt(at, text);
    return e === null ? [] : [e];
  }
  if (o.type === "GENERIC") {
    const a = /^A1: (.*)$/m.exec(String(o.content ?? ""));
    return a === null ? [] : [{ kind: "answer", at, id: String(o.step_index), text: a[1].trim() }];
  }
  if (o.type !== "PLANNER_RESPONSE") return [];
  const calls = Array.isArray(o.tool_calls) ? o.tool_calls : [];
  const text = typeof o.content === "string" ? o.content.trim() : "";
  const out = text === "" ? [] : [{ kind: "say", at, text }];
  calls.forEach((c, k) => {
    if (c?.name !== "ask_question") return;
    const qs = Array.isArray(c.args?.questions) ? c.args.questions : [];
    out.push({ kind: "ask", at, id: stepOf(o, k), text: String(qs[0]?.question ?? ""), more: Math.max(0, qs.length - 1) });
  });
  if (calls.length === 0) out.push({ kind: "end", at });
  return out;
}

/**
 * An Antigravity conversation's steps as evidence records: `run_command` and its result (the step after, by
 * position), `edit_file` and `write_file`, and work handed to a subagent. A command that runs on in the background
 * has a task id in that step instead, and its result comes later in a system message that names the task.
 * @param {string[]} lines @returns {Record[]}
 */
export function agyRecords(lines) {
  const steps = new Map();
  return lines.flatMap(agyLine).flatMap(({ task, ...r }) => {
    if (task === undefined) return [r];
    if (r.kind === "alias") {
      steps.set(task, r.id);
      return [];
    }
    return steps.has(task) ? [{ ...r, id: steps.get(task) }] : [];
  });
}

const BACKGROUND = /background task with task id: (\S+)/;
const FINISHED = /Task id "([^"]+)" finished with result:\n([\s\S]*?)(?:<\/SYSTEM_MESSAGE>|$)/;

function agyLine(line) {
  const o = parse(line);
  if (o === null || typeof o.step_index !== "number") return [];
  const at = agyAt(o);
  if (Number.isNaN(at)) return [];
  if (o.type === "SYSTEM_MESSAGE") {
    const done = FINISHED.exec(String(o.content ?? ""));
    if (done !== null) {
      const code = /Command exited with code (\d+)/.exec(done[2]);
      return [{ kind: "result", id: "", task: done[1], at, out: done[2].trim(), failed: code !== null && code[1] !== "0" }];
    }
  }
  if (o.type === "GENERIC") {
    const content = String(o.content ?? "");
    const background = BACKGROUND.exec(content);
    if (background !== null) return [{ kind: "alias", id: String(o.step_index), task: background[1] }];
    const code = /Command exited with code (\d+)/.exec(content);
    if (code === null && o.status !== "ERROR") return reports(content, at);
    const out = content.replace(/^(?:(?:Created|Completed) At: [^\n]*\n)+/, "");
    return [{ kind: "result", id: String(o.step_index), at, out, failed: o.status === "ERROR" || (code !== null && code[1] !== "0") }];
  }
  if (o.type === "USER_INPUT" || o.type === "SYSTEM_MESSAGE") return reports(String(o.content ?? ""), at);
  if (o.type !== "PLANNER_RESPONSE" || !Array.isArray(o.tool_calls)) return [];
  return o.tool_calls.flatMap((c, k) => {
    const args = c?.args ?? {};
    const id = stepOf(o, k);
    if (c?.name === "run_command" && typeof args.CommandLine === "string") return shell(id, at, args.CommandLine, String(args.toolSummary ?? ""));
    if ((c?.name === "edit_file" || c?.name === "write_file") && typeof args.Path === "string") return SCRATCH.test(args.Path) ? [] : [{ kind: "edit", id, at, file: args.Path }];
    if (c?.name === "invoke_subagent") return [{ kind: "handoff", at, agent: String(args.TypeName ?? args.Role ?? "a subagent"), message: String(args.Prompt ?? "") }];
    return [];
  });
}

// ── Shared ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Scratch files, which are not the work (evidence.js keeps the same rule for Claude Code). */
const SCRATCH = /^(?:\/private)?\/tmp\/|^\/var\/folders\/|^\$\{?(?:TMPDIR|TMP)\b|\*|\/\.gemini\/antigravity-cli\/brain\//;

/** A shell command as Claude Code's Bash records it, so evidence.js finds its checks and the files it edits. */
function shell(id, at, command, description = "") {
  const line = JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), message: { content: [{ type: "tool_use", id, name: "Bash", input: { command, description } }] } });
  // The time goes as given: an ISO string drops Antigravity's fraction of a millisecond.
  return recordsOf(line).filter((r) => r.kind !== "edit" || !SCRATCH.test(r.file)).map((r) => ({ ...r, at }));
}

/**
 * An agent's report in a message, as Claude Code's are read. Pi has them as `<herdr_agent_result name="…">` with the
 * task and the response in tags of their own: read as a report that repeats its task first.
 */
function reports(text, at) {
  const r = /<herdr_agent_result[^>]*\bname="([^"]*)"[^>]*>\s*(?:<task>([\s\S]*?)<\/task>)?\s*(?:<response>([\s\S]*?)(?:<\/response>|$))?/.exec(text);
  if (r !== null) return [{ kind: "report", at, agent: r[1], text: `Task: ${(r[2] ?? "").trim()}\n${(r[3] ?? "").trim()}\n` }];
  if (!text.includes("<agent_report")) return [];
  return recordsOf(JSON.stringify({ type: "user", timestamp: new Date(at).toISOString(), message: { content: text } })).map((r) => ({ ...r, at }));
}

// ── The harnesses ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {{
 *   id: "claude" | "pi" | "agy", name: string, speaker: string, writer: string, app: string, cli: string, label: string | null,
 *   events: (line: string) => Event[], records: (lines: string[]) => Record[],
 *   read: { pick: string[], keep: string, title: string, stamp: string },
 *   detail: { pick: string[], keep: string, stamp: string },
 *   argv: (prompt: string, schema: object) => string[], reply: (stdout: string) => any, model: string,
 * }} Harness
 */

/** @type {Record<string, Harness>} */
export const HARNESSES = {
  claude: {
    id: "claude", name: "Claude Code", speaker: "Claude", writer: "Sonnet", app: "claude-code", cli: "claude", label: null,
    events: (line) => {
      const e = parseLine(line);
      return e === null ? [] : [e];
    },
    records: (lines) => lines.flatMap(recordsOf),
    read: {
      pick: ['"turnOrigin":"human"', '"type":"queued_command"', '"subtype":"turn_duration"', '"role":"assistant","content":[{"type":"text"', '"name":"AskUserQuestion"', '"toolUseResult":{"questions"', '"subtype":"away_summary"', '"type":"ai-title"'],
      keep: String.raw`^\{"(parentUuid|type":"ai-title)`,
      title: `{"type":"ai-title"`,
      stamp: "timestamp",
    },
    detail: { pick: ['"type":"tool_use"', '"toolUseResult":{"stdout"', '"is_error":true', "<agent_report"], keep: String.raw`^\{"parentUuid`, stamp: "timestamp" },
    // Pinned rather than the `sonnet` alias, so a new release does not change the card unasked.
    model: "claude-sonnet-5-5",
    // No settings, hooks, plugins, MCP servers or tools of the person's, and no session saved: not one of their conversations.
    argv: (p, schema) => [
      "-p", p, "--model", "claude-sonnet-5-5", "--output-format", "json", "--json-schema", JSON.stringify(schema),
      "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config", "--tools", "", "--disable-slash-commands",
    ],
    reply: (stdout) => envelope(stdout, "claude"),
  },
  pi: {
    id: "pi", name: "Pi", speaker: "Pi", writer: "Terra", app: "pi", cli: "pi", label: "pi.session_file",
    events: piEvents,
    records: piRecords,
    read: {
      pick: ['"role":"user"', '"role":"assistant"', '"type":"session_info"'],
      keep: String.raw`^\{"type":"(message|session_info)"`,
      title: `{"type":"session_info"`,
      stamp: "timestamp",
    },
    detail: { pick: ['"type":"toolCall"', '"role":"toolResult"', "<agent_report", "<herdr_agent_result"], keep: String.raw`^\{"type":"(message|custom_message)"`, stamp: "timestamp" },
    // The newest Terra Pi knows: 6.2 is not in its catalog yet.
    model: "openai-codex/gpt-6.1-terra",
    // No session saved, and none of the person's tools, extensions, skills, templates, AGENTS.md files or MCP servers.
    // Pi has no JSON schema option: the schema is in the prompt and the object is read from the reply's text.
    argv: (p, schema) => [
      "--print", "--model", "openai-codex/gpt-6.1-terra", "--thinking", "medium", "--no-session", "--no-tools", "--no-extensions",
      "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes", "--no-mcp", "--no-approve", "--offline", "--",
      `${p}\n\nReply with only a JSON object matching this JSON schema, nothing else:\n${JSON.stringify(schema)}`,
    ],
    reply: (stdout) => objectIn(stdout),
  },
  agy: {
    id: "agy", name: "Antigravity", speaker: "Agy", writer: "Neon", app: "antigravity", cli: "agy", label: "antigravity.transcript_path",
    events: agyEvents,
    records: agyRecords,
    read: {
      pick: ['"type":"USER_INPUT"', '"type":"PLANNER_RESPONSE"', String.raw`\nA1: `],
      keep: String.raw`^\{"step_index"`,
      title: "",
      stamp: "created_at",
    },
    detail: { pick: ['"type":"PLANNER_RESPONSE"', '"type":"GENERIC"', "finished with result", "<agent_report"], keep: String.raw`^\{"step_index"`, stamp: "created_at" },
    model: "gemini-4-neon-low",
    // agy has no switch to leave the call out of the person's conversations: each one is saved as one.
    argv: (p, schema) => [
      "--print", p, "--model", "gemini-4-neon-low", "--effort", "low", "--output-format", "json", "--json-schema", JSON.stringify(schema), "--disable-slash-commands",
    ],
    reply: (stdout) => {
      const reply = objectIn(stdout);
      if (reply.status !== "SUCCESS") throw new Error(flat(String(reply.error ?? reply.response ?? reply.status ?? "agy failed")));
      if (reply.structured_output !== null && typeof reply.structured_output === "object") return reply.structured_output;
      return objectIn(String(reply.response ?? ""));
    },
  },
};

/** The harness an agent runs in, by the app Herdr says it is, or null for one the timeline does not read. */
export function harnessOf(agent) {
  if (agent.app === "claude-code" || (agent.app == null && /claude/i.test(agent.program?.name ?? ""))) return HARNESSES.claude;
  if (agent.app === "pi") return HARNESSES.pi;
  if (agent.app === "antigravity") return HARNESSES.agy;
  return null;
}

/** READ's arguments after the path and offset (scripts.js): what the harness keeps of its transcript. */
export const readArgs = (h) => [h.read.keep, h.read.title, ...h.read.pick];

/** DETAIL's arguments after the path (scripts.js): the harness's lines, in the stretches given as ISO pairs. */
export const detailArgs = (h, isoPairs) => [h.detail.stamp, h.detail.keep, isoPairs.join(" "), ...h.detail.pick];
