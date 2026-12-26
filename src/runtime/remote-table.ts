import type { ChatRequest } from '../../shared/chat';
import type { RemoteChannel } from '../../shared/remote';

/** Waits until `find` returns something from the channel list as the computer updates it; null after `ms`. */
export async function channelWhere<T>(find: () => T | undefined | null, ms: number): Promise<T | null> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 300))) { const found = find(); if (found) return found; }
  return null;
}
/** What opening a table needs of the device: the computer's channel list as it is now, and the three requests it takes (a phone's and a linked computer's tab send them differently). */
export interface RemoteTableOps {
  channels: () => readonly RemoteChannel[];
  /** Adds a chat channel of `engine` in the same folder as the channel `like`. */
  add: (engine: 'claude' | 'codex', like: string) => Promise<void>;
  start: (sessionId: string) => Promise<void>;
  open: (request: ChatRequest) => Promise<unknown>;
}
/**
 * Round Table from a phone or another computer's tab: the other agent as a chat channel in the same folder on the
 * computer the chat runs on, started, then seated at this chat's table (this chat's agent drives first, two rounds), as
 * the desktop's people button does. The seats and duties editor stays on that computer. The error message, or null.
 */
export async function openSimpleTable(channel: RemoteChannel, ops: RemoteTableOps, wait: typeof channelWhere = channelWhere): Promise<string | null> {
  if ((channel.engine !== 'claude' && channel.engine !== 'codex') || !channel.runId) return 'This chat is not running.';
  const other = channel.engine === 'claude' ? 'codex' : 'claude'; const before = new Set(ops.channels().map((item) => item.sessionId));
  try {
    await ops.add(other, channel.sessionId);
    const added = await wait(() => ops.channels().find((item) => !before.has(item.sessionId) && item.engine === other && item.chat), 15000);
    if (!added) return 'The other agent’s channel did not appear. Check the computer.';
    await ops.start(added.sessionId);
    const partner = await wait(() => { const item = ops.channels().find((candidate) => candidate.sessionId === added.sessionId); return item?.running && item.runId ? item : null; }, 60000);
    if (!partner?.runId) return `${other === 'codex' ? 'Codex' : 'Claude Code'} did not start. Check its channel.`;
    await ops.open({ action: 'table-open', sessionId: channel.sessionId, runId: channel.runId, partner: { sessionId: partner.sessionId, runId: partner.runId }, driver: channel.engine, rounds: 2 });
    return null;
  } catch (e) { return (e as Error).message; }
}
