import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCATE, READ } from "./scripts.js";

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
