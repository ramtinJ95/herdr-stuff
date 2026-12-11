import { test } from "node:test";
import assert from "node:assert/strict";
import { noteFor, parseListing, parseName, projectOf, readNote, repoOf, shotsOf, sizeOf } from "./shots.js";

test("a shot's time and words from its name", () => {
  assert.deepEqual(parseName("2026-12-10-1751-dashboard-dark-after.png"), { at: new Date(2026, 11, 10, 17, 51).getTime(), slug: "dashboard-dark-after" });
  assert.deepEqual(parseName("2026-12-10T17-51-30_pricing.png"), { at: new Date(2026, 11, 10, 17, 51, 30).getTime(), slug: "pricing" });
  assert.deepEqual(parseName("Screenshot one.png"), { at: null, slug: "Screenshot one" });
});

test("a note's title and text", () => {
  assert.deepEqual(readNote("\n# dashboard dark after\nSofter borders.\nNumbers at 7:1.\n"), { title: "dashboard dark after", note: "Softer borders. Numbers at 7:1." });
  assert.deepEqual(readNote("  \n"), { title: "", note: "" });
});

test("the folder's shots, with their notes, oldest first", () => {
  const files = parseListing("1796000000\t2026-12-10-1751-dark-after.png\n1796000001\t2026-12-10-1751-dark-after.md\n1795000000\tlight.jpg\nbad line\n");
  assert.equal(noteFor("2026-12-10-1751-dark-after.png", files.map((f) => f.name)), "2026-12-10-1751-dark-after.md");
  const shots = shotsOf(files, new Map([["2026-12-10-1751-dark-after.md", "Dashboard dark\nSofter."]]));
  assert.deepEqual(shots.map((s) => [s.name, s.title, s.note, s.ext]), [
    ["light.jpg", "light", "", "jpg"],
    ["2026-12-10-1751-dark-after.png", "Dashboard dark", "Softer.", "png"],
  ]);
  assert.equal(shots[0].at, 1795000000 * 1000);
});

test("the project a folder belongs to, its GitHub repo, an image's size", () => {
  assert.equal(projectOf("/Users/a/code/plover/.git\n", "/Users/a/wt/feature"), "plover");
  assert.equal(projectOf("", "/Users/a/code/notes/"), "notes");
  assert.equal(repoOf("git@github.com:owner/plover.git\n"), "owner/plover");
  assert.equal(repoOf("https://github.com/owner/plover"), "owner/plover");
  assert.equal(repoOf("https://gitlab.com/owner/plover"), null);
  assert.deepEqual(sizeOf("a.png: PNG image data, 1440 x 900, 8-bit/color RGBA"), { w: 1440, h: 900 });
});
