import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ArrowDown, Check, CircleAlert, Clock, Play, Plus, RotateCcw, Send, Square } from 'lucide-react';
import type { BotView } from '../../../shared/bots';
import { roomMentions, MAX_ROOM_TEXT, type BotRoomView, type RoomMessage, type RoomPerson, type RoomWork, type RoomWorkState } from '../../../shared/bot-room';
import { botHasChat } from '../../../shared/bots';
import type { BotTeam } from '../../../shared/bot-teams';
import { chatAnswered, useChatStore, type ChatItem, type ChatThread } from '../../state/chat-store';
import { loadRoom, roomDrafts, roomSeen, roomSend, roomShown, roomStop, useBotRooms, type RoomRefusal, type RoomState } from '../../state/bot-rooms';
import { useWorkspaceStore } from '../../state/workspace-store';
import { showNotice } from '../../state/page-notice';
import { followOnResize, followsBottom, ThreadItems, type Answer, type ThreadEntry } from '../chat/ChatParts';
import { Markdown } from '../chat/Markdown';
import type { SeatView } from '../chat/seat-view';
import { focusLost } from '../focus-return';
import { when } from '../BotsPanel';
import { BotFace, TeamMark, whileBusy } from './BotDesk';

/**
 * A team's Team room in the middle of the Bots page (docs/bots.md, section 23; the approved mock-up): one conversation
 * for the team. The person's messages, "Scout handed this to Vera" lines, Trace's notes, and each bot's work as a block
 * that shows what it is doing as it does it and then its result. The host keeps the room (the log, routing, the queue,
 * Stop); this draws what `bot-room` answers, read again whenever the host says bots changed. A bot's live steps are its
 * own chat's (the chat store's thread of its session, found by the work message's marker), drawn by the parts every chat
 * uses (ThreadItems): the room has no chat renderer of its own.
 */
/** The questions offered above an empty box, each sent as it is pressed (the approved mock-up's). */
export const TEAM_ASKS = ['What needs me today?', 'Review the latest change', 'Run every check', 'Draft the release note'] as const;
const STATE_WORD: Record<RoomWorkState, string> = { waiting: 'Waiting', working: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const STATE_TONE: Record<RoomWorkState, string> = { waiting: 'warning', working: 'accent', done: 'success', failed: 'danger', stopped: 'neutral' };

/** The room's heading line: who answers a message that names nobody. */
export function roomLine(team: Pick<BotTeam<BotView>, 'bots' | 'lead' | 'paused'>, pausedAll = false): string {
  const count = team.bots.length; const lead = team.bots.find((bot) => bot.id === team.lead);
  if (!count) return 'This team has no bots yet.'; if (pausedAll) return 'Every bot is paused.'; if (team.paused) return 'The team is paused.';
  if (count === 1) return `${team.bots[0].name} is the only bot here, so it answers everything.`;
  return lead ? `Ask for anything. ${lead.name} decides who does it, or you can name a bot.` : 'This team has no lead. Name the bot you want, or choose a team lead.';
}
/** Why nothing can be sent to the room now (said in the box and above it), or null. */
export function roomHeld(team: Pick<BotTeam<BotView>, 'name' | 'bots' | 'paused'>, pausedAll: boolean, room: Pick<BotRoomView, 'teamsUnread'> | null | undefined): string | null {
  if (!team.bots.length) return 'Add a bot to start.';
  if (room?.teamsUnread) return 'The teams’ records cannot be read, so the team room cannot be used until they are started again.';
  if (pausedAll) return 'Every bot is paused, so nobody would see a message. Turn bots back on first.';
  return team.paused ? `The ${team.name} team is paused. Resume the team to ask it.` : null;
}
/** Why a bot cannot be named now (its chip is off, with this as its title), or null. */
export const chipOff = (bot: Pick<BotView, 'name' | 'paused' | 'engine'>): string | null => !botHasChat(bot.engine.engine) ? `${bot.name} is a Gemini CLI bot, which has no chat in Trace, so it cannot take requests here` : bot.paused ? `${bot.name} is paused` : null;
/**
 * A bot named at the front of the message, as its chip does: "@Vera " before what is written, other names kept after it.
 * Only names at the start count on the host (roomMentions), so a chip never puts one anywhere else; a bot already named
 * there is not named twice.
 */
export function withMention(text: string, bot: Pick<BotView, 'id' | 'name'>, bots: readonly Pick<BotView, 'id' | 'name'>[]): string {
  const named = roomMentions(text, bots);
  if (named && 'bots' in named && named.bots.some((item) => item.id === bot.id)) return text;
  return `@${bot.name.trim()} ${text.trimStart()}`;
}
/** A day as the room's divider says it, in the computer's own time (never UTC): Today, Yesterday, else the weekday and date. */
export function dayLabel(iso: string, now = new Date()): string {
  const at = new Date(iso); if (Number.isNaN(at.getTime())) return '';
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return 'Today'; if (days === 1) return 'Yesterday';
  return at.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
/** The key two instants share when they fall on one local day. */
const dayKey = (iso: string) => { const at = new Date(iso); return `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`; };
/** A time of day in the computer's own time and form ("7:02 AM", "07:02"). */
export const timeOf = (iso: string) => { const at = new Date(iso); return Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
/** What a work block is called: the request in a few words, or that the lead is deciding who does it. */
export function workTitle(work: Pick<RoomWork, 'routing' | 'state'>, request: Pick<RoomPerson, 'ask'> | undefined): string {
  const ask = (request?.ask ?? '').replace(/\s+/g, ' ').trim(); const short = ask.length > 60 ? `${ask.slice(0, 59).trimEnd()}…` : ask;
  if (work.routing && (work.state === 'waiting' || work.state === 'working')) return 'Deciding who does this';
  return short || 'A team room request';
}
/**
 * A room turn as the bot's own chat has it: what came after the message that carries the work's marker, up to the next
 * message sent there. Null when this window does not have that turn (the chat stopped before this window opened, another
 * computer ran it): the room then shows the work message's own state and text.
 */
export function roomTurn(thread: Pick<ChatThread, 'items'> | undefined, marker: string): ChatItem[] | null {
  const items = thread?.items ?? []; let at = -1;
  for (let index = items.length - 1; index >= 0; index--) { const item = items[index]; if (item.kind === 'user' && item.text.includes(marker)) { at = index; break; } }
  if (at < 0) return null; const end = items.findIndex((item, index) => index > at && item.kind === 'user');
  return items.slice(at + 1, end < 0 ? undefined : end);
}

/** What the room's message box holds and says: kept by the room (TeamRoom), drawn by its view. */
export interface RoomDraft {
  text: string; /** What the host refused, in its own sentence. */ error: string;
  /** The message refused because nobody leads the team (ROOM_NO_LEAD): each bot is offered as a way to send it on. */ noLead: string | null;
  /** The bots are offered as the team's lead. */ choosing: boolean; sending: boolean;
}
export const EMPTY_DRAFT: RoomDraft = { text: '', error: '', noLead: null, choosing: false, sending: false };
export interface RoomActions {
  write(text: string): void; send(): void; /** One of the questions, sent as it is pressed. */ ask(question: string): void; /** A chip: the bot named at the front of the message. */ name(bot: BotView): void;
  stop(bot: Pick<BotView, 'id' | 'name'>): void; /** The message nobody led, sent to this bot. */ resend(bot: BotView): void; chooseLead(open: boolean): void; makeLead(bot: BotView): void;
  addBot(): void; resumeTeam(): void; readAgain(): void; latest(): void;
  /** An approval or a question a bot asked during its room turn, answered where it shows. */ answer(sessionId: string, requestId: string): Answer;
}
export interface TeamRoomViewProps {
  team: BotTeam<BotView>; pausedAll: boolean; room: RoomState | undefined; /** The team's bots' chats as this window has them, by session id. */ threads: Record<string, ChatThread | undefined>;
  draft: RoomDraft; busy: boolean; /** The person scrolled up; and something arrived below since. */ away?: boolean; newer?: boolean; now?: Date;
  /** After the questions, in the conversation's own scroll: the team's lists where the details are not beside the page, and How this works. */ lead?: ReactNode;
  actions: RoomActions; scroller?: RefObject<HTMLDivElement>; input?: RefObject<HTMLTextAreaElement>; onScroll?: (element: HTMLDivElement) => void; onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}
const noView = () => {};
/** A bot of the room by id; one that left the team is still named as its message names it. */
const faceOf = (team: BotTeam<BotView>, botId: string, name: string): Pick<BotView, 'name' | 'avatar'> => team.bots.find((bot) => bot.id === botId) ?? { name, avatar: { kind: 'initial', color: '' } };

/** One bot's work on one request: who, its result once it has one, and the block that says how it is going, with its live steps and Stop. */
function WorkBlock({ work, team, request, thread, stoppable, busy, actions }: { work: RoomWork; team: BotTeam<BotView>; request: RoomPerson | undefined; thread: ChatThread | undefined; stoppable: boolean; busy: boolean; actions: RoomActions }) {
  const bot = team.bots.find((item) => item.id === work.botId); const live = work.state === 'waiting' || work.state === 'working';
  const turn = useMemo(() => roomTurn(thread, work.marker), [thread?.items, work.marker]);
  const seat: SeatView = useMemo(() => ({ id: work.sessionId, engine: bot?.engine.engine ?? 'claude', lead: true, name: work.name, working: work.name, duties: [], driver: false, colour: bot?.engine.engine ?? 'claude' }), [work.sessionId, work.name, bot?.engine.engine]);
  const entries: ThreadEntry[] = useMemo(() => thread && turn ? turn.map((item) => ({ item, seat, thread })) : [], [turn, thread, seat]);
  const answerFor = useMemo(() => () => (requestId: string) => actions.answer(work.sessionId, requestId), [work.sessionId, actions.answer]);
  // Live, the whole turn shows (a request waiting for the person too, with its buttons, so the room never looks stuck). Once
  // it has ended its reply is the result above: what it did is offered only when there was more than that reply to see.
  const steps = entries.length > 0; const did = Boolean(turn?.some((item) => item.kind !== 'assistant' || item.blocks.some((block) => block.type !== 'text')));
  return <article className={`bot-room-msg ${work.state}`} data-room-item={work.id} data-room-work={work.botId} data-state={work.state}>
    <BotFace bot={faceOf(team, work.botId, work.name)} size={32} doing={work.state === 'working' ? 'working' : work.state === 'waiting' ? 'waiting' : undefined} />
    <div className="bot-room-body">
      <p className="bot-room-by"><b>{work.name}</b>{bot?.title.trim() && <span>{bot.title}</span>}<span title={when(work.endedAt ?? work.at)}>{timeOf(work.endedAt ?? work.at)}</span></p>
      {/* Its result (the reply without its closing lines), or why it failed or stopped, in the host's words. */}
      {!live && work.text && (work.state === 'done' ? <div className="chat-message assistant bot-room-result"><Markdown text={work.text} /></div> : <p className={`bot-room-reason ${work.state}`}>{work.text}</p>)}
      <div className={`bot-room-work ${work.state}`}>
        <div className="bot-room-work-head">
          <span className={`bot-room-mark ${work.state}`} aria-hidden="true">{work.state === 'done' ? <Check /> : work.state === 'working' ? <i className="bot-room-spin" /> : work.state === 'waiting' ? <Clock /> : work.state === 'failed' ? <CircleAlert /> : <Square />}</span>
          <span className="bot-room-work-title">{workTitle(work, request)}</span>
          <span className={`ui-badge ${STATE_TONE[work.state]}`}>{STATE_WORD[work.state]}</span>
          {stoppable && <button type="button" className="button danger small" data-room-stop={work.botId} aria-label={`Stop ${work.name}`} title={work.state === 'waiting' ? `${work.name} has not started this yet: Stop takes it off its list` : `Stop what ${work.name} is doing for the team room now`} {...whileBusy(busy)} onClick={() => actions.stop({ id: work.botId, name: work.name })}><Square aria-hidden="true" />Stop</button>}
        </div>
        {work.from && <p className="bot-room-from">{work.from.name} handed it on: {work.from.note}</p>}
        {/* Waiting for more than its turn (the person writes in its chat, every bot's chat is busy): the host says which. */}
        {work.state === 'waiting' && <p className="bot-room-wait">{work.text ?? `${work.name} will start this as soon as it is free.`}</p>}
        {/* Live: the turn as its own chat has it, tool cards and the reply as it is written. */}
        {work.state === 'working' && (steps ? <div className="bot-room-steps"><ThreadItems entries={entries} table={false} answerFor={answerFor} view={noView} /></div>
          : <p className="chat-working"><span className="chat-dots" aria-hidden="true"><i /><i /><i /></span>Working…</p>)}
        {!live && did && <details className="ui-how bot-room-did"><summary>What {work.name} did</summary><div className="bot-room-steps"><ThreadItems entries={entries} table={false} answerFor={answerFor} view={noView} /></div></details>}
      </div>
    </div>
  </article>;
}
/** The person's message, with the bots it named picked out. */
function PersonLine({ message, team }: { message: RoomPerson; team: BotTeam<BotView> }) {
  const named = roomMentions(message.text, team.bots); const lead = named && 'bots' in named && message.text.endsWith(named.rest) ? message.text.slice(0, message.text.length - named.rest.length) : '';
  return <div className="chat-message user bot-room-you" data-room-item={message.id}><span className="tr-sr-only">You said:</span>
    <p className="chat-user-text">{lead && <b className="bot-room-at">{lead}</b>}{lead ? message.text.slice(lead.length) : message.text}</p>
    <span className="bot-room-time" title={when(message.at)}>{timeOf(message.at)}</span></div>;
}
function Line({ message, team, room, threads, busy, actions }: { message: RoomMessage; team: BotTeam<BotView>; room: BotRoomView; threads: TeamRoomViewProps['threads']; busy: boolean; actions: RoomActions }) {
  if (message.kind === 'person') return <PersonLine message={message} team={team} />;
  // Read as one sentence: the two pictures say nothing a screen reader needs.
  if (message.kind === 'handoff') return <p className="bot-room-line" data-room-item={message.id}><BotFace bot={faceOf(team, message.from, message.fromName)} size={20} /><span>{message.fromName} handed this to {message.toName}</span><BotFace bot={faceOf(team, message.to, message.toName)} size={20} /></p>;
  if (message.kind === 'note') return <p className="bot-room-line" data-room-item={message.id}>{message.text}</p>;
  const request = room.messages.find((item): item is RoomPerson => item.kind === 'person' && item.id === message.request);
  const going = room.working.some((item) => item.work === message.id); const live = message.state === 'waiting' || message.state === 'working';
  return <WorkBlock work={message} team={team} request={request} thread={threads[message.sessionId]} stoppable={live || going} busy={busy} actions={actions} />;
}

/** The room, drawn from what it is given (the room as read, the bots' threads and the message box's state), so it is tested without a window. */
export function TeamRoomView({ team, pausedAll, room, threads, draft, busy, away = false, newer = false, now, lead, actions, scroller, input, onScroll, onKeyDown }: TeamRoomViewProps) {
  const view = room?.view ?? null; const held = roomHeld(team, pausedAll, view); const count = team.bots.length;
  const messages = view && !view.unreadable && !view.teamsUnread ? view.messages : [];
  // Room work the log does not show (its file or the teams' records cannot be read): still listed by bot, so Stop can be offered.
  const unseen = view ? view.working.filter((item) => !messages.some((message) => message.id === item.work)) : [];
  const namedNow = roomMentions(draft.text, team.bots); const named = new Set(namedNow && 'bots' in namedNow ? namedNow.bots.map((bot) => bot.id) : []);
  let day = '';
  return <section className="bot-main" aria-label="Team room">
    <header className="bot-main-head"><TeamMark size="large" /><div className="bot-main-title"><h2 tabIndex={-1} data-bot-fallback>Team room</h2><p>{roomLine(team, pausedAll)}</p></div>
      {team.paused && <button type="button" className="button secondary" title="Let the whole team work again" {...whileBusy(busy)} onClick={actions.resumeTeam}><Play aria-hidden="true" />Resume the team</button>}</header>
    <div className="bot-room" data-room={team.key}><div className="chat-view">
      <div className="chat-thread" ref={scroller} role="log" aria-label="Team room conversation" aria-live="polite" aria-relevant="additions text" onScroll={(event) => onScroll?.(event.currentTarget)}>
        <div className="bot-col bot-lead bot-room-lead">
          {team.paused && !pausedAll && <p className="ui-banner warning" role="status">The {team.name} team is paused. What its bots were doing was stopped, and they do nothing, their chats included, until you resume the team.</p>}
          {!count ? <div className="bot-intro-top"><TeamMark size="large" /><div><h3>No bots in {team.name} yet</h3>
            <p>Its bots will work in {team.directory}. Start with a team lead: it answers what you ask here and hands work to the others as you add them.</p><p><button type="button" className="button primary" onClick={actions.addBot}><Plus aria-hidden="true" />Add a bot</button></p></div></div>
            : <div className="bot-asks" role="group" aria-label="Ask the team"><span className="bot-asks-lead">Ask the team</span>
              {TEAM_ASKS.map((question) => <button key={question} type="button" className="button secondary small" disabled={Boolean(held)} title={held ?? undefined} {...whileBusy(draft.sending)} onClick={() => actions.ask(question)}>{question}</button>)}</div>}
          {lead}
        </div>
        {/* What could not be read is said, never drawn as an empty room. */}
        {!room?.loaded && !room?.error && <p className="bot-none" role="status">Reading the team room…</p>}
        {room?.error && <div className="ui-banner danger bot-room-trouble" role="alert"><p>The team room could not be read: {room.error}</p><p><button type="button" className="button secondary small" onClick={actions.readAgain}><RotateCcw aria-hidden="true" />Read again</button></p></div>}
        {view?.teamsUnread && <p className="ui-banner warning bot-room-trouble" role="alert">The teams’ records cannot be read, so which room is this team’s is not known and none of it is shown. Start the records again from the notice at the top of this page. Work already under way can still be stopped here.</p>}
        {view?.unreadable && !view.teamsUnread && <div className="ui-banner warning bot-room-trouble" role="alert"><p>The team room’s messages could not be read, so none of them is shown here. The file was left as it is; nothing in it was deleted.</p><p><button type="button" className="button secondary small" onClick={actions.readAgain}><RotateCcw aria-hidden="true" />Read again</button></p></div>}
        {view && !view.unreadable && !view.teamsUnread && count > 0 && !messages.length && <p className="bot-none bot-room-empty">Nothing has been asked here yet. {count === 1 ? `Write to ${team.bots[0].name} below.` : 'Ask the team for something below, or name the bot you want.'}</p>}
        {messages.map((message) => { const key = dayKey(message.at); const first = key !== day; day = key;
          return <div key={message.id} className="bot-room-row">{first && <p className="bot-room-day">{dayLabel(message.at, now)}</p>}<Line message={message} team={team} room={view!} threads={threads} busy={busy} actions={actions} /></div>; })}
        {unseen.map((item) => { const bot = team.bots.find((entry) => entry.id === item.botId); const name = bot?.name ?? 'A bot';
          return <p key={item.work} className="bot-room-line bot-room-going" data-room-work={item.botId}><span>{name} is {item.state === 'waiting' ? 'waiting to start' : 'working on'} a request from this room.</span>
            <button type="button" className="button danger small" data-room-stop={item.botId} aria-label={`Stop ${name}`} {...whileBusy(busy)} onClick={() => actions.stop({ id: item.botId, name })}><Square aria-hidden="true" />Stop</button></p>; })}
        {away && <button type="button" className="chat-latest quiet-button small" onClick={actions.latest}><ArrowDown size={13} aria-hidden="true" />{newer ? 'New messages' : 'Latest'}</button>}
      </div>
      <div className="chat-composer bot-room-composer">
        {draft.error && <p className="chat-notice error" role="alert">{draft.error}</p>}
        {/* Nobody leads the team (or its lead cannot take it now): the message is not lost. Each bot is a way to send it, and a lead can be chosen. */}
        {draft.noLead !== null && <div className="bot-room-nolead" role="group" aria-label="Send it to a bot, or choose a team lead">
          <div className="bot-asks"><span className="bot-asks-lead">Send it to</span>
            {team.bots.map((bot) => { const off = chipOff(bot); return <button key={bot.id} type="button" className="bot-room-pick" data-room-resend={bot.id} disabled={Boolean(off)} title={off ?? `Send your message to ${bot.name}`} aria-label={`Send it to ${bot.name}`} {...whileBusy(draft.sending)} onClick={() => actions.resend(bot)}><BotFace bot={bot} size={20} />{bot.name}</button>; })}
            {!draft.choosing && <button type="button" className="quiet-button small" data-room-lead aria-expanded={false} onClick={() => actions.chooseLead(true)}>Choose a team lead</button>}</div>
          {draft.choosing && <div className="bot-asks"><span className="bot-asks-lead">Who leads the team?</span>
            {team.bots.map((bot) => <button key={bot.id} type="button" className="bot-room-pick" data-room-make-lead={bot.id} aria-label={`Make ${bot.name} the team lead`} {...whileBusy(busy)} onClick={() => actions.makeLead(bot)}><BotFace bot={bot} size={20} />{bot.name}</button>)}
            <button type="button" className="quiet-button small" onClick={() => actions.chooseLead(false)}>Not now</button></div>}
        </div>}
        {held && count > 0 && <p className="chat-notice bot-held" role="status">{held}{team.paused && !pausedAll && <button type="button" className="button secondary small" {...whileBusy(busy)} onClick={actions.resumeTeam}><Play aria-hidden="true" />Resume the team</button>}</p>}
        {/* Add a bot is above, in the room itself: one button of that name in the page. */}
        {!count && <p className="chat-notice bot-held" role="status">This team has no bots yet, so there is nobody to ask.</p>}
        {/* Name a bot: its name goes to the front of the message, where the host reads names; several may be named. */}
        {count > 1 && <div className="bot-room-picks" role="group" aria-label="Name a bot"><span className="bot-asks-lead">Name a bot</span>
          {team.bots.map((bot) => { const off = held ?? chipOff(bot); return <button key={bot.id} type="button" className="bot-room-pick" data-room-name={bot.id} aria-pressed={named.has(bot.id)} disabled={Boolean(off)} title={off ?? (named.has(bot.id) ? `${bot.name} is named: this goes straight to it` : `Send this straight to ${bot.name}`)} aria-label={`Name ${bot.name}`} onClick={() => actions.name(bot)}><BotFace bot={bot} size={20} />{bot.name}</button>; })}</div>}
        <div className="chat-input-row">
          <textarea ref={input} rows={1} value={draft.text} maxLength={MAX_ROOM_TEXT} disabled={Boolean(held)} placeholder={held ?? (count === 1 ? `Message ${team.bots[0].name} (Enter to send, Shift+Enter for a new line)` : 'Message the team (Enter to send, Shift+Enter for a new line)')} aria-label="Message to the team" onChange={(event) => actions.write(event.target.value)} onKeyDown={onKeyDown} />
          <button type="button" className="chat-icon send" aria-label="Send" disabled={Boolean(held) || !draft.text.trim()} {...whileBusy(draft.sending)} onClick={actions.send}><Send size={16} /></button>
        </div>
      </div>
    </div></div>
  </section>;
}

/**
 * The room on the page: reads it as it is shown and whenever the host says bots changed, keeps the message being written
 * by team, sends, stops and answers, follows the newest message only while the person is at the bottom, and keeps the
 * keyboard's place after each action (the message box, when the control that had it is gone).
 */
export function TeamRoom({ team, pausedAll, busy, lead, onAddBot, onResumeTeam, onMakeLead }: { team: BotTeam<BotView>; pausedAll: boolean; busy: boolean; lead?: ReactNode; onAddBot: () => void; onResumeTeam: () => void; onMakeLead: (bot: BotView) => Promise<boolean> }) {
  const key = team.key; const directory = team.directory ?? '';
  const room = useBotRooms((state) => state.rooms[key]); const unread = useBotRooms((state) => state.unread[key] ?? 0);
  const sessionIds = team.bots.map((bot) => bot.chatSessionId).join('\n');
  const threadList = useChatStore(useShallow((state) => (sessionIds ? sessionIds.split('\n') : []).map((id) => state.threads[id])));
  const threads = useMemo(() => Object.fromEntries((sessionIds ? sessionIds.split('\n') : []).map((id, index) => [id, threadList[index]])), [sessionIds, threadList]);
  const [draft, setDraft] = useState<RoomDraft>(() => ({ ...EMPTY_DRAFT, text: roomDrafts.get(key) ?? '' }));
  const scroller = useRef<HTMLDivElement>(null); const input = useRef<HTMLTextAreaElement>(null); const pinned = useRef(true); const lastTop = useRef(0); const [away, setAway] = useState(false); const seenCount = useRef(0); const [newer, setNewer] = useState(false);
  const patch = (change: Partial<RoomDraft>) => setDraft((current) => ({ ...current, ...change }));
  // Another team's room: its own message, nothing said of the last one.
  useEffect(() => { setDraft({ ...EMPTY_DRAFT, text: roomDrafts.get(key) ?? '' }); pinned.current = true; setAway(false); }, [key]);
  useEffect(() => { if (draft.text) roomDrafts.set(key, draft.text); else roomDrafts.delete(key); }, [key, draft.text]);
  // Read as it is shown, and again whenever the host says bots changed (a room's change says so: there is no event of its own).
  useEffect(() => { if (!directory) return; void loadRoom(key, directory); return window.codingHub?.onBotsChanged?.(() => void loadRoom(key, directory)); }, [key, directory]);
  // Looking at it reads its replies: only while the room is really seen (roomShown), as a bot's conversation is (BotTalk), not while another page is shown.
  const page = useWorkspaceStore((state) => state.activeView);
  useEffect(() => { if (unread && roomShown(key)) roomSeen(key); }, [key, unread, page]);
  useEffect(() => { const seen = () => { if (roomShown(key)) roomSeen(key); }; window.addEventListener('focus', seen); return () => window.removeEventListener('focus', seen); }, [key]);
  // The newest message is followed only while the person is at the bottom; scrolled up, what arrives is said by New messages.
  const count = room?.view?.messages.length ?? 0;
  useLayoutEffect(() => { const element = scroller.current; if (element && pinned.current) element.scrollTop = element.scrollHeight; }, [room?.view, threadList]);
  useEffect(() => { if (!away) { seenCount.current = count; setNewer(false); } else if (count > seenCount.current) setNewer(true); }, [away, count]);
  useEffect(() => { const element = scroller.current; if (!element || typeof ResizeObserver === 'undefined') return; return followOnResize(element, pinned, ResizeObserver); }, []);
  useLayoutEffect(() => { const area = input.current; if (!area) return; if (!draft.text) { area.style.height = ''; return; } area.style.height = 'auto'; area.style.height = Math.min(area.scrollHeight, 220) + 'px'; }, [draft.text]);
  /** The control that had the keyboard left with its action (Stop, a bot offered): the message box takes it, not the page. */
  const settle = () => setTimeout(() => { if (focusLost(document.activeElement, document.body)) (input.current && !input.current.disabled ? input.current : document.querySelector<HTMLElement>('.bot-main [data-bot-fallback]'))?.focus({ preventScroll: true }); }, 0);
  /**
   * Sends `text` (the box's, a question's, or the message nobody led with a bot named before it). The box is emptied at
   * once when what goes is its own text, as a chat's is; a message the host did not take goes back in it (unless something
   * else was written meanwhile), with why, so nothing is lost and nothing shows twice.
   */
  const send = async (text: string, fromBox: boolean) => {
    const message = text.trim(); if (!message || draft.sending || !directory) return;
    const written = draft.text; const clears = fromBox || (draft.noLead !== null && written.trim() === draft.noLead);
    patch({ sending: true, error: '', ...(clears ? { text: '' } : {}) }); pinned.current = true; setAway(false);
    const error: RoomRefusal | null = await roomSend(key, directory, message);
    if (error) setDraft((current) => ({ ...current, sending: false, error: error.message, noLead: error.code === 'ROOM_NO_LEAD' ? message : null, choosing: false, text: clears ? current.text || written : current.text }));
    else setDraft((current) => ({ ...EMPTY_DRAFT, text: current.text }));
    settle();
  };
  const actions: RoomActions = {
    // What was said of the last message (why it was refused, the bots offered for it) goes once another is written.
    write: (text) => patch({ text, error: '', noLead: null, choosing: false }),
    send: () => void send(draft.text, true),
    ask: (question) => void send(question, false),
    name: (bot) => { patch({ text: withMention(draft.text, bot, team.bots) }); setTimeout(() => { const area = input.current; if (area) { area.focus(); area.setSelectionRange(area.value.length, area.value.length); } }, 0); },
    stop: (bot) => { if (busy || !directory) return; void roomStop(key, directory, bot.id).then((error) => { if (error) patch({ error: error.message }); else showNotice(`${bot.name} stopped.`); settle(); }); },
    resend: (bot) => { if (draft.noLead !== null) void send(withMention(draft.noLead, bot, team.bots), false); },
    chooseLead: (open) => { patch({ choosing: open }); setTimeout(() => (open ? document.querySelector<HTMLElement>('.bot-room [data-room-make-lead]') : document.querySelector<HTMLElement>('.bot-room [data-room-lead]'))?.focus(), 0); },
    // Its lead chosen, the message is in the box (put back there when it was one of the questions): Enter sends it to the lead. Never sent by itself.
    makeLead: (bot) => void onMakeLead(bot).then((done) => { if (done) { setDraft((current) => ({ ...current, text: current.text || current.noLead || '', noLead: null, choosing: false, error: '' })); showNotice(`${bot.name} leads the ${team.name} team now. Your message is in the box: press Enter to send it.`); } settle(); }),
    addBot: onAddBot, resumeTeam: onResumeTeam, readAgain: () => { if (directory) void loadRoom(key, directory); },
    latest: () => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; pinned.current = true; setAway(false); },
    answer: (sessionId, requestId) => async (allow, allowEdits, answers) => {
      const runId = useChatStore.getState().threads[sessionId]?.runId; if (!runId || !window.codingHub) return;
      const result = await window.codingHub.chat({ action: 'answer', sessionId, runId, requestId, allow, ...(allowEdits ? { allowEdits } : {}), ...(answers ? { answers } : {}) }).catch(() => null);
      if (result?.ok) { chatAnswered(sessionId, requestId, allow); settle(); } else patch({ error: result?.error.message ?? 'The answer could not be delivered.' });
    },
  };
  // Enter sends, Shift+Enter is a new line, and nothing is sent while an IME is composing.
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); actions.send(); } };
  return <TeamRoomView team={team} pausedAll={pausedAll} room={room} threads={threads} draft={draft} busy={busy} away={away} newer={newer} lead={lead} actions={actions} scroller={scroller} input={input}
    onScroll={(element) => { pinned.current = followsBottom(element, lastTop); setAway(!pinned.current); }} onKeyDown={onKeyDown} />;
}
