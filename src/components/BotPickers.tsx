import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { BotEngine } from '../../shared/bots';
import type { CodexModelCatalog, GeminiModelCatalog } from '../../shared/workbench';
import { modelChoices, type ModelChoice } from '../../shared/model-name';
import { MAX_MODEL_LENGTH, modelValue } from '../../shared/schemas';
import { agentModels, choosesModels, useAgentStore } from '../state/agent-store';
import { useHubStore } from '../state/hub-store';
import { workbench } from '../runtime/workbench';

const ENGINE_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' } as const;
type Listed = { state: 'loading' } | { state: 'ready'; choices: ModelChoice[] } | { state: 'failed'; error: string };

/**
 * A bot's model, chosen by name from the list Trace already reads for its agent (shared/model-name.ts `modelChoices`):
 * Claude Code's from the catalog, Codex's and Gemini CLI's from the CLI, a custom agent's from its definition or ACP
 * server (Hermes' `provider:model`). "Another model…" takes an exact ID; when the list cannot be read, the ID is typed.
 */
export function BotModelField({ engine, directory, onChange }: { engine: BotEngine; directory: string | null; onChange: (model: string) => void }) {
  const claudeIds = useHubStore((state) => state.catalog.claudeModels);
  const agent = useAgentStore((state) => engine.engine === 'custom' ? state.agents.find((item) => item.id === engine.agent) : undefined);
  const takes = engine.engine !== 'custom' || Boolean(agent && choosesModels(agent));
  const name = engine.engine === 'custom' ? agent?.look.name ?? 'This agent' : ENGINE_NAMES[engine.engine];
  const agentId = engine.engine === 'custom' ? engine.agent : ''; const key = agentId ? `custom:${agentId}` : engine.engine;
  const [listed, setListed] = useState<Listed>({ state: 'loading' }); const [revision, setRevision] = useState(0); const [other, setOther] = useState(false);
  useEffect(() => setOther(false), [key]);
  useEffect(() => {
    if (engine.engine === 'claude' || !takes) return;
    let cancelled = false; setListed({ state: 'loading' });
    // Codex's list starts a Codex process in the folder: wait until a typed folder stops changing, as its channel picker does.
    const timer = setTimeout(() => {
      const ask = engine.engine === 'codex' ? workbench<CodexModelCatalog>({ action: 'codex-models', directory }).then((catalog) => modelChoices({ engine: 'codex', models: catalog.models }, engine.model))
        : engine.engine === 'gemini' ? workbench<GeminiModelCatalog>({ action: 'gemini-models' }).then((catalog) => modelChoices({ engine: 'gemini', models: catalog.models }))
          : agentModels(agentId).then((ids) => modelChoices({ engine: 'custom', ids }));
      void ask.then((choices) => { if (!cancelled) setListed({ state: 'ready', choices }); }).catch((failure: Error) => { if (!cancelled) setListed({ state: 'failed', error: failure.message }); });
    }, engine.engine === 'codex' ? 400 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [key, takes, revision, engine.engine === 'codex' ? directory : null]);
  if (!takes) return <label className="ui-field bot-model">Model<select aria-label="Bot model" value="" disabled><option value="">The agent’s default</option></select>
    <small className="ui-hint">{name} does not take a model from Trace: it uses its own.</small></label>;
  const ready = engine.engine === 'claude' ? { state: 'ready' as const, choices: modelChoices({ engine: 'claude', ids: claudeIds }) } : listed;
  const choices = ready.state === 'ready' ? ready.choices : [];
  const typed = ready.state === 'failed' || ready.state === 'ready' && !choices.length;
  const custom = other || Boolean(engine.model) && !choices.some((item) => item.id === engine.model);
  const again = engine.engine !== 'claude' && ready.state !== 'loading' && <button type="button" className="quiet-button small" onClick={() => setRevision((value) => value + 1)}><RefreshCw aria-hidden="true" />Read models again</button>;
  return <label className="ui-field bot-model">Model
    {ready.state === 'loading' ? <select aria-label="Bot model" value="" disabled><option value="">Loading models…</option></select>
      : !typed && <select aria-label="Bot model" value={custom ? 'other' : engine.model} onChange={(e) => { const value = e.target.value; setOther(value === 'other'); if (value !== 'other') onChange(value); }}>
        <option value="">The agent’s default</option>
        {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        <option value="other">Another model…</option>
      </select>}
    {ready.state !== 'loading' && (typed || custom) && <input aria-label={typed ? 'Bot model' : 'Bot model ID'} maxLength={MAX_MODEL_LENGTH} value={engine.model} placeholder={typed ? 'The agent’s default' : engine.engine === 'claude' ? 'Model ID or alias, such as opus' : 'Model ID'} spellCheck={false} onChange={(e) => { const model = modelValue(e.target.value); if (model !== null) onChange(model); }} />}
    <small className={ready.state === 'failed' ? 'error-message' : 'ui-hint'} role={ready.state === 'failed' ? 'alert' : undefined}>
      {ready.state === 'loading' ? `Loading ${name}’s models…` : ready.state === 'failed' ? `Could not read ${name}’s models: ${ready.error} Type a model’s exact ID, or leave it blank for the agent’s default.`
        : !choices.length ? `${name} listed no models. Type a model’s exact ID, or leave it blank for the agent’s default.`
          : engine.engine === 'claude' ? 'Claude Code’s current models. Another model… takes an exact ID or an alias.' : `${choices.length} ${choices.length === 1 ? 'model' : 'models'} ${name} offers.`}</small>
    {again}
  </label>;
}
