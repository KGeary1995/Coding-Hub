import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ArrowDown, History, Paperclip, MessageCircleQuestion, MessagesSquare, Mic, Plus, Send, Square, Users, X } from 'lucide-react';
import { listenInto, withSpoken } from '../../runtime/dictation';
import { wireMenu } from '../../runtime/menu-keys';
import { sideQuestion, type ChatEnvelope, type ChatImage, type ChatRequest } from '../../../shared/chat';
import { joinFiles, joinMessages, MAX_FILES, splitFiles } from '../../../shared/attached-files';
import { sendFile, takeFiles } from '../../runtime/attach-files';
import type { ChannelTranscript, ChatReplay, RemoteSide, RunContext } from '../../../shared/remote';
import type { SeatEngine } from '../../../shared/types';
import { applyChatEvent, chatAnswered, chatStarted, chatSuggestionUsed, chatWaiting, chatWorking, holdMessage, retryRemote, useChatStore } from '../../state/chat-store';
import { AGENT, ChainBar, ChannelHistory, WatchOnly, followsBottom, declinesWithMessage, EMPTY, FileChips, joinsReply, SendAgain, type SeatThread, SuggestionBox, TableBar, takesSuggestion, useHint, useMergedThread, useSeatAnswers, WaitingMessage, currentStep, waitsForAnswer, workingText } from './ChatParts';
import { useCommandMenu } from './CommandMenu';
import { RemoteTableSetup, type RemoteTableAccess } from './RemoteTableSetup';
import type { RemoteTables } from '../../../shared/remote-tables';
import { SideQuestion } from './SideQuestion';
import { useRemoteSides } from '../../state/remote-sides';
import { chatCommands, commandStep } from './command-menu-model';
import { TranscriptView } from './TranscriptView';
import { IdleCompact } from './IdleCompact';
import { followSeats, joinNames, seatRun, seatViews, tableSeatIds } from './seat-view';
import { QuoteButton, useQuoteInto } from './Quote';

/**
 * A chat channel that runs on another device's computer: on the phone, and in another computer's tab on the desktop. The
 * same thread, tool cards, approvals and Round Table bar as a local chat (ChatParts), fed by a stream of chat events
 * instead of this window's own runs. `keyOf` keeps each computer's threads apart in the shared chat store.
 */

/** Every message the person sent, from any device, is shown: on the phone none of them was sent from this thread. */
const asSeen = (envelope: ChatEnvelope): ChatEnvelope => envelope.event.type === 'user' ? { ...envelope, event: { ...envelope.event, remote: true } } : envelope;
/** A chat event from the stream, into the shared chat state (a new run starts a new thread). */
export function receiveChat(envelope: ChatEnvelope, keyOf: (sessionId: string) => string = (id) => id) {
  const key = keyOf(envelope.sessionId); const keyed = { ...asSeen(envelope), sessionId: key }; const thread = useChatStore.getState().threads[key];
  // A bot's chat goes on in its thread through its runs, with no line about each (chatStarted's `quiet`).
  if (thread?.runId !== envelope.runId) chatStarted(key, envelope.runId, continuing.has(key) && Boolean(thread?.items.length), undefined, continuing.has(key));
  applyChatEvent(keyed);
}
/** A bot's chat (docs/bots.md, section 22) starts and stops by itself: its next run goes on in the thread shown, which keeps what it had. */
const continuing = new Set<string>();
/** A bot's chat shown while it is stopped: its saved conversation (the computer's transcript) in its thread, kept when it starts again. */
export function showSaved(sessionId: string, history: ChannelTranscript, agent: string) {
  continuing.add(sessionId); if (!history?.messages.length || useChatStore.getState().threads[sessionId]?.items.length) return;
  const saved = `saved:${sessionId}`; chatStarted(sessionId, saved, true, agent); applyChatEvent({ sessionId, runId: saved, event: history });
}
/** A chat's recent events, sent once when the phone starts following it: the thread is rebuilt from them. */
export function receiveReplay(replay: ChatReplay, keyOf: (sessionId: string) => string = (id) => id) {
  if (!replay.runId) return;
  const key = keyOf(replay.sessionId); chatStarted(key, replay.runId, false);
  for (const event of replay.events) applyChatEvent({ ...asSeen({ sessionId: replay.sessionId, runId: replay.runId, event }), sessionId: key });
}

/** Another computer's channels share this window's chat store, so their threads are kept by computer and channel. */
export const linkedChatKey = (computerId: string) => (sessionId: string) => `${computerId}:${sessionId}`;

/** A message being written to a chat here: its words and the images attached to it. */
export interface ChatDraft { text: string; images: ChatImage[] }
const NO_DRAFT: ChatDraft = { text: '', images: [] };
/** The message each chat last sent from this device (by `keyOf` key), for Send again: the thread holds only thumbnails of its images (retryRemote). */
export const lastSent = new Map<string, ChatDraft>();
/**
 * Unsent messages by chat (its `keyOf` key: by computer and channel), kept outside the view (audit #10): the phone draws a
 * chat again for each run (a bot's idle stop, a routine starting it) and each time it is opened, and a send's answer can
 * come after that. The phone also keeps their words on itself (`keepDrafts`), so reopening the app loses none.
 */
const drafts = new Map<string, ChatDraft>(); const draftWatchers = new Set<() => void>();
const watchDrafts = (watch: () => void) => { draftWatchers.add(watch); return () => { draftWatchers.delete(watch); }; };
export const chatDraft = (key: string) => drafts.get(key) ?? NO_DRAFT;
/** Where the phone keeps a chat's unsent words (phone/drafts.ts); none in a linked computer's tab. */
let keepWords: ((key: string, text: string) => void) | null = null;
/** The words not sent yet by chat, as the phone kept them, and where to keep them from now on. */
export function keepDrafts(saved: readonly (readonly [string, string])[], keep: (key: string, text: string) => void) { for (const [key, text] of saved) if (!drafts.has(key)) drafts.set(key, { text, images: [] }); keepWords = keep; }
/** Held messages on their way: no longer held, and not yet known to have arrived. */
const going = new Map<string, ChatDraft>();
/** A message held until a reply ends is kept too, before what is written since, until the computer has it: reopened, both are in the box. */
const keepNow = (key: string) => keepWords?.(key, joinMessages(going.get(key)?.text ?? '', joinMessages(chatWaiting.get(key)?.text ?? '', chatDraft(key).text)));
/** The message held for a chat is on its way: it is no longer held, but kept until `heldWent`. Null when none is. */
export function heldLeaves(key: string): ChatDraft | null { const held = chatWaiting.get(key); if (!held) return null; going.set(key, held); chatWaiting.delete(key); keepNow(key); return held; }
/** The computer took it, or did not: then it is back in the box, before what was written since. */
export function heldWent(key: string, held: ChatDraft, taken: boolean) { if (going.get(key) === held) going.delete(key); if (taken) keepNow(key); else changeDraft(key, (draft) => ({ text: joinMessages(held.text, draft.text), images: [...held.images, ...draft.images] })); }
/** Something written here that reloading would lose, so the phone does not reload itself over it: pictures, a message held until a reply ends, and any words when they are not kept. */
export const hasChatDrafts = () => chatWaiting.size > 0 || going.size > 0 || [...drafts.values()].some((draft) => !keepWords || draft.images.length > 0);
export function changeDraft(key: string, change: (draft: ChatDraft) => ChatDraft) {
  const next = change(chatDraft(key)); if (next.text || next.images.length) drafts.set(key, next); else drafts.delete(key); keepNow(key);
  draftWatchers.forEach((watch) => watch());
}
/**
 * The message the computer took leaves the draft, and only it: words written and images attached while it was on its way
 * stay (the whole box was emptied before). Words changed since are kept whole.
 */
export const draftSent = (key: string, sent: ChatDraft) => changeDraft(key, (draft) => ({ text: draft.text === sent.text ? '' : draft.text, images: draft.images.filter((image) => !sent.images.includes(image)) }));

export interface RemoteChatProps {
  /** `gemini`: a Gemini chat that leads a Round Table (from 1.39); `custom`: a custom agent's ACP chat (phase 2), named by `agentName`; `agentId`: its agent (Hermes takes a message during its reply). */
  sessionId: string; runId: string | null; engine: SeatEngine; running: boolean; agentName?: string; agentId?: string;
  /** Answers `attach` with where the file was kept. */ send: (request: ChatRequest) => Promise<{ path?: string } | null | undefined | void>;
  /** Follows another channel's chat events (every other seat of a Round Table) until the returned function is called; none when they all arrive anyway. */
  follow?: (sessionId: string) => () => void;
  keyOf?: (sessionId: string) => string;
  className?: string;
  /** Opens a Round Table on this chat (the phone, when it may start agents); the error message, or null. */
  openTable?: () => Promise<string | null>;
  /** The tables of the computer this chat runs on, to choose one and its agents; without it (or from an older Trace there) `openTable` adds the other agent. */
  tables?: RemoteTableAccess;
  /** Offers the microphone (the phone, where the browser takes dictation); the words fill the box and are sent with Send. */
  dictation?: boolean;
  /** One + button for attaching images and the Round Table, so a phone's narrow message box keeps its room (the phone). */
  compact?: boolean;
  /** A watch-only phone: this line instead of the message box and the answer buttons (the computer refuses what it would send anyway). */
  watchOnly?: string;
  /** A bot's chat that is not running (docs/bots.md, section 22): a message to it starts it on the computer, then goes to it. */
  wake?: (text: string, images: ChatImage[]) => Promise<void>;
  /** Reads the channel's whole conversation from its CLI's transcript on its computer: offered as "Whole conversation" (none for a custom agent's chat, which has no transcript). */
  transcript?: () => Promise<ChannelTranscript>;
  /** Opens and closes a side question on this chat (on its computer), for a device that may write to it; offered while useRemoteSides says it can be asked. */
  aside?: (open: boolean) => Promise<void>;
  /** What that computer says of side questions on this chat, in its tab on the desktop; the phone keeps it apart from the view (useRemoteSides). */
  sides?: { can: boolean; side: RemoteSide | null };
  /** Reads how full a Claude Code chat's context is and when it last replied, for the offer to compact a long conversation left idle (IdleCompact). */
  context?: () => Promise<RunContext>;
}

const same = (id: string) => id;
/** The thread and the message box while the whole conversation is shown: kept in place, not drawn. */
const HIDDEN = { display: 'none' } as const;
/**
 * A Round Table's bar. On a watch-only phone its buttons are there but turned off (a disabled fieldset), with the line
 * saying why, rather than pressing to nothing: the computer refuses every chat request from such a phone.
 */
export function TableControls({ watchOnly, children }: { watchOnly?: string; children: ReactNode }) {
  if (!watchOnly) return <>{children}</>;
  return <fieldset className="table-locked" disabled aria-describedby="table-watch-only">{children}<p id="table-watch-only" className="chat-watch-only">{watchOnly}</p></fieldset>;
}
export function RemoteChat({ sessionId, runId, engine, running, agentName, agentId, send, follow, keyOf = same, className = '', openTable, tables, dictation = false, compact = false, watchOnly, wake, transcript, context, aside, sides }: RemoteChatProps) {
  const agent = (engine === 'custom' && agentName) || AGENT[engine];
  const [opening, setOpening] = useState(false); const [extras, setExtras] = useState(false);
  /** The phone's + menu (compact) works as every menu does: arrows, Escape back to +, a press outside closes it. */
  const extrasMenu = useRef<HTMLSpanElement>(null); const extrasButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!extras || !extrasMenu.current || !extrasButton.current) return; return wireMenu(extrasMenu.current, extrasButton.current, () => setExtras(false)); }, [extras]);
  const chat = useChatStore((state) => state.threads[keyOf(sessionId)] ?? EMPTY);
  const table = chat.table ?? null;
  // A Round Table's other seats answer here too (as on the computer), each in its own thread: one selector for any number of them.
  const hierarchy = table?.kind === 'hierarchy'; const hiddenKey = table ? tableSeatIds(table, sessionId).join('|') : '';
  const hiddenIds = useMemo(() => hiddenKey ? hiddenKey.split('|') : [], [hiddenKey]);
  const threads = useChatStore(useShallow((state) => hiddenIds.map((id) => state.threads[keyOf(id)] ?? EMPTY)));
  const busy = chatWorking(chat, threads);
  const draftKey = keyOf(sessionId); const { text: full, images } = useSyncExternalStore(watchDrafts, () => chatDraft(draftKey), () => chatDraft(draftKey));
  // The words, and the files after them (attached-files.ts): the draft keeps both as one text, as it is sent.
  const { body: text, files } = useMemo(() => splitFiles(full), [full]);
  const setText = (value: string) => changeDraft(draftKey, (draft) => ({ ...draft, text: joinFiles(value, splitFiles(draft.text).files) }));
  const setFiles = (change: (files: string[]) => string[]) => changeDraft(draftKey, (draft) => { const now = splitFiles(draft.text); return { ...draft, text: joinFiles(now.body, change(now.files)) }; });
  const setImages = (change: (current: ChatImage[]) => ChatImage[]) => changeDraft(draftKey, (draft) => ({ ...draft, images: change(draft.images) }));
  const [error, setError] = useState(''); const [sending, setSending] = useState(false);
  /** A message written during the reply of an agent that answers one message at a time (Gemini, a custom agent): held on this device and sent once that reply has ended, as on the computer (chatWaiting). */
  const [waiting, setWaiting] = useState(() => chatWaiting.get(draftKey) ?? null);
  const hold = (next: ChatDraft | null) => { if (next) chatWaiting.set(draftKey, next); else chatWaiting.delete(draftKey); keepNow(draftKey); setWaiting(next); };
  const [viewing, setViewing] = useState<string | null>(null); const [whole, setWhole] = useState(false);
  /** A long Claude chat left idle is offered a compact first: its size and last reply are read from the computer whenever it comes to rest. */
  const [reading, setReading] = useState<RunContext>(null); const resting = running && runId !== null && !chat.busy && !table && engine === 'claude';
  useEffect(() => { setReading(null); if (!context || !resting) return; let current = true; void context().then((found) => { if (current) setReading(found); }, () => {}); return () => { current = false; }; }, [resting, runId, chat.busy]);
  const scroller = useRef<HTMLDivElement>(null); const pinned = useRef(true); const lastTop = useRef(0); const [away, setAway] = useState(false); const file = useRef<HTMLInputElement>(null); const input = useRef<HTMLTextAreaElement>(null);
  /** Words quoted from a reply join the message box below what is written, as on the computer (Quote.tsx). */
  const root = useRef<HTMLDivElement>(null); const { quote, note } = useQuoteInto(input, text, setText);
  // Every seat's events are followed while the table is open.
  useEffect(() => follow && hiddenIds.length ? followSeats(follow, hiddenIds) : undefined, [hiddenKey, follow]);
  /** The side question open on this chat, its thread, and a question typed as `/btw …` that waits for the copy to run. */
  const kept = useRemoteSides((state) => state.bySession[sessionId]); const asks = sides ?? kept; const side = aside ? asks?.side ?? null : null; const asideable = Boolean(aside && asks?.can && !table);
  const sideThread = useChatStore((state) => side ? state.threads[keyOf(side.id)] ?? EMPTY : EMPTY); const [first, setFirst] = useState<{ question: string; /** The stopped side chat it was asked over, if one was still shown: not the one it is for. */ over?: string; /** Written on while it was sent, so it stayed in the box, as it is now. */ stayed?: true } | null>(null);
  const pending = first && side && side.id !== first.over ? first.question : '';
  useEffect(() => follow && side?.id ? follow(side.id) : undefined, [side?.id, follow === undefined]);
  const openSide = async (question = '') => {
    setError(''); setFirst(question ? { question, ...(side?.status === 'exited' ? { over: side.id } : {}) } : null); if (side && side.status !== 'exited' || !aside) return true;
    try { await aside(true); return true; } catch (e) { setFirst(null); setError((e as Error).message); return false; }
  };
  // The copy could not start: its panel says why, and the question goes back in the box. Not while it is still there: the panel can say so before the computer has answered. Nor twice: written on meanwhile, it stayed there.
  useEffect(() => { if (!pending || sending || side?.status !== 'exited') return; setFirst(null); changeDraft(draftKey, (draft) => ({ ...draft, text: first?.stayed && sideQuestion(draft.text) !== null ? draft.text : joinMessages(`/btw ${pending}`, draft.text) })); }, [pending, sending, side?.status]);
  const askSide = async (request: ChatRequest) => { try { await send(request); return null; } catch (e) { return (e as Error).message; } };
  const [listening, setListening] = useState(false); const stopListening = useRef<(() => void) | null>(null);
  useEffect(() => () => stopListening.current?.(), []);
  const listen = () => {
    if (stopListening.current) { stopListening.current(); return; }
    const before = text; setError(''); setListening(true);
    listenInto(stopListening, (spoken) => setText(withSpoken(before, spoken)), (failure) => { setListening(false); if (failure) setError(failure); });
  };
  const views = useMemo(() => table ? seatViews(table, engine, { builderWorking: 'The builder', plannerWorking: 'The planner', plannerColour: 'claude' }, sessionId) : [], [table, engine, sessionId]);
  const sources: SeatThread[] = table ? views.map((seat) => ({ seat, thread: seat.lead ? chat : threads[hiddenIds.indexOf(seat.id)] ?? EMPTY })) : [{ seat: { id: sessionId, engine, lead: true, name: agent, working: agent, duties: [], driver: false, colour: engine }, thread: chat }];
  const entries = useMergedThread(sources);
  useLayoutEffect(() => { const element = scroller.current; if (element && pinned.current) element.scrollTop = element.scrollHeight; }, [chat, entries, whole]);
  const live = running && runId !== null; const wakes = !live && Boolean(wake); const writable = live || wakes;
  const act = async (request: ChatRequest) => { setError(''); try { await send(request); return true; } catch (e) { setError((e as Error).message); return false; } };
  /** Requests Claude is waiting on here (not at a table): a message written now declines them, saying why, as on the computer. */
  const declining = !table && declinesWithMessage(engine) && live ? chat.items.filter((item) => item.kind === 'permission' && !item.answer).map((item) => item.id) : [];
  /** Slash commands (command-menu-model.ts): listed in a chat of its own, not at a Round Table. /clear is greyed with why (the computer refuses it from here). */
  const commanding = live && !table;
  const commands = useMemo(() => commanding ? chatCommands({ engine, agent, reported: chat.commands, aside: asideable, remote: true }) : [], [commanding, engine, agent, chat.commands, asideable]);
  /** A line under the box about a command (one that works only on the computer, chosen); gone once the message changes. */
  const [commandNote, setCommandNote] = useState(''); useEffect(() => setCommandNote(''), [text]);
  const [sendingFile, setSendingFile] = useState(false);
  /** `again`: a held message or Send again's, sent as written (with its images); the box is left as it is. Whether the computer took it. */
  const submit = async (again?: ChatDraft): Promise<boolean> => {
    // Enter waits as the Send button does: the file belongs to this message.
    if (!again && sendingFile) return false;
    // The box stays open while it goes: only this version leaves it once taken, even if the view was drawn again meanwhile.
    const submitted = again ?? { text: full, images }; const message = submitted.text.trim(); const attached = submitted.images; const finish = () => { if (!again) draftSent(draftKey, submitted); };
    if (wakes && wake) { if (sending || (!message && !attached.length)) return false; setSending(true); setError(''); pinned.current = true; try { await wake(message, attached); finish(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setSending(false); } }
    if (!live || sending || (!message && !attached.length)) return false;
    // Trace's commands and the greyed ones, which stay in the box with why; the rest go as written.
    const step = commanding ? commandStep(message, commands, chat.busy, attached.length > 0) : { kind: 'send' as const };
    if (step.kind === 'refuse') { setError(step.why); return false; }
    if (step.kind === 'compact') { setSending(true); pinned.current = true; const done = await act({ action: 'compact', sessionId, runId: runId! }); if (done) finish(); setSending(false); return done; }
    // `/btw <question>` is asked on the side, beside a reply too, not in this conversation.
    const btw = asideable && !attached.length ? sideQuestion(message) : null;
    if (btw !== null) { setSending(true); const opened = await openSide(btw); if (opened) { finish(); if (!again && sideQuestion(chatDraft(draftKey).text) !== null) setFirst((current) => current && { ...current, stayed: true }); } setSending(false); return opened; }
    // Gemini and other custom agents answer one message at a time: one written during a reply is held, joined with any held before it, and sent once the reply has ended (below).
    if (chat.busy && !table && !joinsReply(engine, agentId)) { hold(holdMessage(chatWaiting.get(draftKey) ?? null, message, attached)); setError(''); finish(); return true; }
    setSending(true); pinned.current = true;
    if (declining.length && !attached.length && !splitFiles(message).files.length) {
      let sent = false; for (const requestId of declining) if (await act({ action: 'answer', sessionId, runId: runId!, requestId, allow: false, reason: message })) { sent = true; chatAnswered(keyOf(sessionId), requestId, false); }
      if (sent) finish(); setSending(false); return sent;
    }
    // The message appears when the computer passes it back, so the thread shows what the agent actually received.
    const sent = await act(table ? { action: 'table-send', sessionId, runId: runId!, text: message, images: attached } : { action: 'send', sessionId, runId: runId!, text: message, images: attached });
    if (sent) { finish(); lastSent.set(draftKey, { text: message, images: attached }); }
    setSending(false); return sent;
  };
  /** The held message goes once the reply has ended, whatever ended it (Stop too); one the computer did not take, or a chat no longer running, gives it back to the box. */
  useEffect(() => {
    const held = chat.busy ? null : heldLeaves(draftKey); if (!held) return; setWaiting(null);
    if (live && !sending) void submit(held).then((taken) => heldWent(draftKey, held, taken)); else heldWent(draftKey, held, false);
  }, [waiting, chat.busy, live]);
  // Steady across renders, so a message that did not change is not drawn again (sameItem); an approval goes to the run of the seat it came from.
  const answerSeat = useSeatAnswers(async (seatId, requestId, allow, allowEdits, answers) => {
    const target = seatId === sessionId ? runId : table ? seatRun(table, seatId) : undefined; if (!target) return;
    if (await act({ action: 'answer', sessionId: seatId, runId: target, requestId, allow, ...(allowEdits ? { allowEdits } : {}), ...(answers ? { answers } : {}) })) chatAnswered(keyOf(seatId), requestId, allow);
  });
  /**
   * Enter sends, Shift+Enter is a new line, as in a chat on the computer; with a mouse only (another computer's tab):
   * on a phone's keyboard Enter stays a new line, as the Send button is beside it.
   */
  /** The suggested next message, as on the computer: while this chat rests on its own and the box is empty. */
  const suggestion = live && !chat.busy && !table && !full && !images.length && !listening ? chat.suggestion ?? null : null;
  const takeSuggestion = () => { if (!suggestion) return; setText(suggestion.text); chatSuggestionUsed(keyOf(sessionId)); requestAnimationFrame(() => { const area = input.current; if (area) { area.focus(); area.setSelectionRange(area.value.length, area.value.length); } }); };
  const command = useCommandMenu(text, setText, input, commands, setCommandNote);
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (command.onKey(event)) return; if (takesSuggestion(event, !full, Boolean(suggestion))) { event.preventDefault(); takeSuggestion(); return; } if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && window.matchMedia?.('(pointer: fine)').matches) { event.preventDefault(); void submit(); } };
  // The box grows with what is written, up to a limit, as on the computer.
  useLayoutEffect(() => { const area = input.current; if (area) { area.style.height = 'auto'; area.style.height = Math.min(area.scrollHeight + area.offsetHeight - area.clientHeight, 220) + 'px'; } }, [text]);
  const stop = () => { if (!runId) return; void act(table ? { action: 'table-stop', sessionId, runId } : { action: 'interrupt', sessionId, runId }); };
  /** Any file: a picture as a picture, another sent to the computer first, which says where it kept it. */
  const attach = async (chosen: Blob[]) => {
    setError(''); setSendingFile(true);
    const taken = await takeFiles(chosen, (item) => sendFile(item, (name, data) => { if (!live || !runId) throw new Error('Files can be attached once this chat runs. Send a message first.'); return send({ action: 'attach', sessionId, runId, name, data }); }));
    setSendingFile(false); if (taken.images.length) setImages((current) => [...current, ...taken.images].slice(0, 10)); if (taken.files.length) setFiles((current) => [...new Set([...current, ...taken.files])].slice(0, MAX_FILES)); if (taken.problem) setError(taken.problem);
  };
  const workers = table ? views.filter((view) => view.lead ? chat.busy : threads[hiddenIds.indexOf(view.id)]?.busy).map((view) => view.working) : [agent];
  /** As the desktop's working line: a request waiting for the person, else the step under way (ChatParts' workingText). */
  const waitingSeats = sources.filter(({ thread }) => waitsForAnswer(thread)).map(({ seat }) => seat.working); const waitingAnswer = waitingSeats.length > 0;
  const step = sources.map(({ seat, thread }) => (seat.lead ? chat.busy : thread.busy) ? currentStep(thread) : null).find(Boolean) ?? null;
  const everyone = views.length > 2 ? `all ${views.length} agents` : joinNames(views.map((view) => view.name));
  /** The message box's hint, then shorter forms for a narrow tile or the phone (useHint). */
  const placeholder = useHint(input, wakes ? [`Message ${agent}`] : !live ? ['Not running'] : hierarchy ? (table?.chain?.step === 'plan-review' ? ['Say what to change in the plan, or Approve plan', 'What to change in the plan', 'Plan changes'] : ['Give the Round Table a task', 'Give it a task']) : table ? [`Message ${everyone}, or start with @name for one`, `Message ${everyone}`, views.length > 2 ? 'Message all' : 'Message both'] : declining.length ? ['Or write here to decline and say why', 'Decline and say why', 'Say why'] : chat.busy ? (joinsReply(engine, agentId) ? [`${agent} is working. Send to add to its reply.`, 'Send to add to its reply', 'Add to its reply'] : [`${agent} is working. You can write your next message.`, 'Write your next message', 'Next message']) : [`Message ${agent}`]);

  /** A reply that ended in an error, in a chat of its own with an empty box: Send again sends what this device last sent, once more. */
  const retry = live && !busy && !table && !full && !images.length ? retryRemote(chat.items, lastSent.get(draftKey)) : null;
  const [choosing, setChoosing] = useState<RemoteTables | null>(null);
  const startTable = async () => {
    setOpening(true); setError('');
    try {
      const listed = tables ? await tables.read() : null; if (listed?.tables.length) { setChoosing(listed); return; }
      const failure = openTable ? await openTable() : 'That computer’s Round Tables could not be read.'; if (failure) setError(failure);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'That computer’s Round Tables could not be read.'); } finally { setOpening(false); }
  };
  const tableWords = tables ? 'Round Table: add agents' : `Round Table: add ${engine === 'claude' ? 'Codex' : 'Claude'}`;
  const attachButton = <button type="button" className="chat-icon" aria-label="Attach files or take a photo" disabled={!writable} onClick={() => file.current?.click()}><Paperclip size={18} /></button>;
  const tableButton = (openTable || tables) && !table && live ? <button type="button" className="chat-icon" aria-label={tableWords} title={opening ? 'Opening…' : tables ? tableWords : `Round Table: bring ${engine === 'claude' ? 'Codex' : 'Claude Code'} into this conversation`} disabled={opening} onClick={() => void startTable()}><Users size={18} /></button> : null;
  return <WatchOnly.Provider value={watchOnly ?? null}><div ref={root} className={`chat-view remote-chat ${className} ${table ? 'at-table' : ''}${watchOnly ? ' watch-only' : ''}`}>
    {table && runId && <TableControls watchOnly={watchOnly}>
      {hierarchy ? <ChainBar table={table} busy={busy} plannerName="The planner" builderName="The builder" onRequest={(request) => void act({ ...request, sessionId, runId })} />
        : <TableBar leadEngine={engine} table={table} busy={busy} onRequest={(request) => void act({ ...request, sessionId, runId })} />}
    </TableControls>}
    {/* The whole conversation (the CLI's transcript, back before restarts) in the place of the thread and box; they stay as they were underneath. */}
    {transcript && !whole && <div className="chat-tools"><button type="button" className="quiet-button small" title={`The whole conversation, including what was said before restarts`} onClick={() => setWhole(true)}><History size={13} aria-hidden="true" />Whole conversation</button></div>}
    {transcript && whole && <><TranscriptView agent={agent} load={transcript} /><div className="chat-composer"><button type="button" className="button secondary" onClick={() => setWhole(false)}>Back to the chat</button></div></>}
    <div className="chat-thread" style={whole ? HIDDEN : undefined} ref={scroller} role="log" aria-label="Conversation" aria-live="polite" onScroll={(event) => { pinned.current = followsBottom(event.currentTarget, lastTop); setAway(!pinned.current); }}>
      {!entries.length && <div className="chat-empty"><MessagesSquare aria-hidden="true" />{live || wakes ? <><strong>No messages yet</strong><p>Ask {agent} anything. The conversation is the same one as on the computer.</p></> : <><strong>This chat is not running</strong><p>Start it to write to it.</p></>}</div>}
      <ChannelHistory entries={entries} away={away} onEarlier={() => { pinned.current = false; setAway(true); }} table={table !== null} answerFor={answerSeat} view={setViewing} />
      {retry && <SendAgain retry={retry} onSend={() => void submit(retry)} />}
      {busy && <p className={`chat-working${waitingAnswer ? ' waiting' : ''}`} aria-live="polite">{!waitingAnswer && <span className="chat-dots" aria-hidden="true"><i /><i /><i /></span>}{workingText(waitingAnswer ? waitingSeats : workers, step, Boolean(table), waitingAnswer)}</p>}
      {/* Scrolled up to read: one press back to the newest message, where new content follows again (1.31.2). */}
      {away && <button type="button" className="chat-latest quiet-button small" onClick={() => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; pinned.current = true; setAway(false); }}><ArrowDown size={13} aria-hidden="true" />Latest</button>}
    </div>
    {side && !whole && <SideQuestion key={side.id} side={side} agent={side.agent} thread={sideThread} touch={compact} first={pending} onFirst={() => setFirst(null)} onAdd={(message) => void submit({ text: message, images: [] })} actions={{
      ask: (question) => side.runId ? askSide({ action: 'send', sessionId: side.id, runId: side.runId, text: question, images: [] }) : Promise.resolve('The side chat is still starting.'),
      stop: () => { if (side.runId) void askSide({ action: 'interrupt', sessionId: side.id, runId: side.runId }); },
      close: () => { setFirst(null); void aside?.(false).catch((e: Error) => setError(e.message)); },
      answer: async (requestId, allow, answers) => { if (!side.runId) return null; const why = await askSide({ action: 'answer', sessionId: side.id, runId: side.runId, requestId, allow, ...(answers ? { answers } : {}) }); if (!why) chatAnswered(keyOf(side.id), requestId, allow); return why; },
    }} />}
    {watchOnly ? <p className="chat-watch-only" role="note" style={whole ? HIDDEN : undefined}>{watchOnly}</p> : <form className="chat-composer" style={whole ? HIDDEN : undefined} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {images.length > 0 && <ul className="chat-attachments" aria-label="Attached images">{images.map((image, index) => <li key={index}><img src={`data:${image.mediaType};base64,${image.data}`} alt={`Attached image ${index + 1}`} /><button type="button" aria-label={`Remove image ${index + 1}`} onClick={() => setImages((current) => current.filter((_, i) => i !== index))}><X size={11} /></button></li>)}</ul>}
      <FileChips files={files} onRemove={(path) => setFiles((current) => current.filter((item) => item !== path))} />
      {sendingFile && <p className="chat-notice" role="status">Sending the file to the computer…</p>}
      {error && <p className="chat-notice error" role="alert">{error}</p>}
      {note && <p className="chat-notice" role="status">{note}</p>}
      {commandNote && <p className="chat-notice" role="status">{commandNote}</p>}
      {waiting && <WaitingMessage agent={agent} waiting={waiting} onTakeBack={() => { changeDraft(draftKey, (draft) => ({ text: joinMessages(waiting.text, draft.text), images: [...waiting.images, ...draft.images] })); hold(null); }} />}
      {reading && resting && runId && <IdleCompact sessionId={draftKey} runId={runId} usage={{ context: { used: reading.used, limit: 0 }, lastReply: reading.lastReply }} onCompact={() => act({ action: 'compact', sessionId, runId })} />}
      {command.list}
      <div className="chat-input-row">
        {!compact && tableButton}
        {!compact && asideable && !side && <button type="button" className="chat-icon" aria-label="Side question" title={`Side question: ask ${agent} something about this conversation without adding it (or type /btw and the question)`} onClick={() => void openSide()}><MessageCircleQuestion size={16} /></button>}
        {compact && <span className="chat-extras"><button ref={extrasButton} type="button" className="chat-icon" aria-label="Attach or add an agent" aria-expanded={extras} aria-haspopup="menu" disabled={!writable} onClick={() => setExtras((open) => !open)}><Plus size={18} /></button>
          {extras && <span ref={extrasMenu} className="chat-extras-menu" role="menu" aria-label="Attach or add an agent"><button type="button" role="menuitem" className="quiet-button" onClick={() => { setExtras(false); file.current?.click(); }}><Paperclip size={16} aria-hidden="true" />Attach files</button>
            {asideable && !side && <button type="button" role="menuitem" className="quiet-button" onClick={() => { setExtras(false); void openSide(); }}><MessageCircleQuestion size={16} aria-hidden="true" />Side question</button>}
            {tableButton && <button type="button" role="menuitem" className="quiet-button" disabled={opening} onClick={() => { setExtras(false); void startTable(); }}><Users size={16} aria-hidden="true" />{tableWords}</button>}</span>}</span>}
        <input ref={file} type="file" multiple hidden onChange={(event) => { void attach([...(event.target.files ?? [])]); event.target.value = ''; }} />
        {dictation && <button type="button" className={`chat-icon mic${listening ? ' listening' : ''}`} aria-label="Speak a message" aria-pressed={listening} title={listening ? 'Listening… tap to stop' : 'Speak a message'} disabled={!live} onClick={listen}><Mic size={18} /></button>}
        <SuggestionBox suggestion={suggestion} onUse={takeSuggestion}><textarea ref={input} rows={1} value={text} disabled={!writable} placeholder={listening ? 'Listening… tap the microphone to stop' : suggestion ? '' : placeholder} aria-label={table ? 'Message to the Round Table' : `Message to ${agent}`} {...command.combo} onChange={(event) => { setText(event.target.value); if (event.target.value) chatSuggestionUsed(keyOf(sessionId)); }} onKeyDown={onKey} /></SuggestionBox>
        {!compact && attachButton}
        {/* While agents work, Stop stays beside the box, and Send joins it once something is written or attached (before 1.31.2
            Send took Stop's place as soon as anything was typed, so a reply could not be stopped while writing the next message). */}
        {/* At a table the bar's Stop is the one, as on the desktop (1.72). */}
        {busy && !table && <button type="button" className="chat-icon stop" aria-label={`Stop ${agent}'s reply`} onClick={stop}><Square size={16} /></button>}
        {(!busy || table || full.trim() || images.length > 0) && <button type="submit" className="chat-icon send" aria-label="Send" disabled={!writable || sending || sendingFile || (!full.trim() && !images.length)}><Send size={18} /></button>}
      </div>
    </form>}
    {choosing && tables && <RemoteTableSetup sessionId={sessionId} tables={choosing} lead={{ engine, ...(agentId ? { agent: agentId } : {}) }} leadName={agent} onOpen={tables.open} onClose={() => setChoosing(null)} />}
    {!watchOnly && <QuoteButton root={root} onQuote={quote} disabled={!live} />}
    {viewing && <div className="phone-image" role="dialog" aria-label="Image"><button type="button" className="button secondary" onClick={() => setViewing(null)}>Close</button><img src={viewing} alt="The attached image, full size" /></div>}
  </div></WatchOnly.Provider>;
}
