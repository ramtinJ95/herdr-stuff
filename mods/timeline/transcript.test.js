import { test } from "node:test";
import assert from "node:assert/strict";
import { addLines, build, hostPath, linksOf, parseLine, promptText, refsOf, urlsIn } from "./transcript.js";

const T = (hhmm) => Date.parse(`2026-12-10T${hhmm}:00.000Z`);
const iso = (hhmm) => new Date(T(hhmm)).toISOString();
const line = (o) => JSON.stringify({ parentUuid: "p", isSidechain: false, ...o });
const you = (hhmm, content, extra = {}) => line({ type: "user", timestamp: iso(hhmm), turnOrigin: "human", origin: { kind: "human" }, message: { role: "user", content }, ...extra });
const say = (hhmm, text) => line({ type: "assistant", timestamp: iso(hhmm), message: { role: "assistant", content: [{ type: "text", text }] } });
const end = (hhmm) => line({ type: "system", subtype: "turn_duration", timestamp: iso(hhmm), durationMs: 1 });
const ask = (hhmm, id, question) => line({ type: "assistant", timestamp: iso(hhmm), message: { role: "assistant", content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions: [{ question }] } }] } });
const answer = (hhmm, id, text) => line({ type: "user", timestamp: iso(hhmm), toolUseResult: { questions: [{}], answers: { q: text } }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id }] } });

test("a person's prompt, a slash command, and what Claude Code puts in a person's turn", () => {
  assert.equal(promptText("  Add a dark mode  "), "Add a dark mode");
  assert.equal(promptText("<command-message>x</command-message>\n<command-name>/review</command-name>\n<command-args>the login</command-args>"), "/review the login");
  assert.equal(promptText("<bash-stdout>ok</bash-stdout>"), null);
  assert.equal(promptText([{ type: "text", text: "look" }, { type: "image" }]), "look");
  assert.deepEqual(parseLine(you("17:00", "[Image #1] [Image #2] Look at these")), { kind: "you", at: T("17:00"), text: "Look at these", images: 2 });
  assert.equal(parseLine(you("17:00", "[Image #4]. Look at these")).text, "Look at these");
  // Sent while the agent was at work: queued, and handed over mid-turn.
  const queued = (prompt, kind) => JSON.stringify({ parentUuid: "p", isSidechain: false, type: "attachment", timestamp: "2026-12-10T17:05:00.000Z",
    attachment: { type: "queued_command", prompt, commandMode: "prompt", origin: { kind } } });
  assert.deepEqual(parseLine(queued("also make it smaller", "human")), { kind: "you", at: Date.parse("2026-12-10T17:05:00.000Z"), text: "also make it smaller", images: 0 });
  assert.equal(parseLine(queued([{ type: "text", text: "[Image #6] this is what i meant" }, { type: "image" }], "human")).images, 1);
  assert.equal(parseLine(queued("a report", "agent")), null);
  assert.equal(parseLine(you("17:00", "...and then [Image #1]")).text, "...and then");
});

test("lines become events; what the timeline has no use for is dropped", () => {
  assert.deepEqual(parseLine(you("17:14", "Add a dark mode")), { kind: "you", at: T("17:14"), text: "Add a dark mode", images: 0 });
  assert.deepEqual(parseLine(say("17:20", "Done.")), { kind: "say", at: T("17:20"), text: "Done." });
  assert.deepEqual(parseLine(end("17:21")), { kind: "end", at: T("17:21") });
  assert.deepEqual(parseLine(ask("17:52", "tu1", "Per device?")), { kind: "ask", at: T("17:52"), id: "tu1", text: "Per device?", more: 0 });
  assert.deepEqual(parseLine(answer("18:00", "tu1", "Per account")), { kind: "answer", at: T("18:00"), id: "tu1", text: "Per account" });
  assert.deepEqual(parseLine(JSON.stringify({ type: "ai-title", aiTitle: "Dark mode" })), { kind: "title", at: null, text: "Dark mode" });
  assert.equal(parseLine(you("17:14", "task done", { origin: { kind: "task-notification" }, turnOrigin: "task_notification" })), null);
  assert.equal(parseLine(line({ type: "assistant", isSidechain: true, timestamp: iso("17:00"), message: { content: [{ type: "text", text: "x" }] } })), null);
  assert.equal(parseLine('{"type":"user","timest'), null);
  const recap = line({ type: "system", subtype: "away_summary", timestamp: iso("19:00"), content: "We built it. (disable recaps in /config)" });
  assert.deepEqual(parseLine(recap), { kind: "recap", at: T("19:00"), text: "We built it." });
});

test("a turn is one Claude row: its last words, and how many more it said", () => {
  const feed = addLines({ title: null, events: [] }, [
    you("17:14", "Add a dark mode"), say("17:20", "Looking."), say("17:35", "First dark version."), end("17:36"),
    you("17:39", "Borders too bright"), ask("17:52", "tu1", "Per device or per account?"), answer("18:05", "tu1", "Account"),
    say("18:11", "Done: follows the system setting."), end("18:11"), JSON.stringify({ type: "ai-title", aiTitle: "Dark mode" }),
  ]);
  assert.equal(feed.title, "Dark mode");
  const { rows, intervals, prompts } = build(feed.events, { now: T("19:13"), status: "idle" });
  assert.equal(prompts, 2);
  assert.deepEqual(rows.map((r) => [r.kind, r.at]), [["you", T("17:14")], ["claude", T("17:35")], ["you", T("17:39")], ["ask", T("17:52")], ["claude", T("18:11")]]);
  assert.equal(rows[1].more, 1);
  assert.equal(rows[3].answer, "Account");
  assert.deepEqual(intervals, [
    { from: T("17:14"), to: T("17:36"), state: "working" },
    { from: T("17:52"), to: T("18:05"), state: "blocked" },
    { from: T("17:39"), to: T("18:11"), state: "working" },
  ]);
});

test("a line read twice is one event", () => {
  const once = addLines({ title: null, events: [] }, [you("17:14", "Go"), say("17:20", "Done.")]);
  const twice = addLines(once, [say("17:20", "Done."), end("17:21")]);
  assert.deepEqual(twice.events.map((e) => e.kind), ["you", "say", "end"]);
});

test("an open turn runs to now while the agent works, and an unanswered question waits", () => {
  const events = addLines({ title: null, events: [] }, [you("18:58", "Check checkout"), say("19:00", "Running it.")]).events;
  const { rows, intervals } = build(events, { now: T("19:18"), status: "working" });
  assert.equal(rows.at(-1).ongoing, true);
  assert.deepEqual(intervals, [{ from: T("18:58"), to: T("19:18"), state: "working" }]);
  const asked = addLines({ title: null, events: [] }, [you("18:00", "Go"), ask("18:10", "q", "Which?")]).events;
  const blocked = build(asked, { now: T("18:30"), status: "blocked" });
  assert.equal(blocked.rows.at(-1).waiting, true);
  assert.deepEqual(blocked.intervals[0], { from: T("18:10"), to: T("18:30"), state: "blocked" });
});

test("links: each once, newest first, GitHub refs left to the chips", () => {
  assert.deepEqual(urlsIn("see https://plover.dev/pricing. and localhost:3000/x,"), ["https://plover.dev/pricing", "localhost:3000/x"]);
  const rows = [
    { kind: "you", at: 1, text: "on localhost:3000/pricing" },
    { kind: "claude", at: 2, all: ["Preview is https://pr-131.preview.plover.dev", "Opened https://github.com/o/r/pull/131"] },
    { kind: "claude", at: 3, all: ["Live at https://plover.dev/pricing and localhost:3000/pricing"] },
  ];
  assert.deepEqual(linksOf(rows).map((l) => [l.host, l.path, l.at]), [
    ["localhost:3000", "/pricing", 3], ["plover.dev", "/pricing", 3], ["pr-131.preview.plover.dev", "", 2],
  ]);
  assert.deepEqual(hostPath("https://a.dev/"), { host: "a.dev", path: "" });
});

test("refs: pull requests and issues by link or by name, most recent first", () => {
  const rows = [
    { kind: "claude", at: 1, all: ["Opened https://github.com/o/r/pull/131, which closes #128."] },
    { kind: "you", at: 2, text: "merge PR #131" },
    { kind: "claude", at: 3, all: ["Merged #140."] },
  ];
  assert.deepEqual(refsOf(rows, null), [
    { kind: "pr", n: 140, url: null },
    { kind: "pr", n: 131, url: "https://github.com/o/r/pull/131" },
    { kind: "issue", n: 128, url: null },
  ]);
  assert.deepEqual(refsOf(rows, "o/r")[2], { kind: "issue", n: 128, url: "https://github.com/o/r/issues/128" });
});
