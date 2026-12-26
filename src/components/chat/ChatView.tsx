import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ArrowDown, Paperclip, MessageCircleQuestion, MessagesSquare, Send, Settings2, ShieldCheck, Square, Users, X } from 'lucide-react';
import { sideQuestion, type ChatImage } from '../../../shared/chat';
import { joinFiles, joinMessages, MAX_FILES, splitFiles } from '../../../shared/attached-files';
import { pathHere, sendFile, takeFiles } from '../../runtime/attach-files';
import type { Session } from '../../../shared/types';
import { hiddenSeatIds } from '../../../shared/table-seats';
import { chatAnswered, chatBusy, chatDrafts, chatFailed, chatRested, chatSent, chatWaiting, holdMessage, chatSuggestionUsed, chatWorking, retryMessage, seatOwner, useChatStore } from '../../state/chat-store';
import { useBotWindow } from '../../state/bot-window';
import { seatsOf, useWorkspaceStore } from '../../state/workspace-store';
import { seatLabels } from '../../state/hierarchy-state';
import { useHubStore } from '../../state/hub-store';
import { IdleCompact } from './IdleCompact';
import { lookOf, useAgentLook, useAgentStore } from '../../state/agent-store';
import { channelToday } from '../../state/channel-state';
import { channelDirectory } from '../../state/channel-names';
import { useModelMention } from './MentionModels';
import { ModelMenu } from './ModelMenu';
import { useCommandMenu } from './CommandMenu';
import { chatCommands, commandStep } from './command-menu-model';
import { newConversation } from '../../runtime/new-conversation';
import { reviveChat } from '../../runtime/revive-chat';
import { HERMES_COMMANDS_NOTE, isHermesChat } from '../../../shared/hermes';
import { agentsToSeatChecked, archiveFindings, forgetTable, hierarchyDetached, leadAnswers, reopenTable, seatAgents, TABLE_FULL, tableClosedFor, tableRequest } from '../../runtime/round-table';
import { undoNoteSent, withUndoNote } from '../../state/undo-store';
import { PERMISSION_LABEL, levelsFor, permissionHelp, setPermissions } from '../../runtime/permissions';
import type { PermissionLevel } from '../../../shared/types';
import { permissionLevel } from '../../../shared/schemas';
import { AGENT, approvesPlan, type BarSeat, ChainBar, ChannelHistory, CloseTable, currentStep, emptyThread, useFollowOnResize, followsBottom, FullAccessConfirm, type ChainSeat, declinesWithMessage, EMPTY, FileChips, joinsReply, modelName, refocus, SeatDots, SeatShow, seatState, seatTone, type SeatThread, SendAgain, SuggestionBox, TableBar, takesSuggestion, ThreadItems, type ThreadEntry, useHint, useMergedThread, useSeatAnswers, WaitingMessage, waitsForAnswer, workingText } from './ChatParts';
import { isAgentConfig, seatEngineOf } from '../../../shared/types';
import { joinNames, seatViews, tableSeatIds, withShades, type SeatView } from './seat-view';
import { TableSetup } from './TableSetup';
import { QuoteButton, useQuoteInto } from './Quote';
import type { SetupMode } from './table-setup-model';
import { SideChat } from './SideChat';
import { useSideChats } from '../../state/side-chats';
import { askAside, canAskAside } from '../../runtime/side-chat';
import { useRoom } from '../../runtime/finish-channel';

const live = (session: Session | null | undefined) => session?.status === 'running' || session?.status === 'starting';
/**
 * A bot's chat on the Bots page (docs/bots.md, section 22), which the host runs: no channel, so what needs one is not
 * offered (Add agents, a side question, the permissions control: its level is the bot's, in its settings), /clear is the
 * host's, a message wakes it while it is stopped, and the page's intro leads its thread.
 */
export interface BotChatOptions {
  /** The bot's name: its chat is its own ("Message Scout", "Scout is working"), whichever agent runs it. */ name?: string;
  /** Above the messages, in the same scroll: the bot's intro, with questions that send as they are pressed. */ lead?: (ask: (text: string) => void) => ReactNode;
  /**
   * The chat is not running: a message starts it (the host resumes its conversation) and goes to it. `error`: why not;
   * `queued`: it waits for a free chat (every bot chat is busy), and goes by itself.
   */
  wake?: (text: string, images: ChatImage[]) => Promise<{ error?: string; queued?: boolean }>;
  /** A reply is under way, as the host knows it (a routine's turn, a message from a phone or Discord): Stop and the working line show for it too. */ busy?: boolean;
  /** /clear: its chat stops and its next message starts a new conversation. Why not, or null. */ newConversation: () => Promise<string | null>;
  /** Whether the person is writing in it (the hold that keeps routines out). */ onWriting?: (writing: boolean) => void;
  /** Nothing may be sent now (the bot or its team is paused): why, and what resumes it. */ held?: { reason: string; action?: ReactNode };
  /** Draws the thread in parts of its own (a Team room turn folded into one line: docs/bots.md, section 23); `draw` draws entries as the thread does. */ fold?: (entries: ThreadEntry[], draw: (entries: ThreadEntry[]) => ReactNode) => ReactNode;
}
/** The seats of a saved table that is not open, the lead first, named as the table names them. */
function savedViews(sessions: Session[], leadId: string): SeatView[] {
  const hierarchy = sessions.find((item) => item.id === leadId)?.roundTable?.kind === 'hierarchy'; const labels = seatLabels(sessions, leadId);
  return withShades(seatsOf(sessions, leadId).map(({ seat, session }, index) => {
    const engine = session ? seatEngineOf(session.config) : 'claude' as const; const duties = hierarchy ? seat.duties ?? [] : []; const name = labels[index].name;
    return { id: seat.session, engine, lead: seat.session === leadId, name, working: name, duties, driver: false, colour: duties.includes('plan') ? 'planner' as const : engine };
  }));
}

/**
 * A chat channel: Claude Code's, Codex's or (leading a Round Table, from 1.39) Gemini's conversation drawn by Trace, with the person's images in the thread, formatted
 * replies, tool calls as cards with their results, and approvals as buttons. The CLI runs in structured mode in the
 * channel's folder with the channel's account, rules, memory and tools, as a terminal channel does. A chat that leads a
 * Round Table shows every agent at it in one thread, each labelled, and sends the person's messages to all of them. Its
 * other seats have no tile: this one shows how each is doing, starts them again when they stopped, can show a seat's own
 * conversation, and opens the setup panel to change the seats.
 */
export function ChatView({ session, bot }: { session: Session; bot?: BotChatOptions }) {
  const chat = useChatStore((state) => state.threads[session.id] ?? EMPTY);
  const table = chat.table ?? null; const record = session.roundTable;
  /** A hierarchy table's seats take their steps in one thread: the planner and reviewers' messages join the builder's. */
  const hierarchy = table?.kind === 'hierarchy' || record?.kind === 'hierarchy';
  /** Every other seat while the table is open, or saved (after a restart, or while a seat is stopped), each once. */
  const hiddenKey = (table ? tableSeatIds(table, session.id) : record ? hiddenSeatIds(record, session.id) : []).join('|');
  const hiddenIds = useMemo(() => hiddenKey ? hiddenKey.split('|') : [], [hiddenKey]);
  // One selector for a variable number of seats (hooks cannot be called in a loop): arrays compared element by element, so only a seat that changed draws this again.
  const threads = useChatStore(useShallow((state) => hiddenIds.map((id) => state.threads[id] ?? EMPTY)));
  const hidden = useWorkspaceStore(useShallow((state) => hiddenIds.map((id) => state.sessions.find((item) => item.id === id && item.id !== session.id) ?? null)));
  /** This run's latest usage: its size and when Claude last replied (IdleCompact). */
  const idleUsage = useHubStore((state) => session.runId ? state.usage.find((record) => record.runId === session.runId) : undefined);
  const tokens = useHubStore(useShallow((state) => [session.id, ...hiddenIds].map((id) => channelToday(id, state.usage).tokens)));
  /** Whether each seat has any usage recorded: a Gemini CLI seat has none until its conversation's first request is read. */
  const measured = useHubStore(useShallow((state) => [session.id, ...hiddenIds].map((id) => state.usage.some((record) => record.sessionId === id))));
  /** This chat sits at another channel's table: it is written to from there. */
  const seatedAt = useChatStore((state) => seatOwner(state.threads, session.id));
  const room = useRoom(); const rootDirectory = useWorkspaceStore((state) => state.rootDirectory);
  const engine = seatEngineOf(session.config); const agentId = session.config.engine === 'custom' ? session.config.agentId : undefined;
  const permissions: PermissionLevel = isAgentConfig(session.config) ? permissionLevel(session.config) : 'ask';
  // A custom agent by its own name (custom agents, phase 2).
  const look = useAgentLook(session.config.engine === 'custom' ? session.config.agentId : ''); const agents = useAgentStore((state) => state.agents);
  const agent = bot?.name ?? (engine === 'custom' ? look.name : AGENT[engine]);
  const running = session.status === 'running' && session.runId !== null && chat.runId === session.runId;
  /**
   * A bot's chat that is not running takes a message all the same: the host starts it (`bot.wake`); a paused bot's takes
   * none. While it starts too, so the box keeps the keyboard: a message written then goes once it runs.
   */
  const wakes = !running && Boolean(bot?.wake) && !bot?.held;
  /** An ordinary chat that is stopped, or on its way up, takes a message too: it starts the chat (reviveChat). One at a Round Table is started by hand, as its seats start with it. */
  const revives = !bot && !running && !record && !table && !seatedAt && session.status !== 'running'; const [reviving, setReviving] = useState(false);
  const writable = (running || wakes || revives) && !bot?.held;
  const starting = (Boolean(bot) || revives) && session.status === 'starting';
  const busy = chatWorking(chat, threads) || Boolean(bot?.busy && running);
  // The message being written is kept by channel (chatDrafts), so maximising the tile or opening another page loses none of it.
  // `full`: the words and the files after them (attached-files.ts), as sent and kept; `text`: the words alone, as the box shows them.
  const [full, setFull] = useState(() => chatDrafts.get(session.id)?.text ?? ''); const { body: text, files } = useMemo(() => splitFiles(full), [full]);
  const setText = (next: string) => setFull((current) => joinFiles(next, splitFiles(current).files)); const setFiles = (change: (files: string[]) => string[]) => setFull((current) => { const now = splitFiles(current); return joinFiles(now.body, change(now.files)); });
  const [images, setImages] = useState<ChatImage[]>(() => chatDrafts.get(session.id)?.images ?? []); const [error, setError] = useState('');
  useEffect(() => { if (full || images.length) chatDrafts.set(session.id, { text: full, images }); else chatDrafts.delete(session.id); bot?.onWriting?.(Boolean(full.trim() || images.length)); }, [session.id, full, images]);
  /** Full access asks once more before it applies: it reaches a running agent at once, and every seat at its table. */
  const [confirmFull, setConfirmFull] = useState(false);
  /** A message written during the reply of an agent that answers one message at a time: it goes once that reply has ended (chatWaiting). */
  const [waiting, setWaiting] = useState(() => chatWaiting.get(session.id) ?? null);
  const hold = (next: { text: string; images: ChatImage[] } | null) => { if (next) chatWaiting.set(session.id, next); else chatWaiting.delete(session.id); setWaiting(next); };
  const [viewing, setViewing] = useState<string | null>(null);
  /** The seat whose own conversation the thread shows instead of the table's; the setup panel, when open. */
  const [shown, setShown] = useState<string | null>(null); const [setup, setSetup] = useState<SetupMode | null>(null);
  const scroller = useRef<HTMLDivElement>(null); const pinned = useRef(true); const lastTop = useRef(0); const [away, setAway] = useState(false);
  /** How many messages there were when the person scrolled up: more since is "New messages" in a bot's chat. */ const seenCount = useRef(0); const [newer, setNewer] = useState(false); const input = useRef<HTMLTextAreaElement>(null); const file = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null); const root = useRef<HTMLDivElement>(null); const level = useRef<HTMLSelectElement>(null);
  /** Words quoted from a reply join the message box below what is written (Quote.tsx); the draft keeps them as typed text. */
  const { quote, note } = useQuoteInto(input, text, setText);
  useEffect(() => { if (viewing) dialog.current?.showModal(); else dialog.current?.close(); }, [viewing]);
  // An empty box takes the stylesheet's height, which a short tile lowers to 32 px: a height set here stayed at what it was measured at.
  // With its border, which scrollHeight leaves out: 2 px short, it showed a scroll bar beside text that fits.
  useLayoutEffect(() => { const area = input.current; if (!area) return; if (!text) { area.style.height = ''; return; } area.style.height = 'auto'; area.style.height = Math.min(area.scrollHeight + area.offsetHeight - area.clientHeight, 220) + 'px'; }, [text]);

  const showable = hidden.some(Boolean);
  const plannerId = table?.planner?.sessionId ?? record?.planner ?? null; const plannerSession = hidden.find((item) => item?.id === plannerId) ?? null;
  const builderName = hierarchy ? modelName(isAgentConfig(session.config) ? session.config.model : '') : agent; const plannerName = modelName(plannerSession && isAgentConfig(plannerSession.config) ? plannerSession.config.model : '');
  /** Who sits at the table: from the open table, or as saved; a table from before 1.26 reads as its partner (and planner). */
  const views = useMemo(() => table ? seatViews(table, engine, { builder: builderName, planner: plannerName }, session.id) : record ? savedViews(useWorkspaceStore.getState().sessions, session.id) : [],
    [table, record, hidden, engine, builderName, plannerName, session.id]);
  const bySeat = new Map(hiddenIds.map((id, index) => [id, { thread: threads[index], session: hidden[index], tokens: tokens[index + 1], measured: measured[index + 1] }]));
  const leadSeat: SeatView = useMemo(() => (table ? views.find((view) => view.lead) : undefined) ?? { id: session.id, engine, lead: true, name: builderName, working: builderName, duties: [], driver: false, colour: engine }, [table, views, session.id, engine, builderName]);
  const seatSources: SeatThread[] = table ? views.map((view) => ({ seat: view, thread: view.lead ? chat : bySeat.get(view.id)?.thread ?? EMPTY })) : [{ seat: leadSeat, thread: chat }];
  /** At a table, every other seat's replies, approvals and notices join this thread in the order they came; Trace's prompts to it stay out. */
  const merged = useMergedThread(seatSources, hierarchy);
  // "Show a seat": its own conversation, Trace's messages to it included.
  const shownSeat = shown ? bySeat.get(shown) : undefined; const shownView = shown ? views.find((view) => view.id === shown) : undefined;
  const entries = useMemo(() => shownSeat?.session && shownView ? shownSeat.thread.items.map((item) => ({ item, seat: shownView, thread: shownSeat.thread })) : merged, [shownSeat?.thread.items, shownSeat?.session, shownView, merged]);
  // Follow new content while the person is at the bottom; scrolling up to read stops that.
  useLayoutEffect(() => { const element = scroller.current; if (element && pinned.current) element.scrollTop = element.scrollHeight; }, [chat, entries]);
  useEffect(() => { if (!away) { seenCount.current = entries.length; setNewer(false); } else if (entries.length > seenCount.current) setNewer(true); }, [away, entries.length]);
  // And when the thread changes size while at the bottom (followOnResize).
  const child = useBotWindow((state) => bot ? state.child : null);
  useFollowOnResize(scroller, pinned, child);

  /** Any file: a picture as a picture, another by where it is on this computer; one that is nowhere (a paste) is kept by Trace first. */
  const [adding, setAdding] = useState(false);
  const attach = async (chosen: Blob[]) => {
    setError(''); setAdding(true);
    const taken = await takeFiles(chosen, async (item) => pathHere(item) ?? await sendFile(item, async (name, data) => {
      if (!running || !session.runId || !window.codingHub) throw new Error('Start the chat first to paste a file that is not saved on this computer.');
      const kept = await window.codingHub.chat({ action: 'attach', sessionId: session.id, runId: session.runId, name, data }); if (!kept.ok) throw new Error(kept.error.message); return kept.value;
    }));
    setAdding(false); setImages((current) => [...current, ...taken.images].slice(0, 10)); if (taken.files.length) setFiles((current) => [...new Set([...current, ...taken.files])].slice(0, MAX_FILES)); if (taken.problem) setError(taken.problem);
  };
  /** A side question (T3 Code's side chats): a Claude or Codex chat, not at a Round Table, once it has saved a reply to copy. */
  const side = useSideChats((state) => state.sides[session.id] ?? null);
  const asideable = !bot && running && !table && canAskAside(session, Boolean(seatedAt));
  const replied = chat.items.some((item) => item.kind === 'assistant') || ((session.config.engine === 'claude' || session.config.engine === 'codex') && Boolean(session.config.resumeId));
  const aside = (question = '') => { setError(''); return askAside(session.id, question).then((why) => { if (why) setError(why); return why; }); };
  /** Add to chat: a side answer, sent to this chat as the person's message (only when they press it). */
  const addToChat = async (message: string) => {
    if (!running || !window.codingHub) return;
    const settles = !chatBusy(session.id); const sent = chatSent(session.id, message, []); pinned.current = true;
    const result = await window.codingHub.chat({ action: 'send', sessionId: session.id, runId: session.runId!, text: withUndoNote(session.id, message), images: [] }).catch(() => null);
    if (!result?.ok) chatFailed(session.id, result?.error.message ?? 'The message could not be delivered.', settles, sent); else undoNoteSent(session.id);
  };
  /** Requests Claude is waiting on in this chat (not at a table): a message written now declines them, saying why. */
  const declining = !table && declinesWithMessage(engine) && running ? chat.items.filter((item) => item.kind === 'permission' && !item.answer).map((item) => item.id) : [];
  /** Slash commands (command-menu-model.ts): listed, and Trace's run, in a chat of its own, not at or seated at a Round Table. */
  const commanding = running && !table && !seatedAt && !hierarchy;
  const commands = useMemo(() => commanding ? chatCommands({ engine, agent, reported: chat.commands, aside: asideable }) : [], [commanding, engine, agent, chat.commands, asideable]);
  /** A line under the box about a command (a terminal-only one chosen); gone once the message changes. */
  const [commandNote, setCommandNote] = useState(''); useEffect(() => setCommandNote(''), [text]);
  /**
   * `again`: Send again's message (the one a reply that failed answered, with its images), sent as written; the box is left as it is.
   * Answers `false` when the message was not taken and nothing was done with it (it stays in the box, with why): the
   * held message's effect below then gives its message back to the box, since it is no longer there.
   */
  const send = async (again?: { text: string; images: ChatImage[] }): Promise<false | void> => {
    // Enter waits, as the Send button does, for a file still being kept: it belongs to this message.
    if (bot?.held || (adding && again === undefined)) return false;
    // A bot's chat that is stopped: the host starts it and sends the message, which the thread shows from the chat's own event.
    if (wakes && bot?.wake) {
      const message = (again?.text ?? full).trim(); const attached = again === undefined ? images : again.images; if (!message && !attached.length) return;
      if (/^\s*\/(?:clear|new|reset)\s*$/i.test(message) && !attached.length) { setFull(''); const why = await bot.newConversation(); setError(why ?? ''); if (why) setFull((current) => current || message); return; }
      // Shown at once, as a message to a running chat is; one the host did not take leaves the thread and goes back in the box.
      setError(''); if (again === undefined) { setFull(''); setImages([]); } pinned.current = true; const sent = chatSent(session.id, message, attached);
      const answer = await bot.wake(message, attached);
      if (answer.error) { chatFailed(session.id, answer.error, true, sent); if (again === undefined) { const kept = chatDrafts.get(session.id); chatDrafts.set(session.id, { text: kept?.text || message, images: kept?.images.length ? kept.images : attached }); setFull((current) => current || message); setImages((current) => current.length ? current : attached); } }
      else if (answer.queued) chatRested(session.id);
      return;
    }
    if (revives) {
      const message = full.trim(); if (reviving || (!message && !images.length)) return false; const attached = images;
      setError(''); setReviving(true); pinned.current = true; const why = await reviveChat(session.id, message, attached); setReviving(false);
      if (why) { setError(why); return false; }
      // Sent: only what was sent leaves the box, by channel too, as the view may have closed meanwhile.
      const kept = chatDrafts.get(session.id); if (kept?.text.trim() === message) chatDrafts.delete(session.id);
      setFull((current) => current.trim() === message ? '' : current); setImages((current) => current === attached ? [] : current); return;
    }
    // At a table a message may be written while the agents work: it goes to all of them once they finish their turn.
    // Claude, Codex and Hermes take one during their reply too (joinsReply); another agent's is held and sent once its reply ends (below).
    if (!running || seatedAt || (again === undefined ? !full.trim() && !images.length : !again.text.trim() && !again.images.length) || !window.codingHub) return false;
    // A hierarchy channel whose table is not open would send to the builder alone: the message stays in the box.
    const detachedWhy = hierarchyDetached(session.id); if (detachedWhy) { setError(detachedWhy); return false; }
    const message = (again?.text ?? full).trim(); const attached = again === undefined ? images : again.images;
    // Trace's commands (/clear, Codex's /compact) and the terminal's, which stay in the box with why; the rest go as written.
    const step = commanding ? commandStep(message, commands, chat.busy, attached.length > 0) : { kind: 'send' as const };
    if (step.kind === 'refuse') { setError(step.why); return false; }
    if (step.kind === 'clear') { setError(''); setFull(''); const why = bot ? await bot.newConversation() : await newConversation(session.id); if (why) { setError(why); setFull((current) => current || message); } return; }
    if (step.kind === 'compact') {
      setError(''); setFull(''); pinned.current = true; const sent = chatSent(session.id, '/compact', []);
      const result = await window.codingHub.chat({ action: 'compact', sessionId: session.id, runId: session.runId! }).catch(() => null);
      if (!result?.ok) { chatFailed(session.id, result && !result.ok ? result.error.message : 'The conversation could not be compacted.', true, sent); setFull((current) => current || message); }
      return;
    }
    // `/btw <question>` asks it on the side (T3 Code's command), not in this conversation.
    const btw = asideable && !attached.length ? sideQuestion(message) : null;
    // Gemini and other custom agents answer one message at a time: one written during a reply is held (shown above the box), joined with any held before it, and sent as the next message once the reply has ended. Not a side question, which is asked beside the reply.
    if (btw === null && chat.busy && !table && !joinsReply(engine, agentId)) { hold(holdMessage(chatWaiting.get(session.id) ?? null, message, attached)); setError(''); if (again === undefined) { setFull(''); setImages([]); } return; }
    if (btw !== null) {
      if (!replied) { setError(`Ask a side question once ${agent} has replied: it starts from the conversation so far.`); return false; }
      // Not asked (the side chat closed meanwhile, say): the question goes back in the box, kept by channel as the view may have closed.
      setFull(''); const why = await aside(btw); if (why) { setFull((current) => current || message); const kept = chatDrafts.get(session.id); if (!kept?.text) chatDrafts.set(session.id, { text: message, images: kept?.images ?? [] }); } return;
    }
    // Claude waiting on an approval or a question: what is written declines it, and Claude is told it (T3 Code does so).
    // A message with images or files still goes as a message: it joins the reply once the request is answered.
    // It shows as sent once a request took it: one Claude withdrew meanwhile refuses it, and the text goes back in the box.
    if (declining.length && !attached.length && !splitFiles(message).files.length) {
      setFull(''); pinned.current = true; let delivered = false;
      for (const requestId of declining) {
        const result = await window.codingHub.chat({ action: 'answer', sessionId: session.id, runId: session.runId!, requestId, allow: false, reason: message }).catch(() => null);
        if (result?.ok) { if (!delivered) chatSent(session.id, message, [], true); delivered = true; chatAnswered(session.id, requestId, false); } else setError(result?.error.message ?? 'The answer could not be delivered.');
      }
      if (!delivered) { setFull((current) => current || message); chatDrafts.set(session.id, { text: chatDrafts.get(session.id)?.text || message, images: chatDrafts.get(session.id)?.images ?? [] }); }
      return;
    }
    // @Codex, @Gemini or an added agent not at this chat yet (from 1.59.1): seated first, with the conversation so far, it
    // then answers this message alone. Not at a hierarchy table, whose seats keep their steps; and not while an agent
    // here is replying, since seating it would stop that reply.
    // A saved table that is not open (a seat stopped): an @name for another agent stays in the box until it is reopened.
    const closedWhy = hierarchy ? null : tableClosedFor(session.id, message); if (closedWhy) { setError(closedWhy); return false; }
    // An @name with a model ("@Hermes-Opus-5.5") needs the agent's models first: a model it does not offer stays in the box, with the closest.
    const planned = hierarchy ? { seats: [], problem: null } : await agentsToSeatChecked(session.id, message); if (planned.problem) { setError(planned.problem); return false; }
    const seating = planned.seats;
    if (seating.length && busy) { setError(`Send this once the reply under way has finished: Trace then adds ${seating.length === 1 ? 'that agent' : 'those agents'} to this chat.`); return false; }
    // This chat shows as working only if the message is for its agent: not one for other seats ("@Codex …"), at a table or one opened for it.
    // A refusal ends only the working state this message began, not a reply already under way (chatFailed).
    const answering = !hierarchy && leadAnswers(session.id, message, seating); const settles = answering && !chatBusy(session.id);
    const sent = chatSent(session.id, message, attached, answering); if (again === undefined) { setFull(''); setImages([]); } pinned.current = true;
    // A message that was not taken leaves the thread and goes back in the box (unless something new was written meanwhile), so nothing is lost or shown twice.
    // Kept by channel too, as the view may have closed meanwhile.
    // Something new written meanwhile is kept under it: neither is dropped (a held message is sent while the box usually has the next one in it).
    const both = (now: string | undefined) => !now ? message : now.includes(message) ? now : joinMessages(message, now);
    const restore = () => { const kept = chatDrafts.get(session.id); chatDrafts.set(session.id, { text: both(kept?.text), images: [...attached.filter((image) => !kept?.images.includes(image)), ...(kept?.images ?? [])] }); setFull(both); setImages((current) => [...attached.filter((image) => !current.includes(image)), ...current]); };
    if (seating.length) { const why = await seatAgents(session.id, seating); if (why) { chatFailed(session.id, why, settles, sent); restore(); return; } }
    if (table || seating.length) { const failure = await tableRequest(session.id, { action: 'table-send', text: message, images: attached }); if (failure) { chatFailed(session.id, failure, settles, sent); restore(); } return; }
    // After Undo or Redo the agent is told first, with this message (withUndoNote); the thread shows what was written.
    const result = await window.codingHub.chat({ action: 'send', sessionId: session.id, runId: session.runId!, text: withUndoNote(session.id, message), images: attached }).catch(() => null);
    if (!result?.ok) { chatFailed(session.id, result?.error.message ?? 'The message could not be delivered.', settles, sent); restore(); } else undoNoteSent(session.id);
  };
  /** The held message goes once the reply has ended, whatever ended it (Stop too, as Claude's goes on); a chat no longer running gives it back to the box. */
  useEffect(() => {
    const held = chatWaiting.get(session.id); if (!held || chat.busy) return; hold(null);
    // Not taken (a terminal-only command, an @name that cannot be seated, a table that is not open): back in the box, with why, never dropped.
    const giveBack = () => { setFull((current) => joinMessages(held.text, current)); setImages((current) => [...held.images, ...current]); };
    if (running) void send(held).then((taken) => { if (taken === false) giveBack(); }, giveBack); else giveBack();
  }, [waiting, chat.busy, running]);
  /** Sets the table's level; Full access only once confirmed (the select shows the level in effect until then). */
  const choose = (chosen: PermissionLevel, confirmed = false) => {
    if (chosen === 'full' && !confirmed) { setConfirmFull(true); return; }
    if (confirmFull) backToLevel();
    setConfirmFull(false); void setPermissions(session.id, chosen).then((failure) => setError(failure ?? ''));
  };
  /** The confirm question went (Cancel, Escape or Turn on): the focus goes back to the level it came from, not to the page (after a timer, not a frame: a window not shown draws none). */
  const backToLevel = () => setTimeout(() => refocus(document, level.current));
  const answerFor = (target: Session | null) => (requestId: string) => async (allow: boolean, allowEdits?: boolean, answers?: Record<string, string>) => {
    if (!target?.runId || !window.codingHub) return;
    const result = await window.codingHub.chat({ action: 'answer', sessionId: target.id, runId: target.runId, requestId, allow, ...(allowEdits ? { allowEdits } : {}), ...(answers ? { answers } : {}) }).catch(() => null);
    // The answered card's buttons go: the focus goes to the message box rather than to the page (refocus).
    if (result?.ok) { chatAnswered(target.id, requestId, allow); setTimeout(() => refocus(document, input.current)); } else setError(result?.error.message ?? 'The answer could not be delivered.');
  };
  // Steady across renders, so a message that did not change is not drawn again (sameItem); an approval from any seat goes to that seat's run.
  const answerSeat = useSeatAnswers((seatId, requestId, allow, allowEdits, answers) => answerFor(seatId === session.id ? session : hidden.find((item) => item?.id === seatId) ?? null)(requestId)(allow, allowEdits, answers));
  /** Stop: a refusal (or no answer) is said, as the view's other errors are, rather than the button seeming to do nothing. */
  const interrupt = () => { if (table) void tableRequest(session.id, { action: 'table-stop' }).then((failure) => { if (failure) setError(failure); }); else if (session.runId && window.codingHub) void window.codingHub.chat({ action: 'interrupt', sessionId: session.id, runId: session.runId }).catch(() => null).then((result) => { if (!result?.ok) setError(result?.error.message ?? 'Trace could not stop the reply.'); }); };
  /** The suggested next message, shown while this chat rests on its own (not at a Round Table) and the box is empty. */
  const suggestion = running && !chat.busy && !table && !record && !seatedAt && !full && !images.length ? chat.suggestion ?? null : null;
  /** Puts the suggestion in the box, the cursor at its end, to edit or send. */
  const takeSuggestion = () => { if (!suggestion) return; setText(suggestion.text); chatSuggestionUsed(session.id); requestAnimationFrame(() => { const area = input.current; if (area) { area.focus(); area.setSelectionRange(area.value.length, area.value.length); } }); };
  /** After `@Hermes-` at a message's start: that agent's models to choose from (docs/hermes.md). */
  // Not in a bot's chat: an @name seats an agent at a Round Table, which a bot's chat has none of.
  const mention = useModelMention(bot ? '' : text, setText, input);
  const command = useCommandMenu(text, setText, input, commands, setCommandNote);
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (mention.onKey(event) || command.onKey(event)) return;
    // Accelerators in the empty box (1.72): Ctrl+Enter approves a plan that waits; Escape stops the work, as in the CLIs' own terminals.
    if (approvesPlan(event, full, images.length, planReview)) { event.preventDefault(); approvePlan(); return; }
    if (event.key === 'Escape' && !full && !images.length && busy) { event.preventDefault(); interrupt(); return; } if (takesSuggestion(event, !full, Boolean(suggestion))) { event.preventDefault(); takeSuggestion(); return; } if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } };
  const onPaste = (event: ClipboardEvent) => { const pasted = [...event.clipboardData.files]; if (pasted.length) { event.preventDefault(); void attach(pasted); } };
  const onDrop = (event: DragEvent) => { const dropped = [...event.dataTransfer.files]; if (dropped.length) { event.preventDefault(); void attach(dropped); } };
  const others = views.filter((view) => !view.lead);
  /** A running hierarchy channel without its table open: why (and Reopen, when a seat can be started again). */
  const detached = running && !table && hierarchy && record ? hierarchyDetached(session.id) : null;
  /** The seats not running, which Reopen starts again (a seat whose channel is gone cannot be: the table must be closed). */
  const stopped = hidden.filter((item) => item && !live(item)); const missing = hiddenIds.length - hidden.filter(Boolean).length;
  /**
   * The same bar while this channel is stopped: no table is open to take Approve plan, Continue, Review again or Drop it
   * (they were drawn from the saved step and pressed to nothing), so it says what brings the table back instead.
   */
  const savedNote = (missing ? hierarchyDetached(session.id) : null) ?? 'Start this channel to open the Round Table again';
  const reopen = () => void reopenTable(session.id).then((failure) => { if (failure) setError(failure); });
  /** An open table is closed through the host, whose `closed` event forgets it (as from a phone); a saved one is forgotten here. */
  // The findings are saved to shared memory first; if that fails the table stays open, so nothing is lost.
  const closeTable = () => { void (async () => { const unsaved = await archiveFindings(session.id); if (unsaved) { setError(`${unsaved} The Round Table stays open; try Close again.`); return; } setShown(null); const failure = table ? await tableRequest(session.id, { action: 'table-close' }) : null; if (!table || failure) await forgetTable(session.id); })(); };
  const request = (action: Parameters<typeof tableRequest>[1]) => { if (action.action === 'table-close') { closeTable(); return; } void tableRequest(session.id, action).then((failure) => { if (failure) setError(failure); }); };
  const editSeats = running && !seatedAt ? () => setSetup({ type: 'edit', leadId: session.id }) : undefined;
  /** What each seat is doing (seatState) and its tokens today, for the bars. */
  const stateOf = (view: SeatView) => view.lead ? seatState(session, chat.busy) : bySeat.get(view.id)?.session ? seatState(bySeat.get(view.id)!.session!, bySeat.get(view.id)!.thread.busy) : 'not seated';
  const tokensOf = (view: SeatView) => view.lead ? tokens[0] : bySeat.get(view.id)?.tokens ?? 0;
  // Null: not measured. Gemini CLI's usage is read from its conversation's file, so a seat of its has nothing to show
  // until the first request is read (or ever, from a Trace before 1.30): that is "—" in the bar, and 0 is a counted zero.
  const barTokens = (view: SeatView) => view.engine === 'gemini' && !(view.lead ? measured[0] : bySeat.get(view.id)?.measured) ? null : tokensOf(view);
  const barSeats: BarSeat[] = views.map((view) => ({ ...view, ...(view.lead ? {} : { state: stateOf(view) }), tokens: barTokens(view) }));
  const seated = Boolean(table?.seats?.length || (!table && record?.seats?.length));
  /** The agent and model of a seat, when its name does not say it. */
  const detail = (view: SeatView) => { const config = (view.lead ? session : bySeat.get(view.id)?.session)?.config; const model = config && isAgentConfig(config) ? config.model : ''; return model ? (view.engine === 'claude' ? modelName(model) : model) : config?.engine === 'custom' ? lookOf(agents, config.agentId).name : AGENT[view.engine]; };
  /** Who sits at a hierarchy table and what each is doing, so the bar shows every seat at work, not only the builder's tile. */
  const chainSeats: ChainSeat[] | undefined = hierarchy && views.length ? [...views.filter((view) => view.duties.includes('plan')), ...views.filter((view) => view.duties.includes('build')), ...views.filter((view) => !view.duties.includes('plan') && !view.duties.includes('build'))]
    .map((view) => ({ id: view.id, role: view.role ?? '', ...(seated ? { detail: detail(view) } : {}), name: view.name, colour: view.colour, ...(view.shade ? { shade: true } : {}), state: stateOf(view), tokens: tokensOf(view) })) : undefined;
  const workers = table ? views.filter((view) => view.lead ? chat.busy : bySeat.get(view.id)?.thread.busy).map((view) => view.working) : [agent];
  /** The working line's facts: a request waiting for the person (then the agent is not working), and the step under way ("Running npm test"). */
  const waitingSeats = seatSources.filter(({ thread }) => waitsForAnswer(thread)).map(({ seat }) => seat.working); const waitingAnswer = waitingSeats.length > 0;
  const step = seatSources.map(({ seat, thread }) => (seat.lead ? chat.busy : thread.busy) ? currentStep(thread) : null).find(Boolean) ?? null;
  /** The permission select's title: the same level at every seat of the table; only the builder or driver edits. */
  const driverName = views.find((view) => view.driver)?.name;
  const tableNote = !table ? '' : !table.seats?.length
    ? ` The same for ${AGENT[table.partner.engine]}${table.planner ? ' and the planner' : ''} at this table; ${table.planner ? 'the reviewer and planner stay' : 'the reviewer stays'} read-only.${table.planner ? ' At Full access they run commands without asking.' : ''}`
    : ` The same for every agent at this table (${joinNames(others.map((view) => view.name))}); ${hierarchy ? 'only the builder edits and the others stay read-only. At Full access they run commands without asking.' : `only ${driverName ?? 'the driver'} edits and the others stay read-only.`}`;
  const everyone = views.length > 2 ? `all ${views.length} agents` : joinNames(views.map((view) => view.name));
  /**
   * The message box's hint, then shorter forms for a narrow tile (useHint). The last of each fits the box of the
   * smallest four-tile grid: about 110 px beside the Round Table button, 158 px at a table.
   */
  const hints = bot?.held ? [bot.held.reason] : starting ? [`Starting ${agent}’s chat. You can go on writing.`, `Starting ${agent}’s chat`, 'Starting'] : wakes || revives ? [`Message ${agent} (Enter to send, Shift+Enter for a new line)`, `Message ${agent} (Enter to send)`, `Message ${agent}`, 'Message'] : !running ? ['Start the channel to chat', 'Start to chat'] : seatedAt ? ['This chat is at a Round Table: write in the Round Table channel', 'Write in the Round Table channel', 'At a Round Table'] : table && hierarchy ? (table.chain?.step === 'plan-review' ? ['Say what to change in the plan, or Approve plan (Ctrl+Enter)', 'Say what to change in the plan, or Approve plan', 'What to change in the plan', 'Plan changes'] : (table.chain?.step === 'stopped' || table.chain?.step === 'needs-you') && table.chain.task ? ['Reply to go on with this task (a new task starts once it is done)', 'Reply to go on with this task', 'Reply to go on'] : ['Give the Round Table a task (Enter to send)', 'Give the Round Table a task', 'Give it a task']) : table ? [`Message ${everyone}, or start with @name for one (Enter to send)`, `Message ${everyone} (Enter to send)`, `Message ${everyone}`, views.length > 2 ? 'Message all' : 'Message both'] : declining.length ? [`${agent} is waiting for your answer above. Or write here to decline it and say why.`, 'Write here to decline and say why', 'Or decline and say why'] : chat.busy ? (joinsReply(engine, agentId) ? [`${agent} is working. Send to add to its reply.`, 'Send to add to its reply', 'Add to its reply'] : [`${agent} is working. You can write your next message.`, 'Write your next message', 'Next message']) : [`Message ${agent} (Enter to send, Shift+Enter for a new line)`, `Message ${agent} (Enter to send)`, `Message ${agent}`, 'Message'];
  const placeholder = useHint(input, hints);
  /** A saved table's stub, drawn by the hierarchy bar with no host behind it: its seats as saved (a table before 1.26 as its partner and planner). */
  const savedTable = !table && hierarchy && record ? { kind: 'hierarchy' as const, partner: { sessionId: record.partner, runId: '', engine: 'codex' as const }, driver: 'claude' as const, rounds: record.rounds, round: 0, phase: 'idle' as const, agreed: false,
    ...(record.seats?.length ? { seats: seatsOf(useWorkspaceStore.getState().sessions, session.id).map(({ seat, session: found }) => ({ sessionId: seat.session, runId: '', engine: found ? seatEngineOf(found.config) : 'claude' as const, ...(seat.name ? { name: seat.name } : {}), ...(seat.duties ? { duties: seat.duties } : {}) })) } : {}),
    ...(record.chain ? { chain: record.chain } : {}), ...(record.findings ? { findings: record.findings } : {}) } : null;

  /** A hierarchy's plan waiting for the person: Approve plan also stands at the end of the thread, under the plan it approves. */
  const planWaits = Boolean(table && hierarchy && table.chain?.step === 'plan-review');
  const planReview = planWaits && !shownSeat?.session;
  const approvePlan = () => request({ action: 'table-plan', approve: true, note: '' });
  /** A reply that ended in an error, in a chat of its own with an empty box: Send again sends that message once more, exactly (retryMessage). */
  const retry = running && !busy && !table && !seatedAt && !full && !images.length ? retryMessage(chat.items) : null;
  const empty = emptyThread(agent, running || revives, table ? everyone : null);
  return <div ref={root} className={`chat-view ${table ? 'at-table' : ''}`} data-chat-session={session.id} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={onDrop}>
    {table && hierarchy && <ChainBar table={table} busy={busy} seats={chainSeats} plannerName={plannerName} builderName={builderName} onSeats={editSeats} onRequest={request}
      show={showable ? { seats: others.filter((view) => bySeat.get(view.id)?.session).map(({ id, name }) => ({ id, name })), showing: shownSeat?.session ? shown : null, onShow: setShown } : undefined} />}
    {table && !hierarchy && <TableBar leadEngine={engine} table={table} busy={busy} seats={barSeats} showing={shownSeat?.session ? shown : null} onShow={showable ? setShown : undefined} onSeats={editSeats} onRequest={request} />}
    {savedTable && <ChainBar table={savedTable} busy={false} seats={chainSeats} plannerName={plannerName} builderName={builderName} onSeats={editSeats} onRequest={(action) => { if (action.action === 'table-close') closeTable(); }} detached={{ note: detached ?? savedNote, ...(detached && !missing && stopped.length ? { onReopen: reopen } : {}) }} />}
    {!table && !hierarchy && record && showable && <div className="table-bar" role="group" aria-label="Round Table">
      <SeatDots seats={views} />
      <strong>Round Table</strong>
      {others.map((view) => { const found = bySeat.get(view.id)?.session; return <span key={view.id} className="table-partner" title={found?.error ?? undefined}><b className={seatTone('seat-text', view)}>{view.name}</b> {stateOf(view)}</span>; })}
      <span className="table-status" aria-live="polite">{!running ? `${joinNames(others.map((view) => view.name))} ${others.length === 1 ? 'starts' : 'start'} with this channel` : missing ? 'A seat is gone: close the Round Table to chat with this agent alone' : stopped.length ? `Reopen to talk to ${others.length === 1 ? 'both' : 'everyone'} again` : hidden.every((item) => item?.status === 'running') ? 'Seating again…' : ''}</span>
      {running && !missing && stopped.length > 0 && <button className="quiet-button small" onClick={reopen}>Reopen</button>}
      {editSeats && <button className="quiet-button small table-seats-button" title="Add or remove agents, and change their names, instructions and models" onClick={editSeats}><Settings2 size={13} /><span className="table-label">Seats</span></button>}
      {showable && <SeatShow lead={leadSeat.name} seats={others.filter((view) => bySeat.get(view.id)?.session)} showing={shownSeat?.session ? shown : null} onShow={setShown} />}
      <CloseTable others={others.map((view) => view.name)} onClose={closeTable} />
    </div>}
    {shownSeat?.session && shownView && <p className="table-seated" role="note">{shownView.name}'s own conversation, with what Trace passed to it. Your messages still go to the Round Table.</p>}
    {seatedAt && <p className="table-seated" role="note">At a Round Table: this chat answers there, and you write to it in that channel.</p>}
    <div className="chat-thread" ref={scroller} onScroll={(event) => { pinned.current = followsBottom(event.currentTarget, lastTop, pinned.current); setAway(!pinned.current); }} role="log" aria-label="Conversation" aria-live="polite">
      {bot?.lead?.((question) => void send({ text: question, images: [] }))}
      {!entries.length && !bot?.lead && <div className="chat-empty"><MessagesSquare aria-hidden="true" /><strong>{empty.title}</strong><p>{empty.line}</p></div>}
      {bot?.fold ? bot.fold(entries, (part) => <ThreadItems entries={part} table={false} answerFor={answerSeat} view={setViewing} tileAnnounces />)
        : <ChannelHistory key={shown ?? session.id} entries={entries} away={away} onEarlier={() => { pinned.current = false; setAway(true); }} table={table !== null || Boolean(shownSeat?.session && shownView)} answerFor={answerSeat} view={setViewing} tileAnnounces />}
      {planReview && <div className="chain-plan-actions" role="group" aria-label="The plan waits for you"><button className="button primary small" title="Approve the plan, and the builder starts (Ctrl+Enter in the empty message box)" onClick={approvePlan}>Approve plan</button><span>or say what to change in the message box</span></div>}
      {retry && <SendAgain retry={retry} onSend={() => void send(retry)} />}
      {busy && <p className={`chat-working${waitingAnswer ? ' waiting' : ''}`} aria-live="polite">{!waitingAnswer && <span className="chat-dots" aria-hidden="true"><i /><i /><i /></span>}{workingText(waitingAnswer ? waitingSeats : workers, step, Boolean(table), waitingAnswer)}</p>}
      {/* Scrolled up to read: one press back to the newest message, where new content follows again (1.31.2). */}
      {/* A bot's chat on its page says when something arrived below (the approved mock-up's New messages). */}
      {away && <button type="button" className="chat-latest quiet-button small" onClick={() => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; pinned.current = true; setAway(false); }}><ArrowDown size={13} aria-hidden="true" />{bot && newer ? 'New messages' : 'Latest'}</button>}
    </div>
    {side && <SideChat leadId={session.id} onAdd={(message) => void addToChat(message)} />}
    <div className="chat-composer">
      {images.length > 0 && <ul className="chat-attachments" aria-label="Attached images">{images.map((image, index) => <li key={index}><img src={`data:${image.mediaType};base64,${image.data}`} alt={`Attached image ${index + 1}`} /><button aria-label={`Remove image ${index + 1}`} onClick={() => setImages((current) => current.filter((_, i) => i !== index))}><X size={11} /></button></li>)}</ul>}
      <FileChips files={files} onRemove={(path) => setFiles((current) => current.filter((item) => item !== path))} />
      {error && <p className="chat-notice error" role="alert">{error}</p>}
      {bot?.held && <p className="chat-notice bot-held" role="status">{bot.held.reason}{bot.held.action}</p>}
      {note && <p className="chat-notice" role="status">{note}</p>}
      {commandNote && <p className="chat-notice" role="status">{commandNote}</p>}
      {waiting && <WaitingMessage agent={agent} waiting={waiting} onTakeBack={() => { setFull((current) => joinMessages(waiting.text, current)); setImages((current) => [...waiting.images, ...current]); hold(null); }} />}
      {/* A long Claude chat left idle is offered a compact first (T3 Code's idle compaction). */}
      {engine === 'claude' && running && session.runId && !chat.busy && !table && !seatedAt && <IdleCompact sessionId={session.id} runId={session.runId} usage={idleUsage} />}
      {confirmFull && <FullAccessConfirm text={`${permissionHelp(engine, 'full', true, agent)}${tableNote}`} onConfirm={() => choose('full', true)} onCancel={() => { setConfirmFull(false); backToLevel(); }} />}
      {mention.list}
      {command.list}
      <div className="chat-input-row">
        <button className="chat-icon" aria-label="Attach files" title="Attach files or images (or paste or drop them)" disabled={!writable || Boolean(seatedAt)} onClick={() => file.current?.click()}><Paperclip size={16} /></button>
        {!bot && !table && !seatedAt && !showable && <button className="chat-icon" aria-label="Round Table: add agents" title={!room ? TABLE_FULL : 'Round Table: bring other agents into this conversation, in this channel'} disabled={!running || !room} onClick={() => setSetup({ type: 'chat', leadId: session.id })}><Users size={16} /><span className="chat-icon-label" aria-hidden="true">Add agents</span></button>}
        {asideable && !side && <button className="chat-icon" aria-label="Side question" title={replied ? `Side question: ask ${agent} something about this conversation without adding it (or type /btw and the question)` : `Side questions start from the conversation so far: ask once ${agent} has replied`} disabled={!replied} onClick={() => void aside()}><MessageCircleQuestion size={16} /></button>}
        {/* The level with its mark, so it reads as permissions; in a narrow tile only the mark shows (the level is its tooltip). */}
        {!bot && !seatedAt && isAgentConfig(session.config) && <label className={`chat-permissions-wrap ${permissions}`}><ShieldCheck size={14} aria-hidden="true" /><select ref={level} className={`chat-permissions ${permissions}`} aria-label="Permissions" title={`${permissionHelp(engine, permissions, true, agent)}${isHermesChat(session.config) ? ` ${HERMES_COMMANDS_NOTE}` : ''}${tableNote}`} value={permissions} onChange={(event) => choose(event.target.value as PermissionLevel)}>
          {levelsFor(engine).map((level) => <option key={level} value={level}>{PERMISSION_LABEL[level]}</option>)}
        </select></label>}
        {/* At a Round Table each seat's model is set with Seats on its bar; a bot's is its own setting. */}
        {!bot && !table && !record && !seatedAt && isAgentConfig(session.config) && session.config.engine !== 'custom' && <ModelMenu sessionId={session.id} config={session.config} directory={channelDirectory(session, rootDirectory)} live={chat} running={running} busy={chat.busy} disabled={session.status === 'starting'} onError={setError} />}
        <input ref={file} type="file" multiple hidden onChange={(event) => { void attach([...(event.target.files ?? [])]); event.target.value = ''; }} />
        <SuggestionBox suggestion={suggestion} onUse={takeSuggestion}><textarea ref={input} rows={1} value={text} disabled={!writable || Boolean(seatedAt)} placeholder={suggestion ? '' : placeholder} aria-label={table ? 'Message to the Round Table' : `Message to ${agent}`} {...mention.combo} {...command.combo} onChange={(event) => { setText(event.target.value); mention.setCaret(event.target.selectionStart ?? event.target.value.length); if (event.target.value) chatSuggestionUsed(session.id); }} onKeyDown={onKey} onPaste={onPaste} /></SuggestionBox>
        {/* While agents work, Stop stays beside the box, and Send joins it once something is written or attached (before 1.31.2
            Send took Stop's place as soon as anything was typed, so a reply could not be stopped while writing the next message). */}
        {/* At a table the bar's Stop is the one (it stays in the folded bar too): two read as two different stops (1.72). */}
        {busy && !table && !(bot && !running) && <button className="chat-icon stop" aria-label={`Stop ${agent}'s reply`} title={`Stop the reply (${agent} keeps what it has done; Esc in the empty box)`} onClick={interrupt}><Square size={14} /></button>}
        {(!busy || table || full.trim() || images.length > 0) && <button className="chat-icon send" aria-label="Send" disabled={!writable || reviving || adding || Boolean(seatedAt) || (!full.trim() && !images.length)} onClick={() => void send()}><Send size={16} /></button>}
      </div>
    </div>
    <dialog ref={dialog} className="pasted-viewer" onClose={() => setViewing(null)} onClick={(event) => { if (event.target === event.currentTarget) setViewing(null); }}>
      {viewing && <><header><span>Image</span><button className="icon-button" aria-label="Close image" onClick={() => setViewing(null)}><X size={14} /></button></header><img src={viewing} alt="The attached image, full size" /></>}
    </dialog>
    <QuoteButton root={root} onQuote={quote} disabled={!writable || Boolean(seatedAt)} />
    {setup && <TableSetup mode={setup} onClose={() => setSetup(null)} />}
  </div>;
}
