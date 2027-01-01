# The Trace connector: security design

Status: **built, and in Trace from 1.97.0 as a hidden preview.** The owner reviewed the design on 2026-12-24 and, later that day, widened it: the first version must let them **control** Trace from Claude Duet or ChatGPT's Dot on a phone, not only read (section 13, decision 5). Steps 2 to 4 of section 12 are built: `relay/`, `electron/services/connector/` and Settings → Phone and computers → Assistants, which shows only on a computer with a file named `connector-preview` in Trace's storage folder. Two security reviews are done, the second over messages and control; what they found is fixed or listed in section 11. On 2026-12-24 the real Claude Duet and Dot each signed in to the published relay and listed a made-up channel. **Neither has used the reading or control tools yet.**

## 1. What it is for

An assistant that runs in the cloud (Claude Duet, OpenAI's dots) can see what the agents in Trace are doing, hand them work, and start, stop and open them. It does that through a **connector**: a remote MCP server the person adds to their Claude or ChatGPT account.

**Goals**
- List channels, read replies, wait for a turn to end, send a message, start, stop and open channels, list and add tasks.
- Nothing on the computer is opened to the internet.
- Safe by default: a new install, a new project and a new assistant each start with no access.
- Every limit that matters holds in Trace itself, also when the relay or the assistant is against us.

**Never, whatever is approved**
- Answer an agent's approval prompt, or a Trace confirmation.
- Change a channel's permission level, model or folder, or close or delete one.
- Read or change settings, shared rules, memory, bots, routines, files, Git, screens or other computers.
- Reach a plain terminal channel: text typed there is a command.
- Type into any terminal, an agent's too: a message there ends in Enter, which could answer a question drawn a moment before Trace notices it.
- Write to a Round Table: it takes a message as the person's own word, such as an answer to a blocked builder or a plan sent back.

## 2. The parts

```text
Claude / ChatGPT ──HTTPS, OAuth──►  relay (a Worker in the person's own     ◄──WebSocket, dialled out── Trace
(their servers)                     Cloudflare account + one Durable Object)                         (policy, approvals)
```

- **Relay:** checks the assistant's sign-in and passes a call to Trace. It makes no decisions about channels and keeps no messages.
- **Trace (host process):** decides everything: which projects, which channels, which tools, and whether an action needs the person's yes. New service `electron/services/connector/`. The window gets states and approvals through `handle()` like any other page, never a key.
- **The person:** approves an assistant once, and by default each thing it does.

Trace dials out, as the relay cannot reach the computer. Closed or asleep, the assistant is told "Trace cannot be reached". Nothing is queued to run later.

## 3. Who is trusted with what

| Party | Trusted to | Not trusted to |
|---|---|---|
| The person, at the computer or on a paired phone allowed to steer | Approve what assistants ask for. At the computer only: approve assistants, projects and levels | |
| Trace's host process | Enforce every rule here | |
| Relay | Carry calls; check sign-in | Decide access; keep content; be uncompromised |
| Cloudflare | Run the relay | It could read what passes through (section 8) |
| Assistant (Claude, ChatGPT) | Ask | Be right about what the person wants: it reads mail and web pages |
| An agent's replies | | Be free of instructions meant for the assistant |

## 4. Signing in an assistant

OAuth 2.1 with PKCE (S256 only), using Cloudflare's `@cloudflare/workers-oauth-provider`, pinned to an exact version. Its two published advisories (2025-05-01: PKCE downgrade, redirect address not checked) are fixed from 0.0.5; the current version is 1.5.0. Both are covered by our own tests too.

There is no password to guess or steal. Approval needs the person **at Trace**:

1. In Trace, **Connect an assistant** opens a 5-minute window. Outside it the relay refuses every sign-in page, so nobody else can even ask.
2. The person adds the connector in Claude or ChatGPT, which opens the relay's sign-in page. The page names the assistant and the address it returns to.
3. **Trace shows an 8-digit code, and the person types it into that page.** Not the other way round: a stranger who opens the page in those five minutes cannot see Trace's screen. Five wrong tries close the window (so a stranger who opens the page in those minutes can spoil a sign-in, not finish one). The code works once, and Trace checks it, not the relay.
4. Trace adds the assistant to its own list, with no project.

Rules:
- **Only Claude and ChatGPT.** The relay offers no registration. It takes an assistant only by the address of the document its maker publishes about it (a Client ID Metadata Document, on `claude.ai/oauth/` or `chatgpt.com/oauth/`; both makers document this), and reads no other address.
- **Return addresses** are an exact list, each for its own maker: `https://claude.ai/api/mcp/auth_callback`, `https://chatgpt.com/connector_platform_oauth_redirect`, and `https://chatgpt.com/connector/oauth/<id>`. No loopback address, so a program on the computer cannot sign itself in. That refuses Codex and Claude Code on the computer too, which have Trace's own channel tools. Anything else is refused and never redirected to.
- **The page** cannot be framed, uses a single-use browser-bound form token, and shows names from the assistant as escaped text.
- **One sign-in for each maker.** Connecting Claude again replaces the earlier Claude, and starts with no project.
- **Records** are in the relay's own Durable Object, not Workers KV: a used code or an ended sign-in is gone everywhere at once, and the free daily allowance is larger.
- **Tokens:** access 1 hour; refresh rotates on use, ends after 30 days unused and after 90 days in any case. The relay stores hashes only. A token is good for this relay's address alone.
- **Scopes:** one, `trace.read`, to reach Trace at all. A second one for messages was planned and dropped: the relay would have been the one to check it, and what an assistant may do is decided by Trace's own list, per project, whatever a token says.
- **Trace keeps its own list.** Each call carries the grant's id, and Trace refuses one it does not know. So **Disconnect** in Trace works at once, also if the relay does not hear of it. Trace gives the relay that list each time it connects, and the relay ends every other sign-in.

## 5. The computer and the relay

- Trace makes an **Ed25519 key pair** for the connector. The private key is stored only as `safeStorage` encrypts it; where the computer cannot encrypt, the connector cannot be turned on. It is left out of backups, sync and logs.
- The relay is deployed with the **public** key only. Someone who reads the relay's settings cannot pose as the computer.
- On connecting, the relay sends 32 random bytes. Trace signs them with the relay's host name and a purpose string. The relay accepts one answer, within 30 seconds by its own clock, so the signature needs no time of its own.
- Trace connects only to the one saved `https` host, with normal certificate checks and no redirects.
- One computer per relay in the first version. A newer connection with the right key replaces the older.
- Every call has an id and a deadline. Trace refuses a repeated id and a late call. Messages over 256 KB close the connection, and every body goes through a strict zod schema.

## 6. What Trace allows

**Projects first.** Each project is **Off** (the start), **Read** or **Read and control**, per assistant. New channels in an allowed project are covered, so daily new chats need no extra step. A project covers its own folder and the worktrees Trace made from it. A channel in a folder **inside** a project is not covered, as that may be a project of its own. The home folder and any folder `remoteGuard` refuses cannot be turned on.

**A channel is left out** when it is a plain terminal, a custom agent, a Round Table with either at it, a bot's chat, or in no allowed project. The assistant is not told that it exists.

**Accounts.** The person can keep an assistant to some accounts, such as Work and not Personal (**Only agents on the accounts I choose**; off at first). It is then not told of a channel on any other account, of a Round Table with one seat there, of a channel whose account Trace cannot tell, or of the tasks of such channels, in any project; and it opens channels only on those. An account added later stays off until it is chosen. An account is Claude Code's, Codex's or Gemini CLI's own sign-in (**Default**, or the Claude account with the same sign-in) or one added under Accounts. The assistant is given its name and a random id, never the email.

**A reply is given only if it was written in a shared project.** A conversation keeps its replies when its channel moves to another folder, so Trace looks at the folder each reply was written in: a shared project, or a folder in it with no other known project or repository between. What is left out is counted, not shown.

**Tools**

| Tool | Needs | Notes |
|---|---|---|
| `list_channels` | Read | An id, CH number, name (as on the channel's tile), agent, account, access, state (working, idle, waiting for the person, stopped); the projects, with ids; and, where it may control a project, the accounts it may open a channel on, with ids. A project's name, not its path |
| `read_channel` | Read | The last 1 to 5 replies, at most 20,000 characters together; the start of the oldest is what is left out |
| `wait_for_channel` | Read | At most 45 seconds a call and 3 at once; the assistant asks again. Answers at once when the agent is not working. What it may see is checked again when the wait ends |
| `list_tasks` | Read | At most 50, open ones first. The first 1,000 characters of the details and the last 1,000 of the notes |
| `send_message` | Control | One running **chat**, at most 4,000 characters. An agent in a terminal, or a Round Table, can be read, started and stopped, not written to; `list_channels` says which take messages |
| `start_channel`, `stop_channel` | Control | A started channel goes on with its conversation |
| `open_channel` | Control | A new Claude Code, Codex or Gemini CLI chat in a project, at the level a new channel has (Allow edits), and started. On the account it names, else the one a new channel of that agent has; the card says which. One that turns out to have Full access, or to be on another account, is not started |
| `add_task` | Control | Goes to To do, marked with the assistant's name. Never sent to an agent by itself |
| `check_request` | Read | What became of a request: waiting, under way, done, failed, declined, expired or withdrawn; the assistant's own only |

There is no tool to answer an agent's prompt or change its level. Each tool says whether it only reads (`readOnlyHint`) or can undo work (`destructiveHint`), so Claude and ChatGPT can ask as well. Trace does not rely on that.

Channel ids are random and belong to one run, so an approved message cannot reach another run or agent. The CH number is for the person's words only ("stop channel 3"); no tool takes it.

**Approving.** By default every action waits for the person: a card over whatever page is open in Trace, an alert, and the same on paired phones with **Can start and stop agents**. It shows the assistant's name, the channel, its agent, account and permission level, what it is doing, and **the whole text**, with two buttons that name the act (**Send**, **Don't send**). It is in memory only, single use, bound to what was shown, and expires after 10 minutes. Trace looks again when the person says yes: another run, a prompt that opened, a changed level or a project turned down stops it, and says why. An assistant or an agent can never answer it. One card shows at a time, and its buttons wait a second once it is drawn or has moved, so a click meant for something else does not answer it.

**Don't ask me.** A project under Read and control can be set to go without asking, from Settings, at the computer. It is the project's **Asks me** menu (from 2026-12-25; a switch before). Trace says what that gives up and asks for a yes before it takes effect, and it ends by itself after 7 days, or when the project is turned down.

**Full access channels** can be read if their project allows it. An assistant may message or start one only when the person turned on **May act on agents with Full access** for that assistant (off at first for every one). An agent there acts without asking, so the person's yes is the only check left, and its card says so. **Don't ask me** does not cover it by itself. The person can choose **Doesn't ask, Full access too** in the same menu, one project at a time: the owner asked for fewer approvals (2026-12-24). It ends with the same 7 days, and at once when **May act on agents with Full access** or the project is turned down. With it on, nothing stands between what the assistant writes and the computer: the question before it says so, and a line under the projects while it is on. The level is the highest of any seat's, as saved and as it runs.

**Works without me** (from 2026-12-26) is one switch for each assistant, off until the person turns it on at the computer and says yes to what it gives up. While it is on, the assistant acts without a yes in every project it has under Read and control, also ones given later, and on agents with Full access. It has no 7-day end: it lasts until it is turned off, the assistant is disconnected or its sign-in's 90 days are over. The menu of each project and **May act on agents with Full access** are hidden meanwhile and come back as they were. Turning it off counts at once, also for a message on its way in. Everything else stays: only the projects and accounts chosen, no answering an agent's own question, no raising a level, no messages to terminals, the hourly limits, the log and **Pause**. A new channel that turns out to have Full access is still not started by `open_channel`.

**How a message arrives.** Trace, not the assistant, writes the first line: `[Message from Claude through the Trace connector: written by the assistant, approved by the person]`, or, without asking, `[… an assistant the person lets write here, not the person’s own words]`. The text always follows on its own line, so it cannot start a slash command or `!` shell line. Control, escape and invisible characters are removed before the person sees it, so what is shown is what is sent, and it cannot end a paste early or press a key. A text with an `@` that could start a file's name is refused, in tasks too: Claude Code puts such a file into the conversation without asking, past the agent's level (seen with 2.1.354; not tried with Codex and Gemini CLI, which get the same rule). Long gaps are closed up and the length is shown, so an end far below is not missed. A channel waiting for the person takes no message. Everything is looked at once more at the moment the message goes in, so **Pause** a moment before still stops it.

**Not through another agent.** With **Let agents see and message other channels** on, an agent could read or write to channels of any project, and so be an assistant's way there. While a connected assistant may control an agent's project, that agent reaches only channels the assistant may use too, and writes only to chats it controls. To one at Full access it writes only while every such assistant may do so there without asking the person (**Doesn't ask, Full access too**, or **Works without me**), so that no agent is a way past a yes the person still gives (from 1.128.0, the owner's decision of 2026-12-31; before, never). The same holds for bots (from 1.128.0, the owner's decision of 2026-12-31; before, such an agent reached none): only those of a project the assistant controls (one that works in any Git worktree of it is that project's, as on the Bots page, from 1.128.1; but where that worktree is given to the assistant as a project itself, its own access decides, and **Off** there counts as not given), on an account it may use, that take messages from channels, and what they are sent runs at Ask and is handed on to no other bot. One the person let change files for agents does so only while every such assistant acts in that project without asking (from 1.129.0) ([bots.md](../bots.md#26-agents-in-channels-message-the-projects-bots)). A run that took the assistant's message keeps that limit until it ends, also when the project is turned down. Files, commands and the network stay under the agent's own permission level.

**What goes out.** `redactOutgoing` runs over replies and tasks, which catches known shapes of keys and not every secret. It runs before a text is cut to length, and after invisible characters are taken out, so neither leaves half a key. When something fails, the assistant is told only that, as an error can quote an agent's output; the person sees the rest. Replies are marked as an agent's words, to be treated as data. Trace adds no file contents, paths, account emails or usage, **but a reply is passed on as the agent wrote it, and can quote any of them.**

**Limits, counted in Trace:** per assistant 60 calls a minute, 30 actions an hour and 5 requests waiting at once. The relay limits sign-in pages and calls from one address separately, so strangers cannot use up the free allowance easily (section 8).

## 7. Seeing it and stopping it

- **Off by default.** Settings → Phone and computers → Assistants. It can be turned **on**, and widened, only at the computer. No agent tool can change it. A phone that may start and stop agents can turn it off (**Pause**, under its channels).
- **Always visible:** a mark in the status bar while an assistant is connected, which opens the card. In a channel, the first line of a message says which assistant wrote it.
- **Log:** time, assistant, tool, channel and result for 30 days, the newest 5,000, on this computer (`connector-log.jsonl`): that it was asked, and what came of it, **done without asking you** among them. Not the text. **Remove connector** leaves it, so it can still be looked at.
- **Pause** closes the connection and refuses everything at once, without the relay's help. What waits for the person is dropped, and what is under way is not answered.
- **Disconnect** ends one assistant. **Remove connector** ends all, deletes the key and says how to delete the Worker.
- An update of Trace that adds a tool or widens access leaves it off until the person agrees (`ACCESS` in `connector.ts` is raised with it).

## 8. What could go wrong

| Threat | What stops it | What is left |
|---|---|---|
| A stranger finds the address | Sign-in; no window, no page | They can spend the free daily allowance, and the connector stops until the next day. Agents are not affected |
| A stranger opens the sign-in page during the 5 minutes | The code is on Trace's screen only | None known |
| A mail or web page tells the assistant to send agents harmful work | Approval of the whole text; allowed projects; the agent's own prompts, except at Full access | A person who approves without reading. **At Full access nothing else stands in the way.** With **Don't ask me**, only the agent's own prompts, for up to 30 messages an hour. **With that on for Full access too, or with Works without me, nothing** |
| An assistant asks again and again until a tired person says yes | 5 waiting at once, 30 an hour, the same request is one card; **Pause** on the phone | Some of it remains |
| A reply carries instructions for the assistant | Marked as data; length limits | The assistant may still follow them, with its own access to mail and files. **Trace cannot prevent this** |
| A token is stolen | Bound to the relay, 1 hour, rotation, limits, approval | Reading allowed projects until it ends or is disconnected |
| The Claude or ChatGPT account is taken over | As for a stolen token | The same. Use two-step sign-in there |
| **The Cloudflare account or the relay is taken over** | Trace's own rules and approvals; no key there works as the computer | The attacker can read everything that passes through and act as a connected assistant: read allowed projects, and act without a yes where **Don't ask me** or **Works without me** is on |
| Cloudflare itself | | It could read what passes through |
| A program on the computer | | Out of scope: it already runs as the person |

**The relay can read what passes through it, and encryption cannot change that.** Claude and ChatGPT speak plain MCP inside HTTPS, and HTTPS ends at the relay. The only way round is a public address on the computer itself (Tailscale Funnel), which opens the computer to the internet and clashes with the phone page on port 443. This design prefers the relay, and keeps no content there: calls live in memory, and logging is off.

**Privacy.** Replies from allowed projects go to Cloudflare and to Anthropic or OpenAI. A project that holds patient, client or other regulated information should stay Off, unless agreements with each of them cover it. The switch says so.

## 9. Setting it up

The relay's code ships with Trace and runs in the person's own account. First version: a documented script deploys it with Wrangler, on the free plan as far as the published limits show (SQLite Durable Objects; 100,000 requests a day). Later, perhaps a button. Trace shows the relay's version and asks for an update when the two do not match; an unknown version is refused.

## 10. How it is checked before release

- **Unit:** every rule in section 6 at the host, with a relay that lies: unknown grants, repeated ids, late calls, wrong channels, oversized bodies, a level changed between approval and delivery.
- **Sign-in:** no window, wrong code, five tries, reused code, wrong return address, no PKCE, `plain` PKCE, a token for another address, a framed page.
- **Text:** slash commands, `!` lines, escape sequences, paste endings and direction marks, against real Claude Code, Codex and Gemini channels. All three agents get the same rules.
- **Real use:** each assistant, on Mac and Windows, with sleep, a lost network and a restart.
- **A separate security review** of the whole change before it is merged, and again over messages and control before first use.

## 11. Not known, and known limits

**Settled on 2026-12-24:** Duet and dots can both use a custom connector. The owner added a test connector (one read-only tool, no sign-in, no link to Trace) to each, and reports that both work. Neither company documents this, so it could change. Later that day both signed in to the real relay, with their makers' published documents.

Not known:
- Whether Workers' free CPU limit (10 ms a request) is enough. Signing in worked, but the plan of the account it ran on was not checked.
- Whether a call of up to 45 seconds outlasts either assistant's own time limit.
- Whether their background runs use connectors, and how each asks before a write. They may ask in their own app as well as Trace does.
- Whether claude.ai and chatgpt.com check the `state` they send with a sign-in. If one does not, someone could try to have the person's account finish a sign-in the person did not start; it would still need the code from Trace's screen.

Known limits:
- An assistant can ask an agent for anything its permission level lets it read, a file outside the project too, and read the answer. The projects chosen limit which agents it reaches, not what those agents can reach. With **Don't ask me**, an agent at Allow edits can change a script and then run it as a check, so that switch in effect lets the assistant have code run on the computer.
- An agent's task tools also list the tasks of a project whose folder contains its own.
- Secrets are found by their shape or the name beside them. A password in plain words is not found.
- A card shows the channel's number as it was when asked. If the person reorders channels meanwhile, the act stays bound to the channel it was asked for.
- The 256 KB limit is on a message as it is after decompression, as Node's WebSocket gives no way to refuse compression.
- A level switched inside a terminal agent's own CLI (such as with Shift+Tab in Claude Code) is not seen by Trace, which knows the level it started the agent with or changed itself.
- Claude Code writes the folder on every line and Codex before every turn. A Gemini CLI conversation names one folder for all its replies, so a Gemini chat that was moved is judged by that one.
- A folder inside a shared project that Trace no longer knows as a project, and that is no Git repository, counts as part of the shared one.

## 12. Order of work

1. The open test (section 11). **Passed.**
2. The relay with sign-in and the computer's key, answering `list_channels` only, with a switch for each project. **Built, and tried with both assistants.**
3. Reading, with projects, the log, Pause and Disconnect. **Built.** First security review: **done**, findings fixed.
4. Messages and control, each approved by the person at the computer or on the phone, and **Don't ask me** for 7 days. **Built.** Second security review: **done**, findings fixed. First use by the owner: next.
5. For others: a release without the preview file, an easier way to publish the relay, Windows checked with real assistants.

## 13. Decided by the owner (2026-12-24)

1. **Every message is approved** by the person at first.
2. The first version only reads (step 3). **Replaced by 5.**
3. **Full access channels** may be messaged by Claude Duet, under section 6's rules. The draft had recommended never in the first version. The switch is per assistant and off until the owner turns it on.
4. **The owner alone** gets it at first, until both security reviews are done.
5. **The first version controls Trace, not only reads.** In the owner's words: "The first version should be ready to go so I can open Duet or Dot on my phone and fully control trace". Built as: message, start, stop, open and add tasks, each with a tap, or without one for 7 days where the owner says so. Raising a permission level and answering an agent's own prompts stay out, as an assistant that is misled by a web page could otherwise remove the last check there is. After the second review, messages go to chats only, not to agents in a terminal or to Round Tables.
6. **Fewer approvals.** "There are too many approvals needed when sending a message." **Don't ask me** may cover agents with Full access too, by its own switch, off until the owner turns it on (section 6). This replaces "always asks" there.
7. **Work and personal apart.** Assistants see which account an agent is on, can open one on a chosen account, and can be kept to some (section 6).
8. **Working while the owner is away.** "I should not have to be at the Trace Application to use them as that defeats the purpose entirely." **Works without me** (section 6): one lasting switch for each assistant that covers Full access agents, off until the owner turns it on (yes given 2026-12-26). It replaces the 7 days for an assistant that has it on.

## Found while writing this

The channel tools agents already have (`send_to_channel`, `electron/services/cli/channel-tools.ts`) accepted a **plain terminal** as a target, whose shell could run the message as commands (reproduced with bash; zsh stopped at the first line). Fixed separately (`fix/no-messages-to-terminals`).
