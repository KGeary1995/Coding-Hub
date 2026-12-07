# Hermes Agent in Trace

Status: built on branch `feat-hermes-engine` (on `feat-hermes`), not released. The owner decided on 2026-12-06 that Hermes Agent (Nous Research, checked with v0.23.6 on Windows 11) replaces their Codex and Gemini subscriptions, and asked for parity with Claude Code and Codex: "Everything we have for Claude/Codex, we should have for Hermes." This page says what Trace does with Hermes, how, what it could not do, and why. The ready-made agent itself (adding it, its definition, what its ACP server did when first checked) is in [custom-agents.md, Ready-made agents](custom-agents.md#ready-made-agents).

## The design: a custom agent with an engine's depth

Hermes runs as the ready-made custom agent `hermes` (`engine: 'custom'`, `agentId: 'hermes'`), not as a fourth built-in engine beside `claude`, `codex` and `gemini`. Everything a custom agent already gets keeps working (terminal and chat channels, Round Table seats, the phone, linked computers, scheduled jobs, Tasks), and the places below go further for this one agent. `shared/hermes.ts` (`isHermesConfig`, `isHermesChat`) is where they ask.

Why not a built-in engine:

- A built-in engine means about 240 engine branches in some 80 files (custom-agents.md, Idea), plus a new `engine` in every zod schema that reads channel configs. An older Trace on a linked computer or phone, or a workspace and presets read by an older version, would refuse `engine: 'hermes'`; `custom` is read everywhere already.
- The custom-agent path already has the ACP chat (`AcpStream`), the model list over ACP, the per-run usage records and the native confirmation of the exact command, which keeps the person in control of what Trace runs.
- Where a channel's engine matters to the person, Hermes has its own: usage records are `engine: 'hermes'` (a usage engine, not a channel engine), so the Usage page, Today, the chart, the engine split, budgets, the phone and sync treat it as an engine of its own.

The agent id is the catalog's: a definition saved under another id is an ordinary custom agent and gets none of this.

## Parity with Claude Code and Codex

| Feature | Claude Code / Codex | Hermes | Notes |
|---|---|---|---|
| Per-run usage (Sessions) | Built | Built | A chat's tokens per turn (the ACP prompt response's `usage`), at the model the session reports. A terminal's runs are listed; its tokens come from the day's totals only. |
| Day totals, chart, Today, engine split | Built (CLI logs) | Built | From Hermes' own `state.db`, so use outside Trace counts and survives restarts (below). |
| Sync to other computers, per-model totals | Built | Built | `AI-Coding-Hub-Sync/usage/<id>.hermes.json` with `models`. |
| Cost | Published prices | Built, with limits | Trace's price table by the model behind the ID; "unpriced" when unknown (below). |
| Plan limits | Built | Partial | `hermes usage --json` for the provider Hermes uses. Nous Portal, AWS Bedrock and `auto` have no usage endpoint: Usage says so. Nous credits show only inside a Hermes session (`/usage`). |
| Suggested replies | Claude's own; Codex/Gemini one-shot | Built | Hermes' one-shot mode on a free model with no tools (below). |
| Side questions | Built | Built, not read-only | ACP `session/fork`. Trace declines what the copy asks about, but Hermes runs the shell commands it does not find dangerous without asking (below). |
| Context meter | Built (Codex window; Claude used only) | Built | `usage_update { used, size }`. |
| Handoff near the limit, compaction | Built | Built | Asked at 80%; compacted with Hermes' `/compress`. |
| Chats kept in the background runner | Built (opt-in) | Not built | Reasons below. A Hermes chat continues its conversation after a restart (`session/load`). |
| Subagent activity | Claude only | Impossible over ACP | Hermes sends only the `delegate_task` call and its result (below). |
| Session history and resume | Built | Built | Its sessions from `state.db`, resumed as a Hermes chat. Not searched inside, not on the phone. |
| @-mention seating | Built (1.59.1) | Built | `@Hermes`, `@Hermes-<model>`, several models, autocomplete. Desktop only (the phone has no @-seating for any agent). |
| Ask before edits | Built | Chat only | Its terminal has no such option; the tile says so. |
| Ask before commands | Built | Partial | Hermes runs commands it does not find dangerous without asking; it has no stricter setting. |
| Accounts | Built | Built | `hermes status` and `--full`: sign-in, model, provider, and the problems they report. |

## Usage

**Per run.** `TelemetryService.startCustom` records a Hermes run as engine `hermes` (`agent: 'Hermes Agent'`). A chat's turns come from the ACP prompt response's `usage` (`inputTokens` without cache reads, `cachedReadTokens`, `outputTokens`, `thoughtTokens`), each under the model the session reports when the turn ends (`agent-usage.model`), so a run on Hermes' default model is priced by what it really used. A run that reported nothing says **not reported**.

**Day totals (`DayUsage.readHermes`, `hub/hermes-usage.ts`).** Hermes writes every model request to `state.db` (SQLite, WAL, schema version 34 in 0.23.6), table `session_model_usage`: one row per session, model, billing provider, base URL, billing mode and task, each a running total (`input_tokens` without cache reads, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, `last_seen`). Its terminal, its chats (in Trace or not), its one-shot mode and its gateway all write there, and so do its side jobs, which are model requests too (`title_generation`, `approval` for its smart approvals, `background_review`). Trace opens it read only, at most every 15 seconds and only when it or its `-wal` changed, and counts what each row gained since it was last counted on the day of the row's `last_seen`, as a Codex rollout's running total is counted. A row first seen counts whole. The rows' totals are kept in `day-usage.json` (`hermes`, its days under `hermesUsed`, apart from `used`, which an older Trace would refuse whole). Only `session_model_usage` and, for Session history, `sessions` (id, title, folder, times) are read; never `.env`, `auth.json`, the messages or Hermes' own cost estimate. Nothing is read until the agent is added and turned on here (`hermesInUse` in `main.ts`).

The model is named as Hermes' ACP lists it, `provider:model` (`nous:openai/gpt-5.5`), from the row's billing provider. Where `HERMES_HOME` is set it is used; otherwise `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` elsewhere, as Hermes finds it (only the Windows path was seen). Profiles (`hermes -p`) other than the default are not read.

**Cost.** Hermes model IDs name the provider and often the maker (`nous:anthropic/claude-opus-5.5`, `anthropic:claude-opus-5-5`, `bedrock:us.anthropic.claude-opus-4-6-v1`). `modelCore` (`shared/model-prices.ts`) reduces one to the model (`claude-opus-5.5`, `claude-opus-5-5`, `claude-opus-4-6`), which Trace's published price table prices; a rate typed in Settings for the full ID comes first. A model the table does not have (DeepSeek, Qwen, Kimi, GLM and the other open models Nous offers) is **unpriced**, never guessed. A routing variant keeps its suffix and is unpriced: `:free` models cost nothing on Nous Portal, but Trace does not price a turn on one as zero from the name. The one exception is a suggested reply's tokens (Trace itself asks on a free model, below): they cost $0, so they leave the chat's run priced (`runUsage`, and `repriced` on another computer). The day's totals are unchanged. Nous Portal bills by credits and usage windows at its own rates (Hermes records an estimate from Nous' provider API, `estimated_cost_usd`, which Trace does not read), so Trace's cost for a Nous model is what the same tokens cost at the maker's API price, not what Nous charges.

**Sync.** Hermes runs go in `<machine>.hermes.json` beside `<machine>.json`, with `models`; an older Trace ignores the file's name. Other computers price them with their own rates (`repriced`).

## Plan limits

`readHermesLimits` (`hub/plan-limits.ts`) runs `hermes usage --json` every five minutes with the other checks while the agent is turned on: the account limits of the provider Hermes' model runs through, from that provider's own endpoint (no model request, no session). 0.23.6 has one for OpenAI Codex, Anthropic (OAuth windows) and OpenRouter (credits). The meters show in Usage → Plan limits and, when there are windows, in the status bar. Nous Portal, AWS Bedrock and `auto` have none (`No account usage available for provider 'nous': the provider has no usage endpoint.`), which Usage shows as a fact, not a failure, in Trace's own words ("Hermes' provider (nous) has no usage endpoint…"). Hermes' stderr is only matched, never shown: it can hold a traceback with paths, and the message reaches the phone too. Nous Portal's credits and usage windows are shown by Hermes only inside a session (`/usage` in a Hermes chat); `hermes portal info` has no balance, and Trace does not open a session every five minutes to read one.

## Chats

- **Side questions** (`side-chat.ts`, `AcpStream` `forkOf`): a Hermes chat's ACP session (its `resumeId`, kept by `keepAcpSession`) is copied with `session/fork`, which Hermes offers (`sessionCapabilities.fork`) and which copies the history only. The copy runs in Ask's mode and Trace declines every request it makes (edits, and the commands Hermes asks about), without shared memory or the channel tools. It is not read-only: Hermes runs the shell commands it does not find dangerous without asking (Permissions, below), and neither its ACP session nor `hermes acp` can choose a toolset or a read-only mode (0.23.6: `session/new` and `session/fork` take only the folder and MCP servers; its config options are the edit policy, the model and the reasoning effort). The panel and each declined request's line say so (`sideDeclined`). Its usage is its own turns; the day's totals count nothing twice, as the copy starts with no tokens. Checked live: the copy answered from the original's conversation.
- **Context and handoff**: `usage_update { used, size }` fills the tile's meter and `UsageRecord.context`. At 80% Trace asks for a handoff after a turn (`handoffRequest`), and once a note is saved compacts with Hermes' `/compress` (`AcpAgent.compactCommand`, sent only once Hermes lists it). Hermes picks the author its notes carry, so the request asks it to start the note's title with a tag made from the run's id (`handoffTag`, `[Trace 1a2b3c4d]`), and only a note since the request whose title starts with it counts as saved: another channel's handoff in the same project does not compact this one. A note without the tag is not counted; after three turns the tile says the handoff was not saved, and nothing is compacted. Checked live: `/compress` ran (with nothing to compress on a two-message conversation).
- **Suggested replies** (`chat/suggest.ts`, with Settings → "In Codex and Gemini chats too" on): `hermes -z <prompt> -m upstage/solar-mini-4-5:free --provider nous -t todo --ignore-rules --usage-file <file>` in an empty folder of its own. The model is free on Nous Portal; a sign-in without it gets no suggestion, and Trace never picks a paid model. `-t todo` leaves Hermes only its in-session todo list (no terminal, files, web or MCP tools): `-z` bypasses approvals, so its toolsets are what keeps it from acting. `--ignore-rules` leaves out AGENTS.md, its memory and skills. The tokens join the chat's usage; `state.db` holds them for the day's totals. The session Hermes saved is then archived (`hermes sessions archive --cwd <folder> --yes`: hidden from its lists, nothing deleted). Checked live: about 33 seconds and 2,000 input tokens for one suggestion. An ACP suggestion run was tried first and dropped: over ACP Hermes' toolsets come only from its config, and asked for one line it listed and read the person's project with its terminal tool.
- **Stop**: Hermes runs ACP turns in its gateway process (`hermes gateway run`), not in `hermes acp`. Killing `hermes acp` left a turn running for minutes (checked 2026-12-06). Stopping any custom agent's chat now sends `session/cancel` first (`PtyManager.terminate`).
- **Subagents**: impossible over ACP. Hermes' `delegate_task` reaches ACP as one tool call and its result (`acp_adapter/events.py` emits tool calls of the main agent only); the subagent's own steps are not sent. The tool card shows the delegation and its result.
- **Background runner**: not built. Section 10 of [background-runner.md](background-runner.md) keeps a Claude or Codex chat by replaying its journal into a new stream whose writes must match byte for byte. A custom agent's `session/new` carries Trace's MCP servers with per-run secrets (the channel tools' address), which a rebuilt stream writes differently, and its per-turn usage rows are numbered in memory (`acp:<run>:<n>`), so a taken-up run would overwrite earlier turns. Both need changes in the runner's protocol, not only in Hermes' path. A Hermes chat is continued after a restart instead (`session/load`, its last 40 messages shown again).

## Session history

Session history lists Hermes' sessions with the others (`NativeSessions.hermes` → `hermesConversations`): sessions with messages and no parent (side copies and subagents left out), not archived or hidden, with Hermes' own title and folder. **Resume in new channel** opens a Hermes chat on that session (`session/load`). Search inside conversations does not read them (their messages are not read), and phones list only Claude Code's, Codex's and Gemini's. A Hermes chat's settings keep the typed "Conversation to continue" box.

## @Hermes in a chat

In a chat's message (desktop), a leading `@Hermes` (its id) or `@HermesAgent` (its name) seats Hermes at the chat's Round Table on its default model. `@Hermes-<model>` seats it on a model (`agentsToSeatChecked`, `shared/hermes.ts matchModel`):

- The models are what Hermes offers over ACP (`agent-models`; no prompt is sent), asked once while Trace runs and kept. Hermes gets a minute to answer (`ACP_PROBE_MS`: it starts or attaches to its gateway first). A probe that gave nothing (too slow, or failed) is not kept: the message stays in the box with "Trace couldn't read Hermes Agent's models", and the next send asks again.
- Case and punctuation do not matter, and the words must appear in the ID whole and in order: `Opus-5.5` is `…claude-opus-5.5`, never `claude-opus-4-5-5`. A name that ends a model's own name wins (`sonnet-5` is `claude-sonnet-5`, not `claude-sonnet-5-5`).
- The same model through several providers (Nous Portal, Anthropic, Bedrock) goes to the provider named in the words (`@Hermes-anthropic-opus-5.5`, `@Hermes-bedrock-opus-5.5`), else Nous Portal. Different models are refused with the candidates ("@Hermes-opus could be …"); an unknown name with the closest models. The message stays in the box.
- Each model is a seat of its own, named "Hermes · Opus 5.5" (the model as typed), which later `@Hermes-Opus-5.5` messages reach; `@Hermes` reaches every Hermes seat (the host now knows a custom seat by its agent id, `TableSeatState.agentId`).
- After `@Hermes-` at a message's start, a list under the box (a listbox the box controls with `aria-activedescendant`; the box stays a textbox) shows the models what follows the dash narrows to (Up and Down, Enter or Tab, Escape). The one chosen is written back so it reads as that model (`mentionName`: `claude-opus-5.5`, or `anthropic-claude-opus-5-5` where a provider is needed).
- The phone sends a message as it is: it reaches seats already at the table, but seats no one (it has no @-seating for any agent).

## Permissions

- **Terminal** (`hermes chat --cli`): it has no setting that asks before a file edit; its approvals are for commands it finds dangerous. At Ask and Allow edits it therefore edits without asking, which the tile and its settings say, pointing to the Hermes chat. Full access adds `--yolo`.
- **Chat**: Ask is Hermes' `default` mode, which asks before each file edit, and Trace declines them. Hermes runs shell commands it does not find dangerous without asking, at every level. Its approvals (`approvals.mode` in its config.yaml: `manual`, its default and the strictest, `smart` or `off`) ask only for commands matching its dangerous-command patterns; no mode asks for every command, and no flag or environment variable sets one for a launch (`HERMES_YOLO_MODE` only loosens). Trace does not change Hermes' config. The chat's permission help says this.

## Accounts

Accounts & connections runs `hermes status` (sign-in, model, provider) and `hermes status --full` with the program the person confirmed for the agent (as plan limits do; not whichever `hermes` PATH finds first), and shows under Hermes what that reports wrong: Nous Portal's entitlement line as Hermes words it ("Your Nous Portal account has no usable paid credits…", credits exhausted, paused, no paid access) and, when Hermes' model runs through AWS Bedrock, that a Bedrock chat failing with `pip install "botocore[crt]"` is Hermes' own Python missing a package. Neither `hermes status` nor `hermes doctor` checks Bedrock's package itself, so Trace cannot tell whether it is missing; the failure shows in the chat as Hermes' reply.

**The owner's setup on 2026-12-06** (reported, nothing changed): Hermes' default model is `auto:anthropic/claude-opus-4.6` through AWS Bedrock, which failed asking for `botocore[crt]` (fix in Hermes: `hermes model` to pick a Nous Portal model, or install the package into Hermes' Python). `hermes status --full` had reported that the Nous Portal account had no usable paid credits; on the later check it reported managed tools available and no such line.

## Unverified

- The Mac and Linux paths (`~/.hermes`); profiles other than the default.
- Plan-limit meters with windows (no provider on this computer has a usage endpoint signed in; only Anthropic answered, through Hermes' Anthropic OAuth, which is not its provider here).
- A Hermes seat at a Round Table end to end, and the handoff and compaction on a long conversation.
- Whether quitting Trace (rather than stopping a channel) leaves a Hermes turn running in its gateway.
- Whether `-z` stops its turn when Trace stops it at the 60-second limit.
