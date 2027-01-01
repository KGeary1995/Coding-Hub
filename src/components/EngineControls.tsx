import { useShallow } from 'zustand/react/shallow';
import { useEffect, useRef, useState } from 'react';
import type { MemoryProject } from '../../shared/hub';
import { hubCall } from '../state/hub-store';
import { refreshClaudeProfiles, useAccountStore } from '../state/account-store';
import type { AgentConfig, ChatEngineConfig, ClaudeCLIEngineConfig, CLIEngineConfig, PermissionLevel } from '../../shared/types';
import { CustomAgentControls } from './agents/CustomAgentControls';
import { PERMISSION_LABEL, levelsFor, permissionHelp, withPermissions } from '../runtime/permissions';
import { EffortField } from './EffortField';
import { effortChoices } from '../../shared/model-name';
import { CodexModelPicker } from './CodexModelPicker';
import { GeminiModelPicker } from './GeminiModelPicker';
import { MAX_MODEL_LENGTH, MAX_TOKEN_SETTING, modelValue, permissionLevel } from '../../shared/schemas';
import { useClaudeModels } from '../runtime/use-claude-models';
import { DEFAULT_ACCOUNT, PROFILE_NAME } from '../../shared/accounts';

/** Claude Code's model, chosen by name; "Another model" takes an exact ID or alias for one not listed. */
function ClaudeModelControl({ config, onChange }: { config: ClaudeCLIEngineConfig; onChange: (config: CLIEngineConfig) => void }) {
  const { models, defaults, fallback, refresh } = useClaudeModels(true, config.accountProfileId); const listed = config.model === '' || models.some(item => item.id === config.model); const [other, setOther] = useState(false);
  return <><label className="model-control ui-field">Model
    <select aria-label="claude model" value={listed && !other ? config.model : 'other'} onChange={(event) => { const value = event.target.value; setOther(value === 'other'); if (value !== 'other') onChange({ ...config, model: value, effort: config.effort && effortChoices('claude', models, value, defaults).includes(config.effort) ? config.effort : undefined }); }}>
      <option value="">Claude Code’s default</option>
      {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
      <option value="other">Another model…</option>
    </select>
    {(other || !listed) && <input aria-label="claude model ID" placeholder="Model ID or alias" maxLength={MAX_MODEL_LENGTH} value={config.model} onChange={(event) => { const model = modelValue(event.target.value); if (model !== null) onChange({ ...config, model }); }} spellCheck={false} />}
    <small className="ui-hint">{fallback && 'Claude Code did not return a list. Showing the Trace catalog. '}Applies when the channel starts.</small>
    <button type="button" className="quiet-button small" onClick={refresh}>Read models again</button>
  </label>
  <EffortField engine="claude" model={config.model} models={models} defaults={defaults} value={config.effort} change={effort => onChange({ ...config, effort: effort || undefined })} /></>;
}

function tokenValue(value: string): number | null {
  if (value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.min(Math.floor(number), MAX_TOKEN_SETTING) : null;
}
/** A limit of 0 would stop the CLI at its first response; treat it as no limit. */
function limitValue(value: string): number | null { return tokenValue(value) || null; }
/**
 * The config with another Claude account ('' for the default sign-in). A saved conversation belongs to the account's
 * config folder and cannot resume under another, so it is set aside in `kept` (by account) instead of being lost:
 * choosing that account again while Settings is open brings it back. A restored one leaves `kept` (the config holds it
 * again), so one the person then drops is not brought back by a later change.
 */
export function withProfile<T extends AgentConfig>(config: T, profileId: string, kept: Record<string, string>): T & { resumeId?: string } {
  const { accountProfileId: from, resumeId, ...rest } = config;
  if (resumeId) kept[from ?? ''] = resumeId;
  const back = kept[profileId]; delete kept[profileId];
  return { ...rest, ...(profileId ? { accountProfileId: profileId } : {}), ...(back ? { resumeId: back } : {}) } as T;
}

/**
 * Which shared memory project the channel reads and writes: the folder's automatic one, or another the person picks (a
 * folder that is not the project's own, such as the home folder, would otherwise share notes with everything run there).
 */
function MemoryProjectControl({ config, directory, onChange }: { config: ChatEngineConfig; directory: string | null; onChange: (config: CLIEngineConfig) => void }) {
  const [automatic, setAutomatic] = useState(''); const [projects, setProjects] = useState<MemoryProject[]>([]);
  useEffect(() => { if (directory) void hubCall<string>({ action: 'memory-key', directory }).then(setAutomatic).catch(() => setAutomatic('')); }, [directory]);
  useEffect(() => { void hubCall<MemoryProject[]>({ action: 'memory-projects' }).then(setProjects).catch(() => {}); }, []);
  const chosen = config.memoryKey ?? '';
  return <label className="model-control ui-field">Shared memory project
    <select aria-label="Shared memory project" value={chosen} onChange={(event) => { const { memoryKey: _old, ...rest } = config; onChange(event.target.value ? { ...rest, memoryKey: event.target.value } as ChatEngineConfig : rest as ChatEngineConfig); }}>
      <option value="">{automatic ? `Automatic · ${automatic}` : 'Automatic for the channel’s folder'}</option>
      {projects.filter((project) => project.key !== automatic).map((project) => <option key={project.key} value={project.key}>{project.key} · {project.notes} {project.notes === 1 ? 'note' : 'notes'}</option>)}
      {chosen && !projects.some((project) => project.key === chosen) && <option value={chosen}>{chosen} · no notes yet</option>}
    </select>
    <small className="ui-hint">{chosen ? `This channel reads and writes the ${chosen} notes, not its folder’s.` : 'Notes are shared by every channel in this project (all clones of its Git remote).'} Applies when the channel starts. A Round Table uses the leading chat’s.</small>
  </label>;
}

/** A custom agent's channel has its own settings (docs/custom-agents.md); the built-in CLIs have theirs below. */
function ProfileControl<T extends AgentConfig>({ config, onChange }: { config: T; onChange: (config: T) => void }) {
  const { profiles: all, error } = useAccountStore(useShallow((s) => ({ profiles: s.profiles, error: s.error })));
  useEffect(() => { void refreshClaudeProfiles(); }, []);
  const provider = config.engine === 'custom' ? 'hermes' : config.engine;
  const profiles = all.filter((p) => (p.provider ?? 'claude') === provider);
  const name = PROFILE_NAME[provider] + ' account profile';
  /** Conversations set aside by an account change, by account, while Settings is open. */
  const kept = useRef<Record<string, string>>({});
  const setAside = !config.resumeId ? Object.entries(kept.current).find(([profile]) => profile !== (config.accountProfileId ?? '')) : undefined;
  return <label className="model-control ui-field">{name}
          <select aria-label={name} value={config.accountProfileId ?? ''} onChange={(event) => onChange(withProfile(config, event.target.value, kept.current))}><option value="">{DEFAULT_ACCOUNT}</option>{profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}{config.accountProfileId && !profiles.some((p) => p.id === config.accountProfileId) && <option value={config.accountProfileId}>Saved profile · unavailable</option>}</select>
          <small className="ui-hint">Create and connect named accounts in Settings → Accounts. Stop this channel before changing its account.</small>
          {setAside && <small className="ui-hint" role="status">The saved conversation belongs to {setAside[0] ? profiles.find((p) => p.id === setAside[0])?.name ?? 'another profile' : 'the default sign-in'}, so the next start begins a new conversation. Choose that account again to continue it.</small>}
          {error && <small className="ui-hint error-message" role="alert">{error}</small>}
        </label>;
}
export function EngineControls({ config, directory = null, onChange }: { config: AgentConfig; directory?: string | null; onChange: (config: AgentConfig) => void }) {
  return config.engine === 'custom' ? <>{config.agentId === 'hermes' && <ProfileControl config={config} onChange={onChange} />}<CustomAgentControls config={config} directory={directory} onChange={onChange} /></> : <BuiltInControls config={config} directory={directory} onChange={onChange} />;
}
function BuiltInControls({ config, directory, onChange }: { config: CLIEngineConfig; directory: string | null; onChange: (config: CLIEngineConfig) => void }) {
  const permissions = permissionLevel(config);
  return (
    <div className="engine-controls">
      <ProfileControl key={config.engine} config={config} onChange={onChange} />
      {config.engine === 'gemini' ? <GeminiModelPicker config={config} onChange={onChange} /> : <MemoryProjectControl config={config} directory={directory} onChange={onChange} />}
      {config.engine === 'claude' && <ClaudeModelControl key={config.accountProfileId} config={config} onChange={onChange} />}
      {config.engine === 'codex' && <CodexModelPicker config={config} directory={directory} onChange={onChange} />}
      <label className="model-control ui-field">Permissions
        <select aria-label={`${config.engine} permissions`} value={permissions} onChange={(event) => onChange(withPermissions(config, event.target.value as PermissionLevel))}>
          {levelsFor(config.engine).map((level) => <option key={level} value={level}>{PERMISSION_LABEL[level]}</option>)}
        </select>
        <small className="ui-hint">{permissionHelp(config.engine, permissions, config.chat === true)} {config.chat ? 'A running chat can also change this from its message box.' : 'Applies when the channel starts.'}</small>
      </label>
      {config.engine === 'claude' ? <>
        <div className="model-control ui-field">
          <label className="update-checkbox"><input type="checkbox" aria-label="Claude in Chrome" checked={config.chrome === true} onChange={(event) => { const { chrome: _old, ...rest } = config; onChange(event.target.checked ? { ...rest, chrome: true } : rest); }} />Claude in Chrome</label>
          <small className="ui-hint">Lets Claude use your Chrome, with your sign-ins, through the Claude in Chrome extension (it must be installed and connected). Applies when the channel starts; restart a running channel to use it.</small>
        </div>
        <label className="ui-field">thinking.budget_tokens<input type="number" min="0" max={MAX_TOKEN_SETTING} step="1" placeholder="CLI default" value={config.thinking.budget_tokens ?? ''} onChange={(event) => onChange({ ...config, thinking: { budget_tokens: tokenValue(event.target.value) } })} /></label>
        <label className="ui-field">Max output tokens<input type="number" min="0" max={MAX_TOKEN_SETTING} step="1" placeholder="CLI default" value={config.tokenLimits.maxOutputTokens ?? ''} onChange={(event) => onChange({ ...config, tokenLimits: { ...config.tokenLimits, maxOutputTokens: limitValue(event.target.value) } })} /></label>
        <label className="ui-field">Session token limit<input type="number" min="0" max={MAX_TOKEN_SETTING} step="1" placeholder="Unset" value={config.tokenLimits.maxSessionTokens ?? ''} onChange={(event) => onChange({ ...config, tokenLimits: { ...config.tokenLimits, maxSessionTokens: limitValue(event.target.value) } })} /></label>
      </> : null}
      <p className="control-note">{config.engine === 'gemini' ? 'Gemini channels can take tasks (Trace reads TASK COMPLETE from their screen), share this folder’s project memory with Claude Code and Codex, and get the channel and task tools (through Trace’s plugin for Gemini), the automatic checks, Undo last turn and safe actions. Their tokens count in today’s total, on the Usage screen and, from the conversation each channel writes to, on its tile, and Gemini can sit at a Round Table as a seat that reviews or plans.' : <>Blank values inherit local CLI settings. {config.engine === 'claude' ? 'Thinking budgets require an explicit manual-thinking model. Session limits stop the CLI after reported usage reaches the threshold; a response can exceed it. Usage must be available for enforcement.' : 'Reasoning overrides use model_reasoning_effort. The selected model determines which effort levels it accepts.'}</>}</p>
    </div>
  );
}
