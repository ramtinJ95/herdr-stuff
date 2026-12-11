import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMITS, DETAIL, LOCATE, READ } from "./scripts.js";

const run = (script, args, env = {}) => execFileSync("sh", ["-c", script, "sh", ...args], { env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 16 << 20 });
const read = (path, offset) => {
  const [size, ...rest] = run(READ, [path, String(offset)]).split("\n");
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
    const out = run(DETAIL, [f, "2026-12-10T17:00:00.000Z", "2026-12-10T17:10:00.000Z"]).split("\n").filter(Boolean);
    assert.deepEqual(out, [lines.call, lines.result, lines.report]);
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
