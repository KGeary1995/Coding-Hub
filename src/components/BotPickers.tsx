import { useEffect, useState } from 'react';
import { Plus, RefreshCw, Search } from 'lucide-react';
import type { BotApp, BotEngine, BotSkill } from '../../shared/bots';
import type { ConfigInventory } from '../../shared/hub';
import type { CodexModelCatalog, GeminiModelCatalog } from '../../shared/workbench';
import { appChoices, botModelRule, findChoices, MAX_BOT_APPS, MAX_BOT_SKILLS, skillChoices, validBotModel, type Choice } from '../../shared/bot-pickers';
import { EffortField } from './EffortField';
import { effortChoices, modelChoices, type ModelChoice } from '../../shared/model-name';
import { MAX_MODEL_LENGTH } from '../../shared/schemas';
import { DEFAULT_ACCOUNT } from '../../shared/accounts';
import { agentModels, choosesModels, useAgentStore } from '../state/agent-store';
import { useClaudeModels } from '../runtime/use-claude-models';
import { hubCall } from '../state/hub-store';
import { workbench } from '../runtime/workbench';
import { useEngineUse } from '../state/engine-use';
import { engineOffered } from '../../shared/engine-use';
import { groupByOrigin, TOOL_SOURCES, type ToolOrigin } from '../../shared/tool-sources';
import { ToolGroup } from './ToolGroups';
import { refreshClaudeProfiles, useAccountStore } from '../state/account-store';

const ENGINE_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' } as const;

/** A bot's agent: the built-in engines used on this computer (or the one the bot has), and each turned-on agent with a chat. A new agent starts on its default model. */
export function BotAgentField({ engine, agents, onChange }: { engine: BotEngine; agents: { id: string; name: string }[]; onChange: (engine: BotEngine) => void }) {
  const use = useEngineUse(); const offered = (name: 'claude' | 'codex' | 'gemini') => engineOffered(use, name) || engine.engine === name;
  return <label className="ui-field">Agent<select aria-label="Bot agent" value={engine.engine === 'custom' ? `custom:${engine.agent}` : engine.engine} onChange={(e) => { const value = e.target.value; onChange(value.startsWith('custom:') ? { engine: 'custom', agent: value.slice(7), model: '' } : { engine: value as 'claude' | 'codex' | 'gemini', model: '' }); }}>
    {offered('claude') && <option value="claude">Claude Code chat</option>}{offered('codex') && <option value="codex">Codex chat</option>}{offered('gemini') && <option value="gemini">Gemini CLI (task routines only, no chat)</option>}{agents.map((agent) => <option key={agent.id} value={`custom:${agent.id}`}>{agent.name} chat</option>)}</select></label>;
}
/**
 * A Claude Code bot's account: the Claude account profiles a channel offers (Settings → Accounts), Default first, as new
 * channels use it. Its chat, its runs on their own, the runner's and its task channels sign in as it (docs/bots.md, 15).
 */
/** `saved`: the bot exists, so a change restarts its chat (said only then: a new bot has no chat to stop). */
export function BotAccountField({ engine, profile, onChange, saved = false }: { engine: BotEngine; profile: string; onChange: (profile: string) => void; saved?: boolean }) {
  const all = useAccountStore((state) => state.profiles); useEffect(() => { void refreshClaudeProfiles(); }, []);
  if (engine.engine === 'custom' && engine.agent !== 'hermes') return null;
  const provider = engine.engine === 'custom' ? 'hermes' : engine.engine;
  const profiles = all.filter((p) => (p.provider ?? 'claude') === provider);
  return <label className="ui-field">Account<select aria-label={provider === 'claude' ? 'Bot Claude account' : 'Bot ' + provider + ' account'} value={profile} onChange={(e) => onChange(e.target.value)}><option value="">{DEFAULT_ACCOUNT}</option>{profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}{profile && !profiles.some((item) => item.id === profile) && <option value={profile}>Saved profile · unavailable</option>}</select>
    <small className="ui-hint">The login used by this bot. Add logins in Settings → Accounts.{saved ? ' Saving a change stops its chat, and any reply in progress; it then starts a new conversation on that login.' : ''}</small></label>;
}
type Listed = { state: 'loading' } | { state: 'ready'; choices: ModelChoice[]; defaults?: CodexModelCatalog['defaults'] } | { state: 'failed'; error: string };

/**
 * A bot's model, chosen by name from the list Trace already reads for its agent (shared/model-name.ts `modelChoices`):
 * Claude Code's, Codex's and Gemini CLI's from the CLI, a custom agent's from its definition or ACP
 * server (Hermes' `provider:model`). "Another model…" takes an exact ID; when the list cannot be read, the ID is typed.
 */
export function BotModelField({ engine, directory, profile, onChange }: { engine: BotEngine; profile?: string; directory: string | null; onChange: (engine: BotEngine) => void }) {
  const claude = useClaudeModels(engine.engine === 'claude', profile);
  const agent = useAgentStore((state) => engine.engine === 'custom' ? state.agents.find((item) => item.id === engine.agent) : undefined);
  const takes = engine.engine !== 'custom' || Boolean(agent && choosesModels(agent));
  const name = engine.engine === 'custom' ? agent?.look.name ?? 'This agent' : ENGINE_NAMES[engine.engine];
  const agentId = engine.engine === 'custom' ? engine.agent : ''; const key = agentId ? `custom:${agentId}` : engine.engine;
  const [listed, setListed] = useState<Listed>({ state: 'loading' }); const [revision, setRevision] = useState(0); const [other, setOther] = useState(false);
  useEffect(() => setOther(false), [key, profile]);
  useEffect(() => {
    if (engine.engine === 'claude' || !takes) return;
    let cancelled = false; setListed({ state: 'loading' });
    // Codex's list starts a Codex process in the folder: wait until a typed folder stops changing, as its channel picker does.
    const timer = setTimeout(() => {
      let defaults: CodexModelCatalog['defaults'];
      const ask = engine.engine === 'codex' ? workbench<CodexModelCatalog>({ action: 'codex-models', directory, profileId: profile || undefined }).then((catalog) => { defaults = catalog.defaults; return modelChoices({ engine: 'codex', models: catalog.models }, engine.model); })
        : engine.engine === 'gemini' ? workbench<GeminiModelCatalog>({ action: 'gemini-models', profileId: profile || undefined }).then((catalog) => modelChoices({ engine: 'gemini', models: catalog.models }))
          : agentModels(agentId).then((ids) => modelChoices({ engine: 'custom', ids }));
      void ask.then((choices) => { if (!cancelled) setListed({ state: 'ready', choices, defaults }); }).catch((failure: Error) => { if (!cancelled) setListed({ state: 'failed', error: failure.message }); });
    }, engine.engine === 'codex' ? 400 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [key, profile, takes, revision, engine.engine === 'codex' ? directory : null]);
  if (!takes) return <label className="ui-field bot-model">Model<select aria-label="Bot model" value="" disabled><option value="">The agent’s default</option></select>
    <small className="ui-hint">{name} does not take a model from Trace: it uses its own.</small></label>;
  const ready = engine.engine === 'claude' ? { state: 'ready' as const, choices: claude.models, defaults: claude.defaults } : listed;
  const choices = ready.state === 'ready' ? ready.choices : [];
  const typed = ready.state === 'failed' || ready.state === 'ready' && !choices.length;
  const custom = other || Boolean(engine.model) && !choices.some((item) => item.id === engine.model);
  const again = ready.state !== 'loading' && <button type="button" className="quiet-button small" onClick={engine.engine === 'claude' ? claude.refresh : () => setRevision((value) => value + 1)}><RefreshCw aria-hidden="true" />Read models again</button>;
  const defaults = ready.state === 'ready' ? ready.defaults : undefined;
  const select = (model: string) => {
    const next = { ...engine, model };
    if (next.effort && !effortChoices(next.engine, choices, model, defaults).includes(next.effort)) delete next.effort;
    onChange(next);
  };
  return <><label className="ui-field bot-model">Model
    {ready.state === 'loading' ? <select aria-label="Bot model" value="" disabled><option value="">Loading models…</option></select>
      : !typed && <select aria-label="Bot model" value={custom ? 'other' : engine.model} onChange={(e) => { const value = e.target.value; setOther(value === 'other'); if (value !== 'other') select(value); }}>
        <option value="">The agent’s default</option>
        {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        <option value="other">Another model…</option>
      </select>}
    {ready.state !== 'loading' && (typed || custom) && <input aria-label={typed ? 'Bot model' : 'Bot model ID'} maxLength={MAX_MODEL_LENGTH} value={engine.model} placeholder={typed ? 'The agent’s default' : engine.engine === 'claude' ? 'Model ID or alias, such as opus' : 'Model ID'} spellCheck={false} onChange={(e) => select(e.target.value)} />}
    {!validBotModel(engine.engine, engine.model) && <small className="error-message" role="alert">This model can’t be saved. {botModelRule(engine.engine)} Other changes save while it stays as it was.</small>}
    <small className={ready.state === 'failed' ? 'error-message' : 'ui-hint'} role={ready.state === 'failed' ? 'alert' : undefined}>
      {ready.state === 'loading' ? `Loading ${name}’s models…` : ready.state === 'failed' ? `Could not read ${name}’s models: ${ready.error} Type a model’s exact ID, or leave it blank for the agent’s default.`
        : !choices.length ? `${name} listed no models. Type a model’s exact ID, or leave it blank for the agent’s default.`
          : engine.engine === 'claude' ? (claude.fallback ? 'Showing the Trace catalog. Claude Code did not return a list.' : 'Another model… takes an exact ID or an alias.') : `${choices.length} ${choices.length === 1 ? 'model' : 'models'} ${name} offers.`}</small>
    {again}
  </label>
  {(engine.engine === 'claude' || engine.engine === 'codex') && <EffortField bot engine={engine.engine} models={choices} defaults={defaults} model={engine.model} value={engine.effort} change={effort => onChange({ ...engine, effort: effort || undefined })} />}</>;
}

type Loaded = { state: 'loading' } | { state: 'ready'; inventory: ConfigInventory } | { state: 'failed'; error: string };
/** The skills and MCP servers Settings → Tools lists (the hub's `inventory`), for the bot's folder when it is a project's. */
function useInventory(directory: string | null): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  useEffect(() => { let active = true; setLoaded({ state: 'loading' }); hubCall<ConfigInventory>({ action: 'inventory', directory }).then((inventory) => { if (active) setLoaded({ state: 'ready', inventory }); }).catch((failure: Error) => { if (active) setLoaded({ state: 'failed', error: failure.message }); }); return () => { active = false; }; }, [directory]);
  return loaded;
}

/**
 * A searchable list to choose from: each with its name, description or address, and where it is from; why one cannot be
 * added. Grouped as Settings → Tools groups them (shared/tool-sources.ts), the bot's agent's groups first; a group of up to
 * 12, or one a search finds something in, starts open.
 */
export function PickList<T>({ label, find, loaded, choices, empty, full, note, engine, onPick, onClose }: { label: string; find: string; loaded: Loaded; choices: Choice<T>[]; empty: string; full: string | null; note: string; engine?: BotEngine['engine']; onPick: (value: T) => void; onClose: () => void }) {
  const [query, setQuery] = useState(''); const shown = findChoices(choices, query);
  const rank = (origin: ToolOrigin) => origin === 'trace' ? 0 : TOOL_SOURCES[origin].engine === engine ? 1 : 2;
  const groups = groupByOrigin(shown, (choice) => choice.origin ?? 'claude-computer').sort((a, b) => rank(a.origin) - rank(b.origin));
  const row = (choice: Choice<T>) => <li key={choice.key} className="ui-row">
    <span className="ui-row-main"><strong>{choice.name}</strong>{choice.detail && <small className="bot-pick-detail">{choice.detail}</small>}<small>{choice.where}</small>{choice.problem && <small className="ui-hint">{choice.problem}</small>}</span>
    {choice.value !== undefined ? <button type="button" className="button secondary small" disabled={Boolean(full)} aria-label={`Add ${choice.name}`} onClick={() => onPick(choice.value as T)}><Plus aria-hidden="true" />Add</button>
      : <span className={`ui-badge ${choice.added ? 'success' : 'neutral'}`}>{choice.added ? 'Added' : 'Can’t add'}</span>}
  </li>;
  return <div className="bot-pick" role="group" aria-label={label}>
    <div className="bot-pick-head"><label className="help-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label={find} placeholder="Search by name or description" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      <button type="button" className="quiet-button small" onClick={onClose}>Done</button></div>
    {loaded.state === 'loading' ? <p className="ui-hint" role="status">Reading this computer’s list…</p>
      : loaded.state === 'failed' ? <p className="error-message" role="alert">Could not read the list: {loaded.error}</p>
        : !choices.length ? <p className="ui-hint">{empty}</p>
          : !shown.length ? <p className="ui-hint">Nothing matches “{query}”.</p>
            : shown.some((choice) => choice.origin) ? <div className="tool-groups bot-pick-groups">{groups.map((group) => <ToolGroup key={`${group.origin}${query}`} origin={group.origin} count={group.items.length} open={Boolean(query) || group.items.length <= 12}><ul className="ui-list bot-pick-list">{group.items.map(row)}</ul></ToolGroup>)}</div>
              : <ul className="ui-list bot-pick-list">{shown.map(row)}</ul>}
    {full && <small className="ui-hint" role="status">{full}</small>}
    <small className="ui-hint">{note}</small>
  </div>;
}

/** The skills on this computer and in the bot's project, to copy into the bot (a bot's skills are part of its prompt). */
export function SkillPicker({ directory, engine, have, onPick, onClose }: { directory: string | null; engine?: BotEngine['engine']; have: BotSkill[]; onPick: (skill: BotSkill) => void; onClose: () => void }) {
  const loaded = useInventory(directory); const choices = loaded.state === 'ready' ? skillChoices(loaded.inventory.extensions, have) : [];
  return <PickList label="Skills on this computer" find="Find a skill" loaded={loaded} choices={choices} engine={engine} onPick={onPick} onClose={onClose}
    empty={directory ? 'No skills found on this computer or in this project.' : 'No skills found on this computer. Choose a project folder to see its skills too.'}
    full={have.length >= MAX_BOT_SKILLS ? `A bot holds ${MAX_BOT_SKILLS} skills. Remove one to add another.` : null}
    note="Adding copies the skill’s SKILL.md text into the bot, where you can change it. Files beside it, such as scripts, are not copied, and a later change to the file does not reach the bot." />;
}

/** The MCP servers Claude Code and Codex know, those a bot can connect to (remote, https) first. */
export function AppPicker({ directory, engine, have, onPick, onClose }: { directory: string | null; engine?: BotEngine['engine']; have: BotApp[]; onPick: (app: BotApp) => void; onClose: () => void }) {
  const loaded = useInventory(directory); const choices = loaded.state === 'ready' ? appChoices(loaded.inventory.servers, have) : [];
  return <PickList label="MCP servers on this computer" find="Find an app" loaded={loaded} choices={choices} engine={engine} onPick={onPick} onClose={onClose}
    empty="Claude Code and Codex have no MCP servers set up here. Add one by its address instead."
    full={have.length >= MAX_BOT_APPS ? `A bot holds ${MAX_BOT_APPS} apps. Remove one to add another.` : null}
    note="Only a remote server at an https address can be a bot’s app. Its name and address are copied, never a header it signs in with. Trace leaves out keys it can see; check the address has none." />;
}
