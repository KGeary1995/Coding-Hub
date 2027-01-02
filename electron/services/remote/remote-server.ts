import http from 'node:http';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import net, { type AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import type { RunReference, RunningSession, SessionEvent } from '../../../shared/ipc';
import type { ChannelEngine, CLIEngine } from '../../../shared/types';
import type { AgentLook } from '../../../shared/agent-look';
import { AGENT_ID, AGENT_MODEL } from '../../../shared/agent-definition';
import type { AccountLabel } from '../../../shared/accounts';
import { PAIRING_PREFIX, REMOTE_PORT, START_TEXT, type RemoteCopy, type RemoteStart, type RemoteStartModels, type ChannelControl, type ChannelTranscript, type LinkedTraceStatus, type LinkedUpdateAnswer, type RemoteChannelChange, type RemoteChannelFactsMap, type RemoteChannelSettings, type RemoteProject, type RemoteTaskDetail, type RemoteTaskSave, type RemoteUsagePeriod, type ChatReplay, type RemoteChannel, type RemoteDevice, type RemoteDeviceKind, type RemoteMe, type RemoteStatus, type ServeProblem, type TailscaleState, type RunContext, type RemoteSide } from '../../../shared/remote';
import type { ChatEnvelope, ChatRequest } from '../../../shared/chat';
import { botSkillSchema, chatImage, chatRequestSchema, MAX_CHANNELS, modelValue, permissionLevelSchema } from '../../../shared/schemas';
import { ChatReplayBuffer, forFollowers } from './chat-replay';
import { exitReason } from '../../../shared/bot-chat';
import { MAX_ROOM_TEXT } from '../../../shared/bot-room';
import { exitNotice, isPersonInput } from '../../../shared/terminal-input';
import { sessionTopic } from '../../../shared/channel-name';
import { HubError } from '../cli/engine-adapter';
import { listedFolder } from './project-folders';
import { botManageSchema } from './bot-manage';
import { REMOTE_WORK_ROUTE, type RemoteWorkFamily } from '../../../shared/remote-repository';
import { BAD_REQUEST_CODES, REMOTE_BUSY, REMOTE_REFUSED } from './remote-work';
import { screenProblem } from './screen-sharing';
import { load, save } from '../workbench/local-store';
import { PhoneReach } from './phone-reach';
import type { PhoneUnreachable } from '../../../shared/phone-reach';
import { phoneFile } from './phone-files';
import { ScreenMirror } from './screen-mirror';
import { MAX_DISPLAYS, SCREEN_CLIPBOARD_LIMIT } from '../../../shared/screen';
import { acceptKey, frame, FrameReader } from './websocket';
import type { RemoteAssistants } from '../../../shared/connector';
import { pushEndpoint, pushSender, vapidKeys, type PushSender, type VapidKeys } from './web-push';
import type { DayUsage, HubPreferences, MemoryNote } from '../../../shared/hub';
import type { PlanLimits } from '../../../shared/plan-limits';
import { ANSWERED, type AttentionKind } from '../../../shared/terminal-approval';
import type { NativeConversation, Task } from '../../../shared/workbench';
import { taskSendable } from '../../../shared/task-send';
import { FROM_PHONE, lastSegment, remoteHistory, remoteMemory, remoteTasks, remoteUsage } from './phone-data';
import { validQuietHours, type PhoneSettings, type PhoneSettingsChange } from '../../../shared/phone-settings';
import { CLOCK_TIME } from '../../../shared/bot-notify';
import type { UndoAnswer, UndoRequest } from '../../../shared/undo';
import type { RemoteTableOpen, RemoteTables } from '../../../shared/remote-tables';
import { remoteTableOpenSchema } from '../../../shared/remote-tables-schema';
import { OTHER_COMPUTERS_PLACE, PHONE_ACCESS_PLACE, WATCH_ONLY } from '../../../shared/settings-index';

/** What the remote needs from the rest of the app: the saved channels, the running CLIs, and a way to type into one. */
/** A channel's live coaching as phones and linked computers see it: only while it has something to say. */
const coached = (tip: import('../../../shared/coaching').LiveTip | null) => tip && (tip.tips.length || tip.review) ? { coaching: { id: tip.id, tips: tip.tips, review: tip.review } } : {};
/** Today's usage, the plan limits last read, and the daily budgets (null when Settings cannot be read). */
export type RemoteUsageSource = { today: DayUsage; limits: PlanLimits[]; budget: Pick<HubPreferences, 'dailyTokens' | 'dailyCost' | 'limitWarning'> | null };
export interface RemoteHost {
  /** `seatedAt`: a Round Table's partner, which has no channel of its own; the lead it sits with carries the table. */
  sessions(): { id: string; title: string; engine: ChannelEngine; chat?: true; account?: AccountLabel; seatedAt?: string; agent?: AgentLook; /** The folder it works in and its chosen model (the channel list shows them). */ directory?: string; model?: string }[];
  running(): (RunningSession & { cols?: number; rows?: number; title?: string })[];
  /** A promise when the input waits for its turn's snapshot (main.ts turnGate): it rejects if it then cannot go in. */
  write(reference: RunReference, data: string): void | Promise<void>;
  /** Starts, stops or restarts a channel for a linked computer, through the desktop window that runs it. */
  control?(sessionId: string, control: ChannelControl): Promise<void>;
  /** What assistants (the Trace connector) ask the person, for phones that may start and stop agents: read, answer, and turn it all off. Never on, or wider. */
  assistants?: { read(): RemoteAssistants | null; decide(id: string, allow: boolean): Promise<void>; pause(): void };
  /** Adds a channel to this computer's workspace (a linked computer's + Channel); `chat` makes it a chat channel. */
  /** `like`: a channel on this computer whose folder the new one works in (a Round Table's partner). */
  /** `directory`: one of `projects()` (checked before the call); the channel works there. */
  add?(engine: ChannelEngine, chat?: boolean, like?: string, agent?: string, directory?: string): Promise<void>;
  /** Starts work in one step (POST /api/channel-start): the folder and agent are checked before it is asked. */
  start?(request: RemoteStart): Promise<void>;
  /** The models a new chat can start with (GET /api/start-models). */
  startModels?(request: Pick<RemoteStart, 'engine' | 'agent' | 'directory'>): Promise<RemoteStartModels>;
  /** Makes a channel its own copy of a listed project (POST /api/worktree; remote-copies.ts); null while it is still being made. */
  copy?(device: string, id: string, directory: string): Promise<RemoteCopy | null>;
  /** Undo last turn of one of this computer's channels (POST /api/undo), as its tile asks for it. */
  undo?(request: UndoRequest): Promise<UndoAnswer>;
  /** The Round Tables of this computer and the agents their seats can have (GET /api/tables), and one opened as chosen (POST /api/table-open). */
  tables?(sessionId: string): Promise<RemoteTables | null>;
  openTable?(open: RemoteTableOpen): Promise<void>;
  /** Opens or closes a chat's side question (POST /api/aside), through the desktop window that keeps it. */
  aside?(sessionId: string, open: boolean): Promise<void>;
  /** The projects and folders a new channel here may work in, the open project first (bounded; GET /api/projects). A Trace without it lists none: a channel opens in the open project. */
  projects?(): RemoteProject[];
  /**
   * A project's repository, its checks and this computer's backups for a phone or a linked computer (remote-work.ts; POST /api/repository,
   * /api/checks and /api/backups): reads, and writes that go through a confirmation shown on the device. It checks the folder and `who.canRun` itself.
   */
  work?(family: RemoteWorkFamily, who: { device: string; canRun: boolean }, body: unknown): Promise<unknown>;
  /** The custom agents turned on here, for a phone's + Channel (1.40.0). */
  agents?(): AgentLook[];
  /** The built-in engines used on this computer (Settings → Agents): a phone offers only these. */
  engines?(): CLIEngine[];
  /** A channel's settings for a phone, and changing them through the window, as its engine settings do; null for a channel that is gone. */
  channelSettings?(sessionId: string): Promise<RemoteChannelSettings | null>;
  changeChannel?(change: RemoteChannelChange): Promise<void>;
  /** The everyday settings a phone may read and change (shared/phone-settings.ts), and saving a change to them: the host keeps every other preference as it is. */
  settings?(): PhoneSettings;
  changeSettings?(change: PhoneSettingsChange): void | Promise<void>;
  /** A chat request (ChatRequest, validated again there) for a run on this computer, as if its window sent it. */
  /** A promise when the message waits for its turn's snapshot (TurnGate). */
  /** `path`: where a file sent with `attach` was kept. */ chat?(request: ChatRequest): void | Promise<{ path: string } | void>;
  /** An image a linked computer pasted into a channel here: onto this clipboard, then the CLI's image key. */
  pasteImage?(reference: RunReference, image: Buffer): Promise<void>;
  /** Live coaching on a channel's last prompt, and its AI review on request (see LiveCoach). */
  coaching?(sessionId: string): import('../../../shared/coaching').LiveTip | null;
  askCoach?(id: string): Promise<unknown>;
  /** Restart and install the latest version, for a linked computer (`from`: its name, for the notice once Trace is back); says what will happen. */
  update?(from: string): Promise<string>;
  /** This Trace's version, update and channels, for a linked computer's Restart and Update (after 1.63.1). */
  traceStatus?(): LinkedTraceStatus;
  /**
   * Checks for an update now and installs it for a linked computer (`stopKept`: it confirmed that kept channels an update stops, from App Translocation on a Mac, may stop;
   * `from`: its name, for the notice once Trace is back, trace-control-note.ts); answers at once.
   */
  traceUpdate?(stopKept: boolean, from: string): Promise<LinkedUpdateAnswer>;
  /**
   * Restarts this Trace for a linked computer: refuses (HubError) or says what will happen, and `quit` quits and starts
   * it again, called once the answer has gone so that computer gets it (`quit`; not `then`, which would make it a promise).
   */
  restart?(from: string): Promise<{ message: string; quit: () => void }>;
  /** Resizes a running CLI for a phone showing it (the desktop window resizes through its own route). */
  resize?(reference: RunReference, cols: number, rows: number): void;
  /** Seconds since the person last used this computer's keyboard or mouse; without it the computer counts as away. */
  /** Whether this computer's screen is locked (null when the system cannot say), for a linked computer or a phone showing it. */
  screenLocked?(): boolean | null | Promise<boolean | null>;
  /** A channel's conversation from its CLI's transcript, across restarts. */
  transcript?(sessionId: string): ChannelTranscript;
  /** A running chat's context size and last reply, by its run (the telemetry's reading). */
  runContext?(runId: string): RunContext;
  /**
   * This computer's clipboard text, for a linked computer showing its screen straight from macOS Screen Sharing, which
   * sends what is copied here only to Apple's own viewer (GET /api/screen-clipboard).
   */
  screenClipboard?(): string | Promise<string>;
  /** This computer's own screen-sharing server (macOS Screen Sharing on loopback), for a phone's Screen; null when there is none. */
  screenTarget?(): { host: string; port: number } | null;
  /**
   * This computer's Trace screen service (Windows, when Share this screen is on), for a phone's Screen: whether it is
   * on, and a VNC stream from it for the phone named `viewer` (shown by the clock there while it watches).
   */
  screenService?(): boolean;
  /** `display`: 0 for every display side by side, or one of them (1.31.7, the phone's Display picker). */
  openScreenService?(viewer: string, display?: number): Promise<{ socket: Duplex; head: Buffer; displays?: number; display?: number }>;
  /** RemoteUsageSource; it may wait for a read of the CLI logs still under way, so the phone gets current numbers. */
  usage?(): RemoteUsageSource | Promise<RemoteUsageSource>;
  /** The task board, and moving a card on it (as dragging it on the desktop does). */
  tasks?(): Task[];
  /** Bots for a phone (GET /api/bots), and what it may do to them (POST /api/bot-action), docs/bots.md section 8. */
  bots?(): import('../../../shared/remote').RemoteBots;
  botObjectives?(): import('../../../shared/remote').RemoteObjectives;
  /** What to say back, when the computer words it (a pause: phone-data.ts `runBotAction`). */
  botAction?(action: import('../../../shared/remote').RemoteBotAction): Promise<string | void>;
  /** A bot's settings, its runs, and what a device may change of its bots (GET /api/bot-settings, GET /api/bot-runs, POST /api/bot-manage; docs/bots.md, section 24.9). */
  botSettings?(botId: string): import('../../../shared/remote').RemoteBotSettings | Promise<import('../../../shared/remote').RemoteBotSettings>;
  botRuns?(botId: string): Promise<import('../../../shared/remote').RemoteBotRun[]>;
  botManage?(action: import('../../../shared/remote').RemoteBotManage): Promise<import('../../../shared/remote').RemoteBotManaged>;
  /** A team's room for a phone or a linked computer (GET /api/bot-room, POST /api/bot-room-send and -stop; docs/bots.md, section 23.9): the team by its key, checked by the computer. */
  botRoom?(request: import('../../../shared/remote').RemoteRoomRequest): Promise<import('../../../shared/remote').RemoteRoom>;
  /** A signed webhook for a bot routine (docs/bots.md, section 5.3), checked before any device key; its answer's status. */
  botHook?(routineId: string, timestamp: string | undefined, signature: string | undefined, body: Buffer): { status: 200; duplicate: boolean } | { status: 401 | 429 };
  /**
   * Bots' chats the host runs on the Bots page (docs/bots.md, section 22): their session ids (a phone may follow one, send to
   * it and answer it as a channel's chat, though it is no channel), every bot's chat for a phone (GET /api/bot-chats), the
   * person's message for one that may not be running (POST /api/bot-chat: it starts), and the bot a chat is, for its alerts.
   */
  botChats?(): string[];
  botChatList?(): import('../../../shared/bot-chat').RemoteBotChat[];
  /** Each bot that waits for the person outside its chat, for a linked computer's Needs you (GET /api/bot-asks). */
  botAsks?(): import('../../../shared/remote').RemoteBotAsk[];
  botChatSay?(botId: string, text: string, images: import('../../../shared/chat').ChatImage[]): Promise<{ queued?: true }>;
  botChatName?(sessionId: string): { botId: string; name: string } | null;
  taskStatus?(id: string, status: Task['status']): Promise<void>;
  /**
   * A phone's task work (shared/remote.ts RemoteTaskSave): making or changing one (the folder is already one of `projects()`, the channel
   * one of `sessions()`), sending it to its channel as Send on the board does (a HubError says why not), removing it, and its branch and commit.
   */
  taskSave?(save: RemoteTaskSave): Promise<void>;
  taskSend?(id: string): Promise<void>;
  taskRemove?(id: string): Promise<void>;
  taskDetail?(id: string): Promise<RemoteTaskDetail>;
  /** Each channel's model, context, and tokens and cost today (GET /api/channel-usage), and the last `days` days' sessions (GET /api/usage-period); the host keeps what it reads for a few seconds. */
  channelFacts?(): RemoteChannelFactsMap;
  usagePeriod?(days: 7 | 14 | 30): RemoteUsagePeriod;
  /** Session history's CLI conversations, newest first, each with the name the person gave it there. */
  history?(): Promise<(NativeConversation & { label?: string })[]>;
  /** Resumes one in a new channel here, through the window, as Session history's Resume does. */
  resume?(key: string): Promise<void>;
  /** The memory project of each of this computer's channels (by its folder), each once, and that folder. */
  memoryProjects?(): { project: string; directory: string }[];
  /** May read the notes without holding the process (MemoryService.listLater). */
  memoryNotes?(project: string): MemoryNote[] | Promise<MemoryNote[]>;
  /** A handoff the person wrote on a phone, as the desktop's Memory saves one. */
  writeMemory?(project: string, title: string, content: string): void;
  /** This computer's key for the encrypted notes on Google Drive, by its id, once the person here says yes to the computer that asks; null when it does not have that one. `gone`: it stopped waiting. */
  memoryKey?(id: string, from: { id: string; name: string }, gone: AbortSignal): Promise<Buffer | null>;
  /** The address of the app a channel printed while running (1.39.0, app preview), or null; and a JPEG picture of it. */
  preview?(sessionId: string): string | null;
  previewPicture?(sessionId: string): Promise<Buffer>;
}
/** One-time tickets a phone opens its screen with: a browser's WebSocket cannot send the Authorization header. */
const SCREEN_TICKET_MS = 30000; const MAX_SCREENS = 2;
/** A linked computer that has not asked for this clipboard for this long has closed the screen: its next ask starts afresh. */
export const CLIPBOARD_PAUSE_MS = 5000;
/**
 * What a phone that may start and stop agents does with a linked computer's channel, passed on by this one. That computer
 * takes each as from this window: it checks the channel, the folder and the confirmation of Full access itself.
 */
export interface ManagedChannel {
  control(control: ChannelControl): Promise<void>;
  settings(): Promise<RemoteChannelSettings>;
  change(change: RemoteChannelChange): Promise<RemoteChannelSettings>;
  /** The projects that computer lists, for the channel's folder. */
  projects(): Promise<RemoteProject[]>;
  duplicate(engine: ChannelEngine, chat: boolean, agent?: string): Promise<void>;
  undo(request: UndoRequest): Promise<UndoAnswer>;
  aside(open: boolean): Promise<void>;
  tables(): Promise<RemoteTables>;
  openTable(open: RemoteTableOpen): Promise<void>;
}
/** Channels running on linked computers, which this computer passes on to its phones. */
export interface RemoteRelay {
  /** Each with `computer` set. */
  channels(): RemoteChannel[];
  /** Calls back with the channel's screen and returns true, or returns false when no linked computer runs it. */
  snapshot(sessionId: string, callback: (screen: { runId: string; cols: number; rows: number; data: string }) => void): boolean;
  write(sessionId: string, runId: string, data: string): Promise<void>;
  /** Asks a linked computer for a phone key for one of this computer's phones, so that phone can reach it directly. */
  phoneKey(computerId: string, name: string, relayKey: string): Promise<{ id: string; name: string; url: string; token: string }>;
  /** Asks every linked computer to forget the keys it gave one of this computer's phones (`relayKey`), now removed. */
  revokePhone?(relayKey: string): Promise<void>;
  /** Draws a linked computer's channel at a phone's size, or (null) gives it back. `held` is that computer's answer; an older Trace gives none. */
  size(sessionId: string, runId: string, size: { cols: number; rows: number } | null, force?: boolean): Promise<{ held?: boolean } | void>;
  /** A linked computer's channel's conversation, for a phone of this computer. */
  relayTranscript?(sessionId: string): Promise<ChannelTranscript>;
  /** A linked computer's chat's context size and last reply, for a phone of this computer. */
  relayRunContext?(sessionId: string): Promise<RunContext>;
  /** A chat request from a phone of this computer for a chat on a linked computer. */
  relayChat?(request: ChatRequest): Promise<{ path: string } | null | void>;
  /** A linked computer's chat's recent events, as this computer received them; null when none of them runs it. */
  relayChatReplay?(sessionId: string): ChatReplay | null;
  /** A linked computer's channel, to change it for one of this computer's phones; null when none of them runs it. */
  manage?(sessionId: string): ManagedChannel | null;
  /** One of this computer's phones looked at a linked computer's channel: its Done clears there. */
  relaySeen?(sessionId: string): Promise<void>;
}
/**
 * `held` collects what is sent while a phone waits for its channel's screen, so nothing arrives ahead of it. A linked
 * computer's stream (`all`) carries every channel's output; phones follow one channel at a time.
 */
/** How long a task's branch and commit are kept, and how many tasks' are read at once (GET /api/task-detail). */
const TASK_DETAIL_MS = 5000; const TASK_DETAILS_AT_ONCE = 2;
interface Stream { device: string; kind: RemoteDeviceKind; response: http.ServerResponse; sessionId: string | null; all?: boolean; held?: string[];
  /** Its channel's output is held back until it catches up, when it gets the screen as it is then (`repaint`). */
  behind?: boolean;
  /** What the opening replay left unsent: allowed on top of STREAM_BUFFER until the stream has drained once. */
  opening?: number }

const subscriptionSchema = z.object({ endpoint: z.string().max(2048).refine(pushEndpoint, 'Not a push service.'), p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }).strict();
const deviceSchema = z.object({ id: z.uuid(), name: z.string().min(1).max(60), tokenHash: z.string().regex(/^[a-f0-9]{64}$/), createdAt: z.iso.datetime(), lastSeen: z.iso.datetime().nullable(), push: subscriptionSchema.optional(),
  /** Absent on phones paired before computers could link. */
  kind: z.enum(['phone', 'computer']).optional(), machineId: z.uuid().optional(),
  /** A phone key a linked computer asked for on behalf of its phone (`<computer id>:<its key>`): asking again replaces it. */
  relayKey: z.string().max(36 + 1 + 100).optional(),
  /** A phone the person let start, stop, restart and add channels; absent (off) on every phone until then. */
  canRun: z.boolean().optional(),
  /** This phone also wants to know when an agent finishes (its Alerts card); absent (off) until it is turned on there. */
  replies: z.boolean().optional() }).strict();
const devicesSchema = z.array(deviceSchema).max(20);
const vapidSchema = z.object({ publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/), privateKey: z.string().min(40).max(400) }).strict();
/** What a browser's `PushSubscription.toJSON()` gives (`expirationTime` is usually null and is not needed to send). */
const subscribeSchema = z.object({ endpoint: z.string().max(2048), expirationTime: z.number().nullable().optional(), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).strict() }).strict();
/** At most one alert per channel and kind in this window, so a CLI that keeps asking does not flood the phone. */
const ALERT_INTERVAL = 20000;
/** How long a finished reply waits to be looked at, here or on any device, before the phones that asked are told of it. */
export const REPLY_ALERT_AFTER = 15000;
const repliesSchema = z.object({ on: z.boolean() }).strict();
type Device = z.infer<typeof deviceSchema>;
/** `autoLink`: the switch of Link my computers automatically, removed on 2026-12-06: kept only so an older remote.json still reads. */
const settingsSchema = z.object({ enabled: z.boolean(), autoLink: z.boolean().optional() }).strict();
const pairSchema = z.object({ code: z.string().min(1).max(40), name: z.string().max(200), machineId: z.uuid().optional() }).strict();
/** What another computer is told when it asks to link without a code (an older Trace's auto-link): a code is always needed (owner's decision, 2026-12-06). */
const LINK_NEEDS_CODE = 'Linking needs a code. Make one in Settings → Phone and computers on one computer, and enter it on the other.';
/** A waiting prompt's text as phones and linked computers get it: a whole shell command can be kilobytes (linked computers take 2,000 characters). */
const ATTENTION_LIMIT = 1000; const ALERT_BODY = 200;
/** A phone's size on a channel no stream of it follows any more is given back after this (a reconnect takes about 2 s). */
const ORPHAN_MS = 10000;
/** At most one handoff from a device in this window: each one also syncs the project's memory. */
const HANDOFF_INTERVAL = 5000;
/** A restart or update another computer asked for, at most once in this long (as the screen service starts Trace, OPEN_TRACE_MS): asking again while it happens does nothing more. */
const TRACE_CONTROL_MS = 20000;
/** What Restart and Update take from a linked computer: nothing for a restart, and whether kept channels an update would stop may stop. */
const restartSchema = z.object({}).strict(); const traceUpdateSchema = z.object({ stopKept: z.boolean().optional() }).strict();
const phoneKeySchema = z.object({ name: z.string().max(200), relayKey: z.string().min(1).max(100) }).strict();
const phoneKeyRevokeSchema = z.object({ relayKey: z.string().min(1).max(100) }).strict();
/**
 * Phones a linked computer passed on that were removed here (`<its machine id>:<the phone's id there>`): that computer
 * is given no new key for them, or the phone would get one back by itself. Paired again on its own computer, a phone
 * has a new id there, so it can be passed on again. The newest REMOVED_MAX are kept.
 */
const REMOVED_FILE = 'remote-removed-phones.json'; const REMOVED_MAX = 200;
const removedSchema = z.array(z.string().max(36 + 1 + 100)).max(REMOVED_MAX);
const computerKeySchema = z.object({ id: z.uuid() }).strict();
const seenSchema = z.object({ sessionId: z.string().min(1).max(100) }).strict();
/** JSON for one server-sent event line. U+2028/U+2029 are escaped: JSON allows them raw, but phone and computer apps
 * from before 1.11.4 read events with a pattern that ends lines there, which broke the stream. */
export const eventJSON = (value: unknown) => JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const sizeSchema = z.object({ sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), cols: z.number().int().min(20).max(300), rows: z.number().int().min(6).max(200), force: z.boolean().optional() }).strict();
const releaseSchema = z.object({ sessionId: z.string().min(1).max(100) }).strict();
const addSchema = z.object({ engine: z.enum(['claude', 'codex', 'gemini', 'custom', 'shell']), chat: z.boolean().optional(), like: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(), agent: z.string().regex(AGENT_ID).optional(), directory: z.string().min(1).max(1000).optional() }).strict().refine((value) => !(value.directory && value.like), 'A channel takes its folder from one choice.').refine((value) => !(value.chat && value.engine === 'shell'), 'A terminal can’t be a chat.').refine((value) => (value.engine === 'custom') === Boolean(value.agent), 'A custom agent channel names its agent.');
/** Whether an agent takes a model by this name: an added agent's have the characters its definition may (@ and + too). '' is its default. */
const modelFits = (engine: string | undefined, value: string) => engine === 'custom' ? value === '' || AGENT_MODEL.test(value) : modelValue(value) !== null;
/** A model and an effort as a device names them. The model is one some agent takes: whoever knows the channel checks it for that agent (`modelFits`). */
const modelText = z.string().max(160).refine((value) => modelFits(undefined, value) || modelFits('custom', value)); const effortText = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
/** Work started in one step (RemoteStart): the text read whole, up to 6 bytes a character once JSON-escaped. */
const startSchema = z.object({ id: z.uuid(), engine: z.enum(['claude', 'codex', 'gemini', 'custom']), agent: z.string().regex(AGENT_ID).optional(), directory: z.string().min(1).max(1000).optional(), text: z.string().trim().min(1).max(START_TEXT), model: z.string().min(1).max(160).optional(), effort: effortText.optional() }).strict().refine((value) => (value.engine === 'custom') === Boolean(value.agent), 'A custom agent is named.')
  .refine((value) => value.model === undefined || modelFits(value.engine, value.model), { path: ['model'] });
const startModelsSchema = z.object({ engine: z.enum(['claude', 'codex', 'gemini', 'custom']), agent: z.string().regex(AGENT_ID).optional(), directory: z.string().min(1).max(1000).optional() }).strict().refine((value) => (value.engine === 'custom') === Boolean(value.agent), 'A custom agent is named.');
const START_BODY = START_TEXT * 6 + 4096;
const copySchema = z.object({ id: z.uuid(), directory: z.string().min(1).max(1000).optional() }).strict();
/** A chat message may carry 10 images of up to 14 MB of base64 each (chatRequestSchema). */
const CHAT_BODY = 10 * 14 * 1024 * 1024 + 256 * 1024;
/**
 * Chat requests one device may have in progress at once (each up to CHAT_BODY), and streams it may hold open (its oldest
 * goes). A phone showing a Round Table follows every seat on a stream of its own, and a linked computer's tab every
 * channel, so all this computer can run must fit, with room for two connections it left behind: at four, a table of five
 * seats ended and reopened a stream every 2 seconds.
 */
const CHAT_AT_ONCE = 2; export const STREAMS_PER_DEVICE = MAX_CHANNELS + 2;
/**
 * Requests that steer a run (Stop, an approval or answer, its permissions), read with CONTROL_BODY: they never wait on
 * sends in progress. A linked computer is one device for its window and every phone it relays, so two image sends in
 * flight made a Stop get 429. They have places of their own (CONTROL_AT_ONCE), so memory stays bounded.
 */
const CONTROL_ACTIONS = new Set(['interrupt', 'answer', 'permissions', 'table-stop']); const CONTROL_BODY = 512 * 1024; const CONTROL_AT_ONCE = 8;
const CHAT_BUSY = 'This device is still sending earlier messages. Wait for them to arrive, then send again.';
/** How much of a body past its limit is read and dropped so the sender gets the 413; past that the connection is cut. */
const DROP_MAX = 64 * 1024 * 1024;
/** A Windows computer's screen (Trace's screen service) asks no password of its own, so a phone needs the same setting as starting agents. */
const SCREEN_REFUSED = `This phone can’t see or control this computer’s screen. On the computer, turn on ${PHONE_ACCESS_PLACE} → Can start and stop agents for it.`;
const PASTE_REFUSED = `This phone can’t paste pictures. On the computer, turn on ${PHONE_ACCESS_PLACE} → Can start and stop agents for it.`;
const SETTINGS_REFUSED = `This phone can’t change channel settings. On the computer, turn on ${PHONE_ACCESS_PLACE} → Can start and stop agents for it.`;
const RUN_REFUSED = `This phone can’t start or stop agents. On the computer, turn on ${PHONE_ACCESS_PLACE} → Can start and stop agents for it.`;
/** A handoff is read by the next agent and synced to every computer, so it steers agents as much as starting one does. */
const HANDOFF_REFUSED = `This phone can’t leave handoffs for the agents. On the computer, turn on ${PHONE_ACCESS_PLACE} → Can start and stop agents for it.`;
/** A request for the repository, checks or backups: a pull request's text can be 10000 characters. */
const WORK_BODY = 64 * 1024;
/** A body that may hold a bot's skill (POST /api/bot-action, /api/bot-manage): 20,000 characters of text, up to 6 bytes each once JSON-escaped, with the 40,000 of a bot's instructions it may also carry. These routes only; the right is checked before the body is read. */
const BOT_SKILL_BODY = 256 * 1024;
/** A bot routine's webhook body, at most (webhook.ts WEBHOOK_BODY). */
const BOT_HOOK_BODY = 64 * 1024;
/** A phone's message for a bot's chat (POST /api/bot-chat), as /api/chat takes a message's text and images. */
const botChatSchema = z.object({ botId: z.uuid(), text: z.string().max(200_000), images: z.array(chatImage).max(10).default([]) }).strict();
const roomTeam = z.string().regex(/^t[0-9a-f]{20}$/);
export const botActionSchema = z.discriminatedUnion('action', [z.object({ action: z.literal('run'), botId: z.uuid(), routineId: z.uuid() }).strict(), z.object({ action: z.enum(['pause', 'resume']), botId: z.uuid() }).strict(), z.object({ action: z.enum(['pause-all', 'resume-all']) }).strict(),
  z.object({ action: z.literal('objective-control'), team: roomTeam, id: z.uuid(), command: z.enum(['pause', 'resume', 'cancel']) }).strict(),
  // A team by the key /api/bots gave it (a hash, or the own-folder group's), never by a folder; a waiting lesson by its id, an offered skill by its routine (docs/bots.md, section 24).
  z.object({ action: z.enum(['team-pause', 'team-resume']), team: z.string().regex(/^(own|t[0-9a-f]{20})$/) }).strict(), z.object({ action: z.enum(['lesson-approve', 'lesson-dismiss', 'lesson-undismiss']), botId: z.uuid(), id: z.uuid() }).strict(), z.object({ action: z.literal('skill-dismiss'), botId: z.uuid(), routineId: z.uuid() }).strict(),
  // An offered skill, as read in the bot's settings and as the person may have edited it: the Bots page's own limits (botSkillSchema). Its body may be as long as a skill (BOT_SKILL_BODY).
  z.object({ action: z.literal('skill-approve'), botId: z.uuid(), routineId: z.uuid(), skill: botSkillSchema }).strict()]);
/** A team's room (docs/bots.md, section 23.9): the team by a key /api/bots gave it, never a folder; a message as long as the room takes (the computer words a longer one), and a card's Stop by its bot and work. */
const roomSendSchema = z.object({ team: roomTeam, text: z.string().max(MAX_ROOM_TEXT * 2) }).strict();
const roomStopSchema = z.object({ team: roomTeam, botId: z.uuid(), work: z.uuid().optional() }).strict();
/** A task a phone makes or changes: its folder only as the computer lists it (checked in the route), its channel by id, every text bounded as the board's own are (tasks.ts). */
const taskSaveSchema = z.object({ id: z.uuid().optional(), title: z.string().trim().min(1).max(150), details: z.string().max(2000).optional(), notes: z.string().max(2000).optional(), directory: z.string().min(1).max(1000), sessionId: z.string().min(1).max(100).nullable() }).strict();
const taskIdSchema = z.object({ id: z.uuid() }).strict();
const usagePeriodSchema = z.object({ days: z.enum(['7', '14', '30']).transform((value) => Number(value) as 7 | 14 | 30) });
const taskStatusSchema = z.object({ id: z.uuid(), status: z.enum(['todo', 'working', 'review', 'done']) }).strict();
const assistantsSchema = z.discriminatedUnion('action', [z.object({ action: z.literal('decide'), id: z.uuid(), allow: z.boolean() }).strict(), z.object({ action: z.literal('pause') }).strict()]);
const resumeSchema = z.object({ key: z.string().min(1).max(200) }).strict();
/** The same limits as the desktop's Memory (memory-write); a project must be one of this computer's channels'. */
const handoffSchema = z.object({ project: z.string().min(1).max(80), title: z.string().trim().min(1).max(200), content: z.string().min(1).max(60000) }).strict();
/** The limits the window's own fields have (a name of 100 characters, a model ID of 160 in its characters, its four levels: Auto is Ask for any agent but Claude, levelFor). It names no agent, so POST /api/channel-settings, where every such change ends, checks the model for the channel's own. */
export const channelChangeSchema = z.object({ sessionId: z.string().min(1).max(100), title: z.string().trim().min(1).max(100).optional(), permissions: permissionLevelSchema.optional(),
  model: modelText.optional(), effort: effortText.nullable().optional(), directory: z.string().min(1).max(1000).optional(), confirmFull: z.literal(true).optional() }).strict();
/**
 * A phone's change to this computer's everyday settings: only the fields of shared/phone-settings.ts (switches, three
 * numbers in the ranges the computer's own Settings keeps, and bots' quiet hours as two clock times), and at least one of
 * them. Strict, so any other preference (a folder, sync, phone access, hooks, an update or screen setting) makes the
 * whole request invalid: nothing of it is saved.
 */
const quietHoursInput = z.object({ from: z.string().regex(CLOCK_TIME), to: z.string().regex(CLOCK_TIME) }).strict().refine(validQuietHours, 'Choose two different times.');
export const phoneSettingsSchema = z.object({ useClaude: z.boolean().optional(), useCodex: z.boolean().optional(), useGemini: z.boolean().optional(), updateAgents: z.boolean().optional(), suggestReplies: z.boolean().optional(), suggestRepliesOthers: z.boolean().optional(), channelTools: z.boolean().optional(), automaticMemory: z.boolean().optional(), autoApplyRules: z.boolean().optional(),
  safeActions: z.boolean().optional(), taskPullRequests: z.boolean().optional(), watchPullRequests: z.boolean().optional(), autoCleanup: z.boolean().optional(), autoChecks: z.boolean().optional(), taskTools: z.boolean().optional(), alerts: z.boolean().optional(),
  quietHours: quietHoursInput.nullable().optional(),
  dailyTokens: z.number().int().min(1).max(1e12).nullable().optional(), dailyCost: z.number().finite().min(0.01).max(1e6).nullable().optional(), limitWarning: z.number().int().min(50).max(99).nullable().optional() }).strict()
  .refine((change) => Object.values(change).some((value) => value !== undefined));
const controlSchema = z.object({ sessionId: z.string().min(1).max(100), control: z.enum(['start', 'stop', 'restart', 'close']) }).strict();
export const asideSchema = z.object({ sessionId: z.string().min(1).max(100), open: z.boolean() }).strict();
/** What a chat request may do to a side chat (RemoteSide). */
const SIDE_ACTIONS = new Set(['send', 'interrupt', 'answer']);
const undoToken = z.string().regex(/^[0-9a-f]{64}$/); const undoSession = z.string().min(1).max(100);
export const undoSchema = z.discriminatedUnion('action', [z.object({ action: z.literal('undo-status'), sessionId: undoSession }).strict(), z.object({ action: z.literal('undo-preview'), sessionId: undoSession, redo: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('undo-turn'), sessionId: undoSession, token: undoToken }).strict(), z.object({ action: z.literal('redo-turn'), sessionId: undoSession, token: undoToken }).strict()]);
/** A pasted image (PNG or JPEG, base64), at most 15 MB. */
const IMAGE_LIMIT = 15 * 1024 * 1024;
const pasteSchema = z.object({ sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), image: z.string().min(8).max(Math.ceil(IMAGE_LIMIT / 3) * 4).regex(/^[A-Za-z0-9+/]+=*$/) }).strict();
/** `attention`: an approval's answer names the request it answers (its `attentionId`), refused once that is gone. */
const inputSchema = z.object({ sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), data: z.string().min(1).max(4096), attention: z.string().min(1).max(40).optional() }).strict();
/** Unambiguous characters, so a code read off the screen can be typed on a phone. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Screens kept for replay: one per channel, and no more than this many in all (oldest started first out). */
const REPLAY_CHANNELS = 32;
const PAIRING_MINUTES = 5; const PAIRING_ATTEMPTS = 10; const STREAM_BUFFER = 2 * 1024 * 1024;
/** A phone this far behind on one channel's output is sent no more of it, only a fresh screen once it catches up (herdr's repaint). */
const STREAM_BEHIND = 256 * 1024;
/** How long a stream that caught up waits for its screen before what was held for it goes on without one (the run ended meanwhile). */
const REPAINT_WAIT_MS = 5000;
/** A Mac's own Screen Sharing gave no connection: a browser is told nothing about a refused WebSocket, so the phone asks for this. */
const MAC_SCREEN_OFF = 'This Mac’s Screen Sharing did not answer. On the Mac, turn it on in System Settings → General → Sharing → Screen Sharing.';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The phone remote. It listens only on this computer (127.0.0.1); a phone reaches it through `tailscale serve`, which
 * adds HTTPS and admits only devices on the person's tailnet. On top of that every request needs a device key, given
 * once to a phone that presents a short-lived pairing code shown on this computer. Only key hashes are stored, and a
 * key can be revoked at any time. Another computer links only with a code made for computers here, never by its
 * Tailscale login alone (owner's decision, 2026-12-06). A phone can read channel output; it types into running CLIs,
 * uses chat channels, changes settings and starts, stops, restarts or adds channels only once the person allows that
 * for it (`canRun`, off by default: watch-only until then, 2026-12-13). Another
 * of the person's computers, linked with a code made for computers, can always do those; phones see linked computers'
 * channels through this one (RemoteRelay).
 */
export class RemoteServer {
  private server: http.Server | null = null; private error: string | null = null;
  private streams = new Set<Stream>();
  private screenTickets = new Map<string, { device: string; expires: number }>(); private screens = new Set<Duplex>();
  /**
   * The phone each screen connection belongs to, open or still connecting, and whether it comes from Trace's screen
   * service: removing the phone closes all of its own, and taking its setting away closes those from the service.
   */
  private screenOwners = new Map<Duplex, { device: string; service: boolean }>();
  /** Per linked computer showing this screen: the clipboard text it last saw (a hash), and when it last asked. */
  private clipboardSeen = new Map<string, { hash: string; at: number }>();
  /** Why Trace's screen service last refused each phone, until it next lets that phone in. */
  private screenProblems = new Map<string, string>();
  /** Per phone, how many displays its last Screen found and which it showed: a browser cannot read the WebSocket's answer headers. */
  private screenDisplays = new Map<string, { displays: number; display: number }>();
  private replay = new Map<string, ScreenMirror>();
  /** Chat channels' recent events, kept whether or not phone access is on, so a phone opening a chat sees its thread. */
  private chats = new ChatReplayBuffer();
  /** `id`: each request its own (attentionIds), so two alike in a row are told apart. */
  private attention = new Map<string, { runId: string; message: string; kind?: AttentionKind; id: string }>(); private attentionIds = 0;
  /** Why a channel's last run stopped with an error, until it starts again; linked computers alert on it. */
  private failures = new Map<string, string>();
  /**
   * Channels whose agent finished a turn nobody has looked at yet: the window's Done, which it sets (`setDone`). Looking
   * at one on a phone or a linked computer's tab clears it here and in the window (`onSeen`), as herdr's seen state does.
   */
  private done = new Set<string>();
  /**
   * Channels the window's tiles show Ready (between turns) and with a hierarchy plan waiting at review (`setTurns`, read
   * from the tiles' own channelState), so phones and linked computers show the same state (1.72). Empty with no window.
   */
  private ready = new Set<string>(); private review = new Set<string>();
  /** Channels the person marked finished in the window's sidebar (`setFinished`). */
  private finished = new Set<string>();
  /** A phone or linked computer looked at a channel of this computer: the window clears its Done. */
  onSeen: (sessionId: string) => void = () => {};
  private pairing: { code: string; expires: number; attempts: number; kind: RemoteDeviceKind } | null = null;
  private relay: RemoteRelay | null = null;
  /** This Trace's version, told to each phone as its stream opens, so the phone app reloads itself after an update (it is saved on the phone and would otherwise stay the old one until reloaded by hand). */
  version: string | null = null;
  /** This computer's sync identity, given to a computer that links to it so it can recognise this one in Drive. */
  identity: { id: string; name: string } | null = null;
  /**
   * The person's other computers' remote addresses (https://name.tailnet.ts.net). The phone app one of them served may
   * call this computer directly when that one is off, so these origins are allowed alongside this computer's own.
   */
  allowedOrigins: () => string[] = () => [];
  /** A start still listening: a second start (startup and a toggle at once) or a stop waits for it. */
  private starting: Promise<void> | null = null; private stopping: Promise<void> | null = null;
  /** When each device last wrote a handoff. */
  private handoffs = new Map<string, number>();
  /** When a linked computer last had Trace here restart or start an update (TRACE_CONTROL_MS). */
  private controlledAt = { restart: 0, update: 0 };
  /** Chat requests in progress, per device (CHAT_AT_ONCE). */
  private chatting = new Map<string, number>();
  /** Requests that steer a run taken while a device's chat places are full, per device (CONTROL_AT_ONCE). */
  private controlling = new Map<string, number>();
  /** Runs work holding one of a device's places. */
  private async counted<T>(places: Map<string, number>, id: string, work: () => Promise<T>) {
    places.set(id, (places.get(id) ?? 0) + 1);
    try { return await work(); } finally { const left = (places.get(id) ?? 1) - 1; if (left > 0) places.set(id, left); else places.delete(id); }
  }
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private detailKept = new Map<string, { at: number; answer: Promise<unknown> }>(); private detailReading = 0;
  private channelsTimer: ReturnType<typeof setTimeout> | null = null; private sentChannels = '';
  tailscale: TailscaleState = { installed: false, running: false, host: null, serving: false, funnel: false, error: null };
  /** The last failed `tailscale serve`, and the Tailscale page that fixes it; both clear once HTTPS works. */
  serveProblem: ServeProblem | null = null; serveLink: string | null = null;
  /** Whether paired devices still reach this computer; told to the window as it changes. */
  readonly reach: PhoneReach; onReach: (problem: PhoneUnreachable | null) => void = () => {};
  private alerted = new Map<string, number>();
  /**
   * Channels a phone is showing at its own size, like tmux: the CLI redraws for the phone, and the desktop's size is
   * kept to put back when the phone leaves the channel or disconnects, or the person types at the desktop.
   */
  private phoneSizes = new Map<string, { device: string; runId: string; desktop: { cols: number; rows: number }; cols: number; rows: number; forced: boolean; at: number }>();
  /** Sizes asked for by viewers that only watch a channel, drawn once that viewer types into it (`used`), never on a timer. `at`: when asked. */
  private wants = new Map<string, { device: string; runId: string; cols: number; rows: number; at: number }>();
  /**
   * Which of this computer's phones last asked for its size on a linked computer's channel. The linked computer sees all
   * of them as this one computer, so only that phone leaving gives the channel back; another phone leaving keeps it.
   */
  private asides = new Set<string>(); private sides = new Map<string, RemoteSide>(); private sidesKey = '';
  private relaySizes = new Map<string, { device: string; at: number }>();
  /** When each linked computer last said its person was using this computer's channels (`/api/active`). */
  private sender: PushSender;
  constructor(private root: string, private host: RemoteHost, readonly port = REMOTE_PORT, private phoneRoot = '', sender?: PushSender) { this.sender = sender ?? pushSender(() => this.vapid()); this.reach = new PhoneReach(root, (problem) => this.onReach(problem)); }

  /** This computer's VAPID key pair, made the first time a phone asks to turn on alerts. */
  private vapid(): VapidKeys {
    const existing = load(this.root, 'remote-push.json', vapidSchema.nullable(), null); if (existing) return existing;
    const keys = vapidKeys(); save(this.root, 'remote-push.json', keys); return keys;
  }
  private setPush(id: string, push: z.infer<typeof subscriptionSchema> | undefined) {
    const devices = this.devices(); const device = devices.find((item) => item.id === id); if (!device) return false;
    if (push) device.push = push; else delete device.push; this.saveDevices(devices); return true;
  }
  /** Sends an alert to every phone that turned alerts on; a subscription the push service reports gone is forgotten. Whether a push service took it for some phone. */
  private async alert(sessionId: string, kind: 'waiting' | 'failed' | 'replied' | 'test' | 'bot', title: string, body: string, only?: string, data?: { view: 'bots'; botId: string | null } | { view: 'assistants' }): Promise<boolean> {
    // A bot's alert is keyed `bot:<id>` (its sessionId here), and its pace is the bots' own (bots/notify.ts: dedupe and hourly caps).
    const key = kind === 'bot' ? sessionId : `${sessionId}:${kind}`; const now = Date.now();
    // A finished reply is told of once, after its own wait (replied).
    if (kind !== 'test' && kind !== 'bot' && kind !== 'replied') { if (now - (this.alerted.get(key) ?? 0) < ALERT_INTERVAL) return false; this.alerted.set(key, now); }
    // Only a phone that may answer is told what an assistant asks.
    const targets = this.devices().filter((device) => device.push && (!only || device.id === only) && (kind !== 'replied' || device.replies) && (data?.view !== 'assistants' || this.me(device).canRun));
    const sent = await Promise.all(targets.map(async (device) => {
      // A newer alert replaces one still queued for the phone only for the same channel and kind (RFC 8030 topics, at
      // most 32 URL-safe characters), so a phone that was offline still hears about every channel.
      const topic = kind[0] + createHash('sha256').update(sessionId).digest('base64url').slice(0, 24);
      const result = await this.sender(device.push!, data ? { title, body, tag: key, ...data } : { title, body, sessionId: this.tileOf(sessionId), tag: key }, { topic });
      if (result === 'gone') this.setPush(device.id, undefined);
      return result === 'sent';
    }));
    return sent.some(Boolean);
  }
  private channelLabel(sessionId: string) {
    const seated = this.tileOf(sessionId) !== sessionId; const channel = this.channels().find((item) => item.sessionId === this.tileOf(sessionId));
    const engine = seated ? this.host.sessions().find((session) => session.id === sessionId)?.engine : undefined;
    return channel ? `CH${channel.channel} · ${channel.title}${engine ? ` (${engine === 'codex' ? 'Codex' : engine === 'gemini' ? 'Gemini' : 'Claude'})` : ''}` : 'A channel';
  }
  /** The channel a session is shown as: a Round Table's partner goes by the lead it sits with. */
  private tileOf(sessionId: string) { return this.host.sessions().find((session) => session.id === sessionId)?.seatedAt ?? sessionId; }
  /**
   * A bot's news for phones that turned alerts on (docs/bots.md, section 14), while Phone access is on: tapping it opens
   * the phone's Bots page on that bot (`view`, `botId`; null: several bots). A newer one replaces the bot's last one still
   * shown or queued (its tag and topic), as a channel's do; the Bots page keeps every run. Whether a phone took it: when
   * none did, what waited out quiet hours goes to the desktop instead (bots/notify.ts).
   */
  async botAlert(botId: string | null, title: string, body: string): Promise<boolean> {
    if (!this.server) return false;
    return await this.alert(`bot:${botId ?? 'all'}`, 'bot', title.slice(0, 200), body.slice(0, ALERT_BODY), undefined, { view: 'bots', botId });
  }
  /** An assistant waits for the person's yes: phones that may give it, told each time (the requests waiting at once are few). */
  async assistantAlert(title: string, body: string): Promise<boolean> { return this.server ? await this.alert('assistants', 'bot', title.slice(0, 200), body.slice(0, ALERT_BODY), undefined, { view: 'assistants' }) : false; }
  /** What assistants ask, or whether they can reach Trace, changed. */
  assistantsChanged() { if (!this.host.assistants) return; const devices = this.devices(); const text = `event: assistants\ndata: ${eventJSON({ assistants: this.host.assistants.read() })}\n\n`; for (const stream of this.streams) if (stream.kind === 'phone' && this.runs(stream.device, devices)) this.write(stream, text); }
  /** A test alert to one phone, from Settings on the computer. */
  async testAlert(id: string) {
    const device = this.devices().find((item) => item.id === id); if (!device) throw new HubError('REMOTE_DEVICE', 'That phone is no longer paired.');
    if (!device.push) throw new HubError('REMOTE_ALERTS_OFF', `Alerts are not on for ${device.name}. Turn them on in Trace on the phone.`);
    await this.alert('test', 'test', 'Trace alerts are on', `${device.name} will be told when a channel needs you.`, id);
    return this.status();
  }

  private devices(): Device[] { return load(this.root, 'remote-devices.json', devicesSchema, []); }
  /** Writes the paired devices only if the whole list reads back: a bad entry leaves the previous file as it was. */
  private saveDevices(devices: Device[]) { save(this.root, 'remote-devices.json', devicesSchema.parse(devices)); }
  private settings() { return load(this.root, 'remote.json', settingsSchema, { enabled: false }); }
  get enabled() { return this.settings().enabled; }

  async setEnabled(enabled: boolean) { save(this.root, 'remote.json', { ...this.settings(), enabled }); if (enabled) await this.start(); else await this.stop(); }
  async start() {
    // Waits for a start or stop under way, then looks again: a stop waiting on a start closes what that start opened.
    while (this.starting || this.stopping) await (this.starting ?? this.stopping)!.catch(() => {});
    if (this.server || !this.enabled) return;
    this.starting = this.listen().finally(() => { this.starting = null; }); return this.starting;
  }
  private async listen() {
    const server = http.createServer((request, response) => { void this.handle(request, response).catch((error) => { if (!response.headersSent) this.failed(response, error); else response.destroy(); }); });
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(this.port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
      this.server = server; this.error = null;
      server.on('upgrade', (request, socket, head) => void this.upgrade(request, socket, head).catch(() => socket.destroy()));
      for (const run of this.host.running()) if (!this.replay.has(run.sessionId)) this.mirror(run.sessionId, run.runId);
      // Every 10 seconds (1.35.1; was 25), so a linked computer notices a dead link within 30 (herdr pings every 5).
      this.heartbeat = setInterval(() => { for (const stream of this.streams) this.write(stream, ': ping\n\n'); this.releaseOrphans(); }, 10000);
    } catch (error) {
      this.error = (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${this.port} on this computer is in use by another program.` : 'The phone remote could not start.';
    }
  }
  async stop() {
    const stopping = this.stopping = this.close();
    try { await stopping; } finally { if (this.stopping === stopping) this.stopping = null; }
  }
  private async close() {
    await this.starting?.catch(() => {});
    for (const timer of this.unread.values()) clearTimeout(timer); this.unread.clear(); if (this.heartbeat) clearInterval(this.heartbeat); this.heartbeat = null; if (this.channelsTimer) clearTimeout(this.channelsTimer); this.channelsTimer = null;
    for (const stream of this.streams) stream.response.end(); this.streams.clear();
    for (const socket of this.screens) socket.destroy(); this.screens.clear(); this.screenOwners.clear(); this.screenTickets.clear();
    for (const id of [...this.replay.keys()]) this.forget(id);
    const server = this.server; this.server = null; this.pairing = null;
    if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  }
  /**
   * A phone's Screen: its WebSocket, opened with a ticket from /api/phone-screen-ticket, carries a VNC stream: from this
   * computer's own screen-sharing server (a Mac, which still asks for its user name and password; they go from the phone to
   * it, not to Trace), or from Trace's screen service (Windows, which the ticket alone lets in).
   */
  private async upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer) {
    // Node takes its own error handler off an upgraded socket: without one, a phone dropping the connection while the
    // screen is still being reached (the service starting, or the Mac's port connecting) is an uncaught error in Trace's
    // main process. A close before the stream is passed on lets go of its place, so whatever was opening for it is dropped.
    socket.on('error', () => { /* It closes; handled there. */ });
    socket.once('close', () => { this.screens.delete(socket); this.screenOwners.delete(socket); });
    const refuse = (status: number, text: string) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/screen' && url.pathname !== '/api/phone-screen') return refuse(404, 'Not Found');
    // Another computer asking for a Trace screen service here: there is none (on Windows with Share this screen on,
    // `tailscale serve` sends /api/screen to the service, not here). Not a refusal, so it tries the computer's own
    // screen sharing (a Mac's) instead of reporting that this computer refused.
    if (request.headers.upgrade?.toLowerCase() === 'trace-screen') return refuse(404, 'Not Found');
    if (!this.allowedHost(request.headers.host) || request.headers['tailscale-funnel-request'] !== undefined) return refuse(403, 'Forbidden');
    // The phone app served by another of the person's computers may connect here directly (its own computer off), as
    // its other requests do (see handle()); it still needs a ticket of its own.
    const origin = request.headers.origin;
    if (origin && !this.ownOrigin(origin) && !this.allowedOrigins().includes(origin.replace(/\/$/, '').toLowerCase())) return refuse(403, 'Forbidden');
    const ticket = this.screenTickets.get(url.searchParams.get('ticket') ?? ''); this.screenTickets.delete(url.searchParams.get('ticket') ?? '');
    if (!ticket || ticket.expires < Date.now() || !this.devices().some((device) => device.id === ticket.device)) return refuse(401, 'Unauthorized');
    const key = request.headers['sec-websocket-key'];
    if (request.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string') return refuse(400, 'Bad Request');
    const target = this.host.screenTarget?.(); const service = !target && this.host.screenService?.() && this.host.openScreenService;
    if (!target && !service) return refuse(409, 'Conflict');
    // The setting is read again here: it may have been turned off since the ticket was given.
    { const now = this.devices().find((device) => device.id === ticket.device); if (!now || !this.me(now).canRun) return refuse(403, 'Forbidden'); }
    if (this.screens.size >= MAX_SCREENS) return refuse(429, 'Too Many Requests');
    this.screens.add(socket); this.screenOwners.set(socket, { device: ticket.device, service: Boolean(service) });
    // The phone's WebSocket carries the VNC bytes both ways, once the server is there.
    const pipe = (server: Duplex, first: Buffer) => {
      const end = () => { this.screens.delete(socket); this.screenOwners.delete(socket); server.destroy(); socket.destroy(); };
      const protocol = String(request.headers['sec-websocket-protocol'] ?? '').split(',')[0].trim();
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n${protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : ''}\r\n`);
      if (first.length) socket.write(frame(first));
      const reader = new FrameReader();
      const receive = (chunk: Buffer) => {
        try {
          for (const event of reader.push(chunk)) {
            if (event.type === 'data') { if (!server.write(event.data)) socket.pause(); }
            else if (event.type === 'ping') socket.write(frame(event.data, 0xa));
            else { socket.write(frame(Buffer.alloc(0), 0x8)); end(); return; }
          }
        } catch { end(); }
      };
      if (head.length) receive(head);
      socket.on('data', receive);
      // Each side waits while the other is behind (a phone on a slow link), so screen data queues there, not in Trace.
      server.on('data', (data: Buffer) => { if (!socket.write(frame(data))) server.pause(); });
      socket.on('drain', () => server.resume()); server.on('drain', () => socket.resume());
      server.once('close', end); server.on('error', end); socket.once('close', end); socket.once('error', end);
    };
    if (service) {
      const phone = this.devices().find((device) => device.id === ticket.device)?.name ?? 'A phone';
      // Taken away (or the phone gone) while the service was answering: nothing is passed on.
      const display = Math.min(MAX_DISPLAYS, Math.max(0, Math.trunc(Number(url.searchParams.get('display'))) || 0));
      try { const opened = await service(phone, display); if (opened.displays === undefined) this.screenDisplays.delete(ticket.device); else this.screenDisplays.set(ticket.device, { displays: opened.displays, display: opened.display ?? display }); if (socket.destroyed || !this.screenOwners.has(socket)) { opened.socket.destroy(); this.screens.delete(socket); this.screenOwners.delete(socket); socket.destroy(); return; } this.screenProblems.delete(ticket.device); pipe(opened.socket, opened.head); }
      // A browser is told nothing about a refused WebSocket, so why is kept for the phone to ask (GET /api/phone-screen-problem).
      catch (error) { this.screenProblems.set(ticket.device, screenProblem(error)); this.screens.delete(socket); this.screenOwners.delete(socket); if (!socket.writableEnded) refuse(502, 'Bad Gateway'); }
      return;
    }
    const server = net.connect(target!.port, target!.host);
    const failed = () => { this.screenProblems.set(ticket.device, MAC_SCREEN_OFF); this.screens.delete(socket); this.screenOwners.delete(socket); if (!socket.writableEnded) refuse(502, 'Bad Gateway'); server.destroy(); socket.destroy(); };
    server.once('error', failed); server.once('connect', () => { server.off('error', failed); this.screenProblems.delete(ticket.device); if (!this.screenOwners.has(socket)) { server.destroy(); return; } pipe(server, Buffer.alloc(0)); });
  }
  get address() { return this.server ? (this.server.address() as AddressInfo).port : null; }

  /** Starts pairing: a code good for five minutes and ten tries, shown on this computer as a QR link. */
  /**
   * The code decides what pairs: a phone (watch only until `canRun` is turned on for it) or another computer (types, starts and stops channels). What the
   * other side asks for does not, so a phone's code can never link a computer.
   */
  pair(kind: RemoteDeviceKind = 'phone') {
    if (!this.server) throw new HubError('REMOTE_OFF', 'Turn on phone access first.');
    if (this.devices().length >= 20) throw new HubError('REMOTE_LIMIT', 'Up to 20 phones and computers can be paired. Remove one first.');
    const code = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    this.pairing = { code, expires: Date.now() + PAIRING_MINUTES * 60000, attempts: 0, kind };
    return this.status();
  }
  cancelPairing() { this.pairing = null; return this.status(); }
  /** Closes the phones' screen connections that match, open or still connecting (a pending one sees it is gone). */
  private closeScreens(matches: (owner: { device: string; service: boolean }) => boolean) {
    for (const [socket, owner] of [...this.screenOwners]) if (matches(owner)) { this.screenOwners.delete(socket); this.screens.delete(socket); socket.destroy(); }
  }
  /**
   * Devices that are gone (removed here, removed through the linked computer that gave them their key, or their key
   * replaced): their streams end, their screens close (open or still connecting), and their unused screen tickets go,
   * so removing one locks it out at once.
   */
  private dropped(ids: Set<string>) {
    if (!ids.size) return;
    for (const stream of this.streams) if (ids.has(stream.device)) { stream.response.end(); this.streams.delete(stream); }
    this.closeScreens((owner) => ids.has(owner.device));
    for (const [value, ticket] of [...this.screenTickets]) if (ids.has(ticket.device)) this.screenTickets.delete(value);
  }
  /**
   * Phones removed here, or whose key here was replaced: linked computers forget the keys they gave them through this
   * one, and do the same for keys they in turn gave through themselves, so a removal reaches every key derived from it.
   */
  private cascade(devices: Device[]) { for (const device of devices) if ((device.kind ?? 'phone') === 'phone') void this.relay?.revokePhone?.(device.id).catch(() => {}); }
  /** A passed-on phone as REMOVED_FILE keeps it: by its computer's machine id (the same when it links again) and its id there. */
  private removedKey(devices: Device[], relayKey: string) { const owner = relayKey.split(':')[0]; return `${devices.find((item) => item.id === owner)?.machineId ?? owner}:${relayKey.slice(owner.length + 1)}`; }
  private removedPhones(): string[] { return load(this.root, REMOVED_FILE, removedSchema, []); }
  revoke(id: string) {
    const devices = this.devices(); const device = devices.find((item) => item.id === id); if (!device) throw new HubError('REMOTE_DEVICE', 'That phone is no longer paired.');
    // A phone a linked computer passed on, removed here: that computer may not get it a new key (see REMOVED_FILE).
    if (device.relayKey) { const key = this.removedKey(devices, device.relayKey); const list = this.removedPhones(); if (!list.includes(key)) save(this.root, REMOVED_FILE, [...list, key].slice(-REMOVED_MAX)); }
    // A linked computer's phones were given keys here through it (relayKey `<its id>:<phone>`): they go with it.
    const removed = new Set([id, ...devices.filter((item) => item.relayKey?.startsWith(id + ':')).map((item) => item.id)]);
    this.saveDevices(devices.filter((item) => !removed.has(item.id)));
    this.dropped(removed); this.cascade(devices.filter((item) => removed.has(item.id)));
    return this.status();
  }
  /** Lets a phone start, stop, restart and add channels, or takes that away; its open streams hear at once (`me`). */
  setCanRun(id: string, canRun: boolean) {
    const devices = this.devices(); const device = devices.find((item) => item.id === id); if (!device) throw new HubError('REMOTE_DEVICE', 'That phone is no longer paired.');
    if (device.kind === 'computer') throw new HubError('REMOTE_COMPUTER', `A linked computer can always start and stop channels. Remove it under ${OTHER_COMPUTERS_PLACE} to stop that.`);
    if (canRun) device.canRun = true; else delete device.canRun; this.saveDevices(devices);
    // Taken away: its open screens from Trace's screen service close (a Mac's own Screen Sharing asks its own password).
    if (!canRun) this.closeScreens((owner) => owner.device === id);
    const payload = `event: me\ndata: ${eventJSON(this.me(device))}\n\n`; for (const stream of this.streams) if (stream.device === id) this.write(stream, payload);
    // Allowed now: what an assistant asks already waits for it too.
    if (canRun) this.assistantsChanged();
    return this.status();
  }
  private me(device: Device): RemoteMe { const kind = device.kind ?? 'phone'; return { id: device.id, name: device.name, kind, canRun: kind === 'computer' || device.canRun === true, computer: this.identity?.id ?? null, ...(this.host.agents ? { agents: this.host.agents() } : {}), ...(this.host.engines ? { engines: this.host.engines() } : {}), ...(this.host.start ? { starts: true as const } : {}), ...(this.host.openTable ? { tables: true as const } : {}), ...(this.host.undo ? { manages: true as const } : {}) }; }
  /** A linked computer's channel a phone changes through this one; null for this computer's own, one nobody runs, and a linked computer's request (it is never given channels this one passes on). */
  private managed(kind: RemoteDeviceKind, sessionId: string) { return kind === 'phone' && !this.local(sessionId) ? this.relay?.manage?.(sessionId) ?? null : null; }
  /** The agent of a channel here, or of a linked computer's that a phone changes through this one; undefined when neither lists it (a bot's own chat). */
  private engineOf(sessionId: string) { return (this.host.sessions().find((session) => session.id === sessionId) ?? this.relay?.channels().find((channel) => channel.sessionId === sessionId))?.engine; }
  /** The device as stored now: a request whose body took a while is judged on the latest permission, or refused if removed. */
  private current(id: string) { return this.devices().find((item) => item.id === id) ?? null; }
  status(): RemoteStatus {
    const base = this.tailscale.serving && this.tailscale.host ? `https://${this.tailscale.host}/` : null;
    const pairing = this.pairing && this.pairing.expires > Date.now() ? { code: this.pairing.code, url: (base ?? `http://127.0.0.1:${this.port}/`) + PAIRING_PREFIX + this.pairing.code, expiresAt: new Date(this.pairing.expires).toISOString(), kind: this.pairing.kind } : null;
    return { enabled: this.enabled, listening: Boolean(this.server), port: this.port, url: base, error: this.error, tailscale: this.tailscale, pairing, serveProblem: this.tailscale.serving ? null : this.serveProblem, unreachable: this.reach.problem,
      devices: this.devices().map(({ id, name, createdAt, lastSeen, push, kind, canRun }): RemoteDevice => ({ id, name, createdAt, lastSeen, notifications: Boolean(push), kind: kind ?? 'phone', canRun: kind === 'computer' || canRun === true })) };
  }

  /** Every session event passes through here: output is kept for replay and sent to phones watching that channel. */
  onSessionEvent(event: SessionEvent) {
    if (event.type === 'started' || event.type === 'exit') { this.phoneSizes.delete(event.sessionId); this.wants.delete(event.sessionId); }
    if (event.type === 'started') {
      this.forget(event.sessionId); if (this.server) this.mirror(event.sessionId, event.runId);
      this.attention.delete(event.sessionId); this.failures.delete(event.sessionId); this.done.delete(event.sessionId); this.broadcastChannels(); return;
    }
    if (event.type === 'data') { this.output(event.sessionId, event.runId, event.data); return; }
    if (event.type === 'attention') {
      const message = event.message.length > ATTENTION_LIMIT ? event.message.slice(0, ATTENTION_LIMIT - 1) + '…' : event.message;
      this.attention.set(event.sessionId, { runId: event.runId, message, id: `a${++this.attentionIds}`, ...(event.kind ? { kind: event.kind } : {}) }); this.broadcastChannels();
      // A push message is one 4 KB record; the desktop's own alert shows as much. A bot's chat on the Bots page is named by its bot, and opens the phone's Bots at it.
      const bot = this.host.botChatName?.(event.sessionId) ?? null;
      if (this.server) void (bot ? this.alert(event.sessionId, 'waiting', `${bot.name} needs you`, message.slice(0, ALERT_BODY), undefined, { view: 'bots', botId: bot.botId }) : this.alert(event.sessionId, 'waiting', `${this.channelLabel(event.sessionId)} needs you`, message.slice(0, ALERT_BODY))).catch(() => {});
      return;
    }
    // The phone shows why a CLI stopped the way the desktop does.
    if (event.type === 'exit') this.output(event.sessionId, event.runId, exitNotice(event.exitCode, event.signal, event.diagnostic));
    // A run that failed carries a diagnostic; a run the person stopped does not.
    if (event.type === 'exit' && event.exitCode !== 0 && event.diagnostic) this.failures.set(event.sessionId, event.diagnostic.split('\n')[0].slice(0, 160));
    // A bot's chat on the Bots page is no channel: its alert names the bot and opens the phone's Bots at it, as its approval's does.
    if (event.type === 'exit' && event.exitCode !== 0 && event.diagnostic && this.server) { const bot = this.host.botChatName?.(event.sessionId) ?? null; const why = event.diagnostic.split('\n')[0].slice(0, 160);
      void (bot ? this.alert(event.sessionId, 'failed', `${bot.name}’s chat stopped with an error`, exitReason(event.diagnostic).slice(0, 160), undefined, { view: 'bots', botId: bot.botId }) : this.alert(event.sessionId, 'failed', `${this.channelLabel(event.sessionId)} stopped with an error`, why)).catch(() => {}); }
    if (event.type === 'exit') this.done.delete(event.sessionId);
    if (event.type === 'answered' || event.type === 'exit') { this.attention.delete(event.sessionId); this.broadcastChannels(); }
  }
  /** Whether this computer's channel still waits on the request a phone answers (the same run and request, by its id). */
  private stillWaiting(sessionId: string, runId: string, id: string) { const waiting = this.local(sessionId) ? this.attention.get(sessionId) : undefined; return waiting?.runId === runId && waiting.id === id; }
  /** The channels the window shows as Done now (the whole set each time); phones and linked computers are told of a change. */
  setDone(sessionIds: string[]) {
    const next = new Set(sessionIds); if (next.size === this.done.size && [...next].every((id) => this.done.has(id))) return;
    const finished = sessionIds.filter((id) => !this.done.has(id)); this.done = next; this.broadcastChannels();
    if (this.server) for (const id of finished) this.replied(id);
  }
  /** Channels whose finished reply waits to be looked at before phones are told of it. */
  private unread = new Map<string, NodeJS.Timeout>();
  /** An agent finished with nobody looking: phones that asked for it are told, unless someone looks at the reply first. */
  private replied(sessionId: string) {
    clearTimeout(this.unread.get(sessionId));
    const timer = setTimeout(() => { this.unread.delete(sessionId); if (this.server && this.done.has(sessionId) && !this.attention.has(sessionId)) void this.alert(sessionId, 'replied', `${this.channelLabel(sessionId)} finished`, 'Its reply is ready to read.').catch(() => {}); }, REPLY_ALERT_AFTER);
    timer.unref(); this.unread.set(sessionId, timer);
  }
  /** The channels the window shows Ready, and with a plan at review, now (the whole sets each time); phones and linked computers are told of a change. */
  setTurns(ready: string[], review: string[]) {
    const same = (set: Set<string>, ids: string[]) => ids.length === set.size && ids.every((id) => set.has(id));
    if (same(this.ready, ready) && same(this.review, review)) return;
    this.ready = new Set(ready); this.review = new Set(review); this.broadcastChannels();
  }
  /** The channels marked finished in the window now (the whole set each time). */
  setFinished(ids: string[]) {
    if (ids.length === this.finished.size && ids.every((id) => this.finished.has(id))) return;
    this.finished = new Set(ids); this.broadcastChannels();
  }
  /** The chats a side question can be asked of, and the side chats open in the window by their chat (the whole set each time). A closed one's thread is let go. */
  setSides(asides: string[], sides: Record<string, RemoteSide>) {
    const next = JSON.stringify([asides, sides]); if (next === this.sidesKey) return; this.sidesKey = next;
    const kept = new Set(Object.values(sides).map((side) => side.id)); for (const side of this.sides.values()) if (!kept.has(side.id)) this.chats.forget(side.id);
    this.asides = new Set(asides); this.sides = new Map(Object.entries(sides)); this.broadcastChannels();
  }
  /** Whether this id is a side chat open here: a chat to read and write, and nothing else a channel is. */
  private side(sessionId: string) { return [...this.sides.values()].some((side) => side.id === sessionId); }
  /** Someone looked at one of this computer's channels elsewhere: its Done clears for every device, and in the window. */
  private seen(sessionId: string) { if (this.done.delete(sessionId)) this.broadcastChannels(); this.onSeen(sessionId); }
  /**
   * Every chat event the owning window gets: kept for replay, and sent to phones following that channel and to linked
   * computers (which pass it on to their own phones and tabs).
   */
  onChat(full: ChatEnvelope) {
    const envelope = forFollowers(full); this.chats.record(envelope);
    // A reply that ended in a bot's chat (not one that failed), as the window counts its unread: phones count theirs from it.
    if (full.event.type === 'done' && !full.event.isError && this.host.botChats?.().includes(full.sessionId)) this.replies.set(full.sessionId, (this.replies.get(full.sessionId) ?? 0) + 1);
    const payload = `event: chat\ndata: ${eventJSON(envelope)}\n\n`;
    for (const stream of this.streams) if (stream.sessionId === envelope.sessionId || stream.all) this.write(stream, payload);
  }
  /** A chat event from a channel on a linked computer, for this computer's phones following it. */
  relayChat(envelope: ChatEnvelope) {
    const payload = `event: chat\ndata: ${eventJSON(envelope)}\n\n`;
    for (const stream of this.streams) if (stream.kind === 'phone' && stream.sessionId === envelope.sessionId) this.write(stream, payload);
  }
  /** A chat's recent events, here or (for phones) on the linked computer that runs it. */
  private chatReplay(sessionId: string, kind: RemoteDeviceKind): ChatReplay | null {
    if (this.local(sessionId) || this.side(sessionId)) return this.chats.take(sessionId);
    return kind === 'phone' ? this.relay?.relayChatReplay?.(sessionId) ?? null : null;
  }
  private output(sessionId: string, runId: string, data: string) {
    const mirror = this.replay.get(sessionId); if (mirror?.runId === runId) mirror.write(data);
    if (!this.streams.size) return;
    const payload = `event: output\ndata: ${eventJSON({ sessionId, runId, data })}\n\n`;
    for (const stream of this.streams) if (stream.sessionId === sessionId || stream.all) this.write(stream, payload);
  }
  /** Screens are kept only while phone access is on; turned on mid-run, a channel's screen starts from that point. */
  private mirror(sessionId: string, runId: string) {
    const run = this.host.running().find((item) => item.runId === runId);
    this.replay.set(sessionId, new ScreenMirror(runId, run?.cols ?? 80, run?.rows ?? 24));
    while (this.replay.size > REPLAY_CHANNELS) this.forget(this.replay.keys().next().value!);
  }
  private forget(sessionId: string) { this.replay.get(sessionId)?.dispose(); this.replay.delete(sessionId); }
  /**
   * The saved workspace changed (channels added, removed, renamed or reordered) or a terminal was resized. Both come
   * often, so phones are told shortly after, and only when the channel list they see is different.
   */
  channelsChanged() {
    // Channels that left the workspace keep no screen or prompt here, whether or not a phone is connected.
    // A bot's chat the host runs is no channel, but phones follow it as one: its replay and its approval stay (docs/bots.md, section 22).
    const current = new Set([...this.host.sessions().map((session) => session.id), ...(this.host.botChats?.() ?? [])]);
    for (const id of [...this.replay.keys()]) if (!current.has(id)) this.forget(id);
    for (const id of this.chats.sessionIds()) if (!current.has(id)) this.chats.forget(id);
    for (const id of [...this.attention.keys()]) if (!current.has(id)) this.attention.delete(id);
    for (const id of [...this.failures.keys()]) if (!current.has(id)) this.failures.delete(id);
    for (const id of [...this.done]) if (!current.has(id)) this.done.delete(id);
    for (const key of [...this.alerted.keys()]) if (!current.has(key.slice(0, key.lastIndexOf(':')))) this.alerted.delete(key);
    if (this.channelsTimer || !this.streams.size) return;
    this.channelsTimer = setTimeout(() => { this.channelsTimer = null; if (JSON.stringify(this.channels()) !== this.sentChannels) this.broadcastChannels(); }, 250);
  }
  /**
   * A terminal was resized. Phones watching it get the new size at once, ahead of any output the CLI draws at that
   * size (output is batched for a few milliseconds before it is sent), so the phone's screen lays it out the same way.
   */
  resized(sessionId: string) {
    const run = this.host.running().find((item) => item.sessionId === sessionId);
    if (run?.cols && run.rows) { const mirror = this.replay.get(sessionId); if (mirror?.runId === run.runId) mirror.resize(run.cols, run.rows); const payload = `event: resize\ndata: ${eventJSON({ sessionId, runId: run.runId, cols: run.cols, rows: run.rows })}\n\n`; for (const stream of this.streams) if (stream.sessionId === sessionId || stream.all) this.write(stream, payload); }
    this.channelsChanged();
  }
  /** The person typed on the desktop: a waiting prompt is answered there, and a channel a phone resized is given back. */
  personInput(sessionId: string, data: string) {
    if (isPersonInput(data) && this.attention.delete(sessionId)) this.broadcastChannels();
    const hold = this.phoneSizes.get(sessionId); if (hold && isPersonInput(data)) this.release(sessionId, hold.device);
  }
  /**
   * The desktop window resized a channel (its layout changed, a tile was selected, the window moved). While a phone
   * shows that channel at the phone's size, the phone's size stays: changing it under the phone would leave the phone's
   * screen drawn for the wrong size. The desktop's new size is kept and put back when the phone lets go. Returns true
   * when the resize is held back.
   */
  desktopResize(sessionId: string, runId: string, cols: number, rows: number) {
    const hold = this.phoneSizes.get(sessionId); if (!hold || hold.runId !== runId) return false;
    hold.desktop = { cols, rows }; return true;
  }
  /**
   * A phone or a linked computer's tile asking to draw a channel at its own size. One rule decides whose size a channel
   * has (1.35.2, from herdr-core's viewers.rs): the viewer that last used that channel leads. `force` means the person
   * used it there (the phone app asks only then: opening the channel, touching it, typing, "Fit to phone"), so that
   * viewer leads at once. Without it (a linked computer's tile merely shown) the viewer only watches: its size is kept
   * and drawn when the person types into that tile. The desktop leads again when the person types in that channel's
   * tile or focuses it (`personInput`, `desktopFocus`). Before, idle times, the window being in front and a phone's
   * quiet time decided, which drew channels at another computer's size while the person only read them.
   * Returns whether the viewer now has its size.
   */
  private phoneSize(device: string, sessionId: string, runId: string, cols: number, rows: number, force = false): boolean {
    const run = this.host.running().find((item) => item.sessionId === sessionId && item.runId === runId);
    if (!run || !this.host.resize) throw new HubError('STALE_SESSION', 'This channel is not running.');
    // Only watching now: a viewer that led steps back (its phone left the channel), and its size is kept for when it is used.
    if (!force) { if (this.phoneSizes.get(sessionId)?.device === device) this.release(sessionId, device); this.wants.set(sessionId, { device, runId, cols, rows, at: Date.now() }); return false; }
    this.wants.delete(sessionId); this.apply(device, sessionId, runId, cols, rows, force); return true;
  }
  /** Draws a channel at a phone's size, remembering the desktop's size the first time. */
  private apply(device: string, sessionId: string, runId: string, cols: number, rows: number, forced: boolean) {
    const run = this.host.running().find((item) => item.sessionId === sessionId && item.runId === runId); if (!run || !this.host.resize) return;
    const hold = this.phoneSizes.get(sessionId);
    const desktop = hold?.runId === runId ? hold.desktop : { cols: run.cols ?? 80, rows: run.rows ?? 24 };
    this.phoneSizes.set(sessionId, { device, runId, desktop, cols, rows, forced, at: Date.now() });
    if (run.cols !== cols || run.rows !== rows) { this.host.resize({ sessionId, runId }, cols, rows); this.resized(sessionId); }
  }
  /** The person focused a channel's tile on this computer's desktop: the desktop leads that channel again. */
  desktopFocus(sessionId: string) { const hold = this.phoneSizes.get(sessionId); if (hold) this.release(sessionId, hold.device); }
  /** A viewer that only watched a channel typed into it: its recorded size is drawn, as it now leads. */
  private used(device: string, sessionId: string) {
    const want = this.wants.get(sessionId); if (!want || want.device !== device || this.phoneSizes.get(sessionId)?.device === device) return;
    this.wants.delete(sessionId); this.apply(device, sessionId, want.runId, want.cols, want.rows, true);
  }
  /** Puts back the desktop's size, if this device is the one holding the channel at its size. */
  private release(sessionId: string, device: string) {
    if (this.wants.get(sessionId)?.device === device) this.wants.delete(sessionId);
    const hold = this.phoneSizes.get(sessionId); if (!hold || hold.device !== device) return;
    this.phoneSizes.delete(sessionId);
    const run = this.host.running().find((item) => item.sessionId === sessionId && item.runId === hold.runId);
    if (run && this.host.resize) try { this.host.resize({ sessionId, runId: hold.runId }, hold.desktop.cols, hold.desktop.rows); this.resized(sessionId); } catch { /* The run ended. */ }
  }
  /**
   * Sizes held or waiting for a device no stream of which follows that channel any more, for longer than a reconnect
   * takes: its request arrived after it went (locked, out of signal), so nothing else would give the channel back.
   */
  private releaseOrphans(now = Date.now()) {
    const follows = (device: string, sessionId: string) => this.follows(device, sessionId);
    for (const [sessionId, want] of [...this.wants]) if (now - want.at > ORPHAN_MS && !follows(want.device, sessionId)) this.wants.delete(sessionId);
    for (const [sessionId, hold] of [...this.phoneSizes]) if (now - hold.at > ORPHAN_MS && !follows(hold.device, sessionId)) this.release(sessionId, hold.device);
    // A linked computer's channel: there the hold is this computer's, whose stream stays open, so only this one can give it back.
    for (const [sessionId, hold] of [...this.relaySizes]) if (now - hold.at > ORPHAN_MS && !follows(hold.device, sessionId)) void this.relayRelease(sessionId, hold.device).catch(() => {});
  }
  /** Whether a live stream of that device still follows the channel (a phone that reconnected has a newer one). */
  private follows(device: string, sessionId: string) { return [...this.streams].some((stream) => stream.device === device && (stream.all || stream.sessionId === sessionId)); }
  /** One of this computer's phones left a linked computer's channel: gives it back there only if that phone sized it. */
  /**
   * A task's branch and commit (host.taskDetail runs about four Git commands): the answer is kept for TASK_DETAIL_MS and shared by
   * requests that come while it is read, and no more than TASK_DETAILS_AT_ONCE tasks are read at once, whoever asks.
   */
  private async taskDetail(id: string): Promise<unknown> {
    const kept = this.detailKept.get(id); if (kept && Date.now() - kept.at < TASK_DETAIL_MS) return kept.answer;
    if (this.detailReading >= TASK_DETAILS_AT_ONCE) throw new HubError(REMOTE_BUSY, 'This computer is busy reading other tasks. Try again in a moment.');
    this.detailReading++;
    const answer = this.host.taskDetail!(id); this.detailKept.set(id, { at: Date.now(), answer });
    if (this.detailKept.size > 200) for (const [key, item] of this.detailKept) if (Date.now() - item.at >= TASK_DETAIL_MS) this.detailKept.delete(key);
    try { return await answer; } catch (error) { if (this.detailKept.get(id)?.answer === answer) this.detailKept.delete(id); throw error; } finally { this.detailReading--; }
  }
  private async relayRelease(sessionId: string, device: string) {
    if (!this.relay || this.relaySizes.get(sessionId)?.device !== device) return;
    this.relaySizes.delete(sessionId); await this.relay.size(sessionId, '', null);
  }

  /**
   * This computer's channels, and for phones also those of linked computers. A linked computer is never given channels
   * this one passes on, so two linked computers cannot echo each other's channels back and forth.
   */
  channels(kind: RemoteDeviceKind = 'phone', canRun = true): RemoteChannel[] {
    const running = new Map(this.host.running().map((run) => [run.sessionId, run]));
    // A Round Table is one channel: its other seats are left out, and an approval any of them waits for shows on the lead.
    const sessions = this.host.sessions();
    const local = sessions.filter((session) => !session.seatedAt).map((session, index): RemoteChannel => {
      const run = running.get(session.id); const own = this.attention.get(session.id);
      const seats = sessions.filter((item) => item.seatedAt === session.id); const seat = seats.find((item) => { const seatRun = running.get(item.id); return seatRun && this.attention.get(item.id)?.runId === seatRun.runId; }) ?? seats[0];
      const seatRun = seat ? running.get(seat.id) : undefined; const seatWaiting = seat ? this.attention.get(seat.id) : undefined;
      const waiting = run && own?.runId === run.runId ? own : seat && seatRun && seatWaiting?.runId === seatRun.runId ? { runId: run?.runId ?? '', message: `${seat.engine === 'codex' ? 'Codex' : seat.engine === 'gemini' ? 'Gemini' : 'Claude'}: ${seatWaiting.message}` } : undefined;
      const topic = run?.title ? sessionTopic(run.title, session.engine, session.title) : null;
      return { sessionId: session.id, channel: index + 1, title: session.title, engine: session.engine, runId: run?.runId ?? null, running: Boolean(run), attention: run && waiting?.runId === run.runId ? waiting.message : null, ...(run && waiting === own && own?.kind ? { waitingFor: own.kind } : {}), ...(run && waiting === own && own ? { attentionId: own.id } : {}), ...(run && this.done.has(session.id) ? { done: true as const } : {}), ...(run && !waiting && this.ready.has(session.id) ? { ready: true as const } : {}), ...(run && !waiting && this.review.has(session.id) ? { review: true as const } : {}), ...(!run && this.failures.has(session.id) ? { failed: this.failures.get(session.id)! } : {}), ...(!run && this.finished.has(session.id) ? { finished: true as const } : {}), ...(run && this.asides.has(session.id) ? { aside: true as const } : {}), ...(run && this.sides.has(session.id) ? { side: this.sides.get(session.id)! } : {}), ...coached(this.host.coaching?.(session.id) ?? null), cols: run?.cols ?? null, rows: run?.rows ?? null, ...(topic ? { topic } : {}), ...(session.chat ? { chat: true as const } : {}), ...(session.chat && seats[0] && seats[0].engine !== 'shell' && seats[0].engine !== 'custom' ? { table: seats[0].engine } : {}), ...(session.account ? { account: session.account } : {}), ...(session.agent ? { agent: session.agent } : {}), ...(run && this.host.preview?.(session.id) ? { preview: this.host.preview(session.id)! } : {}), ...(session.directory ? { directory: session.directory } : {}), ...(session.model ? { model: session.model } : {}), ...(run?.missing?.length ? { missing: run.missing } : {}) };
    });
    // A device that may only watch is told each channel's folder by its last part, as it is for tasks, not where on this computer it is.
    // It is not told of side questions either: it cannot ask one, nor close one.
    const shown = (channels: RemoteChannel[]) => canRun ? channels : channels.map(({ directory, aside: _aside, side: _side, ...channel }) => directory ? { ...channel, folder: lastSegment(directory) } : channel);
    if (kind !== 'phone') return shown(local);
    // Phones are told which computer each channel is on, so one app can switch between them.
    const own = this.identity ? local.map((channel) => ({ ...channel, computer: this.identity! })) : local;
    return shown(this.relay ? [...own, ...this.relay.channels()] : own);
  }
  /** Whether this device may start and stop agents now (a device taken off the list may not). */
  private runs(id: string, devices = this.devices()) { const device = devices.find((item) => item.id === id); return Boolean(device) && this.me(device!).canRun; }
  private broadcastChannels() {
    if (!this.streams.size) return;
    const phone = JSON.stringify(this.channels('phone')); const computer = JSON.stringify(this.channels('computer')); this.sentChannels = phone;
    // Each stream gets the channels its device may see: a watch-only phone's list has no folders (channels()).
    const devices = this.devices(); let watching: string | null = null;
    for (const stream of this.streams) this.write(stream, `event: channels\ndata: ${stream.kind === 'computer' ? computer : this.runs(stream.device, devices) ? phone : watching ??= JSON.stringify(this.channels('phone', false))}\n\n`);
  }

  /** Linked computers' channels are passed on to phones through this. */
  setRelay(relay: RemoteRelay | null) { this.relay = relay; this.relayChanged(); }
  /** A linked computer's channel list changed. */
  relayChanged() { if (this.channelsTimer || !this.streams.size) return; this.channelsTimer = setTimeout(() => { this.channelsTimer = null; if (JSON.stringify(this.channels()) !== this.sentChannels) this.broadcastChannels(); }, 250); }
  /** Output from a channel on a linked computer, for phones watching it. */
  relayOutput(sessionId: string, runId: string, data: string) {
    const payload = `event: output\ndata: ${eventJSON({ sessionId, runId, data })}\n\n`;
    for (const stream of this.streams) if (stream.kind === 'phone' && stream.sessionId === sessionId) this.write(stream, payload);
  }
  relayResize(sessionId: string, runId: string, cols: number, rows: number) {
    const payload = `event: resize\ndata: ${eventJSON({ sessionId, runId, cols, rows })}\n\n`;
    for (const stream of this.streams) if (stream.kind === 'phone' && stream.sessionId === sessionId) this.write(stream, payload);
  }
  private local(sessionId: string) { return this.host.sessions().some((session) => session.id === sessionId) || Boolean(this.host.botChats?.().includes(sessionId)); }
  /**
   * Bots' chats the host runs changed (one started, stopped, began or ended a reply, waits for an answer): phones are told
   * so (`bot-chats`, with nothing in it), and a phone showing one reads `/api/bot-chats` again, as its run changes with no
   * channel list to say so. Not sent to linked computers, whose tabs show channels only.
   */
  /** Replies that ended in each bot's chat since this Trace started (`repliesSince`), in memory: what /api/bot-chats adds as `replies`. */
  private replies = new Map<string, number>(); private readonly repliesSince = new Date().toISOString();
  botChatsChanged() { for (const stream of this.streams) if (stream.kind === 'phone') this.write(stream, 'event: bot-chats\ndata: {}\n\n'); }
  /** What a channel of this computer (or a bot's chat) waits for now, as Needs you says it; null when nothing. */
  attentionOf(sessionId: string): string | null { return this.attention.get(sessionId)?.message ?? null; }
  private write(stream: Stream, text: string) {
    if (stream.held) { stream.held.push(text); return; }
    // A phone on a slow link or busy channel: rather than a backlog of old output (which it would draw seconds late, or
    // which would get it dropped), the output stops and, once it has caught up, the screen as it is now is sent (herdr).
    if (stream.sessionId && !stream.all && text.startsWith('event: output')) {
      if (stream.behind) return;
      if (stream.response.writableLength > (stream.opening ?? 0) + STREAM_BEHIND) { stream.behind = true; stream.response.once('drain', () => this.repaint(stream)); return; }
    }
    // A phone that stops reading (asleep, out of signal) is dropped; it reconnects and gets the replay. What the opening
    // replay sent in one go does not count: two long chats can be more than STREAM_BUFFER on their own.
    if (stream.response.writableLength > (stream.opening ?? 0) + STREAM_BUFFER) { stream.response.destroy(); this.streams.delete(stream); return; }
    stream.response.write(text);
  }
  /** A stream that was behind caught up: its channel's screen as it is now. */
  private repaint(stream: Stream) {
    stream.behind = false; const sessionId = stream.sessionId; if (!sessionId || !this.streams.has(stream)) return;
    // Held while the screen is taken, as at the opening: the mirror calls back later, and output that came meanwhile is
    // not in that screen. Sent ahead of it, the phone drew it and then reset to a screen without it.
    const held: string[] = stream.held = [];
    const release = (screen?: { runId: string; cols: number; rows: number; data: string }) => {
      if (stream.held !== held) return; clearTimeout(timer); stream.held = undefined; if (!this.streams.has(stream)) return;
      if (screen) this.write(stream, `event: replay\ndata: ${eventJSON({ sessionId, ...screen })}\n\n`);
      for (const text of held) this.write(stream, text);
    };
    // A screen dropped before it called back (its run ended) must not leave the stream silent.
    const timer = setTimeout(release, REPAINT_WAIT_MS);
    const mirror = this.replay.get(sessionId);
    if (mirror) mirror.snapshot((screen) => release({ runId: mirror.runId, ...screen })); else if (!(this.relay && !this.local(sessionId) && this.relay.snapshot(sessionId, release))) release();
  }
  /** Part of a stream's opening replay (channel list, chat threads, screens): sent whole, and allowed for until it drains. */
  private opening(stream: Stream, text: string) {
    if (!this.streams.has(stream)) return;
    stream.response.write(text); stream.opening = stream.response.writableLength;
  }

  private send(response: http.ServerResponse, status: number, body: unknown) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    response.end(JSON.stringify(body));
  }
  /**
   * A request's JSON body. Past the limit the rest is read and dropped rather than the connection cut, so the sender
   * gets the 413 that says why (see `failed`); a sender still going DROP_MAX past it is cut off.
   */
  /** A request's bytes as sent (a webhook's signature is over them), or a rejection past `limit`. */
  private raw(request: http.IncomingMessage, limit: number) {
    return new Promise<Buffer>((resolve, reject) => {
      let size = 0; const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= limit) return void chunks.push(chunk); chunks.length = 0; reject(new HubError('REMOTE_BODY', 'Request too large.')); if (size > limit + DROP_MAX) request.destroy(); });
      request.on('end', () => { if (size <= limit) resolve(Buffer.concat(chunks)); });
      request.on('error', reject); request.on('close', () => reject(new HubError('REMOTE_BODY', 'The request ended early.')));
    });
  }
  private body(request: http.IncomingMessage, limit = 16384) {
    return new Promise<unknown>((resolve, reject) => {
      let size = 0; const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => {
        size += chunk.length; if (size <= limit) return void chunks.push(chunk);
        chunks.length = 0; reject(new HubError('REMOTE_BODY', 'Request too large.')); if (size > limit + DROP_MAX) request.destroy();
      });
      request.on('end', () => { if (size > limit) return; try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new HubError('REMOTE_JSON', 'The request was not valid JSON.')); } });
      request.on('error', reject); request.on('close', () => reject(new HubError('REMOTE_BODY', 'The request ended early.')));
    });
  }
  /** A request that failed: too large or not JSON says so; anything else is a generic 500, as everywhere on the host. */
  private failed(response: http.ServerResponse, error: unknown) {
    const code = error instanceof HubError ? error.code : '';
    // No `Connection: close`: closing while the sender is still sending resets the connection before it reads the 413.
    if (code === 'REMOTE_BODY') return this.send(response, 413, { error: 'Request too large.' });
    if (code === 'REMOTE_JSON') return this.send(response, 400, { error: 'The request was not valid JSON.' });
    this.send(response, 500, { error: 'The remote request failed.' });
  }
  /** Makes a key for a phone or computer that proved itself, and keeps only its hash. */
  private issue(kind: RemoteDeviceKind, rawName: string, machineId: string | undefined) {
    const token = randomBytes(32).toString('base64url'); const name = rawName.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 60) || (kind === 'computer' ? 'Computer' : 'Phone');
    const device: Device = { id: randomUUID(), name, tokenHash: hash(token), createdAt: new Date().toISOString(), lastSeen: null, ...(kind === 'computer' ? { kind, ...(machineId ? { machineId } : {}) } : {}) };
    // Linking the same computer again replaces its old key rather than leaving it working too.
    const all = this.devices(); const kept = all.filter((item) => !(machineId && item.kind === 'computer' && item.machineId === machineId));
    const replaced = new Set(all.filter((item) => !kept.includes(item)).map((item) => item.id));
    // Its phones (keys given here through it, relayKey `<its id>:<phone>`) move to its new id: the same computer still
    // speaks for them, so it can remove them later, and removing the computer here takes them with it.
    for (const item of kept) { const owner = item.relayKey?.split(':')[0]; if (owner && replaced.has(owner)) item.relayKey = `${device.id}${item.relayKey!.slice(owner.length)}`; }
    this.saveDevices([...kept, device]); this.dropped(replaced);
    return { token, device: { id: device.id, name: device.name, kind }, ...(kind === 'computer' && this.identity ? { computer: this.identity } : {}) };
  }
  /**
   * The request came through `tailscale serve` from a device signed in to the same Tailscale login as this one: Serve
   * sets that header itself (none for tagged devices or Funnel). It is only good enough to say who this computer is
   * (/api/hello), so the person's computers list each other to link with a code: a phone on that login, or a program on
   * this computer writing the header to the loopback port, could ask too, so it never gives a key.
   */
  private owner(request: http.IncomingMessage) {
    const login = request.headers['tailscale-user-login'];
    return this.tailscale.serving && Boolean(this.tailscale.login) && typeof login === 'string' && login.trim().toLowerCase() === this.tailscale.login;
  }
  private device(request: http.IncomingMessage): Device | null {
    const header = request.headers.authorization; if (!header?.startsWith('Bearer ')) return null;
    const token = header.slice(7).trim(); if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const tokenHash = hash(token); const devices = this.devices(); const device = devices.find((item) => same(item.tokenHash, tokenHash)) ?? null;
    if (device) this.reach.heard(request.headers.host, device, devices);
    if (device && (!device.lastSeen || Date.now() - Date.parse(device.lastSeen) > 300000)) { device.lastSeen = new Date().toISOString(); this.saveDevices(devices); }
    return device;
  }
  /**
   * Requests must name this computer (loopback or its tailnet name). That stops a web page in a desktop browser from
   * reaching the remote through a DNS name it points at 127.0.0.1.
   */
  private allowedHost(value: string | undefined) {
    const host = (value ?? '').toLowerCase().replace(/:\d+$/, '');
    if (host === '127.0.0.1' || host === 'localhost') return true;
    return Boolean(this.tailscale.host) && host === this.tailscale.host!.toLowerCase();
  }
  /**
   * A page's origin is this server's own only when all of it matches: the loopback address and port it listens on, or
   * HTTPS on its tailnet name. A page served on another local port (a dev server, say) is another site.
   */
  private ownOrigin(origin: string) {
    const value = origin.replace(/\/$/, '').toLowerCase(); const port = this.address ?? this.port;
    return value === `http://127.0.0.1:${port}` || value === `http://localhost:${port}` || Boolean(this.tailscale.host) && value === `https://${this.tailscale.host!.toLowerCase()}`;
  }

  /** POST /api/chat from a device, once it has a place (see CHAT_AT_ONCE). control: a place for steering only (CONTROL_ACTIONS). */
  private async chatRequest(request: http.IncomingMessage, response: http.ServerResponse, device: Device, kind: RemoteDeviceKind, control = false) {
    let body: unknown;
    try { body = await this.body(request, control ? CONTROL_BODY : CHAT_BODY); } catch (error) { if (control && error instanceof HubError && error.code === 'REMOTE_BODY') return this.send(response, 429, { error: CHAT_BUSY }); throw error; }
    const parsed = chatRequestSchema.safeParse(body);
    if (control && !(parsed.success && CONTROL_ACTIONS.has(parsed.data.action))) return this.send(response, 429, { error: CHAT_BUSY });
    if (!parsed.success) return this.send(response, 400, { error: 'Invalid chat request. Images must be PNG, JPEG, GIF or WebP, at most 10 per message.' });
    const now = this.current(device.id); if (!now) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
    // Its permission may have been taken away while the request arrived.
    if (!this.me(now).canRun) return this.send(response, 403, { error: WATCH_ONLY });
    const chat = parsed.data; const side = this.side(chat.sessionId); const local = side || this.local(chat.sessionId);
    // A side chat is asked, stopped and answered; its level, a table and the rest are not for it.
    if (side && !SIDE_ACTIONS.has(chat.action)) return this.send(response, 400, { error: 'A side question takes only questions.' });
    // Seating agents joins more running agents to the conversation: that takes the same permission as starting one.
    const seating = chat.action === 'table-open' || chat.action === 'table-seats';
    if (seating && !this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
    // Every seat, as the partner and planner before 1.26, is a channel of this computer.
    const seats = chat.action === 'table-open' ? [chat.partner, ...(chat.planner ? [chat.planner] : []), ...(chat.seats ?? [])] : chat.action === 'table-seats' ? chat.seats : [];
    if (seating && local && !seats.every((seat) => this.local(seat.sessionId))) return this.send(response, 400, { error: 'Unknown channel.' });
    let kept: { path: string } | null | void;
    try {
      if (local) { if (!this.host.chat) return this.send(response, 409, { error: 'This computer cannot take chat messages from here right now.' }); kept = await this.host.chat(chat); }
      else if (kind === 'phone' && this.relay?.relayChat) {
        if (chat.action === 'table-open') return this.send(response, 403, { error: 'Open a Round Table on another computer’s channel from that computer.' });
        if (chat.action === 'table-seats') return this.send(response, 403, { error: 'Change the seats of a Round Table on another computer from that computer.' });
        kept = await this.relay.relayChat(chat);
      }
      else return this.send(response, 400, { error: 'Unknown channel.' });
    } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The chat request could not be delivered.' }); }
    return this.send(response, 200, { ok: true, ...(kept ? { path: kept.path } : {}) });
  }
  private async handle(request: http.IncomingMessage, response: http.ServerResponse) {
    if (!this.allowedHost(request.headers.host)) return this.send(response, 421, { error: 'Unknown host.' });
    // Tailscale Funnel would put the remote on the public internet; refuse rather than rely on the device key alone.
    if (request.headers['tailscale-funnel-request'] !== undefined) return this.send(response, 403, { error: 'The phone remote is not available through Tailscale Funnel.' });
    const origin = request.headers.origin;
    const sibling = Boolean(origin) && !this.ownOrigin(origin!) && this.allowedOrigins().includes(origin!.replace(/\/$/, '').toLowerCase());
    if (origin && !sibling && !this.ownOrigin(origin)) return this.send(response, 403, { error: 'Cross-site request refused.' });
    if (sibling) {
      // The phone app from another of the person's computers, calling this one directly; it still needs its own key.
      response.setHeader('Access-Control-Allow-Origin', origin!); response.setHeader('Vary', 'Origin');
      if (request.method === 'OPTIONS') { response.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '600' }); return void response.end(); }
    }
    const url = new URL(request.url ?? '/', 'http://remote');
    const file = request.method === 'GET' && !url.pathname.startsWith('/api/') ? phoneFile(this.phoneRoot, url.pathname, request.headers['accept-encoding']) : null;
    if (file) {
      // The build's brotli or gzip copy, when the phone takes it (phone-files.ts); Vary, so a cache keeps each apart.
      if (file.encoding) response.setHeader('Content-Encoding', file.encoding);
      response.writeHead(200, { 'Content-Type': file.type, 'Vary': sibling ? 'Origin, Accept-Encoding' : 'Accept-Encoding', 'Cache-Control': file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
        // xterm.js sets inline styles for its rows and cursor; scripts stay limited to the app's own files.
        // The app may also call the person's other computers directly (see allowedOrigins).
        'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src ${['\'self\'', ...this.allowedOrigins().flatMap((sibling) => [sibling, sibling.replace(/^https:/, 'wss:')])].join(' ')}; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
      return void response.end(file.body);
    }
    if (request.method === 'POST' && url.pathname === '/api/pair') {
      const parsed = pairSchema.safeParse(await this.body(request)); const pairing = this.pairing;
      if (!parsed.success || !pairing || pairing.expires < Date.now()) return this.send(response, 401, { error: 'This pairing code has expired. Start pairing again on the computer.' });
      if (++pairing.attempts > PAIRING_ATTEMPTS) { this.pairing = null; return this.send(response, 401, { error: 'Too many tries. Start pairing again on the computer.' }); }
      if (!same(hash(parsed.data.code.replace(/[\s-]/g, '').toUpperCase()), hash(pairing.code))) return this.send(response, 401, { error: 'That pairing code is not right.' });
      const machineId = pairing.kind === 'computer' ? parsed.data.machineId : undefined;
      // Only Trace on another computer sends its machine id: a phone that scanned a link code would otherwise get a
      // computer's key. The code is kept for the computer it was meant for (tries still count above).
      if (pairing.kind === 'computer' && !machineId) return this.send(response, 409, { error: 'That code is for linking another computer, not a phone. To pair this phone, use Pair a phone in Settings → Phone and computers on the computer.' });
      // Full since the code was made: the code is kept, to use again once one is removed.
      if (this.devices().filter((item) => !(machineId && item.kind === 'computer' && item.machineId === machineId)).length >= 20) return this.send(response, 409, { error: 'Up to 20 phones and computers can be paired. Remove one on the computer, then enter the code again.' });
      this.pairing = null;
      return this.send(response, 200, this.issue(pairing.kind, parsed.data.name, machineId));
    }
    // The person's other computers find this one on the tailnet, to link to it with a code (see `owner`).
    if (request.method === 'GET' && url.pathname === '/api/hello') {
      if (!this.owner(request) || !this.identity) return this.send(response, 403, { error: LINK_NEEDS_CODE });
      return this.send(response, 200, { computer: this.identity });
    }
    // A bot routine's webhook: signed with its own secret instead of a device key (docs/bots.md, section 5.3). After the
    // Host, Funnel and Origin checks, so it is reachable only from this computer and the person's tailnet.
    const hook = request.method === 'POST' ? url.pathname.match(/^\/api\/bot-hook\/([0-9a-f-]{36})$/) : null;
    if (hook) {
      if (!this.host.botHook) return this.send(response, 401, { error: 'Not accepted.' });
      const body = await this.raw(request, BOT_HOOK_BODY).catch(() => null); if (!body) return this.send(response, 413, { error: 'The body is larger than 64 KB.' });
      const header = (name: string) => { const value = request.headers[name]; return typeof value === 'string' ? value : undefined; };
      const verdict = this.host.botHook(hook[1], header('x-trace-timestamp'), header('x-trace-signature'), body);
      return verdict.status === 200 ? this.send(response, 200, { ok: true, duplicate: verdict.duplicate }) : this.send(response, verdict.status, { error: verdict.status === 429 ? 'Too many requests.' : 'Not accepted.' });
    }
    // An older Trace asking to link without a code: refused, whoever asks (it keeps listing this computer to link with one).
    if (request.method === 'POST' && url.pathname === '/api/auto-link') return this.send(response, 403, { error: LINK_NEEDS_CODE });
    if (!url.pathname.startsWith('/api/')) return this.send(response, 404, { error: 'Not found.' });
    const device = this.device(request); if (!device) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
    const kind: RemoteDeviceKind = device.kind ?? 'phone';
    if (request.method === 'GET' && url.pathname === '/api/channels') return this.send(response, 200, this.channels(kind, this.me(device).canRun));
    if (request.method === 'GET' && url.pathname === '/api/me') return this.send(response, 200, this.me(device));
    if (request.method === 'POST' && url.pathname === '/api/chat') {
      // Every chat request writes to a chat (a message, an answer, a stop, a table's step): not from a watch-only phone.
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: WATCH_ONLY }); }
      // Each request may hold up to CHAT_BODY in memory until it is answered: a device gets CHAT_AT_ONCE at a time, and
      // one more is drained unread (not buffered) and refused.
      if ((this.chatting.get(device.id) ?? 0) < CHAT_AT_ONCE) return this.counted(this.chatting, device.id, () => this.chatRequest(request, response, device, kind));
      // Full: only a small request that steers a run goes on, in a place of its own (CONTROL_ACTIONS).
      if (Number(request.headers['content-length'] ?? 0) > CONTROL_BODY || (this.controlling.get(device.id) ?? 0) >= CONTROL_AT_ONCE) { request.resume(); return this.send(response, 429, { error: CHAT_BUSY }); }
      return this.counted(this.controlling, device.id, () => this.chatRequest(request, response, device, kind, true));
    }
    if (request.method === 'GET' && url.pathname === '/api/stream') {
      const sessionId = url.searchParams.get('sessionId'); const all = url.searchParams.get('all') === '1';
      if (all && kind !== 'computer') return this.send(response, 403, { error: 'Only a linked computer can follow every channel.' });
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
      const stream: Stream = { device: device.id, kind, response, sessionId: all ? null : sessionId, all }; this.streams.add(stream);
      // At most STREAMS_PER_DEVICE each: the oldest goes (most likely a connection the device left behind), not the new one.
      for (const old of [...this.streams].filter((item) => item.device === device.id).slice(0, -STREAMS_PER_DEVICE)) { old.response.end(); this.streams.delete(old); }
      // Once the opening replay has gone out, the ordinary limit applies again.
      response.on('drain', () => { stream.opening = 0; });
      request.on('close', () => {
        this.streams.delete(stream);
        // A phone that goes away (closed, asleep, out of signal) gives the channel back to the desktop's size.
        // Unless a newer stream of the same device follows it: a late-noticed dead connection must not take the size from the live one.
        if (sessionId && !all && !this.follows(device.id, sessionId)) { if (this.local(sessionId)) this.release(sessionId, device.id); else if (kind === 'phone') void this.relayRelease(sessionId, device.id).catch(() => {}); }
        // A linked computer that closed (or lost the connection) gives back every channel it showed at its size.
        if (all) { for (const id of new Set([...this.phoneSizes.keys(), ...this.wants.keys()])) this.release(id, device.id); }
      });
      // What was last broadcast is no longer what every stream has: the next change is sent even if it matches that.
      this.sentChannels = '';
      if (this.version && kind === 'phone') this.opening(stream, `event: version\ndata: ${eventJSON(this.version)}\n\n`);
      this.opening(stream, `event: channels\ndata: ${eventJSON(this.channels(kind, this.me(device).canRun))}\n\n`);
      if (kind === 'phone' && this.host.assistants && this.me(device).canRun) this.opening(stream, `event: assistants\ndata: ${eventJSON({ assistants: this.host.assistants.read() })}\n\n`);
      // A chat's recent thread (an open side question's too), ahead of its live events (written now, before any screen replay holds the stream back).
      for (const replay of all ? this.chats.sessionIds().filter((id) => this.local(id) || this.side(id)).map((id) => this.chats.take(id)) : sessionId ? [this.chatReplay(sessionId, kind)] : [])
        if (replay?.runId) this.opening(stream, `event: chat-replay\ndata: ${eventJSON(replay)}\n\n`);
      // Each channel's screen as it is now, then everything that came after it.
      const screens: { sessionId: string; take: (callback: (screen: { runId: string; cols: number; rows: number; data: string }) => void) => boolean }[] = all
        ? [...this.replay].map(([id, mirror]) => ({ sessionId: id, take: (callback) => { mirror.snapshot((screen) => callback({ runId: mirror.runId, ...screen })); return true; } }))
        : sessionId && this.replay.has(sessionId) ? [{ sessionId, take: (callback) => { const mirror = this.replay.get(sessionId)!; mirror.snapshot((screen) => callback({ runId: mirror.runId, ...screen })); return true; } }]
        : sessionId && kind === 'phone' && this.relay && !this.local(sessionId) ? [{ sessionId, take: (callback) => this.relay?.snapshot(sessionId, callback) ?? false }] : [];
      if (screens.length) {
        stream.held = []; let waiting = screens.length; const ready: string[] = [];
        const done = () => { if (--waiting) return; const later = stream.held ?? []; stream.held = undefined; if (!this.streams.has(stream)) return; for (const text of ready) this.opening(stream, text); for (const text of later) this.write(stream, text); };
        for (const screen of screens) if (!screen.take((value) => { ready.push(`event: replay\ndata: ${eventJSON({ sessionId: screen.sessionId, ...value })}\n\n`); done(); })) done();
      }
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/input') {
      // A watch-only phone (no Can start and stop agents) types nothing, presses no key and answers no approval (owner's decision, 2026-12-13).
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: WATCH_ONLY }); }
      const parsed = inputSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid input.' });
      // The phone may have been removed while its request body was arriving.
      const now = this.devices().find((item) => item.id === device.id); if (!now) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: WATCH_ONLY });
      // Allow or Deny tapped on a request that was answered meanwhile (on the computer, another phone) would answer whatever
      // the CLI shows now: refused, so the phone says so and shows the channel as it is.
      if (parsed.data.attention !== undefined && !this.stillWaiting(parsed.data.sessionId, parsed.data.runId, parsed.data.attention)) return this.send(response, 409, { error: ANSWERED, answered: true });
      try {
        if (kind === 'phone' && this.relay && !this.local(parsed.data.sessionId)) await this.relay.write(parsed.data.sessionId, parsed.data.runId, parsed.data.data);
        else await this.host.write({ sessionId: parsed.data.sessionId, runId: parsed.data.runId }, parsed.data.data);
      } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Input could not be delivered.' }); }
      if (isPersonInput(parsed.data.data) && this.attention.delete(parsed.data.sessionId)) this.broadcastChannels();
      // Typing there is using that channel there: a viewer that only watched now leads (`used`).
      const hold = this.phoneSizes.get(parsed.data.sessionId); if (hold?.device === device.id) hold.at = Date.now();
      if (this.local(parsed.data.sessionId) && isPersonInput(parsed.data.data)) this.used(device.id, parsed.data.sessionId);
      return this.send(response, 200, { ok: true });
    }
    // Looking at a channel on a phone or a linked computer's tab: its Done clears here, in the window and on every other device.
    if (request.method === 'POST' && url.pathname === '/api/seen') {
      const parsed = seenSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
      if (!this.current(device.id)) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      const { sessionId } = parsed.data;
      if (this.local(sessionId)) { this.seen(sessionId); return this.send(response, 200, { ok: true }); }
      // A linked computer is never given channels this one passes on, so only a phone's request goes on to one.
      if (kind !== 'phone' || !this.relay?.relaySeen) return this.send(response, 400, { error: 'Unknown channel.' });
      try { await this.relay.relaySeen(sessionId); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'That computer could not be told.' }); }
      return this.send(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/phone-key/revoke') {
      // A linked computer removed one of its phones: the key this computer gave that phone through it stops working.
      if (kind !== 'computer') return this.send(response, 403, { error: 'Only a linked computer can withdraw a phone key.' });
      const parsed = phoneKeyRevokeSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
      const relayKey = `${device.id}:${parsed.data.relayKey}`; const all = this.devices(); const gone = all.filter((item) => item.relayKey === relayKey);
      if (gone.length) { const ids = new Set(gone.map((item) => item.id)); this.saveDevices(all.filter((item) => !ids.has(item.id))); this.dropped(ids); this.cascade(gone); }
      return this.send(response, 200, { ok: true, removed: gone.length });
    }
    if (request.method === 'POST' && url.pathname === '/api/phone-key') {
      // A linked computer passing on a phone of its own: the phone gets a phone's key here, never more.
      if (kind !== 'computer') return this.send(response, 403, { error: 'Only a linked computer can ask for a phone key.' });
      const parsed = phoneKeySchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
      // The computer may have been removed while its request body was arriving: it is given nothing.
      if (!this.devices().some((item) => item.id === device.id)) return this.send(response, 401, { error: 'This computer is no longer linked.' });
      const relayKey = `${device.id}:${parsed.data.relayKey}`; const kept = this.devices().filter((item) => item.relayKey !== relayKey);
      if (this.removedPhones().includes(this.removedKey(this.devices(), relayKey))) { const here = this.identity?.name ?? 'this computer'; return this.send(response, 403, { error: `This phone was removed on ${here}. To reach ${here} from it again, pair it again on its own computer.` }); }
      if (kept.length >= 20) return this.send(response, 409, { error: 'Up to 20 phones and computers can be paired. Remove one first.' });
      const token = randomBytes(32).toString('base64url'); const name = parsed.data.name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 60) || 'Phone';
      // The phone's earlier key here stops working, and whatever it had open closes.
      const replaced = this.devices().filter((item) => item.relayKey === relayKey);
      this.saveDevices([...kept, { id: randomUUID(), name, tokenHash: hash(token), createdAt: new Date().toISOString(), lastSeen: null, relayKey }]); this.dropped(new Set(replaced.map((item) => item.id))); this.cascade(replaced);
      return this.send(response, 200, { token, computer: this.identity, url: this.status().url });
    }
    if (request.method === 'GET' && url.pathname === '/api/computers') {
      // The phone learns which computer this is and which others it could reach directly.
      const others = new Map<string, string>(); for (const channel of this.relay?.channels() ?? []) if (channel.computer) others.set(channel.computer.id, channel.computer.name);
      return this.send(response, 200, { self: this.identity, url: this.status().url, others: [...others].map(([id, name]) => ({ id, name })) });
    }
    if (request.method === 'POST' && url.pathname === '/api/computer-key') {
      if (kind !== 'phone' || !this.relay || !this.identity) return this.send(response, 403, { error: 'Only a phone can ask for a key to another computer.' });
      const parsed = computerKeySchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
      if (!this.devices().some((item) => item.id === device.id)) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
      try { return this.send(response, 200, await this.relay.phoneKey(parsed.data.id, `${device.name} (through ${this.identity.name})`, device.id)); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'That computer could not be reached.' }); }
    }
    // Both names: a Windows computer that shares its screen has `tailscale serve` send /api/screen to its screen
    // service, so the phone uses /api/phone-screen… there (and everywhere, from this version on).
    if (request.method === 'POST' && (url.pathname === '/api/screen-ticket' || url.pathname === '/api/phone-screen-ticket')) {
      if (kind !== 'phone') return this.send(response, 403, { error: 'Only a phone opens this computer\'s screen here.' });
      const target = this.host.screenTarget?.(); const service = !target && this.host.screenService?.();
      // A Mac's Screen Sharing as Windows' screen service: only for a phone that may start and stop agents (watch-only means watch only, 2026-12-13).
      if ((target || service) && !this.me(device).canRun) return this.send(response, 403, { error: SCREEN_REFUSED });
      if (!target && !service) return this.send(response, 409,{ error: `This computer does not share its screen. On a Mac, turn on System Settings → General → Sharing → Screen Sharing. On Windows, in Trace, turn on ${OTHER_COMPUTERS_PLACE} → Share this screen.` });
      for (const [id, item] of this.screenTickets) if (item.expires < Date.now()) this.screenTickets.delete(id);
      const ticket = randomBytes(24).toString('base64url'); this.screenTickets.set(ticket, { device: device.id, expires: Date.now() + SCREEN_TICKET_MS });
      return this.send(response, 200, { ticket });
    }
    if (request.method === 'GET' && url.pathname === '/api/phone-screen-problem') return this.send(response, 200, { error: this.screenProblems.get(device.id) ?? null });
    if (request.method === 'GET' && url.pathname === '/api/phone-screen-displays') return this.send(response, 200, this.screenDisplays.get(device.id) ?? { displays: 1, display: 0 });
    if (request.method === 'GET' && url.pathname === '/api/transcript') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      if (this.local(sessionId)) return this.send(response, 200, { transcript: this.host.transcript?.(sessionId) ?? null });
      if (kind === 'phone' && this.relay?.relayTranscript) {
        try { return this.send(response, 200, { transcript: await this.relay.relayTranscript(sessionId) }); }
        catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'That conversation could not be read.' }); }
      }
      return this.send(response, 400, { error: 'Unknown channel.' });
    }
    // How full a chat's context is and when it last replied, for the idle compact offer. Read-only, like the transcript.
    if (request.method === 'GET' && url.pathname === '/api/run-context') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      if (this.local(sessionId)) { const runId = this.host.running().find((item) => item.sessionId === sessionId)?.runId; return this.send(response, 200, { context: (runId && this.host.runContext?.(runId)) || null }); }
      if (kind === 'phone' && this.relay?.relayRunContext) {
        try { return this.send(response, 200, { context: await this.relay.relayRunContext(sessionId) }); }
        catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'That chat could not be read.' }); }
      }
      return this.send(response, 400, { error: 'Unknown channel.' });
    }
    // A picture of the app a channel of this computer runs (1.39.0), as a data URL: the phone's page allows data: images only.
    if (request.method === 'GET' && url.pathname === '/api/preview') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      if (!this.local(sessionId) || !this.host.previewPicture) return this.send(response, 400, { error: 'Unknown channel.' });
      try { const picture = await this.host.previewPicture(sessionId); return this.send(response, 200, { image: `data:image/jpeg;base64,${picture.toString('base64')}`, url: this.host.preview?.(sessionId) ?? null }); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The app could not be pictured.' }); }
    }
    if (request.method === 'GET' && url.pathname === '/api/screen-clipboard') {
      // A linked computer shows this screen straight from macOS Screen Sharing (over Tailscale, not through Trace), so Trace
      // cannot see it open: the computer asks only while it shows it, once a second. Only a linked computer, which can
      // always start and stop channels here (and so run commands here), never a phone. A first ask, or one after a pause,
      // records the text already there, so opening the screen never replaces that computer's own clipboard with an older copy.
      if (kind !== 'computer') return this.send(response, 403, { error: 'Only a linked computer can ask for this clipboard.' });
      if (!this.host.screenClipboard) return this.send(response, 409, { error: 'This computer does not share its clipboard.' });
      const text = String(await Promise.resolve(this.host.screenClipboard()).catch(() => '')).slice(0, SCREEN_CLIPBOARD_LIMIT); const hash = createHash('sha256').update(text).digest('hex');
      const seen = this.clipboardSeen.get(device.id); const now = Date.now(); this.clipboardSeen.set(device.id, { hash, at: now });
      const fresh = seen !== undefined && now - seen.at <= CLIPBOARD_PAUSE_MS && seen.hash !== hash && text !== '';
      return this.send(response, 200, { text: fresh ? text : null });
    }
    if (request.method === 'GET' && url.pathname === '/api/screen-state') {
      // A locked Mac sends its screen to viewers other than Apple's as black: the linked computer says so instead, and so
      // does the Screen of a phone that may open it (the same phones as /api/phone-screen-ticket).
      if (kind !== 'computer' && !this.me(device).canRun) return this.send(response, 403, { error: SCREEN_REFUSED });
      return this.send(response, 200, { locked: (await this.host.screenLocked?.()) ?? null });
    }
    if (request.method === 'POST' && url.pathname === '/api/active') {
      // A linked computer is showing this one's channels and its person is using it: that counts as using this one.
      if (kind !== 'computer') return this.send(response, 403, { error: 'Only a linked computer can report that it is in use.' });
      // From 1.35.2 a channel's size follows who last used it, not whether a computer is in use: answered, for older ones.
      return this.send(response, 200, { ok: true });
    }
    if (url.pathname === '/api/size' && (request.method === 'POST' || request.method === 'DELETE')) {
      const body = await this.body(request);
      if (!this.devices().some((item) => item.id === device.id)) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
      try {
        if (request.method === 'DELETE') {
          const parsed = releaseSchema.safeParse(body); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
          if (this.local(parsed.data.sessionId)) this.release(parsed.data.sessionId, device.id); else if (kind === 'phone') await this.relayRelease(parsed.data.sessionId, device.id);
        } else {
          const parsed = sizeSchema.safeParse(body); if (!parsed.success) return this.send(response, 400, { error: 'Invalid size.' });
          const { sessionId, runId, cols, rows, force } = parsed.data;
          // Taking the channel to its size by force is using it: not for a watch-only phone, which always sees the computer's size.
          if (force && kind === 'phone' && !this.me(this.current(device.id) ?? device).canRun) return this.send(response, 403, { error: WATCH_ONLY });
          // `held`: whether the channel is now drawn at the viewer's size (false for one that only watches).
          if (this.local(sessionId)) return this.send(response, 200, { ok: true, held: this.phoneSize(device.id, sessionId, runId, cols, rows, force) });
          else if (kind === 'phone' && this.relay) { const answer = await this.relay.size(sessionId, runId, { cols, rows }, force); this.relaySizes.set(sessionId, { device: device.id, at: Date.now() }); return this.send(response, 200, typeof answer?.held === 'boolean' ? { ok: true, held: answer.held } : { ok: true }); }
          else return this.send(response, 400, { error: 'Unknown channel.' });
        }
      } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The channel could not be resized.' }); }
      return this.send(response, 200, { ok: true });
    }
    // The projects a new channel may work in here, with their full folders (the owner's choice of 2026-12-19: the setup is the
    // same wherever it is made, so a phone and a linked computer are told them); only a device that may start agents, as for adding.
    if (request.method === 'GET' && url.pathname === '/api/projects') {
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      // For another computer's channel: the projects that computer lists.
      const of = url.searchParams.get('sessionId'); const far = of ? this.managed(kind, of) : null;
      if (far) try { return this.send(response, 200, { projects: await far.projects() }); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Its projects could not be read.' }); }
      return this.send(response, 200, { projects: this.host.projects?.() ?? [] });
    }
    // A project's repository, its checks and the backups (remote-work.ts): reading and writing both take Can start and stop agents (a folder is named by its full path, as /api/projects lists them); a write that the computer confirms in a pop-up is asked on the device first, and refused here (403) for a watch-only phone whatever it shows.
    const family = (Object.keys(REMOTE_WORK_ROUTE) as RemoteWorkFamily[]).find((name) => url.pathname === `/${REMOTE_WORK_ROUTE[name]}`);
    if (request.method === 'POST' && family) {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      let asked: unknown; try { asked = await this.body(request, WORK_BODY); } catch (error) { return this.send(response, error instanceof HubError && error.code === 'REMOTE_BODY' ? 413 : 400, { error: error instanceof HubError ? error.message : 'Invalid request.' }); }
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.work) return this.send(response, 409, { error: 'This computer cannot show or change its projects right now.' });
      try { return this.send(response, 200, await this.host.work(family, { device: device.id, canRun: this.me(now).canRun }, asked)); }
      catch (error) {
        if (!(error instanceof HubError)) return this.send(response, 409, { error: 'That could not be done.' });
        return this.send(response, error.code === REMOTE_REFUSED ? 403 : error.code === REMOTE_BUSY ? 429 : BAD_REQUEST_CODES.has(error.code) ? 400 : 409, { error: error.message, code: error.code });
      }
    }
    if (request.method === 'POST' && url.pathname === '/api/channel-add') {
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const parsed = addSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid channel.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      // Duplicate of another computer's channel: added there, in its folder, never in one named here.
      const far = parsed.data.like && !parsed.data.directory ? this.managed(kind, parsed.data.like) : null;
      if (far) {
        try { await far.duplicate(parsed.data.engine, parsed.data.chat === true, parsed.data.agent); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The channel could not be added.' }); }
        return this.send(response, 200, { ok: true });
      }
      if (!this.host.add) return this.send(response, 409, { error: 'This computer cannot add channels right now.' });
      if (parsed.data.like && !this.local(parsed.data.like)) return this.send(response, 400, { error: 'Unknown channel.' });
      const agent = parsed.data.agent ? this.host.agents?.().find((item) => item.id === parsed.data.agent) : undefined;
      if (parsed.data.agent && !agent) return this.send(response, 400, { error: 'That agent is not turned on on this computer.' });
      // A custom agent is a chat only when its definition starts it as an ACP server (custom agents, phase 2).
      if (agent && parsed.data.chat && !agent.chat) return this.send(response, 400, { error: `${agent.name} has no chat: its definition has no acp arguments.` });
      // A folder is taken only as this computer lists it (project-folders.ts): never a path it does not already know.
      let directory: string | undefined;
      if (parsed.data.directory) { const listed = listedFolder(parsed.data.directory, this.host.projects?.() ?? []); if ('refusal' in listed) return this.send(response, 400, { error: listed.refusal }); directory = listed.directory; }
      try { await this.host.add(parsed.data.engine, parsed.data.chat === true, parsed.data.like, parsed.data.agent, directory); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The channel could not be added.' }); }
      return this.send(response, 200, { ok: true });
    }
    // A copy of a listed project for a new channel (a worktree): the same rights and folders as adding one. 202 while it is being made: the device asks again with the same id.
    if (request.method === 'POST' && url.pathname === '/api/worktree') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      const parsed = copySchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid copy.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.copy) return this.send(response, 409, { error: 'This computer cannot make a copy of a project right now.' });
      const projects = this.host.projects?.() ?? []; let directory = projects.find((project) => project.open)?.directory;
      if (parsed.data.directory) { const listed = listedFolder(parsed.data.directory, projects); if ('refusal' in listed) return this.send(response, 400, { error: listed.refusal }); directory = listed.directory; }
      if (!directory) return this.send(response, 409, { error: 'No project is open on this computer.' });
      try { const copy = await this.host.copy(device.id, parsed.data.id, directory); return this.send(response, copy ? 200 : 202, copy ?? { working: true }); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The copy could not be made.' }); }
    }
    // The models a new chat can start with, for the sheet that starts it: before there is a channel to read the settings of.
    if (request.method === 'GET' && url.pathname === '/api/start-models') {
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const parsed = startModelsSchema.safeParse(Object.fromEntries(url.searchParams)); if (!parsed.success) return this.send(response, 400, { error: 'Unknown agent.' });
      if (!this.host.startModels) return this.send(response, 409, { error: 'This computer cannot list its models right now.' });
      const { directory: wanted, ...agent } = parsed.data; let directory: string | undefined;
      if (agent.agent && !this.host.agents?.().some((item) => item.id === agent.agent)) return this.send(response, 400, { error: 'That agent is not turned on on this computer.' });
      if (wanted) { const listed = listedFolder(wanted, this.host.projects?.() ?? []); if ('refusal' in listed) return this.send(response, 400, { error: listed.refusal }); directory = listed.directory; }
      try { return this.send(response, 200, await this.host.startModels({ ...agent, ...(directory ? { directory } : {}) })); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The models could not be listed.' }); }
    }
    // Work in one step: a new channel in a project this computer lists, started and given the request. The same rights and checks as adding one.
    if (request.method === 'POST' && url.pathname === '/api/channel-start') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      const parsed = startSchema.safeParse(await this.body(request, START_BODY)); if (!parsed.success) return this.send(response, 400, { error: parsed.error.issues.every(({ path }) => path[0] === 'model' || path[0] === 'effort') ? 'That model or effort cannot be used. Choose another.' : `Write what the agent should do, in at most ${START_TEXT.toLocaleString('en-US')} characters.` });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.start) return this.send(response, 409, { error: 'This computer cannot start agents for a phone right now.' });
      const { id, directory: wanted, ...work } = parsed.data;
      if (work.agent && !this.host.agents?.().some((item) => item.id === work.agent)) return this.send(response, 400, { error: 'That agent is not turned on on this computer.' });
      let directory: string | undefined;
      if (wanted) { const listed = listedFolder(wanted, this.host.projects?.() ?? []); if ('refusal' in listed) return this.send(response, 400, { error: listed.refusal }); directory = listed.directory; }
      try { await this.host.start({ sessionId: id, ...work, ...(directory ? { directory } : {}) }); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The agent could not be started.' }); }
      return this.send(response, 200, { sessionId: id });
    }
    // A picture for a terminal channel (Claude Code or Codex): put on THIS computer's clipboard, replacing what is there, then pasted with
    // the CLI's image key. From a linked computer, or a phone that may start and stop agents (the phone says so before it sends), and
    // only for this computer's own terminal channels. A phone's request holds a place for chat requests while it is read (CHAT_AT_ONCE).
    if (request.method === 'POST' && url.pathname === '/api/paste-image') {
      if (kind === 'phone' && !this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: PASTE_REFUSED }); }
      if (kind === 'phone' && (this.chatting.get(device.id) ?? 0) >= CHAT_AT_ONCE) { request.resume(); return this.send(response, 429, { error: CHAT_BUSY }); }
      const paste = async () => {
        const parsed = pasteSchema.safeParse(await this.body(request, Math.ceil(IMAGE_LIMIT / 3) * 4 + 1024)); if (!parsed.success) return this.send(response, 400, { error: 'That image is too large or not an image (PNG or JPEG, up to 15 MB).' });
        const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
        // Taken away while the picture arrived.
        if (kind === 'phone' && !this.me(now).canRun) return this.send(response, 403, { error: PASTE_REFUSED });
        if (kind === 'phone') { const own = this.host.sessions().find((session) => session.id === parsed.data.sessionId); if (!own || own.seatedAt) return this.send(response, 400, { error: 'Unknown channel.' }); if (own.chat) return this.send(response, 400, { error: 'Pictures paste into a terminal channel. A chat takes them with its message.' }); }
        const image = Buffer.from(parsed.data.image, 'base64');
        const png = image.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])); const jpeg = image[0] === 0xff && image[1] === 0xd8;
        if (!png && !jpeg) return this.send(response, 400, { error: 'Only PNG and JPEG images can be pasted.' });
        if (!this.host.pasteImage) return this.send(response, 409, { error: 'This computer cannot take pasted images right now.' });
        try { await this.host.pasteImage({ sessionId: parsed.data.sessionId, runId: parsed.data.runId }, image); }
        catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The image could not be pasted.' }); }
        return this.send(response, 200, { ok: true });
      };
      return kind === 'phone' ? this.counted(this.chatting, device.id, paste) : paste();
    }
    // What an assistant asks (the Trace connector): answered, or all of it paused, from a phone that may start and stop agents.
    if (request.method === 'POST' && url.pathname === '/api/assistants') {
      if (kind !== 'phone' || !this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const parsed = assistantsSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid answer.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.assistants) return this.send(response, 409, { error: 'Assistants are not available on this computer.' });
      try { if (parsed.data.action === 'pause') this.host.assistants.pause(); else await this.host.assistants.decide(parsed.data.id, parsed.data.allow); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'That could not be done.' }); }
      return this.send(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/control') {
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const parsed = controlSchema.safeParse(await this.body(request)); const far = parsed.success ? this.managed(kind, parsed.data.sessionId) : null; if (!parsed.success || !far && !this.local(parsed.data.sessionId)) return this.send(response, 400, { error: 'Unknown channel.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!far && !this.host.control) return this.send(response, 409, { error: 'This computer cannot start or stop channels right now.' });
      try { if (far) await far.control(parsed.data.control); else await this.host.control!(parsed.data.sessionId, parsed.data.control); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The channel could not be changed.' }); }
      return this.send(response, 200, { ok: true });
    }
    // A channel's settings (name, permissions, model, effort), for a phone that may start and stop agents: the same
    // permission, since they decide how an agent runs. Another computer's channel is read and changed there (managed).
    if (url.pathname === '/api/channel-settings' && (request.method === 'GET' || request.method === 'POST')) {
      if (!this.me(device).canRun) return this.send(response, 403, { error: SETTINGS_REFUSED });
      if (!this.host.channelSettings || !this.host.changeChannel) return this.send(response, 409, { error: 'This computer cannot change channel settings right now.' });
      if (request.method === 'GET') {
        const sessionId = url.searchParams.get('sessionId') ?? ''; const far = this.managed(kind, sessionId);
        if (far) try { return this.send(response, 200, await far.settings()); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Its settings could not be read.' }); }
        if (!this.local(sessionId)) return this.send(response, 400, { error: 'Unknown channel.' });
        const settings = await this.host.channelSettings(sessionId); return settings ? this.send(response, 200, settings) : this.send(response, 400, { error: 'Unknown channel.' });
      }
      const parsed = channelChangeSchema.safeParse(await this.body(request)); const far = parsed.success ? this.managed(kind, parsed.data.sessionId) : null; if (!parsed.success || !far && !this.local(parsed.data.sessionId) || parsed.data.model !== undefined && !modelFits(this.engineOf(parsed.data.sessionId), parsed.data.model)) return this.send(response, 400, { error: 'Those settings could not be read.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: SETTINGS_REFUSED });
      // Full access never asks the agent again: the device asks the person first and says so (an older app that does not is told to update).
      if (parsed.data.permissions === 'full' && parsed.data.confirmFull !== true) return this.send(response, 400, { error: 'Full access has to be confirmed on this device first. Update Trace on it to turn Full access on from here.' });
      // That computer checks the folder and the confirmation again, so both go with it.
      if (far) try { return this.send(response, 200, await far.change(parsed.data as RemoteChannelChange)); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The settings could not be changed.' }); }
      const { confirmFull: _confirmed, ...asked } = parsed.data; let change = asked;
      if (change.directory) { const listed = listedFolder(change.directory, this.host.projects?.() ?? []); if ('refusal' in listed) return this.send(response, 400, { error: listed.refusal }); change = { ...change, directory: listed.directory }; }
      try { await this.host.changeChannel(change); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The settings could not be changed.' }); }
      return this.send(response, 200, (await this.host.channelSettings(parsed.data.sessionId)) ?? { ok: true });
    }
    // Undo last turn (shared/undo.ts), as the tile does it: what would change is read first, and Undo and Redo do only that.
    if (request.method === 'POST' && url.pathname === '/api/undo') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: WATCH_ONLY }); }
      const parsed = undoSchema.safeParse(await this.body(request)); const far = parsed.success ? this.managed(kind, parsed.data.sessionId) : null;
      if (!parsed.success || !far && !this.local(parsed.data.sessionId)) return this.send(response, 400, { error: 'Unknown channel.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: WATCH_ONLY });
      if (!far && !this.host.undo) return this.send(response, 409, { error: 'This computer cannot undo a turn from here.' });
      try { return this.send(response, 200, far ? await far.undo(parsed.data) : await this.host.undo!(parsed.data)); }
      // The code tells the device to ask again when the files changed after its question (UNDO_STALE).
      catch (error) { return this.send(response, 409, error instanceof HubError ? { error: error.message, code: error.code } : { error: 'The files could not be put back.' }); }
    }
    // A chat's side question, opened or closed; its messages then go by its own id through /api/chat, and its events through /api/stream.
    if (request.method === 'POST' && url.pathname === '/api/aside') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: WATCH_ONLY }); }
      const parsed = asideSchema.safeParse(await this.body(request)); const far = parsed.success ? this.managed(kind, parsed.data.sessionId) : null;
      if (!parsed.success || !far && !this.local(parsed.data.sessionId)) return this.send(response, 400, { error: 'Unknown channel.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: WATCH_ONLY });
      if (!far && !this.host.aside) return this.send(response, 409, { error: 'This computer cannot ask a side question from here.' });
      try { if (far) await far.aside(parsed.data.open); else await this.host.aside!(parsed.data.sessionId, parsed.data.open); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The side question could not be opened.' }); }
      return this.send(response, 200, { ok: true });
    }
    // Round Tables (shared/remote-tables.ts): what this computer has, and one opened on a chat as chosen. Seating agents starts them, so it takes that permission.
    if (url.pathname === '/api/tables' && request.method === 'GET') {
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const sessionId = url.searchParams.get('sessionId') ?? ''; const far = this.managed(kind, sessionId);
      if (!far && !this.local(sessionId)) return this.send(response, 400, { error: 'Unknown channel.' });
      if (!far && !this.host.tables) return this.send(response, 409, { error: 'This computer cannot list its Round Tables right now.' });
      try { const tables = far ? await far.tables() : await this.host.tables!(sessionId); return tables ? this.send(response, 200, tables) : this.send(response, 400, { error: 'Unknown channel.' }); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Its Round Tables could not be read.' }); }
    }
    if (url.pathname === '/api/table-open' && request.method === 'POST') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      const parsed = remoteTableOpenSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'That Round Table could not be read. Choose its agents again.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const far = this.managed(kind, parsed.data.sessionId); if (!far && !this.local(parsed.data.sessionId)) return this.send(response, 400, { error: 'Unknown channel.' });
      if (!far && !this.host.openTable) return this.send(response, 409, { error: 'This computer cannot open a Round Table from here.' });
      try { if (far) await far.openTable(parsed.data); else await this.host.openTable!(parsed.data); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The Round Table could not be opened.' }); }
      return this.send(response, 200, { ok: true });
    }
    // This computer's everyday settings, for its phones and linked computers (shared/phone-settings.ts): any paired device
    // reads them, and only one that may start and stop agents changes them (a linked computer always may). Settings from a
    // linked computer were refused until the owner's decision of 2026-12-19, that using Trace from another computer offers
    // what its own window does. The same ten settings only (nothing that takes a path, a program or a secret): everything
    // else, sync and backups included, is changed on the computer itself, and phoneSettingsSchema is strict.
    if (url.pathname === '/api/settings' && (request.method === 'GET' || request.method === 'POST')) {
      if (!this.host.settings || !this.host.changeSettings) return this.send(response, 409, { error: 'This computer cannot show its settings right now.' });
      try {
        if (request.method === 'GET') return this.send(response, 200, this.host.settings());
        // Before the body is read, as the other routes do: a device that may only watch is not made to send one.
        if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: WATCH_ONLY }); }
        const parsed = phoneSettingsSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: `That setting can’t be changed from ${kind === 'computer' ? 'another computer' : 'a phone'}. Change it in Settings on the computer.` });
        const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
        // A watch-only phone changes no setting, alerts and budgets included (2026-12-13).
        if (!this.me(now).canRun) return this.send(response, 403, { error: WATCH_ONLY });
        await this.host.changeSettings(parsed.data); return this.send(response, 200, this.host.settings());
      } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The settings could not be read or saved.' }); }
    }
    // Usage, tasks, CLI history and memory cover this computer only; a phone asks each linked computer directly for its own.
    const unpaired = kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.';
    if (request.method === 'GET' && url.pathname === '/api/usage') {
      if (!this.host.usage) return this.send(response, 409, { error: 'This computer cannot show its usage right now.' });
      const { today, limits, budget } = await this.host.usage(); return this.send(response, 200, remoteUsage(today, limits, budget));
    }
    if (request.method === 'GET' && url.pathname === '/api/tasks') {
      if (!this.host.tasks) return this.send(response, 409, { error: 'This computer cannot show its tasks right now.' });
      // Numbered as the channel list numbers them: a Round Table's seats have no channel of their own.
      return this.send(response, 200, remoteTasks(this.host.tasks(), this.host.sessions().filter((session) => !session.seatedAt).map((session) => session.id), this.me(device).canRun));
    }
    // A task's branch and commit in its folder, read when its card is opened (it runs Git there, so the list does not): open to every paired device, as the board is.
    if (request.method === 'GET' && url.pathname === '/api/task-detail') {
      const id = taskIdSchema.safeParse({ id: url.searchParams.get('id') ?? '' }); if (!id.success) return this.send(response, 400, { error: 'Unknown task.' });
      if (!this.host.tasks || !this.host.taskDetail) return this.send(response, 409, { error: 'This computer cannot show a task’s branch right now.' });
      if (!this.host.tasks().some((task) => task.id === id.data.id)) return this.send(response, 400, { error: 'Unknown task.' });
      try { return this.send(response, 200, await this.taskDetail(id.data.id)); } catch (error) { if (error instanceof HubError && error.code === REMOTE_BUSY) return this.send(response, 429, { error: error.message }); return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The task’s branch could not be read.' }); }
    }
    // Making, changing, sending and removing a task change the board and steer an agent: Can start and stop agents, refused here (403) before the body is read and again after it, whatever the phone shows.
    if (request.method === 'POST' && (url.pathname === '/api/task-save' || url.pathname === '/api/task-send' || url.pathname === '/api/task-remove')) {
      // A linked computer has its own board: it gets no new way to change this one (as for /api/settings).
      if (kind !== 'phone') { request.resume(); return this.send(response, 403, { error: 'Only a paired phone can change tasks here. Change them on this computer’s own Tasks board.' }); }
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      const save = url.pathname === '/api/task-save'; const asked = await this.body(request);
      const parsed = save ? taskSaveSchema.safeParse(asked) : taskIdSchema.safeParse(asked); if (!parsed.success) return this.send(response, 400, { error: save ? 'A task needs a title (up to 150 characters), a project of this computer and, if it has one, a channel of it.' : 'Unknown task.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.tasks || !(save ? this.host.taskSave : url.pathname === '/api/task-send' ? this.host.taskSend : this.host.taskRemove)) return this.send(response, 409, { error: 'This computer cannot change its tasks right now.' });
      const board = this.host.tasks();
      try {
        if (save) {
          const fields = parsed.data as z.infer<typeof taskSaveSchema>;
          if (fields.id && !board.some((task) => task.id === fields.id)) return this.send(response, 400, { error: 'Unknown task.' });
          // The folder only as this computer lists it, the channel only one of its own (a Round Table's seats are no channels).
          const listed = listedFolder(fields.directory, this.host.projects?.() ?? []); if ('refusal' in listed) return this.send(response, 400, { error: listed.refusal });
          if (fields.sessionId && !this.host.sessions().some((session) => session.id === fields.sessionId && !session.seatedAt)) return this.send(response, 400, { error: 'Unknown channel.' });
          await this.host.taskSave!({ ...fields, directory: listed.directory });
        } else {
          const { id } = parsed.data as z.infer<typeof taskIdSchema>; const found = board.find((task) => task.id === id); if (!found) return this.send(response, 400, { error: 'Unknown task.' });
          // What the window's Send does not offer is not done for a phone either: a task being worked on, or done, is not typed in a second time.
          if (url.pathname === '/api/task-send' && !taskSendable(found)) return this.send(response, 409, { error: found.sessionId ? 'This task is already with its channel or done. Move it back to To do on the board to send it again.' : 'Choose the channel to give this task to first.' });
          if (url.pathname === '/api/task-send') await this.host.taskSend!(id); else await this.host.taskRemove!(id);
        }
      } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : save ? 'The task could not be saved.' : url.pathname === '/api/task-send' ? 'The task could not be sent.' : 'The task could not be removed.' }); }
      return this.send(response, 200, { ok: true });
    }
    // Each channel's model, context and tokens and cost today, and Usage's longer windows: this computer's own numbers, read by every paired device as Usage is.
    if (request.method === 'GET' && url.pathname === '/api/channel-usage') {
      if (!this.host.channelFacts) return this.send(response, 409, { error: 'This computer cannot show its channels’ usage right now.' });
      try { return this.send(response, 200, this.host.channelFacts()); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The channels’ usage could not be read.' }); }
    }
    if (request.method === 'GET' && url.pathname === '/api/usage-period') {
      const days = usagePeriodSchema.safeParse({ days: url.searchParams.get('days') ?? '' }); if (!days.success) return this.send(response, 400, { error: 'Choose 7, 14 or 30 days.' });
      if (!this.host.usagePeriod) return this.send(response, 409, { error: 'This computer cannot show its usage right now.' });
      try { return this.send(response, 200, this.host.usagePeriod(days.data.days)); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The usage could not be read.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/task-status') {
      // Reading the board is open to every paired device; moving a card takes the same permission as starting agents.
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const parsed = taskStatusSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid task status.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.tasks || !this.host.taskStatus) return this.send(response, 409, { error: 'This computer cannot change its tasks right now.' });
      if (!this.host.tasks().some((task) => task.id === parsed.data.id)) return this.send(response, 400, { error: 'Unknown task.' });
      try { await this.host.taskStatus(parsed.data.id, FROM_PHONE[parsed.data.status]); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The task could not be moved.' }); }
      return this.send(response, 200, { ok: true });
    }
    // Bots (docs/bots.md, section 8): seeing them is open to every paired device; running and pausing take Can start and stop agents.
    if (request.method === 'GET' && url.pathname === '/api/bots') {
      if (!this.host.bots) return this.send(response, 409, { error: 'This computer cannot show its bots right now.' });
      try { return this.send(response, 200, this.host.bots()); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The bots could not be read.' }); }
    }
    if (request.method === 'GET' && url.pathname === '/api/bot-objectives') {
      try { return this.send(response, 200, this.host.botObjectives?.() ?? {}); }
      catch { return this.send(response, 409, { error: 'Objective progress could not be read.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/bot-action') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      const parsed = botActionSchema.safeParse(await this.body(request, BOT_SKILL_BODY)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid bot request.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.botAction) return this.send(response, 409, { error: 'This computer cannot change its bots right now.' });
      let said: string | void; try { said = await this.host.botAction(parsed.data); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The bot could not be changed.' }); }
      return this.send(response, 200, { ok: true, ...(typeof said === 'string' ? { said } : {}) });
    }
    // A bot's settings and runs (docs/bots.md, section 24.9): read by every paired device, as /api/bots is (a watch-only phone reads its skills' text too, as it reads its instructions); changing anything takes Can start and stop agents, refused here (403) before and after the body is read.
    if (request.method === 'GET' && (url.pathname === '/api/bot-settings' || url.pathname === '/api/bot-runs')) {
      const botId = z.uuid().safeParse(url.searchParams.get('botId')); if (!botId.success) return this.send(response, 400, { error: 'Unknown bot.' });
      const settings = url.pathname === '/api/bot-settings'; if (!(settings ? this.host.botSettings : this.host.botRuns)) return this.send(response, 409, { error: 'This computer cannot show its bots’ settings right now.' });
      try { return this.send(response, 200, settings ? await this.host.botSettings!(botId.data) : await this.host.botRuns!(botId.data)); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The bot could not be read.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/bot-manage') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      const parsed = botManageSchema.safeParse(await this.body(request, BOT_SKILL_BODY)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid bot request.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.botManage) return this.send(response, 409, { error: 'This computer cannot change its bots right now.' });
      // A new team's folder is taken only as this computer lists it (project-folders.ts): never a path it does not already know.
      let asked = parsed.data as import('../../../shared/remote').RemoteBotManage;
      if (asked.action === 'team-add') { const listed = listedFolder(asked.directory, this.host.projects?.() ?? []); if ('refusal' in listed) return this.send(response, 400, { error: listed.refusal }); asked = { ...asked, directory: listed.directory }; }
      try { return this.send(response, 200, await this.host.botManage(asked)); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The bot could not be changed.' }); }
    }
    // Bots' chats (docs/bots.md, section 22): reading them is open to every paired device, as /api/bots is; writing to one is a chat
    // request, refused to a watch-only phone as /api/chat refuses it. A running one is then followed, written to and answered
    // through /api/stream, /api/chat and /api/transcript with its session id, as a channel's chat is.
    if (request.method === 'GET' && url.pathname === '/api/bot-chats') {
      if (!this.host.botChatList) return this.send(response, 409, { error: 'This computer cannot show its bots’ chats right now.' });
      try { return this.send(response, 200, this.host.botChatList().map((chat) => { const count = this.replies.get(chat.sessionId) ?? 0; return count ? { ...chat, replies: { since: this.repliesSince, count } } : chat; })); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The bots’ chats could not be read.' }); }
    }
    // Which bots have something for the person besides a chat that waits: a few words each, never their list with its pictures.
    if (request.method === 'GET' && url.pathname === '/api/bot-asks') {
      if (!this.host.botAsks) return this.send(response, 409, { error: 'This computer cannot show its bots right now.' });
      try { return this.send(response, 200, this.host.botAsks()); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The bots could not be read.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/bot-chat') {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: WATCH_ONLY }); }
      // A message may carry images, so it takes one of the device's places for chat requests, as /api/chat does.
      if ((this.chatting.get(device.id) ?? 0) >= CHAT_AT_ONCE) { request.resume(); return this.send(response, 429, { error: CHAT_BUSY }); }
      return this.counted(this.chatting, device.id, async () => {
        const parsed = botChatSchema.safeParse(await this.body(request, CHAT_BODY)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid message. Images must be PNG, JPEG, GIF or WebP, at most 10 per message.' });
        const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
        if (!this.me(now).canRun) return this.send(response, 403, { error: WATCH_ONLY });
        if (!this.host.botChatSay) return this.send(response, 409, { error: 'This computer cannot take messages for its bots right now.' });
        try { return this.send(response, 200, { ok: true, ...await this.host.botChatSay(parsed.data.botId, parsed.data.text, parsed.data.images) }); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The message could not be delivered.' }); }
      });
    }
    // A team's room (docs/bots.md, section 23.9): reading is open to every paired device; writing to it and stopping a bot's work take Can start and stop agents, refused here (403) whatever the phone shows.
    if (request.method === 'GET' && url.pathname === '/api/bot-room') {
      const team = roomTeam.safeParse(url.searchParams.get('team')); if (!team.success) return this.send(response, 400, { error: 'Unknown team.' });
      if (!this.host.botRoom) return this.send(response, 409, { error: 'This computer cannot show its team rooms right now.' });
      try { return this.send(response, 200, await this.host.botRoom({ action: 'read', team: team.data })); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The team room could not be read.' }); }
    }
    if (request.method === 'POST' && (url.pathname === '/api/bot-room-send' || url.pathname === '/api/bot-room-stop')) {
      if (!this.me(device).canRun) { request.resume(); return this.send(response, 403, { error: RUN_REFUSED }); }
      const send = url.pathname === '/api/bot-room-send'; const asked = await this.body(request);
      const parsed = send ? roomSendSchema.safeParse(asked) : roomStopSchema.safeParse(asked); if (!parsed.success) return this.send(response, 400, { error: send ? 'Write a message for the team.' : 'Invalid team room request.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.botRoom) return this.send(response, 409, { error: 'This computer cannot change its team rooms right now.' });
      try { return this.send(response, 200, await this.host.botRoom(send ? { action: 'send', ...(parsed.data as z.infer<typeof roomSendSchema>) } : { action: 'stop', ...(parsed.data as z.infer<typeof roomStopSchema>) })); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : send ? 'The message could not be sent.' : 'The bot could not be stopped.' }); }
    }
    if (request.method === 'GET' && url.pathname === '/api/history') {
      if (!this.host.history) return this.send(response, 409, { error: 'This computer cannot show its CLI history right now.' });
      try { return this.send(response, 200, remoteHistory(await this.host.history())); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The CLI history could not be read.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/history-resume') {
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const parsed = resumeSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Unknown conversation.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.resume) return this.send(response, 409, { error: 'This computer cannot resume conversations right now.' });
      try { await this.host.resume(parsed.data.key); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The conversation could not be resumed.' }); }
      return this.send(response, 200, { ok: true });
    }
    if (request.method === 'GET' && url.pathname === '/api/memory') {
      if (!this.host.memoryProjects || !this.host.memoryNotes) return this.send(response, 409, { error: 'This computer cannot show its memory right now.' });
      try { const notes = this.host.memoryNotes; const memory = []; for (const project of this.host.memoryProjects()) memory.push(remoteMemory(project, await notes(project.project))); return this.send(response, 200, memory); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Memory could not be read.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/memory') {
      // Reading memory is open to every paired device; a handoff steers the next agent, so it takes Can start and stop agents.
      if (!this.me(device).canRun) return this.send(response, 403, { error: HANDOFF_REFUSED });
      const parsed = handoffSchema.safeParse(await this.body(request, 256 * 1024)); if (!parsed.success) return this.send(response, 400, { error: 'A handoff needs a title (up to 200 characters) and notes (up to 60,000).' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: unpaired });
      if (!this.me(now).canRun) return this.send(response, 403, { error: HANDOFF_REFUSED });
      if (!this.host.memoryProjects || !this.host.writeMemory) return this.send(response, 409, { error: 'This computer cannot save handoffs right now.' });
      if (!this.host.memoryProjects().some((project) => project.project === parsed.data.project)) return this.send(response, 400, { error: 'Unknown project.' });
      if (Date.now() - (this.handoffs.get(device.id) ?? 0) < HANDOFF_INTERVAL) return this.send(response, 429, { error: 'A handoff was just saved from here. Wait a few seconds before saving another.' });
      // Counted once saved: a handoff that failed can be tried again at once.
      try { this.host.writeMemory(parsed.data.project, parsed.data.title, parsed.data.content); this.handoffs.set(device.id, Date.now()); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The handoff could not be saved.' }); }
      return this.send(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/memory-key') {
      // The key that opens every note on Google Drive: only for another of the person's computers, never a phone, and only by the id it already read there.
      if (kind !== 'computer') return this.send(response, 403, { error: 'Only a linked computer can ask for the key of the notes on Google Drive.' });
      const parsed = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).strict().safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
      const asking = this.current(device.id); if (asking?.kind !== 'computer') return this.send(response, 401, { error: unpaired });
      const gone = new AbortController(); response.once('close', () => gone.abort()); let key: Buffer | null;
      try { key = await this.host.memoryKey?.(parsed.data.id, { id: asking.id, name: asking.name }, gone.signal) ?? null; }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The key could not be given.' }); }
      // Unlinked while the question stood open: no key, whatever the answer was.
      if (this.current(device.id)?.kind !== 'computer') return this.send(response, 401, { error: unpaired });
      if (!key) return this.send(response, 409, { error: `${this.identity?.name ?? 'This computer'} does not have that key.` });
      return this.send(response, 200, { key: key.toString('base64') });
    }
    if (request.method === 'POST' && url.pathname === '/api/coaching-review') {
      // A review runs Claude Code or Codex on this computer, on the person's account: only for a key that may run agents, still paired once the request is read.
      if (!this.me(device).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      const parsed = z.object({ id: z.uuid() }).strict().safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Unknown prompt.' });
      const now = this.current(device.id); if (!now) return this.send(response, 401, { error: kind === 'computer' ? 'This computer is no longer linked.' : 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (!this.me(now).canRun) return this.send(response, 403, { error: RUN_REFUSED });
      if (!this.host.askCoach) return this.send(response, 409, { error: 'Live coaching is not available on this computer.' });
      try { await this.host.askCoach(parsed.data.id); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'The prompt could not be reviewed.' }); }
      this.channelsChanged(); return this.send(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/update') {
      if (kind !== 'computer') return this.send(response, 403, { error: 'Only a linked computer can update Trace here.' });
      if (!this.devices().some((item) => item.id === device.id)) return this.send(response, 401, { error: 'This computer is no longer linked.' });
      if (!this.host.update) return this.send(response, 409, { error: 'This computer cannot update Trace right now.' });
      try { return this.send(response, 200, { message: await this.host.update(device.name) }); }
      catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Trace could not be updated there.' }); }
    }
    // Restart and Update from a linked computer's tab (after 1.63.1): its key only, never a phone's (nor a phone's key passed
    // on through another computer); a body of nothing but `stopKept`; still linked once that is read; at most one of each in
    // TRACE_CONTROL_MS. Nothing in the request is run: the host's own updater and quit do the work.
    if (url.pathname === '/api/trace-status' || url.pathname === '/api/trace-restart' || url.pathname === '/api/trace-update') {
      if (kind !== 'computer') { request.resume(); return this.send(response, 403, { error: 'Only a linked computer can restart or update Trace here.' }); }
      if (url.pathname === '/api/trace-status') {
        if (request.method !== 'GET') return this.send(response, 404, { error: 'Not found.' });
        if (!this.host.traceStatus) return this.send(response, 409, { error: 'This computer cannot say how its Trace is right now.' });
        return this.send(response, 200, this.host.traceStatus());
      }
      if (request.method !== 'POST') return this.send(response, 404, { error: 'Not found.' });
      const restart = url.pathname === '/api/trace-restart'; const body = await this.body(request, 1024);
      const parsed = restart ? restartSchema.safeParse(body) : traceUpdateSchema.safeParse(body); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
      if (!this.current(device.id)) return this.send(response, 401, { error: 'This computer is no longer linked.' });
      const what = restart ? 'restart' : 'update';
      if (Date.now() - this.controlledAt[what] < TRACE_CONTROL_MS) return this.send(response, 429, { error: `Trace here was asked to ${what} a moment ago. Wait a few seconds, then try again.` });
      if (restart) {
        if (!this.host.restart) return this.send(response, 409, { error: 'This computer cannot restart Trace right now.' });
        let answer: { message: string; quit: () => void };
        try { answer = await this.host.restart(device.name); } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Trace could not restart there.' }); }
        // It quits only once the answer has gone (or the asker has left), so the other computer hears what happens.
        this.controlledAt.restart = Date.now(); response.once('close', () => answer.quit());
        return this.send(response, 200, { message: answer.message });
      }
      if (!this.host.traceUpdate) return this.send(response, 409, { error: 'This computer cannot update Trace right now.' });
      try {
        const answer = await this.host.traceUpdate((parsed.data as z.infer<typeof traceUpdateSchema>).stopKept === true, device.name);
        // A refusal costs nothing, so the person can confirm and ask again at once.
        if (answer.state !== 'refused') this.controlledAt.update = Date.now();
        return this.send(response, 200, answer);
      } catch (error) { return this.send(response, 409, { error: error instanceof HubError ? error.message : 'Trace could not be updated there.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/unpair') { this.revoke(device.id); return this.send(response, 200, { ok: true }); }
    if (request.method === 'GET' && url.pathname === '/api/alerts') return this.send(response, 200, { publicKey: this.vapid().publicKey, on: Boolean(device.push), replies: device.replies === true });
    if (request.method === 'POST' && url.pathname === '/api/alerts') {
      const parsed = subscribeSchema.safeParse(await this.body(request));
      const push = parsed.success ? subscriptionSchema.safeParse({ endpoint: parsed.data.endpoint, p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth }) : null;
      if (!push?.success) return this.send(response, 400, { error: 'This browser’s push service is not supported.' });
      if (!this.setPush(device.id, push.data)) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
      return this.send(response, 200, { on: true });
    }
    if (request.method === 'DELETE' && url.pathname === '/api/alerts') { this.setPush(device.id, undefined); return this.send(response, 200, { on: false }); }
    // The phone's own choice, so a watch-only phone may make it too.
    if (request.method === 'POST' && url.pathname === '/api/alert-replies') {
      const parsed = repliesSchema.safeParse(await this.body(request)); if (!parsed.success) return this.send(response, 400, { error: 'Invalid request.' });
      const devices = this.devices(); const own = devices.find((item) => item.id === device.id); if (!own) return this.send(response, 401, { error: 'This phone is not paired. Pair it again from Settings on the computer.' });
      if (parsed.data.on) own.replies = true; else delete own.replies; this.saveDevices(devices);
      return this.send(response, 200, { replies: parsed.data.on });
    }
    return this.send(response, 404, { error: 'Not found.' });
  }
}
