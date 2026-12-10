import { randomBytes } from 'node:crypto';
import { askedQuestions, type ChatEvent, type ChatImage } from '../../../../shared/chat';
import { approvalMinutes, APPROVAL_TEXT, BUTTON_STYLE, COMPONENT, discordCommand, discordLevel, discordMarker, DISCORD_TURNS_PER_DAY, imageHostAllowed, imageType, INTERACTION, laterId, MAX_BUTTONS, MAX_IMAGE_BYTES, MAX_IMAGES, MAX_LABEL, MESSAGE_FLAGS, talksFromDiscord, type DiscordBotSettings, type DiscordCommand, type DiscordLevel } from '../../../../shared/bot-discord';
import { HubError } from '../../cli/engine-adapter';
import { redactSecrets } from '../threats';
import type { DiscordRest } from './rest';

/**
 * Talking to bots from Discord (docs/bots.md, section 19; the owner's decisions of 2026-12-09). An owner's message in a bot's
 * channel becomes a turn in that bot's chat, capped at its Discord level (Ask or Allow edits, never Full access, never above
 * the bot's own), its reply posted back when the turn ends; a few words are commands Trace answers itself (run, pause,
 * resume, stop, status, help); and the approvals that turn, or a routine in that chat, asks for are posted with Yes and No
 * buttons that answer them. An approval nobody answers counts as No after the bot's wait (15 minutes unless set).
 */
export interface TalkBot { id: string; name: string; discord: DiscordBotSettings | null; engine?: 'claude' | 'codex' | 'gemini' | 'custom'; permissions?: 'ask' | 'edits' | 'full'; chatSessionId?: string; routines?: string[]; minutesPerRun?: number }
/** What talking needs of the bots (BotService) and the chats (PtyManager); main.ts gives it. */
export interface TalkHost {
  /**
   * An owner's message as a turn in the bot's chat, at no more than `level`, `marker` its first line: 'busy' while one of its
   * routines runs, 'held' while the person writes there, it replies or it waits on an approval. Throws HubError why not.
   */
  turn(botId: string, text: string, images: ChatImage[], level: DiscordLevel, marker: string): Promise<'sent' | 'held' | 'busy'>;
  /** A routine now (at its own level); throws HubError why not. */
  run(botId: string, routine: string): Promise<void>;
  pause(botId: string, paused: boolean): Promise<void> | void; resumeAll(): Promise<void> | void;
  /** Pause all, and every bot's work under way stopped (its chat's turn, a run on its own). */
  stop(): void;
  /** The bot in a few plain lines: its state, last and next run. */
  status(botId: string): string;
  /** Whether a routine (or a job from another bot) runs in this chat now, so its approvals go to Discord too. */
  routineIn(sessionId: string): boolean;
  /** Answers an approval (PtyManager.chatRemote); throws HubError when it was answered already or the chat ended. */
  answer(reference: { sessionId: string; runId: string }, requestId: string, allow: boolean, allowEdits?: boolean, answers?: Record<string, string>): void;
  /** A desktop notice in Trace. */
  notify(title: string, body: string): void;
  /** Tests: a picture's download, and shorter waits (a busy bot's retry; an approval's minutes as milliseconds). */
  download?: (url: string) => Promise<Uint8Array>; timing?: { retryMs?: number; approvalMs?: (minutes: number) => number };
}
/** What talking needs of Discord itself (DiscordService). */
export interface TalkPort {
  rest: DiscordRest; bots(): TalkBot[]; now(): Date;
  /** The bot's channel's id, the locked server's id, the owners now. */
  channel(botId: string): string | null; guild(): string | null; owners(): { id: string; name: string }[];
  /** A message in the bot's channel (split as posts are, after its other posts); whether it went. */
  reply(botId: string, text: string): Promise<boolean>;
  /** The newest owner message taken in a channel, and setting it (kept in discord.json). */
  seen(channelId: string): string | null; setSeen(channelId: string, id: string): void;
  /** Today's turns from Discord of a bot, and counting a turn or an approval answered. */
  turnsToday(botId: string): number; count(kind: 'turn' | 'approval', botId?: string): void;
}
export type Attachment = { id: string; filename?: string; size?: number; url?: string; content_type?: string };
export type InboundMessage = { id: string; channel_id: string; content?: string; attachments?: Attachment[] };
/** An owner's message waiting for its bot's chat; `late`: sent while Trace was closed (read at a reconnect). */
interface Waiting { text: string; images: ChatImage[]; author: string; late: boolean; since: number; told: boolean }
/** A turn from Discord under way: `seen` once the chat said it took the message (its first line), so the next `done` is its end. */
interface Turn { botId: string; sessionId: string; marker: string; late: boolean; seen: boolean; reply: string; typing: ReturnType<typeof setInterval>; limit: ReturnType<typeof setTimeout> }
/** An approval posted in Discord: what answers it, the message that shows it, who may answer, and when it counts as No. */
interface Approval { botId: string; bot: string; sessionId: string; runId: string; requestId: string; channelId: string; messageId: string | null; content: string; what: string; minutes: number; options: string[] | null; question: string | null; timer: ReturnType<typeof setTimeout> | null; settled: boolean }
/** How long a message waits while its bot is busy, how often it is tried again, and how often the typing indicator is sent (Discord's lasts 10 s). */
export const WAIT_LIMIT_MS = 30 * 60_000; export const RETRY_MS = 30_000; export const TYPING_MS = 8_000;
/** Messages that may wait for one bot at a time. */
export const MAX_WAITING = 5;
const CUSTOM_ID = /^ap:([0-9a-f]{32}):(y|n|e|[0-4])$/;
/** Markdown's marks in a name. */
const plain = (text: string) => text.replace(/[\\*_~`|>]/g, '\\$&');
/** A code block that its text cannot close. */
const block = (text: string) => `\`\`\`\n${text.replace(/```/g, '`​``').slice(0, APPROVAL_TEXT)}\n\`\`\``;
const clock = (at: Date) => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
const why = (error: unknown) => error instanceof HubError ? error.message : error instanceof Error ? error.message : 'something went wrong';

export class DiscordTalk {
  private waiting = new Map<string, Waiting[]>(); private turns = new Map<string, Turn>(); private sending = new Set<string>(); private retries = new Map<string, ReturnType<typeof setTimeout>>();
  private approvals = new Map<string, Approval>(); private byRequest = new Map<string, string>();
  /** Each channel's messages are taken one at a time, in order, so a reconnect's catch-up and new messages never cross. */
  private lanes = new Map<string, Promise<unknown>>();
  constructor(private port: TalkPort, private host: TalkHost) {}
  private bot(botId: string) { return this.port.bots().find((item) => item.id === botId) ?? null; }

  /** Trace is closing, or Discord disconnected: timers stop; approvals waiting in Discord are left to Trace (their chats still ask there). */
  close() {
    for (const turn of this.turns.values()) { clearInterval(turn.typing); clearTimeout(turn.limit); } for (const timer of this.retries.values()) clearTimeout(timer);
    for (const approval of this.approvals.values()) if (approval.timer) clearTimeout(approval.timer);
    this.turns.clear(); this.retries.clear(); this.waiting.clear(); this.approvals.clear(); this.byRequest.clear(); this.sending.clear();
  }
  /** The waiting and the turns under way, for tests and the window. */
  get busy() { return { turns: [...this.turns.keys()], waiting: [...this.waiting].map(([botId, list]) => ({ botId, count: list.length })), approvals: this.approvals.size }; }

  /** An owner's message in a bot's channel, in that channel's order; `late`: read at a reconnect, sent while Trace was closed. */
  inbound(botId: string, message: InboundMessage, author: { id: string; name: string }, late = false): Promise<void> {
    const lane = this.lanes.get(message.channel_id) ?? Promise.resolve(); const next = lane.then(() => this.take(botId, message, author, late), () => this.take(botId, message, author, late));
    this.lanes.set(message.channel_id, next.catch(() => {})); return next.catch(() => {});
  }
  private async take(botId: string, message: InboundMessage, author: { id: string; name: string }, late: boolean) {
    // Taken once: a message at or before the newest taken (a catch-up and a live event both bring it) is passed over.
    if (!laterId(message.id, this.port.seen(message.channel_id))) return; this.port.setSeen(message.channel_id, message.id);
    const bot = this.bot(botId); if (!bot) return; const text = (message.content ?? '').trim();
    const command = discordCommand(text, bot.routines ?? []);
    if (command) { await this.port.reply(botId, await this.command(bot, command, late)); return; }
    if (!talksFromDiscord(bot.discord)) { await this.port.reply(botId, `Talking to ${plain(bot.name)} from Discord is off, so this was not sent to it. Turn on Talk to this bot from Discord in its settings in Trace. Commands still work: send help.`); return; }
    const refused = this.refusal(bot); if (refused) { await this.port.reply(botId, refused); return; }
    const { images, notes } = await this.pictures(message.attachments ?? []);
    if (notes.length) await this.port.reply(botId, notes.join(' '));
    if (!text && !images.length) return;
    const list = this.waiting.get(botId) ?? [];
    if (list.length >= MAX_WAITING) { await this.port.reply(botId, `${plain(bot.name)} already has ${MAX_WAITING} messages waiting. This one was not sent: send it again once it has answered.`); return; }
    list.push({ text: text || 'See the picture.', images, author: author.name, late, since: Date.now(), told: false }); this.waiting.set(botId, list);
    await this.pump(botId);
  }
  /**
   * Why a bot cannot take a message from Discord, or null. Only Claude Code: its Ask and Allow edits ask before every command.
   * Codex's Ask keeps the person's own Codex settings (codex-stream.ts), which may never ask, and at Allow edits it runs
   * commands in its sandbox without asking; a custom agent's levels are its own modes. Neither keeps the owner's rule (edit
   * at most, ask before commands), so their messages are refused, saying so; commands still work.
   */
  private refusal(bot: TalkBot): string | null {
    const name = plain(bot.name);
    if (bot.engine === 'gemini') return `${name} is a Gemini CLI bot, which has no chat (it runs only tasks), so messages can’t go to it. Commands work: send help.`;
    if (bot.engine && bot.engine !== 'claude') return `${name} isn’t a Claude Code bot. From Discord, Trace sends messages only to Claude Code bots, because only Claude Code reliably asks before running commands at Ask and Allow edits. Talk to ${name} in Trace; commands work here: send help.`;
    if (!bot.engine || !bot.chatSessionId) return `${name} can’t take messages from Discord.`;
    return null;
  }
  /**
   * An owner's pictures: only from Discord's own file hosts, at most 4 of at most 5 MB each, kept only when their first bytes
   * are a PNG, JPEG, GIF or WebP (whatever their name or type say). Other files are not sent; `notes` says what was left out.
   */
  private async pictures(attachments: Attachment[]): Promise<{ images: ChatImage[]; notes: string[] }> {
    const images: ChatImage[] = []; const notes: string[] = [];
    const pictures = attachments.filter((item) => /^image\//i.test(item.content_type ?? '') || /\.(png|jpe?g|gif|webp)$/i.test(item.filename ?? ''));
    if (attachments.length > pictures.length) notes.push('Send files from Trace for now: only pictures go to a bot from Discord.');
    if (pictures.length > MAX_IMAGES) notes.push(`Only the first ${MAX_IMAGES} pictures were sent.`);
    let unread = 0;
    for (const picture of pictures.slice(0, MAX_IMAGES)) {
      if (!picture.url || !imageHostAllowed(picture.url) || (picture.size ?? 0) > MAX_IMAGE_BYTES) { unread++; continue; }
      try { const bytes = await (this.host.download ?? download)(picture.url); const type = bytes.length <= MAX_IMAGE_BYTES ? imageType(bytes) : null; if (!type) { unread++; continue; } images.push({ mediaType: type, data: Buffer.from(bytes).toString('base64') }); }
      catch { unread++; }
    }
    if (unread) notes.push(`${unread === 1 ? 'A picture' : `${unread} pictures`} could not be used (over 5 MB, not a PNG, JPEG, GIF or WebP, or not from Discord), so ${unread === 1 ? 'it was' : 'they were'} left out.`);
    return { images, notes };
  }

  /** The bot's next waiting message, when its chat is free: sent as a turn, or tried again in 30 seconds (at most 30 minutes). */
  private async pump(botId: string): Promise<void> {
    if (this.turns.has(botId) || this.sending.has(botId)) return; const list = this.waiting.get(botId); const next = list?.[0]; if (!next) { this.waiting.delete(botId); return; }
    const bot = this.bot(botId); if (!bot || !talksFromDiscord(bot.discord) || this.refusal(bot)) { this.waiting.delete(botId); return; }
    if (this.port.turnsToday(botId) >= DISCORD_TURNS_PER_DAY) { list!.shift(); await this.port.reply(botId, `${plain(bot.name)} has had its ${DISCORD_TURNS_PER_DAY} messages from Discord today, so this one was not sent. Write to it in Trace, or here again tomorrow.`); return this.pump(botId); }
    const marker = discordMarker(next.author); const level = discordLevel(bot.discord, bot.permissions ?? 'ask');
    const text = `${marker}${next.late ? ' (sent while Trace was closed)' : ''}\n${next.text}`;
    this.sending.add(botId); let answer: 'sent' | 'held' | 'busy';
    try { answer = await this.host.turn(botId, text, next.images, level, marker); }
    catch (error) { list!.shift(); this.sending.delete(botId); await this.port.reply(botId, `This was not sent to ${plain(bot.name)}: ${why(error)}`); return this.pump(botId); }
    this.sending.delete(botId);
    if (answer !== 'sent') {
      if (Date.now() - next.since > WAIT_LIMIT_MS) { list!.shift(); await this.port.reply(botId, `Not sent: ${plain(bot.name)} stayed busy for 30 minutes. Send it again.`); return this.pump(botId); }
      if (!next.told) { next.told = true; await this.port.reply(botId, answer === 'busy' ? 'Busy with a routine; I’ll answer after.' : 'Busy in Trace right now; I’ll answer after.'); }
      if (!this.retries.has(botId)) { const timer = setTimeout(() => { this.retries.delete(botId); void this.pump(botId).catch(() => {}); }, this.host.timing?.retryMs ?? RETRY_MS); timer.unref?.(); this.retries.set(botId, timer); }
      return;
    }
    list!.shift(); this.port.count('turn', botId);
    const channel = this.port.channel(botId); const type = () => { if (channel) void this.port.rest.request('POST', `/channels/${channel}/typing`).catch(() => {}); };
    type(); const typing = setInterval(type, TYPING_MS); typing.unref?.();
    // No reply within the bot's minutes a run (as a routine's chat run): the turn is let go, saying so.
    const minutes = bot.minutesPerRun ?? 30; const limit = setTimeout(() => { const turn = this.turns.get(botId); if (turn) void this.finish(turn, `No reply within ${minutes} minutes. It may still answer in Trace.`); }, minutes * 60_000); limit.unref?.();
    this.turns.set(botId, { botId, sessionId: bot.chatSessionId!, marker, late: next.late, seen: false, reply: '', typing, limit });
  }
  /** A turn's end: its reply (keys and passwords masked) posted in the channel, then the next waiting message. */
  private async finish(turn: Turn, problem?: string) {
    if (this.turns.get(turn.botId) !== turn) return; this.turns.delete(turn.botId); clearInterval(turn.typing); clearTimeout(turn.limit);
    const said = redactSecrets(turn.reply).text.trim(); const parts = [turn.late ? '(sent while Trace was closed)' : '', said || (problem ? '' : '(It ended without an answer.)'), problem ?? ''].filter(Boolean);
    await this.port.reply(turn.botId, parts.join('\n\n')).catch(() => false); await this.pump(turn.botId);
  }

  /** A chat's event (main.ts onChat): a turn from Discord taken, its text, its end; and approvals asked and answered. */
  chatEvent(sessionId: string, runId: string, event: ChatEvent) {
    const turn = [...this.turns.values()].find((item) => item.sessionId === sessionId);
    if (event.type === 'user') { if (turn && !turn.seen && event.text.includes(turn.marker)) turn.seen = true; return; }
    if (event.type === 'assistant') { if (turn?.seen) { const text = event.blocks.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n\n'); if (text.trim()) turn.reply = text; } return; }
    if (event.type === 'done') { if (turn?.seen) void this.finish(turn, event.isError ? `The reply ended with an error${event.error ? `: ${event.error.slice(0, 300)}` : '.'}` : undefined).catch(() => {}); return; }
    if (event.type === 'permission') { void this.ask(sessionId, runId, event, Boolean(turn?.seen)).catch(() => {}); return; }
    if (event.type === 'permission-done') this.settled(sessionId, event.requestId);
  }

  // ---- Approvals ----
  /**
   * An approval asked in a bot's chat whose bot posts to Discord, during a turn from Discord or a routine's run there (never
   * the person's own turns): posted with Yes, No and, where it can, "Yes, and allow edits for this chat". A question with one
   * choice of up to 5 options gets one button each; any other says to answer in Trace.
   */
  private async ask(sessionId: string, runId: string, event: Extract<ChatEvent, { type: 'permission' }>, discordTurn: boolean) {
    const bot = this.port.bots().find((item) => item.chatSessionId === sessionId); if (!bot?.discord) return;
    if (!discordTurn && !this.host.routineIn(sessionId)) return;
    const channelId = this.port.channel(bot.id); if (!channelId || !this.port.owners().length) return;
    const questions = askedQuestions(event.toolName, event.input); const question = questions?.length === 1 && !questions[0].multiSelect && questions[0].options.length >= 1 && questions[0].options.length <= MAX_BUTTONS ? questions[0] : null;
    const name = plain(bot.name);
    if (questions && !question) { await this.post(channelId, `**${name}** asks:\n${block(redactSecrets(questions[0].question).text)}\nAnswer in Trace: this question has more choices than buttons can show.`, []).catch(() => null); return; }
    const what = question ? question.question : `${event.toolName}${event.description ? `: ${event.description}` : ''}`;
    const content = question ? `**${name}** asks:\n${block(redactSecrets(what).text)}` : `**${name}** wants to:\n${block(redactSecrets(what).text)}`;
    const nonce = randomBytes(16).toString('hex'); const id = (choice: string) => `ap:${nonce}:${choice}`;
    const buttons = question ? question.options.map((option, index) => ({ type: COMPONENT.BUTTON, style: BUTTON_STYLE.PRIMARY, label: option.label.slice(0, MAX_LABEL), custom_id: id(String(index)) }))
      : [{ type: COMPONENT.BUTTON, style: BUTTON_STYLE.SUCCESS, label: 'Yes', custom_id: id('y') }, { type: COMPONENT.BUTTON, style: BUTTON_STYLE.DANGER, label: 'No', custom_id: id('n') }, ...(event.canAllowEdits ? [{ type: COMPONENT.BUTTON, style: BUTTON_STYLE.SECONDARY, label: 'Yes, and allow edits for this chat', custom_id: id('e') }] : [])];
    const minutes = approvalMinutes(bot.discord);
    const approval: Approval = { botId: bot.id, bot: bot.name, sessionId, runId, requestId: event.requestId, channelId, messageId: null, content: `${content}\nAnswer within ${minutes} minutes, or it counts as No.`, what: what.slice(0, 120), minutes, options: question ? question.options.map((option) => option.label) : null, question: question?.question ?? null, timer: null, settled: false };
    this.approvals.set(nonce, approval); this.byRequest.set(`${sessionId}:${event.requestId}`, nonce);
    approval.timer = setTimeout(() => void this.expire(nonce).catch(() => {}), this.host.timing?.approvalMs?.(minutes) ?? minutes * 60_000); approval.timer.unref?.();
    const posted = await this.post(channelId, approval.content, [{ type: COMPONENT.ACTION_ROW, components: buttons }]).catch(() => null);
    if (!posted) { this.forget(nonce); return; }
    approval.messageId = posted;
    // Answered in Trace while it was being posted: said so at once.
    if (approval.settled) await this.edit(approval, 'Answered in Trace.');
  }
  private async post(channelId: string, content: string, components: unknown[]): Promise<string | null> {
    const made = await this.port.rest.request<{ id: string }>('POST', `/channels/${channelId}/messages`, { content, components, allowed_mentions: { parse: [] }, flags: MESSAGE_FLAGS.SUPPRESS_EMBEDS });
    return made?.id ?? null;
  }
  /** The approval's message with its buttons taken off and how it ended. */
  private edit(approval: Approval, outcome: string) {
    if (!approval.messageId) return Promise.resolve(); return this.port.rest.request('PATCH', `/channels/${approval.channelId}/messages/${approval.messageId}`, { content: `${approval.content}\n\n${outcome}`, components: [], allowed_mentions: { parse: [] } }).then(() => {}, () => {});
  }
  private forget(nonce: string) { const approval = this.approvals.get(nonce); if (!approval) return null; if (approval.timer) clearTimeout(approval.timer); this.approvals.delete(nonce); this.byRequest.delete(`${approval.sessionId}:${approval.requestId}`); return approval; }
  /** Answered in Trace (or the chat ended): the message says so and its buttons go. */
  private settled(sessionId: string, requestId: string) {
    const nonce = this.byRequest.get(`${sessionId}:${requestId}`); if (!nonce) return; const approval = this.forget(nonce); if (!approval) return;
    approval.settled = true; void this.edit(approval, 'Answered in Trace.');
  }
  /** Nobody answered in time: No, as the owner decided. */
  private async expire(nonce: string) {
    const approval = this.forget(nonce); if (!approval) return;
    try { this.host.answer({ sessionId: approval.sessionId, runId: approval.runId }, approval.requestId, false); } catch { await this.edit(approval, 'Answered in Trace.'); return; }
    await this.edit(approval, `No answer in ${approval.minutes} min, so I said no.`);
    this.host.notify('Declined: no answer from Discord', `${approval.bot}: ${approval.what}`);
  }
  /**
   * A button pressed (INTERACTION_CREATE, a message component): only an owner's press in the approval's channel answers it,
   * once. The answer is given first, then the message is updated within Discord's 3 seconds (type 7, buttons removed) to say
   * how it went; anyone else is told, only to them (ephemeral), that only the owner can answer.
   */
  async interaction(data: unknown) {
    const item = (data ?? {}) as { id?: string; token?: string; type?: number; guild_id?: string; channel_id?: string; member?: { user?: { id: string } }; user?: { id: string }; data?: { custom_id?: string } };
    if (item.type !== INTERACTION.MESSAGE_COMPONENT || !item.id || !item.token || !/^\d{15,21}$/.test(item.id)) return;
    const respond = (body: unknown) => this.port.rest.request('POST', `/interactions/${item.id}/${item.token}/callback`, body).catch(() => {});
    const only = (content: string) => respond({ type: INTERACTION.CHANNEL_MESSAGE, data: { content, flags: INTERACTION.EPHEMERAL, allowed_mentions: { parse: [] } } });
    const user = item.member?.user ?? item.user; const owner = user ? this.port.owners().find((entry) => entry.id === user.id) : undefined;
    const match = CUSTOM_ID.exec(item.data?.custom_id ?? ''); const approval = match ? this.approvals.get(match[1]) : undefined;
    if (!owner || item.guild_id !== this.port.guild()) { await only('Only the owner can answer.'); return; }
    if (!match || !approval || item.channel_id !== approval.channelId) { await only('This was answered already, or it waited too long.'); return; }
    this.forget(match[1]); const choice = match[2];
    const option = approval.options && /^\d$/.test(choice) ? approval.options[Number(choice)] : undefined;
    if (approval.options && option === undefined) { await only('This was answered already, or it waited too long.'); return; }
    const allow = choice !== 'n'; const answers = option !== undefined && approval.question ? { [approval.question]: option } : undefined;
    let outcome: string;
    try { this.host.answer({ sessionId: approval.sessionId, runId: approval.runId }, approval.requestId, allow, choice === 'e' || undefined, answers); outcome = `${option !== undefined ? `Answered “${option}”` : choice === 'e' ? 'Approved, and edits allowed for this chat,' : allow ? 'Approved' : 'Declined'} by ${owner.name}, ${clock(this.port.now())}.`; this.port.count('approval'); }
    catch (error) { outcome = error instanceof HubError && error.code === 'ANSWERED' ? 'Answered in Trace.' : `Not answered: ${why(error)}`; }
    await respond({ type: INTERACTION.UPDATE_MESSAGE, data: { content: `${approval.content}\n\n${outcome}`, components: [], allowed_mentions: { parse: [] } } });
    if (/ by /.test(outcome)) this.host.notify(`${allow ? option !== undefined ? 'Answered' : 'Approved' : 'Declined'} from Discord`, `${approval.bot}: ${approval.what}${option !== undefined ? ` → ${option}` : ''}`);
  }

  // ---- Commands ----
  private async command(bot: TalkBot, command: DiscordCommand, late: boolean): Promise<string> {
    const name = plain(bot.name); const before = late ? '(sent while Trace was closed) ' : '';
    try {
      if (command.kind === 'help') return this.help(bot);
      if (command.kind === 'status') return `${before}${this.host.status(bot.id)}\nMessages from Discord today: ${this.port.turnsToday(bot.id)} of ${DISCORD_TURNS_PER_DAY}.`;
      if (command.kind === 'pause') { await this.host.pause(bot.id, true); return `${before}${name} is paused: its routines don’t run until you send resume.`; }
      if (command.kind === 'resume') { await this.host.pause(bot.id, false); return `${before}${name} is on again.`; }
      if (command.kind === 'resume-all') { await this.host.resumeAll(); return `${before}Every bot is on again.`; }
      if (command.kind === 'stop') { this.stopped(); this.host.stop(); return `${before}Stopped: every bot is paused and what they were doing was stopped. Send resume all to turn them back on.`; }
      if (command.kind !== 'run') return '';
      if (!command.routine) return (bot.routines ?? []).length ? `Run which? ${name}’s routines: ${bot.routines!.map(plain).join(', ')}. Send run and its name.` : `${name} has no routines.`;
      await this.host.run(bot.id, command.routine); return `${before}Running ${plain(command.routine)} now, at its own level. Its results come here as its Tell me says.`;
    } catch (error) { return `${before}Not done: ${why(error)}`; }
  }
  private help(bot: TalkBot) {
    const name = plain(bot.name); const talks = talksFromDiscord(bot.discord) && !this.refusal(bot);
    return [talks ? `Write to ${name} here and it answers here. It works at ${discordLevel(bot.discord, bot.permissions ?? 'ask') === 'edits' ? 'Allow edits: it may edit files, and asks here before running a command' : 'Ask: it asks here before editing files or running a command'}; an approval nobody answers counts as No after ${approvalMinutes(bot.discord)} minutes.` : `Messages here don’t go to ${name}${this.refusal(bot) ? '' : ' (Talk to this bot from Discord is off in its settings)'}.`,
      'Commands: **run** <routine> · **pause** · **resume** · **resume all** · **stop** (pauses every bot and stops what they are doing) · **status** · **help**',
      (bot.routines ?? []).length ? `Routines: ${bot.routines!.map(plain).join(', ')}.` : ''].filter(Boolean).join('\n');
  }
  /** Stop: what waits for the bots is dropped, and every approval posted here is answered No. */
  private stopped() {
    for (const timer of this.retries.values()) clearTimeout(timer); this.retries.clear(); this.waiting.clear();
    for (const nonce of [...this.approvals.keys()]) { const approval = this.forget(nonce); if (!approval) continue; try { this.host.answer({ sessionId: approval.sessionId, runId: approval.runId }, approval.requestId, false); } catch { /* Answered or ended. */ } void this.edit(approval, 'Stopped from Discord, so I said no.'); }
  }

  /**
   * After a new session (READY): each talking bot's channel is read for owner messages sent while Trace was closed, after
   * the newest one taken, oldest first, and each is taken as it would have been, answered late. A channel with none taken
   * yet only notes its newest message, so history from before is never answered.
   */
  async catchUp(owner: (message: InboundMessage & { author?: { id: string; bot?: boolean }; webhook_id?: string }) => { id: string; name: string } | null) {
    for (const bot of this.port.bots()) {
      if (!talksFromDiscord(bot.discord)) continue; const channelId = this.port.channel(bot.id); if (!channelId) continue;
      // In the channel's lane, so a live message that comes meanwhile is taken after these (and one among them only once).
      const work = async () => {
        const after = this.port.seen(channelId);
        if (!after) { const newest = await this.port.rest.request<{ id: string }[]>('GET', `/channels/${channelId}/messages?limit=1`).catch(() => []); if (newest?.[0]?.id) this.port.setSeen(channelId, newest[0].id); return; }
        const missed = await this.port.rest.request<(InboundMessage & { author?: { id: string; bot?: boolean }; webhook_id?: string })[]>('GET', `/channels/${channelId}/messages?after=${after}&limit=100`).catch(() => null);
        // Newest first from Discord: taken oldest first, through the same checks as a live message (an owner's, not a bot's or a webhook's).
        for (const message of [...missed ?? []].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))) { const author = owner(message); if (author) await this.take(bot.id, { ...message, channel_id: channelId }, author, true); }
      };
      const lane = this.lanes.get(channelId) ?? Promise.resolve(); const next = lane.then(work, work); this.lanes.set(channelId, next.catch(() => {})); await next.catch(() => {});
    }
  }
}

/** A picture from Discord's file hosts: no Trace credential sent, no redirect followed, 15 seconds, at most 5 MB read. */
async function download(url: string): Promise<Uint8Array> {
  if (!imageHostAllowed(url)) throw new Error('Not a Discord file address.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) }); if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  if (Number(response.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) throw new Error('Too large.');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > MAX_IMAGE_BYTES) { await reader.cancel().catch(() => {}); throw new Error('Too large.'); } chunks.push(value); }
  return Buffer.concat(chunks);
}
