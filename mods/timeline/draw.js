// How the pane looks: a header with its two views, the info card, the timeline with its rail, and the shots. Drawn
// from what main.js holds; every click goes back to it.

import { div, image, svg } from "gpui-kit";
import { TextView, h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";
import { clock, dayLabel, span } from "./timeline.js";
import { EVERY } from "./card.js";
import { current } from "./tasks.js";

const ICON = "mods/timeline/icons";
const GUTTER = 62;
const RAIL = 18;
const THUMB = { w: 150, h: 94 };
/** The Shots grid: a card is at least this wide, and the grid's padding and gap. */
const GRID = { min: 170, pad: 10, gap: 6 };

export const icon = (name, size, color) => svg(`${ICON}/${name}.svg`).size(size).flex_none().text_color(color);

/** A colour at some opacity (`alpha` is two hex digits). Theme colours are `#rrggbb` or `#rrggbbaa`. */
export function tint(color, alpha) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (m === null) throw new Error(`timeline: cannot tint the colour ${color}`);
  const a = m[2] === undefined ? parseInt(alpha, 16) : Math.round((parseInt(m[2], 16) * parseInt(alpha, 16)) / 255);
  return `#${m[1]}${a.toString(16).padStart(2, "0")}`;
}

/** The pane stands on the terminal background, so status ink comes from the terminal palette, as the pr pane's does. */
const stateInk = (t, state) => ({ working: t.ansi3, blocked: t.ansi1, idle: t.dim, done: t.dim }[state]);
const clip = (text, n) => (text.length <= n ? text : `${text.slice(0, n - 1)}…`);
const flat = (text) => text.replace(/\s+/g, " ").trim();
/** One line of text without the Markdown marks that show as themselves when it is not rendered. */
const plain = (text) => flat(text).replace(/\*\*|`/g, "");
/** Small print: a step under the text, never under 10 px. */
const small = (s) => Math.max(10, s - 2);
/** A count or tag. Outlined, not filled: a theme may give raised panels the background's own colour. */
const chip = (t, s, text) => div().flex_none().px(6).rounded(9).border(1).border_color(t.border).text_size(small(s)).text_color(t.muted).child(text);

/*
 * The rail is one line: a thin track through the whole timeline, and over it a thicker line in the colour of what the
 * agent was doing while it worked or waited on the person. Square ends, so the pieces it is drawn in join up.
 */
const railLine = (w, color) => div().absolute().left((RAIL - w) / 2).w(w).bg(color);
const track = (t) => railLine(2, tint(t.dim, "80"));
const ink = (t, state) => railLine(4, stateInk(t, state));
/** A stretch of the rail as tall as its row. */
const railSeg = (t, state) => div().relative().w(RAIL).flex_none()
  .child(track(t).top(0).bottom(0))
  .when(state !== "idle", (el) => el.child(ink(t, state).top(0).bottom(0)));
/**
 * The rail through a row, with the row's mark on it `y` from the top: `above` and `below` are the stretches it joins
 * (null: none, where the rail ends). `from` is where the line below starts, under a mark that is not opaque.
 */
const railAt = (t, { above, below, y, mark, size, from = y }) => div().relative().w(RAIL).flex_none()
  .when(above !== null, (el) => el.child(track(t).top(0).h(y)).when(above !== "idle", (el) => el.child(ink(t, above).top(0).h(y))))
  .when(below !== null, (el) => el.child(track(t).top(from).bottom(0)).when(below !== "idle", (el) => el.child(ink(t, below).top(from).bottom(0))))
  .child(mark.absolute().top(y - size / 2).left((RAIL - size) / 2));
/** Where a row's mark sits from its top: on its first line's middle. */
const markY = (s) => Math.round(s * 0.8);

export function drawPane(app) {
  const t = theme();
  const s = app.scale();
  return v_flex().id("timeline").track_focus(app.handle).size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(s)
    .on_size_change((size, cx) => app.resized(size, cx))
    .on_key_down((e, cx) => app.key(e, cx))
    .on_mouse_down("left", (_e, cx) => app.pressed(cx))
    .child(header(app, t, s))
    .when(app.trouble !== null, (el) => el.child(div().flex_none().mx(14).mt(10).px(10).py(6).rounded(6).bg(tint(t.ansi1, "22")).text_color(t.ansi1).child(app.trouble)))
    .child(app.view === "shots" ? shotsView(app, t, s) : timelineView(app, t, s));
}

function header(app, t, s) {
  const count = app.model().sessionShots.length;
  const tab = (id, label, extra) => v_flex().id(`tab-${id}`).cursor_pointer().gap(5).pt(10)
    .on_click((_e, cx) => app.show(id, cx))
    .child(h_flex().gap(6).items_center()
      .child(div().text_size(s + 1).text_color(app.view === id ? t.foreground : t.dim).child(label))
      .when(extra !== null, (el) => el.child(extra)))
    .child(div().h(2).rounded(1).bg(app.view === id ? t.accent : "#00000000"));
  const name = app.agentName();
  return h_flex().flex_none().px(14).gap(16).items_end().border_b(1).border_color(t.border)
    .child(tab("timeline", "Timeline", null))
    .child(tab("shots", "Shots", count === 0 ? null : chip(t, s, String(count))))
    .child(div().flex_1())
    .when(name !== null, (el) => el.child(div().pb(9).min_w(0).truncate().text_size(small(s)).text_color(t.dim).child(name)));
}

/** A line in the middle of the pane: what it is waiting for, or what went wrong. */
function notice(t, s, headline, lines, tone = "idle") {
  return v_flex().p(18).gap(6)
    .child(h_flex().gap(8).child(div().size(9).rounded(5).flex_none().bg(stateInk(t, tone)).when(tone === "working", (el) => el.loop("opacity", { from: 0.3, to: 1, period: 1600 })))
      .child(div().text_size(s + 1).child(headline)))
    .children(lines.map((l) => div().pl(17).text_color(t.muted).child(l)));
}

function placeholder(app, t, s) {
  switch (app.phase) {
    case "none": return notice(t, s, "No agent in this tab", ["The timeline follows the Claude Code, Pi or Antigravity agent in its tab. Start one, or open the pane in a tab that has one."]);
    case "locating": return notice(t, s, "Finding the agent's transcript", [], "working");
    case "empty": return notice(t, s, "Nothing to show yet", ["The session's transcript starts with its first prompt."]);
    default: return null;
  }
}

function timelineView(app, t, s) {
  const waiting = placeholder(app, t, s);
  const shown = waiting === null ? app.detailShown() : null;
  if (shown !== null) return detailsView(app, t, s, shown);
  return v_flex().id("timeline-scroll").flex_1().min_h(0).overflow_y_scrollbar()
    .children(waiting !== null ? [waiting] : [card(app, t, s), rail(app, t, s)]);
}

/* ---- the info card ---- */

/** A card line's icon, with what the line is as its tooltip: the card has no other legend. */
const badge = (t, name, color, tip) => div().id(`badge-${name}`).size(24).flex_none().rounded(6).bg(tint(color, "26")).tooltip(tip)
  .flex().items_center().justify_center().child(icon(name, 14, color));

/** What the agent is doing now, from Herdr: working and for how long, the question it waits on, or idle since when. */
function liveLine(t, s, live, cardAt) {
  if (live === null) return null;
  const { status, since, question } = live;
  const now = status === "working" ? (since === null ? "Working" : `Working · ${span(Date.now() - since)}`)
    : status === "blocked" ? (question === null ? "Waiting on you" : `Waiting on you: ${flat(question)}`)
    : since === null ? "Idle" : `Idle since ${clock(since)}`;
  const text = cardAt === null ? now : `${now} · card from ${clock(cardAt)}`;
  return h_flex().pl(34).gap(7).items_center().min_w(0)
    .child(div().size(7).rounded(4).flex_none().bg(stateInk(t, status)).when(status === "working", (el) => el.loop("opacity", { from: 0.3, to: 1, period: 1600 })))
    .child(div().flex_1().min_w(0).truncate().text_size(small(s) + 1).text_color(status === "blocked" ? t.ansi1 : t.muted).child(text));
}

function card(app, t, s) {
  const { card, title, recap } = app.cardShown();
  const m = app.model();
  const state = app.cardState;
  const live = app.live();
  const working = live?.status === "working";
  // The agent has said more since the card was written: the live line says how old the card is.
  const lastSaid = m.rows.findLast((r) => r.kind === "claude")?.at ?? 0;
  const lines = [];
  const status = liveLine(t, s, live, card !== null && lastSaid > card.at ? card.at : null);
  if (status !== null) lines.push(status);
  if (card?.now || recap) {
    // The card's "done" is as of when it was written: an agent at work again is not done. Amber means working, as on the rail.
    const done = card !== null && card.done && !working && live?.status !== "blocked";
    const [mark, color] = done ? ["check", t.ansi2] : working ? ["activity", t.ansi3] : ["activity", t.muted];
    lines.push(h_flex().gap(10).items_start()
      .child(badge(t, mark, color, done ? "Last update: this piece of work is done" : "Last update: what happened most recently"))
      .child(div().pt(3).flex_1().min_w(0).text_color(t.muted).child(card?.now || clip(recap, 220))));
  }
  if (card?.next) {
    lines.push(h_flex().gap(10).items_start().child(badge(t, "arrow-right", t.ansi5, "Next step")).child(div().pt(3).flex_1().min_w(0).child(card.next)));
  }
  const tasks = taskLines(app, t, s, live);
  if (tasks !== null) lines.push(tasks);
  if (m.refs.length > 0) {
    lines.push(h_flex().pl(34).gap(6).flex_wrap().children(m.refs.map((r) => {
      const kind = r.kind === "pr" ? t.ansi5 : t.ansi2;
      return h_flex().id(`ref-${r.kind}${r.n}`).gap(5).px(8).py(2).rounded(12).bg(t.raised).text_color(t.muted).text_size(small(s) + 1)
        .when(r.url !== null, (el) => el.cursor_pointer().hover((h) => h.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => cx.open_url(r.url)))
        .child(icon(r.kind === "pr" ? "pull-request" : "issue", 12, kind)).child(`#${r.n}`);
    })));
  }
  const links = app.cardLinks();
  if (links.length > 0) {
    lines.push(h_flex().gap(10).items_start().child(badge(t, "link", t.ansi6, "Links shared in the session, with when each last came up"))
      .child(v_flex().flex_1().min_w(0).gap(4).pt(2).children(links.map((l, i) => h_flex().id(`link-${i}`).gap(6).cursor_pointer()
        .hover((el) => el.opacity(0.8)).on_click((_e, cx) => cx.open_url(l.url))
        .when(l.label !== "", (el) => el.child(div().flex_none().child(l.label)))
        .child(div().flex_none().text_color(l.label !== "" ? t.dim : t.foreground).child(l.host))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(l.path))
        .child(div().flex_none().text_size(small(s)).text_color(t.dim).child(clock(l.at)))))));
  }
  const left = card === null ? 0 : Math.max(1, EVERY - (m.prompts - card.prompts));
  const { writer, speaker } = app.harness();
  const tip = card !== null ? `Written by ${writer} at ${clock(card.at)}, again after ${left} more ${left === 1 ? "prompt" : "prompts"} or when the agent stops. Click to write it now (r).`
    : `The session's own title${speaker === "Claude" ? " and recap" : ""} until ${writer} writes the card. Click to write it now (r).`;
  const refresh = div().id("summarize").cursor_pointer().p(4).rounded(5).tooltip(tip).hover((el) => el.bg(t.hover)).on_click((_e, cx) => app.summarize(cx, true))
    .child(icon("refresh", 15, state.running ? t.accent : t.dim).when(state.running, (el) => el.spin(1200)));
  const foot = state.running ? [`${writer} is writing the card…`, t.dim] : state.error !== null ? [`The card was not written: ${state.error}`, t.ansi1] : null;
  return v_flex().m(14).mb(6).p(14).gap(10).rounded(10).border(1).border_color(t.border).bg(t.surface)
    .child(h_flex().gap(10)
      .child(badge(t, "target", t.accent, "What this session is working on"))
      .child(div().flex_1().min_w(0).truncate().text_size(s + 2).child(card?.title || title || "This session"))
      .child(refresh))
    .children(lines)
    .when(foot !== null, (el) => el.child(div().pl(34).text_size(small(s)).text_color(foot[1]).child(foot[0])));
}

/** How many tasks the card lists before "N more". */
const TASKS_SHOWN = 3;

/**
 * The session's tasks on the card, newest first: the one the newest prompt went to and the latest others, then how
 * many more. The current task's mark follows the agent (amber while it works, red while it waits on you), whatever
 * the card says; prompts not filed into a task yet stand as one provisional row on top until the next rewrite.
 */
function taskLines(app, t, s, live) {
  const { ledger, pending, rows } = app.tasks();
  if (ledger.list.length === 0 && pending.length === 0) return null;
  const now = current(ledger, rows);
  const status = live?.status ?? "idle";
  const busy = status === "working" || status === "blocked";
  const liveDot = () => div().size(8).rounded(4).bg(stateInk(t, status)).when(status === "working", (el) => el.loop("opacity", { from: 0.3, to: 1, period: 1600 }));
  // The task you are on carries the agent's status dot even at rest, so a ring means open and left, not current.
  const markOf = (task) => (task === now ? liveDot()
    : task.done ? icon("check", 13, t.ansi2)
    : div().size(8).rounded(4).border(1).border_color(t.muted));
  const textOf = (at) => rows.find((r) => r.kind === "you" && r.at === at)?.text ?? "";
  const line = (id, mark, title, ink, at, tip, open = null) => h_flex().id(id).gap(8).items_center().min_w(0).tooltip(tip)
    .when(open !== null, (el) => el.cursor_pointer().rounded(4).hover((h) => h.bg(t.hover)).on_click((_e, cx) => open(cx)))
    .child(div().w(14).flex_none().flex().items_center().justify_center().child(mark))
    .child(div().flex_1().min_w(0).truncate().text_color(ink).child(title))
    .child(div().flex_none().text_size(small(s)).text_color(t.dim).child(clock(at)));
  const out = [];
  if (pending.length > 0) {
    const newest = pending.at(-1);
    const more = pending.length === 1 ? "A prompt" : `${pending.length} prompts`;
    out.push(line("task-pending", busy ? liveDot() : div().size(8).rounded(4).border(1).border_color(t.dim), plain(newest.text) || "(an image)", t.muted, newest.at,
      `${more} not sorted into tasks yet: the card's next rewrite files them.`));
  }
  const newestFirst = [...ledger.list].reverse();
  // A task reopened by the newest prompt keeps its place in the list, so it is put first when it is further down.
  let picked = app.tasksOpen ? newestFirst : newestFirst.slice(0, TASKS_SHOWN);
  if (now !== null && !picked.includes(now)) picked = [now, ...newestFirst.slice(0, TASKS_SHOWN - 1)];
  for (const task of picked) {
    const n = task.prompts.length;
    const first = flat(textOf(task.first));
    const tip = `${n} ${n === 1 ? "prompt" : "prompts"}, ${clock(task.first)}${task.last !== task.first ? `–${clock(task.last)}` : ""}${first === "" ? "" : `: "${clip(first, 48)}"`}. Click for its details.`;
    out.push(line(`task-${task.id}`, markOf(task), task.title, task.done && task !== now ? t.muted : t.foreground, task.last, tip, (cx) => app.openTask(task.id, cx)));
  }
  const hidden = ledger.list.length - picked.length;
  if (hidden > 0 || app.tasksOpen) {
    const open = newestFirst.filter((task) => !picked.includes(task) && !task.done).length;
    const label = app.tasksOpen ? "Show fewer" : `${hidden} more${open === 0 ? " done" : ` · ${open} open`}`;
    out.push(div().id("tasks-more").pl(22).cursor_pointer().text_size(small(s)).text_color(t.dim).hover((el) => el.text_color(t.foreground))
      .on_click((_e, cx) => app.toggleTasks(cx)).child(label));
  }
  return h_flex().gap(10).items_start().child(badge(t, "tasks", t.ansi4, "Tasks in this session: what you asked for, and which are done. Shift-R sorts the prompts into tasks again from scratch."))
    .child(v_flex().flex_1().min_w(0).gap(4).pt(3).children(out));
}

/* ---- a task's details ---- */

/** A section of the details: a small heading, what it says, and the source of it when that matters. */
const section = (t, s, title, source, body) => v_flex().gap(6)
  .child(h_flex().gap(8).items_baseline()
    .child(div().text_size(small(s)).text_color(t.muted).child(title.toUpperCase()))
    .when(source !== null, (el) => el.child(div().text_size(small(s)).text_color(t.dim).child(source))))
  .children(body);

/** A link-like word in the details. */
const action = (t, s, id, label, onClick) => div().id(id).flex_none().cursor_pointer().text_size(small(s)).text_color(t.accent)
  .hover((el) => el.opacity(0.8)).on_click((_e, cx) => onClick(cx)).child(label);

/** One line of the evidence: its mark, what it is, the detail, and when. */
const evidenceLine = (t, s, mark, text, detail, at) => h_flex().gap(8).items_start().min_w(0)
  .child(div().w(14).pt(3).flex_none().flex().justify_center().child(mark))
  .child(v_flex().flex_1().min_w(0)
    .child(div().min_w(0).truncate().child(text))
    .when(detail !== "", (el) => el.child(div().min_w(0).truncate().text_size(small(s)).text_color(t.dim).child(detail))))
  .child(div().flex_none().text_size(small(s)).text_color(t.dim).child(clock(at)));

/**
 * A task clicked on the card, in place of the card and the timeline: what was asked, the model's account of what was
 * done and the decisions taken, and the evidence, from what ran rather than from anyone's account. Nothing here says the
 * work was verified: a check is shown with what its runner reported, and an edit after the last check that passed is
 * called out.
 */
function detailsView(app, t, s, shown) {
  const { task, index, count, segments, written, fresh, writing, state } = shown;
  const rows = app.model().rows;
  const now = current(app.ledger, rows);
  const n = task.prompts.length;
  const step = (id, name, by, enabled) => div().id(id).p(4).rounded(5).flex_none()
    .when(enabled, (el) => el.cursor_pointer().hover((h) => h.bg(t.hover)).on_click((_e, cx) => app.stepTask(by, cx)))
    .child(icon(name, 13, enabled ? t.muted : tint(t.dim, "60")));
  const bar = h_flex().flex_none().px(12).py(6).gap(6).items_center().border_b(1).border_color(t.border)
    .child(h_flex().id("details-back").gap(6).px(6).py(2).rounded(5).cursor_pointer().items_center().text_color(t.muted)
      .hover((el) => el.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => app.closeTask(cx))
      .child(icon("arrow-left", 12, t.muted)).child("Tasks"))
    .child(div().flex_1())
    .child(div().text_size(small(s)).text_color(t.dim).child(`${index + 1} of ${count}`))
    .child(step("details-older", "arrow-left", -1, index > 0))
    .child(step("details-newer", "arrow-right", 1, index < count - 1));

  const mark = task.id === now?.id ? icon("activity", 15, t.ansi3) : task.done ? icon("check", 15, t.ansi2) : div().size(10).rounded(5).border(1).border_color(t.muted);
  const when = `${clock(task.first)}${task.last !== task.first ? `–${clock(task.last)}` : ""}`;
  const head = v_flex().gap(4)
    .child(h_flex().gap(10).items_center().child(div().w(16).flex().justify_center().child(mark)).child(div().flex_1().min_w(0).text_size(s + 3).child(task.title)))
    .child(h_flex().pl(26).gap(8).items_center().text_size(small(s)).text_color(t.dim)
      .child(`${n} ${n === 1 ? "prompt" : "prompts"} · ${when} · ${task.done ? "done" : "open"}`)
      .child(action(t, s, "details-mark", task.done ? "Mark open" : "Mark done", (cx) => app.markTask(task.id, !task.done, cx))));

  const asked = task.prompts.map((at, i) => {
    const text = rows.find((r) => r.kind === "you" && r.at === at)?.text ?? "";
    return h_flex().id(`asked-${i}`).gap(8).items_start().min_w(0)
      .child(div().w(38).flex_none().text_size(small(s)).text_color(t.dim).pt(1).child(clock(at)))
      .child(div().flex_1().min_w(0).child(text === "" ? "(a prompt from before the part of the transcript read)" : clip(plain(text), 420)));
  });

  // The account: the model's, kept until the task changes; written by itself once the task is settled, else on asking.
  const did = [];
  if (written !== null) did.push(div().child(written.did));
  const later = written === null ? 0 : n - written.prompts.length;
  const { writer } = app.harness();
  const note = writing ? [`${writer} is writing this…`, t.dim]
    : state.writeError !== null ? [`It was not written: ${state.writeError}`, t.ansi1]
    : written === null ? ["Written when the task is finished, or now:", t.dim]
    : fresh ? [`${writer} · ${clock(written.at)}`, t.dim]
    : [`${writer} · ${clock(written.at)}, before the task's latest ${later <= 0 ? "change" : `${later} ${later === 1 ? "prompt" : "prompts"}`}`, t.ansi3];
  did.push(h_flex().gap(8).items_center().text_size(small(s)).text_color(note[1]).child(note[0])
    .when(!writing && !state.reading && (written === null || !fresh || state.writeError !== null),
      (el) => el.child(action(t, s, "details-write", written === null ? "Write now" : "Write again", (cx) => app.writeNow(cx)))));
  const decisions = written === null ? [] : written.decisions.map((d, i) => h_flex().id(`decision-${i}`).gap(8).items_start().min_w(0)
    .child(div().w(14).flex_none().pt(1).text_color(t.dim).child("·"))
    .child(div().flex_1().min_w(0).child(d.text))
    .child(div().flex_none().text_size(small(s)).text_color(t.dim).child(clock(d.at))));

  const proof = [];
  const ev = state.evidence;
  if (state.error !== null) proof.push(div().text_color(t.ansi1).child(state.error));
  else if (ev === null) proof.push(div().text_color(t.dim).child("Reading the transcript…"));
  else {
    const ring = (color) => div().size(8).rounded(4).border(1).border_color(color);
    for (const [i, item] of ev.items.entries()) {
      if (item.kind === "check") {
        const m = item.status === "passed" ? icon("check", 12, t.ansi2) : item.status === "failed" ? icon("close", 12, t.ansi1) : ring(t.dim);
        const said = item.status === "ran" ? (item.detail === "" ? "ran; its output says neither pass nor fail" : `ran: ${item.detail}`) : item.detail;
        proof.push(evidenceLine(t, s, m, item.label, said, item.at).id(`check-${i}`));
      } else {
        proof.push(evidenceLine(t, s, icon("arrow-right", 12, t.ansi5), `Handed to ${item.agent}`, item.report === null ? "no report back yet" : item.report === "" ? "reported back" : item.report, item.at).id(`handoff-${i}`));
      }
    }
    if (!ev.checked) proof.push(div().text_color(t.ansi3).child("No test or check found in this task's commands."));
    if (ev.editedAfter !== null) {
      proof.push(div().text_color(t.ansi3).child(`${ev.editedAfter.files.join(", ")} edited at ${clock(ev.editedAfter.at)}, after the last check that passed.`));
    }
    const shots = rows.filter((r) => r.kind === "shot" && segments.some((g) => g.from <= r.at && r.at < g.to)).map((r) => r.shot);
    if (shots.length > 0) {
      proof.push(h_flex().gap(6).flex_wrap().children(shots.map((shot) => div().id(`detail-shot-${shot.name}`).cursor_pointer().rounded(6).tooltip(shot.title)
        .hover((el) => el.opacity(0.85)).on_click((_e, cx) => app.openShot(shot, shots, cx)).child(picture(t, shot, 120, 76)))));
    }
    proof.push(ev.commits.length === 0 ? div().text_color(t.dim).child("No commits found: none of this task's commands named one made in its time.")
      : v_flex().gap(3).children(ev.commits.map((c) => h_flex().id(`commit-${c.hash}`).gap(8).min_w(0)
        .child(div().flex_none().text_color(t.ansi4).child(c.hash))
        .child(div().flex_1().min_w(0).truncate().child(c.subject))
        .child(div().flex_none().text_size(small(s)).text_color(t.dim).child(clock(c.at))))));
    if (ev.files.length > 0) proof.push(div().text_size(small(s)).text_color(t.dim).child(`Files edited: ${ev.files.join(", ")}`));
  }

  return v_flex().flex_1().min_h(0)
    .child(bar)
    .child(v_flex().id("details-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(18).py(14).gap(18)
      .child(head)
      .child(section(t, s, "Asked", null, asked))
      .child(section(t, s, "What was done", null, did))
      .when(decisions.length > 0, (el) => el.child(section(t, s, "Decisions", null, decisions)))
      .child(section(t, s, "Evidence", "from the transcript", proof))
      .child(div().text_size(small(s)).text_color(t.dim).child("Placed by time: work from after the next prompt lands on a later task, apart from reports from other agents.")));
}

/* ---- the timeline ---- */

function rail(app, t, s) {
  return v_flex().px(8).pt(8).pb(16)
    .children(app.slices().map((sl) => slice(app, t, s, sl)))
    .when(app.hasOlder(), (el) => el.child(h_flex().pl(GUTTER + RAIL + 8).pt(8)
      .child(div().id("older").cursor_pointer().px(8).py(3).rounded(5).text_color(t.dim).hover((h) => h.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => app.older(cx)).child("Show older"))));
}

function slice(app, t, s, sl) {
  switch (sl.kind) {
    case "now": {
      // The dot pulses while the agent is busy, so the line starts under it rather than showing through.
      const y = markY(s);
      const dotNow = div().size(10).rounded(5).bg(t.accent).when(sl.below !== "idle", (el) => el.loop("opacity", { from: 0.4, to: 1, period: 1400 }));
      return h_flex().items_stretch()
        .child(div().w(GUTTER).flex_none())
        .child(railAt(t, { above: null, below: sl.below, y, mark: dotNow, size: 10, from: y + 5 }))
        .child(h_flex().pl(8).pb(10).gap(8).items_start().child(div().text_color(t.accent).child("Now")).child(div().text_color(t.dim).child(clock(sl.at))));
    }
    case "span":
      return v_flex().children(sl.pieces.map((p) => h_flex().h(p.px).items_stretch()
        .child(div().relative().w(GUTTER).flex_none()
          .when(p.look === "gap", (el) => el.pr(8).flex().items_center().justify_end().text_size(small(s)).text_color(t.dim).child(`(${span(p.ms)})`))
          // The time sits on the piece's lower edge, where it falls on the rail.
          .when(p.look === "line" && p.tick !== null, (el) => el.child(div().absolute().right(8).bottom(-7).h(14).flex().items_center()
            .text_size(small(s)).text_color(t.dim).child(clock(p.tick)))))
        .child(p.look === "gap"
          ? v_flex().w(RAIL).flex_none().items_center().child(icon("zigzag", 0, tint(t.dim, "80")).w(10).h(p.px))
          : railSeg(t, p.state))));
    case "day":
      return h_flex().items_stretch()
        .child(div().w(GUTTER).flex_none())
        .child(railSeg(t, sl.state))
        .child(div().pl(8).py(6).text_color(t.muted).child(dayLabel(sl.at, Date.now())));
    case "row":
      return row(app, t, s, sl);
    default:
      throw new Error(`timeline: unknown slice ${sl.kind}`);
  }
}

/** The mark on the rail at a row, by what the row is, and its size. */
function dot(t, kind) {
  switch (kind) {
    case "you": return [div().size(9).rounded(5).bg(t.foreground), 9];
    case "ask": return [div().size(9).rounded(5).bg(t.ansi1), 9];
    case "shot": return [div().size(7).rounded(4).border(2).border_color(t.muted).bg(t.background), 7];
    default: return [div().size(9).rounded(5).border(2).border_color(t.muted).bg(t.background), 9];
  }
}

function row(app, t, s, sl) {
  const r = sl.row;
  const [mark, size] = dot(t, r.kind);
  return h_flex().items_stretch()
    .child(div().w(GUTTER).flex_none())
    .child(railAt(t, { above: sl.above, below: sl.below, y: markY(s) + (r.kind === "shot" ? 4 : 0), mark, size }))
    .child(div().flex_1().min_w(0).pl(4).pb(r.kind === "shot" ? 8 : 4)
      .child(r.kind === "shot" ? shotRow(app, t, s, r) : turnRow(app, t, s, r, app.open.has(r.key))));
}

function turnRow(app, t, s, r, open) {
  const { speaker } = app.harness();
  const who = { you: ["You", t.foreground], claude: [speaker, t.muted], ask: [`${speaker} asked`, t.ansi1] }[r.kind];
  const images = r.kind === "you" ? r.images : 0;
  const head = h_flex().id(`row-${r.key}`).gap(8).px(4).cursor_pointer().min_w(0).rounded(4).hover((el) => el.bg(t.hover))
    .on_click((_e, cx) => app.toggle(r.key, cx))
    .child(div().flex_none().text_color(who[1]).child(who[0]))
    .child(div().flex_none().text_size(small(s) + 1).text_color(t.dim).child(clock(r.at)))
    .child(div().flex_1().min_w(0).truncate().text_color(r.kind === "claude" && r.ongoing ? t.muted : t.foreground).child(plain(r.text)))
    .when(images > 0, (el) => el.child(chip(t, s, images === 1 ? "image" : `${images} images`)))
    .when(r.kind === "claude" && r.more > 0, (el) => el.child(chip(t, s, `+${r.more}`)))
    .when(r.kind === "ask" && r.waiting, (el) => el.child(div().flex_none().px(7).rounded(9).bg(tint(t.ansi1, "26")).text_size(small(s)).text_color(t.ansi1).child("waiting on you")));
  if (!open) return head;
  // Open: what the agent said earlier in the turn a line each, and the last of it, or the prompt or question, whole.
  const earlier = r.kind === "claude" ? r.all.slice(0, -1) : [];
  const whole = r.kind === "claude" ? r.all[r.all.length - 1] : r.text;
  return v_flex().gap(6).pb(4).child(head)
    .child(v_flex().gap(4).ml(4).pl(10).border_l(2).border_color(t.border)
      .children(earlier.map((text) => div().truncate().text_color(t.dim).child(plain(text))))
      .child(div().min_w(0).child(TextView.markdown(`text-${r.key}`, clip(whole.trim(), 6000)).selectable(true).text_size(s)))
      .when(r.kind === "ask" && Boolean(r.answer), (el) => el.child(div().text_color(t.muted).child(`You answered: ${r.answer}`))));
}

/** How big a shot is drawn to fit in `w` by `h`, kept to its shape. */
function fit(shot, w, h) {
  if (shot.size === null || shot.size.h <= 0) return { w, h };
  const aspect = shot.size.w / shot.size.h;
  return aspect > w / h ? { w, h: Math.round(w / aspect) } : { w: Math.round(h * aspect), h };
}

/** A shot's thumbnail, fitted in its box. */
function picture(t, shot, w, h) {
  const size = fit(shot, w - 2, h - 2);
  return div().w(w).h(h).flex_none().rounded(5).border(1).border_color(t.border).bg(t.raised).overflow_hidden()
    .flex().items_center().justify_center()
    .child(image(shot.thumb).w(size.w).h(size.h));
}

function shotRow(app, t, s, r) {
  const shot = r.shot;
  return h_flex().id(`shot-${shot.name}`).gap(12).p(4).items_start().cursor_pointer().rounded(6).hover((el) => el.bg(t.hover))
    .on_click((_e, cx) => app.openShot(shot, app.model().sessionShots, cx))
    .child(picture(t, shot, THUMB.w, THUMB.h))
    .child(v_flex().flex_1().min_w(0).gap(4).pt(2)
      .child(div().text_size(small(s) + 1).text_color(t.dim).child(clock(shot.at)))
      .child(div().child(shot.title))
      .when(shot.note !== "", (el) => el.child(div().text_size(small(s) + 1).text_color(t.dim).child(clip(shot.note, 220)))));
}

/* ---- the shots ---- */

function shotsView(app, t, s) {
  if (app.project === null) return notice(t, s, "No project yet", ["Shots are found by the project of the agent's folder."]);
  if (app.machine !== null) return notice(t, s, "Shots are read on this computer only", [`The agent runs on ${app.machine}.`]);
  const dir = `~/screenshots/${app.project}`;
  if (app.shots.length === 0) {
    return notice(t, s, `No screenshots in ${dir} yet`, [
      "Have the agent save each screenshot there, named by when it was taken and what it shows: 2026-12-10-1751-dashboard-dark.png.",
      "A note beside it with the same name and .md has its title on the first line and a sentence or two after.",
    ]);
  }
  const list = app.listed();
  const picked = app.picked;
  const toggle = (all, label) => div().id(`scope-${all ? "all" : "session"}`).cursor_pointer().px(9).py(2).rounded(5)
    .when(app.allShots === all, (el) => el.bg(t.selected).text_color(t.foreground))
    .when(app.allShots !== all, (el) => el.text_color(t.dim).hover((h) => h.text_color(t.foreground)))
    .on_click((_e, cx) => app.showAll(all, cx)).child(label);
  const hint = picked.length === 0 ? "Click to open · Shift-click two to compare" : "Shift-click another to compare · Esc clears";
  const bar = h_flex().flex_none().px(12).py(7).gap(10).items_center().border_b(1).border_color(t.border)
    .child(h_flex().p(2).gap(2).rounded(7).border(1).border_color(t.border).child(toggle(false, "This session")).child(toggle(true, `All ${app.shots.length}`)))
    .child(div().flex_1().min_w(0).truncate().text_right().text_size(small(s)).text_color(t.dim).child(hint));
  if (list.length === 0) {
    return v_flex().flex_1().min_h(0).child(bar)
      .child(notice(t, s, "No screenshots from this session yet", [
        `A shot in ${dir} counts as this session's when its transcript names the file, or, when it names none, when it was taken during the session.`,
        `The project's other ${app.shots.length} are under All.`,
      ]));
  }
  const room = app.width - GRID.pad * 2;
  const cols = app.width === 0 ? 2 : Math.max(1, Math.floor((room + GRID.gap) / (GRID.min + GRID.gap)));
  const w = app.width === 0 ? 196 : Math.floor((room - GRID.gap * (cols - 1)) / cols);
  const cards = [...list].reverse().map((shot) => {
    const isPicked = picked.includes(shot.name);
    return v_flex().id(`pick-${shot.name}`).w(w).gap(5).p(5).rounded(8).cursor_pointer().border(2).border_color(isPicked ? t.accent : "#00000000")
      .hover((el) => el.bg(t.hover))
      .on_click((e, cx) => (e.modifiers.shift ? app.pick(shot.name, cx) : app.openShot(shot, list, cx)))
      .child(div().relative().child(picture(t, shot, w - 14, Math.round((w - 14) * 0.62)))
        .when(isPicked, (el) => el.child(div().absolute().top(6).left(6).size(20).rounded(10).bg(t.accent).flex().items_center().justify_center()
          .child(icon("check", 12, t.accent_foreground)))))
      .child(div().truncate().child(shot.title))
      .child(div().text_size(small(s)).text_color(t.dim).child(`${dayLabel(shot.at, Date.now())} ${clock(shot.at)}`));
  });
  return v_flex().flex_1().min_h(0)
    .child(bar)
    .child(div().id("shots-scroll").flex_1().min_h(0).overflow_y_scrollbar()
      .child(h_flex().p(GRID.pad).gap(GRID.gap).flex_wrap().items_start().children(cards)));
}
