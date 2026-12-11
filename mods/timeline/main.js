// The timeline pane: what the agent in its tab (Claude Code, Pi or Antigravity) has been doing, as an info card on top and the session's
// turns and screenshots under it. It follows its tab's agent, reads the agent's transcript where the agent runs, and
// reads only while it is in view. Opened with `compare` in its props, the mod is the compare dialog instead; opened
// with `mod.open` (Ctrl-f i), it is only the toggle, which opens or closes the pane in the tab shown and goes.

import { View, div } from "gpui-kit";
import { agents, checking, closeOverlay, focused, nextCommand, openOverlay, panes, props, run, settings, spaces, window } from "herdr";
import { addLines, build, linksOf, refsOf } from "./transcript.js";
import { slices } from "./timeline.js";
import { SCHEMA, due, parseCard, promptFor } from "./card.js";
import { askModel, commitsNamed, listShots, locate, projectAt, readDetail, readFrom } from "./source.js";
import { current, emptyLedger, mergeTasks, setDone, unfiled } from "./tasks.js";
import { commitsOf, evidence, segmentsOf } from "./evidence.js";
import { HARNESSES, harnessOf } from "./harness.js";
import { DETAIL_SCHEMA, detailPrompt, parseDetail, turnsOf } from "./details.js";
import { drawPane } from "./draw.js";
import { Compare } from "./compare.js";

const TICK_MS = 2_500;
/** How often the pane asks again where the transcript is (a /clear starts another), and lists the shots. */
const LOCATE_MS = 15_000;
const SHOTS_MS = 6_000;
/** A failed card is not tried again for this long unless asked: the agent's CLI may be logged out. */
const RETRY_MS = 5 * 60_000;
/** A card at least this old is written again once the agent stops with prompts the tasks have not taken in. */
const IDLE_REWRITE_MS = 5 * 60_000;
const PAGE = 120;
const SCALE = { min: 11, max: 17, base: 13 };
const KEYS = { 1: "timeline", 2: "shots", r: "summarize", "shift-r": "rebuild", c: "compare", escape: "clear", q: "close", "-": "smaller", "=": "bigger", "+": "bigger", "shift-=": "bigger", left: "older-task", right: "newer-task" };
const COMMANDS = new Set(["timeline", "shots", "summarize", "compare", "clear", "close"]);

/** What the compare dialog needs of a shot: props are stored, so not the whole listing. */
const light = (s) => ({ name: s.name, image: s.image, title: s.title, note: s.note, at: s.at, size: s.size });
const errorText = (thrown) => (thrown instanceof Error ? thrown.message : String(thrown));
const emptyFeed = () => ({ title: null, events: [] });
const stored = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
};

export default class Timeline extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.toggling = false;
    if (props()?.compare !== undefined) {
      this.compare = new Compare(cx);
      return;
    }
    this.compare = null;
    if (props()?.overlay !== undefined) {
      this.toggling = true;
      if (!checking()) cx.timer.after(0, () => this.togglePane(props().overlay));
      return;
    }
    /** Set by the first draw: a pane is drawn only while its tab is shown, and init runs for one in another tab too. */
    this.tab = null;
    /** The agent followed, its harness (harness.js), its machine (null: this computer), and where its transcript is. */
    this.agent = null;
    this.followed = null;
    this.machine = null;
    this.source = null;
    this.feed = emptyFeed();
    this.offset = 0;
    this.phase = "locating";
    this.trouble = null;
    this.project = null;
    this.repo = null;
    this.projectCwd = null;
    this.known = { notes: new Map(), cached: new Map() };
    this.shots = [];
    /** The screenshot files this session named, by file name: its own shots among the project's. */
    this.named = new Set();
    /** Whether Shots lists the project's every shot, not only this session's. */
    this.allShots = false;
    /** The pane's width in layout px, for the Shots grid. */
    this.width = 0;
    /** @type {import("./card.js").Card | null} */
    this.card = null;
    this.cardState = { running: false, error: null, failedAt: 0 };
    /** The card request whose answer counts: a newer one, or another session, makes an older one's answer moot. */
    this.cardAsk = null;
    /** @type {import("./tasks.js").Ledger} The session's tasks, kept apart from the card, which is replaced each time. */
    this.ledger = emptyLedger();
    /** Whether the card lists every task, not only the latest few. */
    this.tasksOpen = false;
    /**
     * The task whose details are open in place of the timeline, or null: its evidence once read (or why it was not),
     * whether it is being read, and why the account was not written.
     * @type {{ id: string, evidence: any, error: string | null, reading: boolean, writeError: string | null } | null}
     */
    this.detail = null;
    /** The accounts being written, by where they are kept, each with its request: the one whose answer counts. */
    this.writes = new Map();
    this.view = "timeline";
    this.open = new Set();
    this.picked = [];
    this.limit = PAGE;
    this.busy = false;
    this.lastLocate = 0;
    this.lastShots = 0;
    /** shownState() as of the last draw the tick asked for. */
    this.drawn = [];
    this.memo = { key: null, value: null };
    if (checking()) return;
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (COMMANDS.has(command) && focused()?.tab === this.tab) this.act(command, cx);
        cx.notify();
      }
    });
  }

  /** Whether someone can see this pane: its tab is the one shown, no other pane of it is zoomed, and the window is up. */
  inView() {
    if (this.tab === null || focused()?.tab !== this.tab || window()?.visible === false) return false;
    return !panes().some((p) => p.tab === this.tab && p.zoomed && p.mod !== "timeline");
  }

  /** The agent this pane follows: the focused pane's, else the one it followed, else the tab's first. */
  pickAgent() {
    const mine = agents().filter((a) => a.tab === this.tab && harnessOf(a) !== null);
    if (mine.length === 0) return null;
    const pane = panes().find((p) => p.tab === this.tab && p.focused && p.terminal);
    const chosen = mine.find((a) => a.pane === pane?.pane) ?? mine.find((a) => a.address === this.agent) ?? mine[0];
    const machine = spaces().find((s) => s.id === chosen.space)?.machine ?? null;
    const cwd = panes().find((p) => p.pane === chosen.pane)?.cwd ?? null;
    const tab = spaces().flatMap((s) => s.tabs).find((t) => t.id === this.tab);
    return {
      address: chosen.address, machine, cwd, status: chosen.status, since: chosen.since, several: mine.length > 1, harness: harnessOf(chosen),
      name: chosen.pane_name ?? (chosen.title || tab?.name) ?? chosen.address,
    };
  }

  /** The harness of the agent followed: how its transcript is read and who writes its card. */
  harness() {
    return this.followed ?? HARNESSES.claude;
  }

  /** Which agent the pane follows, said only when the tab has several to tell apart. */
  agentName() {
    const a = this.agent === null ? null : this.pickAgent();
    return a?.several ? a.name : null;
  }

  /** What the agent is doing now, from Herdr rather than the transcript: how long for, and the question it waits on. */
  live() {
    const a = this.pickAgent();
    if (a === null) return null;
    const asked = this.model().rows.findLast((r) => r.kind === "ask" && r.waiting);
    return { status: a.status, since: a.since, question: asked?.text ?? null };
  }

  /**
   * What the pane shows changes with: a draw is asked for only when one of these did, since every draw redraws the
   * window. The minute is among them for the card's "Working · 12m" and the rail's Now.
   */
  shownState() {
    return [this.feed, this.shots, this.named, this.phase, this.trouble, this.agent, Math.floor(Date.now() / 60_000)];
  }

  tick(cx) {
    if (this.busy || !this.inView()) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await this.refresh();
        this.trouble = null;
      } catch (e) {
        this.trouble = errorText(e);
      } finally {
        this.busy = false;
      }
      this.summarize(cx, false);
      const shown = this.shownState();
      if (shown.some((v, i) => v !== this.drawn[i])) {
        this.drawn = shown;
        cx.notify();
      }
    });
  }

  /** Follows the agent, reads what its transcript gained, and lists the project's shots when due. */
  async refresh() {
    const a = this.pickAgent();
    if (a === null) {
      this.phase = "none";
      this.agent = null;
      return;
    }
    if (a.address !== this.agent || a.harness !== this.followed) {
      this.agent = a.address;
      this.followed = a.harness;
      this.machine = a.machine;
      this.source = null;
      this.lastLocate = 0;
      this.phase = "locating";
    }
    const now = Date.now();
    if (this.source === null || now - this.lastLocate > LOCATE_MS) {
      this.lastLocate = now;
      const found = await locate(a, a.harness);
      if (found.path !== this.source?.path) this.forget(found.path, false);
      this.source = found;
      if (found.cwd !== this.projectCwd) {
        this.projectCwd = found.cwd;
        Object.assign(this, await projectAt(found.cwd, a.machine));
        this.known = { notes: new Map(), cached: new Map() };
        this.shots = [];
        this.picked = [];
        this.lastShots = 0;
      }
    }
    if (this.source.path !== null) {
      let read = await readFrom(a.harness, this.source.path, this.offset, a.machine);
      if (read.size < this.offset) {
        this.forget(this.source.path, true);
        read = await readFrom(a.harness, this.source.path, 0, a.machine);
      }
      if (read.lines.length > 0) this.feed = addLines(this.feed, read.lines, a.harness.events);
      if (read.named.some((n) => !this.named.has(n))) this.named = new Set([...this.named, ...read.named]);
      this.offset = read.size;
    }
    this.phase = this.feed.events.length === 0 ? "empty" : "ready";
    if (this.project !== null && a.machine === null && now - this.lastShots > SHOTS_MS) {
      this.lastShots = now;
      const shots = await listShots(this.project, this.known);
      const key = (list) => JSON.stringify(list.map((s) => [s.name, s.mtime, s.title, s.note, s.size]));
      if (key(shots) !== key(this.shots)) this.shots = shots;
    }
  }

  /**
   * Forgets what the pane read of a transcript: when it follows another (`path`), or when the one at `path` was written
   * anew (`rewritten`), whose stored card and tasks were the old one's. A card request still out is left to fall away.
   */
  forget(path, rewritten) {
    if (rewritten) {
      localStorage.setItem(`card:${path}`, "null");
      localStorage.setItem(`tasks:${path}`, "null");
    }
    this.feed = emptyFeed();
    this.offset = 0;
    this.open = new Set();
    this.limit = PAGE;
    this.named = new Set();
    this.card = path === null ? null : stored(`card:${path}`);
    this.ledger = (path === null ? null : stored(`tasks:${path}`)) ?? emptyLedger();
    this.tasksOpen = false;
    this.detail = null;
    this.cardState = { running: false, error: null, failedAt: 0 };
    this.cardAsk = null;
  }

  /**
   * What the pane draws from: the rows with the session's shots among them, the stretches of work and waiting, the
   * prompts sent, and the links and refs. The session's shots are those its transcript names; when it names none (an
   * agent that saved them some other way), those taken while it ran. Several agents in one repository share its shots
   * folder, so the project's every shot would show them each other's. Made again when the transcript, the shots or the
   * agent's status changes, and each half minute for the rail's Now.
   */
  model() {
    const status = this.pickAgent()?.status ?? null;
    const key = [this.feed, this.shots, this.named, status, this.repo, Math.floor(Date.now() / 30_000)];
    if (this.memo.key !== null && key.every((k, i) => k === this.memo.key[i])) return this.memo.value;
    const now = Date.now();
    const built = build(this.feed.events, { now, status });
    const first = built.rows[0]?.at ?? now;
    const mine = this.named.size > 0 ? this.shots.filter((s) => this.named.has(s.name)) : this.shots.filter((s) => s.at >= first);
    const shotRows = mine.map((shot) => ({ kind: "shot", key: `s${shot.name}`, at: shot.at, shot }));
    const rows = [...built.rows, ...shotRows].sort((a, b) => a.at - b.at);
    const value = { ...built, rows, now, sessionShots: mine, links: linksOf(built.rows), refs: refsOf(built.rows, this.repo) };
    this.memo = { key, value };
    return value;
  }

  slices() {
    const m = this.model();
    return slices(m.rows.slice(-this.limit), m.intervals, m.now);
  }

  hasOlder() {
    return this.model().rows.length > this.limit;
  }

  older(cx) {
    this.limit += PAGE;
    cx.notify();
  }

  /** The card shown: the model's, and the session's own title and latest recap (Claude Code's) for what it lacks. */
  cardShown() {
    return { card: this.card, title: this.feed.title, recap: this.model().recap?.text ?? null };
  }

  /** The links on the card: those the model picked, with their labels, else the latest shared. */
  cardLinks() {
    const all = this.model().links;
    if (this.card === null || this.card.links.length === 0) return all.slice(0, 3).map((l) => ({ ...l, label: "" }));
    return this.card.links.flatMap((c) => {
      const l = all.find((x) => x.url === c.url);
      return l === undefined ? [] : [{ ...l, label: c.label }];
    });
  }

  /**
   * Whether the card is to be written without being asked: every EVERY prompts, and once the agent has stopped and the
   * card is IDLE_REWRITE_MS old, when there are prompts the tasks have not taken in or the card was written while the
   * agent was still at the task it left open. So a finished task is ticked when it is finished rather than prompts
   * later, and a card written after the agent stopped is not written again until something changes.
   */
  cardDue(m) {
    if (due(this.card, m.prompts)) return true;
    const a = this.pickAgent();
    if (this.card === null || (a?.status !== "idle" && a?.status !== "done") || Date.now() - this.card.at < IDLE_REWRITE_MS) return false;
    if (unfiled(this.ledger, m.rows).length > 0) return true;
    const open = current(this.ledger, m.rows)?.done === false;
    return open && a.since !== null && this.card.at < a.since;
  }

  /**
   * Has the model write the card and file the new prompts into the tasks when it is due or when asked (`force`). The
   * tick that calls it runs only while the pane is in view, so nobody pays for a card nobody reads.
   */
  summarize(cx, force) {
    const path = this.source?.path ?? null;
    const state = this.cardState;
    if (path === null || state.running || this.phase !== "ready") return;
    const m = this.model();
    if (!force && (!this.inView() || !this.cardDue(m) || Date.now() - state.failedAt < RETRY_MS)) return;
    this.cardState = { running: true, error: null, failedAt: 0 };
    const ask = {};
    this.cardAsk = ask;
    cx.notify();
    const offered = unfiled(this.ledger, m.rows);
    const h = this.harness();
    const prompt = promptFor({ rows: m.rows, links: m.links, card: this.card, title: this.feed.title, status: this.pickAgent()?.status ?? null, ledger: this.ledger, offered, speaker: h.speaker });
    cx.spawn(async (cx) => {
      let reply, error = null;
      try {
        reply = parseCard(await askModel(h, prompt, SCHEMA), { prompts: m.prompts, now: Date.now(), links: m.links });
      } catch (e) {
        error = errorText(e);
      }
      // The pane moved on to another session meanwhile (and maybe back, with a request of its own): this answer is moot.
      if (this.cardAsk !== ask) return;
      this.cardAsk = null;
      if (error === null) {
        this.card = reply.card;
        this.ledger = mergeTasks(this.ledger, reply.tasks, offered);
        localStorage.setItem(`card:${path}`, JSON.stringify(reply.card));
        localStorage.setItem(`tasks:${path}`, JSON.stringify(this.ledger));
      }
      this.cardState = { running: false, error, failedAt: error === null ? 0 : Date.now() };
      cx.notify();
    });
  }

  act(action, cx) {
    switch (action) {
      case "timeline":
      case "shots": return this.show(action, cx);
      case "summarize": return this.summarize(cx, true);
      case "rebuild": return this.rebuildTasks(cx);
      case "compare": return this.openPicked(cx);
      case "clear": return this.detail !== null ? this.closeTask(cx) : this.clearPicks(cx);
      case "older-task": return this.stepTask(-1, cx);
      case "newer-task": return this.stepTask(1, cx);
      case "close": return this.closePane();
      case "smaller": return this.zoom(-1, cx);
      case "bigger": return this.zoom(1, cx);
      default: return undefined;
    }
  }

  key(e, cx) {
    const action = KEYS[e.keystroke];
    if (action === undefined) return;
    this.act(action, cx);
    cx.stop_propagation();
    cx.notify();
  }

  show(view, cx) {
    this.view = view;
    cx.notify();
  }

  scale() {
    return Number(localStorage.getItem("scale") ?? SCALE.base);
  }

  zoom(by, cx) {
    localStorage.setItem("scale", String(Math.min(SCALE.max, Math.max(SCALE.min, this.scale() + by))));
    cx.notify();
  }

  /**
   * Shift-R: the task list thrown away and the prompts filed again from scratch, the way out of a grouping gone wrong,
   * since each rewrite only adds to the list.
   */
  rebuildTasks(cx) {
    const path = this.source?.path ?? null;
    if (path === null || this.cardState.running) return;
    this.ledger = emptyLedger();
    localStorage.setItem(`tasks:${path}`, "null");
    this.summarize(cx, true);
  }

  toggleTasks(cx) {
    this.tasksOpen = !this.tasksOpen;
    cx.notify();
  }

  /** The session's tasks and the prompts not filed into them yet, for the card. */
  tasks() {
    const rows = this.model().rows;
    return { ledger: this.ledger, pending: unfiled(this.ledger, rows), rows };
  }

  /* ---- a task's details ---- */

  /**
   * The stretches a task was worked in: from each of its prompts to the next prompt sent. The prompts are those read
   * and those the task list holds, so an old task ends at its next prompt even when that is out of the rows read.
   */
  segments(task) {
    const all = [...this.model().rows.filter((r) => r.kind === "you").map((r) => r.at), ...this.ledger.list.flatMap((t) => t.prompts)];
    return segmentsOf(task.prompts, all, Date.now());
  }

  /** The task whose details are open, where it is in the list (oldest first), and its stored account. */
  detailShown() {
    if (this.detail === null) return null;
    const list = this.ledger.list;
    const index = list.findIndex((t) => t.id === this.detail.id);
    if (index === -1) return null;
    const task = list[index];
    const key = this.detailKey(task);
    const written = stored(key);
    return { task, index, count: list.length, segments: this.segments(task), written, fresh: this.fresh(task, written), writing: this.writes.has(key), state: this.detail };
  }

  /**
   * Where a task's account is kept: by its first prompt, which no other task has, rather than its id, which a list
   * filed again from scratch (Shift-R) gives to another task.
   */
  detailKey(task) {
    return `detail:${this.source?.path}:${task.first}`;
  }

  /** Whether an account was written of the task as it is now: the same prompts, and done or not as then. */
  fresh(task, written) {
    return Array.isArray(written?.prompts) && written.prompts.join() === task.prompts.join() && written.done === task.done;
  }

  /** A task clicked on the card: its details in place of the timeline, its evidence read from the transcript. */
  openTask(id, cx) {
    if (this.source?.path == null) return;
    this.detail = { id, evidence: null, error: null, reading: false, writeError: null };
    this.readEvidence(cx, "auto");
    cx.notify();
  }

  closeTask(cx) {
    this.detail = null;
    cx.notify();
  }

  /** ← and →: the task before or after in the list. */
  stepTask(by, cx) {
    if (this.detail === null) return;
    const list = this.ledger.list;
    const next = list[list.findIndex((t) => t.id === this.detail.id) + by];
    if (next !== undefined) this.openTask(next.id, cx);
  }

  /** "Write now" and "Write again": the evidence read again, since the task may have gone on, then the account written. */
  writeNow(cx) {
    this.readEvidence(cx, "now");
  }

  /**
   * Reads what ran while the task was worked on, then asks git which of the hashes it named are commits made then.
   * Then the account is written when asked (`now`), or (`auto`) if there is none of the task as it is and the task is
   * settled: done, not the one in hand, or the agent stopped. One still in progress waits to be asked, or it would be
   * written again each prompt.
   * @param {"auto" | "now"} write
   */
  readEvidence(cx, write) {
    const shown = this.detailShown();
    if (shown === null || shown.state.reading) return;
    const { task, segments } = shown;
    const detail = this.detail;
    const path = this.source.path;
    const { machine } = this;
    const cwd = this.source.cwd;
    const h = this.harness();
    detail.reading = true;
    cx.spawn(async (cx) => {
      let ev = null, error = null;
      try {
        const records = h.records(await readDetail(h, path, segments, machine));
        const found = evidence(records, segments);
        ev = { ...found, commits: commitsOf(await commitsNamed(cwd, found.hashes, machine), segments) };
      } catch (e) {
        error = errorText(e);
      }
      detail.reading = false;
      if (this.detail !== detail) return;
      detail.evidence = ev ?? detail.evidence;
      detail.error = error;
      const status = this.pickAgent()?.status;
      const settled = task.done || current(this.ledger, this.model().rows)?.id !== task.id || status === "idle" || status === "done";
      if (ev !== null && (write === "now" || (settled && !this.fresh(task, stored(this.detailKey(task)))))) this.writeDetail(cx);
      cx.notify();
    });
  }

  /**
   * Has the model write the open task's account: what was done and the decisions taken, from its prompts, its turns
   * and the evidence just read. One account of a task is written at a time, so an older answer never replaces a newer.
   */
  writeDetail(cx) {
    const shown = this.detailShown();
    if (shown === null || shown.writing || shown.state.evidence === null) return;
    const { task, segments, state } = shown;
    const rows = this.model().rows;
    const turns = turnsOf(rows, segments);
    const prompts = task.prompts.map((at) => ({ at, text: rows.find((r) => r.kind === "you" && r.at === at)?.text ?? "" }));
    const h = this.harness();
    const prompt = detailPrompt({ title: task.title, prompts, turns, evidence: state.evidence, commits: state.evidence.commits, speaker: h.speaker });
    const key = this.detailKey(task);
    const ask = {};
    this.writes.set(key, ask);
    state.writeError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const written = parseDetail(await askModel(h, prompt, DETAIL_SCHEMA), { turns, prompts: task.prompts, done: task.done, now: Date.now() });
        if (this.writes.get(key) === ask) localStorage.setItem(key, JSON.stringify(written));
      } catch (e) {
        if (this.detail === state) state.writeError = errorText(e);
      }
      if (this.writes.get(key) === ask) this.writes.delete(key);
      cx.notify();
    });
  }

  /** "Mark done" and "Mark open": the person's word on a task, kept until it gets prompts again (tasks.js). */
  markTask(id, done, cx) {
    const path = this.source?.path ?? null;
    if (path === null) return;
    this.ledger = setDone(this.ledger, id, done);
    localStorage.setItem(`tasks:${path}`, JSON.stringify(this.ledger));
    cx.notify();
  }

  toggle(key, cx) {
    if (this.open.has(key)) this.open.delete(key);
    else this.open.add(key);
    cx.notify();
  }

  /** The shots the Shots view lists, oldest first: this session's, or the project's every one. */
  listed() {
    return this.allShots ? this.shots : this.model().sessionShots;
  }

  showAll(all, cx) {
    this.allShots = all;
    this.picked = [];
    cx.notify();
  }

  /** Shift-click in Shots: a shot picked for comparing, or put back. The second pick opens the comparison. */
  pick(name, cx) {
    const i = this.picked.indexOf(name);
    if (i !== -1) this.picked.splice(i, 1);
    else this.picked = [...this.picked, name];
    if (this.picked.length === 2) {
      this.compareShots(this.shots.filter((s) => this.picked.includes(s.name)));
      this.picked = [];
    }
    cx.notify();
  }

  clearPicks(cx) {
    this.picked = [];
    cx.notify();
  }

  /** `c`: the picked shot with the newest other one, or with none picked the two newest of those listed. */
  openPicked(cx) {
    const list = this.listed();
    const picked = list.filter((s) => this.picked.includes(s.name));
    const shots = picked.length === 1 ? [picked[0], list.findLast((s) => s.name !== picked[0].name)].filter(Boolean) : list.slice(-2);
    if (shots.length === 0) return;
    this.compareShots(shots);
    this.picked = [];
    cx.notify();
  }

  /** A shot clicked: shown alone, with the others of its list a key away (← →). */
  openShot(shot, list, cx) {
    openOverlay({ mod: "timeline", kind: "dialog", width: 0.92, height: 0.9, props: { compare: { shots: [light(shot)], list: list.map(light), index: list.findIndex((s) => s.name === shot.name) } } });
    cx.notify();
  }

  /** Opens the compare dialog on two shots, oldest first. */
  compareShots(shots) {
    openOverlay({ mod: "timeline", kind: "dialog", width: 0.92, height: 0.9, props: { compare: { shots: [...shots].sort((a, b) => a.at - b.at).map(light) } } });
  }

  resized(size, cx) {
    const width = Math.round(size.width / Number(settings().zoom ?? 1));
    if (Math.abs(width - this.width) < 8) return;
    this.width = width;
    cx.notify();
  }

  /**
   * Ctrl-f i: the timeline closed in the tab shown when it is open there, else opened beside the focused pane. Herdr
   * has no command that toggles a pane, so the key opens this mod as an invisible popup that does it and closes.
   */
  togglePane(overlay) {
    closeOverlay(overlay);
    const tab = focused()?.tab;
    const open = panes().filter((p) => p.mod === "timeline" && p.tab === tab);
    if (open.length === 0) run("pane.split", { direction: "right", mod: "timeline" });
    for (const p of open) run("pane.close", { pane: p.pane });
  }

  /** Closes this pane: the focused one of this mod in its tab, else the first. */
  closePane() {
    const mine = panes().filter((p) => p.mod === "timeline" && p.tab === this.tab);
    const pane = (mine.find((p) => p.focused) ?? mine[0])?.pane;
    if (pane !== undefined) run("pane.close", { pane });
  }

  pressed(_cx) {
    this.handle.focus();
  }

  /** The first draw: the pane's tab, and the keyboard once it has been split off (as the pr pane takes it). */
  opened(cx) {
    this.tab = focused()?.tab ?? null;
    if (this.tab === null) return;
    cx.timer.after(0, (cx) => {
      if (panes().some((p) => p.mod === "timeline" && p.tab === this.tab && p.focused)) this.handle.focus();
      this.tick(cx);
    });
  }

  render(cx) {
    if (this.toggling) return div();
    if (this.compare !== null) return this.compare.render();
    if (this.tab === null) this.opened(cx);
    return drawPane(this);
  }
}
