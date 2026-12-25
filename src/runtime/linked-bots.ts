import { useEffect } from 'react';
import type { LinkedBots, RemoteBotAsk } from '../../shared/remote';
import { useLinkedStore } from '../state/linked-store';
import { workbench, workbenchAsk } from './workbench';

/**
 * Reads another computer's bots' chats at once and every 30 seconds after (they start and stop by
 * themselves there, with no event for this tab), but never while Trace's window is hidden: then once, as it is shown
 * again. A read that fails keeps what was last said, so one timeout does not take the line away. Returns how to stop.
 */
export function watchLinkedBots<T extends LinkedBots>(read: () => Promise<T>, say: (bots: T) => void, page: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> = document, every = 30_000) {
  let active = true; const once = () => { if (page.hidden) return; void read().then((value) => { if (active) say(value); }, () => {}); };
  once(); const timer = setInterval(once, every); page.addEventListener('visibilitychange', once);
  return () => { active = false; clearInterval(timer); page.removeEventListener('visibilitychange', once); };
}
/**
 * Keeps what every connected computer's bots are doing and wait for (linked-store `bots`), wherever the person is in Trace:
 * Needs you lists them and that computer's page says which run. One whose Trace cannot say is not asked again until it
 * connects anew.
 */
export function useLinkedBotNews() {
  const ids = useLinkedStore((state) => state.computers.filter((computer) => computer.linked && computer.connected).map((computer) => computer.id).sort().join());
  useEffect(() => {
    if (!ids || !window.codingHub) return;
    const stops = ids.split(',').map((id) => {
      const stop = watchLinkedBots(async () => {
        const [chats, asks] = await Promise.all([workbenchAsk<LinkedBots>({ action: 'linked-bot-chats', id }), workbench<RemoteBotAsk[]>({ action: 'linked-bot-asks', id }).catch(() => null)]);
        if (!chats.ok) { if (chats.error.code === 'LINK_OLD') stop(); throw new Error(chats.error.message); }
        // As the chats, one read of what waits that failed keeps what was last said.
        return { ...chats.value, asks: asks ?? useLinkedStore.getState().bots[id]?.asks ?? [] };
      }, (value) => useLinkedStore.setState((state) => ({ bots: { ...state.bots, [id]: value } })));
      return stop;
    });
    return () => stops.forEach((stop) => stop());
  }, [ids]);
}
