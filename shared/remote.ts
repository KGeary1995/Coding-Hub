import type { ChannelEngine, CLIEngine } from './types';
import type { AgentLook } from './agent-look';

/** A channel's engine as phones and linked computers see it. */
export type RemoteEngine = ChannelEngine;
import type { AccountLabel } from './accounts';
import type { ChatEnvelope, ChatEvent, ChatRequest } from './chat';
import type { PlanLimits } from './plan-limits';
import type { AttentionKind } from './terminal-approval';
import type { PhoneUnreachable } from './phone-reach';

/** A channel as a paired phone sees it: its place, its title, and whether its CLI is running or waiting. */
/** `cols` and `rows` are the running CLI's terminal size, so the phone draws its screen at the same width. */
export interface RemoteChannel { sessionId: string; channel: number; title: string; engine: RemoteEngine; runId: string | null; running: boolean; attention: string | null; cols: number | null; rows: number | null;
  /** What its own run waits for, as its CLI said (shared/terminal-approval.ts): Allow and Deny are offered only for a permission. */
  waitingFor?: AttentionKind;
  /** Its own run's request, by an id of its own (two alike in a row differ): an approval's answer names it, refused once it is gone. */
  attentionId?: string;
  /** Set on a channel that runs on another of the person's computers and is passed on by this one (phones only). */
  computer?: { id: string; name: string };
  /** What the session is working on, from its CLI's terminal title (Claude Code's task summary). */
  topic?: string;
  /** Why its last run stopped with an error, while it is stopped (from 1.15). */
  failed?: string;
  /**
   * Its agent finished a turn nobody has looked at yet, on any screen: the computer's tile shows Replied (Done until 1.72).
   * Looking at it on a phone or a linked computer's tab (POST /api/seen) clears it everywhere. Absent from older computers.
   */
  done?: true;
  /**
   * Running, with its agent between turns: nothing it was asked is under way and it waits for nobody (the phone's Ready,
   * the tile's own word; Working is only for a turn under way). Absent while a turn runs, and from computers up to 1.71.2.
   * The computer's window decides it with its tiles' own state (remoteTurns), so every screen shows what the tile shows.
   * Beside `done` it says that no turn began since that reply (betweenTurns); a Trace before 1.111.0 left it out there.
   */
  ready?: true;
  /** A hierarchy Round Table's plan waits for the person's approval: Needs you, as on the tile, with no approval to answer (from 1.72). */
  review?: true;
  /** Marked finished in that computer's sidebar: put away, and its place is free for a new channel. Absent from computers before the sidebar. */
  finished?: true;
  /** Started before Trace was updated, so without these things the update brought (shared/new-at-start.ts): a restart brings them. This computer's own channels only. */
  missing?: string[];
  /** Live coaching on the prompt last sent there: local tips, and the AI review once asked for (from 1.15). */
  coaching?: { id: string; tips: string[]; review: { advice: string; rewrite: string } | null };
  /** A chat channel: its events arrive on the stream as `chat` (with a `chat-replay` first) and it is answered through /api/chat. */
  chat?: true;
  /** A side question can be asked of this chat now (canAskAside, and its agent has replied); only for a device that may start and stop agents. */
  aside?: true;
  /** The side chat open on it, here or on another device: its events and messages go by `side.id`, as a chat's do. */
  side?: RemoteSide;
  /** A custom agent's channel: how its agent looks (1.40.0). */
  agent?: AgentLook;
  /** A Round Table: this chat leads one, and `table` is the other agent at it (from 1.16.3). */
  table?: 'claude' | 'codex' | 'gemini';
  /** Whose Claude account the channel runs on (personal, work…), named and coloured as on its own computer. */
  account?: AccountLabel;
  /** The address of the app (a dev server) the running channel printed, which GET /api/preview pictures (from 1.39.0). */
  preview?: string;
  /** The full folder it works in (where it runs, else where it would start) and the model chosen for it (absent: the CLI's own); this computer's own channels. The full folder goes only to a device that may start and stop agents (a computer, or a phone with Can start and stop agents); a watch-only phone gets `folder`, its last part. */
  directory?: string; folder?: string; model?: string }
/** A chat's side chat (src/runtime/side-chat.ts), as phones and linked computers see it: a run of its own on a copy of the conversation, never a channel. */
export interface RemoteSide { id: string; engine: 'claude' | 'codex' | 'custom'; agent: string; runId: string | null; status: 'starting' | 'running' | 'exited'; error: string | null; /** Its agent copies a conversation only between turns, so it waits for the chat's reply. */ waiting?: boolean }
/**
 * A channel's usage facts as its tile shows them (GET /api/channel-usage, by session id): the model of its current run, the
 * context in use (`limit` 0 when the agent reports no window, Claude's: never guess one, so only a `limit` above 0 is a share),
 * its tokens today and their cost over all its runs. Read apart from the channel list, which is sent on every change.
 */
export interface RemoteChannelFacts { model?: string; context?: { used: number; limit: number }; tokens: number; cost: number | null }
export type RemoteChannelFactsMap = Record<string, RemoteChannelFacts>;
/** `notifications` is whether the phone turned on alerts (Web Push) for channels that need the person. */
/** `kind` is `computer` for another Trace linked to this one, which may also start and stop channels. */
/** `canRun`: the phone may start, stop, restart and add channels (off unless turned on for it); always true for a computer. */
export interface RemoteDevice { id: string; name: string; createdAt: string; lastSeen: string | null; notifications: boolean; kind: RemoteDeviceKind; canRun: boolean }
/** What GET /api/me (and the stream's `me` event) tells a phone or computer about its own key. */
/** `computer`: this computer's sync identity, so a phone can tell its channels from those passed on by linked computers. */
/** `agents`: the custom agents turned on there, for + Channel (1.40.0; absent from older computers). */
/** `engines`: the built-in engines used on that computer (Settings → Agents; absent from an older Trace, which offers all three). */
export interface RemoteMe { id: string; name: string; kind: RemoteDeviceKind; canRun: boolean; computer: string | null; agents?: AgentLook[]; engines?: CLIEngine[]; /** That computer starts work in one step (POST /api/channel-start); absent from an older Trace. */ starts?: true; /** That computer passes a phone's changes on to its linked computers' channels, and takes Undo last turn (POST /api/undo); absent from an older Trace. */ manages?: true; /** That computer lists its Round Tables and opens one as chosen (GET /api/tables, POST /api/table-open); absent from an older Trace. */ tables?: true }
/**
 * A chat channel's recent events (the stream's `chat-replay` event): its current run's last
 * 300 events or 2 MB, streamed text folded into its finished message. `runId` is null when nothing was kept.
 */
export interface ChatReplay { sessionId: string; runId: string | null; events: ChatEvent[] }
export type RemoteDeviceKind = 'phone' | 'computer';
/** What a linked computer may ask this one to do with a channel, beyond typing into it. */
/** `close` stops the channel if it is running and removes it, as the X on its tile does. */
export type ChannelControl = 'start' | 'stop' | 'restart' | 'close';
/** What a linked computer asks this window to do: start, stop or restart a channel, or add a new one. */
/** `chat` asks for a chat channel (Claude Code or Codex) rather than a terminal one. */
/** `settings` changes a channel's name, permissions, model or effort (a phone's channel settings). */
export type RemoteControlRequest = { requestId: string; sessionId: string; control: ChannelControl } | { requestId: string; add: ChannelEngine; chat?: true; like?: string; /** A custom agent's id, with `add: 'custom'`. */ agent?: string; /** The full folder the channel works in (a project this computer lists: RemoteProject). */ directory?: string; /** The named account it runs on; null for the CLI's own sign-in. */ account?: string | null } | { requestId: string; settings: RemoteChannelChange } | { requestId: string; /** Opens (or uses the open) side chat of a chat, or closes it. */ aside: { sessionId: string; open: boolean } } | { requestId: string; /** A phone changed this computer's everyday settings (POST /api/settings): the window reads its preferences again. */ preferences: true } | { requestId: string; start: RemoteStart } | { requestId: string; /** Opens a Round Table on a running chat, as chosen on another device. */ table: import('./remote-tables').RemoteTableOpen };
/**
 * Work started from a phone in one step (POST /api/channel-start, `sessionId` sent as `id`): a new channel for this agent
 * in this project, started and given `text`. The phone chooses the channel's id, so a request sent again because its
 * answer was lost starts nothing twice.
 */
export interface RemoteStart { sessionId: string; engine: 'claude' | 'codex' | 'gemini' | 'custom'; /** A custom agent's id, with engine 'custom'. */ agent?: string; /** A project this computer lists (RemoteProject); the open one without it. */ directory?: string; text: string; /** What its chat starts with, from what GET /api/start-models listed; the agent's own default without them. */ model?: string; effort?: string }
/** The models a new chat for an agent can start with here (GET /api/start-models), and what the agent starts with when none is chosen. None: it lists none, or takes none. */
export interface RemoteStartModels { models: import('./model-name').ModelChoice[]; defaults?: import('./workbench').CodexDefaults; /** Not the agent's own answer, as it failed or did not answer in time (Claude Code's are then the ones Trace knows of), or was not asked since Trace opened: it may have others. */ unlisted?: true }
/** The longest request a phone may start work with. */
export const START_TEXT = 20_000;
/**
 * One of this computer's channels' settings, as a phone that may start and stop agents sees them (GET
 * /api/channel-settings): its name and, for an agent, what it may do without asking, its model and (Codex) its
 * reasoning effort. `models` are the ones to choose from, by name: Claude Code's current ones, or what Codex or Gemini
 * CLI lists for the signed-in account (empty when that CLI could not list them; the model then stays as it is).
 * `efforts`: the levels the chosen Claude or Codex model lists. `directory`: the folder the channel works in, which changes only while it is
 * stopped and only to a project the computer lists (GET /api/projects). The account and budgets are changed on the computer.
 */
export interface RemoteChannelSettings { sessionId: string; title: string; engine: RemoteEngine; chat: boolean; running: boolean; directory?: string;
  permissions?: import('./types').PermissionLevel; model?: string; effort?: string | null;
  /** A chat that takes another model or effort while it runs (Claude Code, Codex or Gemini, not at a Round Table); not said before 1.102. */
  live?: boolean;
  defaults?: import('./workbench').CodexDefaults;
  models: import('./model-name').ModelChoice[];
  /** A custom agent's channel: its name, and whether its definition takes a model and maps the permission levels. */
  agent?: { name: string; models: boolean; permissions: boolean } }
/** What a phone changes (POST /api/channel-settings); a field left out stays as it is. `model` '' and `effort` null are the CLI's own default. */
export interface RemoteChannelChange { sessionId: string; /** Sent with `permissions: 'full'` once the person confirmed it on this device: the computer refuses Full access without it, and does not pass it on. */ confirmFull?: true; title?: string; permissions?: import('./types').PermissionLevel; model?: string; effort?: string | null; /** A full folder from the computer's own projects (RemoteProject.directory); only while the channel is stopped. */ directory?: string }
/**
 * A folder a new channel may work in on a computer (GET /api/projects), as that computer lists its projects: the full path
 * (a person picks by it, and sends it back as `directory`), the folder's name, and whether it is the project open there.
 * Its channel's shared memory follows the folder, as for a channel added on the computer itself.
 */
/** `ofAnother`: it is itself a copy (a worktree) of another project, whose bot team its bots are in, so Add a team leaves it out; absent from an older Trace. `copy`: it is in a Git repository and that Trace makes a channel its own copy of it (POST /api/worktree); absent from an older Trace. */
export interface RemoteProject { directory: string; name: string; open: boolean; copy?: true; ofAnother?: true }
/** A copy of a project (a worktree) made for a channel started from another device. `note`: what its agent is told when the copy's setup did not finish. */
export interface RemoteCopy { directory: string; note?: string }
export interface TailscaleState {
  /** The tailscale CLI was found. */
  installed: boolean;
  /** Signed in and connected to the tailnet. */
  running: boolean;
  /** This computer's name on the tailnet (for example `desk.example.ts.net`), when connected. */
  host: string | null;
  /** `tailscale serve` passes HTTPS on the tailnet to the phone remote. */
  serving: boolean;
  /** Tailscale Funnel would expose the phone remote to the whole internet; the remote refuses to run behind it. */
  funnel: boolean;
  /** The Tailscale login this computer is signed in with (`person@example.com`); computers on it may link without a code. */
  login?: string | null;
  /** Tailscale did not answer in time, so the rest says nothing about it. */
  unsure?: true;
  error: string | null;
}
export interface RemoteStatus {
  enabled: boolean;
  listening: boolean;
  port: number;
  url: string | null;
  error: string | null;
  devices: RemoteDevice[];
  tailscale: TailscaleState;
  /** A pairing code waiting to be used, with the link a phone opens to use it. */
  pairing: { code: string; url: string; expiresAt: string; kind: RemoteDeviceKind } | null;
  /** Why the last `tailscale serve` failed, until HTTPS on the tailnet works. */
  serveProblem: ServeProblem | null;
  /** Why devices that reached this computer before cannot now (electron/services/remote/phone-reach.ts). */
  unreachable: PhoneUnreachable | null;
}
/**
 * What stopped Tailscale HTTPS: `certificates` (HTTPS certificates or MagicDNS are off for the tailnet), `approve`
 * (Serve waits for approval on a Tailscale page), `permission` (this user may not change Tailscale), or `other`.
 * `link` says the host holds a Tailscale page to open for it.
 */
export interface ServeProblem { kind: 'certificates' | 'approve' | 'permission' | 'other'; message: string; link: boolean }
export type RemoteRequest =
  | { action: 'remote-status' }
  | { action: 'remote-enable'; enabled: boolean }
  | { action: 'remote-pair'; kind?: RemoteDeviceKind }
  | { action: 'remote-cancel-pairing' }
  | { action: 'remote-revoke'; id: string }
  | { action: 'remote-test-alert'; id: string }
  /** `automatic` retries after the person returns from Tailscale's settings: no confirmation and no page opened. */
  | { action: 'remote-serve'; automatic?: boolean }
  | { action: 'remote-open-tailscale' }
  /** Lets a paired phone start, stop, restart and add channels, or takes that away. */
  | { action: 'remote-can-run'; id: string; canRun: boolean };
/**
 * What GET /api/usage gives a paired device: this computer's usage today from the CLIs' logs (as Usage and the status bar
 * show it), the plan limits the CLIs last reported, and the daily budgets set in Settings (null when neither is set;
 * `warnAt` is the share, 0–1, at which Trace warns first). `others`: the other computers' totals for the same day, from
 * the sync folder (after 1.70.3), which the phone's Today adds in; `tokens` and `cost` are this computer's.
 */
export interface RemoteUsage { day: string; tokens: { claude: number; codex: number; /** From 1.28. */ gemini?: number; /** Hermes Agent's (docs/hermes.md). */ hermes?: number }; cost: number | null; complete: boolean; others?: { machine: string; tokens: number; cost: number | null }[]; limits: PlanLimits[]; budget: { tokens: number | null; dollars: number | null; warnAt: number } | null }
/**
 * A task on this computer's board (GET /api/tasks). `status` names the board's columns: todo (To do, stored `queued`),
 * working (`active`), review and done. `channel` is its channel's place here (1-based), null when it has none or that
 * channel was closed. `files` are the files or folders it is limited to (relative patterns such as src/**; `**` is the
 * whole project). `updatedAt` is when it was last sent to its channel, else when it was made: the board keeps no time
 * for other moves.
 */
export interface RemoteTask { id: string; title: string; status: RemoteTaskStatus; sessionId: string | null; channel: number | null; files: string[]; updatedAt: string; /** Why Trace flagged it (from 1.17): stopped, failed or quiet tasks need the person. */ outcome?: import('./workbench').TaskOutcome;
  /** What the person wrote for the agent, and their own notes on it (from 1.86). */
  details?: string; notes?: string;
  /** What a blocked agent said it needs (TASK BLOCKED: …), with `outcome` blocked. */
  blocked?: string;
  /** The pull request Trace opened for it (a github.com address). */
  pullRequest?: string;
  /** Its folder's last part, and (only for a phone that may start and stop agents, which sees the computer's folders) the whole folder. */
  folder?: string; directory?: string }
/** A task's branch and commit in its folder, as Git has them now (GET /api/task-detail): read when its card is opened. */
export interface RemoteTaskDetail { branch: string | null; head: string | null }
/**
 * What a phone says to make or change a task (POST /api/task-save). `directory` is one of the computer's projects
 * (RemoteProject.directory), never a path the phone made up; `sessionId` one of its channels, or null. A new task is made in To do
 * with the whole project as its files; an edited one keeps its status, files and notes the phone does not send.
 */
export interface RemoteTaskSave { id?: string; title: string; details?: string; notes?: string; directory: string; sessionId: string | null }
export type RemoteTaskStatus = 'todo' | 'working' | 'review' | 'done';
/**
 * A bot on this computer (GET /api/bots, docs/bots.md section 8): what the Bots page shows, never its settings or a
 * webhook's secret. `chatSessionId` is its chat channel's, to open it as any channel. `trigger` is in words.
 */
export interface RemoteBot {
  id: string; name: string; title: string; avatar: { initial: string; color: string } | { image: string }; agent: string; state: 'idle' | 'queued' | 'running' | 'held' | 'paused'; paused: boolean;
  lastRun: { at: string; result: string; note: string } | null; nextAt: string | null; chatSessionId: string; routines: { id: string; name: string; trigger: string; paused: boolean }[];
  /** False only from a computer whose Trace is from before Gemini CLI bots had a chat (docs/bots.md, section 22.12): a bot with none to open. */
  chat?: false;
  /** Only for a bot whose name another bot has (names are a team's own; docs/bots.md, section 21): what tells it apart, its team's name (its project folder's last part), shown beside its name. No other bot's folder reaches a phone. */
  team?: string;
  /** Its team is paused, and so is it (its `state` is paused while its own `paused` is not). */
  teamPaused?: true;
  /** What it learned, newest first, to read only (docs/bots.md, section 12): undoing is on the computer. `text`: a lesson's only (a skill's text is read in `RemoteBotSettings`). */
  learned?: { kind: 'lesson' | 'skill'; status: 'saved' | 'pending' | 'offered' | 'undone'; routine: string; at: string; text?: string }[];
  /** Posts to Discord (docs/bots.md, section 18): whether its channel is made, and the channel's name. Nothing else of Discord reaches a phone. */
  discord?: { linked: boolean; channel: string | null };
  /** Its team's key in `RemoteBots.teams` (docs/bots.md, section 24): never a folder. Absent from a computer before teams reached the phone. */
  teamKey?: string;
  /** What it is doing, in the computer's own words (shared/bot-teams.ts `botDoing`): "Ready", "Working on Morning check", "Paused with the team". */
  doing?: string;
  /** How many things of it wait for the person, each of which the phone is also sent: the lessons and skills in `waiting`, and one for `problem`. Absent for none. */
  needs?: number;
  /** The lessons that wait for the person, to approve or dismiss, and the skills offered, to dismiss or approve (POST /api/bot-action). An offered skill's text is not in this list (it is polled): it is read in `RemoteBotSettings.offered`. */
  waiting?: RemoteBotWaiting[];
  /** What is wrong with it that only the person can put right, in a few words (shared/bot-teams.ts `botProblem`); put right on the computer. Counted in `needs`. */
  problem?: string;
}
/** A lesson (`id`: the lesson's) or an offered skill (`id`: its routine's) that waits for the person. `text`: a lesson's lines, whole. */
export interface RemoteBotWaiting { kind: 'lesson' | 'skill'; id: string; routine: string; at: string; text?: string }
/**
 * A team of bots as a phone sees it (docs/bots.md, section 24). `key` is a short hash, never the project folder; `name` is
 * only the folder's last part ("Not in a project" for the group of bots with their own folder, whose `own` is set and which
 * has no pause). `lead`: the id of the bot that leads it.
 */
export interface RemoteBotTeam { key: string; name: string; paused: boolean; lead: string | null; own?: true }
/** The latest objective per team. No prompt, project paths, account names or tool output. */
export interface RemoteObjective {
  id: string; state: import('./team-ops').Objective['state']; started: number;
  jobs: number; done: number; calls: number; maxCalls: number; tokens: number;
  lastCheck?: boolean; repairs: number; canResume: boolean;
  edits: boolean; draft: boolean; docker?: 'local' | 'remote'; managed?: 'e2b' | 'vercel'; network: boolean;
}
export type RemoteObjectives = Record<string, RemoteObjective>;
export interface RemoteBots { bots: RemoteBot[]; pausedAll: boolean; /** Quiet hours for bots' alerts (a bots setting), or none. */ quiet?: { from: string; to: string; timezone: string } | null;/** Every team, in the computer's order; absent from a computer before teams reached the phone. */ teams?: RemoteBotTeam[] }
/** POST /api/bot-action: needs Can start and stop agents. `team`: a `RemoteBotTeam.key`. A lesson or a skill by its `RemoteBotWaiting.id`. */
export type RemoteBotAction = { action: 'run'; botId: string; routineId: string } | { action: 'pause' | 'resume'; botId: string } | { action: 'pause-all' | 'resume-all' }
  | { action: 'team-pause' | 'team-resume'; team: string }
  | { action: 'objective-control'; team: string; id: string; command: 'pause' | 'resume' | 'cancel' }
  | { action: 'lesson-approve' | 'lesson-dismiss' | 'lesson-undismiss'; botId: string; id: string }
  | { action: 'skill-dismiss'; botId: string; routineId: string }
  /** An offered skill saved, as read in `RemoteBotSettings.offered` and as the person may have edited it (docs/bots.md, section 24.9); the computer screens it as the Bots page does. */
  | { action: 'skill-approve'; botId: string; routineId: string; skill: RemoteSkill };
/**
 * A bot's settings as a phone or a linked computer reads and changes them (GET /api/bot-settings, POST /api/bot-manage;
 * docs/bots.md, section 24.9). Its skills come with their text (the owner's decision of 2026-12-19). Never sent: its picture's
 * data, its folder, its apps, a web address or a webhook's secret.
 */
export interface RemoteSkill { name: string; description: string; instructions: string }
/** A skill its runs offer (`routineId`: the routine it was drafted from), in full, to read before it is approved (POST /api/bot-action `skill-approve`). */
export interface RemoteSkillOffer { routineId: string; routine: string; skill: RemoteSkill }
export type RemoteLevel = 'ask' | 'edits' | 'full';
export type RemoteRoutineTrigger = { kind: 'schedule'; cron: string; timezone: string } | { kind: 'github'; repos: string[]; events: import('./bots').GitHubEvent[] } | { kind: 'webhook' };
export interface RemoteRoutineSettings { id: string; name: string; instruction: string; trigger: RemoteRoutineTrigger; target: 'chat' | 'fresh' | 'task'; paused: boolean; notify: 'important' | 'always' | 'never';
  /** Its webhook secret is kept but cannot be read on the computer: made again there. */ secretLost?: true }
export interface RemoteBotSettings { effort?: string | null; defaults?: import('./workbench').CodexDefaults; models?: import('./model-name').ModelChoice[]; id: string; name: string; title: string; role?: string; lead?: true; engine: 'claude' | 'codex' | 'gemini' | 'custom'; agent: string; model: string; permissions: RemoteLevel; routineLevel: RemoteLevel; runsPerDay: number; minutesPerRun: number;
  instructions: string; facts: string[]; skills: RemoteSkill[]; /** Absent for none. */ offered?: RemoteSkillOffer[]; routines: RemoteRoutineSettings[]; /** Whether it learns from its runs. */ learning: boolean; teamKey: string }
/** One run of a routine as a phone is told it: how it ended, in the computer's words. Never its event details or its channel. */
export interface RemoteBotRun { id: string; routineId: string; trigger: string; at: string; startedAt?: string; endedAt?: string; where?: 'chat' | 'fresh' | 'runner' | 'task'; result: string; note: string; summary?: string }
/**
 * POST /api/bot-manage: needs Can start and stop agents. A team by its `RemoteBotTeam.key`, a new team's folder only from GET /api/projects
 * (the computer refuses any other). Each is a fixed request the computer makes of its bots, under every rule of the Bots page.
 */
export type RemoteBotManage =
  | { action: 'bot-update'; botId: string; name?: string; title?: string; engine?: 'claude' | 'codex' | 'gemini'; model?: string; effort?: string | null; permissions?: RemoteLevel; routineLevel?: RemoteLevel; runsPerDay?: number; minutesPerRun?: number; instructions?: string; facts?: string[]; /** Sent when the person confirmed Full access: the computer refuses a rise to it without. */ confirmFull?: true }
  | { action: 'routine-save'; botId: string; routineId?: string; name: string; instruction: string; trigger: Exclude<RemoteRoutineTrigger, { kind: 'webhook' }>; target: 'chat' | 'fresh' | 'task'; notify?: 'important' | 'always' | 'never' }
  | { action: 'routine-pause'; botId: string; routineId: string; paused: boolean }
  | { action: 'routine-delete'; botId: string; routineId: string }
  | { action: 'learning'; botId: string; on: boolean }
  | { action: 'quiet-hours'; quiet: { from: string; to: string; timezone: string } | null }
  | { action: 'team-add'; directory: string; start: 'lead' | 'empty' | { like: string }; engine?: 'claude' | 'codex' | 'gemini'; /** Sent when the person confirmed it: a copy of a bot at Full access is made at Full access, which the computer refuses without it. */ confirmFull?: true }
  | { action: 'team-lead'; team: string; botId: string | null }
  | { action: 'team-remove'; team: string }
  | { action: 'bot-add'; team: string; name: string; role?: string; engine?: 'claude' | 'codex' | 'gemini'; copyOf?: string; /** As for `team-add`. */ confirmFull?: true }
  | { action: 'bot-remove'; botId: string; lead?: string | null }
  | { action: 'undo'; id: string }
  /** Add (no `replaces`) or edit a skill (`replaces`: its name now, so it may be renamed), or remove one by name: limits as the Bots page's (20 skills, 20,000 characters of text each). */
  | { action: 'skill-save'; botId: string; skill: RemoteSkill; replaces?: string }
  | { action: 'skill-remove'; botId: string; name: string };
/** The part of `RemoteBotManage` a linked computer's tab makes (linked-bot-manage). */
export type RemoteSkillManage = Extract<RemoteBotManage, { action: 'skill-save' | 'skill-remove' }>;
/** What POST /api/bot-manage answers: never the bots (read them again), a removal's Undo, and what the computer wants said. */
export interface RemoteBotManaged { ok: true; removal?: { id: string; until: string; bots: number }; warning?: string }
/**
 * A Claude Code or Codex conversation on this computer (GET /api/history), newest first. `folder` is only the last part
 * of its project folder's path ('' when the CLI did not record one); `key` is what POST /api/history-resume takes.
 */
export interface RemoteHistoryItem { key: string; engine: 'claude' | 'codex' | 'gemini'; title: string; folder: string; modified: string }
/** The 7, 14 or 30 days Usage adds to Today (GET /api/usage-period): this computer's own sessions started in the window, as the computer's Sessions table lists them. */
export interface RemoteUsageSession { at: string; engine: 'claude' | 'codex' | 'gemini' | 'hermes' | 'custom'; model: string; channel: number | null; folder: string; input: number; output: number; cached: number; context: { used: number; limit: number } | null; cost: number | null }
export interface RemoteUsagePeriod { days: 7 | 14 | 30; tokens: { claude: number; codex: number; gemini?: number; hermes?: number }; cost: number | null; sessions: number; overContext: number; rows: RemoteUsageSession[]; more: number }
/** A project of this computer's channels and its newest handoff notes (GET /api/memory); `name` is its folder's last part. */
export interface RemoteMemory { project: string; name: string; notes: { id: string; title: string; author: 'claude' | 'codex' | 'gemini' | 'human'; createdAt: string; content: string }[] }
/**
 * A phone resuming a CLI conversation here: the window adds a channel that resumes it in `directory`, as Session
 * history's Resume does, and answers with finishRemoteControl.
 */
export interface RemoteResumeRequest { requestId: string; engine: 'claude' | 'codex' | 'gemini'; id: string; profileId?: string; directory: string; title: string }
/**
 * A bot task routine's run (scheduled jobs' until they became routines, docs/bots.md section 4.1): the window adds a channel
 * with this id for the agent in that folder (closing `replace`, the routine's previous channel, first), starts it, answers
 * with finishRemoteControl, then sends the task once the agent is ready.
 */
export interface ScheduledRunRequest { requestId: string; taskId: string; sessionId: string; engine: 'claude' | 'codex' | 'gemini' | 'custom'; /** A custom agent's id, with engine 'custom'. */ agent?: string; directory: string; title: string; replace?: string;
  /** A bot task routine's level (its routine level) and model; without them the channel starts as any new one does. */
  permissions?: 'ask' | 'edits' | 'full'; model?: string; effort?: string;
  /** A Claude Code bot's account profile: the channel's `accountProfileId`. */ profile?: string }
/** The URL fragment a pairing link carries; it never reaches a server log. */
export const PAIRING_PREFIX = '#pair=';
/** A phone's pairing code or a computer's link code as its card shows it, in two halves. */
export const shownPairingCode = (code: string) => code.replace(/^(.{5})/, '$1 ');
export const REMOTE_PORT = 47821;

/** Another of the person's computers as this one sees it: found through the Drive sync folder, and linked or not. */
export interface LinkedComputer {
  id: string; name: string; url: string | null;
  linked: boolean; connected: boolean; error: string | null;
  /** It answered, but its Trace is too old to show its channels here (audit F11). */
  old?: boolean;
  /** Not linked, and removed from the list by the person: Settings shows it only when asked. */
  hidden?: boolean;
  channels: RemoteChannel[];
}
/**
 * A Claude Code or Codex channel's conversation, from its CLI's own transcript: every run of it, since each restart
 * resumes the same conversation. Null for terminals and channels that have not run yet.
 */
export type ChannelTranscript = Extract<ChatEvent, { type: 'history' }> | null;
/**
 * How full a Claude Code chat's context is and when it last replied (GET /api/run-context), for the idle compact offer a
 * phone or another computer's tab makes as the computer's own window does (IdleCompact). Null when the computer has no
 * reading of that run (a run with no reply yet, or another agent).
 */
export type RunContext = { used: number; lastReply: string } | null;
/** `locked` is null when that computer cannot say: Trace there is closed or older, or its system does not report it. */
export interface LinkedScreenState { locked: boolean | null }
/**
 * Another computer's Trace, for Restart and Update on its tab (GET /api/trace-status, after 1.63.1). `canUpdate`: false
 * for a source or portable copy, updated by hand. `kept`: channels its background runner keeps through a quit. `keptStop`:
 * an update there stops them (a Mac in App Translocation); absent from an earlier Trace, whose Mac's did. `note`:
 * why an update another computer asked for was downloaded but not installed, if it was not.
 */
export interface LinkedTraceStatus {
  version: string; platform: string; running: number; kept: number; keptStop?: boolean;
  update: { phase: import('./updates').UpdatePhase; availableVersion: string | null; progress: number | null; message: string; canUpdate: boolean; note: string | null };
}
/** Why Trace there would not restart or update now; `kept` (kept channels would stop: a Mac in App Translocation) is asked again once the person confirms. */
export type LinkedRefusal = 'manual' | 'closing' | 'running' | 'kept' | 'saving';
/** What an update asked for from here did there (POST /api/trace-update). */
export type LinkedUpdateAnswer =
  | { state: 'checking' | 'current' | 'downloading' | 'installing'; version: string | null; message: string }
  | { state: 'refused'; reason: LinkedRefusal; version: string | null; message: string };
/**
 * What a linked computer's tab says of that computer's bots (docs/bots.md, section 24): how many can chat, and each bot's
 * chat that runs there now (the host runs it on its Bots page, so it is no channel and has no tile here). To read only:
 * `team` is its team's name (a project folder's last part), `waiting` what it asks the person.
 */
export interface LinkedBotChat { botId: string; name: string; team?: string; busy: boolean; waiting: string | null }
export interface LinkedBots { bots: number; running: LinkedBotChat[] }
/** A bot that waits for the person outside its chat (GET /api/bot-asks, from 1.99.0), every agent's bots included: `asks` in that computer's own words (shared/bot-teams.ts `botAsks`). */
export interface RemoteBotAsk { botId: string; name: string; team?: string; asks: string }
/** What a computer's bots are doing and wait for, as this window last read it (src/runtime/linked-bots.ts). */
export interface LinkedBotNews extends LinkedBots { asks: RemoteBotAsk[] }
export type LinkedComputerRequest =
  | { action: 'linked-status' }
  | { action: 'linked-link'; id: string; code: string }
  | { action: 'linked-unlink'; id: string }
  /** Removes a computer that is not linked from the list, or puts it back. */
  | { action: 'linked-hide'; id: string; hidden: boolean }
  | { action: 'linked-input'; id: string; sessionId: string; runId: string; data: string }
  | { action: 'linked-control'; id: string; sessionId: string; control: ChannelControl }
  | { action: 'linked-watch'; id: string }
  | { action: 'linked-unwatch'; id: string }
  /** Adds a channel on that computer, in its own workspace. */
  | { action: 'linked-add'; id: string; engine: ChannelEngine; /** A chat channel rather than a terminal: Claude Code, Codex, Gemini, or a custom agent that has a chat. */ chat?: boolean; /** A chat channel in the same folder as this channel of that computer (a Round Table's other agent). */ like?: string; /** With engine 'custom': which of that computer's agents. */ agent?: string; /** One of that computer's projects (RemoteProject.directory): the folder the channel works in. */ directory?: string }
  /** The projects that computer lists for a new channel (RemoteProject[]); none from a Trace that has no such list. */
  | { action: 'linked-projects'; id: string }
  /** A copy of one of its projects (the open one without `directory`), made there for a new channel. The same `request` never makes two. Answers RemoteCopy. */
  | { action: 'linked-copy'; id: string; request: string; directory?: string }
  /** The custom agents turned on there (AgentLook[]), for + Channel on its tab. */
  | { action: 'linked-agents'; id: string }
  /** Its project's repository, checks or backups (remote-repository.ts): the request of that family, the answer it gives; a write asks first and acts with the token of the ask. */
  | { action: 'linked-work'; id: string; family: import('./remote-repository').RemoteWorkFamily; request: import('./remote-repository').RepositoryRequest | import('./remote-repository').ChecksRequest | import('./remote-repository').BackupsRequest }
  /** An image pasted here (PNG or JPEG, base64) for a channel there; that computer attaches it as if pasted there. */
  | { action: 'linked-paste-image'; id: string; sessionId: string; runId: string; image: string }
  /** Whether that computer's screen is locked, which its screen shows here as black (a Mac). */
  | { action: 'linked-screen-state'; id: string }
  /** What was newly copied on that computer (a Mac) while its screen is open here, put on this computer's clipboard. */
  | { action: 'linked-screen-clipboard'; id: string }
  /** A tile here shows that channel at its own size (`cols`/`rows`), or gives it back (without them). */
  | { action: 'linked-fit'; id: string; sessionId: string; runId: string; cols?: number; rows?: number }
  /** That channel's whole conversation (ChannelTranscript). */
  | { action: 'linked-transcript'; id: string; sessionId: string }
  /** That chat channel's context size and last reply (RunContext). */
  | { action: 'linked-run-context'; id: string; sessionId: string }
  /** A chat channel there: send, answer, interrupt, or a Round Table request (ChatRequest). */
  | { action: 'linked-chat'; id: string; request: ChatRequest }
  /** That chat channel's recent events (ChatReplay). */
  | { action: 'linked-chat-history'; id: string; sessionId: string }
  /** That computer's Claude Code, Codex and Gemini conversations, newest first (RemoteHistoryItem[]), for History on its tab. */
  | { action: 'linked-history'; id: string }
  /** Resumes one of them there, as a new channel in its own workspace (`key` from linked-history). */
  | { action: 'linked-history-resume'; id: string; key: string }
  /** Its bots' chats that run now (LinkedBots), to say on its tab: they are no channels there (docs/bots.md, section 24). */
  | { action: 'linked-bot-chats'; id: string }
  /** Its bots with lessons or skills to look at, or something only the person can put right (RemoteBotAsk[]); none from a Trace that cannot say. */
  | { action: 'linked-bot-asks'; id: string }
  /** Its bots by team (LinkedBotTeams), read when the tab's Bots view opens. */
  | { action: 'linked-bot-teams'; id: string }
  /** A team's room there, by the key linked-bot-teams gave: read it, write to it, stop a bot's work in it (RemoteRoom). */
  | { action: 'linked-bot-room'; id: string; request: RemoteRoomRequest }
  /** That computer's usage today, plan limits and budget (RemoteUsage), as its phones' Usage shows them. */
  | { action: 'linked-usage'; id: string }
  /** Its tasks board (RemoteTask[]), and moving a card (a column, as its phones may). */
  | { action: 'linked-tasks'; id: string }
  | { action: 'linked-task-move'; id: string; taskId: string; status: RemoteTaskStatus }
  /** Its projects' handoff notes (RemoteMemory[]), and a handoff left for its agents. */
  | { action: 'linked-memory'; id: string }
  | { action: 'linked-handoff'; id: string; project: string; title: string; content: string }
  /** Run a routine now, pause or resume a bot, a team or all, approve or dismiss a lesson or a skill there ({ said? }). */
  | { action: 'linked-bot-action'; id: string; request: RemoteBotAction }
  /** A bot's skills there with their text, and the skills it offers (LinkedBotSkills), and adding, editing or removing a skill (RemoteBotManaged); approving an offered one is a linked-bot-action. */
  | { action: 'linked-bot-skills'; id: string; botId: string }
  | { action: 'linked-bot-manage'; id: string; request: RemoteSkillManage }
  /** A bot's chat there, found by its bot (LinkedBotChatOpen): what it is now, and its saved conversation while it is stopped. */
  | { action: 'linked-bot-chat-open'; id: string; botId: string; /** false: only what it is now, without its saved conversation. */ saved?: boolean }
  /** A message for a bot's chat there that is not running: it starts, then takes the message ({ queued? }). */
  | { action: 'linked-bot-chat-say'; id: string; botId: string; text: string; images?: import('./chat').ChatImage[] }
  /** A picture of the app a channel there serves (LinkedPreview). */
  | { action: 'linked-preview'; id: string; sessionId: string }
  /** That computer's everyday settings (PhoneSettings, shared/phone-settings.ts), and changing some of them. */
  | { action: 'linked-prefs'; id: string }
  | { action: 'linked-prefs-change'; id: string; change: import('./phone-settings').PhoneSettingsChange }
  /** Starts Trace there when it is closed, through its start service (Let my other computers start Trace here). */
  | { action: 'linked-open-trace'; id: string }
  /** Its version, update and channels (LinkedTraceStatus), or null from a Trace there that cannot say (1.63.1 or earlier). */
  | { action: 'linked-trace-status'; id: string }
  /** Restarts Trace there; channels its background runner keeps go on running ({ message }). */
  | { action: 'linked-restart'; id: string }
  /** Checks for an update there now, downloads it and installs it (LinkedUpdateAnswer); `stopKept` confirms that kept channels an update there would stop (App Translocation) may stop. */
  | { action: 'linked-trace-update'; id: string; stopKept?: boolean }
  /** That channel's settings there (RemoteChannelSettings), as its phones read them. */
  | { action: 'linked-settings'; id: string; sessionId: string }
  /** Changes them there (RemoteChannelChange); answers the settings as they now are. */
  | { action: 'linked-change'; id: string; change: RemoteChannelChange }
  /** Undo last turn there, as that channel's tile asks it (UndoAnswer); refused with UNDO_STALE once the files differ from the question. */
  | { action: 'linked-undo'; id: string; request: import('./undo').UndoRequest }
  /** Opens or closes a side question on a chat there; its messages then go by its own id (linked-chat). */
  | { action: 'linked-aside'; id: string; sessionId: string; open: boolean }
  /** The Round Tables that computer has, for a chat there (RemoteTables), and one opened there as chosen. */
  | { action: 'linked-start-models'; id: string; engine: 'claude' | 'codex' | 'gemini'; directory?: string }
  | { action: 'linked-tables'; id: string; sessionId: string }
  | { action: 'linked-table-open'; id: string; open: import('./remote-tables').RemoteTableOpen }
  /** The person looked at that channel's tile here: its Done clears there, and on every device. */
  | { action: 'linked-seen'; id: string; sessionId: string };
/** Live updates about linked computers for the desktop window. */
export type LinkedComputerEvent =
  | { type: 'computers'; computers: LinkedComputer[] }
  | { type: 'output'; id: string; sessionId: string; runId: string; data: string }
  | { type: 'replay'; id: string; sessionId: string; runId: string; data: string; cols: number; rows: number }
  | { type: 'resize'; id: string; sessionId: string; runId: string; cols: number; rows: number };
/**
 * A linked computer's chat channels, for its tab here (their own IPC channel, so a window that predates them never
 * takes one for terminal output): each live event, and a chat's recent events when the tab opens or the link connects.
 */
export type LinkedChatEvent = { type: 'chat'; id: string; envelope: ChatEnvelope } | { type: 'chat-replay'; id: string; replay: ChatReplay };

/**
 * A team's Team room as a phone or a linked computer reads it (docs/bots.md, section 23.9; GET /api/bot-room): the room's
 * log as the window shows it, less what only the computer needs (a turn's run, session and marker, a review's panel).
 * The team is named by its `RemoteBotTeam.key`, never by its folder. `work` messages carry the bot's `name` and `botId`
 * (Stop names both), `request` is the person's message it answers, and `text` the result or why it failed or stopped.
 */
export type RemoteRoomMessage =
  | { kind: 'person'; id: string; at: string; text: string; ask: string }
  | { kind: 'handoff'; id: string; at: string; fromName: string; toName: string; note: string }
  | { kind: 'note'; id: string; at: string; text: string }
  | { kind: 'work'; id: string; at: string; botId: string; name: string; request: string; state: import('./bot-room').RoomWorkState; text?: string; routing?: true; review?: string; from?: { name: string } };
export interface RemoteRoom {
  team: { key: string; name: string; paused: boolean; lead: string | null };
  messages: RemoteRoomMessage[]; working: { botId: string; work: string; state: 'waiting' | 'working' }[];
  /** The room's log, or the teams' records, could not be read (the same words as BotRoomView). */
  unreadable?: true; teamsUnread?: true;
  /** POST /api/bot-room-stop's answer only. */
  stopped?: { running: boolean; waiting: number };
}
/**
 * A bot as a linked computer's tab shows it (the phone's Bots list, less its picture and its agent's settings): what it is
 * doing, its last and next run, its routines, what it learned and what waits for the person. `chat: false`: a bot with no chat to open (RemoteBot).
 */
export interface LinkedBot { id: string; name: string; title: string; agent: string; state: RemoteBot['state']; doing?: string; needs?: number; paused: boolean; teamPaused?: true; chat?: false;
  lastRun: RemoteBot['lastRun']; nextAt: string | null; routines: RemoteBot['routines']; learned?: RemoteBot['learned']; waiting?: RemoteBotWaiting[]; problem?: string }
/** A linked computer's bots by team, for its tab (docs/bots.md, section 24.5): the teams in its order (`own`: the bots with their own folder, which has no room), each with its bots and what each is doing. */
export interface LinkedBotTeams { pausedAll: boolean; teams: (RemoteBotTeam & { bots: LinkedBot[] })[] }
/** A bot's skills on another computer as its tab reads them (that computer's GET /api/bot-settings, less all else): each with its text, and the skills its runs offer. */
export interface LinkedBotSkills { id: string; name: string; skills: RemoteSkill[]; offered: RemoteSkillOffer[] }
/** A bot's chat there as the tab opens it: `workspace` is a chat that is a channel there (it is among its channels); `saved` is its conversation while it is stopped. */
export interface LinkedBotChatOpen { sessionId: string; runId: string | null; engine: 'claude' | 'codex' | 'gemini' | 'custom'; running: boolean; workspace: boolean; agentName?: string; saved: ChannelTranscript }
/** A channel's app as a picture (a JPEG data URL, as the phone shows it) and the address it was taken from. */
export interface LinkedPreview { image: string; url: string | null }
/** What a device asks of a team's room: read it, write to it, stop a bot's work in it (the last two need Can start and stop agents). */
export type RemoteRoomRequest = { action: 'read'; team: string } | { action: 'send'; team: string; text: string } | { action: 'stop'; team: string; botId: string; work?: string };
