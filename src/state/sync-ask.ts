import { create } from 'zustand';
import type { UndecidedProject } from '../../shared/hub';
import { hubCall } from './hub-store';
import { showNotice } from './page-notice';

/**
 * The question a project gets before its notes first go to Google Drive (Toasts.tsx SyncAsk). Until it is answered,
 * here or on the Memory page, the host sends nothing of the project there. `answered` counts the answers, so the Memory
 * page reads the project's place again.
 */
export const useSyncAsk = create<{ ask: UndecidedProject | null; busy: boolean; error: string; answered: number }>(() => ({ ask: null, busy: false, error: '', answered: 0 }));
/** Where the window keeps the projects whose question was closed unanswered: not asked by a notice again; the Memory page still offers both. */
export const CLOSED_KEY = 'trace-sync-ask-closed'; const MAX_CLOSED = 500;
type Store = Pick<Storage, 'getItem' | 'setItem'>;
function closed(store: Store): string[] { try { const value: unknown = JSON.parse(store.getItem(CLOSED_KEY) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; } catch { return []; } }
const readUndecided = () => hubCall<UndecidedProject[]>({ action: 'memory-undecided' });
/** Asks about one project at a time: read at start and once a minute (use-native-host), and after an answer. A question decided elsewhere meanwhile goes. */
export async function askAboutSync(read: () => Promise<UndecidedProject[]> = readUndecided, store: Store = localStorage) {
  const waiting = await read(); const passed = new Set(closed(store)); const { ask, busy } = useSyncAsk.getState(); if (busy) return;
  const next = waiting.find((item) => item.project === ask?.project) ?? waiting.find((item) => !passed.has(item.project)) ?? null;
  if (next?.project !== ask?.project || next?.name !== ask?.name) useSyncAsk.setState({ ask: next, error: '' });
}
/** Closed unanswered: nothing goes to Drive, and no notice asks about this project again. */
export function closeSyncAsk(store: Store = localStorage) {
  const { ask } = useSyncAsk.getState(); if (!ask) return; store.setItem(CLOSED_KEY, JSON.stringify([...closed(store).filter((item) => item !== ask.project), ask.project].slice(-MAX_CLOSED))); useSyncAsk.setState({ ask: null, error: '' });
}
/** Sync it: the project's folder on Drive is the yes. Keep it here: the same as the Memory page's switch. */
export async function decideSync(project: string, sync: boolean) {
  if (sync) await hubCall({ action: 'memory-choose', project }); else await hubCall({ action: 'memory-keep', project, on: true });
  useSyncAsk.setState((state) => ({ answered: state.answered + 1, ...(state.ask?.project === project ? { ask: null, error: '' } : {}) }));
}
/** The notice's own buttons: a failure stays on it, to be tried again. */
export async function answerSyncAsk(sync: boolean, next: () => Promise<void> = askAboutSync) {
  const { ask, busy } = useSyncAsk.getState(); if (!ask || busy) return; useSyncAsk.setState({ busy: true, error: '' });
  try { await decideSync(ask.project, sync); showNotice(sync ? `${ask.name} syncs with Google Drive from now on.` : `${ask.name}’s memory stays on this computer.`); }
  catch (error) { useSyncAsk.setState({ error: error instanceof Error ? error.message : 'That could not be saved.' }); return; }
  finally { useSyncAsk.setState({ busy: false }); }
  await next().catch(() => { /* Read again next minute. */ });
}
