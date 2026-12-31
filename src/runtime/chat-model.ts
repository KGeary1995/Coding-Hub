import { useEffect, useState } from 'react';
import { modelChoices, modelLabel, withModel, type ModelChoice } from '../../shared/model-name';
import type { ModelChange } from '../../shared/chat';
import { isAgentConfig, isChatRun, type AgentConfig, type Session } from '../../shared/types';
import type { CodexDefaults, CodexModelCatalog, GeminiModelCatalog } from '../../shared/workbench';
import { channelDirectory } from '../state/channel-names';
import { useWorkspaceStore } from '../state/workspace-store';
import { useClaudeModels } from './use-claude-models';
import { workbench } from './workbench';

/** The agent took a change of model or effort while it runs: kept with the channel, so a restart goes on with it. */
export function modelTaken(sessionId: string, runId: string, change: ModelChange) {
  useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === sessionId && session.runId === runId && isAgentConfig(session.config) ? { ...session, config: withModel(session.config, change) } : session) }));
}

/** The level Codex starts `model` (else the channel's) at: the person's own in its settings where the model has it, else the model's. Empty when it cannot be read. */
async function codexDefaultEffort(session: Session, model?: string): Promise<string> {
  if (session.config.engine !== 'codex') return '';
  const catalog = await workbench<CodexModelCatalog>({ action: 'codex-models', directory: channelDirectory(session, useWorkspaceStore.getState().rootDirectory), profileId: session.config.accountProfileId }).catch(() => null);
  const id = model || session.config.model || catalog?.defaults?.model; const found = catalog?.models.find((item) => id ? item.model === id : item.isDefault);
  const own = catalog?.defaults?.effort; return (own && found?.reasoningEfforts.includes(own) ? own : found?.defaultEffort) ?? '';
}

/**
 * Another model or effort for a chat. One that runs is asked for it, and the channel keeps it once the agent took it
 * (modelTaken); one that does not run starts with it. Why it could not, or null.
 */
export async function changeModel(sessionId: string, change: ModelChange): Promise<string | null> {
  const session = useWorkspaceStore.getState().sessions.find((item) => item.id === sessionId);
  if (!session || !isAgentConfig(session.config)) return 'That channel is no longer on this computer.';
  if (session.status === 'starting') return 'The chat is still starting. Try again in a moment.';
  if (session.status !== 'running') { useWorkspaceStore.getState().updateConfig(sessionId, withModel(session.config, change)); return null; }
  if (!isChatRun(session.config) || !session.runId || !window.codingHub) return 'The model changes only while the channel is stopped.';
  const { runId } = session;
  // Codex keeps a level once a turn had it, and takes no "default": the default's own level goes instead.
  if (session.config.engine === 'codex' && change.effort === null) {
    const level = await codexDefaultEffort(session, change.model);
    if (!level && !change.model) return 'Choose an effort by its name while the chat is running.';
    if (level) change = { ...change, effort: level };
  }
  const result = await window.codingHub.chat({ action: 'model', sessionId, runId, ...change }).catch(() => null);
  return result?.ok ? null : result?.error.message ?? 'Trace could not change the model.';
}

/** By the name the chat's header and button say ("Opus 5.6", "GPT-6.2 Sol"); one Trace has no such name for keeps the CLI's own. */
export const named = (models: readonly ModelChoice[]) => models.map((item) => { const name = modelLabel(item.id); return { ...item, name: name === item.id ? item.name : name }; });

/** The models a chat's agent offers its account, read once they are wanted (the menu is open): `models` is null until then. `away`: another computer's, which lists them itself. */
export function useChatModels(config: AgentConfig, directory: string | null, wanted: boolean, away?: { id: string; read: () => Promise<{ models: ModelChoice[]; defaults?: CodexDefaults }> }): { models: ModelChoice[] | null; defaults?: CodexDefaults; error: string } {
  const { engine, accountProfileId } = config.engine === 'custom' ? { engine: 'custom' as const, accountProfileId: undefined } : config;
  const claude = useClaudeModels(wanted && !away && engine === 'claude', accountProfileId);
  const key = JSON.stringify([engine, accountProfileId, engine === 'codex' ? directory : null, ...(away ? [away.id] : [])]);
  const [listed, setListed] = useState<{ key: string; models: ModelChoice[] | null; defaults?: CodexDefaults; error: string }>({ key, models: null, error: '' });
  useEffect(() => {
    if (!wanted || (!away && engine !== 'codex' && engine !== 'gemini')) return;
    let active = true;
    const ask: Promise<{ models: ModelChoice[]; defaults?: CodexDefaults }> = away ? away.read() : engine === 'codex' ? workbench<CodexModelCatalog>({ action: 'codex-models', directory, profileId: accountProfileId }).then((catalog) => ({ models: modelChoices({ engine, models: catalog.models }, config.model || catalog.defaults?.model), defaults: catalog.defaults }))
      : workbench<GeminiModelCatalog>({ action: 'gemini-models', profileId: accountProfileId }).then((catalog) => ({ models: modelChoices({ engine: 'gemini', models: catalog.models }) }));
    ask.then((found) => { if (active) setListed({ key, error: '', ...found, models: named(found.models) }); }, (failure: Error) => { if (active) setListed((current) => current.key === key && current.models ? current : { key, models: null, error: failure.message }); });
    return () => { active = false; };
  }, [wanted, key]);
  if (engine === 'claude' && !away) return { models: named(claude.models), defaults: claude.defaults, error: '' };
  return listed.key === key ? listed : { models: null, error: '' };
}
