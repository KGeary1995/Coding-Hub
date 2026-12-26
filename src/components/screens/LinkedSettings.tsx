import { useEffect, useState, type FormEvent } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { LinkedComputer, RemoteChannel, RemoteChannelChange, RemoteChannelSettings } from '../../../shared/remote';
import type { PermissionLevel } from '../../../shared/types';
import { EffortField } from '../EffortField';
import { effortChoices, effortFor, LIVE_NOTE, modelLabel } from '../../../shared/model-name';
import { workbench } from '../../runtime/workbench';
import { useLinkedStore } from '../../state/linked-store';
import { FullAccessConfirm } from '../chat/ChatParts';
import { permissionHelp } from '../../runtime/permissions';

const PERMISSIONS: [PermissionLevel, string][] = [['ask', 'Ask'], ['edits', 'Allow edits'], ['auto', 'Auto'], ['full', 'Full access']];
/** What a permission level lets the agent do, in a line (as on the phone). */
const PERMISSION_NOTE: Record<PermissionLevel, string> = { ask: 'The agent asks before edits and commands.', edits: 'The agent edits files in the project without asking.', auto: 'Claude decides: routine work without asking, and it asks about anything risky.', full: 'The agent never asks: any command, any file. Use it only for work you trust.' };
const ENGINE_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', custom: 'Agent', shell: 'Terminal' } as const;

/** Whether a change is held for the Full access question before anything is sent: only a change to that level (an unchanged level is not in the change). */
export const asksFullAccess = (change: RemoteChannelChange) => change.permissions === 'full';
/**
 * A linked computer's channel settings, as its phones that may start and stop agents have them: its name and, for an
 * agent, what it may do without asking, its model (by name, from what its CLI lists there) and Codex's reasoning effort.
 * That computer applies them as its own tile's settings would: permissions reach a running chat at once, a model waits
 * for the channel to be stopped, as does its folder (one of that computer's projects). The account and budgets are changed on that computer.
 */
export function LinkedSettings({ computer, channel, onDone }: { computer: LinkedComputer; channel: RemoteChannel; onDone: () => void }) {
  const [now, setNow] = useState<RemoteChannelSettings | null>(null); const [problem, setProblem] = useState(''); const [saving, setSaving] = useState(false); const [saved, setSaved] = useState(false); const [pending, setPending] = useState<RemoteChannelChange | null>(null);
  const [title, setTitle] = useState(''); const [permissions, setPermissions] = useState<PermissionLevel | ''>(''); const [model, setModel] = useState(''); const [effort, setEffort] = useState(''); const [folder, setFolder] = useState('');
  const projects = useLinkedStore((state) => state.projects[computer.id]) ?? [];
  const fill = (settings: RemoteChannelSettings) => { setNow(settings); setTitle(settings.title); setPermissions(settings.permissions ?? ''); setModel(settings.model ?? ''); setEffort(settings.effort ?? ''); setFolder(settings.directory ?? ''); };
  // Read again when the channel starts or stops there: whether the model may change depends on it.
  useEffect(() => {
    let current = true; setProblem('');
    workbench<RemoteChannelSettings>({ action: 'linked-settings', id: computer.id, sessionId: channel.sessionId }).then((settings) => { if (current) fill(settings); }).catch((error: Error) => { if (current) setProblem(error.message); });
    return () => { current = false; };
  }, [computer.id, channel.sessionId, channel.running]);
  if (!now) return <div className="session-config linked-settings" role="status">{problem ? <p className="error-message" role="alert">{problem}</p> : <p className="muted"><LoaderCircle size={13} className="spin" aria-hidden="true" /> Reading {computer.name}’s settings…</p>}</div>;
  const agent = now.engine !== 'shell'; const cli = now.agent?.name ?? ENGINE_NAME[now.engine];
  // A custom agent (docs/custom-agents.md) has the levels and a model only when its definition maps them.
  const levels = !now.agent || now.agent.permissions; const takesModel = !now.agent || now.agent.models;
  /** The model and effort can change now: it is stopped, or a chat that takes both while it runs. */
  const takesNow = !now.running || Boolean(now.live);
  const listed = now.models.some((item) => item.id === now.model);
  const canSetEffort = now.engine === 'codex' || (now.engine === 'claude' && now.effort !== undefined);
  async function save(event: FormEvent) {
    event.preventDefault(); if (!now) return; setProblem(''); setSaved(false);
    // Only what was changed is sent, so a setting changed on that computer meanwhile is not put back.
    const change: RemoteChannelChange = { sessionId: now.sessionId };
    if (title.trim() && title.trim() !== now.title) change.title = title.trim();
    if (agent && levels && permissions && permissions !== now.permissions) change.permissions = permissions;
    if (agent && takesModel && now.models.length && takesNow && model !== (now.model ?? '')) change.model = model;
    if (projects.length && !now.running && folder && folder !== (now.directory ?? '')) change.directory = folder;
    if (canSetEffort && takesNow && (effort || null) !== (now.effort ?? null)) change.effort = effort || null;
    if (Object.keys(change).length === 1) { onDone(); return; }
    // Full access never asks the agent again: asked first, as on this computer's own channels (FullAccessConfirm), and nothing is sent until it is confirmed.
    if (asksFullAccess(change)) { setPending(change); return; }
    await apply(change);
  }
  async function apply(change: RemoteChannelChange) {
    setPending(null); setSaving(true);
    try { fill(await workbench<RemoteChannelSettings>({ action: 'linked-change', id: computer.id, change: asksFullAccess(change) ? { ...change, confirmFull: true } : change })); setSaved(true); }
    catch (error) { setProblem((error as Error).message); }
    finally { setSaving(false); }
  }
  return <form className="session-config linked-settings" aria-label={`Settings of channel ${channel.channel} on ${computer.name}`} onSubmit={(event) => void save(event)}>
    <fieldset disabled={saving} className="linked-settings-fields">
      <label className="ui-field">Name<input value={title} maxLength={100} autoComplete="off" spellCheck={false} onChange={(event) => setTitle(event.target.value)} /></label>
      {agent && (levels
        ? <label className="ui-field">Permissions<select value={permissions} onChange={(event) => setPermissions(event.target.value as PermissionLevel)}>{PERMISSIONS.filter(([value]) => value !== 'auto' || now.engine === 'claude').map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>{permissions && <small className="muted">{PERMISSION_NOTE[permissions]}</small>}</label>
        : <p className="control-note">This agent has no permission levels in Trace. It asks, or not, as its own settings say.</p>)}
      {agent && (!takesModel ? <p className="control-note">{cli} takes no model setting in Trace.</p>
        : now.models.length ? <label className="ui-field">Model<select value={model} disabled={!takesNow} onChange={(event) => { setModel(event.target.value); if (!effortChoices(now.engine, now.models, event.target.value, now.defaults).includes(effort)) setEffort(now.live ? effortFor(now.engine, now.models, event.target.value, effort) ?? '' : ''); }}>
          {(!now.live || !now.model) && <option value="">{cli}’s default</option>}{now.models.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          {now.model && !listed && <option value={now.model}>{modelLabel(now.model)} · saved</option>}</select></label>
        : <p className="control-note">{now.agent ? `${cli}’s definition lists no models, so the model stays ${now.model || 'its default'}. Choose another on ${computer.name}.` : `${cli} on ${computer.name} did not list its models, so the model stays ${now.model ? modelLabel(now.model) : 'its default'}. Try again in a moment, or change it there.`}</p>)}
      {canSetEffort && <EffortField engine={now.engine === 'claude' ? 'claude' : 'codex'} models={now.models} model={model} defaults={now.defaults} value={effort} disabled={!takesNow} change={setEffort} />}
      {agent && now.running && (levels || takesModel) && <p className="control-note">{takesNow ? LIVE_NOTE[now.engine] : <>The model{canSetEffort ? ' and reasoning effort change' : ' changes'} only while the channel is stopped.</>}{now.chat ? ' Permissions change at once.' : ' Permissions apply when it next starts.'}</p>}
      {now.directory && (projects.length
        ? <label className="ui-field">Folder<select value={folder} disabled={now.running} onChange={(event) => setFolder(event.target.value)}>
          {projects.map((project) => <option key={project.directory} value={project.directory}>{project.name} · {project.directory}</option>)}
          {!projects.some((project) => project.directory === now.directory) && <option value={now.directory}>{now.directory}</option>}</select>
          {now.running && <small className="muted">The folder changes only while the channel is stopped.</small>}</label>
        : <p className="control-note">Folder: {now.directory}</p>)}
      <p className="control-note">The Claude account and budgets are changed on {computer.name}.</p>
      {problem && <p className="error-message" role="alert">{problem}</p>}
      {pending && now.engine !== 'shell' && <FullAccessConfirm text={permissionHelp(now.engine, 'full', now.chat, cli)} onConfirm={() => void apply(pending)} onCancel={() => { setPending(null); setPermissions(now.permissions ?? ''); }} />}
      <div className="linked-settings-actions"><button className="button primary" type="submit">{saving ? 'Saving…' : 'Save'}</button><button className="button secondary" type="button" onClick={onDone}>Done</button>{saved && <span className="muted" role="status">Saved on {computer.name}.</span>}</div>
    </fieldset>
  </form>;
}
