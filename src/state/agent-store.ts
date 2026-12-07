import { create } from 'zustand';
import type { AgentEntry, AgentList } from '../../shared/agents';
import { agentLook, type AgentLook } from '../../shared/agent-look';
import { workbench } from '../runtime/workbench';

/**
 * The custom agents on this computer (docs/custom-agents.md), as the host lists them: for the Agents page, + Channel and
 * how a custom channel looks. Read at start and after each change; the host is the one that checks and runs them.
 */
export const useAgentStore = create<{ agents: AgentEntry[]; loaded: boolean; error: string }>(() => ({ agents: [], loaded: false, error: '' }));
export async function refreshAgents() {
  try { const list = await workbench<AgentList>({ action: 'agent-list' }); useAgentStore.setState({ agents: list.agents, loaded: true, error: '' }); }
  catch (error) { useAgentStore.setState({ loaded: true, error: (error as Error).message }); }
}
/** The store's list after a change the host answered with the new list. */
export const setAgents = (list: AgentList) => useAgentStore.setState({ agents: list.agents, loaded: true, error: '' });
/** How a custom channel's agent looks; one that is gone keeps a look from its id. */
export const lookOf = (agents: AgentEntry[], id: string): AgentLook => agents.find((agent) => agent.id === id)?.look ?? agentLook({ id, name: id });
/** The look is made outside the selector: a selector must return what the store holds, or zustand renders again and again. */
export const useAgentLook = (id: string): AgentLook => { const entry = useAgentStore((state) => state.agents.find((agent) => agent.id === id)); return entry?.look ?? agentLook({ id, name: id }); };
export const useAgent = (id: string) => useAgentStore((state) => state.agents.find((agent) => agent.id === id) ?? null);
/**
 * Each chat agent's models as it offers them (`agent-models`: its list, or what its ACP server offers a new session, no
 * prompt sent), asked once per agent while Trace runs: @Agent-<model> mentions and their autocomplete (docs/hermes.md).
 * An empty list is not kept: the host gives one when the agent did not answer in time or failed, so it is asked again.
 */
export const useAgentModels = create<Record<string, string[]>>(() => ({}));
const asking = new Map<string, Promise<string[]>>();
export function agentModels(id: string): Promise<string[]> {
  const known = useAgentModels.getState()[id]; if (known) return Promise.resolve(known);
  let pending = asking.get(id);
  if (!pending) { pending = workbench<string[]>({ action: 'agent-models', id }).then((models) => { if (models.length) useAgentModels.setState({ [id]: models }); return models; }).finally(() => asking.delete(id)); asking.set(id, pending); }
  return pending;
}
/** Whether a turned-on agent takes a model in its chat (its definition has `acp` and `models`): only those take @Agent-<model>. */
export const choosesModels = (agent: AgentEntry) => agent.active && Boolean(agent.look.chat && agent.definition?.acp && agent.definition.models);
