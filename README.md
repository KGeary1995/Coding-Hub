# Trace

Run **Claude Code, OpenAI Codex, and Google Antigravity (Gemini)** side by side on Windows and macOS. Open up to twelve channels, use Chat or the provider’s own terminal, and review the resulting Git changes in the same workspace.

[Download Trace](https://github.com/KGeary1995/trace-releases/releases/latest) · [What's new](docs/RELEASE_NOTES.md) · [User guide](docs/reference.md) · [Troubleshooting](docs/troubleshooting.md)

## Start a project

1. **Install Trace.** On Windows x64, download the Setup executable or choose Portable. On a Mac, choose the arm64 disk image for Apple silicon or x64 for Intel, then drag Trace to Applications. **About This Mac** identifies your chip.
2. **Install the providers you use.** Run each CLI once in your usual terminal and complete its sign-in. Trace uses the installed programs. A plain shell channel needs no AI account.
3. **Open a project** and choose a repository. Press **New channel**, say what it should work on, choose the agent and account and what it may do, and press Enter. **Open a plain terminal instead** starts a shell.
4. **Review the work.** Open **Changes** to inspect diffs. If two agents need to edit the same files independently, give each its own Git worktree.

| Provider | Check your installation |
| --- | --- |
| [Claude Code](https://code.claude.com/docs/en/overview) | `claude --version` |
| [OpenAI Codex](https://github.com/openai/codex) | `codex --version` |
| [Google Antigravity CLI](https://antigravity.google/docs/cli/reference/) | `agy --version` |

Use **Settings → Accounts** to connect additional profiles. Choose the account for each channel or bot. Trace [discovers Claude models](docs/reference.md#claude-model-discovery-1910) for that account and keeps a fallback list for offline use. You can also configure [custom agents](docs/custom-agents.md), including [Hermes](docs/hermes.md).

## Work with agents

| What you want to do | Where to go |
| --- | --- |
| Talk to one agent | **Workspace** shows Chat messages, tool activity and questions. Switch to Terminal for a CLI’s own interface. |
| Give a job to an agent [in the cloud](docs/reference.md#cloud-sessions-11210) | Choose **New channel**, write the job and set **Where it works** to **In the cloud**. The session is listed under its project. |
| Start or reconnect to a [cloud terminal](docs/reference.md#cloud-terminals-1910-preview) | In a fresh desktop Terminal channel, open **Engine settings → Cloud terminal**. Check the provider, account and destination before confirming. Availability depends on your CLI and account. |
| Compare answers or assign work to several agents | Start a **Round Table** from Chat. Choose the participants and review their responses together. |
| Run a project team | In **Bots**, create a team, choose a lead and open its **Team room**. Pop the room out to keep it beside your workspace. |
| Follow up on recurring work | Give a bot a routine, or set a team objective. Review requests that need attention and pause a bot or team when needed. |
| Keep project context across sessions | Use **Memory and rules** to share project guidance, decisions, handoffs and open items. |
| Check work and usage | **Tasks**, **Files** and **Changes** help you follow implementation. **Activity** includes session history and usage. Cost estimates use model pricing and can differ from your bill. |

A team can have more members than active chat slots. A single Team room request supports up to **128 delegated jobs**, with up to **eight active bot chats** at once. Daily budgets still apply. See [how bot teams work](docs/bots.md) for delegation, review permissions, routines and Discord.

**Shortcuts** — Open the command menu with Ctrl+Shift+P or Cmd+Shift+P. Use Alt+1–9 on Windows or Cmd+1–9 on Mac to jump to one of the first nine channels.

## Use your phone or another computer

Phone access is off by default. A newly paired phone can watch. To send messages, answer approvals or control agents, grant that phone **Can start and stop agents**.

1. Install [Tailscale](https://tailscale.com/download) on both devices and connect them to the same private network.
2. Open **Settings → Phone and computers → Phone access**, choose **Set up Tailscale HTTPS**, then **Pair a phone**.
3. Scan the QR code. Add the page to your home screen and enable alerts if you want notifications.
4. Open **Channels** to follow a session or **More → Bots** to check on a team. Revoke access from the pairing computer when a phone is no longer in use.

To link another computer, configure sync with the same Drive folder and enable phone access on both computers. Use **Show link code** on the computer you want to reach and enter it on the other computer. Linked channels run on their original computer, which must stay awake and reachable.

## Data and updates

Provider CLIs manage their own sign-ins. Trace keeps local settings, history and project memory under `~/.coding-hub`. Review [storage and security boundaries](docs/architecture.md#security-boundaries) before enabling sync, remote access or integrations.

The [background runner](docs/background-runner.md) can keep supported sessions running when you close the window. Check **Settings → Updates and support** for updates. Installers and update feeds are published in [trace-releases](https://github.com/KGeary1995/trace-releases/releases). This repository contains the source.

## Run from source

Use Git and Node.js 22.18 or later. From the repository root, run the following commands. Use `npm.cmd` in Windows PowerShell if script execution is disabled.

```sh
npm ci
npm run dev
```

Run `npm run build` for a production build with type checking. Run `npm test` for unit tests, `npm run test:release` for packaging checks and `npm run test:desktop` for the desktop smoke test with fixture CLIs.

To report a bug or send a change, see [CONTRIBUTING.md](CONTRIBUTING.md). Read [AGENTS.md](AGENTS.md) for the repository map, [development](docs/development.md) for platform setup and smoke tests, and [release instructions](docs/windows-releases.md) for Windows and macOS packaging, signing and publication. The [documentation index](docs/README.md) lists the remaining guides.
