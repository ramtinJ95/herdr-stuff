// What the pane asks of the machines: where the agent's transcript is and what it gained, the project's screenshots and
// their notes, and the model's card. Every call says what went wrong by throwing; main.js shows it in the pane.

import { appHome, exec, hc, home, readTextFile, terminals } from "herdr";
import { CACHE, COMMITS, DETAIL, GIT, LIST, LOCATE, READ } from "./scripts.js";
import { IMAGE, cachedName, parseListing, projectOf, repoOf, shotsOf, sizeOf } from "./shots.js";

/** Where shots are copied for Herdr to draw: `image()` takes paths inside the app's folder. */
const CACHE_DIR = ".timeline/shots";
const sh = (script, args, on, timeout = 30_000) => exec("sh", ["-c", script, "sh", ...args], { on, timeout });

const failed = (what, r) => new Error(`${what}: ${(r.stderr || r.stdout).trim().split("\n").at(-1) || `exit ${r.code}`}`);

/**
 * The transcript of the Claude session in a terminal, or null when there is none yet (a session that has not been sent
 * a prompt has no file). `cwd` is the pane's folder, used when the terminal does not say where Claude started.
 * @param {{ address: string, machine: string | null, cwd: string | null }} agent
 */
export async function locate({ address, machine, cwd }) {
  const label = terminals().find((t) => t.address === address)?.labels?.["claude.session_id"] ?? "";
  let pid = "", started = cwd ?? "";
  const got = await hc(["get", address, "--json"]);
  if (got.code === 0) {
    const fg = JSON.parse(got.stdout).foreground;
    if (fg?.pid) pid = String(fg.pid);
    if (fg?.cwd) started = fg.cwd;
  }
  const r = await sh(LOCATE, [label, pid, started], machine);
  if (r.code !== 0) throw failed("Could not look for the transcript", r);
  return { path: r.stdout.trim() || null, cwd: started };
}

/**
 * The transcript's size now, its lines since `offset`, and the screenshot files those bytes named (by file name). A
 * size below the offset means it was replaced.
 */
export async function readFrom(path, offset, machine) {
  const r = await sh(READ, [path, String(offset)], machine, 120_000);
  if (r.code !== 0) throw failed("Could not read the transcript", r);
  const [size, ...rest] = r.stdout.split("\n");
  const cut = rest.indexOf("--shots--");
  const lines = (cut === -1 ? rest : rest.slice(0, cut)).filter((l) => l !== "");
  const named = cut === -1 ? [] : rest.slice(cut + 1).filter((l) => l !== "").map((p) => p.split("/").at(-1));
  return { size: Number(size), lines, named };
}

/** How long after a stretch of a task a command's result is still read: one that ran long, or was answered mid-turn. */
const LATE_MS = 30 * 60_000;

/**
 * The transcript lines a task's evidence is read from (evidence.js), from the stretches it was worked in.
 * @param {{ from: number, to: number }[]} segments
 */
export async function readDetail(path, segments, machine) {
  const iso = (ms) => new Date(ms).toISOString();
  const r = await sh(DETAIL, [path, ...segments.flatMap((s) => [iso(s.from), iso(s.to + LATE_MS)])], machine, 60_000);
  if (r.code !== 0) throw failed("Could not read the task's evidence", r);
  return r.stdout.split("\n").filter((l) => l !== "");
}

/** Which of some words name commits in the repository at `cwd`, as COMMITS prints them ("" when none). */
export async function commitsNamed(cwd, hashes, machine) {
  if (hashes.length === 0) return "";
  const r = await sh(COMMITS, [cwd, ...hashes], machine);
  if (r.code !== 0) throw failed("Could not ask git for the task's commits", r);
  return r.stdout;
}

/** The project a folder belongs to (its repository's name, null for no folder) and its GitHub `owner/name`, or null. */
export async function projectAt(cwd, machine) {
  const r = await sh(GIT, [cwd], machine);
  const [common = "", remote = ""] = r.stdout.split("\n");
  return { project: projectOf(common, cwd) || null, repo: repoOf(remote) };
}

/** `~/screenshots/<project>` on this computer. */
export const shotsDir = (project) => `${home()}/screenshots/${project}`;

/**
 * The project's screenshots, oldest first, each with the paths of its copy and thumbnail for `image()` and its pixel
 * size once known.
 * `known` carries what earlier calls read, so notes are read and shots copied once (until the file changes).
 * @param {string} project @param {{ notes: Map<string, { mtime: number, text: string }>, cached: Map<string, { image: string, thumb: string, size: { w: number, h: number } | null }> }} known
 */
export async function listShots(project, known) {
  const dir = shotsDir(project);
  const r = await sh(LIST, [dir], null);
  if (r.code !== 0) throw failed("Could not list the screenshots", r);
  const files = parseListing(r.stdout);
  for (const f of files) {
    if (IMAGE.test(f.name) || known.notes.get(f.name)?.mtime === f.mtime || !/\.(md|txt)$/i.test(f.name)) continue;
    known.notes.set(f.name, { mtime: f.mtime, text: (await readTextFile(`${dir}/${f.name}`)) ?? "" });
  }
  const shots = shotsOf(files, new Map([...known.notes].map(([name, n]) => [name, n.text])));
  const missing = shots.filter((s) => !known.cached.has(cachedName(project, s)));
  if (missing.length > 0) {
    const pairs = missing.flatMap((s) => [`${dir}/${s.name}`, cachedName(project, s)]);
    const c = await sh(CACHE, [`${appHome()}/${CACHE_DIR}`, ...pairs], null, 60_000);
    for (const line of c.stdout.split("\n")) {
      const [name, description = ""] = line.split("\t");
      if (name) known.cached.set(name, { image: `${CACHE_DIR}/${name}`, thumb: `${CACHE_DIR}/t-${name}`, size: sizeOf(description) });
    }
  }
  return shots.flatMap((s) => {
    const copy = known.cached.get(cachedName(project, s));
    return copy === undefined ? [] : [{ ...s, path: `${dir}/${s.name}`, image: copy.image, thumb: copy.thumb, size: copy.size }];
  });
}

/** The model that writes the card and the tasks' details. Pinned rather than the `sonnet` alias, so a new release does not change the card unasked. */
export const MODEL = "claude-sonnet-5-5";

/**
 * The model's reply to a prompt in the shape of `schema`, as `claude -p` prints it. It runs in a folder of its own,
 * with no settings, hooks, plugins, MCP servers or tools of the person's, and saves no session: it is not one of their
 * conversations.
 */
export async function askModel(prompt, schema) {
  const cwd = `${appHome()}/.timeline/card`;
  await exec("mkdir", ["-p", cwd]);
  const r = await exec("claude", [
    "-p", prompt, "--model", MODEL, "--output-format", "json", "--json-schema", JSON.stringify(schema),
    "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config", "--tools", "", "--disable-slash-commands",
  ], { cwd, timeout: 120_000 });
  if (r.code !== 0 && r.stdout.trim() === "") throw failed("claude -p failed", r);
  return r.stdout;
}
