# Strata: a local model as a chat

[Strata](https://github.com/Niko1221/Strata) is a desktop app that runs large open models on an ordinary computer and serves the loaded one at `http://127.0.0.1:8080`. In Trace it is the ready-made custom agent `strata` ([custom-agents.md](custom-agents.md)), a chat only.

Trace has no model client of its own. The agent is the one inside Strata's app, the DeepSeek Harness (MIT), which speaks the Agent Client Protocol; Trace drives it with `AcpStream`, as any custom agent's chat.

## Why Trace writes its configuration

Checked 2026-12-26 with Strata 0.2.34 (Harness 0.2.1-alpha.3). Started as it ships, the agent uses DeepSeek's online service, offers web tools, and changes files in the folder **without asking**. So each start gets a configuration of Trace's own (`electron/services/agents/strata.ts`, `strataConfig`), passed with `--patch`:

- **One route**, to the model Strata reports at `/v1/models`. The address must be this computer's (`strataAddress`); `STRATA_URL` in the agent's definition names another port. A list that is not Strata's (`owned_by`) is refused.
- **Left out** (`LEFT_OUT`): DeepSeek's service, account, session log and reporting; the web tools; and helpers, goals and workflows, whose instructions fill much of a small window.
- **Changes stay in the channel's folder** (`workspace-write`).
- **Room to work:** 30 percent of the window for a reply, as Strata's app does, and an eighth of the rest kept free before the conversation is shortened.

It gets no shared notes and no channel tools: both would carry its words to agents that work online. Trace also makes no topic name or suggested reply for it.

**A Round Table is different:** when you add other agents to a Strata chat, or give Strata a seat, they read the conversation, and Claude Code, Codex and Gemini work online. A Strata seat starts as any Strata chat does, with the same configuration and gate.

## The gate

`GATE` is a small plugin that asks Trace before every tool but those that only read (`READS`); a tool added later asks too. `AcpStream` then answers by the channel's level.

The agent carries on without a word when a plugin is missing or fails to load, and would then change files unasked (seen in the check). So (`AcpAgent.strict`):

- The gate writes this start's word to a file, and Trace sends no message before it has read it.
- A tool that finished without having asked stops the chat, with a notice, also when it is announced as already finished in one message. Each call needs its own request: one that asked counts for no later call under the same ID (`askedFor`). One limit: a request that comes a turn late counts for the next call with its ID, as it looks the same as one sent just before that call.

## Files

`<storage root>/strata` is the agent's home (its conversations and settings), apart from Strata's own. `runs/` in it holds each start's configuration and gate, private to the account and without secrets; those older than a day go at the next start.

## From another computer or a phone

The chat runs where Strata is. A linked computer's page offers **Strata chat** under **+ Channel** once Strata is turned on over there, and so does a paired phone; both need leave to start agents on that computer. The model, the files and the conversation stay there, and only what the chat shows travels, over your own Tailscale network. `STRATA_URL` still takes only the computer's own address: Trace never sends a chat to a model on another computer.

## Limits

- **Strata must be open with a model loaded.** Trace does not start it or load a model.
- **A key set in Strata is not supported.** The chat says so.
- **Commands** you approve run as you and can use the internet.
- **An earlier conversation** opens again (`session/resume`), but the agent does not send its old messages.
- **Memory:** a 16 GB Mac could not load Qwen4 35B Compact, even with a 32K window and pictures off (Dec 26 2026): its files alone take about 15.8 GB of graphics memory.
- **Small windows:** the agent's instructions and tools took about 8,500 tokens with the check's settings, a quarter of a 32K window.
- **Windows:** the agent's place there (`%LOCALAPPDATA%\Programs\Strata\harness`) is from Strata's own code. Nothing has run on Windows.

## What was checked

On a Mac, with Strata's scripted stand-in model (`serve.server --engine mock`), so no real model has answered in Trace yet: a file change and a command at each level, refused and allowed; opening a conversation again; a missing and a broken gate; and every address the agent's process opened, which was only `127.0.0.1`. To run it again where Strata is installed:

```sh
TRACE_STRATA_LIVE=1 TRACE_STRATA_TOKENIZER=<a model's tokenizer folder> npx vitest run electron/services/agents/strata.test.ts
```

Without a tokenizer the stand-in counts bytes as tokens, and the agent's instructions do not fit its window.
