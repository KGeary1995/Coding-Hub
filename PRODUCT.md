# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Trace is an Electron desktop app for Windows and macOS (a React renderer), with a companion phone web app (`phone/`) reached over Tailscale.

## Users

- **Primary, today:** the owner, one developer who runs Claude Code, Codex and Gemini CLI every day across a Windows PC, a MacBook and a phone. Trace is designed for this person first.
- **Next:** other individual developers who download Trace from the public releases page (`KGeary1995/trace-releases`) and run it on their own computers.
- **Expertise:** people who use agent CLIs, but not necessarily their config files. Screens are plain by default, with the technical layer (files, transports, raw config, flags) one step away for people who want it. Neither group should need to know what `stdio`, a scope or `.mcp.json` is to finish an everyday task.

Small teams sharing projects between different people are not a target yet.

## Product Purpose

Trace is **one place for all your coding agents**. It runs the real Claude Code, Codex and Gemini CLIs (and plain shells and custom agents) in up to twelve channels side by side, as terminals or chats. Around them it adds what no single CLI gives:
- Git review
- usage and cost, combined across your computers
- shared rules and handoff memory for every agent
- tools and integrations
- bots and routines that keep working in the background
- sync between computers
- a phone app

Success means the person can see and steer every agent, on every computer, from one window, without leaving it to edit config files or check other apps.

## Positioning

When goals conflict, **one place for all agents** wins: a view across agents, channels, usage, tools and computers in a single control room. This is Trace's strongest claim.

Trace does this by running the CLIs themselves, not by replacing them. It has no model API client and never touches credentials: the CLIs own sign-in, models, permissions and tools. That makes the second claim, which a hosted agent product could not truthfully copy: every agent behaves exactly as it does in its own terminal.

## Operating Context

- **Daily use:** several channels open at once on one project, often with a Round Table (several agents on one task), Git review and Tasks beside them.
- **Several computers:** a Windows PC (`Obsidian-Halo`) and a MacBook, linked, starting and updating each other remotely. Settings, rules, templates and usage sync through a shared Google Drive folder.
- **Away from the desk:** the phone app (usage, tasks, channels, the computer's screen), Discord for bots, and desktop and phone notifications.
- **Unattended work:** bots on schedules, GitHub events and webhooks; a background runner that keeps channels running after Trace quits.

## Capabilities and Constraints

- **Agents:** Claude Code, Codex and Gemini CLI (`agy`) as built-in engines; custom ACP agents (Hermes Agent ready-made).
- **Account data:** Trace never handles API keys or model credentials. Secrets it does keep (webhook URLs, the Discord token) are encrypted with the OS keychain.
- **Tools and integrations:** MCP servers, skills and CLI plugins per agent, grouped by where each comes from (Trace, the project, this computer, installed plugins, the Claude.ai account, the ChatGPT account). Changes apply when a channel next starts.
- **Trace plugins:** add-ons for Trace itself (commands in the command menu, actions on Trace's events), separate from what the agents load.
- **Legacy names that must not change:** `~/.coding-hub`, `coding-hub:` IPC, `window.codingHub`, `coding-hub-memory`, `CODING_HUB_*` (AGENTS.md rule 5).
- **Terminology:** "Trace", "channels" (never "sessions" for a tile), "folder" (never "directory"), plain sentence case.
- **Open decision:** the new home for Trace plugins after the Tools redesign. The owner decided on 2026-12-12 that they leave Settings → Tools; working name "Extend Trace".

## Brand Commitments

- **Name:** Trace (formerly AI Coding Hub; the package, app ID and data folders keep the old name).
- **Visual system:** Midnight (`docs/design/midnight/README.md`) is the binding look. It covers tokens, shared parts in `src/ui.css`, three layers of depth by fill alone, and colour that means something: blue is the interface's accent, amber is Claude, cyan is Codex, periwinkle is Gemini CLI. Instrument Sans is the interface font, chosen on purpose.
- **Voice (Midnight section 7):**
  - labels, not paragraphs;
  - at most one sentence under a page title;
  - never drop a sentence that protects the person (what leaves the computer, what cannot be undone, a limit);
  - the same action has the same label everywhere.

## Evidence on Hand

- **Docs:** `docs/reference.md` (every feature from the user's side), `docs/architecture.md`, `docs/bots.md`, `docs/hermes.md`.
- **Design history:** `docs/design/trace/DECISIONS.md`. The approved Settings redesign (option A+B) is in `docs/design/proposals-settings-2026-12/`.
- **Screenshots:**
  - `node scripts/design-tour.cjs <outDir>` shows Trace in use with stand-in data.
  - `node scripts/scale-tour.cjs <outDir>` shoots every view at every common resolution and scale.
- **What doesn't exist:** there are no testimonials, user counts, pricing or benchmarks. Do not invent any.

## Product Principles

1. **One place, across everything.** A view earns its place by showing every agent, computer or source together, not one at a time.
2. **The real CLIs, unchanged.** Trace adds around the agents and never imitates or replaces them. When a CLI owns something (sign-in, models, permissions), Trace points to it instead of copying it.
3. **Plain first, technical one step away.** Everyday tasks need no knowledge of config files. Details stay available for the person who wants them.
4. **Honest state.** Never show unknown as fine, or "configured" as "working". Say what was checked, what wasn't, and what still needs a restart.
5. **Protect the person.** Say plainly what leaves the computer, what is shared with others (for example a project file teammates get), and what cannot be undone, and offer a way back where possible.

## Accessibility & Inclusion

- **Screen sizes (owner rule, 2026-12-09):** every UI change is checked at all common screen sizes before shipping: 1280×720 to 4K, at 100–150% display scale, with Trace's Interface scale at 80% and 125%.
- **Contrast:** a Higher contrast mode exists and adds frames to layers.
- **Keyboard and screen readers:** the whole app must work with both, with named controls and proper headings.
