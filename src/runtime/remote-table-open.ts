import { chosenTable, type RemoteTableOpen } from '../../shared/remote-tables';
import { tablePresets } from '../state/table-presets';
import { useWorkspaceStore } from '../state/workspace-store';
import { openTable } from './round-table';

/** Tables being opened: the same request again (its answer was lost on the way) waits for the first rather than being told all is well. */
const going = new Map<string, Promise<string | undefined>>();
/**
 * A Round Table chosen on a phone or a linked computer (POST /api/table-open), opened here as this window's own setup panel
 * opens it: the other agents hidden behind the chat, started, and all taken away again if one cannot be seated. Why it could not, or undefined.
 */
export function openChosenTable(open: RemoteTableOpen): Promise<string | undefined> {
  const now = going.get(open.sessionId) ?? begin(open).finally(() => going.delete(open.sessionId)); going.set(open.sessionId, now); return now;
}
async function begin(open: RemoteTableOpen): Promise<string | undefined> {
  if (!useWorkspaceStore.getState().persistenceReady) return 'Trace was still opening its workspace.';
  const table = chosenTable(tablePresets(), open); if (typeof table === 'string') return table;
  return await openTable(open.sessionId, table) ?? undefined;
}
