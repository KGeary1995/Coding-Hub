import '../src/styles/chat.css';
import { createRoot } from 'react-dom/client';
import { RemoteChat, type RemoteChatProps } from '../src/components/chat/RemoteChat';
export { hasChatDrafts, keepDrafts, receiveChat, receiveReplay, showSaved } from '../src/components/chat/RemoteChat';
export { receiveSides } from '../src/state/remote-sides';
import { dictationSupported } from '../src/runtime/dictation';

/** Shows a chat channel on the phone in `container` (the shared RemoteChat); returns the function that removes it. */
export function mountChat(container: HTMLElement, props: RemoteChatProps) {
  const root = createRoot(container); root.render(<RemoteChat {...props} className="phone-chat" dictation={dictationSupported()} compact />);
  return () => root.unmount();
}
