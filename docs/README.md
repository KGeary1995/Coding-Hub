# Documentation

Start with [`AGENTS.md`](../AGENTS.md) at the repository root. It's the short guide for anyone, human or AI agent, about to change, build or release Trace.

## Current

Keep these accurate when you change the behaviour they describe.

| Doc | Covers |
|---|---|
| [architecture.md](architecture.md) | Processes, IPC, the launch pipeline, approval alerts, usage, memory, security boundaries, data locations, names that must not change |
| [development.md](development.md) | Prerequisites, running from source, every npm script, what CI runs, how to verify a change, conventions |
| [windows-releases.md](windows-releases.md) | Packaging (Windows and Mac), signing, publishing to `trace-releases`, update behaviour, installer tests |
| [troubleshooting.md](troubleshooting.md) | Symptoms, causes and fixes, both for users and for development and CI |
| [hermes.md](hermes.md) | Hermes Agent in Trace: why it is a custom agent with an engine's depth, its usage from its state.db, cost, plan limits, chats, @Hermes-<model>, permissions, and the parity table with Claude Code and Codex |
| [bots.md](bots.md) | Bots: named bots with a permanent chat, routines on a schedule, GitHub events and signed webhooks, and how they keep running in the background runner (design and first build) |
| [reference.md](reference.md) | What each feature does, from the user's side, plus local storage. The top sections are older release notes (v1.2–v1.7) |
| [RELEASE_NOTES.md](RELEASE_NOTES.md) | Every version's notes, newest first: add the next release's at the top. The Release workflow publishes the newest that fit, with the Install section, as the release description (`scripts/release-notes.cjs`) |
| [cloud-sessions.md](cloud-sessions.md) | Cloud sessions in the sidebar: what each agent's CLI allows, how they are started and read, what is kept, and what was tried for real |
| [custom-agents.md](custom-agents.md) | Custom agents: the design, with **as built** sections for 1.40.0 and 1.41.0 that say where the code differs from it |
| [strata.md](strata.md) | Strata, local models as a chat: how Trace starts its agent, what is left out, the gate that asks first, and what was checked |
| [background-runner.md](background-runner.md) | The background runner: the reviewed plan, with what is built (terminal channels from 1.36.0; Claude Code and Codex chats, and Gemini CLI bots', behind a preference, section 10) |
| [design/midnight/](design/midnight/README.md) | **Midnight**, the visual design specification: tokens, shared parts, the frame, the channel tile, pages, words and the rules for changing a screen. `src/tokens.css` and `src/ui.css` implement it |
| [design/trace/DECISIONS.md](design/trace/DECISIONS.md) | Design decisions and deviations from October 2026 on, including why Midnight replaced Flight Deck Lite |

## Historical

Snapshots from earlier versions. They are useful for the reasoning behind decisions, but not for current behaviour: names, limits and paths have changed since (for example "AI Coding Hub" became Trace in 1.11, and four channels became eight). The Design workspace some of them describe (design archive, live preview, annotations, screenshot comparison, Claude Design buttons) has been removed.

| Doc | From |
|---|---|
| [audit-2026-11-21.md](audit-2026-11-21.md) | Audit of 1.25.0: the console window on Windows (Gemini CLI's updater), what was fixed, what was left and what was not verified |
| [audit-2026-11-17.md](audit-2026-11-17.md) | Read-only code audit of 1.22.0: the 1 to 3 second freezes, and what to fix first |
| [audit-2026-11-17-findings.md](audit-2026-11-17-findings.md) | Every finding of that audit, with the independent check made of each |
| [audit-2026-11-17-fixes.md](audit-2026-11-17-fixes.md) | What was fixed after that audit, the choices made, what was left and what was not verified |
| [audit-2026-10-26.md](audit-2026-10-26.md) | Code audit before 1.11.1, with findings and repairs |
| [audit-v1.7.1.md](audit-v1.7.1.md) | Code audit at 1.7.1 |
| [models-stability-v1.7.2.md](models-stability-v1.7.2.md) | Codex model catalog and crash-recovery work in 1.7.2 |
| [workflows-v1.6.md](workflows-v1.6.md), [workflows-v1.7.md](workflows-v1.7.md) | Workflow guides for 1.6 and 1.7 |
| [plugins.md](plugins.md) | The design of Trace plugins as reviewed on 2026-11-24, before they were built (1.35.0). Its status line still says nothing is built; [architecture.md](architecture.md) names the code |
| [plans/](plans/) | Plans written for the owner's review on 2026-11-25: `runner-chat-channels.md` (built; [background-runner.md](background-runner.md) section 10 describes the result), `admin-terminal.md` (closed, nothing to build), `admin-screen-service.md` and `several-projects.md` (drafts; each one's status line says what was built). From 2026-12-24: `trace-connector.md` (the security design for letting Claude Duet and OpenAI's dots reach Trace; reading, messages and control are built, and in Trace from 1.97.0 as a hidden preview) and `project-sidebar.md` (built: the sidebar grouped by project, starting a channel by typing, and why each part is as it is) |
| [design/proposals-cloud-sessions-2026-12/](design/proposals-cloud-sessions-2026-12/index.html) | The mock-up of cloud sessions: the owner chose A, in the sidebar under their project, on 2026-12-27 |
| [design/proposals-sidebar-2026-12/](design/proposals-sidebar-2026-12/index.html) | The mock-up of the project sidebar and the start screen that the owner chose on 2026-12-24 |
| [design/proposals-settings-2026-12/](design/proposals-settings-2026-12/index.html), [design/proposals-tools-2026-12/](design/proposals-tools-2026-12/index.html) | Mocks of the directions considered for Settings and for its Tools section in December 2026 |
| [design/proposals-2026-12/](design/proposals-2026-12/index.html) | The three directions for the December 2026 refinement, as mocks with screenshots: C (Midnight refined) with A's level meters was chosen on 2026-12-06 |
| [design/trace/README.md](design/trace/README.md), [design/trace/design/](design/trace/design/) | The October 2026 Trace design hand-off and its prototypes: fonts, colours and look replaced by Midnight |
| [design/trace/CLAUDE_CODE_PROMPT.md](design/trace/CLAUDE_CODE_PROMPT.md) | The prompt used to implement the redesign |
