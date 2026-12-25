import type { Session } from '../../shared/types';
import type { UsageRecord } from '../../shared/hub';
import type { Task } from '../../shared/workbench';
import { waitingImageCount, type RoundTableState } from '../../shared/chat';
import { hiddenSeatIds } from '../../shared/table-seats';
import type { LinkedBotNews, LinkedComputer } from '../../shared/remote';
import type { BotChatView } from '../../shared/bot-chat';
import type { BotView } from '../../shared/bots';
import { botAsks } from '../../shared/bot-teams';
import { channelAlerts, usageFor } from './channel-state';
import { HANDOFF_DETAIL, handoffPhase, handoffShown, tableLeadOf } from './handoff-store';
import { channelsOf } from './workspace-store';

/**
 * Everything waiting for the person, in one list: channels waiting for an approval (with the exact request and since
 * when), channels that failed, and tasks that stopped, went quiet or are ready for review. Each says what to do next.
 * A linked computer's channel that waits or failed is listed too, with that computer's id (it opens on its tab).
 */
export interface NeedsYouItem { key: string; kind: 'approval' | 'done' | 'failed' | 'limit' | 'task-blocked' | 'task-stopped' | 'task-unconfirmed' | 'task-quiet' | 'task-review' | 'table-waiting' | 'findings-unsaved' | 'plan-review' | 'bot'; title: string; detail: string; since: string | null; sessionId: string | null; taskId: string | null; action: 'answer' | 'retry' | 'handoff' | 'tasks' | 'save-findings' | 'open' | 'bot'; computerId?: string;
  /** A bot (docs/bots.md, section 22): it opens the Bots page at that bot, having no channel; with `computerId`, that computer's. */ botId?: string }
const ORDER: Record<NeedsYouItem['kind'], number> = { approval: 0, 'task-blocked': 1, failed: 2, 'task-stopped': 3, 'table-waiting': 4, 'task-unconfirmed': 5, 'task-quiet': 6, 'task-review': 7, limit: 8, bot: 8, 'findings-unsaved': 4, 'plan-review': 1, done: 9 };

export function needsYou(sessions: Session[], records: UsageRecord[], tasks: Task[], tables: Record<string, RoundTableState | null | undefined> = {}, computers: LinkedComputer[] = [], handoff: { phases: Parameters<typeof handoffPhase>[0]; automaticMemory?: boolean } = { phases: {} }, bots: readonly BotChatView[] = [], views: readonly BotView[] = [], elsewhere: Record<string, LinkedBotNews | undefined> = {}): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];
  // A bot's chat the host runs, waiting for an approval or an answer: named by its bot, opening the Bots page at it.
  for (const chat of bots) if (chat.status !== 'stopped' && chat.waiting && !sessions.some((session) => session.id === chat.sessionId)) items.push({ key: `b:${chat.sessionId}`, kind: 'approval', title: `${chat.name || 'A bot'} needs you`, detail: chat.waiting.message, since: chat.waiting.at, sessionId: chat.sessionId, taskId: null, action: 'answer', botId: chat.botId });
  // A bot with lessons or skills to look at, or something wrong only the person can put right: once, so not while its chat waits too.
  for (const bot of views) { const asks = botAsks(bot); if (asks && !items.some((item) => item.botId === bot.id)) items.push({ key: `n:${bot.id}`, kind: 'bot', title: bot.name, detail: `${asks}.`, since: null, sessionId: null, taskId: null, action: 'bot', botId: bot.id }); }
  // Findings of a closed table that could not be saved to shared memory: kept with the channel until saved.
  for (const session of sessions) { const record = session.roundTable; if (record?.findings?.length && !hiddenSeatIds(record, session.id).some((seat) => sessions.some((other) => other.id === seat))) items.push({ key: `s:${session.id}`, kind: 'findings-unsaved', title: 'Round Table findings not saved yet', detail: `${record.findings.length} ${record.findings.length === 1 ? 'finding' : 'findings'} from a closed table could not be written to shared memory.`, since: null, sessionId: session.id, taskId: null, action: 'save-findings' }); }
  // A hierarchy table's plan waits for the person's approval.
  for (const [sessionId, table] of Object.entries(tables)) if (table?.kind === 'hierarchy' && table.chain?.step === 'plan-review') items.push({ key: `p:${sessionId}`, kind: 'plan-review', title: 'A Round Table plan waits for your approval', detail: table.chain.task.length > 120 ? table.chain.task.slice(0, 120) + '…' : table.chain.task, since: null, sessionId, taskId: null, action: 'answer' });
  // A Round Table message kept from before a restart waits for the person to send or drop it.
  for (const [sessionId, table] of Object.entries(tables)) if (table?.waiting !== undefined && table.waitingKept) items.push({ key: `w:${sessionId}`, kind: 'table-waiting', title: 'Round Table message kept from before the restart', detail: (table.waiting.length > 120 ? table.waiting.slice(0, 120) + '…' : table.waiting) || `${waitingImageCount(table)} images`, since: null, sessionId, taskId: null, action: 'answer' });
  const taskOf = (sessionId: string) => tasks.find((task) => task.sessionId === sessionId && (task.status === 'active' || task.status === 'review'));
  for (const alert of channelAlerts(sessions, records)) {
    const session = sessions.find((item) => item.id === alert.sessionId); const task = taskOf(alert.sessionId);
    const onTask = task ? ` · task: ${task.title}` : '';
    if (alert.state === 'waiting') items.push({ key: `a:${alert.sessionId}`, kind: 'approval', title: alert.text, detail: (session?.attention?.message || 'The agent is asking for your approval.') + onTask, since: session?.attention?.at ?? null, sessionId: alert.sessionId, taskId: task?.id ?? null, action: 'answer' });
    else if (alert.state === 'failed') items.push({ key: `f:${alert.sessionId}`, kind: 'failed', title: alert.text, detail: (session?.error || 'The channel stopped with an error.') + onTask, since: session?.endedAt ?? null, sessionId: alert.sessionId, taskId: task?.id ?? null, action: 'retry' });
    else {
      // Near its context limit, a channel Trace saves the handoff for says so and opens the channel; else the person writes it.
      const shown = session ? handoffShown(session, sessions, usageFor(session, records), { automaticMemory: handoff.automaticMemory }, handoffPhase(handoff.phases, session), Boolean(tables[tableLeadOf(sessions, session)?.id ?? ''])) : 'manual';
      items.push({ key: `l:${alert.sessionId}`, kind: 'limit', title: alert.text, detail: HANDOFF_DETAIL[shown] + onTask, since: null, sessionId: alert.sessionId, taskId: task?.id ?? null, action: shown === 'manual' ? 'handoff' : 'open' });
    }
  }
  // Channels whose agent finished a turn the person has not looked at yet (1.32.1), after everything that asks something.
  channelsOf(sessions).forEach((session, index) => { if (session.unseen && session.status === 'running' && !session.attention && !items.some((item) => item.sessionId === session.id)) { const task = taskOf(session.id); items.push({ key: `d:${session.id}`, kind: 'done', title: `CH${index + 1} replied`, detail: 'Look at what it did.' + (task ? ` · task: ${task.title}` : ''), since: null, sessionId: session.id, taskId: task?.id ?? null, action: 'open' }); } });
  for (const task of tasks) {
    // A failed channel is listed above with its task; its task is not listed twice.
    if (task.sessionId && items.some((item) => item.taskId === task.id)) continue;
    if (task.status === 'active' && (task.outcome === 'stopped' || task.outcome === 'failed')) items.push({ key: `t:${task.id}`, kind: 'task-stopped', title: `Task ${task.outcome === 'failed' ? 'failed' : 'stopped'}: ${task.title}`, detail: task.outcome === 'failed' ? 'Its channel failed before the agent finished. Send it again, or move it on.' : 'Its channel stopped before the agent finished (also after Trace restarts). Send it again, or move it on.', since: task.sentAt ?? null, sessionId: task.sessionId, taskId: task.id, action: 'tasks' });
    else if (task.status === 'active' && task.outcome === 'blocked') items.push({ key: `t:${task.id}`, kind: 'task-blocked', title: `Task waiting for you: ${task.title}`, detail: task.outcomeNote || 'The agent said TASK BLOCKED: it needs you before it goes on.', since: task.sentAt ?? null, sessionId: task.sessionId, taskId: task.id, action: 'answer' });
    else if (task.status === 'active' && task.outcome === 'unconfirmed') items.push({ key: `t:${task.id}`, kind: 'task-unconfirmed', title: `Task not confirmed done: ${task.title}`, detail: 'The agent ended its turn without TASK COMPLETE. It may have asked you something.', since: task.sentAt ?? null, sessionId: task.sessionId, taskId: task.id, action: 'answer' });
    else if (task.status === 'active' && task.outcome === 'quiet') items.push({ key: `t:${task.id}`, kind: 'task-quiet', title: `Task gone quiet: ${task.title}`, detail: 'Its channel has drawn nothing for 45 seconds. Look whether the agent finished or is waiting.', since: task.sentAt ?? null, sessionId: task.sessionId, taskId: task.id, action: 'tasks' });
    else if (task.status === 'review') items.push({ key: `t:${task.id}`, kind: 'task-review', title: `Ready for review: ${task.title}`, detail: 'The agent said TASK COMPLETE. Check the changes, then mark it done.', since: task.sentAt ?? null, sessionId: task.sessionId, taskId: task.id, action: 'tasks' });
  }
  // Its bots, as this computer's: a chat that asks something before what there is to look at.
  for (const computer of computers) if (computer.linked && computer.connected) for (const bot of botsWaiting(elsewhere[computer.id])) items.push({ key: `lb:${computer.id}:${bot.botId}`, kind: bot.chat ? 'approval' : 'bot', title: bot.chat ? `${bot.name} on ${computer.name} needs you` : `${bot.name} on ${computer.name}`, detail: bot.detail, since: null, sessionId: null, taskId: null, action: bot.chat ? 'answer' : 'bot', computerId: computer.id, botId: bot.botId });
  for (const computer of computers) if (computer.linked && computer.connected) for (const channel of computer.channels) {
    const base = { since: null, sessionId: channel.sessionId, taskId: null, computerId: computer.id };
    if (channel.running && channel.attention) items.push({ ...base, key: `la:${computer.id}:${channel.sessionId}`, kind: 'approval', title: `${computer.name} CH${channel.channel} needs approval`, detail: channel.attention, action: 'answer' });
    // Its tile there shows Needs you for a hierarchy plan at review (1.72), so it is listed here as well.
    else if (channel.running && channel.review) items.push({ ...base, key: `lp:${computer.id}:${channel.sessionId}`, kind: 'plan-review', title: `${computer.name} CH${channel.channel}: a Round Table plan waits for your approval`, detail: channel.title, action: 'answer' });
    else if (!channel.running && channel.failed && !channel.finished) items.push({ ...base, key: `lf:${computer.id}:${channel.sessionId}`, kind: 'failed', title: `${computer.name} CH${channel.channel} failed`, detail: channel.failed, action: 'retry' });
  }
  return items.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.since ?? '').localeCompare(b.since ?? ''));
}

/** A connected computer's bots that wait for the person, each once: one whose chat asks something, else what it has to look at. */
export const botsWaiting = (news: LinkedBotNews | undefined): { botId: string; name: string; team?: string; detail: string; chat: boolean }[] => {
  const chats = news?.running.filter((chat) => chat.waiting) ?? [];
  return [...chats.map(({ botId, name, team, waiting }) => ({ botId, name, team, detail: waiting!, chat: true })), ...(news?.asks ?? []).filter((ask) => !chats.some((chat) => chat.botId === ask.botId)).map(({ botId, name, team, asks }) => ({ botId, name, team, detail: `${asks}.`, chat: false }))];
};

/** How long something has waited: "4 min", "2 h", "3 d". */
export function waited(since: string | null, now = Date.now()) {
  if (!since) return ''; const minutes = Math.max(0, Math.round((now - Date.parse(since)) / 60000));
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} d`;
}
