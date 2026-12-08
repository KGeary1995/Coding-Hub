# Settings and Agent setup: inventory and proposed grouping (December 2026)

What Trace 1.64.0 shows today under **Agent setup** and **Settings**, read from the code (not from memory), and the one Settings area the three proposals in this folder (`index.html`) are built on. Labels and copy are quoted as they are on screen.

Sources: `src/components/screens/AgentSetup.tsx`, `src/components/shell/Topbar.tsx` (`SETUP_VIEWS`, `INSIGHT_VIEWS`), `src/components/FeaturePanel.tsx`, `src/components/HubPanels.tsx` (`SettingsPanel`, `ConfigurationPanel`, `MemoryPanel`), `shared/settings-index.ts` (sections and the Find a setting index), `src/state/simple-mode.ts`, `src/components/AccountsPanel.tsx`, `src/components/agents/*`, `src/components/RulesPanel.tsx`, `src/components/TracePlugins.tsx`, `src/components/AccessibilityControls.tsx`, `src/components/PhoneAccess.tsx`, `src/components/OtherComputers.tsx`, `src/components/DeviceSync.tsx`, `src/components/UpdatesPanel.tsx`, `src/components/RuntimeBackupPanel.tsx`, `src/components/WorkflowCenter.tsx` (`Support`), `src/components/CrashDiagnostics.tsx`, `src/components/EngineHealth.tsx`, `src/components/EventHooksCard.tsx`, `src/components/VSCodeCard.tsx`, `src/components/WorktreeManager.tsx`, `src/components/StartStepSettings.tsx`, `src/components/screens/LinkedSettings.tsx`.

## Counts

| | Today |
|---|---|
| Ways in | 3 on one screen: the top bar's **Agent setup** menu (7 entries), Agent setup's own left list (the same 7 areas, 240 px), and Settings' list of sections (6 tabs, 208 px, wrapping into a row of pills at 1180 px or narrower) |
| Pages | 12: 6 Agent setup areas + 6 Settings sections |
| Pages called "Agents" | 2: Agent setup → **Agents** (custom agent definitions) and Settings → **Agents** (engines on/off and what agents may do) |
| Settings that Find a setting knows | 51 (`SETTINGS_INDEX`): General 13, Agents 18, Alerts and budget 5, Phone and computers 6, Backup and data 2, Updates and support 5, beside every section 1 (Show advanced tools). Find a setting does not search the six Agent setup areas. |
| Advanced only | 6 entries in the index (WebGL, other channels' tools, Event hooks, Local engines, Managed Git worktrees, Model pricing) plus 3 whole areas hidden from menus while Show advanced tools is off: Shared memory, Shared rules, MCP servers (`ADVANCED_VIEWS`; AI coaching and Verification profiles too, under Insight) |
| Saved with **Save preferences** | 28 preferences in 4 sections (General, Agents, Alerts and budget, Phone and computers: the `fields` in `SETTINGS_SECTIONS`) |
| Applied at once | Everything else: Display and keyboard, Show advanced tools, Phone access, Other computers, Sync now, VS Code, Event hooks, Updates, Backups, every Agent setup area (each has its own buttons: Save server, Save and apply, Pin, Save handoff, Add profile…) |

So one screen can show the top-bar menu, the Agent setup list and the Settings tabs at once, and a person must know which half of a page needs **Save preferences** and which half has already acted.

## Today, as grouped

Type: **switch** is a check box today; **number**, **text**, **select**, **segments** are fields; **list** is a list of things with their own buttons; **action** is a button. *Save* = needs Save preferences; *at once* = acts when changed. *(adv)* = shown only with Show advanced tools.

### Top bar
- **Insight** menu: Usage, Session history, Files, Search, AI coaching *(adv)*, Verification profiles *(adv)*. Not part of this redesign.
- **Agent setup** menu: Accounts & connections, Agents, Shared memory *(adv)*, Shared rules *(adv)*, MCP servers *(adv)*, Skills & plugins, Settings. Shown as a tab while one of its views is open.

### Agent setup (left list, 240 px, "Agent setup"; footer: Trace and Electron versions, the data folder)
1. **Accounts & connections** — "Sign in to the CLIs, and choose a Claude account for each channel." Status in the list: "*n* of *m* connected".
   - Command-line tools (list): Claude Code, Codex, Gemini, GitHub; each "Connected through local CLI" / "Sign-in needed" / "CLI installation needed", **Connect**, **Installation guide**, "CLI details & login command" (fold). At once.
   - Claude account profiles: "New Claude profile name" (text) + **Add Claude profile**; "Claude profile to connect" (select: "Default · existing CLI login", named profiles); "Profile display name" + **Rename profile**; **Connect Claude profile** / **Reconnect Claude profile**; "Read the profiles guide". At once.
   - The account login terminal (the CLI's own sign-in, inside the page); **Cancel login**.
2. **Agents** — "The coding agents your channels can run. Add any command-line agent, and Trace starts it in a channel like the built-in ones."
   - **Add an agent**: "Program" (text, "aider, goose…") → Trace drafts the definition with Claude Code; **Fill in the form myself**.
   - From a list: "GitHub repository" (text, owner/repo) + **Get it** / **Look at it**; topic `trace-agent`.
   - Ready-made (list): Hermes Agent ("Nous Research's agent: one sign-in for Claude, GPT, Gemini and other models…") with **Add** / "Added".
   - Your agents (list, count): each agent "On" / "Off" / "Needs a fix", **Turn on**, **Edit**, remove (with a confirm step).
   - Built in (list, read only): Claude Code, Codex, Gemini, each one line.
   - The agent form (Form | JSON): Name, Colour, Program, "Always start it with", Test start, Model (argument, list, list command), Permissions ("It has flags for how much it may do without asking"), Needs you and Done (notifications, patterns, "Quiet seconds that mean it finished"), Shared memory and channel tools ("How it takes MCP servers"), Extra instructions, Chat and Round Tables (ACP), More (continue a conversation, environment). Saved with its own button after a confirmation.
3. **Shared memory** *(adv)* — "Decisions, checks and remaining work, carried between Claude Code and Codex channels." Status: "On for every project" / "Off".
   - Project and sync: "Shared project key" (text, applied after a pause), **Use automatic key**, "Show automatic notes"; Google Drive for desktop status, **Sync now**; **Enable memory for both CLIs** → Review memory installation → **Install local memory server**.
   - Pinned decisions (list, **Pin**, **Retire**), Open items (list, **Add**, **Resolve**), Handoffs (search, list, **Save handoff**, **Revise as a new handoff**, Conflicting handoff: **Keep both versions**).
4. **Shared rules** *(adv)* — "One set of project instructions for Claude Code and Codex." Editor "Your shared instructions" (**Use example rules**, **Reload saved rules**), "Apply to projects" (list, **Add project**, **Remove**), **Save and apply**; "When they take effect: Restart running channels after applying changes."
5. **MCP servers** *(adv)* — "The servers Claude Code and Codex use; restart channels after a change." Project select, servers list, **Add server** (Engine, Scope User/Project, Transport stdio/HTTP, Server name, Executable, Arguments, Environment variable names, Server URL, **Save server**), remove with confirmation. At once.
6. **Skills & plugins** — "The instructions, skills, plugins and hooks your local agents can use." Local extensions list (read only, "Inspect a local extension"); **Trace plugins**: **Link a folder**, **Install from GitHub** (repository, "Branch, tag or commit", **Preview**), **Check for updates**, on/off per plugin, Runs, Browse (topic `trace-plugin`).
7. **Settings** — the six sections below.

### Settings ("Choose a section, or type what you are looking for."; **Find a setting** in the heading; **Show advanced tools** under the section list, at once)

**General** — "How Trace looks, and what it does when it opens and closes."
- Display and keyboard (at once): Interface scale (select 80/90/100/110/125%), Information density (Comfortable/Compact), Higher contrast (switch), Keyboard shortcuts (list: `Ctrl+1…8` focuses a channel, `F1` opens help, `Ctrl+=`/`Ctrl+-`/`Ctrl+0` scale, `Ctrl+Shift+F` searches local context, `Ctrl+Shift+P` opens commands, `Tab` follows focus).
- Terminal (Save): Terminal font size (number 10–22), Smaller on a laptop's screen (switch), Enable terminal WebGL acceleration *(adv; "Restart Trace after changing it.")*.
- Starting and quitting (Save): Keep running when the window is closed; Open Trace when you sign in; Ask before quitting while other devices use this computer; Keep channels running after Trace quits ("Applies to channels started after saving."); Keep chats running after Trace quits too (only while the previous one is on); Start channels again when Trace opens; How this works.

**Agents** — "What agents may do by themselves, and the tools Trace gives them."
- Engines you use (Save): Use Claude Code, Use Codex, Use Gemini CLI (+ a warning when all are off that points to "Agent setup → Agents").
- What agents may do (Save): Let agents run safe commands without asking; Suggest your next message after each reply; Also in Codex and Gemini chats; Open a pull request when a task is ready for review; Watch each task's pull request; Clean up finished work by itself; Check the project after each agent turn; Set up new worktrees before their agent starts; Let agents see and message other channels *(adv)*; Let agents read and update Tasks; How this works (seven paragraphs).
- Shared memory (Save): Automatic shared memory for every project.
- VS Code (at once): install the extension, "Connected".
- Event hooks *(adv, at once)*: When (select), Program (full path), Arguments, **Add event hook**, **Test**.
- Local engines *(adv, read only)*: each CLI's version, model flag, permission modes, resume, config overrides.
- Managed Git worktrees *(adv, at once)*: list, **Remove clean, unbound worktree**.

**Alerts and budget** — "When Trace tells you something, and how much you want to spend in a day." (Save)
- Desktop notifications (switch); Daily token budget (number); Daily cost budget in USD (number); Warn at this share of a budget or plan limit (%) (number 50–99); Model pricing *(adv; table: Model ID, Input, Output, Cache read, Cache write; **Add my own rate**)*.

**Phone and computers** — "Use Trace from your phone, and share settings and channels between your computers."
- Phone access (at once): "Allow paired phones to read and type into channels" (switch), the Tailscale steps (Tailscale, HTTPS on your tailnet, **Set up Tailscale HTTPS**, **Pair a phone** with code and QR), Paired phones (list: **Send test alert**, **Remove**, "Can start and stop agents" switch).
- Google Drive folder (Save): Local Drive folder (path + **Choose folder**), Drive folder ID ("For reference only."), Sync settings, rules, templates and usage between computers (switch).
- Sync between computers (at once): this computer, other computers, last sync, **Sync now**, conflicts (**Keep this computer's**).
- Other computers (at once): linked computers (**Open**, **Unlink**, **Link** with a code), "Link this computer from another one" (**Show link code**), "Let my other computers start Trace here" (switch), Share this screen: "Let linked computers see and control this screen", "Also control apps running as administrator".

**Backup and data** — "Copies of what Trace keeps on this computer, and where it keeps it." (at once)
- Local backup and recovery: Include session output logs (switch), **Create local backup**, **Import and restore backup**, backups list (**Export backup**, **Restore verified copy**, **Delete backup**), **Restart with restored data**.
- Local storage (read only): SQLite database, Session output, Retention.

**Updates and support** — "This copy of Trace: its version, its updates, and reports for when something goes wrong." (at once)
- Application updates: Automatically check for and download stable releases (switch); Install a downloaded update when Trace quits (switch); **Check for updates**, **Restart and install**, **Open downloads page**.
- Running application (read only): Version, Executable, Application folder, Active local data; Application stability & crash diagnostics (fold).
- Export a support report (engine select, Claude profile select, **Export diagnostic report**); Release integrity (**Check running executable signature**; signing setup notes).

**Save bar** — "Save preferences", "Unsaved changes", "Also in …", **Discard**, sticky at the foot of the section; shown in General, Agents, Alerts and budget, and Phone and computers.

### Settings that live elsewhere (not part of this redesign)
- A channel's own settings (tile → Settings): Claude account profile, model, permissions, managed worktree, **Start in order** step (Step, Command to type once it starts, First request, Next step waits until this channel shows, Wait at most) — `StartStepSettings.tsx`.
- A linked computer's channel settings (`LinkedSettings.tsx`): Name, Permissions, Model, Reasoning effort.
- The phone app's Settings (shares `shared/settings-index.ts`).

## Problems this inventory shows
1. Two menus and a list lead to the same seven places, and Settings is one of those places with a second list inside it.
2. "Agents" means two things; turning Claude Code off is in Settings → Agents, turning Hermes Agent off is in Agent setup → Agents.
3. An engine is spread over four pages: its on/off (Settings → Agents), its sign-in and profiles (Accounts & connections), its version and flags (Settings → Agents → Local engines), its permissions and suggestions (Settings → Agents → What agents may do).
4. "What agents may do" mixes permissions (safe commands, Tasks and channel tools) with task automation (pull requests, cleanup, checks, worktree setup).
5. Half the settings save at once and half wait for Save preferences, in the same section.
6. Find a setting finds nothing in the six Agent setup areas.
7. Show advanced tools hides whole areas, and its switch stands loose under a list.

## Proposed grouping (one Settings area, one list)

The top bar's **Agent setup** menu becomes one **Settings** button (the gear); Agent setup's list goes. Every area below is a section of Settings, in one list, found by one search. Every setting saves when changed and says "Saved" beside itself; a setting that needs a restart says so beside itself with **Restart now**; a setting that only reaches new channels says "New channels use this."

| Group | Section | What is in it (from today) |
|---|---|---|
| Agents | **Agents** | Every agent in one list — Claude Code, Codex, Gemini CLI (built in), Hermes Agent and any added one — each with its on/off (today "Use Claude Code"… and custom agents' **Turn on**), its sign-in state and version (today Local engines); **Add an agent**, Ready-made, shared on GitHub. What agents may do: run safe commands without asking, suggest your next message (and in Codex and Gemini chats), read and update Tasks, see and message other channels *(adv)*. |
| | **Accounts** | Sign-ins for Claude Code, Codex, Gemini CLI and GitHub; Claude account profiles. (Option B folds each agent's sign-in into the agent itself and keeps GitHub here as "Connections".) |
| | **Memory and rules** | Automatic shared memory for every project; Shared project key; Install local memory server; the notes themselves (Pinned decisions, Open items, Handoffs) open from here as a page; Shared rules (editor, Apply to projects). |
| | **Tools** | MCP servers; Skills (local extensions); Trace plugins; VS Code; Event hooks *(adv)*. |
| | **Tasks and checks** | Check the project after each agent turn; Set up new worktrees before their agent starts; Open a pull request when a task is ready for review; Watch each task's pull request; Clean up finished work by itself; Managed Git worktrees *(adv)*. |
| Trace | **Phone and computers** | Phone access and paired phones; Other computers (linked, link code, start Trace here, share this screen); Sync between computers (Drive folder, the sync switch, Sync now; Drive folder ID *(adv)*). |
| | **Alerts and budget** | Desktop notifications; Daily token budget; Daily cost budget in USD; Warn at this share; Model pricing *(adv)*. |
| | **Appearance and keyboard** | Interface scale; Information density; Higher contrast; Terminal font size; Smaller on a laptop's screen; terminal WebGL *(adv, restart)*; Keyboard shortcuts; **Show advanced tools** (moved here from under the list: it changes what Trace shows). |
| | **Starting and quitting** | The six switches of today's Starting and quitting, and How this works. |
| This computer | **Updates and support** | Application updates; Running application; crash diagnostics; Export a support report; Release integrity. |
| | **Backup and data** | Local backup and recovery; Local storage. |

11 sections in three groups replace 12 pages in two lists and a menu. The two "Agents" become one. Find a setting searches every section, Agent setup's included.

### What is new or changed in the mocks (needs a decision before building)
- **A switch** (a sliding on/off) for settings that save at once. Midnight has only the check box; a switch is the usual mark of "this acts now". It would be a new shared part in `src/ui.css` and the README (section 3), drawn from the existing tokens (outline `--tr-line-control`, on `--tr-accent-solid`).
- **"Saved"** beside a changed setting (12 px, `--tr-success`, with a tick), for 2.5 seconds; read out politely.
- **Option B shows "Model for new channels"** per agent. **It does not exist today** (the model is chosen per channel); it is drawn to show where it would sit, marked "New". Drop it if it is not wanted.
- **Option B splits "Also in Codex and Gemini chats"** into one switch on each of the two agents; today it is one preference for both (`suggestRepliesOthers`). Keeping one preference, B would show the same switch on both pages.
- **The memory notes** (decisions, open items, handoffs) are content, not settings: the mocks open them as their own page from Memory and rules (and from Needs you, as today), rather than drawing them inside Settings.
- **Show advanced tools** keeps its meaning (simple mode), but moves into Appearance and keyboard, and advanced settings carry a small "Advanced" mark where they are shown.
