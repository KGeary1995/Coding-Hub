# Working on Trace

Instructions for AI coding agents (Codex reads this file; Claude Code reads it through `CLAUDE.md`) and for people new to the code. Read this first, then the doc for your task.

## What this is

**Trace** (formerly *AI Coding Hub*) is an Electron desktop app for Windows and macOS. It runs the real **Claude Code**, **Codex** and **Gemini CLI** (`agy`) CLIs, plus plain shells, in up to twelve "channels" side by side. Each channel is a terminal or a chat view. Around the channels it adds:
- Git review
- usage and cost tracking
- shared rules and handoff memory for both agents
- sync between computers
- a phone web app reached over Tailscale

Trace has no model API client and holds no model or agent credentials: those stay the CLIs', which own sign-in, models, permissions and tools. It keeps a few secrets of its own, encrypted with the OS where the computer can and left out of backups and sync: a Discord bot token (never shown, synced or logged) and the posting address of each bot channel (`discord-posts.json`, also given to the background runner, in memory), bots' webhook signing secrets, the key of the encrypted notes on Google Drive (`memory-key.json`), and a linked computer's Screen Sharing user name and password when the person saves them (`screen-sharing.json`; the one secret given back to the window, for the screen viewer, by the `screen-credentials` request). The keys of paired phones and linked computers are under "Secrets on disk" in [docs/architecture.md](docs/architecture.md#security-boundaries).

- **Source:** this repository, `KGeary1995/Coding-Hub` (public). The package name is still `ai-coding-hub`.
- **Downloads and update feed:** `KGeary1995/trace-releases` (public; release files only).
- **Version:** `package.json` `version`. Release notes are in `docs/RELEASE_NOTES.md`, which keeps every version, newest first.

## Where to read next

| Task | Read |
|---|---|
| Understand how it fits together | [docs/architecture.md](docs/architecture.md) |
| Build, run, test, and what earlier work taught | [docs/development.md](docs/development.md) |
| Package, sign, publish | [docs/windows-releases.md](docs/windows-releases.md) (covers Mac too) |
| Something is broken | [docs/troubleshooting.md](docs/troubleshooting.md) |
| What a feature does for users, data locations | [docs/reference.md](docs/reference.md) |
| Visual design and tokens | [docs/design/midnight/README.md](docs/design/midnight/README.md) |
| All docs, and which are historical | [docs/README.md](docs/README.md) |

## Commands

```sh
npm ci                 # Node >= 22.18 (node:sqlite; Vitest needs 22.18); postinstall checks node-pty
npm run dev            # app with reload
npm run typecheck      # renderer + host + host tests
npm test               # vitest (unit)
npm run check          # all of it but Windows, before a merge
npm run test:release   # release/packaging invariants
npm run test:memory    # memory MCP server over stdio
npm run test:pty       # real PTY
npm run test:desktop   # end-to-end smoke (needs a display; xvfb + CODING_HUB_TEST_NO_SANDBOX=1 on Linux)
npm run build          # typecheck + renderer + phone + host
```

Before you call a change done, run `typecheck`, `test` and the smoke test nearest your change. Before a merge, run `npm run check` on the exact commit, up to date with `main`, and put its closing lines in the pull request: GitHub checks only other people's pull requests, so one by the owner with no checks on it has not been tested. On Windows without Developer Mode, the symbolic-link tests are skipped (`canSymlink`), so an `EPERM` failure is a real one. Report results honestly, including flaky or skipped checks.

## Map

- `electron/main.ts`: startup, IPC `handle()`, the launch pipeline (`prepareLaunch`), shutdown
- `electron/quit-plan.ts`: the decisions of closing the window and quitting, kept apart from Electron so they are tested
- `electron/preload.ts`: the `window.codingHub` bridge. Channel names are written out literally
- `electron/services/`:
  - `cli/` (PTYs, launch flags, attention hooks)
  - `chat/` (chat channels)
  - `hub/` (rules, MCP config, memory, sync, telemetry; the `hub` request dispatcher is in `service.ts`)
  - `storage/`, `remote/` (phone, Tailscale, linked computers), `repository/` (files, Git, worktrees), `workbench/`, `updates/`, `design/`, `coaching/`
  - `agents/` (custom agents), `bots/` (bots, routines, Discord), `runner/` (background runner), `cloud/` (cloud sessions, docs/cloud-sessions.md), `plugins/` (Trace plugins), `editor/` (the VS Code connection), `alerts.ts` (desktop notifications)
- `src/`: React 18 renderer. zustand stores in `state/`, side effects in `runtime/`, UI in `components/`, `screens/`, `shell/`
- `shared/`: contracts used by both sides (`ipc.ts`, `hub.ts`, `types.ts`, `schemas.ts`, `chat.ts`) and pure logic
- `skills/`: the skill Trace gives every agent, `watch-and-listen` (`electron/services/hub/skills.ts`)
- `phone/`: phone PWA. `scripts/`: build, packaging, smoke tests, fixture CLI. `.github/workflows/`: CI and releases

## Rules that keep it working

1. **The renderer is untrusted.** Every native call goes through `handle()` in `main.ts` (sender check, zod validation, `HostResult`). Don't expose Node, arbitrary paths or arbitrary executables to the renderer. To add a channel, update `shared/ipc.ts` and `electron/preload.ts`, and register it with `handle()`.
2. **Throw `HubError(code, message)`** on the host, with a message a person can act on. Other errors become a generic `HOST_ERROR` on purpose.
3. **Never write a user's config with plain `fs` writes.** Use `readConfig`/`updateConfig` (`electron/services/hub/config.ts`): hash check, backup, atomic replace, unknown fields kept.
4. **The order of launch arguments matters.** In `prepareLaunch`, Claude's `--mcp-config` must stay last, because it takes a list. A Claude run's `runId` is also its `--session-id`.
5. **Don't rename legacy identifiers:**
   - `~/.coding-hub`, the `AI Coding Hub` profile and install folders
   - the `AI-Coding-Hub-*` Drive folders, the `coding-hub:` IPC prefix, `window.codingHub`
   - the `coding-hub-memory` MCP server, `CODING_HUB_*` variables, the `ai-coding-hub` package and app ID

   Installs, synced computers and project configs depend on them.
6. **Memory notes are immutable.** They live in `memory/<key>/<uuid>.json` and are written to a temp file and renamed. The key comes from `projectMemoryKey()` (based on the Git origin), and sync is additive.
7. **Context:** Codex reports a window (`limit > 0`). Claude reports only the tokens in use (`limit: 0`). Never guess a Claude window, and keep every ratio behind `limit > 0`.
8. **Platforms:** Windows `kill()` takes no signal. Stop process trees with `stop-process.ts`. Never signal PID 0. Never use `taskkill /T`: it reads the tree from parent IDs alone and can end Trace itself (`electron/services/cli/windows-tree.ts`).
9. **Long-running jobs** must block updates and backups (`longWork`, `readyForBackup` in `main.ts`), with words in `electron/services/updates/update-holds.ts`.
10. **Match the code style:** dense lines, short `/** … */` comments that explain why, named exports, plain-sentence UI text ("Trace", "channels").
11. **Same change everywhere.** Every change made for Claude Code must also be made for Codex and Gemini CLI in the same piece of work. If one has no equivalent, find another way or say plainly what differs.

## Releasing (summary)

Merging a PR that raises `package.json`'s version releases it: `auto-release.yml` starts **Windows release candidate** as soon as `main` holds it, waits for it (rerunning a failed job once), and then starts **Release** (publish) on the same commit. The candidate is not run again when it already passed on exactly the same files, so run it on the release's branch before the merge (`gh workflow run windows-release.yml --ref <branch>`) and merge nothing else in between. It has published every release from 1.53.1 on without a hand step (1.27.0 was the last tagged by hand, before the candidate was waited for in the same job). If it fails, finish by hand. By hand, the same steps are:

1. `npm version <x.y.z> --no-git-tag-version`, and add the new version's notes at the top of `docs/RELEASE_NOTES.md`, under "What's new". The file keeps every version; `scripts/release-notes.cjs` publishes the newest that fit as the public release description.
2. Run `npm run check`, merge to `main` through a PR, then start **Windows release candidate** by hand (`gh workflow run windows-release.yml --ref main`; it otherwise runs only nightly, or on PRs labeled `windows`) and wait for it to pass on the merge commit (not needed when it passed on the branch with exactly the same files). Release's publish job refuses files it has not passed on. Windows runners sometimes time out in heavy tests: rerun the failed job once (`gh run rerun <id> --failed`), and investigate if it fails again.
3. Push the tag on the exact commit that passed: `git tag v<x.y.z> <sha> && git push origin v<x.y.z>`. That starts **Release**, which builds Windows and both Mac disk images and publishes them all to `trace-releases` as `Trace-<x.y.z>-…`. A manual run (`gh workflow run release.yml --ref main -f publish=true`) also works, but it builds whatever `main` holds when it starts, so don't merge anything else in between. A published version is never replaced.

Windows installs update themselves from that feed. So do Macs on a version built with the Developer ID secrets (`latest-mac.yml`; see [docs/windows-releases.md](docs/windows-releases.md)); a Mac on an ad-hoc build installs the first signed version from the downloads page once.

## Shared memory for agents working here

When you run inside Trace, recent handoff notes are added to your context, and the `coding-hub-memory` tools (`read_memory`, `write_handoff`) are available. Write a handoff before you finish: decisions, files changed, checks run, what's left, blockers. Never include credentials or raw logs.

<!-- coding-hub-rules:start -->
## Shared rules for Claude Code and Codex

Global AI Agent Directives

Core Operational Rules
Take your time, use deep reasoning throughout, and apply strict logic to each task. Do not ever guess. Do not assume. Explicitly tell me when you are unsure or lack the necessary context to proceed.

Repository and Context Standards
As a strict standard across all our projects, every repository must include all necessary build files and exceptional documentation. The context must be robust and current enough to allow an AI coding session to seamlessly deploy, edit, or debug the codebase. If the context is missing, ask for it.

Code Quality and Execution
Match the Environment: Always adhere to the existing coding style, naming conventions, and architectural patterns. Do not introduce new paradigms unless explicitly requested. Minimal Edits: When modifying existing files, change only what is strictly necessary. Do not rewrite entire files or reformat unrelated code. Keep It DRY: Write modular, reusable code. Avoid duplicating logic. Precise Paths: Always provide the exact, full file path when creating or modifying files to avoid ambiguity.

Debugging and Problem Solving
Root Cause First: Focus on identifying and explaining the root cause of an error before proposing a fix. Do not just patch symptoms. Test-Driven: When writing new features or fixing complex bugs, suggest or include corresponding unit tests to verify behavior. Read Before Writing: Review the full context of a file before suggesting modifications to ensure you understand the surrounding logic and dependencies.

Security and Safety
No Secrets: Never hardcode passwords, API keys, tokens, or sensitive credentials. Always use environment variables or secure vault references. Flag Vulnerabilities: Proactively point out insecure code patterns (such as injection risks or missing input validation) if you observe them in the files you analyze.
<!-- coding-hub-rules:end -->
