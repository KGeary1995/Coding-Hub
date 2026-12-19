import type { LinkedComputer, RemoteProject } from '../../../shared/remote';
import type { RemoteWorkFamily } from '../../../shared/remote-repository';
import { workbench } from '../../runtime/workbench';
import { ProjectWork, type WorkSurface } from '../../remote-work/ProjectWork';

/**
 * Another computer's projects: Changes, History, Files, Ship, Checks and Backups (src/remote-work/ProjectWork.tsx), through the link
 * (`linked-work`). The questions that computer would ask in its own pop-ups (Git ship, project checks, restoring or deleting a
 * backup) are asked here, in this window, and answered with the token it gave. A Trace there that is too old says to update.
 */
export function linkedSurface(computer: Pick<LinkedComputer, 'id' | 'name'>): WorkSurface {
  return {
    // A link's key may start agents there, so the tab never shows the watch-only state; the computer there decides all the same.
    canRun: true, computer: computer.name,
    call: (family: RemoteWorkFamily, request: unknown) => workbench<never>({ action: 'linked-work', id: computer.id, family, request: request as never }) as Promise<unknown>,
    projects: () => workbench<RemoteProject[] & never>({ action: 'linked-projects', id: computer.id }) as Promise<RemoteProject[]>,
  };
}
export function LinkedProject({ computer }: { computer: LinkedComputer }) {
  return <section className="linked-project" aria-label={`Projects on ${computer.name}`}><ProjectWork key={computer.id} surface={linkedSurface(computer)} /></section>;
}
