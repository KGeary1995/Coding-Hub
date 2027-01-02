import http from 'node:http';
import { listenLoopback, savedToken } from './loopback';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { channelLabel } from '../../../shared/bot-channel';
import type { SessionEvent } from '../../../shared/ipc';
import type { ChatEnvelope } from '../../../shared/chat';
import type { Bot } from '../../../shared/bots';
import { HubError } from './engine-adapter';
import { runTaskTool, type TaskAction, type TaskToolsHost } from './task-tools';
import { runBotTool, runTeamTool, type BotAction, type BotToolsHost } from './bot-tools';
import { heldNote, type HoldReason } from './drafts';
import { plainText } from './shown-text';

/**
 * Channel tools (1.33.0, from herdr's agent automation): an agent in one channel can list this computer's channels,
 * read another's recent replies, send it a message, and wait for its turn to end. Off unless the person turns on
 * Settings → Agents → "Let agents see and message other channels". Each agent run gets its own secret address here
 * (loopback only), which says which run is asking; Trace's channel-tools MCP server calls it for the agent. The task tools
 * (task-tools.ts) ride the same server and address behind their own setting, "Let agents read and update Tasks"; the bot
 * tools (bot-tools.ts) behind this one, and each bot's own. A bot that leads its team has two of them in its own chat,
 * to look at its teammates, behind no setting.
 */
export interface ChannelSummary { channel: number; sessionId: string; name: string; engine: string; running: boolean; waiting: string | null; folder: string | null }
export interface ChannelToolsHost {
  enabled(): boolean;
  /** This computer's channels in order, Round Table seats left out (the lead stands for its table). */
  channels(): ChannelSummary[];
  /** The session a run belongs to. */
  sessionOf(runId: string): string | null;
  /** The last `count` replies of a channel's conversation, as text. */
  replies(sessionId: string, count: number): string[];
  /** What this channel's agent may reach (`act`: write to), when that is less than all: Connector.limits. */
  limits?(sessionId: string): ((target: string, act: boolean) => boolean) | null;
  /** Which bots it may reach, when `limits` holds for it, and with `build` which may change files for it: Connector.botLimits. */
  botLimits?(sessionId: string): ((bot: Bot, build?: boolean) => boolean) | null;
  /** Types `text` into a running channel as a message, as a phone would; 'held' while the person is typing there (drafts.ts), and `dropped` is called if it never goes in. */
  send(sessionId: string, text: string, dropped?: (reason: string) => void): Promise<'sent' | 'held' | void>;
  /** Why a message just held for a channel waits (drafts.ts reason); typing when not told. */
  heldFor?(sessionId: string): HoldReason;
}
export type WaitOutcome = 'turn-ended' | 'waiting' | 'stopped' | 'timeout';
type Action = 'list' | 'read' | 'send' | 'wait' | 'tools' | TaskAction | BotAction;

/** The two bot tools a team's lead has in its own chat. */
const looksAtTeam = (action: Action): action is 'bot-list' | 'bot-read' => action === 'bot-list' || action === 'bot-read';
const listSchema = z.object({}).strict();
const readSchema = z.object({ channel: z.number().int().min(1).max(64), replies: z.number().int().min(1).max(20).default(3) }).strict();
const MAX_TEXT = 8000;
const sendSchema = z.object({ channel: z.number().int().min(1).max(64), text: z.string().trim().min(1).max(MAX_TEXT) }).strict();
const waitSchema = z.object({ channel: z.number().int().min(1).max(64), timeoutSeconds: z.number().int().min(1).max(1800).default(600) }).strict();

export class ChannelTools {
  private server: http.Server | null = null;
  private port: number | null = null;
  private runs = new Map<string, Buffer>();
  /** Waits for a channel's next turn end, approval or stop, by session. */
  private waiters = new Map<string, Set<(outcome: WaitOutcome) => void>>();
  /** What each channel waits for the person to answer, from its last approval request until it carries on. */
  private asking = new Map<string, string>();
  /** The task tools' host, set once Trace's tasks are loaded; until then (and in the smoke) they are off. */
  tasks: TaskToolsHost | null = null;
  /** The bot tools' host, set once the bots are loaded; until then they are not listed. */
  bots: BotToolsHost | null = null;
  /** `alive`: how often a wait under way sends something, before the asking server's request gives up (Node: 5 minutes without an answer, or between two parts of it). */
  constructor(private host: ChannelToolsHost, private alive = 60_000) {}
  private tasksOn() { return this.tasks?.enabled() === true; }

  /** Listens on loopback, on `port` (the one it had last time) when free, so agents still running from before reach it. */
  async start(port?: number | null) {
    const server = http.createServer((request, response) => void this.handle(request, response));
    this.port = await listenLoopback(server, port); this.server = server; server.on('error', () => {});
  }
  get listening() { return this.port; }
  /** Whether a session is the chat of a bot that leads its team now: it looks at its teammates whatever the settings (docs/bots.md, section 21.4). None does while the bots cannot be read. */
  private leads(sessionId: string | null | undefined) { try { return Boolean(sessionId && this.bots?.leads(sessionId)); } catch { return false; } }
  private botChat(sessionId: string | null) { try { return Boolean(sessionId && this.bots?.botChat(sessionId)); } catch { return false; } }
  /** The address for one run (of `sessionId`), or null while both groups of tools are off for it (a team lead's chat has its own) or it is not listening. */
  register(runId: string, sessionId?: string) {
    if (this.port === null || !this.host.enabled() && !this.tasksOn() && !this.leads(sessionId)) return null;
    const token = randomBytes(32); this.runs.set(runId, token);
    return `http://127.0.0.1:${this.port}/channels/${runId}/${token.toString('hex')}`;
  }
  unregister(runId: string) { this.runs.delete(runId); }
  /** A run's token, kept with its terminal in the background runner. */
  token(runId: string) { return this.runs.get(runId)?.toString('hex') ?? null; }
  /** A run the background runner kept while Trace was closed: its agent still calls with the token it was started with. */
  restore(runId: string, hex: unknown) { const token = savedToken(hex); if (token) this.runs.set(runId, token); }
  close() { this.runs.clear(); for (const set of this.waiters.values()) for (const done of set) done('stopped'); this.waiters.clear(); this.server?.close(); this.server = null; this.port = null; }

  /** A channel's turn ended, it asks for an approval, or it stopped: anyone waiting on it hears so. */
  onSessionEvent(event: SessionEvent) {
    if (event.type === 'answered' || event.type === 'started' || event.type === 'exit') this.asking.delete(event.sessionId);
    if (event.type === 'answered' && event.finished) this.settle(event.sessionId, 'turn-ended');
    else if (event.type === 'attention') { this.asking.set(event.sessionId, event.message); this.settle(event.sessionId, 'waiting'); }
    else if (event.type === 'exit') { this.settle(event.sessionId, 'stopped'); this.unregister(event.runId); }
  }
  onChat(envelope: ChatEnvelope) { if (envelope.event.type === 'done') this.settle(envelope.sessionId, 'turn-ended'); }
  /** The next turn end, approval request or stop of a running channel, or 'timeout' (also used by the plugin API). `still` throws, looked at each second, once the wait may not go on. */
  waitFor(sessionId: string, timeoutSeconds: number, still?: () => void) {
    return new Promise<WaitOutcome>((resolve, reject) => {
      const set = this.waiters.get(sessionId) ?? new Set(); this.waiters.set(sessionId, set);
      const over = () => { clearTimeout(timer); clearInterval(look); set.delete(done); }; const done = (value: WaitOutcome) => { over(); resolve(value); };
      const look = still && setInterval(() => { try { still(); } catch (error) { over(); reject(error as Error); } }, 1000);
      const timer = setTimeout(() => done('timeout'), timeoutSeconds * 1000); set.add(done);
    });
  }
  /** What a channel waits for the person to answer, if anything. */
  waitingOf(sessionId: string) { return this.asking.get(sessionId) ?? null; }
  private settle(sessionId: string, outcome: WaitOutcome) { const set = this.waiters.get(sessionId); if (!set) return; this.waiters.delete(sessionId); for (const done of set) done(outcome); }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse) {
    let beat: NodeJS.Timeout | undefined; let gone = false; response.on('close', () => { gone = true; clearInterval(beat); });
    const answer = (status: number, body: unknown) => { clearInterval(beat); if (response.writableEnded) return; if (!response.headersSent) response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    const match = /^\/channels\/([0-9a-f-]{36})\/([0-9a-f]{64})\/(list|read|send|wait|tools|task-list|task-add|task-update|bot-list|bot-message|bot-read|bot-wait)$/.exec(request.url ?? '');
    const token = match && this.runs.get(match[1]);
    if (request.method !== 'POST' || !match || !token || !timingSafeEqual(token, Buffer.from(match[2], 'hex'))) { request.resume(); answer(404, { error: 'Not found.' }); return; }
    let size = 0; const chunks: Buffer[] = [];
    try {
      for await (const chunk of request) { size += (chunk as Buffer).length; if (size > 64 * 1024) throw new HubError('CHANNEL_TOOLS_INPUT', 'That request is too large.'); chunks.push(chunk as Buffer); }
      const action = match[3] as Action; const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
      // Which tools the server lists: each group only while its setting is on; a bot's own chat no bot tools, but a lead's its two (`team`).
      const self = this.host.sessionOf(match[1]);
      if (action === 'tools') { answer(200, { channels: this.host.enabled(), tasks: this.tasksOn(), bots: this.host.enabled() && this.bots !== null && !this.botChat(self), team: this.leads(self) }); return; }
      // Turned off since the run started: its tools stop working at once.
      if (action.startsWith('task-')) { if (!this.tasksOn()) throw new HubError('TASK_TOOLS_OFF', 'Task tools are off. The person can turn them on in Trace: Settings → Agents → Let agents read and update Tasks.'); }
      else if (!(looksAtTeam(action) && this.leads(self))) this.on();
      // A space now and then, which JSON allows before its value. A refusal after one can no longer be a 409: the server reads `error`.
      if (action === 'wait' || action === 'bot-wait') beat = setInterval(() => { if (!response.headersSent) response.writeHead(200, { 'Content-Type': 'application/json' }); response.write(' '); }, this.alive);
      answer(200, await this.run(match[1], action as Exclude<Action, 'tools'>, body, () => gone));
    } catch (error) { answer(error instanceof HubError ? 409 : 400, { error: error instanceof HubError ? error.message : error instanceof z.ZodError ? `Invalid request: ${error.issues.slice(0, 3).map((issue) => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`).join('; ')}` : 'The request could not be read.' }); }
  }

  /** Throws while the person has the channel tools off. */
  private on() { if (!this.host.enabled()) throw new HubError('CHANNEL_TOOLS_OFF', 'Channel tools are off. The person can turn them on in Trace: Settings → Agents → Let agents see and message other channels.'); }
  /** Throws once a wait may not go on: whoever asked has hung up, or the tools are off. */
  private live(gone: () => boolean) { if (gone()) throw new HubError('CHANNEL_TOOLS_GONE', 'Nobody waits for this any more.'); this.on(); }
  /** What each tool does, for the run asking (`runId`); `gone`: whether whoever asked has hung up. */
  async run(runId: string, action: Exclude<Action, 'tools'>, body: unknown, gone: () => boolean = () => false): Promise<unknown> {
    const self = this.host.sessionOf(runId);
    const channels = this.host.channels().map((item) => ({ ...item, waiting: item.waiting ?? this.asking.get(item.sessionId) ?? null }));
    if (action.startsWith('task-')) {
      if (!this.tasks) throw new HubError('TASK_TOOLS_OFF', 'Task tools are not ready yet. Try again in a moment.');
      const own = channels.find((item) => item.sessionId === self);
      return runTaskTool(this.tasks, { runId, sessionId: self, label: own ? `CH${own.channel}` : 'Agent', name: own?.name ?? null }, action as TaskAction, body);
    }
    // An agent an assistant outside Trace may control reaches only what that assistant may (Connector.limits).
    const may = (sessionId: string, act: boolean) => { const limits = self ? this.host.limits?.(self) : null; return !limits || sessionId === self || limits(sessionId, act); };
    if (action.startsWith('bot-')) {
      if (!this.bots) throw new HubError('BOT_TOOLS_OFF', 'Trace’s bots are not ready yet. Try again in a moment.');
      // Asked anew for each bot and at each look: what an assistant may control can change while a wait goes on.
      const reaches = (bot: Bot, build = false) => !this.host.limits?.(self!) || this.host.botLimits?.(self!)?.(bot, build) === true;
      // A team's lead looks at its teammates in its own chat, and no more than that.
      if (self && looksAtTeam(action) && this.leads(self)) return runTeamTool(this.bots, self, action, body, reaches);
      // Else only a channel's own agent: a bot's chat or a Round Table's seat is none, and hands work on its own way.
      const own = channels.find((item) => item.sessionId === self); if (!own || !self || this.bots.botChat(self)) throw new HubError('BOT_TOOLS_CHANNEL', 'Only an agent in one of Trace’s channels can use the bot tools.');
      return runBotTool(this.bots, { runId, sessionId: self, channel: own.channel, name: own.name, apart: Boolean(this.host.limits?.(self)) }, action as BotAction, body, () => this.live(gone), reaches);
    }
    const target = (channel: number) => {
      const found = channels.find((item) => item.channel === channel); if (!found) throw new HubError('CHANNEL_TOOLS_CHANNEL', `There is no CH${channel}. list_channels lists them.`);
      if (!may(found.sessionId, action === 'send')) throw new HubError('CHANNEL_TOOLS_SHARED', `CH${channel} is out of reach from here: an assistant outside Trace may control this channel, so it only reaches channels that assistant may use too (Settings → Phone and computers → Assistants).`); return found;
    };
    if (action === 'list') { listSchema.parse(body); return { channels: channels.filter((item) => may(item.sessionId, false)).map(({ sessionId, ...item }) => ({ ...item, you: sessionId === self })) }; }
    if (action === 'read') { const request = readSchema.parse(body); const channel = target(request.channel); return { channel: channel.channel, name: channel.name, replies: this.host.replies(channel.sessionId, request.replies) }; }
    if (action === 'send') {
      const request = sendSchema.parse(body); const channel = target(request.channel); const from = channels.find((item) => item.sessionId === self);
      if (channel.sessionId === self) throw new HubError('CHANNEL_TOOLS_SELF', 'That is your own channel.');
      // An agent opens a file named with @ unasked, past its own permissions; a title brings none along either (channelLabel).
      const text = plainText(request.text, MAX_TEXT, 'CHANNEL_TOOLS');
      // A shell runs what is typed into it, so a message there would be commands, past the sending agent's own permissions.
      if (channel.engine === 'shell') throw new HubError('CHANNEL_TOOLS_TERMINAL', `CH${channel.channel} is a plain terminal, which would run a message as commands. Only an agent's channel can be messaged.`);
      if (!channel.running) throw new HubError('CHANNEL_TOOLS_STOPPED', `CH${channel.channel} is not running. The person can start it.`);
      // Its Enter would answer the approval it waits for: that is the person's to answer.
      if (channel.waiting) throw new HubError('CHANNEL_TOOLS_WAITING', `CH${channel.channel} is waiting for the person to answer: ${channel.waiting}. It can be messaged once they have.`);
      // Dropped while held (the channel stopped first): the sender hears so in its own channel, as a message from Trace.
      const dropped = (reason: string) => { if (self) this.host.send(self, `[Message from Trace: not the person]\nYour message to ${channelLabel(channel.channel, channel.name)} was not delivered. ${reason}`).catch(() => {}); };
      const delivery = await this.host.send(channel.sessionId, `[Message from ${from ? channelLabel(from.channel, from.name) : 'another channel'}: an agent, not the person]\n${text}`, dropped);
      // Held: answered at once rather than after up to 60 s, so the agent can go on meanwhile.
      if (delivery === 'held') return { sent: false, held: true, channel: channel.channel, message: `${heldNote(this.host.heldFor?.(channel.sessionId) ?? 'typing', `CH${channel.channel}`)} If CH${channel.channel} stops first, it is dropped and you are told in your channel.` };
      return { sent: true, channel: channel.channel };
    }
    const request = waitSchema.parse(body); const channel = target(request.channel);
    if (channel.sessionId === self) throw new HubError('CHANNEL_TOOLS_SELF', 'That is your own channel.');
    if (!channel.running) return { channel: channel.channel, outcome: 'stopped' };
    if (channel.waiting) return { channel: channel.channel, outcome: 'waiting', waiting: channel.waiting };
    // Turned off or limited meanwhile: it ends, and how the turn did is no longer this channel's to know.
    const still = () => { this.live(gone); target(request.channel); };
    const outcome = await this.waitFor(channel.sessionId, request.timeoutSeconds, still); still(); return { channel: channel.channel, outcome };
  }
}
