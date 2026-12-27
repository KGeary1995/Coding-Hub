# The project sidebar and starting by typing

Status: **built** (2026-12-24, released in 1.99.0), from the mock-up the owner chose in [design/proposals-sidebar-2026-12](../design/proposals-sidebar-2026-12/index.html).

## Why

The owner found Trace clunky beside Herdr, T3 Code and Sandcastle. The window had a top bar of tabs and menus, a grid of small tiles and a status bar that repeated every channel, and a new channel had to be set up before it could be told anything.

## What the owner decided

- The sidebar is grouped **by project**.
- **Usage and plan limits are always in view**, at its foot.
- **The foot stays minimal** ("The footer feels very cluttered"): a line a plan and one for today, and the status bar only while the sidebar is hidden.

## What it is

**The sidebar** (`src/components/shell/Sidebar.tsx`, `src/state/sidebar.ts`, `src/styles/sidebar.css`), from the top:

1. Search (the command menu), the grid button (every open channel at once) and the button that hides the sidebar.
2. **New channel** (Ctrl+N, on a Mac Cmd+N; in a terminal on Windows and Linux Ctrl+N stays the program's): one button. Its screen asks for Chat, Terminal or Round Table (`NewChannel.tsx`, `ChannelWays.tsx`). Until 1.116.0 a menu beside it held the last two; the owner found the two controls confusing and chose this from three mock-ups (`docs/design/proposals-new-channel-2026-12/`, 2026-12-27).
3. **The pages**, two to a line: Tasks, Changes, Files, Bots, Usage and History (`PAGES` in `views.ts`).
4. **Needs you**: a channel that waits moves here and back when it is answered; its project says "Waiting for you, above". Another computer's channels and the bots, this computer's and the others', are here too, each once: a bot whose chat waits, that has lessons or skills to look at, or with something only the person can put right.
5. **Projects**: the heading opens the Projects page, with a button beside it that opens a folder. Under it the projects, in the order they first came or were dragged into (from 1.112.0), so none moves by itself while it is looked for. Each folds, has a **+**, and keeps its finished channels under "2 finished". A row is one line: the agent's mark, what the channel is about (`rowTitle`), and at its end its state, when that says something (`quietWord`), else when it last replied. The agent and the account are in the tooltip and read out; an account other than the default is written too. A project with nothing in it is one dim line with nothing to fold. A project with a **bot team** has one line for it, **Bots**: who is working, else Paused, else how many there are, and Replied for an answer not read yet. A project with bots and no channel is listed for them.
6. **Other computers**, if any are linked: a row each, which opens that computer's page. The chevron beside it lists its channels there, put away until asked for.
7. The foot: each plan's limits, today's usage, an assistant's mark while one can read or act here, and a save that failed. How many of the twelve places are taken is said from ten on; finished channels are not counted, since they give theirs up.
8. **More** (the advanced pages, the explorer and Help) and Settings.

**Calmer rows** (after 1.100.1). The owner sent a picture of the sidebar, "Don't you think you could improve this even more?", and chose the quiet version of a mock-up (2026-12-25). Four channels took 472 px and take 340: every row said "Ready · Claude Code" on a second line, an empty project took three lines, and search a field of its own. Under Needs you a row keeps its second line, for the project and what is asked.

**What a chat is about** (`electron/services/chat/topic.ts`, `src/runtime/channel-topic.ts`). Rows were named after the first message, so one read "Proceed": Claude Code titles its terminals but writes nothing for a chat. `PtyManager.titleFor` asks after the first reply and every five messages. Claude Code answers `generate_session_title` on the chat's connection; a kept chat's request is a `title` note in its journal, so a replay writes the same. Codex and Gemini take the one-shot run suggested replies use, with that setting on. The answer goes to the window alone (`onTopic`): it is no part of the conversation. There it takes the place of a name Trace gave (`named` in `sidebar.ts`, or a message's first line), never one the person typed.

**The pages were all in More in 1.99.0.** The owner found it "very challenging to navigate to anything now, especially project management" (2026-12-25), so each everyday page is one click away again and named, in the height of three lines.

**What a line can do** (`RowMenu.tsx`, `row-items.tsx`): a right click, Shift+F10 or its ⋯ opens the actions of a channel, a project or another computer's channel, by the code its tile or page uses. The menu is drawn on the page's body, since the list clips what is in it, and an action that cannot be taken back asks in the menu's place. The ⋯ of a channel is no Tab stop: twelve channels would be twelve more. **Remove from sidebar** (`src/runtime/remove-project.ts`) closes the open project: it was always listed, so one with no channels could not be put away.

At 860 px or less (the page's own pixels) it lies over the page while it is open. So it does, at any width, while another computer's **Screen** shows (`whole` in `sidebar.ts`): beside the sidebar that screen was a fifth smaller.

**The status bar** (`StatusBar.tsx`) is drawn only while the sidebar is not beside the page. It holds the button that shows the sidebar, plan limits, the assistant's mark, Needs you and a failed save.

**The workspace** shows one of three things (`stageOf`): one channel, large; every open channel (the grid); or the start of a new one.

**Starting by typing** (`NewChannel.tsx`, `src/runtime/new-channel.ts`): the message box has the focus; under it are the project, the agent and account, what it may do, and whether it works in the project's folder or its own copy (a worktree). They are filled in from the last start, except Full access, which is chosen and confirmed each time. With another computer connected, the first choice is **which computer** (`startChannelOn`): this one unless chosen each time. There it takes one of that computer's projects, Claude Code, Codex or Gemini CLI, and what it may do. Enter starts a chat named after the message's first line, with the message as its first. The message stays in the box until the agent runs, so a start that fails loses nothing.

**Mark finished** (`src/runtime/finish-channel.ts`) stops a channel and lists it under its project's finished ones, with Undo. A message or Start brings it back. With every place taken, a new channel closes the one finished longest ago (`makeRoom`, which everything that adds a channel asks: the menus, Session history, tasks, Round Tables, bots and their routines, phones, linked computers and the connector); its conversation stays in Session history. One that leads a Round Table is never closed this way.

**Changes** (`ChangesPanel.tsx`) lists the files changed in a large channel's folder beside it, and opens the Changes page on one.

## Choices worth keeping

- What the sidebar remembers (hidden, folded, order, finished, grid, the names it gave) is in the window's `localStorage` under `trace-sidebar`, not in the saved workspace: an older Trace refuses a workspace field it does not know, and to it a finished channel is an ordinary stopped one.
- The window tells the host which channels are finished (`channelsDone`): a bot's routine is then not skipped for want of a place, and phones and linked computers put those channels away as the sidebar does (`RemoteChannel.finished`). They cannot mark one finished themselves.
- A channel that waits for the person raises a notice as well as standing under Needs you, unless its tile is on screen. 1.99.0 drew none while the sidebar was shown, since Needs you said the same; the owner wants to be told when they are needed (2026-12-25). A failure is still only read out then.
- The Claude Code and Codex channels a new install starts with are still there. Dropping them, now that typing starts one, was left for later.

## With the other parts of Trace

| Part | In the sidebar |
|---|---|
| Bots | A line for each project's team, their questions under Needs you, their page among the pages. Their chats are no channels, so a bot has no row of its own; one with a folder of its own is in no project |
| Bots in a window of their own | Bots among the pages, or a bot's row under Needs you, brings that window forward |
| Other computers | A row each, with its channels under it when asked for, and its channels and bots that wait under Needs you. Its page keeps its own views and its own **Channel** button. New channel starts one there when that computer is chosen |
| Round Tables | One row, the lead's |
| A project's copies (worktrees) | Under the project they came from |

The owner chose the bot line, the other computers' channels and bots, and starting on another computer on 2026-12-24.

What starting on another computer leaves out, because that computer takes none of it from another: an account (it uses the one a new channel there would), a copy of its own, and added agents (that page draws no chat for them yet). A level that cannot be set there starts nothing, and a channel that could not start is closed again.

Another computer's bots are read every 30 seconds while Trace's window shows (`src/runtime/linked-bots.ts`): the small list of chats that run, and `GET /api/bot-asks` for lessons, skills and problems, which a Trace up to 1.98.0 does not answer, so only its bots' waiting chats are listed. They give no desktop alert.

## The same for every agent

Claude Code, Codex, Gemini CLI and added agents share all of it. A project's bot line and another computer's channels count every agent's; `GET /api/bot-asks` exists because the list of chats leaves Gemini CLI bots out, which have none. They differ where they did before: each agent offers its own permission levels, and an added agent other than Hermes has no account profiles.
