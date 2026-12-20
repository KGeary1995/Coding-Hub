import '../src/styles/remote-work.css';
import type { RemoteProject } from '../shared/remote';
import { REMOTE_WORK_ROUTE, updateTrace, type RemoteWorkFamily } from '../shared/remote-repository';
import { PHONE_ACCESS_PLACE } from '../shared/settings-index';
import { ProjectWork } from '../src/remote-work/ProjectWork';
import { activeTarget, api, homeName } from './api';

/** The name of the computer this phone is talking to, for "Update Trace on …". */
const computerName = () => activeTarget().name ?? homeName() ?? 'the computer';
/** A computer's answer to a request, its own words kept; one that is too old to have the route (404) is told to update. */
async function ask(path: string, what: string, init?: RequestInit) {
  try { return await (await api(path, init)).json() as unknown; }
  catch (error) { if ((error as { status?: number }).status === 404) throw new Error(updateTrace(computerName(), what)); throw error; }
}
/** The phone's way to the computer's repository, checks and backups routes (remote-work.ts); a write asks first, here as a question on the phone's own screen. */
export const callWork = (family: RemoteWorkFamily, body: unknown) => ask(`/${REMOTE_WORK_ROUTE[family]}`, `use its ${family === 'repository' ? 'projects' : family === 'checks' ? 'project checks' : 'backups'}`, { method: 'POST', body: JSON.stringify(body) });
export const listProjects = async () => ((await ask('/api/projects', 'see its projects') as { projects?: RemoteProject[] }).projects ?? []);

/** More → Project: Changes, History, Files, Ship, Checks and Backups of this computer's projects. Reading and changing both need Can start and stop agents (the computer refuses a watch-only phone with 403). */
export function ProjectScreen({ canRun }: { canRun: boolean }) {
  return <ProjectWork surface={{ call: callWork, canRun, computer: computerName(), projects: listProjects, watchOnly: `Looking at a project needs Can start and stop agents (${PHONE_ACCESS_PLACE} on the computer).` }} />;
}
