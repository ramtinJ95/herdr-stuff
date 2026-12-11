# Timeline pane

What the agent in a tab has been doing (Claude Code, Pi or Antigravity), as a pane beside its terminal in the [Herdr app](https://herdr.dev): a card on top with what the session is about, where it stands and what comes next, and under it the session's turns and the screenshots the agent took, on a rail that shows when it was working and when it was waiting on you.

Built from [Jankees' thread](https://x.com/jankeesvw) about the plugin he runs with 20+ agents: "point your agent at this thread and let it build the plugin".

## What you get

- **The card.** The session's task as a title; a live line from Herdr with what the agent is doing now (working and for how long, the question it is waiting on you for, or idle since when); what happened last (a tick once it is done and the agent is not at work again), the next step, the session's tasks, the pull requests and issues it is about, and the links shared in it, each with the last time it came up. The agent's own CLI writes it with the login you already have, no API key: Claude Sonnet 5.5 through `claude -p` for Claude Code, GPT-6.1 Terra at medium thinking through `pi --print` for Pi, and Gemini 4 Neon at low effort through `agy --print` for Antigravity. It is written when you first look at a session, then every 3 prompts you send, and when the agent stops with prompts the tasks have not taken in and the card is 5 minutes old; only while the pane is in view. ↻ writes it again now; hover it for when it was written. Until the model has written one, the card shows the session's own title (Claude Code's and Pi's) and Claude Code's latest recap. Hover any icon on the card for what its line is.
- **Tasks.** What you asked for in the session, one task per feature, fix or question, with the follow-up prompts that tweak it filed under it: a tick when it is done, and the one you are on marked amber while the agent works on it. The card lists the latest few; "N more" shows the rest, and hovering a task shows its prompts. The pane keeps the list per session and the model only files your new prompts into it, so it does not reshuffle and keeps tasks from long ago. Prompts it has not filed yet show as one muted row on top.
- **Task details.** Click a task for its page, in place of the card and timeline: what you asked, in your words; what was done and the decisions taken on the way, each with the time it was taken, which the model writes once the task is finished (or when you ask); and the evidence, read from the transcript rather than from anyone's account of it. The evidence lists the tests and checks that ran with what their runners reported (a tick only for a summary that says it passed, such as `ℹ fail 0` or `check passed`), the work handed to other agents with the first line of their report, a file edited after the last check that passed, the task's screenshots, its commits, and the files edited; and says so when it finds no test or check among the task's commands, or no commit. Nothing on the page claims the work is verified. "Mark done" and "Mark open" correct the task's tick, which holds until the task gets prompts again.
- **The timeline.** Newest at the top: your prompts, the agent's last words in each turn (`+2` says it said two more things; click a row for all of it), and the questions it asked you, in red. The rail is yellow while the agent worked and red while it waited on you; an idle stretch longer than 10 minutes folds into a zigzag with its length beside it.
- **Screenshots.** The session's shots stand in the timeline where they were taken, with their notes. Click one to see it large; ← → steps through the session's others. A session's shots are the files in the project's shots folder its transcript names, or, when it names none, those taken since it started: agents in the same repository share the folder, so the whole of it would show them each other's. **Shots** lists them in a grid, and its **All** shows the project's every shot.
- **Compare.** Two shots in a dialog, the older left of a slider and the newer right of it. Drag the slider or use ← →; `b` flips between all of one and all of the other, `s` (or ⇆) swaps them.

## Install

You need the Herdr app, the agent's CLI logged in on this computer (`claude -p`, `pi --print` or `agy --print` works in your shell), and [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) for long sessions: without it the pane falls back to grep, which takes about 20 seconds to read a 500 MB transcript the first time.

1. Clone the repository and link the mod into the app:

   ```sh
   git clone https://github.com/ramtinJ95/herdr-stuff.git
   ln -s "$PWD/herdr-stuff/mods/timeline" ~/.config/herdr-app/mods/timeline
   ```

2. Add its key to the `global` section of `~/.config/herdr-app/keys.json`, keeping any key you already use:

   ```json
   "ctrl-f i": "mod.open:timeline"
   ```

3. Have your agent save its screenshots where the pane finds them. Add this to your `~/.claude/CLAUDE.md`:

   ```md
   When you take a screenshot, save it to ~/screenshots/<repo>/ as <YYYY-MM-DD-HHMM>-<what-it-shows>.png,
   and beside it a .md file of the same name: a short title on the first line, then a sentence or two on what it shows.
   ```

   `<repo>` is the repository's folder name, the same from any of its worktrees. A shot without the time in its name is placed at the file's modified time; without a note it is titled by its name.

A `git pull` updates the mod. The app does not hot-reload a linked mod, so close the pane and open it again after one.

## Use it

In a tab with a Claude Code, Pi or Antigravity agent, press **Ctrl-f i** (or pick **Agent timeline** in the command palette). The pane opens to the right and follows the agent: in a tab with several, the one whose pane you focus. **Ctrl-f i** again closes it from any pane of the tab, and `q` from inside. Herdr has no command that toggles a pane, so the key opens the mod as an invisible popup that opens or closes the pane and goes at once.

| Key | Does |
| --- | --- |
| 1, 2 | Timeline, Shots |
| r | Have the model write the card again now |
| Shift-R | Sort the session's prompts into tasks again from scratch |
| c | Compare the shot picked in Shots with the newest other, or the two newest listed |
| Esc | Close a task's details; clear the picked shot |
| ←, → | In a task's details: the task before or after |
| -, = | Smaller or larger text |
| q | Close the pane |

In **Shots**, click a shot to look at it, or shift-click two to compare them. In the dialog, `b` and `s` work on a comparison, and Esc or `q` closes it.

## How it works

- **Which agent.** Herdr says which app each agent is (`claude-code`, `pi`, `antigravity`); `harness.js` holds what differs between them: where the transcript is, which of its lines to keep and how to read them, and the CLI that writes the card. Other agents are not followed.
- **Which session.** Pi and Antigravity name their transcript in the terminal's labels (`pi.session_file`, `antigravity.transcript_path`), and the pane reads the label every 15 seconds. For Claude Code, the pane asks herdr-core for the pid of the program in the agent's terminal and reads `~/.claude/sessions/<pid>.json`, which Claude Code keeps for each running session and which names its session id. It asks again every 15 seconds, so a new session in the same terminal is followed. A terminal labelled `claude.session_id` (the shepherdr plugin sets it) is used when there is no such file; without either, the folder's newest transcript.
- **Reading the transcript.** Transcripts are on the machine the agent runs on (Claude Code's in `~/.claude/projects/<folder>/<session>.jsonl`, Pi's in `~/.pi/agent/sessions/`, Antigravity's in `~/.gemini/antigravity-cli/brain/<conversation>/`), and run to hundreds of MB, almost all tool output. The pane never reads one whole: on that machine, ripgrep keeps only the lines the timeline needs (prompts, the agent's words, questions and answers, turn ends, recaps, the title), and after the first read only the bytes written since. A 525 MB transcript reads in under a fifth of a second the first time and in milliseconds after.
- **When it runs.** Only while the pane is in view: every 2.5 seconds it reads what the transcript gained, every 15 it asks where the transcript is, every 6 it lists the shots. Hidden in another tab or behind a minimized window, it does nothing.
- **The card's call.** The agent's CLI on this computer, run in `~/.config/herdr-app/.timeline/card`, with the latest 32,000 characters of the conversation, the links in it, the latest 20 tasks and the prompts not filed yet. `claude -p --model claude-sonnet-5-5` and `pi --print --model openai-codex/gpt-6.1-terra --thinking medium` run with no settings, extensions, hooks, plugins, MCP servers or tools of yours and save no session, so they never show up as one of your conversations or run your hooks. `agy --print --model gemini-4-neon-low --effort low` has no switch for either: each card shows up in `agy conversations list`, and it loads what your Antigravity loads. Pi has no option for a JSON reply, so the shape is asked for in the prompt and read from the text. The models are pinned in `harness.js`, so a new release does not change the card unasked. Terra is 6.1, the newest Pi knows. The model answers with the card and with which task each new prompt belongs to; the pane checks that (a task needs a prompt behind it, a prompt goes to one task) and keeps the list. The first card for a session that has gone on a while files its newest 60 prompts. Each card and task list is kept per session in the mod's storage. A failed call is shown under the card and not tried again for 5 minutes unless you press ↻.
- **A task's details.** A task is worked on from each of its prompts to the next prompt you sent, whichever task that was; work in that time is the task's, and a report from another agent counts for the task that handed the work over, whenever it comes back. On the agent's machine, ripgrep keeps the transcript's tool calls, command results and agent reports, and awk keeps those of the task's time (a line over 256 KB, a whole file written, is left out). Commits are the hashes the task's commands named, in what they ran or printed, that git knows in the agent's folder and that were made in the task's time, so a script that commits quietly but prints its hashes still counts. The model writes the account from the task's prompts, the evidence in a line each, and the latest 24,000 characters of what the agent said in the task's time; a decision is kept only when it names one of those turns. The account is kept per task (by its first prompt, so a list sorted again from scratch does not mix them up); once the task has other prompts or its tick changed, the page says so and writes it again when you open it with the task settled, or when you press Write again, which reads the evidence again first.
- **Shots.** Herdr draws images only from inside its own folder, so each shot is copied to `~/.config/herdr-app/.timeline/shots/` once (again if the file changes), with a small thumbnail for the timeline and the grid made by macOS's `sips` (elsewhere the copy stands in for it); copies over a month old are removed. Which shots are the session's comes from the same ripgrep pass over the transcript: the screenshot paths in it.

## Leaves out

- Screenshots are read on this computer only. For an agent on another machine the timeline and card work, and the Shots view says the shots are out of reach.
- Pull request and issue chips do not ask GitHub whether they are open or merged: pull requests are purple and issues green. They link to GitHub when the URL was in the conversation or the folder's `origin` is on GitHub.
- Claude Code, Pi and Antigravity only. Codex and other agents keep their transcripts elsewhere, in other shapes.
- Messages from other agents and from Herdr (a task handed to a worker, `<hc>` notes) are not your prompts, so a worker's timeline has the worker's turns and no prompts or tasks.
- Pi's questions in code mode and Antigravity's session title are not read. Antigravity writes a command's result in the step after the call, or for one that runs in the background, in a later system message naming its task; a background command that was cancelled has no result, so its check shows as ran.
- A task's details see only what ran in the agent's own session: work an agent it handed to did shows as that agent's report, not as checks and commits of its own. Work done after you sent the next prompt lands on that prompt's task.
- A session that has run for weeks shows its newest 120 rows; **Show older** adds more. The pane keeps the newest 4,000 events of a session in memory.

## Develop

`npm test` from the repository runs the tests of the parts that do not need Herdr: the transcript (`transcript.js`), the rail (`timeline.js`), shots and notes (`shots.js`), the card's prompt and reply (`card.js`), the harnesses' transcripts, evidence and replies (`harness.js`), the task list (`tasks.js`), a task's evidence (`evidence.js`) and account (`details.js`), and the shell scripts (`scripts.js`). `scripts.js` holds the shell the pane runs on the agent's machine; `source.js` runs it, and `draw.js`, `compare.js` and `main.js` are the pane.
