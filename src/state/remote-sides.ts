import { create } from 'zustand';
import type { RemoteChannel, RemoteSide } from '../../shared/remote';

/**
 * Side questions on another computer's chats, as its channel list says them (RemoteChannel `aside`, `side`): kept apart
 * from the chat's view, which is drawn once for a run while a side chat opens and closes under it.
 */
export const useRemoteSides = create<{ bySession: Record<string, { can: boolean; side: RemoteSide | null }> }>(() => ({ bySession: {} }));
export function receiveSides(channels: readonly RemoteChannel[]) {
  const bySession = Object.fromEntries(channels.filter((channel) => channel.aside || channel.side).map((channel) => [channel.sessionId, { can: channel.aside === true, side: channel.side ?? null }]));
  if (JSON.stringify(bySession) !== JSON.stringify(useRemoteSides.getState().bySession)) useRemoteSides.setState({ bySession });
}
