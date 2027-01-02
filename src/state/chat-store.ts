import { effortLabel } from '../../shared/model-name';
import { create } from 'zustand';
import { joinMessages } from '../../shared/attached-files';
import { answersOf, isSideChat, STOP_SAID, STOPPED, SUBAGENT_STEPS, thumbnailsOf, withImageCount, type StopBy, type ChatBlock, type ChatEnvelope, type ChatEvent, type ChatImage, type RoundTableState, type SubagentStep } from '../../shared/chat';
import { leadAddressed } from '../../shared/table-seats';
import { knownCommands, type ChatCommand } from '../../shared/chat-commands';

/** What a chat channel's thread holds, in order. `order` is when an item was added, counted across every thread, so a
 * Round Table can merge two agents' threads in time. Tool results are kept by tool call and shown on its card. */
export type ChatItem =
  /** `whole`: sent from this window, its images whole (not another device's thumbnails), so Send again can send it exactly. */
  | { kind: 'user'; id: string; order?: number; text: string; images: string[]; at: string; whole?: true }
  | { kind: 'assistant'; id: string; order?: number; blocks: ChatBlock[]; streaming: string }
  /** `answers`: a Claude question's answers as the host sent them (permission-done), from whichever window answered. */
  /** `toolUseId`: the tool call it asks about, where the CLI said (requestLinks). */
  | { kind: 'permission'; id: string; order?: number; toolName: string; description: string; input: Record<string, unknown>; canAllowEdits: boolean; answer: 'allowed' | 'denied' | 'closed' | null; answers?: Record<string, string>; toolUseId?: string; tool?: string; beyond?: true; folders?: string[] }
  /** `withdrawn`: the error of a message that was not taken and went back in the box (chatFailed's `sent`). */
  | { kind: 'notice'; id: string; order?: number; text: string; error: boolean; withdrawn?: true };
/** `ended`: no result came before the reply or the run ended (stopped, crashed): the card says so instead of running for ever. */
export interface ToolResult { text: string; isError: boolean; image: boolean; ended?: boolean }
/**
 * Tool calls with no result when a reply or run ends get an ended result (T3 Code: every way a turn ends settles its
 * open tool calls). One that reports later (a background task) still replaces it.
 */
function endTools(current: ChatThread): Record<string, ToolResult> {
  const results = { ...current.results };
  for (const item of current.items) if (item.kind === 'assistant') for (const block of item.blocks) if (block.type === 'tool' && !results[block.id]) results[block.id] = { text: '', isError: false, image: false, ended: true };
  return results;
}
/**
 * A subagent's steps, under the Agent call that started it: its last SUBAGENT_STEPS, `first` being the place of the
 * first one kept (so how many came before). `ended`: its Agent call returned, or the reply or run ended. A background
 * subagent's call returns as it starts, so a step after that shows it at work again.
 */
export interface SubagentActivity { steps: SubagentStep[]; first: number; ended: boolean }
/**
 * `table`: the Round Table this chat leads, if any. `agents`: subagents' steps, by their Agent call's id. `suggestion`:
 * the person's predicted next message, until a turn starts or it is used.
 */
export interface ChatThread { runId: string | null; items: ChatItem[]; results: Record<string, ToolResult>; busy: boolean; model: string | null; effort?: string; /** The model or effort shown begins with the next message: the reply under way goes on without it. */ later?: boolean; table?: RoundTableState | null; agents?: Record<string, SubagentActivity>; suggestion?: ChatSuggestion | null;
  /** The slash commands the agent listed (shared/chat-commands.ts), for the list under the message box; missing until it lists them. */
  commands?: ChatCommand[] }
export type ChatSuggestion = Omit<Extract<ChatEvent, { type: 'suggestion' }>, 'type'>;
const STEP_KINDS = new Set<unknown>(['text', 'tool', 'result']);
/** Every subagent of a thread marked ended (a reply or run ended); the same object when none was running. */
function endAgents(current: ChatThread): ChatThread['agents'] {
  const agents = current.agents; if (!agents || Object.values(agents).every((agent) => agent.ended)) return agents;
  return Object.fromEntries(Object.entries(agents).map(([id, agent]) => [id, agent.ended ? agent : { ...agent, ended: true }]));
}

const EMPTY: ChatThread = { runId: null, items: [], results: {}, busy: false, model: null };
export const useChatStore = create<{ threads: Record<string, ChatThread> }>(() => ({ threads: {} }));
const thread = (sessionId: string) => useChatStore.getState().threads[sessionId] ?? EMPTY;
function update(sessionId: string, change: (current: ChatThread) => ChatThread) {
  // Streamed text not drawn yet goes in first, so the thread keeps the order things arrived in.
  if (pendingDeltas.has(sessionId)) flushChatDeltas(sessionId);
  useChatStore.setState((state) => ({ threads: { ...state.threads, [sessionId]: change(state.threads[sessionId] ?? EMPTY) } }));
}
let counter = 0; const nextId = () => `chat-${++counter}`;
/**
 * Each chat's unsent message and images, by channel. A chat's view is drawn anew when its tile is maximised or restored
 * and when the workspace is left for another page, and what the person was writing outlives it. In memory only.
 */
export const chatDrafts = new Map<string, { text: string; images: ChatImage[] }>();
/**
 * Messages written during the reply of an agent that answers one message at a time (Gemini, custom agents), by channel: kept as
 * written (joined by a blank line, with every image) and sent as the next message once that reply has ended. In memory only.
 */
export const chatWaiting = new Map<string, { text: string; images: ChatImage[] }>();
/** What is held once `text` and `images` are written: the held message's, then these, joined by a blank line. */
export const holdMessage = (held: { text: string; images: ChatImage[] } | null | undefined, text: string, images: ChatImage[]) => ({ text: joinMessages(held?.text, text), images: [...(held?.images ?? []), ...images] });

/** The index of a reply in a thread, looked up from the end (the reply being streamed is the newest), or -1. */
function assistantAt(items: ChatItem[], id: string) { for (let index = items.length - 1; index >= 0; index--) { const item = items[index]; if (item.kind === 'assistant' && item.id === id) return index; } return -1; }

/**
 * Streamed text arrives in many small pieces, and each one used to replace the thread and draw it all again. Pieces are
 * gathered per thread (and run, and reply) and applied together once a frame; any other change to that thread applies
 * them first. A hidden window draws no frames, so a timer applies them too.
 */
const pendingDeltas = new Map<string, { runId: string | null; texts: Map<string, string> }>();
let flushScheduled = false; let flushFrame = 0; let flushTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleFlush() {
  if (flushScheduled) return; flushScheduled = true;
  const run = () => { if (flushScheduled) flushChatDeltas(); };
  if (typeof requestAnimationFrame === 'function') flushFrame = requestAnimationFrame(run);
  flushTimer = setTimeout(run, 100);
}
/** Applies streamed text not drawn yet: one thread's, or every thread's. Exported for tests. */
export function flushChatDeltas(sessionId?: string) {
  // Whichever of the frame and the timer fires first cancels the other, so a leftover one never flushes a newer batch off-frame.
  if (sessionId === undefined) {
    flushScheduled = false; clearTimeout(flushTimer); flushTimer = undefined;
    if (flushFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(flushFrame); flushFrame = 0;
  }
  const ids = sessionId === undefined ? [...pendingDeltas.keys()] : pendingDeltas.has(sessionId) ? [sessionId] : [];
  if (!ids.length) return;
  useChatStore.setState((state) => {
    const threads = { ...state.threads };
    for (const id of ids) {
      const pending = pendingDeltas.get(id)!; pendingDeltas.delete(id);
      const current = threads[id] ?? EMPTY; if (current.runId !== pending.runId) continue;
      const items = [...current.items];
      for (const [messageId, text] of pending.texts) {
        const index = assistantAt(items, messageId);
        if (index < 0) items.push({ kind: 'assistant', order: ++counter, id: messageId, blocks: [], streaming: text });
        else { const item = items[index] as Extract<ChatItem, { kind: 'assistant' }>; items[index] = { ...item, streaming: item.streaming + text }; }
      }
      threads[id] = { ...current, items, busy: true, suggestion: null };
    }
    return { threads };
  });
}

/**
 * A chat run started. A fresh conversation starts an empty thread; a resumed one keeps what this window showed, with a
 * line saying the agent continues from there (earlier messages from before Trace opened are in its own history).
 * `agent`: its name in those lines (it said Claude for every agent before 1.43.0).
 * `quiet`: a bot's chat on the Bots page (docs/bots.md, section 22), which starts and stops by itself: its thread goes on
 * with no line about it, and a message of the person's shown while it started keeps its working state.
 */
export function chatStarted(sessionId: string, runId: string, resumed: boolean, agent = 'The agent', quiet = false) {
  if (quiet) { update(sessionId, (current) => resumed ? { ...current, runId, model: null, effort: undefined, suggestion: null } : { ...EMPTY, runId }); return; }
  update(sessionId, (current) => resumed && current.items.length
    ? { ...current, runId, model: null, effort: undefined, busy: false, suggestion: null, items: [...current.items, { kind: 'notice', order: ++counter, id: nextId(), text: `Restarted. ${agent} continues this conversation.`, error: false }] }
    : { ...EMPTY, runId, items: resumed ? [{ kind: 'notice', order: ++counter, id: nextId(), text: `Resumed a saved conversation. Earlier messages are in ${agent}’s history; new ones appear here.`, error: false }] : [] });
}
export function chatEnded(sessionId: string) { update(sessionId, (current) => ({ ...current, busy: false, suggestion: null, results: endTools(current), agents: endAgents(current), items: current.items.map((item) => item.kind === 'permission' && !item.answer ? { ...item, answer: 'closed' } : item) })); }
/**
 * Another computer's chat threads share this store under `computerId:sessionId` keys (linkedChatKey); this computer's
 * session ids never hold a colon.
 */
const isLinked = (key: string) => key.includes(':');
function keepThreads(keep: (key: string) => boolean) {
  const threads = useChatStore.getState().threads; for (const key of pendingDeltas.keys()) if (!keep(key)) pendingDeltas.delete(key);
  for (const key of chatDrafts.keys()) if (!keep(key)) chatDrafts.delete(key);
  for (const key of chatWaiting.keys()) if (!keep(key)) chatWaiting.delete(key);
  if (Object.keys(threads).every(keep)) return;
  useChatStore.setState({ threads: Object.fromEntries(Object.entries(threads).filter(([key]) => keep(key))) });
}
/** Bots' chats the host runs on the Bots page (state/bot-chats.ts): no channel of the workspace, so their threads are not a removed channel's. */
export const keptChats = new Set<string>();
/** Frees the conversations (with their images) of channels no longer in the workspace. Linked computers' threads stay, and side chats' (forgetChat frees each as it closes), and bots' chats'. */
export function forgetChatsExcept(sessionIds: Iterable<string>) { const kept = new Set(sessionIds); keepThreads((key) => isLinked(key) || isSideChat(key) || keptChats.has(key) || kept.has(key)); }
/** Frees one thread: a side chat's, as it closes. */
export function forgetChat(sessionId: string) { keepThreads((key) => key !== sessionId); }
/** Frees the threads of linked computers no longer listed; this computer's own threads stay. */
export function forgetLinkedChatsExcept(computerIds: Iterable<string>) { const prefixes = [...computerIds].map((id) => `${id}:`); keepThreads((key) => !isLinked(key) || prefixes.some((prefix) => key.startsWith(prefix))); }

/** The person's message, shown at once; images as data URLs for the thread. */
/** `busy`: the message went to this chat's agent, which now answers (a hierarchy table passes it to another seat). */
/** Whether a chat's agent is replying, as this window knows it. */
export const chatBusy = (sessionId: string) => thread(sessionId).busy;
/**
 * Whether a chat, or the Round Table it leads, is at work (Stop and the working line). A seat's thread turns busy only
 * with its first streamed text, so a turn for some seats only ("@Codex …") or a newcomer's first reply would show no Stop
 * through minutes of reasoning and commands: the table's phase says it is at work from the start.
 */
export const chatWorking = (lead: ChatThread, seats: readonly ChatThread[]) => lead.busy || (Boolean(lead.table) && (lead.table!.phase !== 'idle' || seats.some((seat) => seat.busy)));
/** Returns the message's id in the thread (chatWithdrawn). */
export function chatSent(sessionId: string, text: string, images: ChatImage[], busy = true): string {
  const id = nextId();
  update(sessionId, (current) => ({ ...current, busy: busy || current.busy, suggestion: null, items: [...current.items, { kind: 'user', order: ++counter, id, text, images: images.map((image) => `data:${image.mediaType};base64,${image.data}`), at: new Date().toISOString(), whole: true }] }));
  return id;
}
/** A message shown as sent is not being answered yet (it waits for a free bot chat): the working state it began ends. */
export function chatRested(sessionId: string) { if (thread(sessionId).busy) update(sessionId, (current) => ({ ...current, busy: false })); }
/** The suggested reply was used or set aside (the person wrote): it goes. */
export function chatSuggestionUsed(sessionId: string) { if (thread(sessionId).suggestion) update(sessionId, (current) => ({ ...current, suggestion: null })); }
/** A message Trace sent for the person that the agent did not take and that is tried again later (a /compact refused as busy): it leaves the thread. */
export function chatWithdrawn(sessionId: string, id: string) { update(sessionId, (current) => ({ ...current, items: current.items.filter((item) => item.id !== id) })); }
export function chatAnswered(sessionId: string, requestId: string, allow: boolean) {
  update(sessionId, (current) => ({ ...current, items: current.items.map((item) => item.kind === 'permission' && item.id === requestId ? { ...item, answer: allow ? 'allowed' : 'denied' } : item) }));
}
/** A line from Trace in a chat's thread that is not an error (a Round Table that could not open again, say). */
export function chatNotice(sessionId: string, text: string) { update(sessionId, (current) => ({ ...current, items: [...current.items, { kind: 'notice', order: ++counter, id: nextId(), text, error: false }] })); }
/**
 * A message that could not be delivered, as an error line. `settle`: whether that ends the working state, which only the
 * message itself began: a refusal while a reply is under way (a busy agent, a wrong @name) leaves that reply working.
 * `sent`: the refused message's id (chatSent), which leaves the thread: it goes back in the box, so a retry shows once.
 */
export function chatFailed(sessionId: string, text: string, settle = true, sent?: string) { update(sessionId, (current) => ({ ...current, busy: settle ? false : current.busy, items: [...current.items.filter((item) => !sent || item.id !== sent), { kind: 'notice', order: ++counter, id: nextId(), text, error: true, ...(sent ? { withdrawn: true as const } : {}) }] })); }
export { STOPPED };
/**
 * A stopped reply's line: who stopped it (`stopped`), or plainly "Stopped." from a host that does not say (before 1.73).
 * Said plainly, not as an error in the danger colour (1.72 audit: "Interrupted by the person." in red).
 */
const stopLine = (event: { error: string | null; stopped?: StopBy }) => event.stopped && STOP_SAID[event.stopped] ? STOP_SAID[event.stopped] : event.error === STOPPED ? STOPPED : null;
const SEAT_OWNERS = new WeakMap<Record<string, ChatThread>, Map<string, string>>();
/**
 * The channel whose Round Table a chat sits at as another seat (not its lead), or null. Worked out once for each version
 * of the threads and kept, so every chat view reads it from one pass, not a pass of its own on every streamed piece.
 */
export function seatOwner(threads: Record<string, ChatThread>, sessionId: string): string | null {
  let owners = SEAT_OWNERS.get(threads);
  if (!owners) {
    owners = new Map();
    for (const [lead, thread] of Object.entries(threads)) { const table = thread.table; if (!table) continue; for (const id of [table.partner.sessionId, table.planner?.sessionId, ...(table.seats ?? []).slice(1).map((seat) => seat.sessionId)]) if (id && !owners.has(id)) owners.set(id, lead); }
    SEAT_OWNERS.set(threads, owners);
  }
  return owners.get(sessionId) ?? null;
}
/**
 * What Send again sends after a reply that ended in an error: exactly the message that reply answered (the last one the
 * person sent before it), with its images. Null when it cannot be known exactly: the thread does not end in such an
 * error, the message went back in the box (`withdrawn`), or its images are another device's thumbnails.
 */
export function retryMessage(items: readonly ChatItem[]): { text: string; images: ChatImage[] } | null {
  const last = items.at(-1); if (last?.kind !== 'notice' || !last.error || last.withdrawn) return null;
  const said = [...items].reverse().find((item): item is Extract<ChatItem, { kind: 'user' }> => item.kind === 'user'); if (!said || (said.images.length && !said.whole)) return null;
  const images = said.images.map((url) => { const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/.exec(url); return match ? { mediaType: match[1] as ChatImage['mediaType'], data: match[2] } : null; });
  if (images.some((image) => !image) || (!said.text.trim() && !images.length)) return null;
  return { text: said.text, images: images as ChatImage[] };
}
/**
 * Send again on a phone or in a linked computer's tab, whose thread holds the host's thumbnails of images, never the images
 * (retryMessage cannot know them): what this device last sent (`sent`), when the thread ends in such an error and the
 * last message in it is that one, seen as the host passed it back.
 */
export function retryRemote(items: readonly ChatItem[], sent: { text: string; images: ChatImage[] } | null | undefined): { text: string; images: ChatImage[] } | null {
  const last = items.at(-1); if (!sent || last?.kind !== 'notice' || !last.error || last.withdrawn) return null;
  const said = [...items].reverse().find((item): item is Extract<ChatItem, { kind: 'user' }> => item.kind === 'user');
  return said && said.text === withImageCount(sent.text, sent.images.length, said.images.length) && (sent.text.trim() || sent.images.length) ? sent : null;
}

/**
 * The person's message as another device or the agent's transcript has it: the host's thumbnails of its images (only
 * valid ones: a linked computer may run another version), and how many images there were beyond them.
 */
function saidElsewhere(text: string, images: unknown, thumbnails: unknown, at: string): ChatItem {
  const shown = thumbnailsOf(thumbnails); return { kind: 'user', order: ++counter, id: nextId(), text: withImageCount(text, images, shown.length), images: shown, at };
}
/** Claude's side of the conversation, from the host. */
export function applyChatEvent({ sessionId, runId, event }: ChatEnvelope) {
  if (thread(sessionId).runId !== runId) return;
  // Streamed text: gathered and applied once a frame (flushChatDeltas).
  if (event.type === 'delta') {
    const pending = pendingDeltas.get(sessionId) ?? { runId, texts: new Map<string, string>() }; pendingDeltas.set(sessionId, pending);
    pending.texts.set(event.messageId, (pending.texts.get(event.messageId) ?? '') + event.text); scheduleFlush(); return;
  }
  update(sessionId, (current) => {
    const items = [...current.items];
    const assistant = (id: string) => {
      const index = assistantAt(items, id);
      if (index >= 0) return index;
      items.push({ kind: 'assistant', order: ++counter, id, blocks: [], streaming: '' }); return items.length - 1;
    };
    switch (event.type) {
      case 'ready': return { ...current, model: event.model, effort: event.effort, later: false };
      // Kept only while the chat rests: one that comes as a new turn starts is already out of date.
      case 'suggestion': return current.busy ? current : { ...current, suggestion: { text: event.text, ...(event.by ? { by: event.by } : {}) } };
      case 'table': return { ...current, table: event.table };
      // From another computer it may be a newer Trace's: only well-formed commands are kept.
      case 'commands': return { ...current, commands: knownCommands(event.commands) };
      // The channel's setting, not the thread (handled where chat events arrive).
      case 'model': return { ...current, ...(event.model ? { model: event.model } : {}), ...(event.effort !== undefined ? { effort: effortLabel(event.effort) || undefined } : {}), ...(event.next !== undefined ? { later: event.next } : {}) };
      case 'permissions': case 'context-window': case 'agent-usage': return current;
      case 'assistant': {
        // Claude sends each block of a reply (thinking, text, a tool call) as its own message with the same id.
        const index = assistant(event.messageId); const item = items[index] as Extract<ChatItem, { kind: 'assistant' }>; const blocks = [...item.blocks];
        for (const block of event.blocks) {
          const duplicate = blocks.some((existing) => existing.type === block.type && (block.type === 'tool' ? (existing as { id: string }).id === block.id : (existing as { text: string }).text === block.text));
          if (!duplicate) blocks.push(block);
        }
        items[index] = { ...item, blocks, streaming: event.blocks.some((block) => block.type === 'text') ? '' : item.streaming };
        return { ...current, items, suggestion: null };
      }
      // An Agent call's result: its subagent has finished (a background one's comes as it starts; its next step reopens it).
      case 'tool-result': { const agent = current.agents?.[event.toolUseId]; return { ...current, results: { ...current.results, [event.toolUseId]: { text: event.text, isError: event.isError, image: event.image } }, ...(agent && !agent.ended ? { agents: { ...current.agents, [event.toolUseId]: { ...agent, ended: true } } } : {}) }; }
      // Kept per subagent, its last SUBAGENT_STEPS; a step already kept (a replay over what came live) is not added twice.
      case 'subagent': {
        // A kind of step this version does not know (a newer linked computer's) is left out.
        const agent = current.agents?.[event.parentId]; if (!STEP_KINDS.has(event.step?.kind) || typeof event.index !== 'number' || (agent && event.index < agent.first + agent.steps.length)) return current;
        const steps = [...(agent?.steps ?? []), event.step]; const over = Math.max(0, steps.length - SUBAGENT_STEPS);
        return { ...current, agents: { ...current.agents, [event.parentId]: { steps: over ? steps.slice(over) : steps, first: (agent?.first ?? event.index) + over, ended: false } } };
      }
      // Once: a window that loaded again is told the approvals still open (PtyManager.replayChat), one of which it may have heard live.
      case 'permission': return items.some((item) => item.kind === 'permission' && item.id === event.requestId) ? current : { ...current, suggestion: null, items: [...items, { kind: 'permission', order: ++counter, id: event.requestId, toolName: event.toolName, description: event.description, input: event.input, canAllowEdits: event.canAllowEdits, answer: null, ...(event.toolUseId ? { toolUseId: event.toolUseId } : {}), ...(event.tool ? { tool: event.tool } : {}), ...(event.beyond ? { beyond: true as const } : {}), ...(event.folders?.length ? { folders: event.folders } : {}) }] };
      // Answers come only with a question answered (in any window): every window then shows it answered, with them.
      case 'permission-done': { const answers = answersOf(event.answers); return { ...current, items: items.map((item) => item.kind !== 'permission' || item.id !== event.requestId ? item : answers ? { ...item, answer: 'allowed', answers } : event.skipped ? { ...item, answer: 'denied' } : item.answer ? item : { ...item, answer: 'closed' }) }; }
      case 'notice': return { ...current, items: [...items, { kind: 'notice', order: ++counter, id: nextId(), text: event.text, error: false }] };
      // The window adds the person's message itself when it is sent; one sent from a phone or another computer is added here,
      // with the host's thumbnails of its images, or how many there were when it has none.
      // At a hierarchy table it goes to the planner first, so this chat (the builder) is not busy yet, as when sent here (ChatView).
      // At a discussion table one for other seats only ("@Codex …") leaves this chat idle: no reply of its own would end it.
      case 'user': return event.remote ? { ...current, suggestion: null, busy: current.busy || (current.table?.kind !== 'hierarchy' && (!current.table?.seats?.length || leadAddressed(event.text, current.table.seats))), items: [...items, saidElsewhere(event.text, event.images, event.thumbnails, new Date().toISOString())] } : current;
      case 'history': {
        // A resumed conversation's earlier messages, unless this window still shows the conversation itself. A chat taken up
        // in the middle of a reply is working either way (its Stop and working line), until that reply's `done`.
        const busy = current.busy || event.working === true;
        if (items.some((item) => item.kind === 'user' || item.kind === 'assistant') || !event.messages.length) return busy === current.busy ? current : { ...current, busy };
        const earlier: ChatItem[] = event.messages.map((message) => message.role === 'user'
          ? saidElsewhere(message.text, message.images, message.thumbnails, '')
          : { kind: 'assistant', order: ++counter, id: nextId(), blocks: message.blocks, streaming: '' });
        return { ...current, busy, results: { ...event.results, ...current.results }, items: [...earlier, { kind: 'notice', order: ++counter, id: nextId(), text: 'Resumed. The messages above are from the saved conversation.', error: false }] };
      }
      // `settled` ends a reply Claude started by itself: the same for what the thread shows, and it carries no error.
      case 'done': case 'settled': {
        // Streamed text that never got its final message (an interruption) stays as it was.
        // An approval still open when its reply ended no longer belongs to anything, unless the agent says it still waits on it (`open`).
        const open = new Set(event.open ?? []);
        const settled = items.map((item) => item.kind === 'assistant' && item.streaming ? { ...item, blocks: [...item.blocks, { type: 'text' as const, text: item.streaming }], streaming: '' } : item.kind === 'permission' && !item.answer && !open.has(item.id) ? { ...item, answer: 'closed' as const } : item);
        const stop = event.type === 'done' ? stopLine(event) : null;
        return { ...current, busy: false, later: false, results: endTools(current), agents: endAgents(current), items: event.type === 'done' && event.isError && event.error ? [...settled, stop ? { kind: 'notice', order: ++counter, id: nextId(), text: stop, error: false } : { kind: 'notice', order: ++counter, id: nextId(), text: event.error, error: true }] : settled };
      }
      // A newer Trace on a linked computer may send events this version does not know: they leave the thread as it is.
      default: return current;
    }
  });
}
