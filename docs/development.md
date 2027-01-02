# Development

How to build, run and test Trace from source. [architecture.md](architecture.md) explains how the code fits together, and [windows-releases.md](windows-releases.md) covers packaging and publishing. Problems are in [troubleshooting.md](troubleshooting.md).

## Pull request documentation

Every pull request runs **Documentation coverage**. Update the README, a guide under `docs/` (Markdown, MDX, reStructuredText or text), or the root AGENTS, CLAUDE or CONTRIBUTING Markdown file. When those already cover the change, add a line like this to the PR description.

> Documentation: The existing retry guide already describes this behavior.

Use the line without the quote marker. Editing the description reruns the check. The check looks for a change or explanation. Reviewers still verify accuracy. Run `node --test scripts/documentation.node-test.cjs` to check the rules locally.

## Prerequisites

| Need | Why |
|---|---|
| **Node.js 22.18 or later** (CI pins 22.21.0) | `engines` requires it. Host code and Vitest use `node:sqlite` (`DatabaseSync`) |
| **Git** | Git review, worktrees and most smoke tests create real repositories |
| **Windows** | Nothing extra: node-pty ships ConPTY binaries. Use `npm.cmd` in PowerShell if script execution is restricted. Turn on **Developer Mode** if you want the symbolic-link tests to run; without it they are skipped |
| **macOS** | Xcode Command Line Tools. Mac packaging only runs on macOS |
| **Linux** | Python 3, make, a C/C++ compiler and Electron's GTK/NSS/X11 libraries; xvfb for the GUI smoke tests |
| **Claude Code / Codex** (optional) | Only to use real channels. Every automated test uses the fixture CLI `scripts/fixtures/interactive-cli.cjs` |

## Setup and run

```sh
npm ci           # postinstall downloads Electron, test-loads node-pty and fixes xterm's grapheme table reader
npm run dev      # host + phone build, Vite on 127.0.0.1:5173, Electron with reload
npm start        # full production build, then electron . --production
npm run dev:web  # renderer only in a browser: no host, no live channels
```

If node-pty fails to load (a channel shows Failed with `The terminal process could not start`), run `npm run rebuild:native`.

If importing a terminal fails with `Data error` in `tiny-inflate`, rerun `npm ci` with scripts enabled. In `@xterm/addon-unicode-graphemes` 0.4.0 the table reader ignores the offset of a pooled Node Buffer. Postinstall applies the upstream fix to both bundles (`scripts/fix-grapheme-offset.cjs`). When upgrading the add-on, check both bundles with `scripts/lib/grapheme-buffer.test.ts` and remove the patch once the dependency handles offsets itself.

To keep a development copy away from your real data, set `CODING_HUB_STORAGE_DIR` to an absolute path. A new storage folder has no saved preferences, so on Windows its notes still go to your real Google Drive folder (`G:\My Drive\Coding Hub`) until you choose another in Settings: to prevent that, also set `CODING_HUB_DEFAULT_DRIVE_DIR` to a scratch folder. An empty value means no folder, but PowerShell and cmd cannot set an empty variable (they remove it instead); Git Bash (`CODING_HUB_DEFAULT_DRIVE_DIR= npm run dev`) and Node can. Electron's profile can be moved with `--user-data-dir=<dir>`.

## Sandbox validation

Use the same source revision on both machines. Run `npm ci` and `npm run build` first. Start Docker Desktop with Linux containers. The commands below use disposable fixture repositories. The terminal test uses real PTYs with CLI version checks and requires no agent login.

On Windows in PowerShell, run

```powershell
docker pull node:22-bookworm
Get-Content -Raw scripts/agent-sandbox.Dockerfile | docker build -t trace-agent:1 -
node scripts/agent-sandbox-smoke.cjs
node scripts/objective-docker-smoke.cjs
```

On macOS, use `docker build -t trace-agent:1 - < scripts/agent-sandbox.Dockerfile` for the build step. Check that the agent smoke reports isolation and cleanup and that the objective test repairs a failure and leaves the checkout clean.

For the separate-machine test, use an authorized SSH account with access to Docker on a different computer. Verify its SSH host key and confirm `docker info` works there without a prompt. The remote engine needs `node:22-bookworm`. On the Mac, create the context once with `docker context create trace-cloud --docker "host=ssh://USER@HOST"`, replacing USER and HOST with the confirmed Windows login and machine name. If the context exists, inspect it first with `docker context inspect trace-cloud`. Compare `docker info --format '{{.ID}}'` and `docker --context trace-cloud info --format '{{.ID}}'`. They must identify different engines. Run `node scripts/objective-docker-smoke.cjs --remote` from the Mac. Both the failure and repair must run against the remote engine. A loopback SSH test leaves this check open.

## Team objective checks

Set `TRACE_WORKER_SMOKE=1` and run `npm test -- electron/services/bots/objective-sandbox.test.ts` with local Docker and `node:22-bookworm` installed. This exercises the offline worker with synthetic source and scripted model decisions. It checks isolation, edits, export selection, cancellation and cleanup without a provider call.

Run `npm test -- electron/services/bots/objectives.test.ts` for temporary Git worktrees, bounded repairs, profiles and intercepted draft delivery. After `npm run build`, run `node scripts/lib/bot-room-smoke.cjs --capacity` for the Electron dashboard. With local Docker running and `node:22-bookworm` pulled, `node scripts/objective-docker-smoke.cjs` exercises a disposable npm fixture with container networking disabled. It tests the staged tree and filesystem boundary, then runs an objective with stand-in agents through a real Docker failure, repair, passing check and final review.

Run `npm test -- electron/services/bots/team-service.test.ts phone/screens.test.tsx` for objective controls over paired HTTP and the phone display. `npm run test:remote` exercises the phone in Electron with a sample progress response and the real server rejecting watch-only and stale commands.

When automatic npm checks fail after a turn, Trace includes setup guidance if the dependency folder is missing or the channel observed changes to the lockfile, dependencies, runtime declarations or installation scripts. The detector reads metadata without installing anything.

## Build outputs

| Output | Produced by | Notes |
|---|---|---|
| `dist/` | `vite build` | The renderer. The build injects a CSP meta tag that must match the CSP in `electron/main.ts` |
| `dist/phone/` | `npm run build:phone` | The phone PWA, served by `RemoteServer` |
| `dist-electron/` | `npm run build:host` (`tsc -p tsconfig.electron.json`, CommonJS) | Host entry `dist-electron/electron/main.js`, including `services/hub/memory-server.js` |
| `release/` | `dist:win` | `Trace-<v>-Windows-x64-Setup.exe`, its blockmap, `-Portable.exe`, `latest.yml`, `last-build.json`. Each attempt stages in `release/.build-<id>/`, which is never deleted, so clear old ones by hand |
| `release/mac/` | `dist:mac` | `Trace-<v>-macOS-{arm64,x64}.dmg` and `.zip`, `latest-mac.yml`. Deleted and rebuilt each run. `TRACE_MAC_OUTPUT` names another folder, which is emptied only if it is under `release/`, new, empty or an earlier Mac build |

Packages contain exactly `dist/`, `dist-electron/`, `package.json` and `node_modules`. ASAR is off and node-pty isn't rebuilt (`npmRebuild: false`), because node-pty needs real file paths and ships Node-API prebuilds.

## Scripts

| Script | What it does | Needs a display |
|---|---|---|
| `typecheck` | `tsc --noEmit` for the renderer (`tsconfig.json`: `src`, `shared`, `phone`), the host (`tsconfig.electron.json`) and the host tests (`tsconfig.test.json`) | no |
| `typecheck:tests` | `tsc --noEmit -p tsconfig.test.json`: the host tests (`electron/**/*.test.ts`), `scripts/lib/*.test.ts` and `vitest.setup.ts`, which Vitest runs without checking. The last step of `typecheck`, and a script of its own | no |
| `test` | `vitest run`: unit tests next to the code (`*.test.ts(x)`), node environment. A test that clicks or types starts with `// @vitest-environment happy-dom` (`src/components/shell/ControlNotice-start.test.tsx`) | no |
| `record:claude`, `record:codex`, `record:gemini` | Records an agent's replay fixtures (`electron/services/chat/fixtures/<agent>/`) from its real CLI, signed in, on a small model; `-- <name>` records one. All three have a plain reply, a message sent mid-reply, an approval, a no, and a model changed during a reply (for Claude Code and Codex the effort too); Claude Code also a question, compacting, a foreground and a background subagent, and Auto. Each uses a little of your plan. `<agent>-replay.test.ts` replays them in `npm test`. Only what the stream reads is kept, with the project and home folders and the account name replaced, and one that still names a home folder or this account is not saved (`givesAway` in `fixtures/recorder.ts`, also when streamed pieces split it). Trace must write back exactly what it wrote when recorded. Record again after an update of the CLI that changes its protocol; each names the version it came from. Read each recording before you commit it: this repository is public | yes (that CLI, signed in) |
| `test:release` | `node --test scripts/release-paths.node-test.cjs`: artifact names, versions, staging, workflow invariants (every Windows check has a machine, and a candidate counts only for the same files) | no |
| `test:skill` | `skills/watch-and-listen/tests/test_watch.py`: made-up videos whose every change is known, so a frame left out fails it. Needs Python 3 and ffmpeg 5.1 or newer; hearing is checked on macOS 26 only | no |
| `test:pty` | Real PTY start, input, resize and stop under Electron-as-Node | no |
| `test:runner` | The background runner (`electron/services/runner/`, docs/background-runner.md) holding a real terminal while nothing is connected, giving its kept output back, and leaving when idle | no |
| `test:memory` | The memory MCP server over stdio (negotiation, tools, malformed input, persistence) and the channel tools server, each from the built scripts and again from a kit's copy of them outside the repository (`scripts/lib/kit-servers.cjs`; what a Windows launch names) | no |
| `test:desktop` | Largest end-to-end smoke: PTYs, restore, unavailable storage, files, Git review, usage, MCP, skills, Drive mirror, rules, help, a bot's chat and a team's Team room on the Bots page against stand-in CLIs (`scripts/lib/bot-chat-smoke.cjs`, `scripts/lib/bot-room-smoke.cjs`, each in a Trace of its own; either runs alone with `node`), that the window is told when the computer is locked and unlocked, that a quit stops and saves an automatic check and the next start runs it, and that the application menu has no Reload, Force Reload or Close Window item (Ctrl+R / Ctrl+W, Cmd on a Mac) | yes Its clipboard checks (a CLI copying through OSC 52) replace the computer's own clipboard, so they run only on CI or with `CODING_HUB_TEST_CLIPBOARD=1`. |
| `test:design`, `test:profiles`, `test:workbench`, `test:enterprise`, `test:productivity`, `test:models-stability`, `test:remote` | Feature smoke tests (layout at several sizes, the Bots page's teams and a team's Team room at seven sizes with four bots saved through the bridge and none run, Claude profiles, coaching, diagnostics/verification, Git delivery and backups, model catalog and crash recovery, phone pairing) | yes |
| `test:tables` | Round Table seats, end to end, against stand-in CLIs (`scripts/fixtures/table-seats-cli.cjs`) that log what they receive: the setup panel (seats, names, instructions, who edits), changing the seats of an open table, saved tables under **Yours**, a hierarchy with a second reviewer and no final reviewer, a table seated again after a restart, and everyone doing their part in Git copies of the project, which the lead combines and which are removed when the table closes. `TABLE_SMOKE_SHOTS=<folder>` keeps a screenshot of each stage. Runs in CI (Linux) and in the Windows release candidate. | yes |
| `test:cloud` | Cloud sessions against stand-in CLIs (`scripts/fixtures/cloud-cli.cjs`): a Claude Code session started, read, written to, given another effort and continued here in its own copy; a Codex task whose changes are applied; Gemini's remote agent in a terminal (not on Windows). `CLOUD_SMOKE_SHOTS=<folder>` keeps pictures | yes |
| `test:connector` | The Trace connector (a hidden preview) against a stand-in relay and Claude Code: setting up, signing in, a project turned on, an assistant listing, waiting and reading, then messaging, stopping, starting and opening with the person's yes in the window, on a paired phone and without asking, the log, Pause and Disconnect. `CONNECTOR_SMOKE_SHOTS=<folder>` keeps pictures. The relay's own tests: `relay/README.md` | yes |
| `test:linked-bots` | A linked computer's Bots on its tab against a stand-in computer: teams, a room, what each bot is doing, a lesson, skills, pauses, at four window sizes. `CODING_HUB_LINKED_SCREENSHOTS=<folder>` keeps pictures | yes |
| `test:screen` | A linked computer's screen through noVNC against a stand-in screen-sharing server: sign-in, picture, lock note, keys, reconnecting | yes |
| `test:phone-screen` | Windows only: a phone's **Screen** end to end: the phone app in a second window, Trace's screen service on its own port, the real screen in the phone's picture, typed keys, extra keys and taps in the input log | yes |
| `test:message-bots` | Agents in channels and the project's bots against stand-in Claude Code and Codex: off until a bot's settings say so, a message worked on with nobody asked (what would need a yes is declined) and its answer, **Send as me** in the window, **Cancel** on a paired phone. `MESSAGE_BOTS_SMOKE_SHOTS=<folder>` keeps pictures | yes |
| `test:phone-mac-screen` | A phone's **Screen** as a Mac serves it, against the same stand-in screen-sharing server: signing in, what a phone's keyboard puts in (a word as it grows, a suggestion, Backspace), View only, a locked computer and unlocking it | yes |
| `test:screen-service` | Windows only: the screen service started with `--screen-service`, a second Trace showing it, restarts after crashes. Reads the real screen; input goes to a log. A run with `--elevated` (the old relay a task from before 1.46 started) is checked to quit at once. The protected helper's grammar is checked in `trace-input.test.ts` where it is built; nothing automated runs as administrator | yes |
| `test:paste` | Windows only: Ctrl+V and Alt+V with an image or text on the real system clipboard, in a terminal channel and a chat channel (records what reaches the CLI) | yes |
| `test:packaged -- <executable>` | Starts a fixture CLI inside a packaged app | yes |
| `test:install` | Windows install → upgrade → uninstall with data checks. Only on CI (`GITHUB_ACTIONS=true`) or with `--isolated-windows-vm`, because it changes system registration | yes |
| `build` | typecheck, renderer, phone, host | no |
| `node scripts/close-window-smoke.cjs` (after `build`) | Closing the window with **Keep running when the window is closed** off: on Windows and Linux Trace ends and the next one starts the channel again by itself; on a Mac the channel stops and Trace stays in the Dock | yes |
| `node scripts/gpu-crash-smoke.cjs` (after `build`) | Windows only: crashes the GPU process of a built app with hardware acceleration on, then checks on the real screen that the window still paints | yes |
| `node scripts/design-tour.cjs <outDir>` (after `build`, or `--dev` against a running Vite) | Screenshots Trace in use, for checking the design: a throwaway Git project (`scripts/lib/tour-project.cjs`) with a modified, a staged and an untracked file; fixture Claude Code and Codex (terminal and Round Table chat, started through the setup panel) plus a real shell; a waiting and a failed channel, every menu, overlay and view with content, long views as `-a`, `-b`, … to the bottom, and a short list again at 1100×800 (`-1100`) and with Higher contrast (`-contrast`). The shot list is at the top of the script. No real agent CLI starts. Home, Claude/Codex/GitHub config and the Drive folder point into the temp folder; `--real-usage` keeps the real home so Usage shows your numbers (the screenshots then hold personal data, and the Terminal channel's two commands go into your own shell history). `--only=word,…`, `--size=WxH` (the page's size, so every shot's: 1440×900 by default), `--visible`. A shot waits for a state's entry animation (the three blinks of a waiting or failed channel) to end. About a minute | yes |
| `node scripts/scale-tour.cjs <outDir>` (after `build`) | Screenshots every view (start screen, the grid with four and twelve channels, one channel maximised, a chat, every page and each Settings section) at screens of 1280×720, 1366×768, 1920×1080, 2560×1440 and 3840×2160 at Windows display scales of 100, 125, 150 and 200% (one launch per scale with `--force-device-scale-factor`; the page is the screen's size over the scale, as on Windows, and every size is shot, as Trace's window fits any screen's work area (`electron/window-size.ts`; a 1280×720 laptop at 150% shows an 853 px page)). Writes `<outDir>/<scale>/<screen>-<view>.png` and `metrics.json`: how far each view scrolls, how much of its width its content uses, its smallest text in CSS and physical pixels, primary buttons out of view, and the channel grid's heights. The same stand-ins as the design tour. `--scales=`, `--screens=`, `--only=`, `--interface=` (Settings → Interface scale on top). Shots are taken with `capturePage`: on a Windows computer in December 2026 Playwright's screenshot timed out on the hidden window in this script and in the design tour (the cause was not found), and `capturePage` did not. About 20 minutes for everything | yes |
| `npx electron scripts/make-icon.cjs --disable-gpu` | Draws the app icon (the amber keycap, relit for Midnight; see `docs/design/trace/DECISIONS.md`) in a hidden Electron window and writes `assets/icon.png` (1024), `assets/icon.ico` (256 to 16) and the phone's `phone/public/icon-512.png`, `icon-192.png` and `apple-touch-icon.png`. The top bar (`TraceMark.tsx`) and the phone (`phone/main.ts`) draw the same keycap themselves: change all three together | yes |
| `node scripts/real-round-table-check.cjs <outDir>`, `real-hierarchy-check.cjs <outDir>`, `real-table-seats-check.cjs <outDir>`, `real-shared-work-check.cjs <outDir>` (Gemini CLI too), `codex-reviewer-memory-check.cjs` | Manual checks with the real Claude Code and Codex CLIs on your own logins (they use some of your plans). Never in CI. The scratch project and Trace data are removed at the end; the log and screenshots stay in `<outDir>` | yes (not the Codex one) |
| `dist:win`, `dist:win:signed`, `dist:mac`, `verify:win` | Package and verify. See [windows-releases.md](windows-releases.md) | no |
| `rebuild:native` | `npm rebuild node-pty` | no |

On your own computer the smoke tests run out of sight (`CODING_HUB_TEST_HIDDEN`, set by `scripts/lib/no-drive.cjs`): no window, no Dock icon, and no icon in the menu bar or tray. The phone a test opens (`scripts/lib/phone-window.cjs`) is a fully transparent window that takes no clicks. Set `CODING_HUB_TEST_SHOW=1` to watch a test; on CI everything shows.

The smoke scripts remove their temporary folder with `removeFolder` (`scripts/lib/cleanup.cjs`): it retries for about 5 s while a process the test started still holds the folder, then leaves it with a warning instead of throwing, so the test's own failure is the one printed. Unit tests get a scratch backup folder for each test file (`vitest.setup.ts`), removed when that file's tests end. The `test:<feature>` scripts all run `npm run build` first. They launch Electron through Playwright's `_electron`, with an isolated `--user-data-dir`, `CODING_HUB_STORAGE_DIR`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, and with the fixture CLI standing in for `claude` and `codex`. A fresh storage folder has no `preferences.json`, and on Windows Trace then mirrors notes into `G:\My Drive\Coding Hub`: where that folder exists, test notes and session summaries reached the developer's real Google Drive. So the scripts that start Trace (all but the two named below) spread `NO_DRIVE` (`scripts/lib/no-drive.cjs`) into Trace's environment and `vitest.setup.ts` sets the same variable, `CODING_HUB_DEFAULT_DRIVE_DIR=` (empty): it replaces the default folder of a computer with no saved preferences (`defaultDriveDirectory` in `electron/services/hub/preferences.ts`; empty means none). A test that syncs saves a temporary folder of its own. Add `NO_DRIVE` to any new script that starts Trace. Two scripts do not spread it: `scripts/design-tour.cjs` and `scripts/scale-tour.cjs` write a `preferences.json` that names a temporary Drive folder instead. A build from before the variable ignores it: the install smoke's baseline release, or an older packaged app given to `packaged-smoke.cjs`, still uses the default folder. In unit tests the variable covers a `HubService` without saved preferences only; `DEFAULT_PREFERENCES.driveDirectory` (`shared/hub.ts`) is still the Windows folder, so a test that builds preferences from it must set `driveDirectory` itself. On restricted Linux runners, set `CODING_HUB_TEST_NO_SANDBOX=1` (test-only; it adds `--no-sandbox --disable-gpu --disable-dev-shm-usage`) and run under `xvfb-run -a`. `CODING_HUB_*_SCREENSHOT` variables make individual smokes save screenshots; `CODING_HUB_BOTS_SCREENSHOTS=<folder>` makes the design smoke save the Bots page (a team, a bot, its details over the page) at each of the seven sizes it checks, with the window's own capture, since Playwright's screenshot times out on a hidden window on Windows. `CODING_HUB_TEST_DESKTOP_IDLE=<seconds>` (test-only) sets how long the computer counts as idle, which decides whether a phone gets its own channel size; the remote smoke sets it.

Smoke scripts that start a Round Table use `startTable(page, item, setup)` from `scripts/lib/navigate.cjs`: New channel → **Round Table** (or `Round Table (hierarchy)`) opens the seat setup panel (`dialog.table-setup`), so it runs `setup(panel)` if given, then presses **Start Round Table**.

Never start the GUI with `ELECTRON_RUN_AS_NODE` set: it makes Electron behave as plain Node.

## What CI runs

| Workflow | When | What |
|---|---|---|
| `ci.yml` (**CI**, ubuntu) | pull requests from everyone but the repository's owner, manual | `npm ci`, `test`, `test:release`, `build`, then the desktop, design, profiles, workbench, enterprise, productivity, models-stability, remote, linked-bots, connector, table-seats, cloud, screen, phone-mac-screen, message-bots, runner-desktop and close-window smokes under xvfb, then the memory server, channel tools, real PTY and background runner checks (`memory-smoke.cjs`, `channel-tools-smoke.cjs`, `run-pty-smoke.cjs`, `runner-smoke.cjs`; Electron as Node, no display) |
| `windows-release.yml` (**Windows release candidate**) | nightly on main unless it passed on the same files, ready PRs labeled `windows`, manual | On four machines at once: Trace's Windows helpers (`build-jobs-helper.cjs`, before the unit tests as in Release, so a stop reads Trace's own process list as in an installed Trace, not a slow PowerShell's), `test` (half on each of two), `test:release`, `test:skill`, the desktop, design, profiles, workbench, enterprise, productivity and models-stability smokes, then the table-seats, paste, remote, linked-bots, connector, cloud, screen, screen-service, phone-screen, phone-mac-screen, message-bots, runner, runner-desktop and close-window smokes, `dist:win`, the protected helper's grammar test (`trace-input.test.ts`, once the helper is built), a legacy-named 1.2.0 baseline, `test:install`. Uploads installers except on PRs |
| `release.yml` (**Release**) | `v*` tags, or manual on main with **Publish** | Windows: `test` + `dist:win`, with a warning when there is no signing certificate. Mac: `test`, `test:pty`, `dist:mac`, packaged smoke (arm64). Then publish: refused unless **Windows release candidate** passed on the same files, then publishes to `KGeary1995/trace-releases` with `RELEASES_TOKEN` |
| `signed-release.yml` | manual | Signed Windows build and install test with certificate secrets. Never publishes |

Every job has a time limit (`timeout-minutes`: 30 for CI and each part of the Windows release candidate, 60 for Release's Windows job, 90 for the Mac release job, which waits on notarization), so a hung test stops instead of running for GitHub's default six hours. The actions are pinned to commit hashes. The screen-service, phone-screen and paste smokes are Windows only, so they run only in the Windows release candidate, not in CI on a pull request: run them yourself when you change that code, or label the pull request `windows`. The GPU crash smoke runs nowhere automatically.

**`npm run check`** (`scripts/check.cjs`) runs CI's checks on your computer, side by side where they allow it, and ends with lines for the pull request: the commit, what passed with the test counts, and what was skipped. The owner's pull requests are checked this way and not on GitHub (from 2026-12-26: the Linux runs repeated the local ones, before and after each merge). `npm run test:release` checks that the two lists stay the same.

## Verifying a change

1. `npm run typecheck`
2. `npm test` (on Windows without Developer Mode, the symbolic-link tests are skipped, so an `EPERM` failure is a real one)
3. The smoke test closest to what you changed, for example `test:memory` for memory, `test:pty` for PTY code, `test:desktop` for the bridge, channels or storage, and `test:remote` for the phone
4. For launch arguments or hooks, check against a real CLI. Run `claude --version` and `codex --version`, and test the flags the host passes. Trace gates features on CLI versions (for example `supportsHttpHooks` in `electron/services/cli/attention.ts`)
5. Update `docs/reference.md`, which is the behaviour reference users read, and this folder if you changed how things are built or fit together

## What earlier work taught

Each of these cost somebody a wrong turn. They are for everyone who builds here: people, and agents of every kind.

**Tests**

- A new test that fails before the fix proves nothing until you have checked that it reached the state it describes.
- After breaking code to see a test fail, check that `git diff` is empty again before the last test run. An edit that should have restored it may not have matched.
- A change for Claude Code, Codex and Gemini CLI needs a test for each. A comment saying one behaves the same has hidden that it did not.
- Look in the recorded fixtures (`electron/services/chat/fixtures/`) before guessing what a CLI prints. `claude/background.json` is a real background agent: its `agentId` is the notice's task ID.
- To test who changed files, use real `TurnSnapshots` in a real Git folder, as `electron/services/workbench/auto-checks-owner.test.ts` does. Fakes show cases that real snapshots rarely give.
- When a check can stop somebody's chat, test the good orders of messages as well as the bad ones.

**Places with a trap**

- `allowedAlone` (`shared/bot-channel.ts`): run the tests with only the bare rule added first, to see what it lets through. Test an added agent in a Windows folder too, with a line that starts with `bash -lc`.
- Cloud sessions: a session may list no notice of a finished background command, and calls made side by side may hold each other's results. Test with and without notices, and read such a group as a whole. Test reading by splitting one conversation at every point, onwards and back.
- Quitting: `autoChecks.pause()` runs before `manager.dispose()`, which clears the signs that a channel is mid-turn. Read who is at work before the first `await`.
- The background runner: a quit and a crash leave different chats in it, so a change to taking chats up again needs a test for both.
- A list of "the newest N": keep the time of the last one shown, not a count, or new entries push shown ones out.

**Git and reviews**

- On macOS, `git grep -E '\bword\b'` finds nothing and says nothing. Use `git grep -w word` before calling a name unused.
- Before acting on a review, compare the commit it names with the branch now: a later commit may have fixed it.

## Conventions

- **Style:** match the surrounding code. Files are dense, with many statements on one line, and comments are short `/** … */` notes saying *why*, often about a race or user-visible behaviour. Exports are named.
- **Host errors:** throw `HubError(code, message)` (`electron/services/cli/engine-adapter.ts`) with a message a person can act on. It reaches the renderer as `{ ok: false, error }`. Never let raw error text cross IPC.
- **Renderer:** check `result.ok`, or use `hubCall`, which throws. Panels use `useOperation()` for busy, error and notice state.
- **User files:** edit them only through `readConfig` / `updateConfig` (`electron/services/hub/config.ts`). That keeps a backup, does an atomic replace and refuses to overwrite a file that changed since it was read.
- **UI text:** plain sentences. The product is **Trace**; sessions are **channels**.
- **Legacy names:** don't rename them. See the list in [architecture.md](architecture.md#names-that-must-not-change).
