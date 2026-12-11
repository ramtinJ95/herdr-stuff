import { test } from "node:test";
import assert from "node:assert/strict";
import { HARNESSES, agyEvents, agyRecords, harnessOf, piEvents, piRecords } from "./harness.js";
import { build } from "./transcript.js";
import { evidence } from "./evidence.js";

const T = (hhmm) => Date.parse(`2026-12-10T${hhmm}:00.000Z`);
const iso = (hhmm) => new Date(T(hhmm)).toISOString();

// Pi: lines as its sessions write them (session-format.md).
const pi = (hhmm, message) => JSON.stringify({ type: "message", id: "i", parentId: "p", timestamp: iso(hhmm), message });
const piYou = (hhmm, content) => pi(hhmm, { role: "user", content });
const piSay = (hhmm, text, stopReason = "stop") => pi(hhmm, { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text }], stopReason });
const piCall = (hhmm, id, name, args) => pi(hhmm, { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], stopReason: "toolUse" });
const piResult = (hhmm, id, text, isError = false) => pi(hhmm, { role: "toolResult", toolCallId: id, toolName: "exec", content: [{ type: "text", text }], isError });

// Antigravity: steps as transcript_full.jsonl writes them, times to the second.
const agy = (step, hhmm, o) => JSON.stringify({ step_index: step, source: "MODEL", status: "DONE", created_at: `2026-12-10T${hhmm}:00Z`, ...o });
const agyYou = (step, hhmm, text) => agy(step, hhmm, { source: "USER_EXPLICIT", type: "USER_INPUT", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x.\n</ADDITIONAL_METADATA>` });
const agyPlan = (step, hhmm, content, calls) => agy(step, hhmm, { type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", ...(content === null ? {} : { content }), ...(calls === null ? {} : { tool_calls: calls }) });
const agyGeneric = (step, hhmm, content, status = "DONE") => agy(step, hhmm, { type: "GENERIC", status, content: `Created At: x\nCompleted At: y\n${content}` });

test("the agents the timeline follows, by the app Herdr says they are", () => {
  assert.equal(harnessOf({ app: "claude-code" }).id, "claude");
  assert.equal(harnessOf({ app: "pi" }).id, "pi");
  assert.equal(harnessOf({ app: "antigravity" }).id, "agy");
  assert.equal(harnessOf({ app: "codex" }), null);
});

test("Pi: prompts, words and turn ends; Herdr's notes and other agents' messages are not prompts", () => {
  assert.deepEqual(piEvents(piYou("17:00", [{ type: "text", text: "Add a dark mode" }])), [{ kind: "you", at: T("17:00"), text: "Add a dark mode", images: 0 }]);
  assert.deepEqual(piEvents(piYou("17:00", "<hc>t2ry exited</hc>")), []);
  assert.equal(piEvents(piYou("17:00", [{ type: "text", text: "look" }, { type: "image", data: "", mimeType: "image/png" }]))[0].images, 1);
  assert.deepEqual(piEvents(piSay("17:05", "Done.")), [{ kind: "say", at: T("17:05"), text: "Done." }, { kind: "end", at: T("17:05") }]);
  assert.deepEqual(piEvents(piSay("17:03", "Reading the files.", "toolUse")), [{ kind: "say", at: T("17:03"), text: "Reading the files." }]);
  assert.deepEqual(piEvents(pi("17:05", { role: "assistant", content: [], stopReason: "error" })), [{ kind: "end", at: T("17:05") }]);
  assert.deepEqual(piEvents(piSay("17:05", "Cut off", "length")).map((e) => e.kind), ["say", "end"]);
  assert.deepEqual(piEvents(JSON.stringify({ type: "session_info", timestamp: iso("17:00"), name: "Dark mode" })), [{ kind: "title", at: null, text: "Dark mode" }]);
  assert.deepEqual(piEvents(JSON.stringify({ type: "custom_message", customType: "herdr-agent-message", timestamp: iso("17:00"), content: "<herdr_sender />do it" })), []);
  assert.deepEqual(piEvents("not json"), []);
  const { rows } = build([piYou("17:00", "Go"), piSay("17:03", "Looking.", "toolUse"), piSay("17:05", "Done.")].flatMap(piEvents), { now: T("18:00"), status: "idle" });
  assert.deepEqual(rows.map((r) => [r.kind, r.text]), [["you", "Go"], ["claude", "Done."]]);
});

test("Pi: commands, edits and hand-offs from its tools and from code mode, and their results", () => {
  assert.deepEqual(piRecords([piCall("17:00", "a", "bash", { command: "node --test x.test.js" })]), [{ kind: "run", id: "a", at: T("17:00"), command: "node --test x.test.js", description: "" }]);
  assert.deepEqual(piRecords([piCall("17:00", "e", "edit", { path: "/r/a.js", edits: [] })]), [{ kind: "edit", id: "e", at: T("17:00"), file: "/r/a.js" }]);
  const code = [
    'text(await tools.exec_command({cmd:"cd /r && node --test mods/x.test.js 2>&1 | tail -3"}));',
    "await tools.apply_patch(\"*** Begin Patch\\n*** Update File: /r/mods/a.js\\n@@\\n-x\\n+y\\n*** Add File: /tmp/scratch.mjs\\n+z\\n*** End Patch\");",
    'await tools.agents({action:"assign",target:"timeline-verify",message:"Reopen the pane"});',
    'await tools.agents({action:"read",target:"x"});',
  ].join("\n");
  const records = piRecords([piCall("17:00", "c", "exec", { code })]);
  assert.deepEqual(records.map((r) => r.kind), ["run", "edit", "handoff"]);
  assert.equal(records[0].command, "cd /r && node --test mods/x.test.js 2>&1 | tail -3");
  assert.equal(records[1].file, "/r/mods/a.js");
  assert.deepEqual(records[2], { kind: "handoff", at: T("17:00"), agent: "timeline-verify", message: "Reopen the pane" });
  // Code mode's results come as JSON lines; a command that exited non-zero failed.
  assert.deepEqual(piRecords([piResult("17:01", "c", '{"output":"ℹ pass 3\\nℹ fail 0\\n","exit_code":0}')]), [{ kind: "result", id: "c", at: T("17:01"), out: "ℹ pass 3\nℹ fail 0\n", failed: false }]);
  assert.equal(piRecords([piResult("17:01", "c", '{"output":"boom","exit_code":1}')])[0].failed, true);
  const ev = evidence([...records, ...piRecords([piResult("17:01", "c", '{"output":"ℹ pass 3\\nℹ fail 0\\n","exit_code":0}')])], [{ from: T("16:00"), to: T("18:00") }]);
  assert.deepEqual(ev.items.map((i) => [i.kind, i.status ?? i.agent]), [["check", "passed"], ["handoff", "timeline-verify"]]);
  // Code that runs long yields its cell; the output comes as the result of a wait on it, and is the exec's.
  const piResultOf = (hhmm, id, tool, cellId, text) => pi(hhmm, { role: "toolResult", toolCallId: id, toolName: tool, content: [{ type: "text", text }], isError: false, details: { codeMode: true, cellId } });
  const waited = piRecords([
    piCall("17:00", "c", "exec", { code: 'text(await tools.exec_command({cmd:"node --test x.test.js"}));' }),
    piResultOf("17:00", "c", "exec", "44", 'Still running (exec cell "44").'),
    piCall("17:02", "w", "wait", { cell_id: "44" }),
    piResultOf("17:03", "w", "wait", "44", '{"output":"ℹ pass 3\\nℹ fail 0\\n","exit_code":0}'),
  ]);
  assert.deepEqual(evidence(waited, [{ from: T("16:00"), to: T("18:00") }]).items.map((i) => i.status), ["passed"]);
  // A report comes back as a message.
  const report = JSON.stringify({ type: "custom_message", customType: "herdr-agent-message", timestamp: iso("17:20"), content: '<agent_report target="t1" name="timeline-verify" status="done">\nTask: Reopen the pane\nAll fine.\n</agent_report>' });
  assert.deepEqual(piRecords([report]).map((r) => [r.kind, r.agent]), [["report", "timeline-verify"]]);
  const result = JSON.stringify({ type: "custom_message", customType: "herdr-agent-event", timestamp: iso("17:30"),
    content: '<herdr_agent_result machine="local" terminal="t2g8" name="timeline-verify">\n<task>Reopen the pane</task>\n<response>Reopened. All fine.</response>\n</herdr_agent_result>' });
  assert.deepEqual(piRecords([result]), [{ kind: "report", at: T("17:30"), agent: "timeline-verify", text: "Task: Reopen the pane\nReopened. All fine.\n" }]);
  const ev2 = evidence([records[2], ...piRecords([result])], [{ from: T("16:00"), to: T("18:00") }]);
  assert.equal(ev2.items[0].report, "Reopened. All fine.");
});

test("Antigravity: requests, words, questions and their answers, turn ends", () => {
  assert.deepEqual(agyEvents(agyYou(1, "17:00", "clean the cleanable stuff")), [{ kind: "you", at: T("17:00") + 1 / 1000, text: "clean the cleanable stuff", images: 0 }]);
  assert.deepEqual(agyEvents(agyYou(1, "17:00", '<herdr_sender kind="task" />\ndo it')), []);
  assert.deepEqual(agyEvents(agyPlan(2, "17:01", "", [{ name: "run_command", args: { CommandLine: "ls" } }])), []);
  assert.deepEqual(agyEvents(agyPlan(4, "17:02", "Freed 497 GB.", null)), [{ kind: "say", at: T("17:02") + 4 / 1000, text: "Freed 497 GB." }, { kind: "end", at: T("17:02") + 4 / 1000 }]);
  const ask = agyPlan(8, "17:03", null, [{ name: "ask_question", args: { questions: [{ question: "Which scope?" }, { question: "Tests too?" }] } }]);
  assert.deepEqual(agyEvents(ask), [{ kind: "ask", at: T("17:03") + 8 / 1000, id: "9", text: "Which scope?", more: 1 }]);
  assert.deepEqual(agyEvents(agyGeneric(9, "17:04", "A1: Only the branch\nA2: Yes")), [{ kind: "answer", at: T("17:04") + 9 / 1000, id: "9", text: "Only the branch" }]);
  assert.deepEqual(agyEvents(agy(3, "17:01", { type: "SYSTEM_MESSAGE", content: "x" })), []);
  const { rows, intervals } = build([agyYou(1, "17:00", "Go"), ask, agyGeneric(9, "17:04", "A1: Branch"), agyPlan(10, "17:06", "Done.", null)].flatMap(agyEvents), { now: T("18:00"), status: "idle" });
  assert.deepEqual(rows.map((r) => r.kind), ["you", "ask", "claude"]);
  assert.equal(rows[1].answer, "Branch");
  assert.ok(intervals.some((i) => i.state === "blocked" && i.from === T("17:03") + 8 / 1000 && i.to === T("17:04") + 9 / 1000));
});

test("Antigravity: a command's result is the step after the call, by position", () => {
  const plan = agyPlan(4, "17:00", null, [
    { name: "update_steps", args: {} },
    { name: "run_command", args: { CommandLine: "npm test", toolSummary: "Run the tests" } },
    { name: "edit_file", args: { Path: "/r/a.js", Edits: [] } },
    { name: "write_file", args: { Path: "/Users/x/.gemini/antigravity-cli/brain/c/scratch.md" } },
    { name: "invoke_subagent", args: { TypeName: "reviewer", Prompt: "Review it" } },
  ]);
  assert.deepEqual(agyRecords([plan]), [
    { kind: "run", id: "6", at: T("17:00") + 4 / 1000, command: "npm test", description: "Run the tests" },
    { kind: "edit", id: "7", at: T("17:00") + 4 / 1000, file: "/r/a.js" },
    { kind: "handoff", at: T("17:00") + 4 / 1000, agent: "reviewer", message: "Review it" },
  ]);
  assert.deepEqual(agyRecords([agyGeneric(6, "17:01", "Command exited with code 1.\n\nCommand output:\n1 failed")]), [{ kind: "result", id: "6", at: T("17:01") + 6 / 1000, out: "Command exited with code 1.\n\nCommand output:\n1 failed", failed: true }]);
  assert.deepEqual(agyRecords([agyGeneric(5, "17:01", "OK")]), []);
});

test("Antigravity: a command that runs on in the background gets the result its task finished with", () => {
  const plan = agyPlan(4, "17:00", null, [{ name: "run_command", args: { CommandLine: "npm test" } }]);
  const running = agyGeneric(5, "17:00", "Tool is running as a background task with task id: conv/task-5\nTask Description: npm test", "RUNNING");
  const finished = agy(9, "17:03", { source: "SYSTEM", type: "SYSTEM_MESSAGE", content: '<SYSTEM_MESSAGE>\n[Message] sender=conv/task-5 content=Task id "conv/task-5" finished with result:\nCommand exited with code 0.\n\nCommand output:\nℹ pass 3\nℹ fail 0\n</SYSTEM_MESSAGE>' });
  const other = agy(10, "17:04", { source: "SYSTEM", type: "SYSTEM_MESSAGE", content: 'Task id "conv/task-77" finished with result:\nCommand exited with code 1.' });
  const records = agyRecords([plan, running, finished, other]);
  assert.deepEqual(records.map((r) => [r.kind, r.id]), [["run", "5"], ["result", "5"]]);
  const ev = evidence(records, [{ from: T("16:00"), to: T("18:00") }]);
  assert.deepEqual(ev.items.map((i) => [i.status, i.detail]), [["passed", "3 pass, 0 fail"]]);
});

test("Antigravity: two requests in one second are two prompts, in order", () => {
  const events = [agyYou(1, "17:00", "first"), agyYou(3, "17:00", "second")].flatMap(agyEvents);
  assert.ok(events[0].at < events[1].at);
  const { rows } = build(events, { now: T("18:00"), status: "idle" });
  assert.equal(new Set(rows.map((r) => r.key)).size, 2);
  // Steps 999 and 1000 in one second keep their order too.
  const [a, b] = [agyYou(999, "17:00", "a"), agyYou(1000, "17:00", "b")].flatMap(agyEvents);
  assert.ok(a.at < b.at && b.at - T("17:00") < 1000);
});

test("the CLIs' replies: Claude's and Antigravity's JSON, Pi's text", () => {
  assert.deepEqual(HARNESSES.claude.reply(JSON.stringify({ is_error: false, structured_output: { a: 1 } })), { a: 1 });
  assert.deepEqual(HARNESSES.agy.reply(JSON.stringify({ conversation_id: "c", status: "SUCCESS", response: "{\"a\":1}\n", structured_output: { a: 1 } })), { a: 1 });
  assert.throws(() => HARNESSES.agy.reply(JSON.stringify({ status: "ERROR", response: "Not signed in" })), /Not signed in/);
  assert.deepEqual(HARNESSES.pi.reply('```json\n{"a": 1}\n```\n'), { a: 1 });
  assert.throws(() => HARNESSES.pi.reply("I cannot do that."), /no JSON/);
  const argv = HARNESSES.pi.argv("Write the card.", { type: "object" });
  assert.ok(argv.includes("openai-codex/gpt-6.1-terra") && argv.includes("medium") && argv.includes("--no-session"));
  assert.match(argv.at(-1), /^Write the card\.\n\nReply with only a JSON object matching this JSON schema/);
  const agyArgv = HARNESSES.agy.argv("Write the card.", { type: "object" });
  assert.deepEqual(agyArgv.slice(2, 6), ["--model", "gemini-4-neon-low", "--effort", "low"]);
});
