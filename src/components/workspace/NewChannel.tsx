import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ArrowUp, Bot, Cloud, Copy, Folder, Info, Link2, Server, Paperclip, LoaderCircle, MessageSquare, Monitor, ShieldCheck, SquareChevronRight, UsersRound, X } from 'lucide-react';
import { DEFAULT_ACCOUNT } from '../../../shared/accounts';
import { BUILT_IN_ENGINES } from '../../../shared/engine-use';
import { withModel } from '../../../shared/model-name';
import type { RemoteStartModels } from '../../../shared/remote';
import type { AgentConfig, PermissionLevel, SeatEngine } from '../../../shared/types';
import { CLOUD_LEVEL_HELP, CLOUD_LEVEL_LABEL, cloudLevelsFor, type CloudLevel } from '../../../shared/cloud-sessions';
import { addCloud, startInCloud } from '../../runtime/cloud-sessions';
import { chooseCloud, useCloudChoice } from '../../state/cloud-store';
import { ModelMenu } from '../chat/ModelMenu';
import { levelsFor, PERMISSION_LABEL, permissionHelp } from '../../runtime/permissions';
import { addProject } from '../../runtime/project-actions';
import { choose, chooseModel, chosenFiles, modelKey, optionKey, skipSetup, startChannelOn, startNewChannel, useNewChannel, type NewChannelChoice } from '../../runtime/new-channel';
import { workbench } from '../../runtime/workbench';
import { accountLabel, refreshClaudeProfiles, useAccountStore } from '../../state/account-store';
import { refreshAgents, useAgentStore } from '../../state/agent-store';
import { useEngineUse } from '../../state/engine-use';
import { useHubStore } from '../../state/hub-store';
import { refreshLinkedProjects, useLinkedStore } from '../../state/linked-store';
import { buildProjects } from '../../state/project-list';
import { clean, folderName, openProject, useWorktrees } from '../../state/projects';
import { startProject, useSidebar, type ChannelKind } from '../../state/sidebar';
import { channelsOf, createSession, useWorkspaceStore } from '../../state/workspace-store';
import { FileChips, FullAccessConfirm } from '../chat/ChatParts';
import { pathHere, takeFiles } from '../../runtime/attach-files';
import { joinFiles, MAX_FILES, splitFiles } from '../../../shared/attached-files';
import { ChannelRow } from '../shell/ChannelRow';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { TableWays, TerminalWays } from './ChannelWays';

const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' } as const;
/** Who a new channel can be for: each agent used here on its own sign-in and on each account added for it, then the added agents that chat. */
export interface AgentOption { value: string; group: string; label: string; choice: Pick<NewChannelChoice, 'engine' | 'agentId' | 'profileId'> }
export function agentOptions(use: Record<'claude' | 'codex' | 'gemini', boolean>, profiles: { provider?: string; id: string; name: string }[], defaultName: string | undefined, agents: { id: string; name: string }[]): AgentOption[] {
  const option = (group: string, label: string, choice: AgentOption['choice']): AgentOption => ({ value: optionKey(choice), group, label, choice });
  return [...BUILT_IN_ENGINES.filter((engine) => use[engine]).flatMap((engine) => {
    const own = profiles.filter((profile) => (profile.provider ?? 'claude') === engine); const name = AGENT_NAME[engine]; const known = engine === 'claude' ? defaultName : undefined;
    // The agent's own sign-in goes by its account's name where Trace knows it; one that is also an added account is listed once, as that account.
    const default_ = known && own.some((profile) => profile.name === known) ? [] : [option(name, own.length || known ? `${name}, ${known ?? DEFAULT_ACCOUNT}` : name, { engine })];
    return [...default_, ...own.map((profile) => option(name, `${name}, ${profile.name}`, { engine, profileId: profile.id }))];
  }), ...agents.map((agent) => option('Your agents', agent.name, { engine: 'custom' as SeatEngine, agentId: agent.id }))];
}

/** The same for a channel on another computer (startChannelOn). */
const THERE: AgentOption[] = BUILT_IN_ENGINES.map((engine) => ({ value: optionKey({ engine }), group: 'Agent', label: AGENT_NAME[engine], choice: { engine } }));

/** The kinds of channel, and what the start screen asks for each. */
const KINDS: { kind: ChannelKind; label: string; title: string; icon: typeof Bot }[] = [{ kind: 'chat', label: 'Chat', title: 'What should it work on?', icon: MessageSquare }, { kind: 'terminal', label: 'Terminal', title: 'Open a terminal', icon: SquareChevronRight }, { kind: 'table', label: 'Round Table', title: 'Bring agents together', icon: UsersRound }];

/** What to know before a session is started in the cloud, for each agent. */
const CLOUD_NOTE = {
  claude: 'It works on a copy from GitHub, so push first what it should see. Without a GitHub repository, Claude Code may upload the project, with changes you have not committed. It keeps going with this computer off.',
  codex: 'It works on a copy from GitHub, in an environment you set up on chatgpt.com. Codex takes no model, effort or access for it from here: those are the environment’s. It keeps going with this computer off.',
  gemini: 'Gemini’s remote agent opens in a terminal, which is its only way in, and Trace asks you once more first. It sees the files of its remote project, not this folder’s.' } as const;
/** A model and effort for a session that starts in the cloud, from the agent's own list. */
function CloudModel({ engine, profileId, directory, disabled }: { engine: 'claude' | 'gemini'; profileId?: string; directory: string | null; disabled: boolean }) {
  const models = useCloudChoice((state) => state.models); const own = models[engine]; const base = createSession(engine).config; if (base.engine !== 'claude' && base.engine !== 'gemini') return null;
  const config = { ...base, model: own?.model ?? '', ...(engine === 'claude' && own?.effort ? { effort: own.effort } : {}), ...(profileId ? { accountProfileId: profileId } : {}) } as typeof base;
  return <ModelMenu sessionId="" config={config} directory={directory} live={{ model: null }} running={false} busy={false} disabled={disabled} onError={() => {}} own={{ asked: null, fresh: true, when: 'What the session starts with. You can change a Claude Code session’s later, too.', choose: (change) => chooseCloud({ models: { ...models, [engine]: { ...own, ...(change.model !== undefined ? { model: change.model || undefined } : {}), ...(change.effort !== undefined ? { effort: change.effort ?? undefined } : {}) } } }) }} />;
}
/** A chat's model and effort before it starts, from what its agent lists for the account: on this computer, or on another (`there`), which is asked. */
function StartModel({ engine, profileId, directory, there, disabled }: { engine: 'claude' | 'codex' | 'gemini'; profileId?: string; directory: string | null; there?: { id: string; name: string }; disabled: boolean }) {
  const key = modelKey({ engine, ...(profileId ? { profileId } : {}) }, there?.id); const own = useNewChannel((state) => state.choice.models?.[key]);
  const base = createSession(engine).config as Extract<AgentConfig, { engine: 'claude' | 'codex' | 'gemini' }>; const config = withModel({ ...base, ...(profileId ? { accountProfileId: profileId } : {}) } as typeof base, { model: own?.model ?? '', effort: own?.effort ?? null });
  const away = there && { id: `${there.id}|${directory ?? ''}`, read: async () => { const found = await workbench<RemoteStartModels>({ action: 'linked-start-models', id: there.id, engine, ...(directory ? { directory } : {}) }); if (found.unlisted && !found.models.length) throw new Error(`${AGENT_NAME[engine]} on ${there.name} did not list its models. Check there that it is installed and signed in, then try again.`); return found; } };
  return <ModelMenu sessionId="" config={config} directory={directory} live={{ model: null }} running={false} busy={false} disabled={disabled} onError={() => {}} own={{ asked: null, fresh: true, defaults: true, ...(away ? { away } : {}), when: 'What the chat starts with. You can change it later, too.', choose: (change) => chooseModel(key, change) }} />;
}
/** A session started on claude.ai, in a terminal or on another computer, listed here by its link. */
function CloudLink({ directory }: { directory: string | null }) {
  const [open, setOpen] = useState(false); const [link, setLink] = useState(''); const [busy, setBusy] = useState(false);
  const add = async () => { if (!link.trim() || !directory || busy) return; setBusy(true); await addCloud(link.trim(), directory); setBusy(false); };
  if (!open) return <button type="button" className="quiet-button small" onClick={() => setOpen(true)}><Link2 size={14} aria-hidden="true" />Add a session you already started</button>;
  return <form className="cloud-link" onSubmit={(event) => { event.preventDefault(); void add(); }}><input autoFocus aria-label="Link of the session" placeholder="Its link, from claude.ai/code or chatgpt.com/codex" value={link} onChange={(event) => setLink(event.target.value)} /><button type="submit" className="button" disabled={!link.trim() || !directory || busy}>Add</button></form>;
}

/**
 * Trace's start of a channel. A chat: say what it should work on, and Enter starts it; who does it, where, and what it may
 * do are filled in from last time. Terminal and Round Table are the other kinds (ChannelWays.tsx).
 */
export function NewChannel() {
  const { sessions, rootDirectory } = useWorkspaceStore(useShallow((state) => ({ sessions: state.sessions, rootDirectory: state.rootDirectory })));
  const { text, images, choice, step, error, settingUp, cloud: away } = useNewChannel(); const cloudChoice = useCloudChoice(); const [confirming, setConfirming] = useState(false); const [imageError, setImageError] = useState('');
  const worktrees = useWorktrees((state) => state.list); const channels = useMemo(() => channelsOf(sessions), [sessions]);
  const elsewhere = useSidebar((state) => state.elsewhere); const linked = useLinkedStore((state) => state.computers).filter((computer) => computer.linked); const there = linked.find((computer) => computer.id === elsewhere);
  const kind = useSidebar((state) => state.kind); const project = useSidebar((state) => state.project); const finished = useSidebar((state) => state.finished); const directory = startProject(project, null, rootDirectory, worktrees);
  const { recent, openedAt, hidden } = useHubStore(useShallow((state) => ({ recent: state.preferences.recentProjects, openedAt: state.preferences.projectOpenedAt, hidden: state.preferences.hiddenProjects })));
  const cards = useMemo(() => buildProjects({ rootDirectory, recent: recent ?? [], openedAt: openedAt ?? {}, hidden: hidden ?? [], synced: [], worktrees, channels, tasks: [], usage: [] }).filter((card) => card.directory), [rootDirectory, recent, openedAt, hidden, worktrees, channels]);
  const card = directory ? cards.find((item) => item.key === clean(directory)) : undefined;
  const again = finished.slice().reverse().flatMap((id) => card?.channels.find((session) => session.id === id) ?? []).slice(0, 3);

  const profiles = useAccountStore((state) => state.profiles); const own = useAccountStore((state) => accountLabel(state.labels)?.name); const use = useEngineUse(); const agents = useAgentStore((state) => state.agents);
  useEffect(() => { void refreshClaudeProfiles(); void refreshAgents(); }, []);
  const here = useMemo(() => agentOptions(use, profiles, own, agents.filter((agent) => agent.active && agent.look.chat).map((agent) => ({ id: agent.id, name: agent.look.name }))), [use.claude, use.codex, use.gemini, profiles, own, agents]);
  // On another computer: each built-in agent, on the account a new channel there takes. Which are off there, it says itself.
  const options = there ? THERE : here; const picked = options.find((option) => option.value === optionKey(choice)); const groups = [...new Set(options.map((option) => option.group))];
  // The last choice may be gone (an account removed, an agent switched off): the nearest that is there is shown, and is what starts.
  const shown = picked ?? options.find((option) => option.choice.engine === choice.engine) ?? options[0]; const loaded = useAccountStore((state) => state.loaded) || !window.codingHub;
  const agentName = shown?.choice.engine === 'custom' ? shown.label : shown ? AGENT_NAME[shown.choice.engine as 'claude' | 'codex' | 'gemini'] : ''; const Icon = shown ? ENGINE_ICONS[shown.choice.engine] : Bot;

  const folders = useLinkedStore((state) => there ? state.projects[there.id] : undefined) ?? []; const folder = useLinkedStore((state) => there ? state.folder[there.id] : undefined); const at = folders.find((item) => item.directory === folder) ?? folders.find((item) => item.open);
  // Another computer says which of its projects a copy can be made of; an older Trace there says none.
  const copies = !there || at?.copy === true; const apart = choice.copy && copies;
  useEffect(() => { if (there?.connected) void refreshLinkedProjects(there.id); }, [there?.id, there?.connected]);

  // In the cloud: this computer's own start, for the three agents that have one.
  const engine = shown?.choice.engine; const cloud = away && !there && engine && engine !== 'custom' ? engine : null; const cloudLevels = cloud ? cloudLevelsFor(cloud) : []; const cloudLevel = cloudLevels.includes(cloudChoice.level) ? cloudChoice.level : 'edits'; const environment = directory ? cloudChoice.environments[directory] ?? '' : '';
  const box = useRef<HTMLTextAreaElement>(null); const file = useRef<HTMLInputElement>(null);
  useEffect(() => { const field = box.current; if (!field) return; field.focus(); field.setSelectionRange(field.value.length, field.value.length); }, [project, kind]);
  const { body, files } = splitFiles(text); const setFiles = (change: (files: string[]) => string[]) => useNewChannel.setState((state) => { const now = splitFiles(state.text); return { text: joinFiles(now.body, change(now.files)) }; });
  /** What a session in the cloud cannot be given from here. */
  const carried = files.length + images.length > 0;
  /** Any file: a picture as a picture, another by where it is here (startChannelOn sends it on when another computer runs the channel). */
  const attach = async (chosen: Blob[]) => {
    setImageError(''); const taken = await takeFiles(chosen, async (item) => { const path = pathHere(item); if (!path) throw new Error('Save that file on this computer first, then attach it.'); chosenFiles.set(path, item); return path; });
    useNewChannel.setState((state) => ({ images: [...state.images, ...taken.images].slice(0, 10) })); if (taken.files.length) setFiles((current) => [...new Set([...current, ...taken.files])].slice(0, MAX_FILES)); setImageError(taken.problem);
  };
  const onPaste = (event: ClipboardEvent) => { const pasted = [...event.clipboardData.files]; if (pasted.length) { event.preventDefault(); void attach(pasted); } };
  const onDrop = (event: DragEvent) => { const dropped = [...event.dataTransfer.files]; if (dropped.length) { event.preventDefault(); useSidebar.setState({ kind: 'chat' }); void attach(dropped); } };
  const ready = Boolean((there ? there.connected : directory) && shown && !step && !confirming && (text.trim() || images.length) && (!cloud || (body.trim() && !carried && (cloud !== 'codex' || environment.trim()))));
  const start = () => { if (!ready || !shown) return; if (there) { void startChannelOn(there, shown.choice.engine as (typeof BUILT_IN_ENGINES)[number], at?.directory, apart); return; } if (shown !== picked) choose({ agentId: undefined, profileId: undefined, ...shown.choice }); if (cloud) void startInCloud(directory!); else void startNewChannel(directory!, agentName); };
  const onKey = (event: KeyboardEvent) => { if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return; event.preventDefault(); start(); };
  const pickProject = async (value: string) => {
    if (value) { useSidebar.setState({ project: value }); return; }
    if (!window.codingHub) { useWorkspaceStore.getState().setView('projects'); return; }
    const folder = await window.codingHub.pickDirectory(); if (!folder) return;
    if (rootDirectory) await addProject(folder); else openProject(folder); useSidebar.setState({ project: folder });
  };
  const level = (event: ChangeEvent<HTMLSelectElement>) => { const next = event.target.value as PermissionLevel; if (next === 'full') setConfirming(true); else choose({ level: next }); };
  const problem = error || imageError;
  /** Where it opens: the same choices for every kind. */
  const where = <>
      {(there || linked.some((computer) => computer.connected)) && <label className="tr-pick" title="The computer it runs on"><Monitor size={14} aria-hidden="true" /><select aria-label="Computer" value={there?.id ?? ''} disabled={Boolean(step)} onChange={(event) => { useSidebar.setState({ elsewhere: event.target.value || null }); useNewChannel.setState({ error: '' }); }}>
        <option value="">This computer</option>{linked.map((computer) => <option key={computer.id} value={computer.id} disabled={!computer.connected}>{computer.connected ? computer.name : `${computer.name} (not connected)`}</option>)}</select></label>}
      {there ? <label className="tr-pick" title={at?.directory}><Folder size={14} aria-hidden="true" /><select aria-label="Project" value={at?.directory ?? ''} disabled={Boolean(step) || !folders.length} onChange={(event) => useLinkedStore.setState((state) => ({ folder: { ...state.folder, [there.id]: event.target.value } }))}>
        {!at && <option value="" disabled hidden>Its open project</option>}{folders.map((item) => <option key={item.directory} value={item.directory}>{item.name}</option>)}</select></label>
      : <label className="tr-pick" title={directory ?? undefined}><Folder size={14} aria-hidden="true" /><select aria-label="Project" value={card?.directory ?? directory ?? ''} disabled={Boolean(step)} onChange={(event) => void pickProject(event.target.value)}>
        {!directory && <option value="" disabled hidden>Choose a project</option>}
        {directory && !card && <option value={directory}>{folderName(directory)}</option>}
        {cards.map((item) => <option key={item.key} value={item.directory!}>{item.name}</option>)}
        <option value="">Other folder…</option></select></label>}</>;
  return <section className="tr-new" aria-labelledby="tr-new-title" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={onDrop}><div className="tr-new-in">
    <h1 id="tr-new-title">{KINDS.find((item) => item.kind === kind)!.title}</h1>
    <div className="tr-seg tr-new-kinds" role="group" aria-label="Kind of channel">{KINDS.map(({ kind: item, label, icon: Mark }) => <button key={item} type="button" aria-pressed={kind === item} disabled={Boolean(step)} onClick={() => useSidebar.setState({ kind: item })}><Mark size={16} aria-hidden="true" />{label}</button>)}</div>
    {kind === 'terminal' ? <TerminalWays directory={directory} there={there}>{where}</TerminalWays> : kind === 'table' ? <TableWays directory={directory} there={there}>{where}</TableWays> : <div className="tr-new-box">
      {images.length > 0 && <ul className="chat-attachments" aria-label="Attached images">{images.map((image, index) => <li key={index}><img src={`data:${image.mediaType};base64,${image.data}`} alt={`Attached image ${index + 1}`} /><button type="button" aria-label={`Remove image ${index + 1}`} onClick={() => useNewChannel.setState({ images: images.filter((_, at) => at !== index) })}><X size={11} /></button></li>)}</ul>}
      <FileChips files={files} onRemove={(path) => setFiles((current) => current.filter((item) => item !== path))} />
      <textarea ref={box} rows={3} aria-labelledby="tr-new-title" aria-describedby="tr-new-keys" placeholder="Describe the job, or paste an error" value={body} readOnly={Boolean(step)} onChange={(event) => useNewChannel.setState({ text: joinFiles(event.target.value, files), error: '' })} onKeyDown={onKey} onPaste={onPaste} />
      <div className="tr-new-foot"><div className="tr-new-picks">
        {where}
        <label className="tr-pick" title={shown?.label}><Icon className={`tr-state ${shown?.choice.engine ?? ''}`} size={14} aria-hidden="true" /><select aria-label="Agent and account" value={shown?.value ?? ''} disabled={Boolean(step) || !options.length} onChange={(event) => { const next = options.find((option) => option.value === event.target.value); if (next) choose({ agentId: undefined, profileId: undefined, ...next.choice }); }}>
          {!options.length && <option value="">No agent is on</option>}
          {groups.map((group) => <optgroup key={group} label={group}>{options.filter((option) => option.group === group).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</optgroup>)}</select></label>
        {cloud && cloud !== 'codex' && <CloudModel engine={cloud} profileId={shown?.choice.profileId} directory={directory} disabled={Boolean(step)} />}
        {cloud && cloudLevels.length > 0 && <label className="tr-pick" title={CLOUD_LEVEL_HELP[cloudLevel]}><ShieldCheck size={14} aria-hidden="true" /><select aria-label="What it may do" value={cloudLevel} disabled={Boolean(step)} onChange={(event) => chooseCloud({ level: event.target.value as CloudLevel })}>
          {cloudLevels.map((item) => <option key={item} value={item}>{CLOUD_LEVEL_LABEL[item]}</option>)}</select></label>}
        {cloud === 'codex' && <label className="tr-pick" title="The environment’s name or ID, from chatgpt.com/codex"><Server size={14} aria-hidden="true" /><input aria-label="Codex environment" placeholder="Environment name" maxLength={128} value={environment} disabled={Boolean(step) || !directory} onChange={(event) => { if (directory) chooseCloud({ environments: { ...cloudChoice.environments, [directory]: event.target.value } }); }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); start(); } }} /></label>}
        {!cloud && engine && engine !== 'custom' && <StartModel key={modelKey({ engine, profileId: shown?.choice.profileId }, there?.id)} engine={engine} profileId={shown?.choice.profileId} directory={there ? at?.directory ?? null : directory} there={there} disabled={Boolean(step)} />}
        {!cloud && <label className={`tr-pick ${choice.level}`} title={shown ? permissionHelp(shown.choice.engine, choice.level, true, agentName) : undefined}><ShieldCheck size={14} aria-hidden="true" /><select aria-label="What it may do" value={choice.level} disabled={Boolean(step)} onChange={level}>
          {levelsFor(shown?.choice.engine ?? 'claude').map((item) => <option key={item} value={item}>{PERMISSION_LABEL[item]}</option>)}</select></label>}
        {copies && <label className="tr-pick" title={cloud ? 'On the agent maker’s computers, not on this one' : choice.copy ? 'A separate copy of the project (a Git worktree), so it never touches the files another channel is changing' : 'The project’s own files'}>{cloud ? <Cloud size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}<select aria-label="Where it works" value={cloud ? 'cloud' : choice.copy ? 'copy' : 'here'} disabled={Boolean(step)} onChange={(event) => { const next = event.target.value; useNewChannel.setState({ cloud: next === 'cloud', error: '' }); if (next !== 'cloud') choose({ copy: next === 'copy' }); }}>
          <option value="here">Project folder</option><option value="copy">Its own copy</option>{!there && engine && engine !== 'custom' && <option value="cloud">In the cloud</option>}</select></label>}</div>
        <button type="button" className="icon-button" aria-label="Attach files" title={cloud ? 'Files and pictures cannot go to the cloud from here' : 'Attach files or images (or paste or drop them)'} disabled={Boolean(step || cloud)} onClick={() => file.current?.click()}><Paperclip size={16} /></button>
        <input ref={file} type="file" multiple hidden onChange={(event) => { void attach([...(event.target.files ?? [])]); event.target.value = ''; }} />
        <button type="button" className="button primary" disabled={!ready} onClick={start}>Start<ArrowUp size={16} aria-hidden="true" /></button>
      </div>
    </div>}
    {kind === 'chat' && confirming && shown && <FullAccessConfirm text={permissionHelp(shown.choice.engine, 'full', true, agentName)} onConfirm={() => { choose({ level: 'full' }); setConfirming(false); box.current?.focus(); }} onCancel={() => { setConfirming(false); box.current?.focus(); }} />}
    {problem && <p className="chat-notice error" role="alert">{problem}</p>}
    {step && <p className="tr-new-step" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{step}{settingUp && <button type="button" className="quiet-button small" onClick={skipSetup}>Skip setup</button>}</p>}
    {kind === 'chat' && cloud && carried && <p className="chat-notice error" role="alert">Files and pictures cannot go to the cloud from here. Take them out first.</p>}
    {kind === 'chat' && cloud && <><p className="cloud-note"><Info size={16} aria-hidden="true" /><span>{CLOUD_NOTE[cloud]}</span></p>{cloud !== 'gemini' && <CloudLink directory={directory} />}</>}
    {kind === 'chat' && there && !there.connected && !step && <p className="tr-new-step" role="status">{there.name} is not connected. Your message stays here; choose this computer, or wait for it.</p>}
    {kind === 'chat' && loaded && !options.length && <p className="tr-new-step">No agent is switched on. <button type="button" className="quiet-button small" onClick={() => useWorkspaceStore.getState().setView('settings')}>Open Settings</button></p>}
    {kind === 'chat' && <div className="tr-new-hint"><span id="tr-new-keys">Enter starts it. Shift+Enter adds a line.</span>{there && <span>Runs on {there.name}, in {apart ? 'its own copy of the project' : 'the project’s folder'}, on the account new channels there use.</span>}</div>}
    {!there && again.length > 0 && <section className="tr-new-again" aria-labelledby="tr-new-again"><h2 id="tr-new-again">Pick up again in {card?.name}</h2>{again.map((session) => <ChannelRow key={session.id} session={session} />)}</section>}
  </div></section>;
}
