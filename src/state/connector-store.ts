import { create } from 'zustand';
import type { ConnectorRequest, ConnectorStatus } from '../../shared/connector';
import { workbench } from '../runtime/workbench';

/** The Trace connector as the host last told it: one copy for its Settings card and the status bar. Null until first asked. */
export const useConnector = create<{ status: ConnectorStatus | null }>(() => ({ status: null }));
export async function askConnector(request: ConnectorRequest = { action: 'connector-status' }) { useConnector.setState({ status: await workbench<ConnectorStatus>(request) }); }
/** What the status bar says of it: only while the relay is connected and an assistant could be reading or acting. */
export function connectorNote(status: ConnectorStatus | null): string | null {
  if (!status?.preview || status.state !== 'connected' || !status.assistants.length) return null;
  const count = (folders: string[]) => `the agents in ${folders.length} ${folders.length === 1 ? 'project' : 'projects'}`;
  const said = status.assistants.filter((item) => !item.ended).map(({ name, projects, control, unasked, alone }) => `${name} can ${projects.length === 0 ? 'read nothing yet' : control.length ? `control ${count(control)}${alone ? ' (without asking you)' : unasked.length ? ' (without asking you in some)' : ''}${projects.length > control.length ? ` and read ${count(projects.filter((folder) => !control.includes(folder)))}` : ''}` : `read ${count(projects)}`}`);
  if (!said.length) return null;
  return `Assistants connected: ${said.join('; ')}. Open Settings to pause or disconnect them.`;
}
