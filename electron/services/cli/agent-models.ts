import type { ClaudeModelCatalog, CodexModelCatalog, GeminiModelCatalog } from '../../../shared/workbench';
import { modelChoices } from '../../../shared/model-name';
import type { RemoteStartModels } from '../../../shared/remote';
import type { ChannelEngine } from '../../../shared/types';

/** How long a CLI has to list its models for a person who waits for them on a phone. */
export const LIST_MS = 8000;
/** Where each agent's models come from. A custom agent's are those its definition lists and those its program listed when the computer last asked (it is not run for a phone). */
export interface ModelSources { claude(profileId?: string): Promise<ClaudeModelCatalog>; codex(directory: string | null, profileId?: string): Promise<CodexModelCatalog>; gemini(profileId?: string): Promise<GeminiModelCatalog>; custom(agentId: string): { ids: string[]; unlisted?: true } }

/** The models an agent lists for an account, with what it starts with when none is chosen. `unlisted` from a CLI that fails or does not answer in time: none, or for Claude Code the ones Trace knows of; and with the ones of a custom agent whose program was not asked yet. */
export async function agentModels(from: ModelSources, config: { engine: ChannelEngine; model?: string; accountProfileId?: string; agentId?: string }, directory: string | null): Promise<RemoteStartModels> {
  const within = async <T>(work: () => Promise<T>): Promise<T | null> => { let timer: ReturnType<typeof setTimeout> | undefined; try { return await Promise.race([Promise.resolve().then(work).catch(() => null), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), LIST_MS); timer.unref?.(); })]); } finally { clearTimeout(timer); } };
  const profileId = config.accountProfileId;
  if (config.engine === 'claude') { const { models, defaults, source } = await from.claude(profileId); return { models, ...(defaults ? { defaults } : {}), ...(source === 'catalog' ? { unlisted: true as const } : {}) }; }
  if (config.engine === 'custom') { const { ids, unlisted } = from.custom(config.agentId ?? ''); return { models: modelChoices({ engine: 'custom', ids }), ...(unlisted ? { unlisted } : {}) }; }
  if (config.engine === 'codex') {
    const catalog = await within(() => from.codex(directory, profileId)); if (!catalog) return { models: [], unlisted: true }; const { defaults } = catalog;
    return { models: modelChoices({ engine: 'codex', models: catalog.models }, config.model || defaults?.model), ...(defaults ? { defaults } : {}) };
  }
  const catalog = await within(() => from.gemini(profileId)); return catalog ? { models: modelChoices({ engine: 'gemini', models: catalog.models }) } : { models: [], unlisted: true };
}
