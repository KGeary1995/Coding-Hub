import type { ChatImage } from '../../shared/chat';
import { useWorkspaceStore } from '../state/workspace-store';
import { sendToChannel } from './send-to-channel';
import { settled, startSession } from './use-native-host';

const sessionOf = (id: string) => useWorkspaceStore.getState().sessions.find((session) => session.id === id);
/**
 * A message to a chat that is not running starts it, on its saved conversation where it has one, and then goes to it.
 * Why it could not, or null: the message is then the caller's to keep.
 */
export async function reviveChat(id: string, text: string, images: ChatImage[]): Promise<string | null> {
  if (sessionOf(id)?.status === 'starting') await settled([id], 'starting', 60_000); else await startSession(id);
  const session = sessionOf(id);
  if (session?.status !== 'running') return session?.error ?? 'The channel could not be started.';
  return await sendToChannel(session, text, images) ? null : 'The message could not be sent.';
}
