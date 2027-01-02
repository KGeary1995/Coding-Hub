# Troubleshooting

Symptoms, causes and fixes for Trace, both when it runs on someone's computer and when you develop it. Each entry names the code involved, so you can check the current behaviour before relying on this page.

User-facing basics (CLI not found, Codex exits at once, Tailscale) are in the [README](../README.md#troubleshooting).

## Running Trace

### Trace stops responding for a moment

**Symptom:** for one to three seconds the window, every terminal and the phone stop answering, then carry on.

**Cause up to 1.22.0:** work done on the main process, tied to events rather than a timer (the [audit of 17 November 2026](audit-2026-11-17.md#the-1-to-3-second-freezes) measured it). The largest was memory sync with Google Drive: Drive answers each file in about half a millisecond, and a project's first comparison after a start read every note on both sides (1 to 2 s for 300 to 800 notes), every channel start listed the project's Drive folder, and notes were copied one at a time. After every start, today's usage also re-read weeks of CLI logs in passes of up to about 100 ms, and every Git call, channel start and plan-limits check could run `reg.exe` synchronously on Windows.

**Now:** Drive sync runs in the background (`DriveMirror.syncLater`, `electron/services/hub/drive.ts`) and remembers the notes it compared (`memory/.drive-compared.json`); today's usage is read in the background and keeps its progress in `day-usage.json`; the registry PATH is read in the background. See [architecture.md](architecture.md#shared-memory).

**Check:** a freeze now leaves a record, in the `stalls` list of `~/.coding-hub/host-health.json` (`HostHealth.stall`, `electron/services/storage/host-health.ts`). It is kept apart from the lifecycle events, so channel starts cannot push it out, and holds the last 200 entries. Each entry has `time`, `side` (`main`, `window` or `gpu`), `kind`, `ms` and `job`:

- **The main process** (`side: "main"`, `kind: "main-stall"`): Node's event-loop delay sampler (`monitorEventLoopDelay`, read once a second by `MainStalls`) records any stall of 250 ms or more. `job` names the labelled job (`timed()`) that took at least half of it, with its time, or `after <job>` for the last labelled job before it. Versions after 1.116.0 add `worked N ms`: at most how much processor time the main thread had in the second or so around the stall. Close to the stall's length, the job was busy; far below it, Trace was waiting (for a disk, or for memory the computer had to swap in), and the job named may only be where it waited. The labels are a window call's IPC channel and action (`hub drive-sync`, `workbench usage-today`), `session-<event>` (a channel's output or exit), `launch-prepare`, `tailscale-check`, `usage-alerts`, `hub-tick` (the synchronous part of the hub's 30-second tick: sync between computers through the Drive folder, `HubService.tick`) and `telemetry-poll` (a channel's 750 ms usage read, `TelemetryService`). `timed()` measures only the synchronous part of what it wraps (for an IPC call, up to the handler's first `await`). Background work that runs in pieces, such as the Drive memory sync or today's usage read (`DayUsage`), has no label of its own. A stall in unlabelled work shows as `after <job>`, and that job may not be the cause. A stall over a minute is a computer that slept and is not recorded. A shorter sleep can still be recorded as one: macOS does not tell apps about its brief background wakes, so when a long stall comes at an idle hour, compare its time with `pmset -g log` before looking for a cause.
- **The window** (`side: "window"`): `src/runtime/window-health.ts` reports long tasks of 250 ms or more (`long-task`, with the task's name), timers late by a second or more while the window is visible that no long task explains (`stall`), and a terminal's lost graphics context (`context-lost`; `context-restored` is accepted but nothing sends it yet). The window is untrusted, so the host takes at most 10 of its reports a minute, and only a kind, a length and a short label. The host also records Chromium's own `unresponsive` and `responsive` events for the window (no length; Chromium sends them only after several seconds), and they are not limited.

Note the time of a freeze, then look for an entry within a few seconds of it:

```powershell
(Get-Content "$HOME\.coding-hub\host-health.json" | ConvertFrom-Json).stalls | Select-Object -Last 20
```

A stall with no channel starting or ending around it, or many in a row, is worth reporting with those entries. **Settings → Running application → Application stability & crash diagnostics** shows the same record, and the **System health** page lists today's freezes with whether memory was short then. A freeze with no entry at all, on either side, points outside Trace's processes: the GPU process (its deaths are recorded as `side: "gpu"`), the display driver, or the computer itself.

### The phone keeps reconnecting

**Symptom:** the phone shows its last screen, dimmed, with **Reconnecting to …** or that the computer can't be reached, often a few minutes after an agent finished.

**Cause:** usually the computer is asleep. A Mac may sleep a minute after its last agent stops, also when plugged in, and then answers nobody.

**Now:** Trace holds off idle sleep while the computer is plugged in and something is paired with it: **Settings → Starting and quitting → Keep this computer awake while it is plugged in** (`electron/services/awake.ts`). It does not on battery or with a laptop's lid closed.

**Check on a Mac:** `pmset -g assertions` lists Trace under `NoIdleSleepAssertion` while it holds, and `pmset -g log | grep "Entering Sleep"` says when the computer slept and why. If it was awake, `tailscale ping <phone>` shows whether the phone answers, how fast, and whether through a relay (`via DERP`), which is slower.

### The phone cannot reach Trace at all, and the computer is on

**Symptom:** the phone app does not load or stays on Reconnecting, while Trace runs and phone access is on. After 1.121.2 the main screen says **Your phone can’t reach this computer**, with the reason.

**Cause, seen 2026-12-27 on the owner's Mac:** Tailscale there was signed in to another account (another network). Tailscale keeps what it publishes per account, so Trace's address was gone, the phone was not on that network, and `tailscale serve` waited until Trace's 15-second limit (`start-service-serve-failed` in `host-health.json`).

**Fix:** switch back to the account the phone uses, in Tailscale's menu. Its published address comes back with it. If the notice then says that Tailscale no longer passes Trace's address on, set up HTTPS again in Settings → Phone and computers.

**Check:** `tailscale switch --list` (the account with the star), and `tailscale serve status`, which should name `127.0.0.1:47821`. Trace tells after three checks in a row, about three minutes (`electron/services/remote/phone-reach.ts`), and records `phone-unreachable` with the reason. It knows the right network from `remote-tailnet.json`: where a paired device last connected from, or, until one has, where the address first worked. Without that file (just updated) it says only that the address is not passed on.

### The phone app takes 10 seconds or more to open

**Symptom:** the app opens blank or on **Reconnecting…** for a while each time, then says that a computer can't be reached and that the phone is connected straight to another one. Opening a channel waits again.

**Cause:** the installed app belongs to the computer it was added from, and that computer is off. Up to 1.100.0 it was waited for each time: up to 3 seconds for the app, then 6 for each connection. Its alerts come only from that computer too, and so do new versions of the app: an app whose computer stays off keeps the old wait.

**Fix:** add the app from the computer that is usually on: **Settings → Phone and computers → Phone access → Pair a phone** there, open the address on the phone, add it to the Home Screen, turn on alerts in it, and remove the old one. On the computer, turn on **Can start and stop agents** for the new pairing (it is off for each new one).

### "Trace could not start"

Something failed while Trace was starting (`app.whenReady` in `electron/main.ts`), before it could open its window. Trace records `host-start-failed` in `~/.coding-hub/host-health.json` and quits, instead of running on with no window. Open it again; if it keeps happening, the events just before `host-start-failed` in that file show how far it got.

### Today's usage is missing the last few replies after a power cut

`telemetry/usage.db` runs in WAL mode with `PRAGMA synchronous=NORMAL` (`TelemetryService`, `electron/services/hub/telemetry.ts`), so a power cut can lose its last few records. Nothing needs doing: the next start reads them again from the CLIs' own logs.

### Trace closes by itself when a channel is stopped (Windows, up to 1.83.0)

Trace ended at once, with no crash report in `~/.coding-hub/crash-dumps`, nothing in Windows' Application log, and no
`host-stop` or `cli-exited` in `host-health.json` before the next `host-start`. Up to 1.83.0 a stop ran
`taskkill /PID <pid> /T /F`, which builds the tree from parent IDs alone. A process keeps its parent's ID after the
parent ends, and Windows gives a freed ID to a later program: after an update Trace's parent is the installer, long
gone, and a channel's program given that ID made `taskkill /T` take Trace for its child. This is the likely cause, not
a proven one (it was not reproduced on demand). From 1.83.1 Trace lists the processes itself and counts a child only
when it started no earlier than its parent, never itself or what it descends from (`electron/services/cli/windows-tree.ts`;
also for stopped checks and commands), and each stop is noted first as `cli-stopping` in `host-health.json`
(**Settings → Running application → Application stability & crash diagnostics**). If Trace still ends by itself, a
`cli-stopping` with no `cli-exited` after it says it was mid-stop; report those entries.

Trace restarted and you did not expect it: `host-health.json` also has `update-downloaded` (a version, and whether a linked computer asked for it or a check found it) and `update-installing` (what started the install: "Restart and install here", "asked by linked computer <name>", or "on quit", which a window close with closing to the tray off, the tray's Quit and a Windows shutdown or sign-out all are). An install with none of these before the `host-stop` was not started by Trace's updater.

### Restart and install says the update waits for something

**Symptom:** "The update waits for CH2 · Fix login and a bot's run. Stop each one or let it finish, then try again."

**Cause:** what it names would be cut off by the restart and not come back. Up to 1.132.0 Trace said only "Stop all running or starting channels", even when no channel held it: an automatic check after a turn (`npm test`, say) did, on Jan 1, 2027. Such a check no longer holds an update.

**Fix:** stop what it names, or wait for it. A terminal channel holds an update only when the background runner does not keep it (**Settings → General**, or a copy run from source); a chat only with **Start channels again when Trace opens** off; a Round Table always. Asked for from another computer or a phone, the answer has only the kinds and how many: look at Trace there for the names.

**If an automatic check did not run again after a restart:** it runs about 30 seconds after Trace opens (after its window is first opened, when an update installed on quit started Trace out of sight), and not when the files are as they were at the last check, **Check the project after each agent turn** is off, or Trace ended without quitting. `due-checks-failed` in `host-health.json` means the list could not be written.

### `~/.coding-hub/crash-dumps` fills up

Crash dumps stay on this computer and are never uploaded. From this version Trace removes those older than 14 days at each start (`pruneCrashDumps`, `electron/services/storage/host-health.ts`), and programs started in channels no longer inherit Trace's crash handler (`CHROME_CRASHPAD_PIPE_NAME` is removed from their environment), so an Electron or Chromium program run there no longer leaves its dumps here. Dumps from before that may belong to such programs, or to the GPU crash smoke test, and can be deleted.

### Notes do not sync: "does not have the key", or `.trace-encrypted.json` cannot be read

The notes on Google Drive are encrypted, and this computer stops both ways rather than put plain notes beside them. Get the key on the Memory page, from a linked computer (someone there must press **Give the key** within 2 minutes) or with the recovery code. If the page says that `.trace-encrypted.json` cannot be read, that file in `AI-Coding-Hub-Memory` was damaged or changed; local notes are not affected. On a computer that has the key, delete the file: its next sync writes it again. Do not delete it to go back to plain notes, which it does not do: turn encryption off on each computer.

"some encrypted notes could not be opened" names files that were changed, moved from another project, or encrypted with a key this computer does not have. Trace leaves them as they are.

### Drive memory sync reports a conflict, or a project says it exceeds its note limit

A Drive note whose content differs from the copy here (same id) is reported as a conflict and neither copy is overwritten; the project's other notes keep syncing (`DriveMirror.run`). Review it with **Settings → Memory and rules → Open shared memory notes → Check for sync conflicts**.

Notes whose copies differ only in bytes (another program rewrote their line endings, say) are compared once and remembered in `~/.coding-hub/memory/.drive-compared.json`. Deleting that file is safe: Trace compares those notes once more.

A project that says it exceeds its note limit (another computer's notes arrived while it was nearly full) is repaired by saving one new note: the oldest handoffs move to the project's `archive/` folder. Open items and decisions are never moved.

### Today's total (Today at the sidebar's foot) looks wrong

Trace reads Claude Code's and Codex's own logs for the last 60 days and keeps how far it read each one in `~/.coding-hub/day-usage.json` (`DayUsage`, `electron/services/hub/day-usage.ts`). If a CLI rewrote or removed its logs, the saved positions can be off. Quit Trace, delete `day-usage.json`, and start it again: the next start reads the 60 days again, in the background, so the total fills in over the first minute or so. Agents that a Claude Code workflow starts are counted too, and can appear up to 5 seconds after they start.

### A computer is listed but not linked

Every link needs a code (from 2026-12-06). Make one in **Settings → Phone and computers** (**Show link code**) on the computer to be reached, and enter it next to that computer's name on the other within five minutes. A computer you remove stays out until it is linked with a new code. An older Trace that tried to link itself without a code is refused and told the same.

### A channel's memory tools fail with "coding-hub-memory: Connection closed"

**Cause:** the project's own `.mcp.json` (or `.codex/config.toml`) has a `coding-hub-memory` entry whose `command` or script path no longer exists. This happened to installs made before the 1.11 rename, because the Windows app moved from `…\Programs\AI Coding Hub\AI Coding Hub.exe` to `…\Programs\AI Coding Hub\Trace\Trace.exe`.

**Fix:** from 1.11.2, starting a channel in that folder rewrites the entry to the current install and shows a notice (`AutoMemory.configured()` in `electron/services/hub/auto-memory.ts`). On older versions, either delete the entry, so automatic memory injects a working server, or correct both paths by hand. Restart the CLI afterwards, because MCP servers connect only at launch.

### A channel's Trace tools are missing after an update

**Symptom:** after Trace restarted to install an update on Windows, a channel has no shared memory and no channel tools: Claude Code lists `coding-hub-memory` and `trace-channels` as failed ("Connection closed"), for the whole session. Other channels are fine.

**Cause (up to 1.76.0):** a CLI starts its MCP servers once, when it starts, and does not try again. The channel's launch named the two server scripts inside the install folder (`…\Programs\AI Coding Hub\Trace\resources\app\dist-electron\electron\services\hub\memory-server.js` and `channel-server.js`), and Windows' installer removes that folder and writes it again while it updates. A channel that started in that time found no script. It happened on 2026-12-15: Trace quit to install at 7:32:40, a Trace started again from the old folder at 7:32:55 (it is not recorded what started it; the installer ended it without a shutdown) and took up the three chats the runner had kept. One had passed the journal's 32 MB cap, so it was stopped and started again in the runner at 7:32:57 ([background-runner.md, section 10](background-runner.md)); the installer wrote the new files at 7:33:18. That chat kept running through the update with both servers dead. The other two were not affected: their servers were already running.

**Fix:** stop the channel and start it again (it comes back on its conversation). After 1.76.0 a launch on Windows with the background runner on names Trace's own copies of the two scripts in the runner's kit (`~/.coding-hub/runner/kits/kit-…/servers/<name>/…`, `ensureServers` in `electron/services/runner/kit.ts`), which an update does not touch, so a channel started while an update installs gets its tools. A channel started by a Trace from before that still names the install folder.

**Check:** the script a channel's memory server was started with is the first of `args` in `~/.coding-hub/auto-memory/<run id>.mcp.json` (Claude Code; the channel tools' is in `~/.coding-hub/channel-tools/<run id>.mcp.json`), or in the CLI's command line (Codex: `mcp_servers.coding-hub-memory.args=…`), or in Trace's plugin for agy (`~/.gemini/config/plugins/trace/mcp_config.json`; it names the install folder up to 1.121.1). A running server shows as a `Trace Runner.exe` process whose parent is the CLI.

**Still named in the install folder** (so still open to this, and to the installer stopping `Trace.exe` run as Node): a `coding-hub-memory` entry a project installed itself (`.mcp.json`, `.codex/config.toml`), which CLIs started outside Trace read; every launch with the background runner off; and a Mac, where both the program and the scripts are inside Trace.app (an update swaps the app in one step; not tried).

### `read_memory` returns `[]` even though notes exist

**Cause:** the memory server was started with a different project key from the one Trace uses for the folder. Notes live in `~/.coding-hub/memory/<key>/`. Automatic memory uses `projectMemoryKey(cwd)`, which is `<repo-name>-<hash of the origin URL>` for Git clones and `<folder-name>-<hash of the path>` otherwise. A manual install before 1.11.2 used whatever the memory panel's key field said, and its default was `coding-hub`.

**Check:** compare the last argument of the `coding-hub-memory` entry with the key shown in **Shared memory** ("Automatic memory key for this project"), and list `~/.coding-hub/memory/`.

**Fix:** from 1.11.2, Trace warns about the mismatch at launch. Remove the entry, or reinstall it from the memory panel, which now uses the automatic key. To move notes between keys, copy the JSON file into the other key's folder and change its `"project"` field to match. `MemoryService.list` drops notes whose `project` doesn't match their folder.

### `write_handoff` fails with "Verify the project key, field lengths, and local file permissions"

**Cause:** before 1.11.5 the memory server answered every failed call with this one message, including calls it rejected for bad arguments. The usual one is a missing `author`: `write_handoff` needs `title`, `content` and `author` (`"claude"` or `"codex"`). A session that saw the message went looking for a permissions problem in `~/.coding-hub/memory`, while reads kept working.

**Fix:** from 1.11.5 the server says what was wrong ("Handoff rejected: author must be "claude" or "codex"", "Handoff rejected: title: Too small…"); the generic message is only for unexpected failures such as a disk error (`failure()` in `electron/services/hub/memory-server.ts`). On older versions, check the call's arguments before the folder.

### A memory note you deleted comes back

Sync is additive (`electron/services/hub/drive.ts`, and device sync). A note that still exists in the Drive mirror or on another computer is copied back. Remove it everywhere, or leave it.

### Session output looks unsaved (0-byte or stale logs in Explorer)

**Cause:** on Windows, folder listings (Explorer, `Get-ChildItem`, `dir`) can show the size and modified time from when a file was opened, while Trace still has it open. Run logs stay open for the whole run (`WorkspaceStorage.beginRun`, `electron/services/storage/workspace-storage.ts`).

**Check:** open the file and read its real length, or compare it with `runs.recordedBytes` in `~/.coding-hub/storage.db`:

```powershell
$fs = [IO.File]::Open("$HOME\.coding-hub\logs\<run-id>.log", 'Open', 'Read', 'ReadWrite'); $fs.Length; $fs.Close()
```

A real failure shows the notice "Session output could not be saved. Live terminal output remains available." Logs are capped at 5 MiB per run (`maxLogBytes`), and `runs.logTruncated` is set when the cap is hit.

### A Claude channel stays on Needs you ("needs approval") after you answered

**Before 1.11.3:** Needs you (then shown as HOLD) was set by Claude Code's `Notification` hook (`permission_prompt`) and cleared only by a keystroke typed after the alert arrived (`clearAttention` in `src/state/workspace-store.ts`). If you answered before the alert reached Trace, it stayed. Typing any key in that channel clears it.

**From 1.11.3:** Claude launches also send `PostToolUse` and `Stop` hooks to `<hook url>/resolved` (`claudeAttentionSettings` in `electron/services/cli/attention.ts`), so Needs you clears when the tool finishes or the turn ends.

### `ctx` shows "—" on Claude channels

Before 1.11.3, Trace recorded no context for Claude, because Claude Code's transcript has no window size. From 1.11.3 the tile shows the tokens in context, for example `ctx 241K`, with no percentage. Codex reports its window, so Codex tiles show a percentage and can enter the limit state. Don't add a guessed Claude window: default-model sessions have been seen above 240K tokens, so a 200K guess would put tiles into the limit state for no reason.

### Channels did not come back after Trace opened again, or a runner keeps running

With **Keep channels running after Trace quits** on (1.36.0), terminal channels run in Trace's background runner. If they did not come back, `~/.coding-hub/runner/runner.log` says when the runner started (with its process ID) and any fault it had. A channel that ended while Trace was closed comes back stopped, as after any quit. The runner shows in Task Manager as **Trace Runner** (on Windows), and its programs run under it. Ending it ends every channel it holds; it also ends by itself a minute after its last channel stops with Trace closed. If Trace cannot start the runner, channels run inside Trace instead, as before 1.36.0, and stop when it quits.

### A CLI's text repeats, or leaves wide blank gaps, in a Windows terminal

Two causes; the first is handled after 1.53.3:
- **xterm did not know it was talking to ConPTY.** Without xterm's `windowsPty` option, rows added when a terminal grows stay empty instead of bringing lines back from scrollback, and on Windows builds before 21376 xterm and ConPTY both rewrap lines on a resize. `src/runtime/terminals.ts` now passes `windowsPty` (`terminal-theme.ts`, `windowsPty()`), with the Windows build read by the preload (`window.codingHub.windowsBuild`; `desktop-smoke.cjs` checks it). With `CODING_HUB_CONPTY_DLL=1` the ConPTY is node-pty's newer one whatever the build, so on Windows 10 xterm's reflow stays off when it could be on: harmless.
- **Each resize makes the CLI redraw**, and Claude Code cannot erase lines that have already scrolled up, so a redraw cut short by the next resize can leave a copy behind. Not changed: holding back the size sent to the CLI until it settled (tried for 1.54.0) moved resizes into the middle of the CLI's output, where Windows Server 2022's ConPTY split lines apart (the Windows smoke caught it), and delaying the terminal's own fit made two tiles in a small window push each other back and forth.

What can still do it: a reply area taller than the terminal, which Claude Code reprints whole when it changes (its own behaviour, in any terminal), and notices still in a tile's flow (errors, task strip, pasted images), which shrink the terminal when they appear. The approval banner is drawn over the terminal and does not.

### Windows terminals: trying the ConPTY that ships with node-pty (experimental)

`CODING_HUB_CONPTY_DLL=1` makes Windows terminal channels use the ConPTY node-pty ships (`conpty.dll` and `OpenConsole.exe`, version 1.23) instead of the one built into Windows, in case it handles input or emoji widths better. It is untested and off by default: an earlier quick try hung. To try it, quit Trace with **Stop all channels and quit** (a runner already running keeps the setting it started with), set the variable for your user (`setx CODING_HUB_CONPTY_DLL 1`, then sign out and in, or start Trace from a terminal where it is set), and open Trace. Check that a channel starts, takes typing and Ctrl+C, resizes, and ends both by itself and with **Stop**. A channel that never shows as ended after its program exits is the hang to report. To undo, `setx CODING_HUB_CONPTY_DLL ""` (any value but `1` is off), sign out and in, and stop all channels and quit again. How it differs: [docs/background-runner.md](background-runner.md), section 4.

### A channel shows Failed with "The terminal process could not start"

The message names the cause. From source, run `npm run rebuild:native`, because node-pty must match Electron's ABI. Also check that the CLI starts in a normal terminal.

### "Trace could not update the part of it that controls apps running as administrator"

**Symptom:** after an update, a banner says the older administrator helper keeps running, followed by "Windows could not set up the administrator screen service (…)". Up to 1.56.0 the brackets held only "code 1".

**Cause:** when an update ships a different `trace-input.exe`, Trace sets it up again as administrator (`settleHelper`, `registerTaskScript` in `electron/services/remote/screen-share.ts`). Windows returns only the exit code of a program started with RunAs, so the script's own error was lost. Now `notedScript` writes it, with the run's id, to `last-error.txt` in `C:\Program Files\Trace Input` (only administrators can write there), and `adminError` puts it in the banner. The helper is also waited for until it has exited before it is replaced (`STOP_HELPER`). Seen once on 2026-12-03 (1.53.3 → 1.54.0); the same script then ran without error, so that failure's cause is not known.

**Fix:** the old helper still works. To set up the new one, turn **Also control apps running as administrator** off and on under **Settings → Other computers**, and choose Yes when Windows asks.

## Developing

### Symbolic-link tests are skipped on Windows (or fail with `EPERM: operation not permitted, symlink …`)

Some tests create symbolic links, for example in `pty-manager.test.ts` (worktree detection), `hub.test.ts` (rejecting links) and `rules.test.ts`. Windows allows that only with **Developer Mode** on, or from an elevated shell. Those tests first check whether a link can be made (`canSymlink`, `electron/services/hub/symlink.fixture.ts`) and are skipped where it cannot, so on a standard Windows account `npm test` reports them as skipped and has no `EPERM` failures. They run in CI, both on Linux and on the elevated Windows runner. An `EPERM … symlink` failure now means a new test creates a link without that check: guard it the same way.

### A test times out, or fails with `EBUSY … rmdir` in a temp folder

Heavy tests are close to their limits on slow machines and Windows runners. Examples: the 5,000-note memory limit test in `hub.test.ts`, the workbench verification test, the coaching folder-limit test and the `flow-git-push` step of `scripts/productivity-smoke.cjs`. `EBUSY` follows a timeout, because Windows can't delete a folder that a still-running child process uses. The smoke scripts now remove their folder through `removeFolder` (`scripts/lib/cleanup.cjs`), which retries for about 5 s and then only warns ("Could not remove the test folder …"), so the error printed is the test's own; delete a folder it names by hand.

**Check:** rerun the single file (`npx vitest run <file>`). If it passes alone, or a CI rerun of the failed job passes, it's timing. If it keeps failing, investigate.

### The Windows desktop smoke never ends, and its job has no log

Three times on December 26 and 27, 2026 GitHub's Windows machine stopped answering during `scripts/desktop-smoke.cjs`: the smoke's own 8-minute limit never came, a cancel was ignored, and the log, which stays on that machine until its job ends, was lost. The cause is not known. The candidate therefore runs that smoke through `scripts/watched-smoke.cjs`, which posts the last action and the free memory to the commit every 20 seconds. That needs `statuses: write` for the Windows job; the token is given to that step only, and neither the test nor the app it starts gets it. On December 28 those statuses showed one such run whole: the smoke had failed at 93 seconds, switched off its own time limit and then waited in `app.close()` until the job's 12 minutes were up, so its error was never printed. The desktop smoke now prints its error first, and it and the remote smoke stop a Trace that does not close within 30 seconds (`closeOrStop`, `scripts/lib/quit.cjs`). Whether the three earlier ones were the same is not known.

**Check:** `gh api repos/KGeary1995/Coding-Hub/commits/<sha>/statuses --jq '.[]|"\(.created_at) \(.description)"'`, newest first. The first line is where it stopped. Then cancel by force (`gh api -X POST repos/KGeary1995/Coding-Hub/actions/runs/<id>/force-cancel`) and rerun the failed job once.

### Release's publish job fails: "No successful Windows release candidate run on what <sha> holds"

Publish checks that **Windows release candidate** passed on exactly the files being released (`release.yml`, step "Check the Windows release candidate passed on these contents"; `scripts/candidate-passed.cjs`), because Release itself never starts the Windows installer. A run by hand on the release's branch counts while the merge commit holds the same files; one a pull request started does not, nor does one from before anything else was merged. Start it on main (`gh workflow run windows-release.yml --ref main`), wait for it to pass on that commit, then rerun only the failed job: `gh run rerun <release run id> --failed`. If main has moved on since the tag, the candidate must be run on the tagged commit itself, for example from a branch that points at it.

**1.100.0 failed this way although the candidate had passed:** the Node on GitHub's own machine (24.24.0, image 20261214.36) crashed (exit code 139) each time it read the run list as it arrived from `gh api`, 12 times of 12, and a crash reads as "nothing passed". The three jobs that ask now set up Node 22.21.0 first, as the others do. 1.100.0 was never published; 1.100.1 has everything in it.

### GitHub Actions jobs fail in about 2 seconds with no logs

The run's annotations say why. "The job was not started because recent account payments have failed or your spending limit needs to be increased" is a billing problem on the account that owns the repository, not the code. Fix it under **Settings → Billing and plans**, then rerun.

```sh
gh api repos/<owner>/<repo>/check-runs/<check-run-id>/annotations --jq '.[].message'
```

### Testing the memory MCP server by hand

It is a newline-delimited JSON-RPC server on stdio (`electron/services/hub/memory-server.ts`). It takes the memory root and a project key as arguments, and runs with `ELECTRON_RUN_AS_NODE=1`:

```sh
D="$LOCALAPPDATA/Programs/AI Coding Hub/Trace"   # installed app; or use `npx electron` with dist-electron/... from source
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' \
              '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_memory","arguments":{"limit":5}}}' |
  ELECTRON_RUN_AS_NODE=1 "$D/Trace.exe" "$D/resources/app/dist-electron/electron/services/hub/memory-server.js" "$HOME/.coding-hub/memory" <key>
```

Pipe from Bash, not Windows PowerShell 5.1. PowerShell's redirected stdin adds a byte-order mark, and the server answers `Invalid JSON`. `npm run test:memory` runs the full smoke test.

### `gh` / `git push` say "Repository not found" for a private repository

The active `gh` account can't see the repository. With several accounts signed in, either `gh auth switch --user <owner>` or set `GH_TOKEN` for the one command. The Git credential helper `gh auth git-credential` respects it:

```powershell
$env:GH_TOKEN = (gh auth token --user <owner>); git push; Remove-Item Env:GH_TOKEN
```

### `git push` is refused: "refusing to allow an OAuth App to create or update workflow … without `workflow` scope"

A push that changes `.github/workflows/` needs a token with the `workflow` scope. `gh auth refresh` has **no `--user` flag**; it refreshes the active account. So switch to the right account, refresh, then switch back:

```sh
gh auth switch -h github.com --user <owner>
gh auth refresh -h github.com -s workflow    # browser sign-in: authorize as <owner>
gh auth switch -h github.com --user <your usual account>
gh auth status                                # <owner>'s scopes now include 'workflow'
```

The refresh waits for the browser, so run it in your own terminal. If that terminal says `gh` isn't recognized, it was opened before the GitHub CLI was installed: open a new one, or run `& "C:\Program Files\GitHub CLI\gh.exe" …`.

### `gh issue create --body "…"` or `git commit -m "…"` fails with "unknown argument" or "pathspec … did not match" in PowerShell

Windows PowerShell 5.1 splits arguments to native programs at embedded double quotes, even inside a here-string. Write the text to a file and use `gh … --body-file <file>` or `git commit -F <file>`.

### Claude Code rejects `--settings` JSON from a script

Passing JSON through a shell (`shell: true`, `cmd /c`) breaks the quoting ("Invalid JSON provided to --settings"). Pass an argument array without a shell, or write the JSON to a file and pass its path. Trace's own launch passes an argument array (`electron/main.ts`).
