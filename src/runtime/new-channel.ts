import { create } from 'zustand';
import type { ChatImage } from '../../shared/chat';
import { setupNote, type ManagedWorktree } from '../../shared/project-tools';
import { MAX_CHANNELS } from '../../shared/schemas';
import { isAgentConfig, type PermissionLevel, type SeatEngine, type Session } from '../../shared/types';
import { refreshWorktrees } from '../state/projects';
import { addIn, isRoot, openChannel, showNew, stageNow, titleOf, useSidebar } from '../state/sidebar';
import { arrangeTiles, createSession, useWorkspaceStore } from '../state/workspace-store';
import { makeRoom } from './finish-channel';
import { levelsFor } from './permissions';
import { sendToChannel } from './send-to-channel';
import { installWorktree, setUpWorktree, stopWorktreeSetup } from './task-worktree';
import { removeChannel, startSession } from './use-native-host';

/** Who a new channel is for and what it may do: kept from the last one, on this computer. */
export interface NewChannelChoice { engine: SeatEngine; /** The custom agent's id. */ agentId?: string; /** The account's profile; none is the agent's own sign-in. */ profileId?: string; level: PermissionLevel; /** In a copy of the project of its own (a worktree), not the project's folder. */ copy: boolean }
const KEY = 'trace-new-channel'; const ENGINES: SeatEngine[] = ['claude', 'codex', 'gemini', 'custom']; const LEVELS: PermissionLevel[] = ['ask', 'edits', 'auto', 'full'];
export const DEFAULT_CHOICE: NewChannelChoice = { engine: 'claude', level: 'edits', copy: false };
/** The last choice as saved. Full access is not taken from it: that is chosen, and confirmed, each time. */
export function readChoice(saved: string | null): NewChannelChoice {
  try {
    const value = JSON.parse(saved ?? 'null') as Partial<NewChannelChoice> | null; if (!value || !ENGINES.includes(value.engine!)) return DEFAULT_CHOICE;
    const level = LEVELS.includes(value.level!) && value.level !== 'full' && levelsFor(value.engine!).includes(value.level!) ? value.level! : 'edits';
    return { engine: value.engine!, ...(typeof value.agentId === 'string' ? { agentId: value.agentId } : {}), ...(typeof value.profileId === 'string' ? { profileId: value.profileId } : {}), level, copy: value.copy === true };
  } catch { return DEFAULT_CHOICE; }
}
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

/** The message being written on the start screen, what it is for, and where a start stands: kept while the person looks elsewhere. */
export const useNewChannel = create<{ text: string; images: ChatImage[]; choice: NewChannelChoice; /** What is being done, while it starts. */ step: string; error: string; /** Its copy's setup, which can be skipped. */ settingUp: string | null; /** A copy made for a start that then failed: the next one uses it. */ tree: ManagedWorktree | null }>(() => ({ text: '', images: [], choice: readChoice(stored()), step: '', error: '', settingUp: null, tree: null }));
export function choose(patch: Partial<NewChannelChoice>) {
  const choice = { ...useNewChannel.getState().choice, ...patch }; if (!levelsFor(choice.engine).includes(choice.level)) choice.level = 'edits';
  useNewChannel.setState({ choice }); try { localStorage.setItem(KEY, JSON.stringify(choice)); } catch { /* It lasts for this window. */ }
}
export const skipSetup = () => { const id = useNewChannel.getState().settingUp; if (id) stopWorktreeSetup(id); };

/** The channel a message starts: a chat named after its first line, on the account and at the level chosen. */
export function newChannelSession(choice: NewChannelChoice, text: string, directory: string, rootDirectory: string | null, agentName?: string): Session {
  const session = createSession(choice.engine, isRoot(directory, rootDirectory) ? { mode: 'workspace' } : { mode: 'independent', cwd: directory }, choice.engine === 'custom' && choice.agentId ? { id: choice.agentId, name: agentName ?? 'Agent' } : undefined);
  if (isAgentConfig(session.config)) session.config = { ...session.config, chat: true, permissions: choice.level, ...(choice.profileId ? { accountProfileId: choice.profileId } : {}) };
  const title = titleOf(text); if (title) session.title = title;
  return session;
}
const statusOf = (id: string) => useWorkspaceStore.getState().sessions.find((session) => session.id === id);

/** A copy of the project (a worktree) for one channel, its rules applied and its dependencies installed; what the agent is told of a setup that failed. */
async function ownCopy(directory: string): Promise<{ tree: ManagedWorktree; note: string }> {
  const say = (step: string) => useNewChannel.setState({ step }); const kept = useNewChannel.getState().tree;
  let tree = kept && isRoot(kept.repository, directory) ? kept : null;
  if (!tree) {
    say('Making a copy of the project…'); const made = await window.codingHub!.projectTools({ action: 'worktree-create', directory });
    if (!made.ok) throw new Error(`The copy could not be made: ${made.error.message}`);
    tree = made.value as ManagedWorktree; useNewChannel.setState({ tree });
  }
  await setUpWorktree(tree.directory);
  say('Installing what the copy needs…'); useNewChannel.setState({ settingUp: tree.id });
  try { const setup = await installWorktree(tree.id); return { tree, note: setupNote(setup) }; } finally { useNewChannel.setState({ settingUp: null }); }
}

/**
 * Starts a channel from the start screen's message: in `directory` or its own copy, on the account and level chosen, and
 * the message is its first. The message stays in the box until the agent runs, so one that cannot start loses nothing;
 * why is under the box. Whether it started.
 */
export async function startNewChannel(directory: string, agentName?: string): Promise<boolean> {
  const { text, images, choice, step } = useNewChannel.getState(); if (step || (!text.trim() && !images.length)) return false;
  const fail = (error: string) => { useNewChannel.setState({ step: '', error }); return false; };
  if (!window.codingHub) return fail('Starting an agent needs the desktop app.');
  useNewChannel.setState({ step: 'Starting…', error: '' });
  try {
    if (!(await makeRoom())) return fail(`All ${MAX_CHANNELS} places are taken. Close or finish a channel first.`);
    const copy = choice.copy ? await ownCopy(directory) : null; const folder = copy?.tree.directory ?? directory;
    useNewChannel.setState({ step: 'Starting…' });
    // The copy is known first, so the channel is listed under the project it came from, not as one of its own.
    if (copy) await refreshWorktrees();
    const state = useWorkspaceStore.getState(); if (state.sessions.length >= MAX_CHANNELS) return fail(`All ${MAX_CHANNELS} places are taken. Close or finish a channel first.`);
    const session = newChannelSession(choice, text, folder, state.rootDirectory, agentName); const sessions = [...state.sessions, session];
    useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, state.layoutMode) });
    await startSession(session.id); const started = statusOf(session.id);
    if (started?.status !== 'running') { removeChannel(session.id); return fail(started?.error ?? 'The agent could not be started.'); }
    // Written on meanwhile, the box keeps what was added: only the message as it was sent leaves it.
    const after = useNewChannel.getState(); useNewChannel.setState({ step: '', error: '', tree: null, ...(after.text === text ? { text: '' } : {}), ...(after.images === images ? { images: [] } : {}) });
    // Full access was for this one: the next is asked again.
    if (useNewChannel.getState().choice.level === 'full') choose({ level: 'edits' });
    // Shown only to someone still waiting on the start screen.
    if (useWorkspaceStore.getState().activeView === 'workspace' && stageNow().kind === 'new') { useSidebar.setState({ project: null }); openChannel(session.id); }
    await sendToChannel(started, copy?.note ? `${text.trim()}\n\n${copy.note}` : text.trim(), images);
    return true;
  } catch (error) { return fail(error instanceof Error ? error.message : 'The agent could not be started.'); }
}
/** A plain terminal in the project, started at once: there is nothing to set up first. */
export async function openTerminal(directory: string | null) {
  if (!(await makeRoom())) { useNewChannel.setState({ error: `All ${MAX_CHANNELS} places are taken. Close or finish a channel first.` }); return; }
  const id = addIn(directory, () => useWorkspaceStore.getState().addSession('shell')); if (id) void startSession(id); else showNew();
}
