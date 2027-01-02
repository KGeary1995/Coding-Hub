# Cloud sessions

Sessions that run on the agent maker's computers and go on with this computer off, listed in the sidebar under their project with a small cloud. From 1.121.0. For what a person does, see [reference.md](reference.md#cloud-sessions-11210); this page is for changing the code.

The owner chose this version (A, "in the sidebar, under their project") on 2026-12-27 from [the mock-up](design/proposals-cloud-sessions-2026-12/index.html). Cloud *terminals* (Engine settings → Cloud terminal) stay as they were: [reference.md](reference.md#cloud-terminals-1910-preview).

## What each agent can do

Trace has no cloud address, key or API client of its own. Everything goes through the agent's own CLI and sign-in, so what differs between the agents is what their CLIs offer:

| | Claude Code (2.1.358) | Codex (0.172.0) | Gemini (`agy` 1.6.4) |
|---|---|---|---|
| Shown as | a conversation | a task and its changes | a terminal channel, with a cloud on its line |
| Model and effort at the start | yes | no: the environment's | yes |
| Access at the start | Plan only, Allow edits, Auto | no: the environment's | Plan only, Allow edits |
| Model and effort later | yes | no | in its terminal |
| Access later | only on claude.ai (the button opens it) | no | in its terminal |
| Another message | yes | no: on chatgpt.com, or a new task | in its terminal |
| Bringing the work here | **Continue on this Mac/PC**: a chat with the whole conversation, in a copy of the project | **Apply**: its changes go into the project folder | no: its files are its remote project's |
| Tried for real | yes, 2026-12-27 | **no**: against a stand-in and the CLI's help and source only. It needs an environment set up on chatgpt.com | flags read from the CLI's help; started against a stand-in only |

There is no Ask and no Full access in the cloud. With **Allow edits** (`acceptEdits`) a Claude Code session ran a command too, without asking. What a session waiting for an approval looks like has not been seen; a kind of event Trace does not know is shown as a note.

## How it works

| Part | Where |
|---|---|
| Types and links (plain, since the phone's code reaches them) | `shared/cloud-sessions.ts` |
| Request validation (zod, host only) | `shared/cloud-requests.ts` |
| Starting, reading, sending, applying | `electron/services/cloud/service.ts` (`CloudSessionService`), `workbench` requests that start with `cloud-` |
| Reading Claude Code's events | `electron/services/cloud/events.ts` |
| What the window does, and when it reads again | `src/runtime/cloud-sessions.ts` |
| State, and the last choices on this computer | `src/state/cloud-store.ts` (`trace-cloud-choice` in local storage) |
| Screens | `src/components/cloud/CloudView.tsx`, `src/components/shell/CloudRow.tsx`, the **In the cloud** choice in `src/components/workspace/NewChannel.tsx`, `src/styles/cloud.css` |

**Claude Code**
- **Start:** `claude [--model] [--effort] --permission-mode plan|acceptEdits|auto --cloud=<task>`. It works only in a terminal, so Trace gives it one nobody sees and takes the ID from "Created cloud session". The task is an argument, which other programs on the computer can see. A question, as whether the folder is trusted, is never answered by Trace: the start ends and says where to answer it. It is read without spaces, as Claude Code 2.1.358 draws them by moving the cursor: up to 1.129.3 Trace missed it for that and waited two minutes. Any other question (as whether it may use Chrome) ends the start too, and is named.
- **Message:** `claude -p --cloud <id> --output-format json`, the text on standard input. It does not wait for a reply. Another model or effort is the message `/model <id>` or `/effort <level>`; it counts only once the session has answered that very command (`changes` in `events.ts`), and is shown as asked for until then.
- **Reading:** there is no command for it. Claude Code brings a tool of its own, `mcp__claude-code-remote__list_events`, which it does not document. Trace asks a small model (`haiku`, low effort) to call it once, takes only the real tool result for that exact session and place, and ends the run there. A result the model writes itself is refused, and no model goes on to read what the session said. If the tool or its form changes, reading fails with a message and nothing is guessed.
- **Its events** (`readEvents` and `joinItems` in `events.ts`; the forms below seen 2027-01-01):
  - **Results name no call.** They go to the open calls in order, over several pages too. Calls made side by side are answered as each is done, so there the order is a guess: Trace marks them (`together`) and says under them that results may be swapped. The tool gives no ID to match them by. A call still open when its turn ends or is stopped gets none (`ended`, shown as "no result"), so that a later result does not go to it. That holds wherever a page ends, read on or read back with **Show earlier messages**: the first turn's end of what was read is kept on the item before it (`last`, or `turn` where that cannot say it), or with the session when it came before any item (`closed`), and the results of a page read without knowing the calls before it are given out again in their order up to there. A session last read by 1.131.0 or before has no such mark for a turn that was stopped or failed, or that ended after a message: a call from before it can then take a later result.
  - **`, start only`** ends the first line of a long event, of which the tool gives only the start. Trace says under it that the rest is on claude.ai. Labeled `tool output or message to Claude`, it is taken as the result of the first open call, or as a message when none is open (`unsure`: an earlier page read later may still hold its call).
  - **Messages the person did not write:** a `<task-notification>` is shown as a note with its summary, and `[Request interrupted by user]` (also `… for tool use]`) as "The turn was stopped."; the session then counts as stopped until something follows.
  - **The task may be missing:** a conversation read back to its start once did not hold it. Trace then puts the one it wrote down at the start in front (`withTask`, and `task` until the start is read). A session added by its link has none.
- **Going on here:** `--teleport <id>` in a new chat. Claude Code refuses a folder with changed tracked files, so the chat gets a fresh copy (worktree; never one a failed start left with the rules in it, `bare` in `new-channel.ts`), and the shared rules are applied as soon as Claude Code has answered (`LaunchRules.late`) rather than before the start. If they cannot be applied then, the chat still runs and its next start says why. The cloud session is left as it is.

**Codex:** `codex cloud exec --env <environment> -` (the task on standard input), `list --json`, `status`, `diff` and `apply`. It gives no conversation, so nothing of a task goes through `events.ts`. `diff` fails also for a task without changes, and says "No diff available"; any other failure is shown, keeps the changes read before, and leaves the task to be read again.

**Gemini:** `agy --remote-agent` with `--model`, `--effort`, `--mode plan|accept-edits` and `--prompt-interactive=<task>`, through the cloud terminal's path and its confirmation (`electron/services/cli/cloud-terminal.ts`). A remote agent sees the files of its remote project, not this folder's.

**Before a start** the person agrees in a system window, for all three agents (`confirmCloudStart` in `main.ts`, from 1.125.0; Cloud terminal's is the same one): the renderer alone can send nothing to the cloud.

**When a session is read.** Nothing streams: each look is a read (`src/runtime/cloud-sessions.ts`). It is read when it is opened, if the last read is more than a minute old (`cloudStale`), on **Check now**, and by itself while it works or a change of model or effort is not yet answered:

- **On the screen** (`watchCloud`, started by its view; Claude Code and Codex alike, while Gemini's is a live terminal): 15 seconds after the last read, message or change ended, so at most 240 times an hour (a read of Claude Code took 4 to 9 seconds on 2027-01-01, which makes it 150 to 190). Not while the window is hidden or minimized or the computer is locked, which the host tells (`onWindowShown`); back again, it is read at once if the last read is older than that. A window wholly covered by others may still count as shown. After two failed reads in a row it stops with the error shown, until **Check now**, a message or change, or opening it again. A session whose turn ended while something it started may still run in the background goes on by itself once that is done (`mayGoOn`). Some sessions list a notice of it (`told`), others only the turn that comes then (both seen on 2027-01-01). So the whole session is walked, with a list of what still runs. The result of a call names its ID ("Command running in background with ID: b1", or an agent's `agentId`), and a notice carries the same one (`task`): it ends that one. Calls made side by side may hold each other's results, so a group of them counts once for each answer that says so, and for what was asked to run there beyond those answers; one asked for whose result was not given always counts (`startsOf`). A notice without an ID ends the oldest, and one with an ID not listed the oldest that has none. A turn that came by itself (`last` marks where a turn ended) with no notice ends the oldest that was started before it. Which one it really was is not said: when a newer one is done first and no notice is listed, the newer one is still waited for. Only what was started since the person's last message is waited for. While any of that is listed, it is read on for an hour after its last word: every 45 seconds first, then less and less often, up to 5 minutes apart. There is no other end: a session that stays at work, as one waiting for an approval may, is read for as long as it is on the screen.
- **Not on the screen** (`follow`): after something was asked of it, 8 and 45 seconds later, then after 2, 5 and 10 more minutes, and only until it has answered and waits for nothing in the background. After a start of Trace, up to three that were still working are followed this way.

One hands over to the other, so a session is never read by both: opening it ends `follow`, and leaving it while it works goes on with `follow` from its 45 seconds. Each read of a Claude Code session uses a little of the plan, and Usage does not count it. Codex's reads use no model. What a person asks for while a read is under way waits for it (`act`). New entries scroll the thread only for someone at its end, and a screen reader is told only of a read asked for with **Check now**.

## What is kept

`cloud-sessions.json` in Trace's data folder holds up to 40 sessions with what was read of them (400 entries each, 3.5 MB in all; the oldest part goes first and stays on claude.ai). It is readable by anyone who can read that folder, as saved conversations are. It is not in backups (a restore keeps this computer's, `MACHINE_FILES`), not synced, and not given to phones, linked computers or the connector. **Remove from Trace** takes a session off the list only: it stays with Claude or OpenAI.

A start, a message, a change of model or effort and Codex's Apply block an update's restart and a restore (`changing` in `longJobs`); a read does not. Quitting ends Trace's own CLI runs, never the sessions.

## Checks

- Unit: `electron/services/cloud/`, `src/runtime/cloud-sessions.test.ts`, `src/state/cloud-store.test.ts`, `src/components/cloud/`, `src/components/workspace/NewChannel.test.tsx`.
- `npm run test:cloud`: all three agents end to end against `scripts/fixtures/cloud-cli.cjs`, which answers as the real Claude Code did. `CLOUD_SMOKE_SHOTS=<folder>` keeps pictures. Gemini's part is left out on Windows.
- By hand after a Claude Code update, since the reading tool is undocumented: start a small session, press **Check now**, and change its effort.
