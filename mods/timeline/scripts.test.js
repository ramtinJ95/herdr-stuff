import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMITS, DETAIL, LOCATE, READ } from "./scripts.js";
import { HARNESSES, detailArgs, readArgs } from "./harness.js";

const run = (script, args, env = {}) => execFileSync("sh", ["-c", script, "sh", ...args], { env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 16 << 20 });
const read = (path, offset, h = HARNESSES.claude) => {
  const [size, ...rest] = run(READ, [path, String(offset), ...readArgs(h)]).split("\n");
  return { size: Number(size), lines: rest.slice(0, rest.indexOf("--shots--")).filter((l) => l !== "") };
};

test("READ leaves a line still being written for the next read", () => {
  const dir = mkdtempSync(join(tmpdir(), "timeline-"));
  try {
    const f = join(dir, "t.jsonl");
    const first = '{"parentUuid":null,"turnOrigin":"human","n":1}\n';
    const second = '{"parentUuid":"a","turnOrigin":"human","n":2}\n';
    writeFileSync(f, first + second.slice(0, 20));
    const a = read(f, 0);
    assert.equal(a.size, first.length);
    assert.equal(a.lines.filter((l) => l.endsWith("}")).length, 1);
    appendFileSync(f, second.slice(20));
    const b = read(f, a.size);
    assert.equal(b.size, first.length + second.length);
    assert.deepEqual(b.lines, [second.trim()]);
    // Only part of a line written since the last read: nothing is taken yet.
    appendFileSync(f, '{"parentUuid":"b"');
    assert.deepEqual(read(f, b.size), { size: b.size, lines: [] });
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("READ leaves a half-written record longer than its first window for the next read", () => {
  const dir = mkdtempSync(join(tmpdir(), "timeline-"));
  try {
    const f = join(dir, "t.jsonl");
    const first = '{"parentUuid":null,"turnOrigin":"human","n":1}\n';
    const big = `{"parentUuid":"a","turnOrigin":"human","pad":"${"x".repeat(1_200_000)}"}\n`;
    writeFileSync(f, first + big.slice(0, 1_100_000));
    assert.equal(read(f, 0).size, first.length);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("LOCATE finds no transcript for a known session without one, not the folder's newest", () => {
  const home = mkdtempSync(join(tmpdir(), "timeline-home-"));
  try {
    const project = join(home, ".claude/projects/-work-app");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "other.jsonl"), "{}\n");
    assert.equal(run(LOCATE, ["new-session", "", "/work/app"], { HOME: home }), "");
    assert.equal(run(LOCATE, ["", "", "/work/app"], { HOME: home }).trim(), join(project, "other.jsonl"));
    writeFileSync(join(project, "new-session.jsonl"), "{}\n");
    assert.equal(run(LOCATE, ["new-session", "", "/work/app"], { HOME: home }).trim(), join(project, "new-session.jsonl"));
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("DETAIL keeps a task's tool calls and results by time, and agents' reports from any time", () => {
  const dir = mkdtempSync(join(tmpdir(), "timeline-"));
  try {
    const f = join(dir, "t.jsonl");
    const at = (hhmm) => `"timestamp":"2026-12-10T${hhmm}:00.000Z"`;
    const lines = {
      before: `{"parentUuid":"a","message":{"content":[{"type":"tool_use","name":"Bash"}]},${at("16:00")}}`,
      call: `{"parentUuid":"b","message":{"content":[{"type":"tool_use","name":"Bash"}]},${at("17:05")}}`,
      result: `{"parentUuid":"c","toolUseResult":{"stdout":"ok"},${at("17:06")}}`,
      text: `{"parentUuid":"d","message":{"content":[{"type":"text","text":"hi"}]},${at("17:07")}}`,
      quoted: `{"type":"summary","note":"\\"type\\":\\"tool_use\\"",${at("17:07")}}`,
      report: `{"parentUuid":"e","message":{"content":"<agent_report name=\\"x\\">done</agent_report>"},${at("19:00")}}`,
      huge: `{"parentUuid":"f","message":{"content":[{"type":"tool_use","name":"Write","input":{"content":"${"x".repeat(300_000)}"}}]},${at("17:08")}}`,
    };
    writeFileSync(f, Object.values(lines).join("\n") + "\n");
    const out = run(DETAIL, [f, ...detailArgs(HARNESSES.claude, ["2026-12-10T17:00:00.000Z", "2026-12-10T17:10:00.000Z"])]).split("\n").filter(Boolean);
    assert.deepEqual(out, [lines.call, lines.result, lines.report]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("READ and DETAIL keep Pi's and Antigravity's own lines, and Pi's latest name last", () => {
  const dir = mkdtempSync(join(tmpdir(), "timeline-"));
  try {
    const pi = join(dir, "pi.jsonl");
    const p = {
      session: '{"type":"session","id":"s","timestamp":"2026-12-10T17:00:00.000Z"}',
      name: '{"type":"session_info","id":"a","timestamp":"2026-12-10T17:00:00.000Z","name":"Dark mode"}',
      you: '{"type":"message","id":"b","timestamp":"2026-12-10T17:01:00.000Z","message":{"role":"user","content":[{"type":"text","text":"go"}]}}',
      call: '{"type":"message","id":"c","timestamp":"2026-12-10T17:02:00.000Z","message":{"role":"assistant","content":[{"type":"toolCall","id":"x","name":"bash","arguments":{"command":"ls"}}],"stopReason":"toolUse"}}',
      result: '{"type":"message","id":"d","timestamp":"2026-12-10T17:03:00.000Z","message":{"role":"toolResult","toolCallId":"x","content":[{"type":"text","text":"\\"role\\":\\"user\\""}]}}',
      said: '{"type":"message","id":"e","timestamp":"2026-12-10T17:04:00.000Z","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"stopReason":"stop"}}',
      late: '{"type":"custom_message","customType":"herdr-agent-event","content":"<herdr_agent_result name=\\"v\\"><task>x</task><response>ok</response></herdr_agent_result>","id":"f","timestamp":"2026-12-10T20:00:00.000Z"}',
    };
    writeFileSync(pi, Object.values(p).join("\n") + "\n");
    assert.deepEqual(read(pi, 0, HARNESSES.pi).lines, [p.you, p.call, p.said, p.name]);
    const window = ["2026-12-10T17:02:00.000Z", "2026-12-10T17:03:30.000Z"];
    assert.deepEqual(run(DETAIL, [pi, ...detailArgs(HARNESSES.pi, window)]).split("\n").filter(Boolean), [p.call, p.result, p.late]);

    const agy = join(dir, "agy.jsonl");
    const a = {
      you: '{"step_index":1,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"2026-12-10T17:01:00Z","content":"<USER_REQUEST>\\ngo\\n</USER_REQUEST>"}',
      call: '{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-12-10T17:02:00Z","tool_calls":[{"name":"run_command","args":{"CommandLine":"ls"}}]}',
      result: '{"step_index":3,"source":"MODEL","type":"GENERIC","status":"DONE","created_at":"2026-12-10T17:03:00Z","content":"Command exited with code 0."}',
      answer: '{"step_index":4,"source":"MODEL","type":"GENERIC","status":"DONE","created_at":"2026-12-10T17:05:00Z","content":"Created At: x\\nA1: Per account"}',
      system: '{"step_index":5,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","created_at":"2026-12-10T17:06:00Z","content":"note"}',
    };
    writeFileSync(agy, Object.values(a).join("\n") + "\n");
    assert.deepEqual(read(agy, 0, HARNESSES.agy).lines, [a.you, a.call, a.answer]);
    assert.deepEqual(run(DETAIL, [agy, ...detailArgs(HARNESSES.agy, window)]).split("\n").filter(Boolean), [a.call, a.result]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("COMMITS says which words name commits, with when each was made", () => {
  const dir = mkdtempSync(join(tmpdir(), "timeline-"));
  try {
    const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "@1796947951 +0000", GIT_COMMITTER_DATE: "@1796947951 +0000" } });
    git("init", "-q");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "second");
    const [second, first] = git("log", "--format=%h").trim().split("\n");
    const out = run(COMMITS, [dir, second, "deadbee1", first, second]).trim().split("\n").sort();
    assert.deepEqual(out, [`${first}\t1796947951\t1\tfirst`, `${second}\t1796947951\t2\tsecond`].sort());
    // Nothing that names a commit, no words, or no repository: nothing, not HEAD.
    assert.equal(run(COMMITS, [dir, "deadbee1"]), "");
    assert.equal(run(COMMITS, [dir]), "");
    assert.equal(run(COMMITS, [join(dir, "none"), first]), "");
  } finally {
    rmSync(dir, { recursive: true });
  }
});
