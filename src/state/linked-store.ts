import { create } from 'zustand';
import type { LinkedComputer, RemoteProject } from '../../shared/remote';
import type { ChannelEngine } from '../../shared/types';
import type { AgentLook } from '../../shared/agent-look';
import { workbench } from '../runtime/workbench';
import { refreshLinked } from '../runtime/linked-terminals';

/** The person's other computers, as the host last reported them: found through Drive, linked or not, and their channels. */
export const useLinkedStore = create<{ computers: LinkedComputer[]; addError: string; /** Each computer's custom agents, read when its tab opens. */ agents: Record<string, AgentLook[]>; /** Each computer's projects a new channel may use, read when its tab opens (none from a Trace without the list), and the one chosen for its next channels (none: its open project, as before). */ projects: Record<string, RemoteProject[]>; folder: Record<string, string | undefined> }>(() => ({ computers: [], addError: '', agents: {}, projects: {}, folder: {} }));

/** + Channel while a linked computer's tab is open: the channel is added there, in that computer's own workspace. `agent`: one of its custom agents; `chat`: a chat channel (Claude Code, Codex or Gemini) in place of its terminal. */
export async function addLinkedChannel(id: string, engine: ChannelEngine, agent?: string, chat = false) {
  useLinkedStore.setState({ addError: '' }); const directory = useLinkedStore.getState().folder[id];
  try { await workbench({ action: 'linked-add', id, engine, ...(chat ? { chat } : {}), ...(agent ? { agent } : {}), ...(directory ? { directory } : {}) }); await refreshLinked(); }
  catch (error) { useLinkedStore.setState({ addError: (error as Error).message }); }
}
/** The custom agents turned on on that computer (docs/custom-agents.md); none when it can't say. */
export async function refreshLinkedAgents(id: string) {
  const agents = await workbench<AgentLook[]>({ action: 'linked-agents', id }).catch(() => [] as AgentLook[]);
  useLinkedStore.setState((state) => ({ agents: { ...state.agents, [id]: agents } }));
}
/** The projects that computer lists for a new channel; a folder chosen that it no longer lists is dropped, so its channels open in its open project again. */
export async function refreshLinkedProjects(id: string) {
  const projects = await workbench<RemoteProject[]>({ action: 'linked-projects', id }).catch(() => [] as RemoteProject[]);
  useLinkedStore.setState((state) => ({ projects: { ...state.projects, [id]: projects }, folder: { ...state.folder, [id]: projects.some((project) => project.directory === state.folder[id]) ? state.folder[id] : undefined } }));
}

/** Linked computers' channels that are waiting for the person, for tab badges and the status bar. */
export const waitingOn = (computer: LinkedComputer) => computer.channels.filter((channel) => channel.running && channel.attention).length;
