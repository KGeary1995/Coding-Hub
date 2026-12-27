import { isDefaultTitle, saysNothing } from '../../shared/channel-name';
import { renameChannel, setTerminalTitle } from '../state/channel-names';
import { useChatStore } from '../state/chat-store';
import { titleOf, useSidebar } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';

/**
 * What a chat is about, as its agent says it once a reply ends (electron/services/chat/topic.ts). It is the chat's topic,
 * as a terminal's own title is; and where the channel is still called after a message, or by the last topic, it
 * becomes the channel's name. A name the person typed stays, and so does an agent's plain name (a tile then says its
 * project), which the sidebar shows the topic for anyway.
 */
export function channelTopic(id: string, text: string) {
  const session = useWorkspaceStore.getState().sessions.find((item) => item.id === id); const title = titleOf(text); if (!session || !title) return;
  setTerminalTitle(id, title); if (isDefaultTitle(session.config.engine, session.title) || useSidebar.getState().typed.includes(id)) return;
  // The message it was named after may be too far back to be loaded: a name cut with "…", or one that only answers, was never typed as a name.
  const mine = /^.{40,}…$/.test(session.title) || saysNothing(session.title) || useSidebar.getState().named[id] === session.title || (useChatStore.getState().threads[id]?.items ?? []).some((item) => item.kind === 'user' && titleOf(item.text) === session.title);
  if (!mine) return;
  useSidebar.setState((state) => ({ named: { ...state.named, [id]: title } })); renameChannel(id, title);
}
