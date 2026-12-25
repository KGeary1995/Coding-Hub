import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ArrowUp, Bot, ChevronDown, Copy, Folder, ImagePlus, LoaderCircle, ShieldCheck, X } from 'lucide-react';
import { DEFAULT_ACCOUNT } from '../../../shared/accounts';
import { BUILT_IN_ENGINES } from '../../../shared/engine-use';
import type { PermissionLevel, SeatEngine } from '../../../shared/types';
import { levelsFor, PERMISSION_LABEL, permissionHelp } from '../../runtime/permissions';
import { addProject } from '../../runtime/project-actions';
import { choose, openTerminal, skipSetup, startNewChannel, useNewChannel, type NewChannelChoice } from '../../runtime/new-channel';
import { accountLabel, refreshClaudeProfiles, useAccountStore } from '../../state/account-store';
import { refreshAgents, useAgentStore } from '../../state/agent-store';
import { useEngineUse } from '../../state/engine-use';
import { useHubStore } from '../../state/hub-store';
import { buildProjects } from '../../state/project-list';
import { clean, folderName, openProject, useWorktrees } from '../../state/projects';
import { startProject, useSidebar } from '../../state/sidebar';
import { channelsOf, useWorkspaceStore } from '../../state/workspace-store';
import { FullAccessConfirm, readImage } from '../chat/ChatParts';
import { ChannelRow } from '../shell/ChannelRow';
import { ENGINE_ICONS } from '../tile/engine-icons';

const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' } as const;
/** Who a new channel can be for: each agent used here on its own sign-in and on each account added for it, then the added agents that chat. */
export interface AgentOption { value: string; group: string; label: string; choice: Pick<NewChannelChoice, 'engine' | 'agentId' | 'profileId'> }
export const optionKey = (choice: Pick<NewChannelChoice, 'engine' | 'agentId' | 'profileId'>) => [choice.engine, choice.agentId ?? '', choice.profileId ?? ''].join('|');
export function agentOptions(use: Record<'claude' | 'codex' | 'gemini', boolean>, profiles: { provider?: string; id: string; name: string }[], defaultName: string | undefined, agents: { id: string; name: string }[]): AgentOption[] {
  const option = (group: string, label: string, choice: AgentOption['choice']): AgentOption => ({ value: optionKey(choice), group, label, choice });
  return [...BUILT_IN_ENGINES.filter((engine) => use[engine]).flatMap((engine) => {
    const own = profiles.filter((profile) => (profile.provider ?? 'claude') === engine); const name = AGENT_NAME[engine]; const known = engine === 'claude' ? defaultName : undefined;
    // The agent's own sign-in goes by its account's name where Trace knows it; one that is also an added account is listed once, as that account.
    const default_ = known && own.some((profile) => profile.name === known) ? [] : [option(name, own.length || known ? `${name}, ${known ?? DEFAULT_ACCOUNT}` : name, { engine })];
    return [...default_, ...own.map((profile) => option(name, `${name}, ${profile.name}`, { engine, profileId: profile.id }))];
  }), ...agents.map((agent) => option('Your agents', agent.name, { engine: 'custom' as SeatEngine, agentId: agent.id }))];
}

/** Trace's start of a channel: say what it should work on, and Enter starts it. Who does it, where, and what it may do are filled in from last time. */
export function NewChannel() {
  const { sessions, rootDirectory } = useWorkspaceStore(useShallow((state) => ({ sessions: state.sessions, rootDirectory: state.rootDirectory })));
  const { text, images, choice, step, error, settingUp } = useNewChannel(); const [confirming, setConfirming] = useState(false); const [imageError, setImageError] = useState('');
  const worktrees = useWorktrees((state) => state.list); const channels = useMemo(() => channelsOf(sessions), [sessions]);
  const project = useSidebar((state) => state.project); const finished = useSidebar((state) => state.finished); const directory = startProject(project, null, rootDirectory, worktrees);
  const { recent, openedAt, hidden } = useHubStore(useShallow((state) => ({ recent: state.preferences.recentProjects, openedAt: state.preferences.projectOpenedAt, hidden: state.preferences.hiddenProjects })));
  const cards = useMemo(() => buildProjects({ rootDirectory, recent: recent ?? [], openedAt: openedAt ?? {}, hidden: hidden ?? [], synced: [], worktrees, channels, tasks: [], usage: [] }).filter((card) => card.directory), [rootDirectory, recent, openedAt, hidden, worktrees, channels]);
  const card = directory ? cards.find((item) => item.key === clean(directory)) : undefined;
  const again = finished.slice().reverse().flatMap((id) => card?.channels.find((session) => session.id === id) ?? []).slice(0, 3);

  const profiles = useAccountStore((state) => state.profiles); const own = useAccountStore((state) => accountLabel(state.labels)?.name); const use = useEngineUse(); const agents = useAgentStore((state) => state.agents);
  useEffect(() => { void refreshClaudeProfiles(); void refreshAgents(); }, []);
  const options = useMemo(() => agentOptions(use, profiles, own, agents.filter((agent) => agent.active && agent.look.chat).map((agent) => ({ id: agent.id, name: agent.look.name }))), [use.claude, use.codex, use.gemini, profiles, own, agents]);
  const picked = options.find((option) => option.value === optionKey(choice)); const groups = [...new Set(options.map((option) => option.group))];
  // The last choice may be gone (an account removed, an agent switched off): the nearest that is there is shown, and is what starts.
  const shown = picked ?? options.find((option) => option.choice.engine === choice.engine) ?? options[0]; const loaded = useAccountStore((state) => state.loaded) || !window.codingHub;
  const agentName = shown?.choice.engine === 'custom' ? shown.label : shown ? AGENT_NAME[shown.choice.engine as 'claude' | 'codex' | 'gemini'] : ''; const Icon = shown ? ENGINE_ICONS[shown.choice.engine] : Bot;

  const box = useRef<HTMLTextAreaElement>(null); const file = useRef<HTMLInputElement>(null);
  useEffect(() => { const field = box.current; if (!field) return; field.focus(); field.setSelectionRange(field.value.length, field.value.length); }, [project]);
  const attach = async (files: Blob[]) => { setImageError(''); try { const read = await Promise.all(files.filter((item) => item.type.startsWith('image/')).map(readImage)); useNewChannel.setState((state) => ({ images: [...state.images, ...read].slice(0, 10) })); } catch (cause) { setImageError((cause as Error).message); } };
  const onPaste = (event: ClipboardEvent) => { const files = [...event.clipboardData.files].filter((item) => item.type.startsWith('image/')); if (files.length) { event.preventDefault(); void attach(files); } };
  const onDrop = (event: DragEvent) => { const files = [...event.dataTransfer.files]; if (files.some((item) => item.type.startsWith('image/'))) { event.preventDefault(); void attach(files); } };
  const ready = Boolean(directory && shown && !step && !confirming && (text.trim() || images.length));
  const start = () => { if (!ready || !shown) return; if (shown !== picked) choose({ agentId: undefined, profileId: undefined, ...shown.choice }); void startNewChannel(directory!, agentName); };
  const onKey = (event: KeyboardEvent) => { if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return; event.preventDefault(); start(); };
  const pickProject = async (value: string) => {
    if (value) { useSidebar.setState({ project: value }); return; }
    if (!window.codingHub) { useWorkspaceStore.getState().setView('projects'); return; }
    const folder = await window.codingHub.pickDirectory(); if (!folder) return;
    if (rootDirectory) await addProject(folder); else openProject(folder); useSidebar.setState({ project: folder });
  };
  const level = (event: ChangeEvent<HTMLSelectElement>) => { const next = event.target.value as PermissionLevel; if (next === 'full') setConfirming(true); else choose({ level: next }); };
  const problem = error || imageError;
  return <section className="tr-new" aria-labelledby="tr-new-title" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={onDrop}><div className="tr-new-in">
    <h1 id="tr-new-title">What should it work on?</h1>
    <div className="tr-new-box">
      {images.length > 0 && <ul className="chat-attachments" aria-label="Attached images">{images.map((image, index) => <li key={index}><img src={`data:${image.mediaType};base64,${image.data}`} alt={`Attached image ${index + 1}`} /><button type="button" aria-label={`Remove image ${index + 1}`} onClick={() => useNewChannel.setState({ images: images.filter((_, at) => at !== index) })}><X size={11} /></button></li>)}</ul>}
      <textarea ref={box} rows={3} aria-labelledby="tr-new-title" aria-describedby="tr-new-keys" placeholder="Describe the job, or paste an error" value={text} readOnly={Boolean(step)} onChange={(event) => useNewChannel.setState({ text: event.target.value, error: '' })} onKeyDown={onKey} onPaste={onPaste} />
      <div className="tr-new-foot"><div className="tr-new-picks">
        <label className="tr-pick" title={directory ?? undefined}><Folder size={14} aria-hidden="true" /><select aria-label="Project" value={card?.directory ?? directory ?? ''} disabled={Boolean(step)} onChange={(event) => void pickProject(event.target.value)}>
          {!directory && <option value="" disabled hidden>Choose a project</option>}
          {directory && !card && <option value={directory}>{folderName(directory)}</option>}
          {cards.map((item) => <option key={item.key} value={item.directory!}>{item.name}</option>)}
          <option value="">Other folder…</option></select><ChevronDown className="tr-pick-down" size={12} aria-hidden="true" /></label>
        <label className="tr-pick"><Icon className={`tr-state ${shown?.choice.engine ?? ''}`} size={14} aria-hidden="true" /><select aria-label="Agent and account" value={shown?.value ?? ''} disabled={Boolean(step) || !options.length} onChange={(event) => { const next = options.find((option) => option.value === event.target.value); if (next) choose({ agentId: undefined, profileId: undefined, ...next.choice }); }}>
          {!options.length && <option value="">No agent is on</option>}
          {groups.map((group) => <optgroup key={group} label={group}>{options.filter((option) => option.group === group).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</optgroup>)}</select><ChevronDown className="tr-pick-down" size={12} aria-hidden="true" /></label>
        <label className={`tr-pick ${choice.level}`} title={shown ? permissionHelp(shown.choice.engine, choice.level, true, agentName) : undefined}><ShieldCheck size={14} aria-hidden="true" /><select aria-label="What it may do" value={choice.level} disabled={Boolean(step)} onChange={level}>
          {levelsFor(shown?.choice.engine ?? 'claude').map((item) => <option key={item} value={item}>{PERMISSION_LABEL[item]}</option>)}</select><ChevronDown className="tr-pick-down" size={12} aria-hidden="true" /></label>
        <label className="tr-pick" title={choice.copy ? 'A separate copy of the project (a Git worktree), so it never touches the files another channel is changing' : 'The project’s own files'}><Copy size={14} aria-hidden="true" /><select aria-label="Where it works" value={choice.copy ? 'copy' : 'here'} disabled={Boolean(step)} onChange={(event) => choose({ copy: event.target.value === 'copy' })}>
          <option value="here">Project folder</option><option value="copy">Its own copy</option></select><ChevronDown className="tr-pick-down" size={12} aria-hidden="true" /></label></div>
        <button type="button" className="icon-button" aria-label="Attach images" title="Attach images (or paste or drop them)" disabled={Boolean(step)} onClick={() => file.current?.click()}><ImagePlus size={16} /></button>
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(event) => { void attach([...(event.target.files ?? [])]); event.target.value = ''; }} />
        <button type="button" className="button primary" disabled={!ready} onClick={start}>Start<ArrowUp size={16} aria-hidden="true" /></button>
      </div>
    </div>
    {confirming && shown && <FullAccessConfirm text={permissionHelp(shown.choice.engine, 'full', true, agentName)} onConfirm={() => { choose({ level: 'full' }); setConfirming(false); box.current?.focus(); }} onCancel={() => { setConfirming(false); box.current?.focus(); }} />}
    {problem && <p className="chat-notice error" role="alert">{problem}</p>}
    {step && <p className="tr-new-step" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{step}{settingUp && <button type="button" className="quiet-button small" onClick={skipSetup}>Skip setup</button>}</p>}
    {loaded && !options.length && <p className="tr-new-step">No agent is switched on. <button type="button" className="quiet-button small" onClick={() => useWorkspaceStore.getState().setView('settings')}>Open Settings</button></p>}
    <div className="tr-new-hint"><span id="tr-new-keys">Enter starts it. Shift+Enter adds a line.</span><button type="button" className="quiet-button" onClick={() => void openTerminal(directory)}>Open a plain terminal instead</button></div>
    {again.length > 0 && <section className="tr-new-again" aria-labelledby="tr-new-again"><h2 id="tr-new-again">Pick up again in {card?.name}</h2>{again.map((session) => <ChannelRow key={session.id} session={session} />)}</section>}
  </div></section>;
}
