import { create } from 'zustand';
import type { ChatImage, ModelChange } from '../../shared/chat';
import { withModel } from '../../shared/model-name';
import { fileName, joinFiles, joinMessages, splitFiles } from '../../shared/attached-files';
import { sendFile } from './attach-files';
import { setupNote, type ManagedWorktree } from '../../shared/project-tools';
import type { RemoteCopy } from '../../shared/remote';
import { MAX_CHANNELS } from '../../shared/schemas';
import { sameFolder, saysNothing } from '../../shared/channel-name';
import { isAgentConfig, type PermissionLevel, type SeatEngine, type Session } from '../../shared/types';
import { showLinkedChannel, useLinkedStore } from '../state/linked-store';
import { refreshWorktrees } from '../state/projects';
import { addIn, isRoot, openChannel, showNew, stageNow, titleOf, useSidebar } from '../state/sidebar';
import { arrangeTiles, createSession, useWorkspaceStore } from '../state/workspace-store';
import { makeRoom } from './finish-channel';
import { levelsFor } from './permissions';
import { channelWhere } from './remote-table';
import { sendToChannel } from './send-to-channel';
import { installWorktree, setUpWorktree, stopWorktreeSetup } from './task-worktree';
import { removeChannel, startSession } from './use-native-host';
import { workbench } from './workbench';

/** Who a new channel is for and what it may do: kept from the last one, on this computer. */
export interface NewChannelChoice { engine: SeatEngine; /** The custom agent's id. */ agentId?: string; /** The account's profile; none is the agent's own sign-in. */ profileId?: string; level: PermissionLevel; /** In a copy of the project of its own (a worktree), not the project's folder. */ copy: boolean;
  /** The model and effort chosen for each agent and account (modelKey), kept as the rest is; none is the agent's own default. */ models?: Record<string, StartModel> }
export interface StartModel { model?: string; effort?: string }
export const optionKey = (choice: Pick<NewChannelChoice, 'engine' | 'agentId' | 'profileId'>) => [choice.engine, choice.agentId ?? '', choice.profileId ?? ''].join('|');
/** An agent on an account, on this computer or another: each lists models of its own. */
export const modelKey = (choice: Pick<NewChannelChoice, 'engine' | 'agentId' | 'profileId'>, computer = '') => `${computer}|${optionKey(choice)}`;
/** What a chat for this choice starts with. Another computer's agent goes by the engine alone there, on the account a new channel takes. */
export const startModel = (choice: NewChannelChoice): StartModel => choice.models?.[modelKey(choice)] ?? {};
/** A choice of model or effort for the next chats; an empty model is the agent's default again. */
export function chooseModel(key: string, change: ModelChange) {
  const { models } = useNewChannel.getState().choice; const now = models?.[key];
  const model = change.model !== undefined ? change.model : now?.model; const effort = change.effort !== undefined ? change.effort : now?.effort;
  const { [key]: _was, ...rest } = models ?? {}; choose({ models: { ...rest, ...(model || effort ? { [key]: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } } : {}) } });
}
const KEY = 'trace-new-channel'; const ENGINES: SeatEngine[] = ['claude', 'codex', 'gemini', 'custom']; const LEVELS: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];
export const DEFAULT_CHOICE: NewChannelChoice = { engine: 'claude', level: 'edits', copy: false };
const readModels = (saved: unknown): Pick<NewChannelChoice, 'models'> => {
  if (!saved || typeof saved !== 'object') return {}; const text = (item: unknown) => typeof item === 'string' && item ? item : undefined;
  const models = Object.fromEntries(Object.entries(saved as Record<string, Partial<StartModel> | null>).flatMap(([key, item]) => { const model = text(item?.model); const effort = text(item?.effort); return model || effort ? [[key, { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }]] : []; }));
  return Object.keys(models).length ? { models } : {};
};
/** The last choice as saved. Full access is not taken from it: that is chosen, and confirmed, each time. */
export function readChoice(saved: string | null): NewChannelChoice {
  try {
    const value = JSON.parse(saved ?? 'null') as Partial<NewChannelChoice> | null; if (!value || !ENGINES.includes(value.engine!)) return DEFAULT_CHOICE;
    const level = LEVELS.includes(value.level!) && value.level !== 'full' && levelsFor(value.engine!).includes(value.level!) ? value.level! : 'edits';
    return { engine: value.engine!, ...(typeof value.agentId === 'string' ? { agentId: value.agentId } : {}), ...(typeof value.profileId === 'string' ? { profileId: value.profileId } : {}), level, copy: value.copy === true, ...readModels(value.models) };
  } catch { return DEFAULT_CHOICE; }
}
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

/** The files chosen on the start screen, by path: another computer needs what is in them. */
export const chosenFiles = new Map<string, Blob>();
/** The message being written on the start screen, what it is for, and where a start stands: kept while the person looks elsewhere. */
export const useNewChannel = create<{ text: string; images: ChatImage[]; choice: NewChannelChoice; /** What is being done, while it starts. */ step: string; error: string; /** Its copy's setup, which can be skipped. */ settingUp: string | null; /** A copy made for a start that then failed: the next one uses it. */ tree: ManagedWorktree | null; /** The same for a session from the cloud that goes on here, apart: Claude Code refuses a copy with the shared rules in it. */ bare: ManagedWorktree | null; /** It is to work in the cloud (cloud-sessions.ts): chosen each time, like Full access. */ cloud: boolean }>(() => ({ text: '', images: [], choice: readChoice(stored()), step: '', error: '', settingUp: null, tree: null, bare: null, cloud: false }));
export function choose(patch: Partial<NewChannelChoice>) {
  const choice = { ...useNewChannel.getState().choice, ...patch }; if (!levelsFor(choice.engine).includes(choice.level)) choice.level = 'edits';
  useNewChannel.setState({ choice }); try { localStorage.setItem(KEY, JSON.stringify(choice)); } catch { /* It lasts for this window. */ }
}
export const skipSetup = () => { const id = useNewChannel.getState().settingUp; if (id) stopWorktreeSetup(id); };

/** The channel a message starts: a chat named after its first line, on the account, at the level and with the model and effort chosen. */
export function newChannelSession(choice: NewChannelChoice, text: string, directory: string, rootDirectory: string | null, agentName?: string): Session {
  const session = createSession(choice.engine, isRoot(directory, rootDirectory) ? { mode: 'workspace' } : { mode: 'independent', cwd: directory }, choice.engine === 'custom' && choice.agentId ? { id: choice.agentId, name: agentName ?? 'Agent' } : undefined);
  if (isAgentConfig(session.config)) session.config = { ...session.config, chat: true, permissions: choice.level, ...(choice.profileId ? { accountProfileId: choice.profileId } : {}) };
  if (isAgentConfig(session.config)) session.config = withModel(session.config, startModel(choice));
  const title = titleOf(text); if (title && !saysNothing(text)) session.title = title;
  return session;
}
const statusOf = (id: string) => useWorkspaceStore.getState().sessions.find((session) => session.id === id);

/** A copy of the project (a worktree) for one channel, its rules applied and its dependencies installed; what the agent is told of a setup that failed. `rules`: not for a chat that goes on from the cloud (cloud-sessions.ts). */
export async function ownCopy(directory: string, rules = true): Promise<{ tree: ManagedWorktree; note: string }> {
  const say = (step: string) => useNewChannel.setState({ step }); const slot = rules ? 'tree' : 'bare'; const kept = useNewChannel.getState()[slot];
  let tree = kept && isRoot(kept.repository, directory) ? kept : null;
  if (!tree) {
    say('Making a copy of the project…'); const made = await window.codingHub!.projectTools({ action: 'worktree-create', directory });
    if (!made.ok) throw new Error(`The copy could not be made: ${made.error.message}`);
    tree = made.value as ManagedWorktree; useNewChannel.setState({ [slot]: tree });
  }
  if (rules) await setUpWorktree(tree.directory);
  say('Installing what the copy needs…'); useNewChannel.setState({ settingUp: tree.id });
  try { const setup = await installWorktree(tree.id); return { tree, note: setupNote(setup) }; } finally { useNewChannel.setState({ settingUp: null }); }
}

const failed = (error: string) => { useNewChannel.setState({ step: '', error }); return false; };
/** The message left the box. Written on meanwhile, the box keeps what was added: only the message as it was sent leaves it. Full access was for this one: the next is asked again. */
export function sent(text: string, images: ChatImage[]) {
  chosenFiles.clear(); const after = useNewChannel.getState(); useNewChannel.setState({ step: '', error: '', tree: null, cloud: false, ...(after.text === text ? { text: '' } : {}), ...(after.images === images ? { images: [] } : {}) });
  if (useNewChannel.getState().choice.level === 'full') choose({ level: 'edits' });
}
/** Whether the person still waits on the start screen: only then is the new channel shown to them. */
export const waiting = () => useWorkspaceStore.getState().activeView === 'workspace' && stageNow().kind === 'new';

/**
 * Starts a channel from the start screen's message: in `directory` or its own copy, on the account and level chosen, and
 * the message is its first. The message stays in the box until the agent runs, so one that cannot start loses nothing;
 * why is under the box. Whether it started.
 */
export async function startNewChannel(directory: string, agentName?: string): Promise<boolean> {
  const { text, images, choice, step } = useNewChannel.getState(); if (step || (!text.trim() && !images.length)) return false;
  const fail = failed;
  if (!window.codingHub) return fail('Starting an agent needs the desktop app.');
  useNewChannel.setState({ step: 'Starting…', error: '' });
  try {
    if (!makeRoom()) return fail(`All ${MAX_CHANNELS} places are taken. Close or finish a channel first.`);
    const copy = choice.copy ? await ownCopy(directory) : null; const folder = copy?.tree.directory ?? directory;
    useNewChannel.setState({ step: 'Starting…' });
    // The copy is known first, so the channel is listed under the project it came from, not as one of its own.
    if (copy) await refreshWorktrees();
    if (!makeRoom()) return fail(`All ${MAX_CHANNELS} places are taken. Close or finish a channel first.`);
    const state = useWorkspaceStore.getState();
    const session = newChannelSession(choice, text, folder, state.rootDirectory, agentName); const sessions = [...state.sessions, session];
    useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, state.layoutMode) });
    await startSession(session.id); const started = statusOf(session.id);
    if (started?.status !== 'running') { removeChannel(session.id); return fail(started?.error ?? 'The agent could not be started.'); }
    sent(text, images);
    if (waiting()) { useSidebar.setState({ project: null }); openChannel(session.id); }
    await sendToChannel(started, copy?.note ? joinMessages(text.trim(), copy.note) : text.trim(), images);
    return true;
  } catch (error) { return fail(error instanceof Error ? error.message : 'The agent could not be started.'); }
}
/**
 * The request for a copy on another computer, kept until a channel is made in it: that computer answers it with the same
 * copy, so Start pressed again makes no second one. It is kept again once that channel is known to be closed there: one
 * whose answer was lost may be running, and two channels never share a copy.
 */
let askedCopy: { key: string; request: string } | null = null;
function copyRequest(key: string) { if (askedCopy?.key !== key) askedCopy = { key, request: crypto.randomUUID() }; return askedCopy.request; }
/**
 * The same on another of the person's computers: a chat added there in one of its projects, or in a copy of it made there
 * (`own`), named, at the level and with the model chosen before it starts, then sent the message. It runs on the account a new channel
 * there would take: that computer does not offer its accounts to others. One that could not start is closed again there.
 */
export async function startChannelOn(computer: { id: string; name: string }, engine: 'claude' | 'codex' | 'gemini', project?: string, own = false): Promise<boolean> {
  const { text, images, choice, step } = useNewChannel.getState(); if (step || (!text.trim() && !images.length)) return false;
  const { id, name } = computer; const list = () => useLinkedStore.getState().computers.find((item) => item.id === id)?.channels ?? [];
  const level = levelsFor(engine).includes(choice.level) ? choice.level : 'edits'; const title = saysNothing(text) ? '' : titleOf(text); let added = ''; let taken: typeof askedCopy = null;
  useNewChannel.setState({ step: own ? `Making a copy of the project on ${name}…` : `Starting on ${name}…`, error: '' });
  try {
    const ask = () => workbench<RemoteCopy>({ action: 'linked-copy', id, request: copyRequest(`${id}|${project ?? ''}`), ...(project ? { directory: project } : {}) }); const used = (made: RemoteCopy) => list().some((channel) => channel.directory && sameFolder(channel.directory, made.directory));
    let copy = own ? await ask() : null; if (copy && used(copy)) { askedCopy = null; copy = await ask(); }
    const directory = copy?.directory ?? project; useNewChannel.setState({ step: `Starting on ${name}…` });
    const before = new Set(list().map((channel) => channel.sessionId));
    await workbench({ action: 'linked-add', id, engine, chat: true, ...(directory ? { directory } : {}) });
    const made = await channelWhere(() => list().find((channel) => !before.has(channel.sessionId) && channel.engine === engine && channel.chat && !channel.running && (!directory || !channel.directory || sameFolder(channel.directory, directory))), 15_000);
    if (!made) { if (copy) askedCopy = null; return failed(`${name} did not show the new channel in time, so it was not started. Look for it on its page.`); }
    const sessionId = added = made.sessionId; if (copy) { taken = askedCopy; askedCopy = null; }
    await workbench({ action: 'linked-change', id, change: { sessionId, permissions: level, ...choice.models?.[modelKey({ engine }, id)], ...(level === 'full' ? { confirmFull: true as const } : {}), ...(title ? { title } : {}) } });
    await workbench({ action: 'linked-control', id, sessionId, control: 'start' }); added = '';
    const run = await channelWhere(() => list().find((channel) => channel.sessionId === sessionId && channel.running && channel.runId), 60_000);
    if (!run?.runId) return failed(`${name} did not say in time that the channel runs. Look at it on its page: your message was not sent.`);
    const { body, files } = splitFiles(text.trim()); const paths: string[] = [];
    try {
      // The files are on this computer: each is sent there first, and the message names where it was kept.
      for (const path of files) { const file = chosenFiles.get(path); if (!file) throw new Error(`Attach ${fileName(path)} again: it is no longer at hand.`); paths.push(await sendFile(file, (name, data) => workbench<{ path?: string } | null>({ action: 'linked-chat', id, request: { action: 'attach', sessionId, runId: run.runId!, name, data } }))); }
      await workbench({ action: 'linked-chat', id, request: { action: 'send', sessionId, runId: run.runId, text: joinMessages(joinFiles(body, paths), copy?.note), images } });
    }
    catch (error) { return failed(`The channel is open on ${name}, but your message did not reach it. Send it from its page. ${(error as Error).message}`); }
    const shown = waiting(); sent(text, images); useSidebar.setState({ elsewhere: null });
    if (shown) showLinkedChannel(id, sessionId);
    return true;
  } catch (error) {
    // Best effort: a channel left there stopped does no harm, and why it could not start is what matters here.
    if (added) void workbench({ action: 'linked-control', id, sessionId: added, control: 'close' }).then(() => { askedCopy ??= taken; }).catch(() => {});
    return failed(error instanceof Error ? error.message : `The agent could not be started on ${name}.`);
  }
}
/** A plain terminal in the project, started at once: there is nothing to set up first. */
export async function openTerminal(directory: string | null) {
  if (!makeRoom()) { useNewChannel.setState({ error: `All ${MAX_CHANNELS} places are taken. Close or finish a channel first.` }); return; }
  const id = addIn(directory, () => useWorkspaceStore.getState().addSession('shell')); if (id) void startSession(id); else showNew();
}
