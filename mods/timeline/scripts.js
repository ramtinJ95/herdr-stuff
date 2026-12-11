// The shell the pane runs on the agent's machine (`exec("sh", ["-c", SCRIPT, "sh", ...args], { on })`): plain POSIX
// sh, so it runs wherever the agent does. Kept apart from source.js so Node runs them in tests.

/**
 * The transcript of the agent's session. Args: the session id from the terminal's label (or ""), the pid of the
 * terminal's foreground program (or ""), the folder Claude started in. Claude Code keeps `~/.claude/sessions/<pid>.json`
 * for each running session, which names its current session id; the label is the same id set by a plugin, used when
 * the pid has no file. Without either, the newest transcript of the folder. Prints the path, or nothing: a known
 * session with no file yet (before its first prompt, or just after /clear) has no transcript, and another session's
 * in the same folder is not it.
 */
export const LOCATE = String.raw`
sid=$1; pid=$2; cwd=$3
P="$HOME/.claude/projects"
if [ -n "$pid" ] && [ -f "$HOME/.claude/sessions/$pid.json" ]; then
  s=$(sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p' "$HOME/.claude/sessions/$pid.json" | head -n 1)
  [ -n "$s" ] && sid=$s
fi
dir="$P/$(printf '%s' "$cwd" | sed 's/[^A-Za-z0-9]/-/g')"
if [ -n "$sid" ]; then
  if [ -f "$dir/$sid.jsonl" ]; then printf '%s\n' "$dir/$sid.jsonl"; exit 0; fi
  for f in "$P"/*/"$sid.jsonl"; do
    if [ -f "$f" ]; then printf '%s\n' "$f"; exit 0; fi
  done
  exit 0
fi
ls -t "$dir"/*.jsonl 2>/dev/null | head -n 1
`;

/**
 * What the transcript gained since `offset` bytes. Args: the path, the offset. Prints the file's size on the first
 * line, then the lines the timeline reads: a person's prompts (those sent mid-turn too), Claude's words, its questions and their answers, turn
 * ends, Claude Code's recaps, and its latest title last. A transcript runs to hundreds of MB of tool output, so it is
 * cut down with fixed strings first (ripgrep when there is one: BSD grep takes a hundred times as long), then to the
 * conversation's own lines, which start with parentUuid: other records quote whole conversations. Pasted images lose
 * their data. At most the last 3000 lines come back, so a first read of a long session stays small.
 *
 * After a `--shots--` line come the screenshot files the session named anywhere, in a tool's input or output too
 * (`screenshots/<project>/<file>`): the shots this session took, among the project's.
 *
 * The first read searches the file itself: macOS's `tail -c` moves about 35 MB a second, ripgrep reads a 500 MB
 * transcript in a tenth of one. Lines written after the size was taken can then come again in the next read, which
 * `addLines` drops. Later reads are the few bytes written since, through tail, into a file of their own.
 *
 * A record still being written is left for the next read: the size printed ends at the last whole line, found in the
 * read's bytes (on a first read the last MB of the file, or the whole of it when a half-written line is longer).
 */
export const READ = String.raw`
f=$1; off=$2
if [ ! -f "$f" ]; then echo "No transcript at $f" >&2; exit 3; fi
size=$(wc -c < "$f"); size=$((size + 0))
[ "$size" -gt "$off" ] || { echo "$size"; exit 0; }
tmp=$TMPDIR; [ -n "$tmp" ] || tmp=/tmp
part=$(mktemp "$tmp/timeline.XXXXXX") || exit 1
trap 'rm -f "$part"' EXIT
from=$off; [ "$off" -gt 0 ] || from=$((size > 1048576 ? size - 1048576 : 0))
tail -c +$((from + 1)) "$f" | head -c $((size - from)) > "$part"
if [ "$(tail -c 1 "$part" | wc -l)" -eq 0 ]; then
  if [ "$from" -gt 0 ] && [ "$(wc -l < "$part")" -eq 0 ]; then
    size=$((size - $(head -c "$size" "$f" | tail -n 1 | wc -c)))
  else
    size=$((size - $(tail -n 1 "$part" | wc -c)))
  fi
fi
echo "$size"
[ "$size" -gt "$off" ] || exit 0
if command -v rg >/dev/null 2>&1; then
  pick() { rg -F --no-config -e '"turnOrigin":"human"' -e '"type":"queued_command"' -e '"subtype":"turn_duration"' -e '"role":"assistant","content":[{"type":"text"' -e '"name":"AskUserQuestion"' -e '"toolUseResult":{"questions"' -e '"subtype":"away_summary"' -e '"type":"ai-title"' "$@"; }
  keep() { rg --no-config '^\{"(parentUuid|type":"ai-title)'; }
  named() { rg -o --no-config --no-filename --no-line-number 'screenshots/[^"\\ ]+\.(png|jpe?g|webp|gif)' "$1"; }
else
  pick() { LC_ALL=C grep -F -e '"turnOrigin":"human"' -e '"type":"queued_command"' -e '"subtype":"turn_duration"' -e '"role":"assistant","content":[{"type":"text"' -e '"name":"AskUserQuestion"' -e '"toolUseResult":{"questions"' -e '"subtype":"away_summary"' -e '"type":"ai-title"' "$@"; }
  keep() { LC_ALL=C grep -E '^\{"(parentUuid|type":"ai-title)'; }
  named() { LC_ALL=C grep -oE 'screenshots/[^"\\ ]+\.(png|jpe?g|webp|gif)' "$1"; }
fi
src=$f
[ "$off" -gt 0 ] && src=$part
pick "$src" | keep \
  | sed -E 's/"data":"[^"]{255,}"/"data":""/g' \
  | awk '/^\{"type":"ai-title"/ { t = $0; next } { print } END { if (t != "") print t }' \
  | tail -n 3000
echo "--shots--"
named "$src" | sort -u | tail -n 500
exit 0
`;

/** The project and GitHub remote of a folder. Arg: the folder. Prints git's common directory, then origin's URL. */
export const GIT = String.raw`
cd "$1" 2>/dev/null || exit 0
git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || echo
git remote get-url origin 2>/dev/null || echo
`;

/** A folder's files, one `<modified seconds>\t<name>` a line, on macOS or Linux. Arg: the folder. */
export const LIST = String.raw`
cd "$1" 2>/dev/null || exit 0
set -- *
[ -e "$1" ] || exit 0
stat -f '%m%t%N' -- "$@" 2>/dev/null || stat -c "$(printf '%%Y\t%%n')" -- "$@"
`;

/**
 * Copies shots where Herdr can draw them, with a thumbnail of each (`t-<name>`, 480 px on its longer side where macOS's
 * sips can make one, else the copy again), and prints each one's `file` description, which has its pixel size. Args:
 * the cache folder, then pairs of the shot's path and its name in the cache. Copies a month old go first.
 */
export const CACHE = String.raw`
dest=$1; shift
mkdir -p "$dest" || exit 1
find "$dest" -type f -mtime +30 -exec rm -f {} + 2>/dev/null
while [ $# -ge 2 ]; do
  src=$1; name=$2; shift 2
  [ -f "$dest/$name" ] || cp "$src" "$dest/$name" || continue
  if [ ! -f "$dest/t-$name" ]; then
    sips -Z 480 "$dest/$name" --out "$dest/t-$name" >/dev/null 2>&1 || cp "$dest/$name" "$dest/t-$name"
  fi
  printf '%s\t%s\n' "$name" "$(file -b "$dest/$name" | head -n 1)"
done
`;

/**
 * The lines a task's details read its evidence from (evidence.js): tool calls, commands' results, tools' failures, and
 * the reports of agents work was handed to. Args: the transcript's path, then pairs of ISO times, the stretches the task was worked in
 * (UTC, as the transcript writes them; source.js stretches each one's end so a result that comes late is caught).
 * Reports are kept from any time: one comes back whenever the agent finishes. A line over 256 KB (a whole file written)
 * is left out.
 */
export const DETAIL = String.raw`
f=$1; shift
if [ ! -f "$f" ]; then echo "No transcript at $f" >&2; exit 3; fi
if command -v rg >/dev/null 2>&1; then
  pick() { rg -F --no-config -e '"type":"tool_use"' -e '"toolUseResult":{"stdout"' -e '"is_error":true' -e '<agent_report' "$1"; }
  keep() { rg --no-config '^\{"parentUuid'; }
else
  pick() { LC_ALL=C grep -F -e '"type":"tool_use"' -e '"toolUseResult":{"stdout"' -e '"is_error":true' -e '<agent_report' "$1"; }
  keep() { LC_ALL=C grep -E '^\{"parentUuid'; }
fi
pick "$f" | keep | sed -E 's/"data":"[^"]{255,}"/"data":""/g' | awk -v spans="$*" '
  BEGIN { n = split(spans, w, " ") }
  length($0) > 262144 { next }
  /<agent_report/ { print; next }
  {
    if (!match($0, /"timestamp":"[^"]*"/)) next
    at = substr($0, RSTART + 13, RLENGTH - 14)
    for (i = 1; i < n; i += 2) if (at >= w[i] && at < w[i + 1]) { print; next }
  }'
exit 0
`;

/**
 * The commits among some words that may be hashes. Args: the repository's folder, then the words. Prints
 * `<short hash>\t<commit time in seconds>\t<commits before it>\t<subject>` for each that names a commit, nothing
 * outside a repository. The count orders commits made in the same second, as a script makes them.
 */
export const COMMITS = String.raw`
cd "$1" 2>/dev/null || exit 0
shift
[ $# -gt 0 ] || exit 0
set -- $(for h in "$@"; do printf '%s^{commit}\n' "$h"; done | git cat-file --batch-check='%(objectname)' 2>/dev/null | grep -E '^[0-9a-f]{40}$' | sort -u)
[ $# -gt 0 ] || exit 0
for c in "$@"; do
  git show -s --format="%h%x09%ct%x09$(git rev-list --count "$c")%x09%s" "$c" 2>/dev/null
done
exit 0
`;
