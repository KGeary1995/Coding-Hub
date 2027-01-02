import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ChannelControl, ChannelTranscript, ChatReplay, LinkedBotChat, LinkedBotChatOpen, LinkedBots, LinkedChatEvent, LinkedComputer, LinkedComputerEvent, LinkedPreview, LinkedScreenState, LinkedTraceStatus, LinkedUpdateAnswer, RemoteCopy, RemoteBotAction, RemoteBotAsk, RemoteChannel, RemoteChannelChange, RemoteChannelSettings, RemoteHistoryItem, RemoteMemory, RemoteProject, RemoteStartModels, RemoteTask, RemoteTaskStatus, RemoteUsage, RunContext } from '../../../shared/remote';
import type { ChatImage } from '../../../shared/chat';
import type { PhoneSettings, PhoneSettingsChange } from '../../../shared/phone-settings';
import { isThumbnail, MAX_THUMBNAILS, type ChatEnvelope, type ChatEvent, type ChatRequest } from '../../../shared/chat';
import { ChatReplayBuffer, CHAT_REPLAY_EVENTS } from './chat-replay';
import type { ChannelEngine } from '../../../shared/types';
import { dimensions, permissionLevelSchema } from '../../../shared/schemas';
import { HubError } from '../cli/engine-adapter';
import { ASK_MS } from '../hub/key-asks';
import { load, save } from '../workbench/local-store';
import type { ManagedChannel, RemoteRelay } from './remote-server';
import type { UndoAnswer, UndoRequest } from '../../../shared/undo';
import type { RemoteTableOpen, RemoteTables } from '../../../shared/remote-tables';
import { remoteTablesSchema } from '../../../shared/remote-tables-schema';
import { ScreenMirror } from './screen-mirror';
import { AGENT_ID } from '../../../shared/agent-definition';
import { agentLook, type AgentLook } from '../../../shared/agent-look';
import { SCREEN_CLIPBOARD_LIMIT } from '../../../shared/screen';
import { MAX_ROOM_TEXT } from '../../../shared/bot-room';
import type { LinkedBotSkills, LinkedBotTeams, RemoteBotManaged, RemoteRoom, RemoteRoomRequest, RemoteSkillManage } from '../../../shared/remote';
import { MAX_BOT_SKILLS, SKILL_NAME_MAX, SKILL_TEXT_MAX, SKILL_USE_MAX } from '../../../shared/bots';
import { REMOTE_WORK_ROUTE, updateTrace, type LinkedWorkAnswer, type RemoteWorkFamily } from '../../../shared/remote-repository';
import { CLOCK_TIME } from '../../../shared/bot-notify';
import { checkedWorkAnswer, WORK_BODY_LIMIT } from './linked-work-answers';

/** A computer found through the Drive sync folder: its sync identity, and its remote's address when it has one. */
export interface AdvertisedComputer { id: string; name: string; url: string | null }
/** Where output from linked computers goes besides the desktop window: this computer's phones. */
export interface RelaySink { output(sessionId: string, runId: string, data: string): void; resize(sessionId: string, runId: string, cols: number, rows: number): void; changed(): void; chat?(envelope: ChatEnvelope): void }

const FILE = 'linked-computers.json';
/** Phones removed here whose key a linked computer has not yet been told to forget (it was off): per link id, the phones' ids (relayKey), never a token. */
const REVOKED = 'linked-revocations.json';
const revokedSchema = z.record(z.uuid(), z.array(z.string().max(100)).max(100));
/**
 * Computers unlinked here while they could not be told (off, asleep): the key, kept only to tell them with api/unpair
 * once they answer, which also withdraws every phone key they gave through this one. Until then their owed revocations
 * (REVOKED) are kept too.
 */
const UNLINKING = 'linked-unlinking.json';
/**
 * Computers not linked that the person removed from the list, by sync identity. A computer's address stays in the Drive
 * folder (and in Tailscale) after it was last used, so one that is gone for good was offered for linking for ever.
 */
const HIDDEN = 'linked-hidden.json';
const HIDDEN_LIMIT = 200;
const linkSchema = z.object({ id: z.uuid(), name: z.string().min(1).max(100), url: z.string().max(500), token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), linkedAt: z.iso.datetime() }).strict();
type Link = z.infer<typeof linkSchema>;
/** The most computers one Trace links. */
export const LINK_LIMIT = 20;
/** A request the computer answered with an error status: the status is kept, so "not found" is read from it, never from its words. */
export class LinkFailed extends HubError { constructor(message: string, readonly status: number, /** That computer's own code, when it sent one. */ readonly reason?: string) { super('LINK_FAILED', message); } }
/** A request a computer answered with 404: its Trace is older than the request. Only the status counts, so an error whose own words say "not found" (a missing file, a channel) is not taken for an old Trace. */
export const isOldTrace = (error: unknown) => error instanceof LinkFailed && error.status === 404;
/**
 * What a linked computer's tab says when its channel stream fails. A 404 means it answered but its Trace has no stream
 * yet: said as what to do, not as its own words ("Not found." beside "not reachable", audit F11).
 */
export function connectionError(error: unknown, name: string): string {
  if (isOldTrace(error)) return `Update Trace on ${name}: it answered, but is too old to show its channels here.`;
  return error instanceof HubError ? error.message : `${name} could not be reached.`;
}
const limitReached = () => new HubError('LINK_LIMIT', `Trace links at most ${LINK_LIMIT} computers. Unlink one in Settings → Other computers, then link again.`);
export const sideSchema = z.object({ id: z.string().regex(/^side-[A-Za-z0-9-]{1,90}$/), engine: z.enum(['claude', 'codex', 'custom']), agent: z.string().min(1).max(120), runId: z.string().max(100).nullable(), status: z.enum(['starting', 'running', 'exited']), error: z.string().max(500).nullable(), waiting: z.boolean().optional() });
const channelSchema = z.object({ sessionId: z.string().max(100), channel: z.number().int(), title: z.string().max(200), engine: z.enum(['claude', 'codex', 'gemini', 'custom', 'shell']), runId: z.string().max(100).nullable(), running: z.boolean(), attention: z.string().max(2000).nullable(), cols: dimensions.cols.nullable().catch(null), rows: dimensions.rows.nullable().catch(null), topic: z.string().max(200).optional(), failed: z.string().max(300).optional(), done: z.literal(true).optional(), ready: z.literal(true).optional(), review: z.literal(true).optional(), finished: z.literal(true).optional(), coaching: z.object({ id: z.uuid(), tips: z.array(z.string().max(500)).max(4), review: z.object({ advice: z.string().max(2000), rewrite: z.string().max(8000) }).nullable() }).optional(), chat: z.literal(true).optional(), table: z.enum(['claude', 'codex', 'gemini']).optional(), account: z.object({ name: z.string().min(1).max(120), tone: z.number().int().min(0).max(20) }).optional(),
  // A custom agent's channel (1.40.0) and how it looks: without it, its channels were dropped here. `preview` (the app it serves) is kept for its own tab only: channels() leaves it out for this computer's phones, whose GET /api/preview is for this computer's own channels.
  preview: z.string().max(300).optional().catch(undefined),
  // Side questions (from 1.110.0), for this computer's phones.
  aside: z.literal(true).optional().catch(undefined), side: sideSchema.optional().catch(undefined),
  // The folder it works in, for the sidebar's row and to know a channel started there from here: this window's only, like `preview`.
  directory: z.string().max(1000).optional().catch(undefined),
  agent: z.object({ id: z.string().regex(AGENT_ID), name: z.string().min(1).max(120), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), initials: z.string().min(1).max(4), chat: z.literal(true).optional(), chatOnly: z.literal(true).optional() }).optional() });
/** Another computer's conversation list (its RemoteHistoryItem[], at most HISTORY_LIMIT there): the key as /api/history-resume takes it, long titles cut. */
const HISTORY_SCHEMA = z.array(z.object({ key: z.string().min(1).max(200), engine: z.enum(['claude', 'codex', 'gemini']), title: z.string().max(10000).transform((title) => title.slice(0, 300)),
  folder: z.string().max(500), modified: z.string().max(40) })).max(100);
/** Another computer's bots' chats (its RemoteBotChat[]): only what its tab says of them, long texts cut, anything else dropped. */
const cut = (max: number) => z.string().max(10000).transform((text) => text.slice(0, max));
const BOT_CHATS_SCHEMA = z.array(z.object({ botId: z.string().min(1).max(100), name: cut(120).optional().catch(undefined), team: cut(120).optional().catch(undefined), running: z.boolean(), busy: z.boolean().catch(false), waiting: cut(300).nullable().catch(null), workspace: z.boolean().catch(false) })).max(200);
/** Another computer's bots that wait for the person (its RemoteBotAsk[]), cut the same way. */
const BOT_ASKS_SCHEMA = z.array(z.object({ botId: z.string().min(1).max(100), name: cut(120), team: cut(120).optional().catch(undefined), asks: cut(300) })).max(200);
/**
 * Another computer's bots by team (its GET /api/bots) and a team's room (its GET /api/bot-room), checked here: names and
 * words cut, the team a bot is in by its key, and what a newer Trace adds dropped. A message of a kind this Trace does
 * not know is left out of the room, not the whole room.
 */
const LINK_BOTS_SCHEMA = z.object({ pausedAll: z.boolean().catch(false), teams: z.array(z.object({ key: z.string().regex(/^(own|t[0-9a-f]{20})$/), name: cut(120), paused: z.boolean().catch(false), lead: z.string().max(100).nullable().catch(null), own: z.literal(true).optional().catch(undefined) })).max(200).optional(),
  bots: z.array(z.object({ id: z.string().min(1).max(100), name: cut(120), title: cut(120).catch(''), teamKey: z.string().max(40).optional().catch(undefined), doing: cut(200).optional().catch(undefined), needs: z.number().int().min(0).max(1000).optional().catch(undefined), paused: z.boolean().catch(false),
    agent: cut(80).catch(''), state: z.enum(['idle', 'queued', 'running', 'held', 'paused']).catch('idle'), teamPaused: z.literal(true).optional().catch(undefined), chat: z.literal(false).optional().catch(undefined),
    lastRun: z.object({ at: z.string().max(40), result: cut(40), note: cut(300).catch('') }).nullable().catch(null), nextAt: z.string().max(40).nullable().catch(null),
    routines: z.array(z.object({ id: z.string().min(1).max(100), name: cut(120), trigger: cut(200).catch(''), paused: z.boolean().catch(false) })).max(50).catch([]),
    learned: z.array(z.object({ kind: z.enum(['lesson', 'skill']), status: z.enum(['saved', 'pending', 'offered', 'undone']), routine: cut(120), at: z.string().max(40), text: cut(1000).optional().catch(undefined) })).max(20).optional().catch(undefined),
    waiting: z.array(z.object({ kind: z.enum(['lesson', 'skill']), id: z.string().min(1).max(100), routine: cut(120), at: z.string().max(40), text: cut(1000).optional().catch(undefined) })).max(50).optional().catch(undefined),
    problem: cut(200).optional().catch(undefined) })).max(500) });
/**
 * Another computer's bot settings (its GET /api/bot-settings), kept to what the Skills panel draws: each skill with its text (a Trace
 * before 1.86.0 sends names only: asked to update) and the skills its runs offer, every one bounded as the Bots page bounds a skill.
 */
const linkedSkill = z.object({ name: z.string().min(1).max(SKILL_NAME_MAX * 4), description: z.string().max(SKILL_USE_MAX * 4).transform((text) => text.slice(0, SKILL_USE_MAX)), instructions: z.string().max(SKILL_TEXT_MAX * 2).transform((text) => text.slice(0, SKILL_TEXT_MAX)) });
const BOT_SKILLS_SCHEMA = z.object({ id: z.string().min(1).max(100), name: cut(120), skills: z.array(linkedSkill).max(MAX_BOT_SKILLS), offered: z.array(z.object({ routineId: z.string().min(1).max(100), routine: cut(120), skill: linkedSkill })).max(50).optional().catch(undefined) });
const roomText = z.string().max(MAX_ROOM_TEXT * 25).transform((text) => text.slice(0, MAX_ROOM_TEXT * 5)); const roomId = z.string().min(1).max(100); const roomAt = z.string().max(40);
const ROOM_MESSAGE_SCHEMA = z.discriminatedUnion('kind', [z.object({ kind: z.literal('person'), id: roomId, at: roomAt, text: roomText, ask: roomText }), z.object({ kind: z.literal('handoff'), id: roomId, at: roomAt, fromName: cut(120), toName: cut(120), note: roomText }), z.object({ kind: z.literal('note'), id: roomId, at: roomAt, text: roomText }),
  z.object({ kind: z.literal('work'), id: roomId, at: roomAt, botId: roomId, name: cut(120), request: roomId, state: z.enum(['waiting', 'working', 'done', 'failed', 'stopped']), text: roomText.optional(), routing: z.literal(true).optional().catch(undefined), review: roomId.optional().catch(undefined), from: z.object({ name: cut(120) }).optional().catch(undefined) })]);
const ROOM_SCHEMA = z.object({ team: z.object({ key: z.string().regex(/^t[0-9a-f]{20}$/), name: cut(120), paused: z.boolean().catch(false), lead: roomId.nullable().catch(null) }), messages: z.array(z.unknown()).max(600), working: z.array(z.object({ botId: roomId, work: roomId, state: z.enum(['waiting', 'working']) })).max(200).catch([]),
  unreadable: z.literal(true).optional().catch(undefined), teamsUnread: z.literal(true).optional().catch(undefined), stopped: z.object({ running: z.boolean(), waiting: z.number().int().min(0).max(10000) }).optional().catch(undefined) });
/** Another computer's answers about Undo last turn (shared/undo.ts), bounded: its words are shown on this computer's phones. */
const UNDO_STATUS = z.object({ sessionId: z.string().min(1).max(100), available: z.boolean(), canUndo: z.boolean(), canRedo: z.boolean(), reason: z.string().max(500).optional() });
const UNDO_PREVIEW = z.object({ files: z.number().int().min(0), others: z.array(z.string().max(20)).max(64), token: z.string().regex(/^[0-9a-f]{64}$/), between: z.boolean().optional() });
const UNDO_RESULT = z.object({ files: z.number().int().min(0), status: UNDO_STATUS });
/** The models an agent there lists, and what it starts with when none is chosen. */
const MODELS = { defaults: z.object({ model: z.string().max(160).optional(), effort: z.string().max(40).optional() }).optional(),
  models: z.array(z.object({ id: z.string().min(1).max(160), name: z.string().max(200), defaultEffort: z.string().max(40).optional(), efforts: z.array(z.string().max(40)).max(20).optional() })).max(500) };
const START_MODELS = z.object({ ...MODELS, unlisted: z.literal(true).optional() });
/** Another computer's channel settings (its GET /api/channel-settings, from 1.27): fields it adds later are dropped, long lists cut. */
const SETTINGS_SCHEMA = z.object({ sessionId: z.string().min(1).max(100), title: z.string().max(200), engine: z.enum(['claude', 'codex', 'gemini', 'custom', 'shell']), chat: z.boolean(), running: z.boolean(),
  permissions: permissionLevelSchema.optional(), model: z.string().max(160).optional(), effort: z.string().max(40).nullable().optional(), live: z.boolean().optional().catch(undefined),
  ...MODELS,
  agent: z.object({ name: z.string().max(40), models: z.boolean(), permissions: z.boolean() }).optional(), directory: z.string().max(1000).optional() });
/** Another computer's project list (GET /api/projects): a bounded list of full folders with names. */
const PROJECTS_SCHEMA = z.array(z.object({ directory: z.string().min(1).max(1000), name: z.string().max(200), open: z.boolean(), copy: z.literal(true).optional().catch(undefined) })).max(100);
/** Its answer once a copy of a project is made there (POST /api/worktree). */
const COPY_SCHEMA = z.object({ directory: z.string().min(1).max(1000), note: z.string().max(4000).optional() });
/** The longest a copy is waited for: a checkout (5 minutes) and its setup (15), with room to spare. */
const COPY_WAIT = 30 * 60_000;
/** Another computer's Trace and update (its GET /api/trace-status): fields it adds later are dropped, text cut. */
const TRACE_STATUS_SCHEMA = z.object({ version: z.string().max(40), platform: z.string().max(20), running: z.number().int().min(0).max(1000), kept: z.number().int().min(0).max(1000), keptStop: z.boolean().optional(),
  update: z.object({ phase: z.enum(['disabled', 'idle', 'checking', 'available', 'current', 'downloading', 'ready', 'installing', 'error']), availableVersion: z.string().max(40).nullable(), progress: z.number().min(0).max(100).nullable(),
    message: z.string().max(2000).transform((text) => text.slice(0, 400)), canUpdate: z.boolean(), note: z.string().max(2000).transform((text) => text.slice(0, 600)).nullable() }) });
/** Its answer to Update (POST /api/trace-update). */
const UPDATE_ANSWER_SCHEMA = z.union([
  z.object({ state: z.enum(['checking', 'current', 'downloading', 'installing']), version: z.string().max(40).nullable(), message: z.string().max(2000).transform((text) => text.slice(0, 600)) }),
  z.object({ state: z.literal('refused'), reason: z.enum(['manual', 'closing', 'running', 'kept', 'saving']), version: z.string().max(40).nullable(), message: z.string().max(2000).transform((text) => text.slice(0, 600)) }),
]);
/**
 * What another computer's phone routes answer a linked computer (usage, tasks, memory, a bot's chat, a picture of an app,
 * its everyday settings), checked here: numbers within what they can be, words cut, what a newer Trace adds dropped.
 */
const count = z.number().min(0).max(1e15); const stamp = z.string().max(40);
const USAGE_SCHEMA = z.object({ day: z.string().max(20), tokens: z.object({ claude: count, codex: count, gemini: count.optional().catch(undefined), hermes: count.optional().catch(undefined) }), cost: z.number().min(0).max(1e9).nullable(), complete: z.boolean().catch(true),
  others: z.array(z.object({ machine: cut(100), tokens: count, cost: z.number().min(0).max(1e9).nullable().catch(null) })).max(50).optional().catch(undefined),
  limits: z.array(z.object({ engine: z.enum(['claude', 'codex', 'gemini', 'hermes']), account: cut(120), signedInAs: cut(160).nullable().optional().catch(undefined), plan: cut(80).nullable().catch(null), checkedAt: stamp.catch(''), error: cut(400).nullable().catch(null), failed: z.boolean().optional().catch(undefined),
    credit: cut(40).nullable().optional().catch(undefined), note: cut(400).nullable().optional().catch(undefined), kept: cut(400).nullable().optional().catch(undefined),
    windows: z.array(z.object({ label: cut(80), usedPercent: z.number().min(0).max(1000), resets: cut(100).nullable().catch(null) })).max(12).catch([]) })).max(20).catch([]),
  budget: z.object({ tokens: z.number().min(0).max(1e15).nullable(), dollars: z.number().min(0).max(1e9).nullable(), warnAt: z.number().min(0).max(1) }).nullable().catch(null) });
const TASK_SCHEMA = z.object({ id: z.string().min(1).max(100), title: cut(300), status: z.enum(['todo', 'working', 'review', 'done']), sessionId: z.string().max(100).nullable().catch(null), channel: z.number().int().min(1).max(100).nullable().catch(null),
  files: z.array(cut(200)).max(50).catch([]), updatedAt: stamp, outcome: z.enum(['finished', 'quiet', 'stopped', 'failed', 'blocked', 'unconfirmed']).optional().catch(undefined) });
const MEMORY_SCHEMA = z.array(z.object({ project: z.string().min(1).max(80), name: cut(200),
  notes: z.array(z.object({ id: z.string().min(1).max(100), title: cut(300), author: z.enum(['claude', 'codex', 'gemini', 'human']).catch('human'), createdAt: stamp, content: z.string().max(100000).transform((text) => text.slice(0, 20000)) })).max(30).catch([]) })).max(100);
const BOT_CHAT_FULL_SCHEMA = z.array(z.object({ botId: z.string().min(1).max(100), sessionId: z.string().min(1).max(100), running: z.boolean(), runId: z.string().max(100).nullable().catch(null), workspace: z.boolean().catch(false), engine: z.enum(['claude', 'codex', 'gemini', 'custom']).catch('claude'), agentName: cut(80).optional().catch(undefined) })).max(200);
const PREVIEW_SCHEMA = z.object({ image: z.string().max(12 * 1024 * 1024).startsWith('data:image/jpeg;base64,').regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/), url: z.string().max(300).nullable().catch(null) });
/** That computer's everyday settings (shared/phone-settings.ts): the switches, the three budgets, and bots' quiet hours when it could read its bots. */
const PREFS_SCHEMA = z.object({ useClaude: z.boolean(), useCodex: z.boolean(), useGemini: z.boolean(), updateAgents: z.boolean(), safeActions: z.boolean(), suggestReplies: z.boolean(), suggestRepliesOthers: z.boolean(), taskTools: z.boolean(), channelTools: z.boolean(), automaticMemory: z.boolean(), autoApplyRules: z.boolean(), taskPullRequests: z.boolean(), watchPullRequests: z.boolean(), autoCleanup: z.boolean(), autoChecks: z.boolean(), alerts: z.boolean(), quietHours: z.object({ from: z.string().regex(CLOCK_TIME), to: z.string().regex(CLOCK_TIME) }).nullable().optional().catch(undefined), dailyTokens: z.number().min(0).max(1e15).nullable().catch(null), dailyCost: z.number().min(0).max(1e9).nullable().catch(null), limitWarning: z.number().min(0).max(100).nullable().catch(null) });
/** The most bot chats this computer's tab keeps events of beyond its channels (the host runs 4 at once). */
const BOT_SESSIONS = 20;
const RETRY_MAX = 30000;
/** A link must stay up this long before its retry delay starts again from 2 s, so one that keeps dropping backs off (herdr's rule). */
export const STABLE_MS = 60000;
/** No ping for this long means the link is dead. Pings come every 10 s (every 25 s from a Trace before 1.35.1). */
export const SILENCE_MS = 30000;
/** The most one stream event may take (a channel's screen with its scrollback is a few MB): more, and the connection is dropped rather than buffered without end. */
export const STREAM_EVENT_LIMIT = 32 * 1024 * 1024;
/** The most another computer's answer may weigh unless its kind says more: a transcript, a history or a list of bots is far below it. */
export const BODY_LIMIT = 8 * 1024 * 1024;
/** A picture of an app is the largest legitimate answer (PREVIEW_SCHEMA's 12 MB, with the JSON around it). */
const PREVIEW_BODY_LIMIT = 16 * 1024 * 1024;
const ERROR_LIMIT = 64 * 1024;
/** The answer read to its end, or refused (LINK_TOO_LARGE) as soon as it is seen to pass `limit`, rather than held in memory without end. */
async function cappedBody(response: Response, limit: number, name: string): Promise<Response> {
  const tooLarge = () => new HubError('LINK_TOO_LARGE', `${name} sent a larger answer than Trace takes.`);
  const declared = Number(response.headers.get('content-length')); if (Number.isFinite(declared) && declared > limit) { void response.body?.cancel().catch(() => {}); throw tooLarge(); }
  if (!response.body) return response;
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    total += value.byteLength; if (total > limit) { void reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
  return new Response(Buffer.concat(chunks), { status: response.status });
}
/** Typing that has not reached the computer in this long fails, so keys typed after it are not held for minutes and then all delivered at once. */
export const INPUT_TIMEOUT = 8000;
/** A terminal size within what a channel's terminal can have (as its PTY is sized): anything else from another computer is ignored, never allocated. */
const sized = (size: { cols?: unknown; rows?: unknown }): size is { cols: number; rows: number } => dimensions.cols.safeParse(size.cols).success && dimensions.rows.safeParse(size.rows).success;
/**
 * A chat event from a linked computer: its shape is that computer's (it may be newer), only the envelope is checked, and
 * a `user` event's thumbnails, which go on to this computer's window and phones: any that are not the host's are dropped.
 */
const chatEventSchema = z.object({ type: z.string().min(1).max(40), thumbnails: z.array(z.string().refine(isThumbnail)).max(MAX_THUMBNAILS).optional().catch(undefined) }).passthrough();
const chatEnvelopeSchema = z.object({ sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), event: chatEventSchema }).strict();
const chatReplaySchema = z.object({ sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), events: z.array(chatEventSchema).max(CHAT_REPLAY_EVENTS + 100) }).strict();

/**
 * Only the other computer's remote on the tailnet (HTTPS on a *.ts.net name), or this computer's own loopback for
 * tests. An address read from Drive therefore cannot send a pairing code or key anywhere else.
 */
export function linkableAddress(value: string | null): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value); const host = url.hostname.toLowerCase();
  const ok = url.protocol === 'https:' && host.endsWith('.ts.net') || url.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost');
  return ok && !url.username && !url.password ? `${url.protocol}//${url.host}/` : null;
}
/**
 * An origin the phone app served by another of the person's computers may call this one from: that computer's tailnet
 * HTTPS name only. Never loopback, which linkableAddress takes for tests: a record in the Drive folder naming
 * `http://localhost:<port>` would otherwise let a web page on that local port read this computer's answers.
 */
export function siblingOrigin(value: string | null): string | null {
  const url = linkableAddress(value); return url?.startsWith('https://') ? url.replace(/\/$/, '').toLowerCase() : null;
}
/** The tailnet a Tailscale HTTPS name belongs to (`tail1234.ts.net` for `desk.tail1234.ts.net`); null for any other address. */
export function tailnetOf(url: string): string | null {
  const host = new URL(url).hostname.toLowerCase(); return host.endsWith('.ts.net') ? host.slice(host.indexOf('.') + 1) : null;
}

interface Connection {
  link: Link; controller: AbortController | null; stopped: boolean; connected: boolean; error: string | null; /** It answered, but has no channel stream: Trace there is too old (audit F11). */ old?: boolean;
  channels: RemoteChannel[]; mirrors: Map<string, ScreenMirror>; wake?: () => void; /** Woken from sleep: the next try is now. */ woken?: boolean;
  /** Its chat channels' recent events, for this window's tab and this computer's phones. */
  chats: ChatReplayBuffer;
  /** Bot chats opened on this tab (they are no channels there): their events are kept, not forgotten with the channels they are not among. */
  botSessions: Set<string>;
  /** The size each of its channels' tiles has in this computer's window, asked for while the tile is shown. */
  fits: Map<string, { runId: string; cols: number; rows: number }>;
}

/**
 * Trace on this computer following Trace on the person's other computers: one event stream per linked computer
 * (every channel's output), a copy of each channel's screen, and typing, starting and stopping passed back. The key a
 * computer gives when it is linked stays in this computer's data folder; Drive only carries the addresses.
 */
export class LinkedComputers implements RemoteRelay {
  private connections = new Map<string, Connection>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  /** Computers whose tab the desktop has open: only their live output is sent to the window. */
  private watching = new Set<string>();
  private activeTimer: ReturnType<typeof setInterval> | null = null;
  /** Computers that answered on the tailnet, by sync identity: listed even when the Drive folders differ. */
  private found = new Map<string, AdvertisedComputer>();
  /** Computers that removed this computer's key, kept listed (with a code box) until linked again. */
  private removed = new Map<string, { name: string; url: string }>();
  private discovering: Promise<void> | null = null;
  /** Tests only (two Traces on one computer): an address from Drive may be this computer's loopback. */
  static loopback = false;
  /** This computer's tailnet, as its peers' names give it (`tail1234.ts.net`); empty until they have been read. */
  private tailnets = new Set<string>();
  /** The HTTPS addresses of the person's online computers on the tailnet (`tailscalePeers`); none until set. */
  peers: () => Promise<string[]> = async () => [];
  /** This computer's own tailnet, from its Tailscale name: known with no other computer online. */
  tailnet: () => string | null = () => null;
  /** Linked computers' chat events, for their tabs in the desktop window (only while a tab is open). */
  chatEvents: (event: LinkedChatEvent) => void = () => {};
  constructor(
    private root: string,
    private self: () => { id: string; name: string },
    private advertised: () => AdvertisedComputer[],
    private emit: (event: LinkedComputerEvent) => void,
    private sink: RelaySink,
    private fetcher: typeof fetch = fetch,
    /** Seconds since the person last used this computer; without it, linked computers are not told it is in use. */
    private idleSeconds?: () => number,
  ) {}

  /**
   * The saved links that are still valid, newest LINK_LIMIT. One bad entry, or a file that cannot be read, never stops
   * Trace from starting or the others from working; the bad ones are dropped the next time a link is saved.
   */
  private links(): Link[] { return this.read().links; }
  private read(): { links: Link[]; unreadable: boolean } {
    let saved: unknown[]; try { saved = load(this.root, FILE, z.array(z.unknown()), []); } catch { return { links: [], unreadable: true }; }
    return { links: saved.flatMap((item) => { const link = linkSchema.safeParse(item); return link.success ? [link.data] : []; }).slice(-LINK_LIMIT), unreadable: false };
  }
  /**
   * The links a change starts from. A file that could not be read (damaged, or busy at that moment) is first copied to
   * `linked-computers.json.unreadable`, so saving over it loses no other computer's key; if even that fails, nothing is saved.
   */
  private current(): Link[] {
    const { links, unreadable } = this.read(); if (!unreadable) return links;
    const file = path.join(this.root, FILE);
    try { if (!fs.lstatSync(file).isSymbolicLink()) fs.copyFileSync(file, file + '.unreadable'); }
    catch { throw new HubError('LOCAL_DATA', `${FILE} could not be read or set aside. Existing data was preserved; try again.`); }
    return links;
  }
  /** No room for `id` (a computer linked already is only updated, so it always has room). */
  private full(id: string, links = this.links()) { return links.filter((item) => item.id !== id).length >= LINK_LIMIT; }
  start() { for (const link of this.links()) this.connect(link); void this.farewells(); }
  stop() { this.stopActive(); for (const connection of this.connections.values()) this.disconnect(connection); this.connections.clear(); }

  status(): LinkedComputer[] {
    const self = this.self().id; const links = new Map(this.links().map((link) => [link.id, link])); const hidden = new Set(this.hidden());
    const found = new Map([...this.found.values(), ...this.advertised()].filter((item) => item.id !== self).map((item) => [item.id, item]));
    return [...new Set([...found.keys(), ...links.keys(), ...this.removed.keys()])].map((id): LinkedComputer => {
      const link = links.get(id); const advertised = found.get(id); const connection = this.connections.get(id); const removed = link ? undefined : this.removed.get(id);
      const name = advertised?.name ?? link?.name ?? removed!.name;
      // A linked computer is reached only at the address saved with its key; Drive's address is only offered for linking.
      return { id, name, url: link?.url ?? this.trusted(advertised?.url ?? null) ?? removed?.url ?? null, linked: Boolean(link), connected: Boolean(connection?.connected), old: Boolean(connection?.old && !connection.connected), error: connection?.error ?? (removed ? `Removed on ${name}. Enter a code from ${name} to link again.` : null), channels: connection?.connected ? this.tagged(connection) : [], ...(!link && hidden.has(id) ? { hidden: true } : {}) };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  /**
   * An address from Drive or the tailnet, used only on this computer's own tailnet once that is known: anyone who can
   * write the Drive folder could otherwise name another tailnet's public Funnel address to receive a code. Never
   * loopback (as siblingOrigin): a record naming `http://localhost:<port>` was asked who it is, and sent a typed link code,
   * so whatever listens on that local port received it.
   */
  private trusted(value: string | null) {
    const url = linkableAddress(value); if (!url || !LinkedComputers.loopback && !url.startsWith('https://')) return null;
    const own = this.tailnet(); const tailnets = own ? new Set([own]) : this.tailnets;
    const tailnet = tailnetOf(url); return !tailnet || !tailnets.size || tailnets.has(tailnet) ? url : null;
  }

  /** Links to a computer found in Drive with the code it shows under Settings → Other computers. */
  async link(id: string, code: string): Promise<LinkedComputer[]> {
    const computer = this.status().find((item) => item.id === id);
    if (!computer) throw new HubError('LINK_UNKNOWN', 'That computer is not in the sync folder. Turn on sync between computers on both, then Sync now.');
    // Linking again after the other computer's name changed uses its current address, not the one saved with the old key.
    const offered = [...this.found.values(), ...this.advertised()].filter((item) => item.id === id).at(-1);
    const url = this.trusted(offered?.url ?? null) ?? linkableAddress(computer.url);
    if (!url) throw new HubError('LINK_ADDRESS', `${computer.name} has no Tailscale HTTPS address yet. On it, turn on Phone access and set up Tailscale HTTPS.`);
    // Checked before the code is used, so the other computer makes no key this one would refuse.
    if (this.full(id)) throw limitReached();
    const self = this.self(); let response: Response;
    try { response = await this.fetcher(new URL('api/pair', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.replace(/\s+/g, ''), name: self.name.slice(0, 60), machineId: self.id }), signal: AbortSignal.timeout(15000) }); }
    catch { throw new HubError('LINK_UNREACHABLE', `${computer.name} could not be reached at ${url}. Check that it is on, Trace is open, and Tailscale is connected on both.`); }
    const body = await response.json().catch(() => ({})) as { token?: string; error?: string; device?: { kind?: string }; computer?: { id?: string } };
    if (!response.ok || !body.token) throw new HubError('LINK_REFUSED', body.error ?? `${computer.name} refused the code.`);
    // A phone's code gives a phone's key, which cannot start or stop channels: say so rather than link half-way.
    if (body.device?.kind !== 'computer') {
      // The other computer already made a phone key for it; hand that back so no unused key is left there.
      await this.handBack(url, body.token);
      throw new HubError('LINK_PHONE_CODE', 'That is a phone pairing code. On the other computer, use Settings → Other computers → Show link code.');
    }
    if (body.computer?.id && body.computer.id !== id) { await this.handBack(url, body.token); throw new HubError('LINK_MISMATCH', 'That address answered as a different computer. Sync now on both computers and try again.'); }
    await this.keepNew({ id, name: computer.name, url, token: body.token, linkedAt: new Date().toISOString() });
    this.removed.delete(id); this.unlinking({ done: id });
    return this.status();
  }
  /** Gives a key back to the computer that made it, which then forgets this one (best effort: it can be removed there). */
  private async handBack(url: string, token: string) {
    try { await this.fetcher(new URL('api/unpair', url), { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) }); } catch { /* It can be removed there. */ }
  }
  /** keep() for a key the other computer has just made: one this computer refuses is handed back, not left unused there. */
  private async keepNew(link: Link) {
    try { this.keep(link); }
    catch (error) { if (error instanceof HubError && (error.code === 'LINK_KEY' || error.code === 'LINK_LIMIT')) await this.handBack(link.url, link.token); throw error; }
  }
  private keep(link: Link) {
    // The key comes from the other computer: one Trace cannot read back is refused here, not saved and dropped later.
    if (!linkSchema.safeParse(link).success) throw new HubError('LINK_KEY', `${link.name.slice(0, 100)} answered with a key Trace cannot use. Update Trace on both computers and link again.`);
    const others = this.current().filter((item) => item.id !== link.id);
    if (others.length >= LINK_LIMIT) throw limitReached();
    save(this.root, FILE, [...others, link]);
    // Listed again if it is unlinked later: removing it was about the computer as it was then.
    if (this.hidden().includes(link.id)) try { this.hide(link.id, false); } catch { /* A linked computer is listed anyway. */ }
    const existing = this.connections.get(link.id); if (existing) { this.disconnect(existing); this.connections.delete(link.id); }
    this.connect(link); this.notify();
  }
  /** The revocations still owed to a computer; `change` adds or removes one, and no key left drops the entry (best effort: a list that cannot be saved is retried from memory next time). */
  private owed(id: string, change?: { add?: string; done?: string; all?: true }): string[] {
    let all: z.infer<typeof revokedSchema> = {}; try { all = load(this.root, REVOKED, revokedSchema, {}); } catch { /* Unreadable: none owed. */ }
    const keys = change?.all ? [] : (all[id] ?? []).filter((key) => key !== change?.done); if (change?.add && !keys.includes(change.add)) keys.push(change.add);
    if (change) { if (keys.length) all[id] = keys.slice(-100); else delete all[id]; try { save(this.root, REVOKED, all); } catch { /* Sent again when it cannot be saved. */ } }
    return keys;
  }
  /** Sends a computer the revocations it is owed; each is cleared on its 200 answer, so one that fails is sent again at the next connection. */
  private sendRevocations(link: Link) {
    return Promise.allSettled(this.owed(link.id).map(async (relayKey) => { await this.request(link, 'api/phone-key/revoke', { method: 'POST', body: JSON.stringify({ relayKey }), signal: AbortSignal.timeout(5000) }); this.owed(link.id, { done: relayKey }); }));
  }
  /**
   * Finds the person's other computers on the tailnet and in Drive, to list them for linking with a code: none is ever
   * linked without one (owner's decision, 2026-12-06). Each address is asked who it is first, so a computer is never
   * listed, or its key moved, under another one's identity.
   */
  discover(): Promise<void> {
    // Also a moment to tell computers unlinked while they were off.
    void this.farewells();
    this.discovering ??= this.find().finally(() => { this.discovering = null; });
    return this.discovering;
  }
  private async find() {
    const self = this.self(); const links = this.links();
    const peers = new Set((await this.peers().catch(() => [] as string[])).map(linkableAddress).filter((url): url is string => Boolean(url)));
    const tailnets = new Set([...peers].map(tailnetOf).filter((tailnet): tailnet is string => Boolean(tailnet))); if (tailnets.size) this.tailnets = tailnets;
    const addresses = new Set([...peers, ...this.advertised().map((item) => this.trusted(item.url)).filter((url): url is string => Boolean(url))]);
    let changed = false;
    await Promise.all([...addresses].map(async (url) => {
      try {
        const hello = await this.fetcher(new URL('api/hello', url), { signal: AbortSignal.timeout(5000) }); if (!hello.ok) return;
        const computer = (await hello.json() as { computer?: { id?: unknown; name?: unknown } }).computer;
        const id = z.uuid().safeParse(computer?.id); const name = z.string().min(1).max(100).safeParse(computer?.name);
        if (!id.success || !name.success || id.data === self.id) return;
        const known = this.found.get(id.data); if (known?.url !== url || known.name !== name.data) { this.found.set(id.data, { id: id.data, name: name.data, url }); changed = true; }
        // A linked computer whose tailnet name changed keeps its key, moved to the new name only as Tailscale lists it.
        const link = links.find((item) => item.id === id.data);
        if (link && link.url !== url && peers.has(url)) this.keep({ ...link, url });
      } catch { /* Off, asleep, or an older Trace: it can still be linked with a code at the address Drive gives. */ }
    }));
    if (changed) this.notify();
  }

  /** The address and key this computer reaches a linked one with (for its screen service, which checks the same key). */
  access(id: string): { name: string; url: string; token: string } | null {
    // Only the address saved with the key: an address from Drive is never sent the key.
    const link = this.links().find((item) => item.id === id); if (!link) return null;
    return { name: link.name, url: link.url, token: link.token };
  }

  async unlink(id: string): Promise<LinkedComputer[]> {
    const links = this.current(); const link = links.find((item) => item.id === id); if (!link) return this.status();
    const connection = this.connections.get(id); if (connection) { this.disconnect(connection); this.connections.delete(id); }
    save(this.root, FILE, links.filter((item) => item.id !== id));
    // The other computer forgets this one's key too; one that is off is told when it next answers (`farewells`).
    if (!await this.farewell(link)) this.unlinking({ add: link });
    this.notify(); this.sink.changed();
    return this.status();
  }
  private hidden(): string[] { try { return load(this.root, HIDDEN, z.array(z.uuid()).max(HIDDEN_LIMIT), []); } catch { return []; } }
  /** Removes a computer that is not linked from the list, here only, or puts it back. Linking it again puts it back too. */
  hide(id: string, hidden: boolean): LinkedComputer[] {
    if (hidden && this.links().some((item) => item.id === id)) throw new HubError('LINK_LINKED', 'That computer is still linked. Unlink it first, then remove it.');
    const rest = this.hidden().filter((item) => item !== id); save(this.root, HIDDEN, hidden ? [...rest, id].slice(-HIDDEN_LIMIT) : rest);
    this.notify(); return this.status();
  }
  private unlinking(change?: { add?: Link; done?: string }): Link[] {
    let list: Link[] = []; try { list = load(this.root, UNLINKING, z.array(linkSchema).max(LINK_LIMIT * 2), []); } catch { /* Unreadable: none to tell. */ }
    if (change && (change.add || list.some((item) => item.id === change.done))) {
      list = [...list.filter((item) => item.id !== (change.add?.id ?? change.done)), ...(change.add ? [change.add] : [])].slice(-LINK_LIMIT * 2);
      try { save(this.root, UNLINKING, list); } catch { /* Told again, or kept, next time. */ }
    }
    return list;
  }
  /**
   * Tells a computer unlinked here to forget this one's key (api/unpair), which takes every phone key it gave through
   * this one with it: then nothing is owed to it any more. True once it has answered, or no longer knows the key.
   */
  private async farewell(link: Link) {
    try { await this.request(link, 'api/unpair', { method: 'POST', body: '{}', signal: AbortSignal.timeout(5000) }); }
    catch (error) { if (!(error instanceof HubError && error.code === 'LINK_REVOKED')) return false; }
    // Linked again meanwhile, it moved those phones to the new key: what is owed is then sent over the new link.
    if (!this.links().some((item) => item.id === link.id)) this.owed(link.id, { all: true });
    this.unlinking({ done: link.id }); return true;
  }
  /** Tells each computer unlinked while it was off, once it answers. */
  private farewells() { return Promise.allSettled(this.unlinking().map((link) => this.farewell(link))); }

  /**
   * Both callers, the window's 'linked-input' and a phone's keys (write), pass INPUT_TIMEOUT: each drops what is queued
   * behind a failed key. The signal is optional only for other uses.
   */
  async input(id: string, sessionId: string, runId: string, data: string, signal?: AbortSignal) { await this.request(this.linked(id), 'api/input', { method: 'POST', body: JSON.stringify({ sessionId, runId, data }), ...(signal ? { signal } : {}) }); }
  /** Adds a channel on that computer, in its own workspace; `agent` names one of its custom agents. A Trace before 1.11.9 there answers 404. */
  async add(id: string, engine: ChannelEngine, chat = false, agent?: string, directory?: string, like?: string) {
    const link = this.linked(id);
    try { await this.request(link, 'api/channel-add', { method: 'POST', body: JSON.stringify({ engine, ...(chat ? { chat } : {}), ...(like ? { like } : {}), ...(engine === 'custom' && agent ? { agent } : {}), ...(directory ? { directory } : {}) }), signal: AbortSignal.timeout(30000) }); }
    catch (error) {
      if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to add channels there from here.`);
      // Its Trace takes no folder when it has no project list: it answers the folder as an invalid channel (400).
      if (directory && error instanceof LinkFailed && error.status === 400 && /^Invalid channel/.test(error.message)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to choose its folder from here.`);
      throw error; }
  }
  /**
   * A project's repository, its checks or its backups on that computer (its POST /api/repository, /api/checks, /api/backups; remote-work.ts), the
   * request already checked by the caller. A write goes in two requests there (an ask, then the same request with its token): this passes
   * each on as it is and decides nothing; the computer there checks the folder and this link's right. A Trace there before these routes answers 404.
   */
  async work(id: string, family: RemoteWorkFamily, request: unknown): Promise<LinkedWorkAnswer> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, REMOTE_WORK_ROUTE[family], { method: 'POST', body: JSON.stringify(request), signal: AbortSignal.timeout(family === 'backups' ? 180000 : 90000) }, WORK_BODY_LIMIT)).json(); }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', updateTrace(link.name, `use its ${family === 'repository' ? 'repository' : family === 'checks' ? 'project checks' : 'backups'}`)); throw error; }
    // The other computer is not trusted to send what it was asked for, nor only that: the answer is checked and bounded for the action asked.
    const answer = checkedWorkAnswer(family, request, body); if (!answer) throw new HubError('LINK_FAILED', `${link.name} sent an answer Trace could not read.`);
    return answer;
  }
  /**
   * The projects and folders that computer lists for a new channel (its /api/projects), checked here, for the folder choice on its tab.
   * None from a Trace before it lists them (404) or when it can't be reached: its channels then open as they always did.
   */
  async projects(id: string): Promise<RemoteProject[]> {
    const link = this.linked(id); let body: { projects?: unknown };
    try { body = await (await this.request(link, 'api/projects', { signal: AbortSignal.timeout(5000) })).json() as { projects?: unknown }; } catch { return []; }
    const listed = PROJECTS_SCHEMA.safeParse(body.projects); return listed.success ? listed.data : [];
  }
  /**
   * A copy of one of its projects, made there for a new channel (its POST /api/worktree). It answers 202 while it works,
   * so this asks again with the same id until the copy is there; the same id never makes a second one.
   */
  async copy(id: string, request: string, directory?: string): Promise<RemoteCopy> {
    for (const until = Date.now() + COPY_WAIT; Date.now() < until; await new Promise((resolve) => setTimeout(resolve, 1000))) {
      const link = this.linked(id); let response: Response;
      try { response = await this.request(link, 'api/worktree', { method: 'POST', body: JSON.stringify({ id: request, ...(directory ? { directory } : {}) }), signal: AbortSignal.timeout(60000) }); }
      catch (error) { throw isOldTrace(error) ? new HubError('LINK_OLD', `Update Trace on ${link.name} to give a channel its own copy there from here.`) : error; }
      if (response.status === 202) continue;
      const read = COPY_SCHEMA.safeParse(await response.json().catch(() => null)); if (!read.success) throw new HubError('LINK_FAILED', `${link.name} sent an answer Trace could not read.`);
      return read.data;
    }
    throw new HubError('LINK_FAILED', 'The copy was not ready in time. Press Start again to go on waiting for it.');
  }
  /**
   * The custom agents turned on there (docs/custom-agents.md), for + Channel on its tab: its /api/me, as its phones read
   * them. Only their names and colours, checked here; none from a Trace before 1.40 there, or when it can't be reached.
   */
  async agents(id: string): Promise<AgentLook[]> {
    const link = this.linked(id); let body: { agents?: unknown };
    try { body = await (await this.request(link, 'api/me', { signal: AbortSignal.timeout(5000) })).json() as { agents?: unknown }; } catch { return []; }
    const listed = z.array(z.object({ id: z.string().regex(AGENT_ID), name: z.string().trim().min(1).max(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), chatOnly: z.literal(true).optional() })).max(20).safeParse(Array.isArray(body.agents) ? body.agents.map((agent) => agent && typeof agent === 'object' ? { id: (agent as AgentLook).id, name: (agent as AgentLook).name, color: (agent as AgentLook).color, ...((agent as AgentLook).chatOnly ? { chatOnly: true as const } : {}) } : agent) : []);
    return listed.success ? listed.data.map((agent) => agentLook(agent)) : [];
  }
  /** Pastes an image (PNG or JPEG, base64) into a channel there. A Trace before 1.12.1 there answers 404. */
  async pasteImage(id: string, sessionId: string, runId: string, image: string) {
    const link = this.linked(id);
    try { await this.request(link, 'api/paste-image', { method: 'POST', body: JSON.stringify({ sessionId, runId, image }), signal: AbortSignal.timeout(60000) }); }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to paste images there from here.`); throw error; }
  }
  /** Restart and install the latest version there. A Trace before 1.15 there answers 404. */
  async update(id: string): Promise<{ message: string }> {
    const link = this.linked(id);
    try { const body = await (await this.request(link, 'api/update', { method: 'POST', body: '{}', signal: AbortSignal.timeout(10 * 60000) })).json() as { message?: unknown }; return { message: typeof body.message === 'string' ? body.message.slice(0, 300) : `Trace on ${link.name} is updating.` }; }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Trace on ${link.name} is older than 1.15, so it can't be updated from here. Install the latest version there by hand once.`); throw error; }
  }
  /** That computer's Trace (GET /api/trace-status, after 1.63.1), checked here; null from a Trace there too old to say. */
  async traceStatus(id: string): Promise<LinkedTraceStatus | null> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, 'api/trace-status', { signal: AbortSignal.timeout(10000) })).json(); }
    catch (error) { if (isOldTrace(error)) return null; throw error; }
    const parsed = TRACE_STATUS_SCHEMA.safeParse(body); if (!parsed.success) throw new HubError('LINK_FAILED', `${link.name} sent an answer Trace could not read.`);
    return parsed.data;
  }
  /** Restarts Trace there; it answers before it quits, and the link connects again by itself once it is back. */
  async restart(id: string): Promise<{ message: string }> {
    const link = this.linked(id); let body: { message?: unknown };
    try { body = await (await this.request(link, 'api/trace-restart', { method: 'POST', body: '{}', signal: AbortSignal.timeout(30000) })).json() as { message?: unknown }; }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to restart it from here.`); throw error; }
    return { message: typeof body.message === 'string' ? body.message.slice(0, 400) : `Trace on ${link.name} is restarting.` };
  }
  /**
   * Checks for an update there now and installs it (POST /api/trace-update, after 1.63.1), answered at once. A Trace there
   * that has no such route gets the older Update (api/update), which answers only once it has downloaded.
   */
  async traceUpdate(id: string, stopKept = false): Promise<LinkedUpdateAnswer> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, 'api/trace-update', { method: 'POST', body: JSON.stringify(stopKept ? { stopKept } : {}), signal: AbortSignal.timeout(60000) })).json(); }
    catch (error) {
      if (!(isOldTrace(error))) throw error;
      return { state: 'installing', version: null, message: (await this.update(id)).message };
    }
    const parsed = UPDATE_ANSWER_SCHEMA.safeParse(body); if (!parsed.success) throw new HubError('LINK_FAILED', `${link.name} sent an answer Trace could not read.`);
    return parsed.data;
  }
  /**
   * Whether that computer's screen is locked; null when it cannot say (Trace there is closed, or older than this check).
   * No answer within 5 seconds is an error, not null: a slow link says nothing, so what was known stays, and Unlock types no password on it.
   */
  async screenState(id: string): Promise<LinkedScreenState> {
    const link = this.linked(id); const signal = AbortSignal.timeout(5000);
    try { const body = await (await this.request(link, 'api/screen-state', { signal })).json() as { locked?: unknown }; return { locked: typeof body.locked === 'boolean' ? body.locked : null }; }
    catch (error) { if (signal.aborted) throw new HubError('LINK_SLOW', `${link.name} did not answer in time.`); if (error instanceof HubError && error.code === 'LINK_REVOKED') throw error; return { locked: null }; }
  }
  /**
   * Text newly copied on that computer while its screen is open here through macOS Screen Sharing, which sends it only to
   * Apple's own viewer; null when nothing new was copied, or it cannot say (Trace there is older than this, or closed).
   */
  async screenClipboard(id: string): Promise<string | null> {
    const link = this.linked(id);
    try { const body = await (await this.request(link, 'api/screen-clipboard', { signal: AbortSignal.timeout(5000) })).json() as { text?: unknown }; return typeof body.text === 'string' && body.text ? body.text.slice(0, SCREEN_CLIPBOARD_LIMIT) : null; }
    catch (error) { if (error instanceof HubError && error.code === 'LINK_REVOKED') throw error; return null; }
  }
  /** A channel's whole conversation there, from its CLI's transcript. */
  async transcript(id: string, sessionId: string): Promise<ChannelTranscript> {
    const link = this.linked(id);
    try { return ((await (await this.request(link, `api/transcript?sessionId=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(20000) })).json()) as { transcript?: ChannelTranscript }).transcript ?? null; }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to read its conversations from here.`); throw error; }
  }
  /**
   * That computer's CLI conversations (its phones' History, GET /api/history, from 1.16), checked here: at most 100, each
   * key as its resume takes it, titles cut to 300 characters. A conversation stays on the computer whose CLI keeps it.
   */
  async history(id: string): Promise<RemoteHistoryItem[]> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, 'api/history', { signal: AbortSignal.timeout(20000) })).json(); }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to see its conversations from here.`); throw error; }
    const listed = HISTORY_SCHEMA.safeParse(body);
    if (!listed.success) throw new HubError('LINK_FAILED', `${link.name} sent a conversation list Trace could not read.`);
    return listed.data;
  }
  /**
   * Each bot's chat that runs on that computer now (its GET /api/bot-chats, which answers a linked computer as a phone
   * and names each chat's bot and team): one small read, never its whole list of bots with their pictures. Checked here
   * and cut to what the tab says. A chat that is still a channel there is left out: it is among its channels already.
   * `bots`: how many of its bots can chat. To read only.
   */
  async botChats(id: string): Promise<LinkedBots> {
    const link = this.linked(id); let chats: unknown;
    try { chats = await (await this.request(link, 'api/bot-chats', { signal: AbortSignal.timeout(20000) })).json(); }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to see its bots’ chats from here.`); throw error; }
    const listed = BOT_CHATS_SCHEMA.safeParse(chats);
    if (!listed.success) throw new HubError('LINK_FAILED', `${link.name} sent a list of bots’ chats Trace could not read.`);
    // A Trace there that does not name each chat's bot (before this) cannot be said: nothing is, rather than chats with no names.
    const named = listed.data.filter((chat) => chat.name);
    return { bots: named.length, running: named.flatMap((chat): LinkedBotChat[] => !chat.running || chat.workspace ? [] : [{ botId: chat.botId, name: chat.name!, ...(chat.team ? { team: chat.team } : {}), busy: chat.busy, waiting: chat.waiting }]) };
  }
  /** The bots there with lessons or skills to look at, or something only the person can put right (its GET /api/bot-asks), for Needs you here. A Trace there that cannot say has none. To read only. */
  async botAsks(id: string): Promise<RemoteBotAsk[]> {
    const link = this.linked(id); let asks: unknown;
    try { asks = await (await this.request(link, 'api/bot-asks', { signal: AbortSignal.timeout(20000) })).json(); }
    catch (error) { if (isOldTrace(error)) return []; throw error; }
    const listed = BOT_ASKS_SCHEMA.safeParse(asks);
    if (!listed.success) throw new HubError('LINK_FAILED', `${link.name} sent a list of bots Trace could not read.`);
    return listed.data;
  }
  /**
   * Its bots by team (its GET /api/bots, which a linked computer reads as a phone does), checked and cut to what the tab
   * shows. Read when the person asks, never in the background: that route carries every bot's picture. A Trace there from
   * before bots had teams sends none, and is said to need updating, since a room is asked for by a team's key.
   */
  async botTeams(id: string): Promise<LinkedBotTeams> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, 'api/bots', { signal: AbortSignal.timeout(20000) })).json(); }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to see its bots from here.`); throw error; }
    const listed = LINK_BOTS_SCHEMA.safeParse(body); if (!listed.success) throw new HubError('LINK_FAILED', `${link.name} sent a list of bots Trace could not read.`);
    if (!listed.data.teams) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to see its bot teams from here.`);
    return { pausedAll: listed.data.pausedAll, teams: listed.data.teams.map((team) => ({ ...team, bots: listed.data.bots.filter((bot) => bot.teamKey === team.key).map(({ teamKey: _team, doing, needs, teamPaused, chat, learned, waiting, problem, ...bot }) => ({ ...bot, ...(doing ? { doing } : {}), ...(needs ? { needs } : {}), ...(teamPaused ? { teamPaused } : {}), ...(chat === false ? { chat } : {}), ...(learned ? { learned } : {}), ...(waiting ? { waiting } : {}), ...(problem ? { problem } : {}) })) })) };
  }
  /**
   * A team's room there (its GET /api/bot-room, POST /api/bot-room-send and -stop): read, written to or a bot's work
   * stopped, the team by the key its /api/bots gave. This computer's link key may start and stop agents there, so it
   * is not refused for that; the computer there decides all the same. A Trace there before team rooms reached phones answers 404.
   */
  async botRoom(id: string, request: RemoteRoomRequest): Promise<RemoteRoom> {
    const link = this.linked(id); let body: unknown;
    try {
      const reply = request.action === 'read' ? await this.request(link, `api/bot-room?team=${encodeURIComponent(request.team)}`, { signal: AbortSignal.timeout(20000) })
        : await this.request(link, request.action === 'send' ? 'api/bot-room-send' : 'api/bot-room-stop', { method: 'POST', body: JSON.stringify(request.action === 'send' ? { team: request.team, text: request.text } : { team: request.team, botId: request.botId, ...(request.work ? { work: request.work } : {}) }), signal: AbortSignal.timeout(60000) });
      body = await reply.json();
    } catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to use its team rooms from here.`); throw error; }
    const room = ROOM_SCHEMA.safeParse(body); if (!room.success) throw new HubError('LINK_FAILED', `${link.name} sent a team room Trace could not read.`);
    return { ...room.data, messages: room.data.messages.flatMap((message) => { const read = ROOM_MESSAGE_SCHEMA.safeParse(message); return read.success ? [read.data] : []; }) };
  }
  /**
   * One read or change of what its phones' screens use (usage, tasks, memory, settings, a bot's chat), its answer checked
   * with `schema`. A Trace there without the route (404) is asked to update, in `old`'s words ("see its usage from here");
   * a refusal it words itself is passed on as it is, and an answer that does not fit is not drawn.
   */
  private async checked<T>(id: string, path: string, init: RequestInit, schema: z.ZodType<T>, what: { old: string; unreadable: string; old403?: true; limit?: number }): Promise<T> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, path, { signal: AbortSignal.timeout(20000), ...init }, what.limit)).json(); }
    catch (error) { if (isOldTrace(error) || what.old403 && error instanceof LinkFailed && error.status === 403) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to ${what.old}.`); throw error; }
    const parsed = schema.safeParse(body); if (!parsed.success) throw new HubError('LINK_FAILED', `${link.name} sent ${what.unreadable} Trace could not read.`);
    return parsed.data;
  }
  /** Its usage today, plan limits and budget (GET /api/usage), as its phones' Usage shows them. */
  usage(id: string): Promise<RemoteUsage> { return this.checked(id, 'api/usage', {}, USAGE_SCHEMA, { old: 'see its usage from here', unreadable: 'a usage reading' }) as Promise<RemoteUsage>; }
  /** Its tasks board (GET /api/tasks). */
  async tasks(id: string): Promise<RemoteTask[]> {
    // One card at a time, as channels are: a card a newer Trace words differently is left out, not the whole board.
    const cards = await this.checked(id, 'api/tasks', {}, z.array(z.unknown()).max(500), { old: 'see its tasks from here', unreadable: 'a task list' });
    return cards.flatMap((card) => { const read = TASK_SCHEMA.safeParse(card); return read.success ? [read.data as RemoteTask] : []; });
  }
  /** Moves a card to a column (POST /api/task-status); the other computer decides what it takes and words a refusal itself. */
  async moveTask(id: string, taskId: string, status: RemoteTaskStatus) {
    await this.checked(id, 'api/task-status', { method: 'POST', body: JSON.stringify({ id: taskId, status }) }, z.unknown(), { old: 'move its tasks from here', unreadable: 'an answer' });
  }
  /** Its projects' newest handoff notes (GET /api/memory). */
  memory(id: string): Promise<RemoteMemory[]> { return this.checked(id, 'api/memory', {}, MEMORY_SCHEMA, { old: 'read its memory from here', unreadable: 'its memory' }) as Promise<RemoteMemory[]>; }
  /** Its key for the encrypted notes on Google Drive (POST /api/memory-key), by the id Drive names, once the person there says yes: it waits a little longer than that question stands. The caller checks that it is that key. */
  async memoryKey(id: string, key: string, signal?: AbortSignal): Promise<Buffer> {
    const wait = AbortSignal.timeout(ASK_MS + 15_000);
    const answer = await this.checked(id, 'api/memory-key', { method: 'POST', body: JSON.stringify({ id: key }), signal: signal ? AbortSignal.any([signal, wait]) : wait }, z.object({ key: z.base64().max(64) }), { old: 'get the key from it', unreadable: 'an answer' });
    return Buffer.from(answer.key, 'base64');
  }
  /** Leaves a handoff for that computer's agents (POST /api/memory), in a project it lists. */
  async handoff(id: string, project: string, title: string, content: string) {
    await this.checked(id, 'api/memory', { method: 'POST', body: JSON.stringify({ project, title, content }) }, z.unknown(), { old: 'leave handoffs there from here', unreadable: 'an answer' });
  }
  /** A bot action there (POST /api/bot-action): its own words come back when it refuses (a lesson no longer waiting, a paused team); `said` is how it words a pause. */
  async botAction(id: string, request: RemoteBotAction): Promise<{ said?: string }> {
    const answer = await this.checked(id, 'api/bot-action', { method: 'POST', body: JSON.stringify(request), signal: AbortSignal.timeout(60000) }, z.object({ said: cut(400).optional().catch(undefined) }), { old: 'change its bots from here', unreadable: 'an answer' });
    return answer.said ? { said: answer.said } : {};
  }
  /** A bot's skills there with their text, and those its runs offer (GET /api/bot-settings): the bot by its id there. A Trace there that sends names only is asked to update. */
  async botSkills(id: string, botId: string): Promise<LinkedBotSkills> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, `api/bot-settings?botId=${encodeURIComponent(botId)}`, { signal: AbortSignal.timeout(20000) })).json(); }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to read its bots’ skills from here.`); throw error; }
    if (Array.isArray((body as { skills?: unknown } | null)?.skills) && (body as { skills: unknown[] }).skills.some((skill) => typeof skill === 'string')) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to read its bots’ skills from here.`);
    const read = BOT_SKILLS_SCHEMA.safeParse(body); if (!read.success) throw new HubError('LINK_FAILED', `${link.name} sent a bot’s settings Trace could not read.`);
    return { id: read.data.id, name: read.data.name, skills: read.data.skills, offered: read.data.offered ?? [] };
  }
  /** Adds, edits or removes a skill there (POST /api/bot-manage); that computer checks the text and the limit again and words a refusal itself. A Trace there before 1.86.0 does not know these (400): asked to update. */
  async botManage(id: string, request: RemoteSkillManage): Promise<RemoteBotManaged> {
    const link = this.linked(id);
    try { await this.checked(id, 'api/bot-manage', { method: 'POST', body: JSON.stringify(request), signal: AbortSignal.timeout(60000) }, z.unknown(), { old: 'change its bots’ skills from here', unreadable: 'an answer' }); }
    catch (error) { if (error instanceof LinkFailed && error.status === 400) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to change its bots’ skills from here.`); throw error; }
    return { ok: true };
  }
  /**
   * A bot's chat there, found by its bot (GET /api/bot-chats), for its tab to open: its events are kept from now on (a bot's
   * chat is no channel there), and a stopped one comes with its saved conversation (GET /api/transcript), that thread being
   * how it continues. None found says so. Read when the person opens it.
   */
  async botChatOpen(id: string, botId: string, withSaved = true): Promise<LinkedBotChatOpen> {
    const chats = await this.checked(id, 'api/bot-chats', {}, BOT_CHAT_FULL_SCHEMA, { old: 'open its bots’ chats from here', unreadable: 'a list of bots’ chats' });
    const chat = chats.find((item) => item.botId === botId); if (!chat) throw new HubError('LINK_FAILED', `${this.linked(id).name} has no chat for that bot now.`);
    const connection = this.connections.get(id);
    if (connection) { connection.botSessions.delete(chat.sessionId); connection.botSessions.add(chat.sessionId); for (const old of [...connection.botSessions].slice(0, -BOT_SESSIONS)) connection.botSessions.delete(old); }
    // A running chat whose recent events were not kept (it started before this link connected) is read from its transcript too.
    const saved = !withSaved || chat.workspace || chat.running && connection?.chats.take(chat.sessionId).events.length ? null : await this.transcript(id, chat.sessionId).catch((error) => { if (error instanceof HubError && error.code === 'LINK_REVOKED') throw error; return null; });
    return { sessionId: chat.sessionId, runId: chat.runId, engine: chat.engine, running: chat.running, workspace: chat.workspace, ...(chat.agentName ? { agentName: chat.agentName } : {}), saved };
  }
  /** The person's message for a bot's chat that is not running (POST /api/bot-chat): the computer starts it and sends it, or holds it for a free chat (`queued`). */
  async botChatSay(id: string, botId: string, text: string, images: ChatImage[] = []): Promise<{ queued?: true }> {
    const answer = await this.checked(id, 'api/bot-chat', { method: 'POST', body: JSON.stringify({ botId, text, images }), signal: AbortSignal.timeout(120000) }, z.object({ queued: z.literal(true).optional().catch(undefined) }), { old: 'write to its bots’ chats from here', unreadable: 'an answer' });
    return answer.queued ? { queued: true } : {};
  }
  /** A picture of the app a channel there serves (GET /api/preview, from 1.39.0); a channel with no app running says why in that computer's words. */
  preview(id: string, sessionId: string): Promise<LinkedPreview> {
    return this.checked(id, `api/preview?sessionId=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(60000) }, PREVIEW_SCHEMA, { old: 'see its apps from here', unreadable: 'a picture', limit: PREVIEW_BODY_LIMIT });
  }
  /**
   * Its everyday settings (GET and POST /api/settings, shared/phone-settings.ts: ten switches and budgets, nothing that
   * takes a path, a program or a secret). A Trace before they were open to a linked computer refuses it (403), said as needing an update.
   */
  prefs(id: string): Promise<PhoneSettings> { return this.checked(id, 'api/settings', {}, PREFS_SCHEMA, { old: 'change its settings from here', unreadable: 'its settings', old403: true }); }
  changePrefs(id: string, change: PhoneSettingsChange): Promise<PhoneSettings> { return this.checked(id, 'api/settings', { method: 'POST', body: JSON.stringify(change) }, PREFS_SCHEMA, { old: 'change its settings from here', unreadable: 'its settings', old403: true }); }
  /** Resumes one of its conversations there, as a new channel in its own workspace (its window adds it, as its phones' Resume does). */
  async resumeHistory(id: string, key: string) {
    const link = this.linked(id);
    try { await this.request(link, 'api/history-resume', { method: 'POST', body: JSON.stringify({ key }), signal: AbortSignal.timeout(30000) }); }
    catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to resume its conversations from here.`); throw error; }
  }
  /**
   * Starts Trace there when it is closed, through its start service (Let my other computers start Trace here: Windows'
   * screen service, a Mac's LaunchAgent), which runs from sign-in: https://<name>.ts.net/api/screen/open-trace, with this
   * computer's link key. It starts in the tray there and the link connects by itself. Each answer that is not a start
   * says what to do instead.
   */
  async openTrace(id: string) {
    const link = this.linked(id); let response: Response;
    try { response = await this.fetcher(new URL('api/screen/open-trace', link.url), { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${link.token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000) }); }
    catch { throw new HubError('LINK_UNREACHABLE', `${link.name} could not be reached. Check that it is on and connected to Tailscale.`); }
    if (response.ok) return;
    const said = (await response.json().catch(() => ({})) as { error?: unknown }).error;
    if (response.status === 401) throw new HubError('LINK_REVOKED', `${link.name} no longer accepts this computer. Link it again in Settings → Other computers.`);
    // Nothing answers at that address: no start service (a Trace there from 1.63.1 or before, or the setting off), or the computer sleeps.
    if (response.status === 502 || response.status === 503 || response.status === 504) throw new HubError('OPEN_UNAVAILABLE', `Nothing on ${link.name} could start Trace. Open Trace there once and check Settings → Other computers → Let my other computers start Trace here; from then on it can be started from here. If it is asleep or off, wake it first.`);
    if (response.status === 404) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to open it from here.`);
    throw new HubError('OPEN_REFUSED', typeof said === 'string' && said ? said.slice(0, 300) : `${link.name} did not open Trace.`);
  }
  /** A chat request (send, answer, interrupt, Round Table) for a chat channel there. A Trace there before chat routes answers 404. */
  async chat(id: string, request: ChatRequest): Promise<{ path: string } | null> {
    const link = this.linked(id);
    try {
      const answer = await this.request(link, 'api/chat', { method: 'POST', body: JSON.stringify(request), signal: AbortSignal.timeout(120000) }); if (request.action !== 'attach') return null;
      const kept = z.object({ path: z.string().min(1).max(4000) }).safeParse(await answer.json()); if (!kept.success) throw new HubError('LINK_FAILED', `${link.name} did not say where it kept the file.`); return { path: kept.data.path };
    } catch (error) { if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to use its chat channels from here.`); throw error; }
  }
  /** A chat channel's recent events there, as this computer received them over the link. */
  chatHistory(id: string, sessionId: string): ChatReplay { this.linked(id); return this.connections.get(id)?.chats.take(sessionId) ?? { sessionId, runId: null, events: [] }; }
  /** A channel's settings there, as its phones that may start and stop agents read them. A Trace before 1.27 there answers 404. */
  async settings(id: string, sessionId: string): Promise<RemoteChannelSettings> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, `api/channel-settings?sessionId=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(30000) })).json(); }
    catch (error) { throw this.settingsOld(link, error); }
    return this.checkedSettings(link, body);
  }
  /** The models a new chat there can start with (its GET /api/start-models, from 1.127.0). */
  async startModels(id: string, engine: 'claude' | 'codex' | 'gemini', directory?: string): Promise<RemoteStartModels> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, `api/start-models?${new URLSearchParams({ engine, ...(directory ? { directory } : {}) })}`, { signal: AbortSignal.timeout(30000) })).json(); }
    catch (error) { throw isOldTrace(error) ? new HubError('LINK_OLD', `Update Trace on ${link.name} to choose the model before a chat starts there.`) : error; }
    const read = START_MODELS.safeParse(body); if (!read.success) throw new HubError('LINK_FAILED', `${link.name} sent a list of models Trace could not read.`);
    return read.data;
  }
  /** Changes them there; its window applies the change as its own tile's settings would (and as for its phones). */
  async changeSettings(id: string, change: RemoteChannelChange): Promise<RemoteChannelSettings> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, 'api/channel-settings', { method: 'POST', body: JSON.stringify(change), signal: AbortSignal.timeout(30000) })).json(); }
    catch (error) { throw this.settingsOld(link, error); }
    return this.checkedSettings(link, body);
  }
  private settingsOld(link: Link, error: unknown) { return isOldTrace(error) ? new HubError('LINK_OLD', `Update Trace on ${link.name} to change its channel settings from here.`) : error; }
  private checkedSettings(link: Link, body: unknown): RemoteChannelSettings {
    const read = SETTINGS_SCHEMA.safeParse(body); if (!read.success) throw new HubError('LINK_FAILED', `${link.name} sent channel settings Trace could not read.`);
    return read.data;
  }
  /**
   * The person looked at that computer's channel here (its tile on the computer's tab, or a phone of this computer): its
   * Done clears there and on every device. A Trace there without seen state answers 404, which changes nothing.
   */
  async seen(id: string, sessionId: string) {
    try { await this.request(this.linked(id), 'api/seen', { method: 'POST', body: JSON.stringify({ sessionId }), signal: AbortSignal.timeout(15000) }); }
    catch (error) { if (!(isOldTrace(error))) throw error; }
  }
  async control(id: string, sessionId: string, control: ChannelControl) { await this.request(this.linked(id), 'api/control', { method: 'POST', body: JSON.stringify({ sessionId, control }), signal: AbortSignal.timeout(60000) }); }
  /** A phone key from a linked computer for one of this computer's phones, so the phone can reach it directly. */
  async phoneKey(id: string, name: string, relayKey: string) {
    const link = this.linked(id);
    const body = await (await this.request(link, 'api/phone-key', { method: 'POST', body: JSON.stringify({ name, relayKey }), signal: AbortSignal.timeout(15000) })).json() as { token?: string; url?: string | null };
    const url = linkableAddress(body.url ?? link.url);
    if (!body.token || !url) throw new HubError('LINK_PHONE_KEY', `${link.name} did not give a key.`);
    return { id, name: link.name, url, token: body.token };
  }
  /** One of this computer's phones was removed: every linked computer forgets the key it gave that phone through this one. */
  async revokePhone(relayKey: string) {
    // In parallel. One that is off is told when its link next connects (`owed`); a Trace without this request keeps the key until unlinked there.
    await Promise.allSettled(this.links().map((link) => { this.owed(link.id, { add: relayKey }); return this.sendRevocations(link); }));
  }
  /** A phone of this computer shows a linked computer's channel at its size, or (null) leaves it. */
  async size(sessionId: string, runId: string, size: { cols: number; rows: number } | null, force?: boolean): Promise<{ held?: boolean } | void> {
    const connection = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === sessionId));
    if (!connection) throw new HubError('LINK_CHANNEL', 'That channel’s computer is not connected.');
    // The other computer sees the phone and this window as one device: a phone leaving puts back the tile's size, if shown.
    const fit = size ? null : connection.fits.get(sessionId);
    const response = await this.request(connection.link, 'api/size', size || fit ? { method: 'POST', body: JSON.stringify({ sessionId, ...(fit ?? { runId, ...size }), ...(force && size ? { force } : {}) }) } : { method: 'DELETE', body: JSON.stringify({ sessionId }) });
    // A Trace before `held` answers without it: the phone then takes the size as held, as it always did.
    const held = (await response.json().catch(() => ({})) as { held?: unknown }).held; return typeof held === 'boolean' ? { held } : {};
  }
  /**
   * A tile in this computer's window showing a linked computer's channel asks for that CLI at the tile's size, or
   * (null) gives it back. The other computer applies it while nobody uses it there, as it does a phone's.
   */
  async fit(id: string, sessionId: string, runId: string, size: { cols: number; rows: number } | null) {
    const connection = this.connections.get(id); if (!connection) return;
    if (size) connection.fits.set(sessionId, { runId, ...size }); else if (!connection.fits.delete(sessionId)) return;
    if (!connection.connected) return;
    // A Trace before 1.11.8 there takes it as a phone's size; any refusal leaves the tile at that computer's size.
    await this.request(connection.link, 'api/size', size ? { method: 'POST', body: JSON.stringify({ sessionId, runId, ...size }) } : { method: 'DELETE', body: JSON.stringify({ sessionId }) }).catch(() => {});
  }
  /** The desktop opened a linked computer's tab: send it every channel's screen as it is now. */
  watch(id: string) {
    this.watching.add(id); this.watchActive();
    const connection = this.connections.get(id); if (!connection) return;
    for (const [sessionId, mirror] of connection.mirrors) mirror.snapshot((screen) => this.emit({ type: 'replay', id, sessionId, runId: mirror.runId, ...screen }));
    for (const sessionId of connection.chats.sessionIds()) this.chatEvents({ type: 'chat-replay', id, replay: connection.chats.take(sessionId) });
  }

  /** The desktop left a linked computer's tab. */
  unwatch(id: string) { this.watching.delete(id); if (!this.watching.size) this.stopActive(); }
  /** The desktop window reloaded, crashed or closed: none of its tabs is open any more, so nothing is reported in use for them. */
  unwatchAll() { this.watching.clear(); this.stopActive(); }
  /**
   * While a linked computer's tab is open and the person is using this computer, tells that computer every 2 s
   * (`/api/active`), so it gives its channels its own size back from a phone, as it does when used directly.
   * A computer on Trace before 1.11.5 answers 404, which is ignored.
   */
  private watchActive() {
    if (this.activeTimer || !this.idleSeconds) return;
    this.activeTimer = setInterval(() => this.reportActive(), 2000); this.activeTimer.unref?.();
  }
  private stopActive() { if (this.activeTimer) clearInterval(this.activeTimer); this.activeTimer = null; }
  reportActive() {
    if (!this.idleSeconds || this.idleSeconds() >= 3) return;
    for (const id of this.watching) { const connection = this.connections.get(id); if (connection?.connected) void this.request(connection.link, 'api/active', { method: 'POST', body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => {}); }
  }

  // RemoteRelay: this computer's phones see linked computers' channels.
  channels(): RemoteChannel[] { return [...this.connections.values()].filter((connection) => connection.connected).flatMap((connection) => this.tagged(connection).map(({ preview: _preview, directory: _directory, ...channel }) => channel)); }
  snapshot(sessionId: string, callback: (screen: { runId: string; cols: number; rows: number; data: string }) => void) {
    for (const connection of this.connections.values()) {
      const mirror = connection.mirrors.get(sessionId); if (mirror) { mirror.snapshot((screen) => callback({ runId: mirror.runId, ...screen })); return true; }
    }
    return false;
  }
  /** A chat channel's context size and last reply there (/api/run-context, from 1.86); null from a Trace before it has the route, or with no reading. */
  async runContext(id: string, sessionId: string): Promise<RunContext> {
    const link = this.linked(id);
    try { const { context } = await (await this.request(link, `api/run-context?sessionId=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(10000) })).json() as { context?: RunContext }; return context && Number.isFinite(context.used) && typeof context.lastReply === 'string' && context.lastReply.length <= 40 && Number.isFinite(Date.parse(context.lastReply)) ? { used: context.used, lastReply: context.lastReply } : null; }
    catch (error) { if (isOldTrace(error)) return null; throw error; }
  }
  /** For a phone of this computer: the context size of a chat on whichever linked computer runs it. */
  async relayRunContext(sessionId: string) {
    const connection = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === sessionId));
    if (!connection) throw new HubError('LINK_CHANNEL', 'That channel’s computer is not connected.');
    return this.runContext(connection.link.id, sessionId);
  }
  /** For a phone of this computer: the conversation of a channel on whichever linked computer runs it. */
  async relayTranscript(sessionId: string) {
    const connection = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === sessionId));
    if (!connection) throw new HubError('LINK_CHANNEL', 'That channel’s computer is not connected.');
    return this.transcript(connection.link.id, sessionId);
  }
  async relayChat(request: ChatRequest) {
    const connection = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === request.sessionId || channel.side?.id === request.sessionId));
    if (!connection) throw new HubError('LINK_CHANNEL', 'That channel’s computer is not connected.');
    return this.chat(connection.link.id, request);
  }
  async relaySeen(sessionId: string) {
    const connection = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === sessionId));
    if (!connection) throw new HubError('LINK_CHANNEL', 'That channel’s computer is not connected.');
    await this.seen(connection.link.id, sessionId);
  }
  /** For a phone of this computer that may start and stop agents: a channel on whichever linked computer runs it, changed there as its tab here changes it. */
  manage(sessionId: string): ManagedChannel | null {
    const id = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === sessionId))?.link.id; if (!id) return null;
    return { control: (control) => this.control(id, sessionId, control), settings: () => this.settings(id, sessionId), change: (change) => this.changeSettings(id, change), projects: () => this.projects(id),
      duplicate: (engine, chat, agent) => this.add(id, engine, chat, agent, undefined, sessionId), undo: (request) => this.undo(id, request), aside: (open) => this.aside(id, sessionId, open), tables: () => this.tables(id, sessionId), openTable: (open) => this.openTable(id, open) };
  }
  /** Opens or closes a side question on a chat there. */
  async aside(id: string, sessionId: string, open: boolean) {
    const link = this.linked(id);
    try { await this.request(link, 'api/aside', { method: 'POST', body: JSON.stringify({ sessionId, open }), signal: AbortSignal.timeout(60000) }); }
    catch (error) { throw isOldTrace(error) ? new HubError('LINK_OLD', `Update Trace on ${link.name} to ask a side question there from here.`) : error; }
  }
  /** The Round Tables that computer has, for a chat there (its GET /api/tables, from 1.113.0). */
  async tables(id: string, sessionId: string): Promise<RemoteTables> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, `api/tables?sessionId=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(30000) })).json(); }
    catch (error) { throw isOldTrace(error) ? new HubError('LINK_OLD', `Update Trace on ${link.name} to choose a Round Table's agents from here.`) : error; }
    const read = remoteTablesSchema.safeParse(body); if (!read.success) throw new HubError('LINK_FAILED', `${link.name} sent an answer Trace could not read.`);
    return read.data;
  }
  /** Opens one there, as chosen here; that computer checks it and starts its agents. */
  async openTable(id: string, open: RemoteTableOpen) {
    const link = this.linked(id);
    try { await this.request(link, 'api/table-open', { method: 'POST', body: JSON.stringify(open), signal: AbortSignal.timeout(60000) }); }
    catch (error) { throw isOldTrace(error) ? new HubError('LINK_OLD', `Update Trace on ${link.name} to choose a Round Table's agents from here.`) : error; }
  }
  /** Undo last turn of a channel there (its POST /api/undo, from 1.110.0): its answer is checked for what was asked, and its UNDO_STALE is passed on, so the question is asked again. */
  async undo(id: string, request: UndoRequest): Promise<UndoAnswer> {
    const link = this.linked(id); let body: unknown;
    try { body = await (await this.request(link, 'api/undo', { method: 'POST', body: JSON.stringify(request), signal: AbortSignal.timeout(60000) })).json(); }
    catch (error) {
      if (isOldTrace(error)) throw new HubError('LINK_OLD', `Update Trace on ${link.name} to undo a turn there from here.`);
      if (error instanceof LinkFailed && error.reason === 'UNDO_STALE') throw new HubError('UNDO_STALE', error.message); throw error;
    }
    const read = (request.action === 'undo-status' ? UNDO_STATUS : request.action === 'undo-preview' ? UNDO_PREVIEW : UNDO_RESULT).safeParse(body);
    if (!read.success) throw new HubError('LINK_FAILED', `${link.name} sent an answer Trace could not read.`);
    return read.data;
  }
  relayChatReplay(sessionId: string): ChatReplay | null {
    const connection = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === sessionId || channel.side?.id === sessionId));
    return connection ? connection.chats.take(sessionId) : null;
  }
  async write(sessionId: string, runId: string, data: string) {
    const connection = [...this.connections.values()].find((item) => item.channels.some((channel) => channel.sessionId === sessionId));
    if (!connection) throw new HubError('LINK_CHANNEL', 'That channel’s computer is not connected.');
    await this.input(connection.link.id, sessionId, runId, data, AbortSignal.timeout(INPUT_TIMEOUT));
  }

  private tagged(connection: Connection) { return connection.channels.map((channel) => ({ ...channel, computer: { id: connection.link.id, name: connection.link.name } })); }
  private linked(id: string) { const link = this.links().find((item) => item.id === id); if (!link) throw new HubError('LINK_UNKNOWN', 'That computer is not linked.'); return link; }
  /** `limit`: the most the answer may weigh (BODY_LIMIT unless a kind needs more); null for the event stream, which is read as it comes and cut by STREAM_EVENT_LIMIT. */
  private async request(link: Link, path: string, init: RequestInit = {}, limit: number | null = BODY_LIMIT) {
    let response: Response;
    try { response = await this.fetcher(new URL(path, link.url), { ...init, headers: { ...init.headers, Authorization: `Bearer ${link.token}`, 'Content-Type': 'application/json' } }); }
    catch (error) { if ((error as Error).name === 'AbortError') throw error; throw new HubError('LINK_UNREACHABLE', `${link.name} could not be reached.`); }
    if (response.status === 401) throw new HubError('LINK_REVOKED', `${link.name} no longer accepts this computer. Link it again in Settings → Other computers.`);
    if (!response.ok) { const said = await cappedBody(response, ERROR_LIMIT, link.name).then((body) => body.json(), () => ({})).catch(() => ({})) as { error?: string; code?: unknown }; throw new LinkFailed(said.error ?? `${link.name} did not accept the request (${response.status}).`, response.status, typeof said.code === 'string' ? said.code : undefined); }
    return limit === null ? response : cappedBody(response, limit, link.name);
  }
  /** Coalesces status updates for the desktop window. */
  private notify() {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => { this.notifyTimer = null; this.emit({ type: 'computers', computers: this.status() }); }, 100);
  }

  private connect(link: Link) {
    const connection: Connection = { link, controller: null, stopped: false, connected: false, error: null, channels: [], mirrors: new Map(), fits: new Map(), chats: new ChatReplayBuffer(), botSessions: new Set() };
    this.connections.set(link.id, connection);
    void (async () => {
      // A computer that keeps sending too much in one piece is retried with the usual backoff, not every 2 s.
      let delay = 2000; let oversized = false; let connectedAt = 0;
      while (!connection.stopped) {
        connection.controller = new AbortController();
        try {
          const response = await this.request(link, 'api/stream?all=1', { signal: connection.controller.signal }, null);
          connection.connected = true; connection.error = null; connection.old = false; connectedAt = Date.now(); this.notify();
          void this.sendRevocations(link);
          // The other computer gave the tiles' sizes back when the last stream closed: ask for them again.
          for (const [sessionId, fit] of connection.fits) void this.request(link, 'api/size', { method: 'POST', body: JSON.stringify({ sessionId, ...fit }) }).catch(() => {});
          const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = '';
          // The other computer sends a ping at least every 25 seconds (10 from 1.35.1). Silence for SILENCE_MS means it slept
          // or the network dropped without a reset: reconnect, rather than show its channels as live while typing fails.
          const controller = connection.controller; let silence: ReturnType<typeof setTimeout> | undefined;
          for (;;) {
            silence = setTimeout(() => controller.abort(), SILENCE_MS); let next: ReadableStreamReadResult<Uint8Array>;
            try { next = await reader.read(); } finally { clearTimeout(silence); }
            const { value, done } = next; if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let end; while ((end = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
              // Split on newlines only: a regular expression's line ends also include U+2028/U+2029, which JSON leaves unescaped in a CLI's output.
              const lines = block.split(/\r?\n/); const type = lines.find((line) => line.startsWith('event: '))?.slice(7); const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
              if (type && data) try { this.event(connection, type, JSON.parse(data)); } catch { /* One bad event is skipped. */ }
            }
            if (buffer.length > STREAM_EVENT_LIMIT) { controller.abort(); throw new HubError('LINK_TOO_LARGE', `${link.name} sent more in one piece than Trace takes, so the connection was dropped.`); }
          }
          if (!connection.stopped) connection.error = `${link.name} closed the connection.`;
        } catch (error) {
          if (connection.stopped) return;
          connection.error = connectionError(error, link.name); connection.old = isOldTrace(error); oversized = error instanceof HubError && error.code === 'LINK_TOO_LARGE';
          // A removed key will not start working again by itself.
          if (error instanceof HubError && error.code === 'LINK_REVOKED') { this.forget(connection); return; }
        }
        this.drop(connection); this.notify(); this.sink.changed();
        // The delay starts again only after a connection that held for a minute; one that keeps dropping backs off, and so
        // does a computer that sends too much in one piece. Waking (the computer resumed) tries again at once.
        if (connectedAt && Date.now() - connectedAt >= STABLE_MS && !oversized) delay = 2000; connectedAt = 0; oversized = false;
        if (connection.woken) { connection.woken = false; delay = 2000; continue; }
        await new Promise<void>((resolve) => { const timer = setTimeout(resolve, delay); connection.wake = () => { clearTimeout(timer); resolve(); }; });
        if (connection.woken) { connection.woken = false; delay = 2000; } else delay = Math.min(delay * 2, RETRY_MAX);
      }
    })();
  }
  /** Clears what this computer showed of a computer that went away; its channels come back with the connection. */
  private drop(connection: Connection) {
    connection.connected = false; connection.channels = [];
    for (const mirror of connection.mirrors.values()) mirror.dispose(); connection.mirrors.clear(); connection.chats.clear();
  }
  /**
   * The other computer removed this one's key. The dead link is dropped, so the row offers a code box instead of a link
   * that fails on every start, and the computer is not linked again automatically: the removal there was on purpose.
   */
  private forget(connection: Connection) {
    const { link } = connection; this.disconnect(connection); this.connections.delete(link.id);
    // A list that cannot be saved now keeps the dead key: the next start finds it removed again.
    try { save(this.root, FILE, this.current().filter((item) => item.id !== link.id)); } catch { /* Kept for now. */ }
    this.owed(link.id, { all: true });
    this.removed.set(link.id, { name: link.name, url: link.url });
    this.notify(); this.sink.changed();
  }
  /**
   * This computer woke from sleep (1.35.1): every link may be dead without knowing it, so each drops its stream and
   * connects again at once, instead of showing stale channels until its silence timer or retry delay runs out.
   */
  resumed() { for (const connection of this.connections.values()) { if (connection.stopped) continue; connection.woken = true; connection.controller?.abort(); connection.wake?.(); } }
  private disconnect(connection: Connection) { connection.stopped = true; connection.controller?.abort(); connection.wake?.(); this.drop(connection); }

  private event(connection: Connection, type: string, data: unknown) {
    const id = connection.link.id;
    if (type === 'channels') {
      // One channel at a time: a computer on a newer Trace may list channels this one cannot show (a new engine, a new
            // field), which must not hide all of that computer's channels.
            connection.channels = z.array(z.unknown()).max(64).parse(data).flatMap((item) => { const channel = channelSchema.safeParse(item); return channel.success ? [{ ...channel.data }] : []; });
      const current = new Map(connection.channels.map((channel) => [channel.sessionId, channel.runId]));
      for (const [sessionId, mirror] of connection.mirrors) if (current.get(sessionId) !== mirror.runId) { mirror.dispose(); connection.mirrors.delete(sessionId); }
      const sides = new Set(connection.channels.flatMap((channel) => channel.side ? [channel.side.id] : []));
      for (const sessionId of connection.chats.sessionIds()) if (!current.has(sessionId) && !sides.has(sessionId) && !connection.botSessions.has(sessionId)) connection.chats.forget(sessionId);
      this.notify(); this.sink.changed(); return;
    }
    if (type === 'chat') {
      const envelope = chatEnvelopeSchema.parse(data) as ChatEnvelope; connection.chats.record(envelope);
      if (this.watching.has(id)) this.chatEvents({ type: 'chat', id, envelope });
      this.sink.chat?.(envelope); return;
    }
    if (type === 'chat-replay') {
      const replay = chatReplaySchema.parse(data); connection.chats.forget(replay.sessionId);
      for (const event of replay.events) connection.chats.record({ sessionId: replay.sessionId, runId: replay.runId, event: event as ChatEvent });
      if (this.watching.has(id)) this.chatEvents({ type: 'chat-replay', id, replay: connection.chats.take(replay.sessionId) });
      return;
    }
    const event = data as { sessionId: string; runId: string; data?: string; cols?: number; rows?: number };
    if (typeof event.sessionId !== 'string' || typeof event.runId !== 'string') return;
    if (type === 'replay' && typeof event.data === 'string' && sized(event)) {
      connection.mirrors.get(event.sessionId)?.dispose();
      const mirror = new ScreenMirror(event.runId, event.cols, event.rows); mirror.write(event.data); connection.mirrors.set(event.sessionId, mirror);
      if (this.watching.has(id)) this.emit({ type: 'replay', id, sessionId: event.sessionId, runId: event.runId, data: event.data, cols: event.cols, rows: event.rows });
    } else if (type === 'output' && typeof event.data === 'string') {
      let mirror = connection.mirrors.get(event.sessionId);
      // A run that started after this computer connected has no replay; its screen starts with its first output.
      if (mirror?.runId !== event.runId) {
        mirror?.dispose(); const channel = connection.channels.find((item) => item.sessionId === event.sessionId);
        mirror = new ScreenMirror(event.runId, channel?.cols ?? 80, channel?.rows ?? 24); connection.mirrors.set(event.sessionId, mirror);
      }
      mirror.write(event.data);
      if (this.watching.has(id)) this.emit({ type: 'output', id, sessionId: event.sessionId, runId: event.runId, data: event.data });
      this.sink.output(event.sessionId, event.runId, event.data);
    } else if (type === 'resize' && sized(event)) {
      const mirror = connection.mirrors.get(event.sessionId); if (mirror?.runId === event.runId) mirror.resize(event.cols, event.rows);
      const channel = connection.channels.find((item) => item.sessionId === event.sessionId); if (channel) { channel.cols = event.cols; channel.rows = event.rows; }
      if (this.watching.has(id)) this.emit({ type: 'resize', id, sessionId: event.sessionId, runId: event.runId, cols: event.cols, rows: event.rows });
      this.sink.resize(event.sessionId, event.runId, event.cols, event.rows);
    }
  }
}
