# The Trace connector: security design

Status: **reviewed by the owner** (2026-12-24, section 13). The test it depended on has passed: the owner reports that Claude Duet and OpenAI's dots can both use a custom connector (section 11). **Steps 2 and 3 of section 12 are built, not released, and wait for the first security review:** `relay/`, `electron/services/connector/` and Settings → Phone and computers → Assistants, which shows only on a computer with a file named `connector-preview` in Trace's storage folder. On 2026-12-24 the real Claude Duet and ChatGPT's Dot each signed in to the published relay and listed a made-up channel. Neither has used the reading tools yet.

## 1. What it is for

An assistant that runs in the cloud (Claude Duet, OpenAI's dots) can see what the agents in Trace are doing and hand them work. It does that through a **connector**: a remote MCP server the person adds to their Claude or ChatGPT account.

**Goals**
- List channels, read replies, wait for a turn to end, send a message, list and add tasks.
- Nothing on the computer is opened to the internet.
- Safe by default: a new install, a new project and a new assistant each start with no access.
- Every limit that matters holds in Trace itself, also when the relay or the assistant is against us.

**Never, whatever is approved**
- Answer an agent's approval prompt, or a Trace confirmation.
- Start, stop or add channels, or change a channel's permission level, model or folder.
- Read or change settings, shared rules, memory, bots, routines, files, Git, screens or other computers.
- Reach a plain terminal channel: text typed there is a command.

## 2. The parts

```text
Claude / ChatGPT ──HTTPS, OAuth──►  relay (a Worker in the person's own     ◄──WebSocket, dialled out── Trace
(their servers)                     Cloudflare account + one Durable Object)                         (policy, approvals)
```

- **Relay:** checks the assistant's sign-in and passes a call to Trace. It makes no decisions about channels and keeps no messages.
- **Trace (host process):** decides everything: which projects, which channels, which tools, and whether a message needs the person's yes. New service `electron/services/connector/`. The window gets states and approvals through `handle()` like any other page, never a key.
- **The person:** approves an assistant once, and by default each message it sends.

Trace dials out, as the relay cannot reach the computer. Closed or asleep, the assistant is told "Trace cannot be reached". Nothing is queued to run later.

## 3. Who is trusted with what

| Party | Trusted to | Not trusted to |
|---|---|---|
| The person, at the computer or on a paired phone allowed to steer | Approve assistants, projects and messages | |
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
3. **Trace shows an 8-digit code, and the person types it into that page.** Not the other way round: a stranger who opens the page in those five minutes cannot see Trace's screen. Five wrong tries close the window. The code works once, and Trace checks it, not the relay.
4. Trace adds the assistant to its own list, with read access only.

Rules:
- **Only Claude and ChatGPT.** The relay offers no registration. It takes an assistant only by the address of the document its maker publishes about it (a Client ID Metadata Document, on `claude.ai/oauth/` or `chatgpt.com/oauth/`; both makers document this), and reads no other address.
- **Return addresses** are an exact list, each for its own maker: `https://claude.ai/api/mcp/auth_callback`, `https://chatgpt.com/connector_platform_oauth_redirect`, and `https://chatgpt.com/connector/oauth/<id>`. No loopback address, so a program on the computer cannot sign itself in. That refuses Codex and Claude Code on the computer too, which have Trace's own channel tools. Anything else is refused and never redirected to.
- **The page** cannot be framed, uses a single-use browser-bound form token, and shows names from the assistant as escaped text.
- **One sign-in for each maker.** Connecting Claude again replaces the earlier Claude, and starts with no project.
- **Records** are in the relay's own Durable Object, not Workers KV: a used code or an ended sign-in is gone everywhere at once, and the free daily allowance is larger.
- **Tokens:** access 1 hour; refresh rotates on use, ends after 30 days unused and after 90 days in any case. The relay stores hashes only. A token is good for this relay's address alone.
- **Scopes:** `trace.read` and `trace.message`. The second is asked for only when the person turns it on for that assistant.
- **Trace keeps its own list.** Each call carries the grant's id, and Trace refuses one it does not know. So **Disconnect** in Trace works at once, also if the relay does not hear of it. Trace gives the relay that list each time it connects, and the relay ends every other sign-in.

## 5. The computer and the relay

- Trace makes an **Ed25519 key pair** for the connector. The private key is stored only as `safeStorage` encrypts it; where the computer cannot encrypt, the connector cannot be turned on. It is left out of backups, sync and logs.
- The relay is deployed with the **public** key only. Someone who reads the relay's settings cannot pose as the computer.
- On connecting, the relay sends 32 random bytes. Trace signs them with the relay's host name and a purpose string. The relay accepts one answer, within 30 seconds by its own clock, so the signature needs no time of its own.
- Trace connects only to the one saved `https` host, with normal certificate checks and no redirects.
- One computer per relay in the first version. A newer connection with the right key replaces the older.
- Every call has an id and a deadline. Trace refuses a repeated id and a late call. Messages over 256 KB close the connection, and every body goes through a strict zod schema.

## 6. What Trace allows

**Projects first.** Each project is **Off** (the start), **Read** or **Read and message**, per assistant. New channels in an allowed project are covered, so daily new chats need no extra step. The home folder and any folder `remoteGuard` refuses cannot be turned on.

**A channel is left out** when it is a plain terminal, a custom agent, a bot's chat, or in no allowed project. The assistant is not told that it exists.

**Full access channels** can be read if their project allows it. They take a message only from an assistant for which the person turned on **May message Full access channels** (the owner's decision: on for Claude Duet, off for every other). An agent there acts without asking, so the person's yes to the message is the only check left: each one is approved, always, and its card says **Full access** in plain sight. The level is read again at the moment of delivery: a channel that went to Full access after the approval is asked about again.

**Tools**

| Tool | Needs | Notes |
|---|---|---|
| `list_channels` | read | An id, name, agent, state (working, idle, waiting for the person, stopped). The project's name, not its path |
| `read_channel` | read | The last 1 to 5 replies, at most 20,000 characters together; the start of the oldest is what is left out |
| `wait_for_channel` | read | At most 45 seconds a call and 3 at once; the assistant asks again. Answers at once when the agent is not working. What it may see is checked again when the wait ends |
| `list_tasks` | read | Allowed projects only; at most 50, open ones first. The first 1,000 characters of the details and the last 1,000 of the notes |
| `send_message` | message | One channel, at most 4,000 characters. Answers "waiting for approval" with an id |
| `check_message` | message | Waiting, sent, refused or expired; the assistant's own only |
| `add_task` | message | Goes to To do, marked with the assistant's name. Never sent to an agent by itself |

Read and write tools are separate and carry `readOnlyHint` or `destructiveHint`, so Claude and ChatGPT can ask as well. Trace does not rely on that.

Channel ids are random and belong to one run. CH numbers move when a channel closes, and an approved message must not reach another agent.

**Approving a message.** By default every message waits for the person: a card in Trace, and on a paired phone allowed to steer, shows the assistant's name, the channel, its permission level and **the whole text**, with **Send** and **Don't send**. It uses `RemoteConfirmations`' rules: single use, bound to the exact text and channel, void on a restart. It expires after 10 minutes. An assistant or an agent can never answer it.

A project can be set to **Send without asking**. Trace says what that gives up, and it ends by itself after 7 days. It never covers Full access channels: their messages are always approved one by one.

**How a message arrives.** Trace, not the assistant, writes the first line: `[Message from Claude Duet through the Trace connector: outside text, not the person]`. The text always follows on its own line, so it cannot start a slash command or `!` shell line. Control and escape characters are removed first, so it cannot end a paste early or press a key. A channel waiting for an approval takes no message.

**What goes out.** `redactSecrets` runs over replies and tasks, which catches known shapes of keys and not every secret. It runs before a text is cut to length, and after invisible characters are taken out, so neither leaves half a key. Replies are marked as an agent's words, to be treated as data. Trace adds no file contents, paths, account names or usage, **but a reply is passed on as the agent wrote it, and can quote any of them.**

**Limits, counted in Trace:** 60 calls a minute and 20 messages an hour per assistant, 5 messages waiting at once. The relay limits sign-in pages and unsigned calls separately, so strangers cannot use up the free allowance easily (section 8).

## 7. Seeing it and stopping it

- **Off by default.** Settings → Phone and computers → Assistants. It can be turned **on**, and widened, only at the computer. No agent tool can change it. A phone will be able to turn it off (with step 4, when the phone gets its approval cards; not built).
- **Always visible:** a mark in the status bar while an assistant is connected, which opens the card. With step 4, a channel an assistant wrote to says so.
- **Log:** time, assistant, tool, channel and result for 30 days, the newest 5,000, on this computer (`connector-log.jsonl`). Not the text. **Remove connector** leaves it, so it can still be looked at.
- **Pause** closes the connection and refuses everything at once, without the relay's help. What is under way is not answered.
- **Disconnect** ends one assistant. **Remove connector** ends all, deletes the key and says how to delete the Worker.
- An update of Trace that adds a tool or widens access leaves it off until the person agrees (`ACCESS` in `connector.ts` is raised with it).

## 8. What could go wrong

| Threat | What stops it | What is left |
|---|---|---|
| A stranger finds the address | Sign-in; no window, no page | They can spend the free daily allowance, and the connector stops until the next day. Agents are not affected |
| A stranger opens the sign-in page during the 5 minutes | The code is on Trace's screen only | None known |
| A mail or web page tells the assistant to send agents harmful work | Approval of the whole text; allowed projects; the agent's own prompts, except at Full access | A person who approves without reading. **At Full access nothing else stands in the way.** With **Send without asking**, only the agent's own prompts |
| A reply carries instructions for the assistant | Marked as data; length limits | The assistant may still follow them, with its own access to mail and files. **Trace cannot prevent this** |
| A token is stolen | Bound to the relay, 1 hour, rotation, limits, approval | Reading allowed projects until it ends or is disconnected |
| The Claude or ChatGPT account is taken over | As for a stolen token | The same. Use two-step sign-in there |
| **The Cloudflare account or the relay is taken over** | Trace's own rules and approvals; no key there works as the computer | The attacker can read everything that passes through and act as a connected assistant. Reading allowed projects needs no approval |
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
- **A separate security review** of the whole change before it is merged, and again before **Send without asking** is offered.

## 11. Not known yet

**Settled on 2026-12-24:** Duet and dots can both use a custom connector. The owner added a test connector (one read-only tool, no sign-in, no link to Trace) to each, and reports that both work. Neither company documents this, so it could change. Later that day both signed in to the real relay, with their makers' published documents.

- Whether Workers' free CPU limit (10 ms a request) is enough. Signing in worked, but the plan of the account it ran on was not checked.
- Whether a call of up to 45 seconds outlasts either assistant's own time limit.
- Whether their background runs use connectors, and how each asks before a write.

## 12. Order of work

1. The open test (section 11). **Passed.**
2. The relay with sign-in and the computer's key, answering `list_channels` only, with a switch for each project. **Built, and tried with both assistants.**
3. Reading, with projects, the log, Pause and Disconnect. **Built.** Security review: to do. **Usable after it.**
4. Messages, each approved by the person, at the computer and on the phone. Security review.
5. **Send without asking**, only if approving proves to be a burden.

## 13. Decided by the owner (2026-12-24)

1. **Every message is approved** by the person at first.
2. **The first version only reads** (step 3). Messages follow after a security review (step 4).
3. **Full access channels** may be messaged by Claude Duet, under section 6's rules. The draft had recommended never in the first version.
4. **The owner alone** gets it at first, until both security reviews are done.

## Found while writing this

The channel tools agents already have (`send_to_channel`, `electron/services/cli/channel-tools.ts`) accepted a **plain terminal** as a target, whose shell could run the message as commands (reproduced with bash; zsh stopped at the first line). Fixed separately, on the branch `fix/no-messages-to-terminals`.
