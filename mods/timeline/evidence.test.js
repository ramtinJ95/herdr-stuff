import { test } from "node:test";
import assert from "node:assert/strict";
import { commitsOf, evidence, recordsOf, segmentsOf, verdict } from "./evidence.js";

const T = (hhmm) => Date.parse(`2026-12-10T${hhmm}:00.000Z`);
const iso = (hhmm) => new Date(T(hhmm)).toISOString();
// Lines in the transcript's own shape: the conversation's lines start with parentUuid, the time comes after the message.
const line = (o, hhmm) => JSON.stringify({ parentUuid: "p", isSidechain: false, ...o, timestamp: iso(hhmm) });
const use = (hhmm, id, name, input) => line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } }, hhmm);
const bash = (hhmm, id, command, description = "") => use(hhmm, id, "Bash", { command, description });
const result = (hhmm, id, stdout, { error = false, stderr = "" } = {}) => line({ type: "user", message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: stdout, is_error: error }] },
  toolUseResult: { stdout, stderr, interrupted: false, isImage: false } }, hhmm);
const report = (hhmm, name, task, body) => line({ type: "user", message: { role: "user", content: `The shepherdr plugin sent a message:\n<agent_report target="t2s7" name="${name}" status="done">\nTask: ${task}\n${body}\n</agent_report>\n\nThis is how Claude Code surfaces a prompt` },
  origin: { kind: "plugin", name: "shepherdr" } }, hhmm);
const all = (lines) => lines.flatMap(recordsOf);

test("a line's records: commands, their results, edits, hand-offs and reports", () => {
  assert.deepEqual(recordsOf(bash("17:00", "a", "node --test x.test.js", "Run tests")), [{ kind: "run", id: "a", at: T("17:00"), command: "node --test x.test.js", description: "Run tests" }]);
  assert.deepEqual(recordsOf(result("17:01", "a", "ℹ pass 3\nℹ fail 0")), [{ kind: "result", id: "a", at: T("17:01"), out: "ℹ pass 3\nℹ fail 0", failed: false }]);
  assert.equal(recordsOf(result("17:01", "a", "", { error: true, stderr: "boom" }))[0].failed, true);
  assert.deepEqual(recordsOf(use("17:02", "b", "Edit", { replace_all: false, file_path: "/r/mods/a.js" })), [{ kind: "edit", id: "b", at: T("17:02"), file: "/r/mods/a.js" }]);
  // A file written by the shell counts as an edit; a scratch file in a temp folder does not.
  assert.deepEqual(recordsOf(bash("17:03", "c", "cat > mods/b.js <<'EOF'\nx\nEOF")).map((r) => r.kind), ["run", "edit"]);
  assert.deepEqual(recordsOf(bash("17:03", "c", "cat > /tmp/claude-501/s.js <<'EOF'")).map((r) => r.kind), ["run"]);
  assert.deepEqual(recordsOf(bash("17:03", "c", "sed -i '' 's/a/b/' $TMPDIR/try.mjs")).map((r) => r.kind), ["run"]);
  assert.deepEqual(recordsOf(use("17:03", "c", "Write", { file_path: "/tmp/claude-501/try.mjs" })), []);
  assert.deepEqual(recordsOf(bash("17:03", "c", "sed -i '' 's/a/b/' mods/*.test.js")).map((r) => r.kind), ["run"]);
  // A report that came mid-turn, attached to it.
  const note = line({ type: "attachment", attachment: { type: "plugin_note", plugin: "shepherdr", content: ['<agent_report target="t1" name="v" status="done">\nTask: x\nDone.\n</agent_report>'] } }, "17:30");
  assert.deepEqual(recordsOf(note), [{ kind: "report", at: T("17:30"), agent: "v", text: "Task: x\nDone.\n" }]);
  // One sent as a message of text parts.
  const parts = line({ type: "user", message: { role: "user", content: [{ type: "text", text: 'The shepherdr plugin sent a message:\n<agent_report name="v">\nTask: x\nDone.\n</agent_report>' }] } }, "17:31");
  assert.equal(recordsOf(parts)[0].kind, "report");
  // One that came back as the result of a hand-off that waited for it.
  const waited = line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "z", content: '<agent_report name="v">\nTask: x\nDone.\n</agent_report>' }] } }, "17:32");
  assert.equal(recordsOf(waited)[0].kind, "report");
  assert.deepEqual(recordsOf(bash("17:03", "c", "node x.js 2>&1 | tail -3")).map((r) => r.kind), ["run"]);
  assert.equal(recordsOf(bash("17:03", "c", "sed -i '' 's/a/b/' mods/timeline/main.js && grep -n x draw.js"))[1].file, "mods/timeline/main.js");
  assert.equal(recordsOf(bash("17:03", "c", "sed -i '' 's/a || b/c/' main.js && grep -n x draw.js"))[1].file, "main.js");
  const handoff = recordsOf(use("17:04", "d", "mcp__shepherdr__agents", { action: "assign", target: "timeline-verify", message: "Reopen the pane" }));
  assert.deepEqual(handoff, [{ kind: "handoff", at: T("17:04"), agent: "timeline-verify", message: "Reopen the pane" }]);
  assert.deepEqual(recordsOf(use("17:04", "d", "mcp__shepherdr__agents", { action: "read", target: "x" })), []);
  assert.deepEqual(recordsOf(report("17:20", "timeline-verify", "Reopen the pane", "Reopened. All fine.")), [{ kind: "report", at: T("17:20"), agent: "timeline-verify", text: "Task: Reopen the pane\nReopened. All fine.\n" }]);
  assert.deepEqual(recordsOf(line({ type: "assistant", isSidechain: true, message: { content: [{ type: "tool_use", id: "e", name: "Bash", input: { command: "ls" } }] } }, "17:05")), []);
  assert.deepEqual(recordsOf("not json"), []);
});

test("what a runner said of itself", () => {
  assert.deepEqual(verdict("✔ one\nℹ tests 31\nℹ pass 31\nℹ fail 0\n"), { passed: true, detail: "31 pass, 0 fail" });
  assert.deepEqual(verdict("ℹ pass 30\nℹ fail 1"), { passed: false, detail: "30 pass, 1 fail" });
  assert.deepEqual(verdict("check passed: /x/mods/timeline"), { passed: true, detail: "check passed" });
  // Piped through tail with no summary in it: the exit code says nothing, so nothing is claimed.
  assert.equal(verdict("some output"), null);
  // Cut down to its pass lines (grep pass): a failure may be gone, so no tick.
  assert.equal(verdict("ℹ pass 0"), null);
  assert.equal(verdict("ℹ fail 0"), null);
  assert.deepEqual(verdict("check passed: a\ncheck failed: b"), { passed: false, detail: "check failed" });
});

test("a task's evidence: its checks, hand-offs, files and commits, by time", () => {
  const lines = [
    bash("17:00", "a", "node --test mods/timeline/*.test.js 2>&1 | tail -3", "Run timeline tests"),
    result("17:01", "a", "ℹ pass 30\nℹ fail 1"),
    use("17:02", "b", "Edit", { file_path: "/r/mods/timeline/draw.js" }),
    bash("17:03", "c", "node --test mods/timeline/*.test.js"),
    result("17:03", "c", "ℹ pass 31\nℹ fail 0"),
    use("17:04", "d", "mcp__shepherdr__agents", { action: "assign", target: "timeline-verify", message: "Reopen the pane" }),
    use("17:05", "e", "Write", { file_path: "/r/mods/timeline/README.md" }),
    bash("17:06", "f", "sh $TMPDIR/commits.sh"),
    result("17:06", "f", "70d8902 files:1 ℹ pass 7\n9954a44 files:2\nsha256 0123456789 facade\n"),
    // The next task's: outside the segment.
    bash("17:30", "g", "npm test"),
    result("17:31", "g", "ℹ pass 1\nℹ fail 0"),
    report("17:40", "timeline-verify", "Reopen the pane", "\n**Reopened** and tested.\nMore."),
    use("17:07", "h", "mcp__shepherdr__agents", { action: "assign", target: "timeline-check", message: "Check it" }),
    report("17:41", "timeline-check", "Check it", "Check passed, exit 0:\n```text\ncheck passed: /x\n```"),
    // A later task for the same agent, reported on after: not the first hand-off's report.
    use("17:08", "i", "mcp__shepherdr__agents", { action: "assign", target: "timeline-check", message: "Check it again" }),
    report("17:50", "timeline-check", "Check it again", "Second look: fine."),
    // A report that repeats no task, after a later hand-off: that one's, not the first's.
    use("17:08", "j", "mcp__shepherdr__agents", { action: "spawn", label: "timeline design", message: "Design it" }),
    use("17:09", "k", "mcp__shepherdr__agents", { action: "assign", target: "timeline-design", message: "Design more" }),
    line({ type: "user", message: { content: '<agent_report name="timeline-design">\nAll designed.\n</agent_report>' } }, "17:55"),
  ];
  const ev = evidence(all(lines), [{ from: T("16:59"), to: T("17:10") }]);
  assert.deepEqual(ev.items.map((i) => (i.kind === "check" ? [i.status, i.label, i.detail] : [i.agent, i.report])), [
    ["failed", "Run timeline tests", "30 pass, 1 fail"],
    ["passed", "node --test mods/timeline/*.test.js", "31 pass, 0 fail"],
    // The report came after the person moved on, and is still the hand-off's.
    ["timeline-verify", "Reopened and tested."],
    ["timeline-check", "Check passed, exit 0: check passed: /x"],
    ["timeline-check", "Second look: fine."],
    ["timeline design", null],
    ["timeline-design", "All designed."],
  ]);
  assert.deepEqual(ev.files, ["draw.js", "README.md"]);
  assert.deepEqual(ev.editedAfter, { at: T("17:05"), files: ["README.md"] });
  assert.equal(ev.checked, true);
  // Words that may be hashes, for git to say which are commits: not a number, not a word.
  assert.deepEqual(ev.hashes, ["70d8902", "9954a44"]);
});

test("a tool that failed: a command that exited non-zero, an edit that did not apply", () => {
  const failed = (hhmm, id, text) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: `<tool_use_error>${text}</tool_use_error>`, is_error: true, tool_use_id: id }] },
    toolUseResult: `Error: ${text}` }, hhmm);
  const lines = [
    use("17:00", "a", "Edit", { file_path: "/r/a.js" }),
    failed("17:00", "a", "File does not exist."),
    bash("17:01", "b", "node --test"),
    failed("17:01", "b", "Exit code 1\nℹ pass 2\nℹ fail 1"),
    use("17:02", "c", "Edit", { file_path: "/r/b.js" }),
  ];
  const ev = evidence(all(lines), [{ from: T("17:00"), to: T("17:10") }]);
  assert.deepEqual(ev.files, ["b.js"]);
  assert.deepEqual(ev.items.map((i) => [i.status, i.detail]), [["failed", "2 pass, 1 fail"]]);
});

test("a script written through a heredoc is not a check because it names a test runner", () => {
  const lines = [bash("17:00", "a", "python3 - <<'EOF'\nCHECK = 'vitest|jest|npm test'\nEOF\ngrep -n x a.js"), result("17:00", "a", "1: x"),
    bash("17:01", "b", "cat > a.sh <<EOF\nexit 0\nEOF\nnpm test"), result("17:01", "b", "ℹ pass 1\nℹ fail 0")];
  const ev = evidence(all(lines), [{ from: T("17:00"), to: T("17:10") }]);
  assert.deepEqual(ev.items.map((i) => i.status), ["passed"]);
});

test("no check, a check with no summary, and a check whose result never came", () => {
  const lines = [
    use("17:00", "a", "Edit", { file_path: "/r/a.js" }),
    bash("17:01", "b", "npm test | grep -c ok"),
    result("17:01", "b", "12"),
    bash("17:02", "c", "herdr-app check"),
  ];
  const ev = evidence(all(lines), [{ from: T("17:00"), to: T("17:10") }]);
  assert.deepEqual(ev.items.map((i) => [i.status, i.detail]), [["ran", "12"], ["ran", "no result in the transcript"]]);
  assert.equal(ev.editedAfter, null);
  assert.equal(evidence(all(lines.slice(0, 1)), [{ from: T("17:00"), to: T("17:10") }]).checked, false);
});

test("a task's segments run from each of its prompts to the next prompt of any task", () => {
  const all = [T("17:00"), T("17:10"), T("17:20"), T("17:30")];
  assert.deepEqual(segmentsOf([T("17:00"), T("17:20")], all, T("18:00")), [{ from: T("17:00"), to: T("17:10") }, { from: T("17:20"), to: T("17:30") }]);
  assert.deepEqual(segmentsOf([T("17:30")], all, T("18:00")), [{ from: T("17:30"), to: T("18:00") }]);
});

test("the commits git knows among a task's hashes, made while it was worked on, in the order made", () => {
  const sec = (hhmm) => T(hhmm) / 1000;
  const listing = [`9954a44\t${sec("17:06")}\t12\tfeat: the rail`, `70d8902\t${sec("17:06")}\t11\tfeat: the rows`, `5ce6dec\t${sec("09:00")}\t10\tdocs: older`, ""].join("\n");
  assert.deepEqual(commitsOf(listing, [{ from: T("17:00"), to: T("17:10") }]), [
    { hash: "70d8902", at: T("17:06"), subject: "feat: the rows" },
    { hash: "9954a44", at: T("17:06"), subject: "feat: the rail" },
  ]);
});
