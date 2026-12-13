import { create } from 'zustand';
import type { Task, TaskOutcome, TaskSent, TaskWatch } from '../../shared/workbench';
import type { ChannelTranscript } from '../../shared/remote';
import type { ChatBlock, RoundTableState } from '../../shared/chat';
import { promptMark, replyToTask, screenSignal, taskSignal } from '../../shared/task-signal';
import { terminalLines } from '../runtime/terminals';
import { workbench } from '../runtime/workbench';
import { useWorkspaceStore } from './workspace-store';
import { activitySamples } from './activity-store';
import { sendMark } from './task-evidence';
import { useChatStore } from './chat-store';
import { sendToChannel } from '../runtime/send-to-channel';
import { dropPreparedTask } from '../runtime/coaching';
import { hierarchyDetached } from './hierarchy-state';
import { isAgentConfig, isChatEngineConfig, isChatRun, readsFromScreen } from '../../shared/types';

/** The columns, in the person's words. */
export const TASK_COLUMNS: { status: Task['status']; label: string; hint: string }[] = [
  { status: 'queued', label: 'To do', hint: 'Not sent yet' },
  { status: 'active', label: 'Working', hint: 'The agent has it' },
  { status: 'review', label: 'Ready for review', hint: 'The agent says it is finished' },
  { status: 'done', label: 'Done', hint: 'You checked it' },
];
/**
 * Task coordination as the window shows it: the tasks, each open task's changes and warnings (read every 30 s), and a
 * channel a new task was started from.
 */
export const useTaskStore = create<{ tasks: Task[]; watch: TaskWatch; draftFor: string | null; error: string }>(() => ({ tasks: [], watch: { changed: {}, warnings: [] }, draftFor: null, error: '' }));

export async function loadTasks() { const load = ++loadsStarted; try { useTaskStore.setState({ tasks: await workbench<Task[]>({ action: 'task-list' }), error: '' }); loadedSince = Math.max(loadedSince, load); } catch (error) { useTaskStore.setState({ error: (error as Error).message }); } }
export async function saveTask(task: Omit<Task, 'id' | 'createdAt'> & { id?: string }) {
  // Fields the host keeps itself are left out; task-save refuses them.
  const { sentAt: _sent, baseline: _baseline, designRef: _design, createdAt: _created, outcome: _outcome, outcomeNote: _note, pullRequest: _pr, sendId: _send, ...fields } = task as Task;
  const saved = await workbench<Task>({ action: 'task-save', ...fields }); await loadTasks(); return saved;
}
export async function removeTask(id: string) { await workbench({ action: 'task-remove', id }); await loadTasks(); }
export async function setTaskStatus(id: string, status: Task['status'], outcome?: TaskOutcome, outcomeNote?: string) { await workbench({ action: 'task-status', id, status, ...(outcome ? { outcome, ...(outcomeNote ? { outcomeNote } : {}) } : {}) }); await loadTasks(); }
/** What a task card says about how Trace moved or flagged it; nothing when the agent simply finished. */
export const OUTCOME_TEXT: Record<TaskOutcome, string> = { finished: '', quiet: 'The channel has drawn nothing for 45 seconds. The agent may be finished, or waiting for you: look, then move it on by hand.', stopped: 'The channel stopped before the agent finished. Send it again, or move it on by hand.', failed: 'The channel failed before the agent finished. Send it again, or move it on by hand.', blocked: 'The agent is waiting for you (TASK BLOCKED). Answer it in its channel.', unconfirmed: 'The agent ended its turn without saying TASK COMPLETE: it may have asked you something, or stopped part way. Read its reply, then answer it or move the task on by hand.' };
export async function refreshTaskWatch() {
  if (!useTaskStore.getState().tasks.some((task) => task.sentAt && (task.status === 'active' || task.status === 'review'))) { useTaskStore.setState({ watch: { changed: {}, warnings: [] } }); return; }
  try { useTaskStore.setState({ watch: await workbench<TaskWatch>({ action: 'task-watch' }) }); } catch { /* Kept as it was. */ }
}
/** Starts a task in the Tasks screen from a channel: its form opens with that channel and its folder. */
export function newTaskFor(sessionId: string) { useTaskStore.setState({ draftFor: sessionId }); useWorkspaceStore.getState().setView('tasks'); }

/**
 * Sends a task to its channel: Trace notes what was already changed in the project, then types the task into the agent
 * (as one message: the goal, its files, and to report what it changed). The channel must be running. `note`: one line
 * added after the task (a new worktree whose setup failed says so to its agent).
 */
export async function sendTask(id: string, note = '') {
  const task = useTaskStore.getState().tasks.find((item) => item.id === id); if (!task?.sessionId) throw new Error('Choose the channel to give this task to first.');
  const session = useWorkspaceStore.getState().sessions.find((item) => item.id === task.sessionId);
  if (!session || session.status !== 'running' || !session.runId) throw new Error('Start that channel first, then send the task.');
  // A task's outcome is read back from the chat's own thread, the CLI's transcript, or for a Gemini terminal from its screen.
  if (!isAgentConfig(session.config)) throw new Error('Give tasks to an agent’s channel (Claude Code, Codex, Gemini or one you added), not a terminal.');
  // A terminal waiting on an approval would take the prompt's Enter as the answer (often Yes): the person answers first.
  if (!isChatRun(session.config) && session.attention) throw new Error('That channel is waiting for you. Answer what it asks first, then send the task.');
  // A hierarchy channel whose table is not open would give the task to the builder alone, unplanned and unreviewed.
  const detached = hierarchyDetached(session.id); if (detached) throw new Error(detached);
  const { prompt } = await workbench<TaskSent>({ action: 'task-send', id });
  // A chat leading a Round Table passes the task to both agents, as a message typed there would (sendToChannel).
  const sent = await sendToChannel(session, note ? `${prompt} ${note}` : prompt);
  if (!sent) { await setTaskStatus(id, 'queued'); throw new Error('The task could not be typed into that channel. It is back in To do.'); }
  // A scheduled run's Send first request for this task (scheduled-run.ts) is done with: pressed later, it would send it twice.
  dropPreparedTask(session.id, id);
  await loadTasks(); void refreshTaskWatch();
}

type Said = { role: 'user' | 'assistant'; text: string };
const textOf = (blocks: ChatBlock[]) => blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n');
/** A channel's conversation as the CLI recorded it (for terminals, whose screen Trace cannot read); null when unreadable. */
async function transcriptOf(sessionId: string): Promise<Said[] | null> {
  try { return saidOf(await workbench<ChannelTranscript>({ action: 'channel-transcript', sessionId })); } catch { return null; }
}
const saidOf = (transcript: ChannelTranscript | null) => (transcript?.messages ?? []).map((message): Said => message.role === 'user' ? { role: 'user', text: message.text } : { role: 'assistant', text: textOf(message.blocks) });
/**
 * One sent task's part of the conversation (from its prompt), however long the channel's history: the whole transcript
 * is only its newest part, so an older task's prompt can fall out of it. The whole transcript when the host has no such
 * part (null), or refuses the action (an older host).
 */
async function taskTranscriptOf(sessionId: string, task: Task): Promise<Said[] | null> {
  if (task.sendId) { const part = await workbench<ChannelTranscript>({ action: 'channel-task-transcript', sessionId, mark: sendMark(task) }).catch(() => null); if (part) return saidOf(part); }
  return transcriptOf(sessionId);
}
/** What a chat channel drew (at a Round Table, the seat's own conversation, which has the task as Trace passed it). */
function chatOf(sessionId: string): Said[] {
  const items = useChatStore.getState().threads[sessionId]?.items ?? [];
  return items.flatMap((item): Said[] => item.kind === 'user' ? [{ role: 'user', text: item.text }] : item.kind === 'assistant' ? [{ role: 'assistant', text: textOf(item.blocks) }] : []);
}
/** The newest reply to a task in a channel's conversation as the CLI recorded it. */
async function lastReply(sessionId: string, task: Task): Promise<string | null> { const said = await taskTranscriptOf(sessionId, task); return said ? replyToTask(said, task) : null; }
/** The newest reply to a task that a chat channel drew. */
export function chatReply(sessionId: string, task: Task): string | null { return replyToTask(chatOf(sessionId), task); }

/** A channel's working tasks, the one sent last first. */
function activeOn(sessionId: string) {
  return useTaskStore.getState().tasks.filter((item) => item.sessionId === sessionId && item.status === 'active' && item.sentAt)
    .sort((a, b) => Date.parse(b.sentAt!) - Date.parse(a.sentAt!));
}
/**
 * The task a turn end is about. One working on the channel: that one. Several (an earlier one not yet confirmed when
 * the next was sent): the one whose prompt the agent last received in the conversation, so a newer task typed while the
 * agent was still on the older one does not take the older one's reply. When that cannot be told (the conversation
 * could not be read, or holds none of their prompts), none: guessing could move the wrong task, and the automation
 * reads each task's own reply again later (startTaskAutomation).
 */
function taskOfTurn(active: Task[], said: Said[] | null): Task | undefined {
  if (active.length === 1) return active[0];
  if (!said) return undefined;
  let found: Task | undefined; let at = -1;
  for (const task of active) { const mark = promptMark(task); said.forEach((message, index) => { if (message.role === 'user' && message.text.includes(mark) && index > at) { at = index; found = task; } }); }
  return found;
}
/**
 * The agent ended a turn in a channel (Claude Code's Stop hook, or a chat reply ending). Its task is done only when the
 * reply ends with TASK COMPLETE (task-signal.ts); TASK BLOCKED: … leaves it in Working, waiting for the person, and any
 * other ending (a question, a stop part way) leaves it in Working, marked unconfirmed. An error or interruption: failed.
 * Only the reply after the task's own prompt counts. `from` is where to read it: a chat's own conversation (at a Round
 * Table, the driver seat's), the reply itself, or by default the CLI's transcript of `sessionId` (null when unreadable:
 * the task is then left unconfirmed, never guessed done).
 */
export async function taskTurnDone(sessionId: string, failed = false, from?: { chat: string } | { text: string | null }) {
  // At a Round Table, a task sent while the agents were busy waits there (`table.waiting`) though its prompt already shows
  // in the thread: until it goes, it is neither this turn's task nor a prompt the agents received.
  const waiting = useChatStore.getState().threads[sessionId]?.table?.waiting?.trim() ?? '';
  const delivered = (text: string) => !waiting || !text.trim() || !waiting.includes(text.trim());
  const active = activeOn(sessionId).filter((task) => !waiting.includes(promptMark(task))); if (!active.length) return;
  // A terminal turn ending within seconds of every send (see below) is not read at all: the transcript can be 8 MB.
  if (!from && active.every((task) => Date.now() - Date.parse(task.sentAt!) <= 5000)) return;
  // Gemini's and a custom agent's conversations are not readable: the signal is read from the screen, after the task's prompt (screenSignal).
  const engine = useWorkspaceStore.getState().sessions.find((session) => session.id === sessionId)?.config.engine; const screen = !from && engine !== undefined && readsFromScreen(engine);
  const said = screen || (from && 'text' in from) ? null : from ? chatOf(from.chat).filter((message) => message.role !== 'user' || delivered(message.text)) : await transcriptOf(sessionId);
  const task = taskOfTurn(active, said); if (!task) return;
  const given = from && 'text' in from ? from.text : screen ? screenSignal(terminalLines(sessionId) ?? [], promptMark(task)) : null;
  // A terminal turn that ends within seconds of the send is the CLI taking the message, not the work (Claude Code's
  // Stop hook fires then too). A chat's turn end is a real reply, however quick ("TASK BLOCKED: which file?").
  if (!from && Date.now() - Date.parse(task.sentAt!) <= 5000) return;
  if (failed) { if (task.outcome !== 'failed') await setTaskStatus(task.id, 'active', 'failed').catch(() => {}); return; }
  const reply = said ? replyToTask(said, task) : given;
  const signal = taskSignal(reply ?? '');
  if (signal?.kind === 'complete') await setTaskStatus(task.id, 'review', 'finished').catch(() => {});
  else if (signal?.kind === 'blocked') await setTaskStatus(task.id, 'active', 'blocked', signal.reason).catch(() => {});
  else if (task.outcome !== 'unconfirmed') await setTaskStatus(task.id, 'active', 'unconfirmed').catch(() => {});
}
/**
 * Moves working tasks along by themselves, and reads the open tasks' changes every 30 s. A channel that stops or fails
 * leaves its task in Working, marked, since the work was cut short rather than finished. A CLI that does not say when a
 * turn ends (Codex in a terminal) only gets a mark on its task once the channel has drawn nothing for 45 s, a minute or
 * more after the task was sent: silence is not completion, so the person moves it on. The mark goes when output resumes.
 */
/** When each quiet terminal task's reply was last read, and what it said: read again only when it may have changed. */
const rechecked = new Map<string, { at: number; reply: string }>();
/**
 * A hierarchy Round Table's verdict moves the task given to its channel: APPROVED (the final review's, or the last review's
 * when no seat gives a final one) sends it to Ready for
 * review; a table that needs the person, or was stopped, marks it so. The builder's own turn ends say nothing here.
 */
export function chainTasks(leadId: string, table: RoundTableState) {
  if (table.kind !== 'hierarchy' || !table.chain) return;
  // The task the chain is working on: only the one whose prompt it carries. A chain carrying no task's prompt (something
  // typed at the table, or a verdict published again after its task moved on) marks nothing: a verdict on one task must
  // never move another.
  const active = activeOn(leadId); const chainTask = table.chain.task;
  const task = active.find((item) => chainTask.includes(sendMark(item))); if (!task) return;
  const { step, verdict, note } = table.chain;
  if (step === 'done' && verdict === 'approved') void setTaskStatus(task.id, 'review', 'finished').catch(() => {});
  // Compared as it is stored (cut to 500 characters, or a default), so a long or empty note is not written again on every table event.
  else if (step === 'needs-you') { const stored = note.slice(0, 500) || 'The Round Table needs you.'; if (task.outcome !== 'blocked' || task.outcomeNote !== stored) void setTaskStatus(task.id, 'active', 'blocked', stored).catch(() => {}); }
  else if (step === 'plan-review' && task.outcome !== 'blocked') void setTaskStatus(task.id, 'active', 'blocked', 'The plan is waiting for your approval.').catch(() => {});
  else if (step === 'stopped' && task.outcome !== 'stopped') void setTaskStatus(task.id, 'active', 'stopped').catch(() => {});
  else if (!['done', 'needs-you', 'plan-review', 'stopped', 'idle'].includes(step) && task.outcome && task.outcome !== 'finished') void setTaskStatus(task.id, 'active').catch(() => {});
}
/**
 * Sends a hierarchy table removed without starting them, not yet put back in To do. Each keeps the prompt that was sent
 * (its mark names the send: `Task <sendId>: …`), so a retry moves only that send, never the same task sent again since.
 * One stays until it is written, or until a task list loaded after the discard has no working task for it.
 */
const returning: { leadId: string; text: string; running: string; loads: number }[] = [];
/** Task list loads started, and the latest one that finished: a discard is settled only by a load started after it. */
let loadsStarted = 0; let loadedSince = 0;
/**
 * Tasks from Tasks a hierarchy table removed without starting them (the person dropped them, or closed the table):
 * back to To do. Only working tasks on that channel whose prompt is one of `texts`, and never the task the table is on
 * (`running`, its chain's task). Retried on every automation tick until written.
 */
export function returnTasks(leadId: string, texts: string[], running = '') {
  for (const text of texts) returning.push({ leadId, text, running, loads: loadsStarted });
  return flushReturns();
}
let flushing: Promise<void> | null = null;
function flushReturns(): Promise<void> {
  // One pass at a time; a discard arriving meanwhile is taken by the next pass (at once, or at the next tick).
  if (flushing) return flushing.then(() => flushReturns());
  flushing = (async () => {
    let reloaded = false;
    for (const entry of [...returning]) {
      const done = () => { const index = returning.indexOf(entry); if (index >= 0) returning.splice(index, 1); };
      const task = useTaskStore.getState().tasks.find((item) => { if (item.sessionId !== entry.leadId || item.status !== 'active') return false; const mark = sendMark(item); return entry.text.includes(mark) && !entry.running.includes(mark); });
      if (!task) {
        // Not on the list this window has: settled once a list loaded after the discard says so; until then, load it.
        if (loadedSince > entry.loads) done(); else if (!reloaded) { reloaded = true; await loadTasks(); }
        continue;
      }
      try { await setTaskStatus(task.id, 'queued'); done(); }
      catch (error) { useTaskStore.setState({ error: `“${task.title}” could not be put back in To do (${(error as Error).message}). Trace tries again.` }); }
    }
  })().finally(() => { flushing = null; });
  return flushing;
}
export function startTaskAutomation() {
  let ticks = 0;
  const tick = () => {
    const sessions = useWorkspaceStore.getState().sessions;
    for (const task of useTaskStore.getState().tasks) {
      if (task.status !== 'active' || !task.sentAt || !task.sessionId) continue;
      const session = sessions.find((item) => item.id === task.sessionId); const since = Date.now() - Date.parse(task.sentAt);
      if (!session || session.status === 'exited' || session.status === 'error' || session.status === 'idle') { const outcome = session?.status === 'error' ? 'failed' : 'stopped'; if (since > 5000 && task.outcome !== outcome) void setTaskStatus(task.id, 'active', outcome).catch(() => {}); continue; }
      if (session.attention) continue;
      // A channel silent for the whole trace has no samples of its own; it reads as silence, not as unknown.
      const recent = activitySamples(session.id).slice(-45);
      // A quiet terminal (Codex, which reports no turn end here): its transcript may say TASK COMPLETE or BLOCKED. A task
      // already marked (blocked, not confirmed, quiet) is read again whenever its reply changed, at most every 30 s, so a
      // later TASK COMPLETE after the person answered is not missed.
      if (since > 60000 && !(isChatEngineConfig(session.config) && session.config.chat) && recent.length >= 45 && recent.every((value) => value === 0)) {
        const last = rechecked.get(task.id);
        if ((!task.outcome || task.outcome === 'blocked' || task.outcome === 'unconfirmed' || task.outcome === 'quiet') && (!last || Date.now() - last.at > 30000)) void lastReply(session.id, task).then((reply) => {
          const seen = rechecked.get(task.id); rechecked.set(task.id, { at: Date.now(), reply: reply ?? '' }); if (task.outcome && seen && seen.reply === (reply ?? '')) return;
          const signal = taskSignal(reply ?? '');
          return signal?.kind === 'complete' ? setTaskStatus(task.id, 'review', 'finished') : signal?.kind === 'blocked' ? (task.outcome === 'blocked' && task.outcomeNote === signal.reason ? undefined : setTaskStatus(task.id, 'active', 'blocked', signal.reason)) : task.outcome ? undefined : setTaskStatus(task.id, 'active', 'quiet');
        }).catch(() => {});
      }
      else if (task.outcome === 'quiet' && recent.some((value) => value > 0)) void setTaskStatus(task.id, 'active').catch(() => {});
    }
    if (returning.length) void flushReturns();
    // Every 30 s: the open tasks' changes, and the board itself, so a task moved from a phone shows here too.
    if (++ticks % 6 === 0) { void refreshTaskWatch(); void loadTasks(); }
  };
  void loadTasks().then(() => refreshTaskWatch());
  const timer = setInterval(tick, 5000); return () => clearInterval(timer);
}
