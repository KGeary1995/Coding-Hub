import type { RemoteChannel } from '../shared/remote';

/**
 * A channel's state on the phone, in the words the computer's tiles use (src/state/channel-state.ts). Working is only a
 * turn under way: a running channel whose computer says it is between turns (`ready`, after 1.71.2) is Ready. A computer
 * before that does not say, so its running channels stay Working, as they always showed.
 */
export type PhoneChannelState = 'waiting' | 'done' | 'working' | 'ready' | 'failed' | 'idle';
export function channelState(channel: Pick<RemoteChannel, 'attention' | 'running' | 'done' | 'ready' | 'failed'>): PhoneChannelState {
  return channel.attention ? 'waiting' : channel.running && channel.done ? 'done' : channel.running ? (channel.ready ? 'ready' : 'working') : channel.failed ? 'failed' : 'idle';
}
export const STATE_WORD: Record<PhoneChannelState, string> = { waiting: 'Needs you', done: 'Done', working: 'Working', ready: 'Ready', failed: 'Failed', idle: 'Idle' };
/** The word's colour class (phone.css tones): working in its engine's colour, as on the computer's tiles; Ready the same, quieter (the card's edge stays the engine's). */
export function stateTone(channel: Pick<RemoteChannel, 'attention' | 'running' | 'done' | 'ready' | 'failed' | 'engine'>) {
  const now = channelState(channel);
  return now === 'waiting' ? 'waiting' : now === 'done' ? 'done' : now === 'working' ? channel.engine : now === 'ready' ? 'ready' : now === 'failed' ? 'danger' : 'neutral';
}

/**
 * Why a task needs the person, as Needs you and the task's own card say it, or null when it does not: ready for review,
 * or still Working while its channel stopped, failed, went quiet or says it is blocked.
 */
export function taskFlag(task: { status: string; outcome?: string }): string | null {
  if (task.status === 'review') return 'ready for review';
  if (task.status !== 'working' || !task.outcome || task.outcome === 'finished') return null;
  return ({ failed: 'channel failed', stopped: 'channel stopped', blocked: 'waiting for you', unconfirmed: 'not confirmed done' } as Record<string, string>)[task.outcome] ?? 'gone quiet';
}

/**
 * When a plan limit resets, in a few words: "resets in 40 min", "resets in 5 h", then a day and time ("resets Mon 09:00").
 * A time the CLI words itself ("Oct 31 at 7:59am") is kept as it says it; none says nothing.
 */
export function resetText(resets: string | null, now = Date.now()): string {
  if (!resets) return '';
  const at = /^\d{4}-\d{2}-\d{2}T/.test(resets) ? Date.parse(resets) : NaN;
  if (!Number.isFinite(at)) return `resets ${resets}`;
  const minutes = Math.round((at - now) / 60000);
  if (minutes <= 0) return 'resets now';
  if (minutes < 60) return `resets in ${minutes} min`;
  if (minutes < 24 * 60) return `resets in ${Math.round(minutes / 60)} h`;
  return `resets ${new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
}
