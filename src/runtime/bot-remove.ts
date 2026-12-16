import { REMOVE_UNDO_MS, type BotData, type BotSaved } from '../../shared/bots';
import { botAct, setBotData, useBotStore } from '../state/bot-store';
import { showNotice } from '../state/page-notice';
import { useWorkspaceStore } from '../state/workspace-store';
import { closeChannel } from './use-native-host';
import { workbenchAsk, type workbench } from './workbench';

/** The notice offers Undo a second less than the host holds what was removed, so an Undo pressed at the last moment still arrives in time. */
export const UNDO_MARGIN_MS = 1000;
/** The host's word that a removal is already for good: only then is there nothing left to bring back. */
export const UNDO_GONE = 'UNDO_GONE';
/**
 * Removes a bot, a team or a routine with Undo (docs/bots.md, section 21). The host takes it out at once and holds it for
 * REMOVE_UNDO_MS; the page says `text` in a notice with Undo for that time. `chats`: the chat channels of the bots that
 * went, closed here once the removal is for good (the host has stopped them by then), so no tile is left that would open
 * a removed bot's conversation as a plain chat. `back`: after an Undo has answered. The host's answer, or null when it refused.
 *
 * An Undo the host refuses for a reason that can be put right (no room for the bot: the limit, or the file's size) is
 * not the end: the host holds the removal for its whole time again, the page says why, and the notice keeps its Undo.
 * The tiles are closed, and the notice leaves, only when the host says it is gone for good.
 */
export async function removeWithUndo(request: Parameters<typeof workbench>[0], text: string, chats: readonly string[] = [], back?: (value: BotData) => void): Promise<(BotData & Partial<BotSaved>) | null> {
  const value = await botAct(request); const removal = value?.removal; if (!value || !removal) return value;
  const left = Math.max(1000, Date.parse(removal.until) - Date.now()); const gone = Number.isFinite(left) ? Math.min(left, REMOVE_UNDO_MS) : REMOVE_UNDO_MS;
  const close = () => { for (const id of chats) if (useWorkspaceStore.getState().sessions.some((session) => session.id === id)) void closeChannel(id).catch(() => {}); };
  let timer: ReturnType<typeof setTimeout> | null = null; const later = (wait: number) => { if (timer) clearTimeout(timer); timer = chats.length ? setTimeout(close, wait + 500) : null; };
  later(gone);
  showNotice(text, { ms: gone - UNDO_MARGIN_MS, undo: async () => {
    if (timer) clearTimeout(timer);
    const answer = await workbenchAsk<BotData>({ action: 'bot-undo', id: removal.id });
    if (answer.ok) { setBotData(answer.value); useBotStore.setState({ error: '' }); back?.(answer.value); return; }
    useBotStore.setState({ error: answer.error.message });
    // Too late: it is gone, so its chats close as they would have, and the notice leaves.
    if (answer.error.code === UNDO_GONE) { close(); return; }
    // Refused, and still held: the tiles stay, and Undo is offered again for the time the host gave it again.
    later(REMOVE_UNDO_MS); throw new Error(answer.error.message);
  } });
  return value;
}
