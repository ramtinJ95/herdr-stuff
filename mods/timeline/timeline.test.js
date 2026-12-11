import { test } from "node:test";
import assert from "node:assert/strict";
import { GAP_MS, cut, dayLabel, pieces, quarterIn, slices, smooth, span, stateAt } from "./timeline.js";

const M = 60_000;
const at = (h, m) => new Date(2026, 11, 10, h, m).getTime();

test("waiting on the person wins over working", () => {
  const ivs = [{ from: 0, to: 100, state: "working" }, { from: 40, to: 60, state: "blocked" }];
  assert.equal(stateAt(ivs, 10), "working");
  assert.equal(stateAt(ivs, 50), "blocked");
  assert.equal(stateAt(ivs, 100), "idle");
  assert.deepEqual(cut(ivs, 0, 120).map((s) => [s.state, s.from, s.to]), [["working", 0, 40], ["blocked", 40, 60], ["working", 60, 100], ["idle", 100, 120]]);
});

test("work takes room by its length; a long idle stretch folds", () => {
  assert.deepEqual(pieces({ state: "working", from: 0, to: 10 * M }), [{ look: "line", state: "working", px: 20, tick: null }]);
  assert.equal(pieces({ state: "working", from: at(9, 0), to: at(19, 0) }).reduce((n, p) => n + p.px, 0), 60);
  assert.deepEqual(pieces({ state: "idle", from: 0, to: GAP_MS + 1 }), [{ look: "gap", state: "idle", px: 34, ms: GAP_MS + 1 }]);
  assert.equal(pieces({ state: "idle", from: 0, to: 2 * M })[0].px, 3);
});

test("a stretch tall enough is cut at its quarter hour, the newer part carrying the time", () => {
  assert.deepEqual(pieces({ state: "working", from: at(17, 2), to: at(17, 30) }), [
    { look: "line", state: "working", px: 26, tick: null },
    { look: "line", state: "working", px: 30, tick: at(17, 15) },
  ]);
});

test("quarter hours and lengths", () => {
  assert.equal(quarterIn(at(17, 0), at(17, 14)), null);
  assert.equal(quarterIn(at(17, 1), at(17, 31)), at(17, 30));
  assert.equal(span(26 * M), "26m");
  assert.equal(span(67 * M), "1h 7m");
  assert.equal(span(51 * 60 * M), "2d 3h");
});

test("newest first: now, the stretch above each row, a day's name above its newest row", () => {
  const rows = [{ key: "y1", at: at(9, 0) }, { key: "c1", at: at(9, 20) }];
  const ivs = [{ from: at(9, 0), to: at(9, 20), state: "working" }];
  const out = slices(rows, ivs, at(12, 0));
  assert.deepEqual(out.map((s) => s.kind), ["now", "span", "day", "row", "span", "row"]);
  assert.equal(out[1].pieces[0].look, "gap");
  assert.deepEqual(out[4].pieces.map((p) => [p.state, p.px, p.tick]), [["working", 10, at(9, 15)], ["working", 30, null]]);
  assert.equal(out[5].above, "working");
  assert.equal(dayLabel(at(9, 0), at(12, 0)), "Today");
  assert.equal(dayLabel(at(9, 0) - 86_400_000, at(12, 0)), "Yesterday");
  assert.equal(dayLabel(new Date(2026, 11, 7, 9).getTime(), at(12, 0)), "Mon 7 Dec");
});

test("a stretch too short to see joins its longer neighbour; waiting on the person never does", () => {
  const S = 1000;
  // A turn that ended a second after Claude's last words, then idle until the next prompt: one idle stretch.
  assert.deepEqual(smooth([{ state: "working", from: 0, to: S }, { state: "idle", from: S, to: 5 * M }]).map((x) => [x.state, x.from, x.to]), [["idle", 0, 5 * M]]);
  // Idle for 20 seconds between two stretches of work: one stretch of work.
  assert.deepEqual(smooth([{ state: "working", from: 0, to: 3 * M }, { state: "idle", from: 3 * M, to: 3 * M + 20 * S }, { state: "working", from: 3 * M + 20 * S, to: 6 * M }])
    .map((x) => [x.state, x.from, x.to]), [["working", 0, 6 * M]]);
  // A short question stays, and so does a gap of one short stretch.
  assert.equal(smooth([{ state: "working", from: 0, to: 5 * M }, { state: "blocked", from: 5 * M, to: 5 * M + 10 * S }]).length, 2);
  assert.equal(smooth([{ state: "working", from: 0, to: S }]).length, 1);
});

test("the rail at a row is the colour of the stretch drawn beside it, and ends at the oldest row", () => {
  const rows = [{ key: "y1", at: at(9, 0) }, { key: "c1", at: at(9, 20) }, { key: "y2", at: at(9, 40) }];
  // Work from the prompt to Claude's words, a second more after them, then idle until the next prompt.
  const ivs = [{ from: at(9, 0), to: at(9, 20) + 1000, state: "working" }];
  const out = slices(rows, ivs, at(9, 41));
  const row = (key) => out.find((x) => x.kind === "row" && x.key === key);
  assert.equal(row("c1").above, "idle");
  assert.equal(row("c1").below, "working");
  assert.equal(row("y1").above, "working");
  assert.equal(row("y1").below, null);
  assert.equal(out.find((x) => x.kind === "day").state, "idle");
});

test("a quarter hour too near a stretch's end is not marked", () => {
  assert.deepEqual(pieces({ state: "working", from: at(17, 25), to: at(17, 45) + 20_000 }).map((p) => p.tick), [null]);
});

test("rows at one instant are joined in the colour drawn above them, not by a moment smoothed away", () => {
  const rows = [{ key: "a", at: 0 }, { key: "b", at: 0 }, { key: "c", at: 5 * M }];
  const out = slices(rows, [{ from: 0, to: 1000, state: "working" }], 6 * M);
  const row = (key) => out.find((x) => x.kind === "row" && x.key === key);
  assert.equal(row("b").above, "idle");
  assert.equal(row("a").above, "idle");
  assert.equal(row("b").below, "idle");
});
