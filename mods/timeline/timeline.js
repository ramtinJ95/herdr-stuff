// The timeline's shape, newest at the top: the rows, and between them the rail, cut into what the agent was doing.
// Time the agent spent working or waiting on the person takes room in proportion to how long it was; an idle stretch
// longer than GAP_MS folds into a zigzag with its length beside it. Pure, so Node tests it.

/** @typedef {import("./transcript.js").Interval} Interval */
/** @typedef {"working" | "blocked" | "idle"} State */
/** @typedef {{ look: "line", state: State, px: number, tick: number | null } | { look: "gap", state: "idle", px: number, ms: number }} Piece */
/** @typedef {{ kind: "now", key: string, at: number, below: State }
 *   | { kind: "span", key: string, pieces: Piece[] } (newest first; a line's `tick` is the time at its lower edge)
 *   | { kind: "day", key: string, at: number, state: State }
 *   | { kind: "row", key: string, row: any, above: State, below: State | null }} Slice (`below` null: the oldest row, where the rail ends) */

export const GAP_MS = 10 * 60_000;
const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
/** Room a minute of work takes on the rail, and the most a stretch takes, in px. */
const ACTIVE_PX_PER_MIN = 2;
const ACTIVE_MAX_PX = 60;
const IDLE_PX_PER_MIN = 1.5;
const IDLE_MAX_PX = 15;
const GAP_PX = 34;
/** A stretch this tall shows the time of a quarter hour inside it, when both parts it is cut into are TICK_PART_PX. */
const TICK_MIN_PX = 40;
const TICK_PART_PX = 8;
/** A stretch shorter than this is too short to see on the rail: it joins its neighbour. */
const SHORT_MS = 60_000;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** What the agent was doing at `t`. Waiting on the person wins over working: a question is asked mid-turn. @returns {State} */
export function stateAt(intervals, t) {
  let state = /** @type {State} */ ("idle");
  for (const iv of intervals) {
    if (iv.from <= t && t < iv.to) {
      if (iv.state === "blocked") return "blocked";
      state = "working";
    }
  }
  return state;
}

/** The stretches of `[from, to)` by what the agent was doing, oldest first. */
export function cut(intervals, from, to) {
  if (to <= from) return [];
  const marks = new Set([from, to]);
  for (const iv of intervals) {
    for (const t of [iv.from, iv.to]) if (t > from && t < to) marks.add(t);
  }
  const ts = [...marks].sort((a, b) => a - b);
  /** @type {{ state: State, from: number, to: number }[]} */
  const out = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const state = stateAt(intervals, (ts[i] + ts[i + 1]) / 2);
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.state === state) prev.to = ts[i + 1];
    else out.push({ state, from: ts[i], to: ts[i + 1] });
  }
  return out;
}

/**
 * The stretches of one gap between rows as drawn: each stretch shorter than SHORT_MS joins its longer neighbour, so a
 * turn that ended a second after Claude's last words is not a dot of work on the rail. Waiting on the person is never
 * joined away, and a gap of one stretch is left as it is. Oldest first, as `cut` gives them.
 */
export function smooth(stretches) {
  const out = stretches.map((x) => ({ ...x }));
  for (;;) {
    let i = -1;
    for (let j = 0; j < out.length; j++) {
      const ms = out[j].to - out[j].from;
      if (out.length > 1 && out[j].state !== "blocked" && ms < SHORT_MS && (i === -1 || ms < out[i].to - out[i].from)) i = j;
    }
    if (i === -1) return out;
    const older = out[i - 1], newer = out[i + 1];
    const into = newer === undefined || (older !== undefined && older.to - older.from >= newer.to - newer.from) ? i - 1 : i + 1;
    out[into] = { ...out[into], from: Math.min(out[into].from, out[i].from), to: Math.max(out[into].to, out[i].to) };
    out.splice(i, 1);
    for (let j = out.length - 1; j > 0; j--) {
      if (out[j].state === out[j - 1].state) {
        out[j - 1].to = out[j].to;
        out.splice(j, 1);
      }
    }
  }
}

/** The latest quarter hour inside `(from, to)`, or null. */
export function quarterIn(from, to) {
  const mark = Math.floor((to - 1) / QUARTER) * QUARTER;
  return mark > from ? mark : null;
}

/**
 * How one stretch is drawn, oldest part first. A stretch tall enough for a quarter hour's time is cut at it: the
 * newer part carries the time, which is drawn at its lower edge, where on the rail that time falls.
 * @returns {Piece[]}
 */
export function pieces({ state, from, to }) {
  const ms = to - from;
  if (state === "idle" && ms > GAP_MS) return [{ look: "gap", state, px: GAP_PX, ms }];
  const minutes = ms / MINUTE;
  const px = state === "idle" ? clamp(Math.round(minutes * IDLE_PX_PER_MIN), 0, IDLE_MAX_PX) : clamp(Math.round(minutes * ACTIVE_PX_PER_MIN), 4, ACTIVE_MAX_PX);
  const tick = px >= TICK_MIN_PX ? quarterIn(from, to) : null;
  const older = tick === null ? 0 : Math.round((px * (tick - from)) / ms);
  if (tick === null || older < TICK_PART_PX || px - older < TICK_PART_PX) return [{ look: "line", state, px, tick: null }];
  return [{ look: "line", state, px: older, tick: null }, { look: "line", state, px: px - older, tick }];
}

/** A local day, as a key. */
export const dayKey = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Today", "Yesterday", else the weekday and date. */
export function dayLabel(t, now) {
  if (dayKey(t) === dayKey(now)) return "Today";
  if (dayKey(t) === dayKey(now - 86_400_000)) return "Yesterday";
  const d = new Date(t);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** A clock time, 24 hour: `09:05`. */
export function clock(t) {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A length of time, short: `26m`, `1h 7m`, `2d 3h`. */
export function span(ms) {
  const m = Math.round(ms / MINUTE);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d}d` : `${d}d ${h % 24}h`;
}

/**
 * The timeline, newest first: Now, then each row with the rail stretch above it (from the row to the next newer one)
 * and a day's name above its newest row. Rows come oldest first, each with `key` and `at`. The rail's colour at a row,
 * a day's name and Now is that of the stretch drawn next to it, so the line runs on in one colour through them.
 * @param {{ key: string, at: number }[]} rows @param {Interval[]} intervals @returns {Slice[]}
 */
export function slices(rows, intervals, now) {
  // gaps[i]: the stretches from row i up to the next newer row (or now), oldest first.
  const gaps = rows.map((row, i) => smooth(cut(intervals, row.at, i + 1 < rows.length ? rows[i + 1].at : now)));
  // Rows at one instant have no stretch between them: the line joining them goes on in the colour drawn above them.
  const above = (i) => (i >= gaps.length ? "idle" : gaps[i].length === 0 ? above(i + 1) : gaps[i][0].state);
  const oldestOf = (i) => (gaps[i].length === 0 ? above(i + 1) : gaps[i][0].state);
  const newestOf = (i) => (gaps[i].length === 0 ? above(i + 1) : gaps[i].at(-1).state);
  /** @type {Slice[]} */
  const out = [{ kind: "now", key: "now", at: now, below: rows.length === 0 ? stateAt(intervals, now - 1) : newestOf(rows.length - 1) }];
  let day = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const drawn = gaps[i].flatMap(pieces).filter((p) => p.px > 0).reverse();
    if (drawn.length > 0) out.push({ kind: "span", key: `s${row.key}`, pieces: drawn });
    const up = oldestOf(i);
    const d = dayKey(row.at);
    if (d !== day) {
      out.push({ kind: "day", key: `d${d}`, at: row.at, state: up });
      day = d;
    }
    out.push({ kind: "row", key: row.key, row, above: up, below: i === 0 ? null : newestOf(i - 1) });
  }
  return out;
}
