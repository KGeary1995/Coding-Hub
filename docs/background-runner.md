# Background runner: plan for review

Status: **reviewed by the owner** (2026-11-24); both questions answered (section 8). Steps 1 to 3 are built (1.36.0): terminal channels run in the runner and are taken up again when Trace opens. Step 4, chat channels, is built for Claude Code and Codex behind a preference (section 10). Step 6 is partly built.

**Goal:** channels keep running when Trace quits, crashes or updates, and Trace finds them again when it opens. 1.34.0
covers closing the window (Trace stays in the tray); this covers the rest.

**Model:** herdr-core's holder (`herdrdev/herdr-core`, `crates/herdr-core/src/holder.rs`, `holder_proto.rs`,
`platform/windows.rs`; Apache-2.0). herdr reached it after a Unix-only design that passed live terminals from one server to
the next, which does not work on Windows.

## 1. The split

**Runner (new):** a small Node process, started detached, that owns every terminal and nothing else. It:
- starts programs in a PTY (node-pty), with the environment, folder and arguments Trace prepared;
- always reads their output, so a program never stalls because Trace is gone or slow;
- keeps the last 1 MB of each terminal's output (the "tail");
- passes input, resizes and stops on;
- reports exits.

It has no agent logic, no settings, no usage counting and no phone server. This keeps it small enough that it rarely needs
to change, which matters because an update must not stop it.

**Trace (as now, minus the PTYs):** everything else stays in the Electron main process:
- preparing launches (flags, hooks, memory, channel tools);
- usage, Done, alerts, the phone, linked computers, plugins and Round Tables.

`PtyManager` keeps its interface, but its terminal runs talk to the runner instead of node-pty directly. Chat channels
(Claude and Codex in structured mode, over pipes) move too, as pipe runs, so they also survive. They carry the same tail.

## 2. Wire protocol

**Channel:**
- Windows: a named pipe `\\.\pipe\trace-runner-<user>`, open only to the user and SYSTEM (DACL `D:P(A;;GA;;;SY)(A;;GA;;;OW)`), with 64 KB buffers (herdr found the default 512 bytes serialises busy output).
- Mac and Linux: a Unix socket in Trace's storage folder, mode 0600.
- A secret in a file only the user can read is checked on HELLO.

**Frames** (herdr's shape): a fixed header (kind, terminal id, length) and a payload. Control messages carry JSON; output
and input carry raw bytes.

| Message | From | Meaning |
|---|---|---|
| HELLO | Trace | protocol version and secret; the newest HELLO takes over (an older connection is closed) |
| SPAWN | Trace | id, program, args, env, folder, size, PTY or pipe |
| INPUT / RESIZE / SIGNAL | Trace | to one terminal (SIGNAL: interrupt, stop) |
| TAIL | Trace → runner → Trace | ask for a terminal's tail; the answer is the bytes |
| LIST | Trace → runner → Trace | the terminals running, with their sizes and spawn ids |
| OUTPUT | runner | bytes from a terminal |
| EXITED | runner | exit code |
| DRAIN | Trace | take no new terminals; exit once the last one ends (used when updating) |

**Back-pressure:** the runner queues at most 8 MB per terminal for Trace (herdr's figure). Beyond that it keeps reading
the program, into the tail only, and tells Trace it skipped output, so Trace rebuilds that screen from the tail. From
1.59.2 Trace holds that terminal's output from the skip until the tail comes: what arrived before the tail is in it and
is dropped, and what arrived after it (in the same chunk too) is drawn after the redraw, not wiped by it. Phones and
linked tiles keep getting the latest screen from Trace's mirrors, as now.

## 3. Lifecycle

- **Trace opens:** it connects to the runner, or starts one if none answers.
  - Windows: the runner is launched with `DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB`, so it outlives Trace and its job. This needs a check (below) that Electron does not put Trace in a kill-on-close job; herdr falls back to starting through WMI when it does.
  - Mac and Linux: the runner is spawned detached, in its own session.
  - **Where it runs from (found in the step 1 spike, 2026-11-24):** never from the install folder. Trace's Windows installer (electron-builder's NSIS `allowOnlyOneInstallerInstance.nsh`) stops every process whose path starts with the install folder, with `taskkill /IM Trace.exe` as its fallback, and an update cannot replace a file a running process holds. So Trace copies a runner kit into its storage folder (`~/.coding-hub/runner/<protocol version>/`): Electron's executable renamed `Trace Runner.exe`, with `ffmpeg.dll`, `icudtl.dat`, `snapshot_blob.bin` and `v8_context_snapshot.bin`, plus the runner script and node-pty. The spike ran node-pty from exactly that kit with `ELECTRON_RUN_AS_NODE=1`. It takes about 265 MB on disk, copied once per protocol version, and adds nothing to the download (bundling Node instead would add about 93 MB). A kit no runner uses is deleted on the next start.
  - **A Mac (decided 2026-12-08, from the owner's Mac):** the kit is in the same place (`~/.coding-hub/runner/kits/kit-…`: the runner's scripts and node-pty with its `spawn-helper`), but the program is Trace.app's own (`Trace.app/Contents/MacOS/Trace`, with `ELECTRON_RUN_AS_NODE`; `ensureKit`), not a copy. A runner on that Mac ran from 30 Nov, with parent pid 1, through many quits of Trace and through an update that replaced Trace.app on 7 Dec (the app is now 1.63.0): macOS keeps running the old executable after the bundle is replaced or deleted, and nothing in the update stops it. So a Mac's update keeps the runner's channels, as Windows' does (`runnerOutlivesUpdate` in `kit.ts`, `keptThroughUpdate` in `main.ts`). The one exception: Trace's own program, or the runner's, inside App Translocation (`/private/var/folders/…/AppTranslocation/…`, a quarantined app macOS runs from a temporary read-only copy, as when Trace.app is opened from Downloads without being moved to Applications). The runner says its program in its welcome (`program`); an earlier runner that does not is read with `ps -o command= -p <pid>` (`commandLine` in `background.ts`). Then an update still stops the kept channels, and asks first, as before. Shipped in 1.64.0.
  - **No separate Mac runner is planned (dropped 2026-12-08, with 1.64.0).** The earlier plan, a runner program outside Trace.app (as Windows copies `Trace Runner.exe` out of the install folder), was for updates. Windows needs its copy because the installer stops every process in the install folder and cannot replace a file a running process holds; neither happens on a Mac, where the runner kept running Trace.app's old program through an update (above). A copy would only add a second program to keep in step with each Electron version. Only App Translocation is left, and moving Trace.app to Applications ends it.
  - **After a Mac update, the runner is still the old program** (old Electron and Node), its scripts and node-pty from its own kit. The new Trace says hello on protocol 1 and takes over; what the old runner can do is in its welcome (`pipes`, `notes`, `routines`), read the same way as on Windows. A runner started after the old one has left runs the new program and kit. MCP servers a kept agent already started keep running on the old program; one started afterwards (on a Mac `serverProgram` and `serverScripts` are null, so Trace.app's own program and scripts) runs the new one.
- **Trace reattaches:** LIST, then TAIL for each terminal. The tail is replayed into each tile's xterm and into the mirrors, as herdr-core's `adopt` does. The saved workspace matches each terminal to its channel by the spawn id Trace gave it (its runId).
- **Trace quits:** the runner keeps going. Quit Trace and stop channels (the tray menu) stops them first, as now. A plain quit leaves them running; this choice goes to the owner (question 1).
- **Trace crashes:** the runner notices the connection drop and keeps running. Trace reattaches when it is opened again.
- **Generations** (from 1.99.0). A runner outlives updates, and protocol 1 never changed, so a Trace went on giving new channels to the runner an earlier Trace had started, without what the runner had learned since, until the computer restarted. The owner's Mac showed it on Dec 24, 2026: 1.98.0's checkpoints were installed, but the runner was from Dec 23, so two long chats still passed the cap and were stopped by the update. `RUNNER_GENERATION` (`protocol.ts`) is now part of the runner's address (`v1.2.sock`, `trace-runner-v1.2-…`; the first generation keeps `v1.sock`). `BackgroundRunner` starts and fills only its own generation. The one before (`earlier`) is asked for the channels it kept and never given a new one or a routine; it leaves a minute after Trace quits once its last channel has ended. **Raise it whenever the runner's own files gain something channels need.** A Trace older than 1.99.0 opened afterwards does not see channels a later generation keeps.
- **Updating:** the new Trace sends HELLO; if the protocol version matches it simply takes over. If not, it sends DRAIN to the old runner and starts a new one for new channels. Running channels stay on the old runner until they end, so an update no longer waits for every channel to stop. (As built: nothing sends DRAIN to an older runner yet, since there is only protocol 1; see step 6 in section 7.)
- **The computer restarts:** nothing survives a restart. 1.32.0's "start channels again" brings agents back on their conversations, as now.

## 4. Windows details that come with it (the rest of herdr item 4)

Status (1.47.0): the first two are done; the third is a switch, off by default and untested.

- **Stopping a channel: job objects.** Each program goes in its own job object (`native/trace-jobs.c`, through `electron/services/runner/jobs.ts`). Stop still ends the process tree first (`taskkill /T /F`, `stop-process.ts`), then ends the job (`TerminateJobObject`), then closes the pseudoconsole, so a child that left the tree (started detached, or whose parent ended) ends too. Jobs are not kill-on-close, so a fault in the helper never stops every channel; without the helper (a source run without C++ build tools) Stop is the tree stop alone, as before.
  - **In the runner** (1.36.0): `runner-main.ts` adds each terminal when it starts and ends its job when Trace's `stop` arrives (after Trace's own tree stop).
  - **In Trace itself** (1.47.0): the channels Trace runs itself (chat channels always, and terminals with the runner off or when it could not start) used to rely on the tree stop alone. `main.ts` now gives `PtyManager` a `Jobs` of its own (`jobs`), started on Windows the first time a channel starts, from `dist-electron/native/trace-jobs.exe` in the app (asar is off, so it is a real file). Each run started there is added when it starts; Stop ends its job between the tree and the pseudoconsole (`StopDependencies.endJob`), and the job is let go of when the run ends, or after Stop for a run being stopped, so the exit Windows reports during Stop cannot let go of it before it is ended. Runs the runner holds are left to the runner's jobs. Unit tests: `jobs.test.ts` (the helper's protocol, with a stand-in under Node), `stop-process.test.ts` and `pty-manager.test.ts` (the order: tree, job, pseudoconsole, let go).
  - **Not checked on a Windows PC yet:** the helper in the installed app's own folder for Trace's runs (the runner's copy runs from its kit, checked by `npm run test:runner` on Windows). What a program starts after its `add` is answered is in its job; what it started before then is not, as in the runner. The installer's update stops this helper with the rest of the install folder, which is harmless: Trace is quitting then, and its jobs do not end their programs when the helper does.
- **MCP servers run from the kit (1.53.3).** A channel's shared memory (`memory-server.js`) and channel tools (`channel-server.js`) are started by the CLI once, when it starts, as Electron run as Node. Up to 1.53.2 that was `Trace.exe` in the install folder, which the installer stops when it updates, so an agent the runner kept running through an update lost both servers (Claude Code showed them as failed) until its session was ended and resumed. On Windows they now run with the kit's `Trace Runner.exe` (`BackgroundRunner.serverProgram()`: the answering runner's kit, else this Trace's, copied once; `serverProgram()` in `main.ts`), still reading their scripts from the install folder, which Node has finished reading by the time an update replaces them. Checked by hand on Windows 2026-12-02: the memory server answers `initialize` and `tools/list` started that way. Not checked yet: a real update with such a channel open. A kit a server still runs from is not removed (`removeOldKits` cannot rename it). With the runner off, or on a Mac (whose update stops nothing), Trace's own program is used as before.
  - **Their scripts are in the kit too (after 1.76.0).** Reading the scripts from the install folder was the gap: the installer removes that folder and writes it again, and a CLI that starts its servers in that time finds no script, shows both servers as failed ("Connection closed") and does not try again. Seen 2026-12-15 on the owner's PC: Trace quit to install at 7:32:40; a Trace started again from the old folder at 7:32:55 (`host-start` in `host-health.json`, with no `host-stop` after: the installer ended it; what started it is not recorded) and took up the runner's three chats; one had passed the journal's cap (section 10), so it was stopped and started again in the runner at 7:32:57; the new files were written at 7:33:18. That chat ran on through the update with neither server; the other two kept theirs, already running. So on Windows a launch now names this Trace's own copies of the two scripts, inside the kit of the program that runs them (`BackgroundRunner.serverScripts()`, `serverScript()` in `main.ts`; `ensureServers` in `kit.ts`):
    - **Where:** `<kit>/servers/<name>/app/…/hub/memory-server.js` and `channel-server.js`, with every file they load: found by following the built scripts' `require` calls (`serverFiles`), plus the packages those name, whole (zod and @iarna/toml today), about 880 files and 6.5 MB. `<name>` is the size and time of each file, so each version of Trace has its own copy, and a channel always runs the servers of the Trace that started it, also when the runner (and so the kit) is from an earlier Trace. The kit's own name does not change: these are not part of `kitFiles`.
    - **When:** copied when the runner answers (`open`), else at the first launch; about a second, once for each version in each kit. A copy is finished by renaming it into place.
    - **How long it stays:** as long as its kit, which is kept while its runner answers and cannot be removed while a server runs from it. A kept channel whose CLI starts a server again later therefore finds the same script it started with.
    - **If it cannot be made** (a file missing in the app folder): the launch names the install folder's scripts, as before.
    - **Gemini too (after 1.121.1).** agy reads its two servers from Trace's plugin, one lasting file for every agy on the computer, so it cannot be named per launch: `geminiPrograms` in `main.ts` writes the kit's program and scripts there before each Gemini launch, and before old kits are removed `BackgroundRunner.onKits` points every plugin that names a kit (agy's own folder and each Gemini account's) at the ones in use (`repointGeminiPlugins`, `gemini-plugin.ts`). An agy started outside Trace therefore always finds a server that is there.
    - **Not covered:** a `coding-hub-memory` entry a project installed for CLIs started outside Trace (`HubService` `memory-install`); the plugins' `trace` helper (`writeTraceCli`), which only calls the open Trace, so it has nothing to do while an update installs; a CLI that Trace runs as a script with its own program because no Node is installed (`discovery.ts`), which the installer would stop (read from the code, not tried); launches with the runner off or held in herdr-core. A Mac is unchanged: the program is Trace.app's own, so the scripts are too.
    - **Checked:** `kit.test.ts` (the files taken; the copies still start with the app folder gone), `background.test.ts`, `auto-memory.test.ts`; `npm run test:memory` runs both servers' whole smoke tests a second time from a kit's copy outside the repository; `scripts/runner-desktop-smoke.cjs` checks on Windows that a real launch names only the kit's copies. Not checked: a real update of an installed Trace with a channel starting meanwhile. The rules blocks in `CLAUDE.md`/`AGENTS.md` are files the CLI read when it started, so a channel kept through an update keeps them.
- **Ctrl+C as the byte 0x03.** Trace already sends it so everywhere, and nothing turns it into a signal or a process stop: a key in the tile goes from xterm to `writeTerminal` to `pty.write` (in the runner, an INPUT frame to its `pty.write`); the tile's interrupt button, a linked computer's tile and the phone's **Ctrl C** key send `\x03` the same way, and the runner's own `interrupt` signal writes `\x03` too. ConPTY turns it into Ctrl+C for the console's programs. (With text selected, Ctrl+C in a Windows tile copies instead, on purpose: `terminals.ts`.) Chat channels have no console: their interrupt is a protocol message (`claude-stream.ts`).
  - **The inherited "ignore Ctrl+C" needs nothing of Trace's:** node-pty 1.1 calls `SetConsoleCtrlHandler(NULL, FALSE)` itself in the process that starts the terminal, in `startProcess`, before `connect` calls `CreateProcessW` (`node_modules/node-pty/src/win/conpty.cc`), and the setting is inherited by the program it starts. That covers both places terminals start: Trace's main process and the runner. The runner needs it: Node starts a detached process with `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP` (libuv; read from its source, not from this repository), and a new process group starts with Ctrl+C ignored. Checked on Windows 2026-11-24: 0x03 written to a program the detached runner started ended it with STATUS_CONTROL_C_EXIT. `native-pty.test.ts` fails if a node-pty update drops that call. Not checked by running: a terminal Trace starts itself with the runner off (the same node-pty call covers it).
  - Hence no flag in `trace-jobs.c` and no node-pty option: there is nothing to clear that node-pty does not already clear.
- **ConPTY from node-pty (`useConptyDll`).** node-pty 1.1 has the option (marked experimental in its typings) and ships Microsoft's ConPTY 1.23.251008001 for it in `prebuilds/win32-<arch>/conpty/` (`conpty.dll`, `OpenConsole.exe`); `conpty.node` loads `conpty\conpty.dll` from its own folder, so the packaged app (`verify-windows-package.cjs` checks both files) and the runner kit (which copies the whole prebuilds folder) have it. **`CODING_HUB_CONPTY_DLL=1`** turns it on for both places terminals start (`conptyOptions()` in `native-pty.ts`); off by default. A quick try before the runner hung, cause not found. What differs in node-pty with it on, from its source: the exit is reported only when OpenConsole closes the output pipe (it is released right after the program starts, so it should leave with the last program on the console; a program that leaves a child on the console may keep the channel from ending), and `kill()` closes the input, calls `ConptyClosePseudoConsole` and ends the program itself, without the console-list lookup `skipConsoleProcessLookup` replaces. Whether it fixes input or emoji width, and whether it hangs, is untested: try it on a Windows PC (docs/troubleshooting.md).

## 5. What changes for the person

- Closing, crashing or updating Trace no longer stops channels. Opening Trace again shows them as they were, with their screens.
- Updates install while channels run.
- The tray menu gets **Quit Trace and stop channels**, and Settings says how many channels the runner holds.

## 6. Risks, and how each is checked

- **Electron's job.** If the packaged app runs in a kill-on-close job, detaching fails. Checked first, with a spike before anything else is built. Development build: a detached child survived `taskkill /F` of Electron's main process (2026-11-24). Never stop Trace with a process-tree kill or by image name, because either one also takes down the runner.
- **The installer.** Stops anything running from the install folder; hence the runner kit above.
- **Two Traces against one runner** (a second install, or tests). The newest HELLO takes over. Tests use their own pipe name (from the storage folder).
- **Protocol drift.** A version in HELLO, and DRAIN for changes, so a mismatch never stops channels.
- **Security.** The pipe or socket is open only to the user, plus the secret. The runner never runs anything Trace did not SPAWN.
- **Tests.**
  - The PTY smoke and the desktop smoke run against the runner.
  - A new smoke kills Trace's main process mid-run, opens it again, and checks the channel kept running and its screen came back.
  - An update test: DRAIN, then a new runner beside the old.

## 7. Order of work

1. **Spike:** start a detached runner from the packaged app on Windows and Mac; check it survives quitting and killing Trace.
2. **Runner and protocol,** with unit tests (frames, tail ring, DRAIN). Built: `electron/services/runner/` (`protocol.ts`, `tail.ts`, `runner.ts`, the process `runner-main.ts`), `runner.test.ts`, and `npm run test:runner` with real processes. Beyond the table: `spawned` answers a spawn with the terminal number, `forget` drops an ended terminal from the list, and `error` names a failed spawn by its id. A Trace on another protocol may only `drain`. The runner leaves by itself after 60 s with nothing running and no Trace connected.
3. `PtyManager` on the runner for terminal channels; reattach on open; the kill-and-reopen smoke. Found while planning it (2026-11-24):
   - **Same interface.** PtyManager talks to node-pty through one `spawn` returning an `IPty`. A runner-backed `IPty` keeps PtyManager as it is.
   - **Pause and resume.** Its flow control pauses a CLI the window cannot keep up with (`pty.pause()`), so the protocol gains `pause` and `resume`. The runner resumes every terminal when Trace disconnects, so it never leaves a program paused with nobody to resume it.
   - **The channel's identity.** A spawn carries the channel's details (`meta`: its session, configuration and hook token), which the runner keeps without reading and gives back in `list`. Trace adopts a terminal when the reopened tile starts: the surviving terminals join 1.32.0's resume list, and `start` finds the one with that channel's id instead of launching.
   - **Hooks after a restart.** An adopted agent's hooks still post to the attention server address it was started with, but that server listens on a random port with tokens kept in memory (`attention.ts`). So it listens on the port it had last time when that port is free, and adopted runs get their tokens back from `meta`. The same goes for the channel tools server. If the port was taken, the screen check (1.35.3) still catches approvals, and the notice says hooks are off for those channels.
4. Chat channels on the runner (pipe runs). **Built for Claude Code and Codex chats, behind a preference: section 10.** The note of 2026-11-24 below still says why it is hard. A chat channel is more than its process: Trace holds its live protocol state in the main process (Claude's message stream, a Codex chat's app-server thread and handshake, Gemini seats' session, pending approvals, and a Round Table's orchestration). A Trace that opens again cannot rebuild that state from 1 MB of output. What a chat loses on quit today is only a turn in progress: 1.32.0 already starts chats again on their conversations. The options are to move each chat protocol's state into the runner, or to make the protocols resumable mid-turn. Either is much larger than steps 1 to 3.
5. Windows job objects and Ctrl+C (the native helper). **Built (1.36.0):**
   - `native/trace-jobs.c` is built by `scripts/build-jobs-helper.cjs` (part of `build:host` on Windows, with Visual Studio's C++ build tools) into `dist-electron/native/trace-jobs.exe`, which the kit copies.
   - The runner puts each program in a job when it starts. Stopping the channel ends the job after Trace's own process-tree stop, so a child that left the tree ends too.
   - Jobs are deliberately not set to kill on close, so a fault in the helper never stops every channel.
   - A source run without the build tools works without it. `build-windows.cjs` refuses to package without it.
   - Ctrl+C needed nothing: written as 0x03, it reached a program started by the detached runner (it exited with STATUS_CONTROL_C_EXIT, checked 2026-11-24), so no inherited "ignore Ctrl+C" reaches agents (node-pty clears it; section 4).
   - 1.47.0: the channels Trace runs itself get job objects too (section 4).
6. Updates with DRAIN; the tray's **Quit and stop**; Settings. **Partly built (1.36.0):**
   - On Windows, channels in the runner no longer hold an update back (`PtyManager.blocksUpdate`, which leaves out the channels the runner keeps). The update quits Trace, which lets go of them, and the new Trace takes them up.
   - A Mac update no longer waits either (decided 2026-12-08, section 3): the runner keeps running the program of the app the update replaced, and the updated Trace takes its channels up. Both ways a Mac installs:
     - Squirrel (a Developer ID copy): `UpdateService.quitting` installs on quit with channels kept, and **Restart and install** and another computer's **Update** no longer ask to stop them.
     - The install script (`mac-script-update.ts`, an ad-hoc copy updated from another computer): it waits for Trace's own process (its pid), no longer for every process named Trace, because the runner and agents' MCP servers run as Trace's program too and would hold it until it gave up. It never stops them: when the new version does not answer and the old one is put back, it stops only Trace's app processes (those not running a `.js` script).
     - Not with Trace or its runner in App Translocation (`runnerOutlivesUpdate`): then the update waits, or asks another computer first, as before.
     - What still holds an update is named (after 1.132.0): `PtyManager.updateBlockers` lists the channels, `services/updates/update-holds.ts` has the words. Claude Code, Codex and Gemini terminals the runner keeps never do; nor do chats while channels start again when Trace opens, in the runner or not. Only Claude Code and Codex chats and Gemini CLI bots' chats can be kept in the runner (section 10), so any other Gemini chat always stops and starts again.
   - The tray has **Stop all channels and quit** (which also stops the bot routines the runner holds: [bots.md](bots.md) section 4.4), and Settings has the switch.
   - Not built yet: DRAIN of a runner on an older protocol. There is only protocol 1 so far, and each protocol has its own address, so a later protocol must drain protocol 1's runner at its address.
   - Not tried: a real update of an installed Trace while channels run.

Each step is its own release.

## 8. Questions for the owner

1. **Quitting.** Answered 2026-11-24: Quit leaves channels running in the background until the owner stops them; Trace reattaches next time. Stopping is a channel's own Stop, or **Stop all channels** in the tray menu.
2. **The native helper.** Answered 2026-11-24: shipping a small compiled helper for Windows job objects is acceptable.

## 9. Trial: herdr-core itself instead of the runner (ended)

From 1.52.0 to 1.93.0 Trace could hold its terminal channels in herdr-core instead of its own runner, when started with `CODING_HUB_HERDR`. The owner ended the trial on 2026-12-23 and the code was removed; the variable now does nothing. The code is in the Git history (`electron/services/runner/herdr.ts`, pull request #165).

## 10. Chat channels in the runner (steps 5 and 6 of [plans/runner-chat-channels.md](plans/runner-chat-channels.md))

Status: **built for Claude Code and Codex chats, behind a preference that is off by default** (branch `feat-chat-runner`, not yet released), and since bots on Gemini CLI have a chat, for theirs. Other Gemini chats, custom agents' ACP chats, side chats and Round Tables are left out (below). This is option B of the plan: the runner stays byte-only, and Trace rebuilds the chat's protocol state by replaying the chat's journal into a new stream.

### Turning it on

**Settings → Starting and quitting → Keep chats running after Trace quits too** (`chatsInRunner` in `preferences.json`, off unless `true`). The setting:
- is shown only while **Keep channels running after Trace quits** is on, and needs that runner. With the runner off, chats run in Trace as before.
- applies to chats started after saving.

`PtyManager` reads it through `chatsHeld` (`main.ts`).

### Starting a chat in the runner

`PtyManager.start` sends a new Claude Code or Codex chat (not a side chat) to `HeldTerminals.spawnChat` (`BackgroundRunner.spawnChat`). It is a pipe run (1.47.0) with the same program, arguments and environment as a chat Trace starts itself.
- Only a runner whose welcome says `notes: true` takes one. Any other answer, or a failure, starts the chat in Trace as before.
- The run's `meta` gains `chat` (`HeldChat`): a random `seed`, and what the stream is built with (its permission level; for Codex, its thread options; for a Gemini CLI bot, its folder, model, conversation, instructions and the safe commands setting).
- The stream's ids come from the seed (`seededIds`, `chat/chat-tape.ts`): the seed's first 74 random bits and a count, still a UUID. A replay therefore makes the same request ids, message uuids and Codex steer ids, in the same order.

**No new protocol** (the owner's decision: protocol 1 stays). One frame kind is added, `note` (20, Trace → runner):
- The runner adds a note's bytes to the chat's journal, in order with what Trace writes, and never writes them to the program.
- Notes are opaque to the runner. The journal has a third direction for them (`'note'`, code 2), and each note is its own entry.
- A runner that has this says `notes: true` in its welcome (`RunnerClient.notes`).
- An older runner (one still running from an earlier Trace) never gets a chat. The next runner, started from the new kit once the old one has left, does.

### What Trace notes, and why

The runner's journal keeps what went in and out in the order the runner saw it, which is not always the order Trace saw it in. For example, a person sends a message just as a reply ends:
- Trace sent the message first, so for Trace the message joined the next reply.
- The runner read the reply's end from the program before the message reached it.

A stream's state depends on that order (Claude's `owed`/`waiting`, Codex's `turning`/`steered`), so a replay in the runner's order would build a different state. So Trace notes what it does:
- Everything Trace does to the stream goes through `ChatTape.wrap`, which notes it first: `start`, `send` (text and images), `answer`, `interrupt`, `compact`, `permissions`, `read-only`. Each note starts with `at` (6 bytes): how many bytes of the program's output the stream had been given then. The action follows as JSON.
- Output is given to the stream a line at a time (`ChatTape.push`). A note made while the stream read a line (a table answering an approval, say) therefore falls right after that line.
- **Timers:** Claude's wait for a held reply's end (`HELD_DONE_MS`) is set through the tape's timers (a new `timers` argument of `ClaudeStream`). When one goes off, a `timer` note (its number) is written first. Gemini's waits for a model or mode to be confirmed go the same way (`AcpOptions.timers`). Codex has no timers.
- **`back`:** does nothing to the stream. It says the person's own level while a routine's, a team's or Discord's turn holds the chat lower, and null once it is back, so that a Trace that takes the chat up in between can put it back (bots.md, section 7). An earlier Trace passes over it.
- **`table`:** a chat that sits at a Round Table (`table-open`, `table-seats`) is noted so.

### Taking it up again

When Trace opens again and the window starts the channel, `take()` finds the pipe run and asks for its journal (`RunnerClient.adoptChat`). From then on, the program's output is held (`RunnerPty.held`):
- What arrives before the journal is already in it, and is dropped.
- What arrives after waits for the replayed stream.

`PtyManager.adoptChat` then:
1. **Builds the stream** as it first was (the seed, level and options from `meta.chat`). Its writes are kept instead of sent, and only the run itself hears its events.
2. **Replays** (`ChatTape.replay`). For each note in order, it gives the stream the program's output up to that note's `at`, then does what the note says, as `chatRequest` did it (`PtyManager.redo`, with the run's `turnOpen` and Stop). A `timer` note fires that timer. Then it gives the stream the rest of the output.
3. **Checks** that what the stream wrote is exactly what the journal says Trace wrote. If not (a stream changed in a way a replay cannot follow, or a note was lost in a crash), the chat is not taken up.
4. **Timers** still waiting are set for real.
5. **Tells the window,** which has nothing of this conversation after a restart:
   - `started`
   - `history`, from the CLI's own transcript of the conversation the replay's `ready` named (`chatHistory`). It carries `working: true` when a reply is under way, and `chat-store.ts` keeps the chat working until that reply's `done`.
   - `ready` (the model), and a refused change of permissions
   - each approval or question still open, with its Needs you

   The last context window goes to telemetry (`onContextWindow`). Claude reported that value; Trace does not guess it.
6. **Goes live:** only now is the held output given to the stream (`Replayed.live`). `RunnerPty.onData` hands it over at once, so it comes after the run is registered and the window has `started`: an approval or a `done` in the same chunk as the journal is shown, not dropped as another run's.

A chat's title asked for (`title`, chat/topic.ts) is a note like the rest, and its answer only names the run again. The replay's own events reach nothing else: no window, Round Table, alert, hook, saved log or usage. A suggested reply in the journal (Claude's `prompt_suggestion`) is not shown again, and a replayed reply's end starts no Codex suggestion run. A taken-up Codex or Gemini chat asks for them again, on its own account, once Trace has found its CLI and environment as a start finds them (`PtyManager.keptShot`, not waited for: the runner keeps neither, and neither chat's launch adds a variable they need); a taken-up Claude chat shows Claude Code's live ones again.

### A turn in progress

The turn goes on in the program while Trace is closed, and the journal keeps what it writes. When Trace takes the chat up, the stream is where the program is, and the reply ends with its `done` when that comes, live.
- What the reply wrote while Trace was closed is in the transcript history; it is not streamed again. Text streamed into a message not yet finished shows only once that message is finished.
- An approval asked while Trace was closed is in the journal and comes back open. Nobody can answer it while Trace is closed (the phone server is Trace's), so the agent waits, as it would for a person.
- A kept chat that is taken up is not sent the restart's "go on" message: its reply never stopped. One that could not be taken up was stopped and started again (`RunningSession.restarted`), so, from 1.99.0, it is sent that message if it was in the middle of a reply when Trace quit (`resumeChannels`; a bot's chat, `BotChats.takeUp`). Up to 1.98.0 nothing asked it, and it waited until the person wrote. Its reply may have ended while Trace was closed; the message asks it to check what it had already done first.

### The journal's cap

The cap is 32 MB a chat (`JOURNAL_BYTES`; 384 MB for twelve chats), the owner's figure: 8 MB until 1.71.2, which a busy chat kept all day passed. It is counted as the `journal` frame carries it (each entry's 5-byte head too), so a full journal fits in one frame (`MAX_FRAME_BYTES`, 40 MB from 1.71.2; 16 MB before). Notes count too, and a message's images are in both its note and what Trace wrote, so images reach the cap sooner.

**Checkpoints** (after 1.97.0). Up to 1.97.0 the journal held everything since the chat's start, so any chat used for long passed the cap and was stopped and started again at each update or quit. Now, once a journal has grown by 4 MB (`CHECKPOINT_BYTES`), Trace's next quiet moment is a checkpoint:
- **When:** right after a whole line of output, with nothing under way: no turn, message waiting, approval, question, subagent, timer or unanswered request, no Round Table (nor one earlier in the chat), and no permissions a routine or Discord lowered (`ClaudeStream.save`, `CodexStream.save`, `AcpStream.save`, `shown` in `attachChat`).
- **What:** the stream's state as plain values, how many ids and timers were made, and what the window needs again (`ready`, a refused change of permissions, the context window, the commands). `CHECKPOINT_VERSION` is raised when a saved field changes its meaning; a checkpoint of another version is not taken up.
- **In the runner:** a frame of its own (`checkpoint`, 24), which starts with `at` as a note does. `Journal.checkpoint` drops everything before it and keeps the output after `at`, which Trace had not read yet. The runner reads nothing else of it. A journal that had passed the cap starts again there.
- **No new protocol:** a runner that has it says `checkpoints: true` in its welcome. A runner from an earlier Trace keeps the journal whole, as before, and its chats still meet the cap, until they end. From 1.99.0 new channels, and a chat stopped there and started again, go to this Trace's own runner (section 3, Generations).
- **Per engine:** Claude Code, Codex and Gemini CLI bots. Other Gemini chats are not kept in the runner, so they have no journal.

What can still pass the cap is a single stretch of more than about 28 MB with no quiet moment in it.

**After such a stretch** (after 1.101.0) the record starts again at the next quiet moment the runner accepts. It refuses a checkpoint of a dropped journal while it holds output Trace had not read when it made it, and it does not say so. Claude Code writes a line right after a reply's end, so the checkpoint made at that end was often refused; up to 1.101.0 Trace took it as accepted, waited for another 4 MB and met the same again, so the chat was stopped and started again at every update from then on. Now, once a journal has grown by more than 28 MB, Trace makes a checkpoint at every quiet line, and counts one as accepted only when no output has come for a second after it (`CHECKPOINT_SETTLES_MS`). Until then `ChatTape.lost` stays true. The fix is on Trace's side only, so it also works with a runner that is already running.

A journal that passes the cap is dropped and marked overflowed, because a replay needs all of it. Such a chat goes on running, but when Trace opens again it is not taken up. Instead Trace:
1. stops it (its process tree, as Stop does);
2. starts the channel again as after a quit, on its saved conversation;
3. says so in its thread;
4. asks it to go on, if it was in the middle of a reply when Trace quit (from 1.99.0).

The question before an update does not say **Keeps running** for such a chat (`ChatTape.lost`, `PtyManager.updateImpact`).

A reply under way at that point is cut off, as it is without the runner.

### Per engine

- **Claude Code: built.** Its request ids, message uuids and the ids it gives messages Claude sent none for come from the seed, and its one timer is noted. Checked:
  - by replaying in both orders (`chat-tape.test.ts`);
  - the real recorded fixtures still replay (`claude-replay.test.ts`);
  - with the fixture CLI and a stand-in runner (`pty-manager.test.ts`), and with the real runner (`npm run test:runner`).
- **Codex: built.** Its JSON-RPC ids count from 1, its thread and turn come back from its own answers, and a steered message's id comes from the seed. Its rebuilt `calls` callbacks are those of the replayed requests.
- **Gemini CLI (agy): a bot's chat only.** What had kept it out is settled:
  1. A taken-up chat shows its conversation from agy's own file (`geminiHistory`, without its tools' results).
  2. At Allow edits, `GeminiStream` answers some requests itself, by the safe commands setting. The setting as it was when the chat started is kept with the run, so a replay writes the same whatever it is now.
  3. Its 20-second waits for a model or mode to be confirmed use the tape's timers.
  4. Its instructions, which go in its messages, are kept with the run too (Claude Code's and Codex's are in the program's arguments there).

  Other Gemini chats are mostly Round Table seats, which are left out anyway: they start in Trace as before. An earlier Trace that finds a kept Gemini chat stops it and starts its conversation again.
- **Custom agents' ACP chats: left out.** Their `AcpAgent`, built by `customLaunch` from the definition, puts per-launch MCP servers with per-run secrets in `session/new`, so a stream built again writes different bytes. Keeping the agent in `meta` would keep those secrets in the runner, and its `allows` function cannot be kept at all. They start in Trace as before.

### Bots' chats

A bot's chat on the Bots page ([bots.md](bots.md), section 22) is a chat run the host starts for itself
(`HOST_OWNER`), not for a window. With the preference on, a Claude Code, Codex or Gemini CLI bot chat starts in the runner like any
chat and is kept through a quit. No window's saved workspace names it, so nothing would start it again by itself:
`BotChats.takeUp`, called as Trace starts, asks the runner what it kept (`kept()`) and starts each kept bot chat, which
takes it up through the same `take()` and `adoptChat` as a channel's. A kept bot chat is not sent the "go on" message;
one that was not kept and was cut off mid-reply in the person's own turn is (`bot-chats.json`, `quit.turns`). A kept
chat cut off in a routine's, a Team room request's or Discord's turn has that reply stopped as it is taken up, or, when
it had ended, its run is not made again (bots.md, sections 4.3 and 22.4). Its journal's cap, and what
happens when it cannot be taken up, are a chat's. A window that opens afterwards is given its conversation by
`PtyManager.replayChat`, as a reloaded window is. Unit-tested with a stand-in (`chats.test.ts`); **not tried with the
real runner**.

### Round Tables and side chats

- **Side chats** (`forkOf`) never start in the runner: they have no channel of their own.
- **Round Tables:** a table's orchestration (`RoundTables`, `ReviewChains`) lives in Trace and is not kept. A kept chat that sits at a table is noted (`table`).
  - **At a plain quit** it is stopped, not left running, so its table opens again from its saved table as before. `PtyManager.keeps` decides this, and `dispose`, `blocksUpdate`, `hasHeldSessions` and `heldCount` use it.
  - **After a crash** it is still running. When Trace opens again, the `table` note means it is not taken up: it is stopped and started again, with a line in its thread.

### Usage, counted once

- The replay sends nothing to telemetry or the saved log.
- **Claude:** `telemetry.adopt` follows a taken-up chat again (`onAdopted`, as for a kept Claude terminal), from where each transcript was read to (`progress` in `usage.db`). What it did while Trace was closed counts once.
- **Codex:** as for a kept Codex terminal, a taken-up Codex chat is not followed again: Codex keeps one running total that Trace has no baseline for. Its per-run usage stops where Trace closed. The day's total (`DayUsage`) reads the CLI's own logs and still counts it once.
- **Gemini CLI:** as Codex: its per-run usage stops where Trace closed, and the day's total counts it once.

### Checks

- **`electron/services/chat/chat-tape.test.ts`:**
  - ids;
  - a Claude chat taken up with its approval open;
  - the runner's order against Trace's (a message sent as a reply ended);
  - a timer that went off before the quit fires once, and one still waiting is set for real;
  - a replay that writes something else, and a `table` note, are refused;
  - a Codex chat with a steered message and an approval;
  - checkpoints, Claude's and Codex's: not made during a turn or with a subagent or approval open, every field of the stream the same after a replay from one, and a field added to a stream but not saved fails the test.
- **`electron/services/runner/journal.test.ts`, `client.test.ts`:** notes in the journal; output held from the journal until the replayed chat listens, none given twice.
- **`electron/services/cli/pty-manager.test.ts`** (`chats kept in the background runner`), with the fixture CLI behind a stand-in runner, through two restarts:
  - the approval comes back with Needs you, and its answer reaches the same program;
  - an approval and a `done` held after the journal reach the window after `started`, with Needs you;
  - a taken-up Codex chat (a stand-in app server) asks for suggested replies again;
  - later actions are noted for the next restart;
  - an overflowed journal stops the chat, starts it again, and says why;
  - with the preference off, nothing starts there.
- **`npm run test:runner`:** the real runner from its kit, Trace's own `PtyManager` and `BackgroundRunner`, and the fixture CLI. A chat with an approval open is kept through a quit, a new Trace takes it up, and the answer reaches the same program. The chat then goes far past 32 MB, and is still taken up with an approval open (without checkpoints, the same run gives the notice).

### Not tried yet

- A real Gemini CLI bot's chat in the runner at all: whether agy has written part of a reply to its file while it is still being written, which the thread would then show twice.
- A real Claude Code or Codex chat kept through a real quit, crash or update of the installed app, on Windows and on a Mac.
- A Mac update with kept chats (section 3: from 2026-12-08 the runner keeps them through it, as on Windows).
- How long the replay of a journal near the 32 MB cap takes in the installed app. It runs on the main process once, when the channel is taken up.

## 11. Bot routines in the runner (docs/bots.md, section 4.4)

Built on branch `feat-bots`, protocol 1 still: frames `routines` (21, Trace's table of schedule routines, each with a
sealed spawn Trace prepared) and `fired` (22, the runs made while Trace was away, then `{ forget }`), announced as
`routines: true` in the welcome (and, after 1.116.0, `notices: true`: it posts a routine's short Discord notice, `notice.ts`, [bots.md](bots.md) section 18.13); `RUNNER_SCRIPTS` gains `routines.js` and the kit copies `shared/routine-clock.js`,
`shared/cron.js` and (from 1.126.2) `shared/awake-time.js`: a run's minutes leave out the time the computer slept, and nothing
starts in the first minute after sleep (docs/bots.md, section 4.3). The runner still builds no launch: it ticks every 30 s only while no Trace is connected, runs a due
routine's spawn as a pipe run with its message on stdin, and keeps the output (256 KB) for Trace. It does not leave idle
while routines are armed; a drain drops the table. `npm run test:runner` checks it with the real runner. Since audit
finding 8 (1.79.0), `cancel` (23, announced as `cancel: true`) stops only the named bots' runs going when Trace pauses a
bot or a team, and answers `{ id, runs }` with the request's id once they ended (docs/bots.md, section 21.5).
