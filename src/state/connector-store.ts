import { create } from 'zustand';
import type { ConnectorRequest, ConnectorStatus } from '../../shared/connector';
import { workbench } from '../runtime/workbench';

/** The Trace connector as the host last told it: one copy for its Settings card and the status bar. Null until first asked. */
export const useConnector = create<{ status: ConnectorStatus | null }>(() => ({ status: null }));
export async function askConnector(request: ConnectorRequest = { action: 'connector-status' }) { useConnector.setState({ status: await workbench<ConnectorStatus>(request) }); }
/** What the status bar says of it: only while the relay is connected and an assistant could be reading. */
export function connectorNote(status: ConnectorStatus | null): string | null {
  if (!status?.preview || status.state !== 'connected' || !status.assistants.length) return null;
  const said = status.assistants.map(({ name, projects }) => `${name} can read ${projects.length === 0 ? 'nothing yet' : `the agents in ${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`}`);
  return `Assistants connected: ${said.join('; ')}. Open Settings to pause or disconnect them.`;
}
