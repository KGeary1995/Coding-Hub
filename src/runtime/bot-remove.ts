import { REMOVE_UNDO_MS, type BotData, type BotSaved } from '../../shared/bots';
import { botAct, useBotStore } from '../state/bot-store';
import { showNotice } from '../state/page-notice';
import { useWorkspaceStore } from '../state/workspace-store';
import { closeChannel } from './use-native-host';
import type { workbench } from './workbench';

/** The notice offers Undo a second less than the host holds what was removed, so an Undo pressed at the last moment still arrives in time. */
export const UNDO_MARGIN_MS = 1000;
/**
 * Removes a bot, a team or a routine with Undo (docs/bots.md, section 21). The host takes it out at once and holds it for
 * REMOVE_UNDO_MS; the page says `text` in a notice with Undo for that time. `chats`: the chat channels of the bots that
 * went, closed here once the removal is for good (the host has stopped them by then), so no tile is left that would open
 * a removed bot's conversation as a plain chat. `back`: after an Undo has answered. Whether it was removed.
 */
export async function removeWithUndo(request: Parameters<typeof workbench>[0], text: string, chats: readonly string[] = [], back?: (value: BotData) => void): Promise<(BotData & Partial<BotSaved>) | null> {
  const value = await botAct(request); const removal = value?.removal; if (!value || !removal) return value;
  const left = Math.max(1000, Date.parse(removal.until) - Date.now()); const gone = Number.isFinite(left) ? Math.min(left, REMOVE_UNDO_MS) : REMOVE_UNDO_MS;
  const close = () => { for (const id of chats) if (useWorkspaceStore.getState().sessions.some((session) => session.id === id)) void closeChannel(id).catch(() => {}); };
  const timer = chats.length ? setTimeout(close, gone + 500) : null;
  showNotice(text, { ms: gone - UNDO_MARGIN_MS, undo: async () => {
    if (timer) clearTimeout(timer);
    const restored = await botAct({ action: 'bot-undo', id: removal.id }, false, true);
    // Too late (the host had already removed it for good): the page says so, and its chats close as they would have.
    if (restored) back?.(restored); else { close(); if (!useBotStore.getState().error) useBotStore.setState({ error: 'It could not be brought back.' }); }
  } });
  return value;
}
