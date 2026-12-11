// The screenshots an agent saved for a project, in `~/screenshots/<project>/`: what each is called, when it was taken
// and the note beside it. Pure, so Node tests it; source.js lists the folder and reads the notes.
//
// A shot is an image named `2026-12-10-1751-dashboard-dark-after.png` (the time it was taken, then what it is); a note
// beside it with the same name and `.md` or `.txt` has its title on the first line and a sentence or two after. Without
// the time in its name a shot is placed at the file's modified time; without a note it is titled by its name.

/** @typedef {{ name: string, at: number, title: string, note: string, ext: string, mtime: number }} Shot */

export const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const NOTE = /\.(md|txt)$/i;
const STAMP = /^(\d{4})-(\d{2})-(\d{2})[-_T ]?(\d{2})[-:.]?(\d{2})(?:[-:.]?(\d{2}))?(?:[-_ ]+(.*))?$/;

const stem = (name) => name.replace(/\.[^.]+$/, "");

/** When a shot was taken by its name, in local time, and the words after the time; `at` null without a time. */
export function parseName(name) {
  const base = stem(name);
  const m = STAMP.exec(base);
  if (m === null) return { at: null, slug: base };
  const [, y, mo, d, h, mi, s, rest] = m;
  const at = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)).getTime();
  return { at: Number.isNaN(at) ? null : at, slug: rest ?? "" };
}

/** A file name's words as a title: `dashboard-dark_after` is `dashboard dark after`. */
export const titleOf = (slug) => slug.replace(/[-_]+/g, " ").trim();

/** A note: its first line (a Markdown heading's `#` dropped) is the title, the rest, as one paragraph, the note. */
export function readNote(text) {
  const lines = text.split("\n").map((l) => l.trim());
  const first = lines.findIndex((l) => l !== "");
  if (first === -1) return { title: "", note: "" };
  return { title: lines[first].replace(/^#+\s*/, ""), note: lines.slice(first + 1).filter((l) => l !== "").join(" ") };
}

/** The folder's files as `ls` gave them: one `<modified seconds>\t<name>` a line. */
export function parseListing(stdout) {
  return stdout.split("\n").flatMap((line) => {
    const tab = line.indexOf("\t");
    if (tab === -1) return [];
    const mtime = Number(line.slice(0, tab)) * 1000;
    const name = line.slice(tab + 1);
    return Number.isFinite(mtime) && name !== "" ? [{ name, mtime }] : [];
  });
}

/** The note file beside an image, if the folder has one. */
export function noteFor(name, names) {
  const base = stem(name);
  return names.find((n) => NOTE.test(n) && stem(n) === base) ?? null;
}

/**
 * The shots in a folder's listing, oldest first. `notes` holds the notes read so far, by note file name.
 * @param {{ name: string, mtime: number }[]} files @param {Map<string, string>} notes @returns {Shot[]}
 */
export function shotsOf(files, notes) {
  const names = files.map((f) => f.name);
  return files.filter((f) => IMAGE.test(f.name)).map((f) => {
    const { at, slug } = parseName(f.name);
    const noteName = noteFor(f.name, names);
    const note = noteName === null ? null : notes.get(noteName);
    const read = note === undefined || note === null ? { title: "", note: "" } : readNote(note);
    return {
      name: f.name, at: at ?? f.mtime, mtime: f.mtime, ext: (/\.([^.]+)$/.exec(f.name)?.[1] ?? "png").toLowerCase(),
      title: read.title || titleOf(slug) || stem(f.name), note: read.note,
    };
  }).sort((a, b) => a.at - b.at);
}

/** FNV-1a: a short stable name for a cached copy. */
export function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/** The name of a shot's copy where Herdr can draw it: a new one when the file changes. */
export const cachedName = (project, shot) => `${hash(`${project}/${shot.name}@${shot.mtime}`)}.${shot.ext}`;

/**
 * The project a folder belongs to: its repository's name, the same from any of its worktrees (git's common
 * directory is the main checkout's `.git`), else the folder's own name.
 */
export function projectOf(commonDir, cwd) {
  const parts = (commonDir ?? "").trim().replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length > 0) {
    const last = parts[parts.length - 1];
    if (last === ".git" && parts.length > 1) return parts[parts.length - 2];
    if (last !== ".git") return last.replace(/\.git$/, "");
  }
  return cwd.replace(/\/+$/, "").split("/").filter(Boolean).at(-1) ?? "";
}

/** The `owner/name` of a GitHub remote's URL, or null. */
export function repoOf(remoteUrl) {
  const m = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  return m === null ? null : m[1];
}

/** The image pixel size `file` reports (`PNG image data, 1440 x 900, ...`), or null. */
export function sizeOf(fileOutput) {
  const m = /(\d+)\s*x\s*(\d+)/.exec(fileOutput);
  return m === null ? null : { w: Number(m[1]), h: Number(m[2]) };
}
