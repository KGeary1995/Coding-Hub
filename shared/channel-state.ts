import type { RemoteChannel } from './remote';

/** What a channel is doing, as the Midnight design shows it (docs/design/midnight/README.md, section 5). */
export type ChannelState = 'idle' | 'starting' | 'working' | 'ready' | 'waiting' | 'done' | 'finished' | 'failed' | 'limit';

/**
 * Each state's word, the same on a tile, the status bar, a linked computer's tab and the phone (one list, so they never
 * drift apart). `done` is "Replied" since 1.72 ("Done" until then), as "Done" is also the Tasks board's last column,
 * which means checked by the person.
 */
export const STATE_WORDS: Record<ChannelState, string> = { idle: 'Idle', starting: 'Starting', working: 'Working', ready: 'Ready', waiting: 'Needs you', done: 'Replied', finished: 'Finished', failed: 'Failed', limit: 'Near limit' };

/** The states a phone or a linked computer's tab can tell from what the channel's computer says of it (RemoteChannel). */
export type RemoteChannelState = Extract<ChannelState, 'waiting' | 'done' | 'working' | 'ready' | 'failed' | 'finished' | 'idle'>;
/**
 * A channel's state from what its computer says (RemoteChannel). That computer's window decides `ready` and `review`
 * with its own tiles' channelState (src/state/channel-state.ts), so a phone and a linked tab show what its tile shows.
 * Working is only a turn under way. A computer up to 1.71.2 does not say `ready`, so its running channels stay Working,
 * as they always showed; one before 1.72 does not say `review` either. Finished is the person's own mark there, and says
 * more than how its last run ended.
 */
export function remoteChannelState(channel: Pick<RemoteChannel, 'attention' | 'review' | 'running' | 'done' | 'ready' | 'failed' | 'finished'>): RemoteChannelState {
  if (!channel.running) return channel.finished ? 'finished' : channel.failed ? 'failed' : 'idle';
  return channel.attention || channel.review ? 'waiting' : channel.done ? 'done' : channel.ready ? 'ready' : 'working';
}
/** Whether a running channel is between turns, so a restart cuts nothing off. An unread reply does not say so by itself: another turn may have begun since. */
export const betweenTurns = (channel: Parameters<typeof remoteChannelState>[0]) => remoteChannelState({ ...channel, done: undefined }) === 'ready';
