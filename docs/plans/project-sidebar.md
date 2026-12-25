# The project sidebar and starting by typing

Status: **built** (2026-12-24, after 1.98.0), from the mock-up the owner chose in [design/proposals-sidebar-2026-12](../design/proposals-sidebar-2026-12/index.html). Not yet released.

## Why

The owner found Trace clunky beside Herdr, T3 Code and Sandcastle. The window had a top bar of tabs and menus, a grid of small tiles and a status bar that repeated every channel, and a new channel had to be set up before it could be told anything.

## What the owner decided

- The sidebar is grouped **by project**.
- **Usage and plan limits are always in view**, at its foot.
- **The foot stays minimal** ("The footer feels very cluttered"): a line a plan and one for today, and the status bar only while the sidebar is hidden.

## What it is

**The sidebar** (`src/components/shell/Sidebar.tsx`, `src/state/sidebar.ts`, `src/styles/sidebar.css`), from the top:

1. The grid button (every open channel at once) and the button that hides the sidebar.
2. **New channel** (Ctrl+N, on a Mac Cmd+N; in a terminal on Windows and Linux Ctrl+N stays the program's), and beside it the other ways to start one (`ChannelMenu.tsx`).
3. The command field.
4. **Needs you**: a channel that waits moves here and back when it is answered; its project says "Waiting for you, above". Another computer's channels and the bots are here too, each once: a bot whose chat waits, that has lessons or skills to look at, or with something only the person can put right.
5. **Projects**, in the order they first came, so none moves while it is looked for. Each folds, has a **+**, and keeps its finished channels under "2 finished". A row says what the channel is about (its name, its first message or its terminal's topic), its state, its agent, and its account where that agent has more than one.
6. **Other computers**, if any are linked.
7. The foot: each plan's limits, today's usage, an assistant's mark while one can read or act here, and a save that failed. How many of the twelve places are taken is said from ten on; finished channels are not counted, since they give theirs up.
8. **More** (the pages) and Settings.

At 860 px or less (the page's own pixels) it lies over the page while it is open. So it does, at any width, while another computer's **Screen** shows (`whole` in `sidebar.ts`): beside the sidebar that screen was a fifth smaller.

**The status bar** (`StatusBar.tsx`) is drawn only while the sidebar is not beside the page. It holds the button that shows the sidebar, plan limits, the assistant's mark, Needs you and a failed save.

**The workspace** shows one of three things (`stageOf`): one channel, large; every open channel (the grid); or the start of a new one.

**Starting by typing** (`NewChannel.tsx`, `src/runtime/new-channel.ts`): the message box has the focus; under it are the project, the agent and account, what it may do, and whether it works in the project's folder or its own copy (a worktree). They are filled in from the last start, except Full access, which is chosen and confirmed each time. Enter starts a chat named after the message's first line, with the message as its first. The message stays in the box until the agent runs, so a start that fails loses nothing.

**Mark finished** (`src/runtime/finish-channel.ts`) stops a channel and lists it under its project's finished ones, with Undo. A message or Start brings it back. With every place taken, a new channel closes the one finished longest ago (`makeRoom`, which everything that adds a channel asks: the menus, Session history, tasks, Round Tables, bots and their routines, phones, linked computers and the connector); its conversation stays in Session history. One that leads a Round Table is never closed this way.

**Changes** (`ChangesPanel.tsx`) lists the files changed in a large channel's folder beside it, and opens the Changes page on one.

## Choices worth keeping

- What the sidebar remembers (hidden, folded, order, finished, grid) is in the window's `localStorage` under `trace-sidebar`, not in the saved workspace: an older Trace refuses a workspace field it does not know, and to it a finished channel is an ordinary stopped one.
- The window tells the host which channels are finished (`channelsDone`): a bot's routine is then not skipped for want of a place, and phones and linked computers put those channels away as the sidebar does (`RemoteChannel.finished`). They cannot mark one finished themselves.
- Channel notices are read out but not drawn while the sidebar is: Needs you says the same.
- The Claude Code and Codex channels a new install starts with are still there. Dropping them, now that typing starts one, was left for later.

## With the other parts of Trace

| Part | In the sidebar |
|---|---|
| Bots | Their page is under More, their questions under Needs you. Their chats are no channels, so they have no row |
| Bots in a window of their own | More → Bots, or a bot's row under Needs you, brings that window forward |
| Other computers | A row each; its page keeps its own views and its own **Channel** button. New channel always starts one here |
| Round Tables | One row, the lead's |
| A project's copies (worktrees) | Under the project they came from |

Not done, for the owner to decide: a row for each project's bot team, another computer's channels listed under its row, and its bots' questions under Needs you (they show on its page only).

## The same for every agent

Claude Code, Codex, Gemini CLI and added agents share all of it. They differ where they did before: each agent offers its own permission levels, and an added agent other than Hermes has no account profiles.
