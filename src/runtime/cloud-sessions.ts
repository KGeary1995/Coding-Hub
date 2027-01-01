import { useEffect } from 'react';
import { mayGoOn, sameMessage, type CloudEffort, type CloudLevel, type CloudRequest, type CloudSession, type CloudSessions } from '../../shared/cloud-sessions';
import type { ModelChange } from '../../shared/chat';
import { MAX_CHANNELS } from '../../shared/schemas';
import type { PermissionLevel } from '../../shared/types';
import { useAccountStore } from '../state/account-store';
import { chatDrafts } from '../state/chat-store';
import { cloudHome, useCloudChoice, useCloudStore, type CloudBusy } from '../state/cloud-store';
import { refreshWorktrees, useWorktrees } from '../state/projects';
import { openChannel, openCloud, useSidebar } from '../state/sidebar';
import { arrangeTiles, useWorkspaceStore } from '../state/workspace-store';
import { makeRoom } from './finish-channel';
import { newChannelSession, ownCopy, sent, useNewChannel, waiting } from './new-channel';
import { removeChannel, startSession } from './use-native-host';
import { workbenchAsk } from './workbench';

const session = (id: string) => useCloudStore.getState().sessions.find((item) => item.id === id);
/** Takes the host's list. A message sent from here is said until a read has brought it back. */
function take({ cloud }: CloudSessions) {
  useCloudStore.setState((state) => {
    const said: Record<string, string[]> = {};
    for (const own of cloud) { const texts = state.said[own.id]?.filter((text) => !own.items.slice(-60).some((item) => item.kind === 'user' && sameMessage(item.text, text))); if (texts?.length) said[own.id] = texts; }
    return { sessions: cloud, said, loaded: true };
  });
}
async function ask(request: CloudRequest): Promise<{ value: CloudSessions } | { code: string; error: string }> {
  const answer = await workbenchAsk<CloudSessions>(request); if (!answer.ok) return { code: answer.error.code, error: answer.error.message };
  take(answer.value); return { value: answer.value };
}
export const loadCloud = () => ask({ action: 'cloud-list' });
/** What is under way with each session: what the person asks for waits for a read, which Trace also starts by itself, and is never dropped. */
const underWay = new Map<string, Promise<unknown>>();
const reads = (busy: CloudBusy | undefined) => busy === 'reading' || busy === 'earlier';
/** When the last thing done with each session ended, and why its last read failed: a read by itself takes away only that from the screen. */
const endedAt = new Map<string, number>(); const readErrors = new Map<string, string>();
/** One thing done with a session: what is under way and why it failed are the store's, by session. Whether it worked. */
async function act(id: string, busy: CloudBusy, request: CloudRequest, quiet = false): Promise<CloudSessions | null> {
  const now = useCloudStore.getState().busy[id]; if (now && (!reads(now) || reads(busy))) return null;
  const before = underWay.get(id); const mine = watched?.id === id ? watched : null; clearTimeout(mine?.timer); if (mine && busy === 'reading' && !quiet) mine.failures = 0;
  useCloudStore.setState((state) => ({ busy: { ...state.busy, [id]: busy }, ...(quiet ? {} : { errors: { ...state.errors, [id]: '' } }) }));
  const work = (async () => { await before; return ask(request); })(); underWay.set(id, work.catch(() => undefined)); const answer = await work;
  // A read that something waits for has been replaced already: neither its end nor its error is shown then.
  if (useCloudStore.getState().busy[id] === busy) {
    const shown = useCloudStore.getState().errors[id] ?? ''; const kept = quiet && ('error' in answer ? answer.code === 'CLOUD_BUSY' : shown !== readErrors.get(id)); const error = kept ? shown : 'error' in answer ? answer.error : '';
    if (busy === 'reading' && !kept) { if (error) readErrors.set(id, error); else readErrors.delete(id); }
    if (busy === 'reading' && watched?.id === id) { if ('value' in answer) watched.failures = 0; else if (answer.code !== 'CLOUD_BUSY') watched.failures++; }
    useCloudStore.setState((state) => ({ busy: { ...state.busy, [id]: undefined }, errors: { ...state.errors, [id]: error } }));
  }
  endedAt.set(id, Date.now()); if (watched?.id === id) readNext(watched);
  return 'value' in answer ? answer.value : null;
}
const pending = (id: string) => { const now = session(id); return Boolean(now && (now.state === 'working' || now.asked || mayGoOn(now) !== null)); };

/**
 * When a session that is not on the screen is read by itself: after something was asked of it, at growing distances and
 * only until it has answered, since each read of a Claude Code session uses a little of the plan. In seconds.
 */
export const FOLLOW = [8, 45, 120, 300, 600];
const followed = new Map<string, ReturnType<typeof setTimeout>>();
const unfollow = (id: string) => { clearTimeout(followed.get(id)); followed.delete(id); };
export function follow(id: string, step = 0) {
  unfollow(id); if (watched?.id === id) { if (!step) { watched.failures = 0; readNext(watched); } return; } if (step >= FOLLOW.length) return;
  followed.set(id, setTimeout(() => { void checkCloud(id, true).then(() => { if (pending(id)) follow(id, step + 1); else followed.delete(id); }); }, FOLLOW[step] * 1000));
}

/** The session on the screen is read this long after the last thing done with it ended, while it works and the window can be seen: 240 times an hour at most. */
export const WATCH = 15_000;
/** Reads that failed in a row, after which only the person starts another: each uses some of the plan, and what is wrong is seldom over by itself. */
const GIVE_UP = 2;
/** The distance to the next read: a session that only may go on by itself (`mayGoOn`) is read less and less often. */
const distance = (id: string) => { const now = session(id); const ago = now && !now.asked ? mayGoOn(now) : null; return ago === null ? WATCH : Math.min(300_000, Math.max(45_000, ago / 4)); };
interface Watched { id: string; failures: number; shown: boolean; timer?: ReturnType<typeof setTimeout> }
let watched: Watched | null = null;
/** The next read of the session on the screen. What is under way with it calls this again at its end, so there are never two. */
function readNext(mine: Watched) {
  const { id } = mine; clearTimeout(mine.timer); if (!mine.shown || mine.failures >= GIVE_UP || !pending(id) || useCloudStore.getState().busy[id]) return;
  const last = endedAt.get(id) ?? (Date.parse(session(id)?.checkedAt ?? '') || 0);
  // Never longer than that, also when the clock was set back.
  mine.timer = setTimeout(() => { if (pending(id)) void checkCloud(id, true); }, Math.min(distance(id), Math.max(0, last + distance(id) - Date.now())));
}
/** Follows a session while its view is shown, in place of `follow`, which takes it over again when the view is left. */
export function watchCloud(id: string): () => void {
  unfollow(id); const mine: Watched = { id, failures: 0, shown: true }; watched = mine; readNext(mine);
  const unhear = window.codingHub?.onWindowShown?.((shown) => { mine.shown = shown; readNext(mine); });
  return () => {
    unhear?.(); clearTimeout(mine.timer); if (watched === mine) watched = null;
    // A read under way may well say that it is done.
    void Promise.resolve(underWay.get(id)).then(() => { if (watched?.id !== id && !followed.has(id) && mine.failures < GIVE_UP && pending(id)) follow(id, 1); });
  };
}
export const checkCloud = (id: string, quiet = false) => act(id, 'reading', { action: 'cloud-check', id }, quiet);
export const earlierCloud = (id: string) => act(id, 'earlier', { action: 'cloud-earlier', id });
export async function sendCloud(id: string, text: string): Promise<boolean> {
  if (!text.trim() || !await act(id, 'sending', { action: 'cloud-send', id, text: text.trim() })) return false;
  // Written on meanwhile, the box keeps what was added.
  useCloudStore.setState((state) => ({ said: { ...state.said, [id]: [...state.said[id] ?? [], text.trim()] }, drafts: state.drafts[id] === text ? { ...state.drafts, [id]: '' } : state.drafts })); follow(id); return true;
}
/** Another model or effort, which Claude takes as a message and answers. An effort of null is the model's own: nothing to ask for. */
export async function changeCloud(id: string, change: ModelChange) {
  const { model, effort } = change; if (!model && !effort) return;
  if (await act(id, 'changing', { action: 'cloud-model', id, ...(model ? { model } : {}), ...(effort ? { effort: effort as CloudEffort } : {}) })) follow(id);
}
export async function applyCloud(id: string) {
  const answer = await act(id, 'applying', { action: 'cloud-apply', id }); if (answer) useCloudStore.setState((state) => ({ notes: { ...state.notes, [id]: answer.said || 'The changes are in the project. Look them over under Changes.' } }));
}
export const openCloudSite = (id: string) => ask({ action: 'cloud-open', id });
export const seenCloud = (id: string) => { if (session(id)?.unread) void ask({ action: 'cloud-seen', id }); };
export const renameCloud = (id: string, title: string) => ask({ action: 'cloud-rename', id, title });
export async function removeCloud(id: string) { unfollow(id); underWay.delete(id); endedAt.delete(id); readErrors.delete(id); await ask({ action: 'cloud-remove', id }); if (useSidebar.getState().cloud === id) useSidebar.setState({ cloud: null }); }

/** The list, read once for the window; a session still at work when Trace was closed is looked at again. */
export function useCloudSessions() {
  useEffect(() => { if (!window.codingHub || useCloudStore.getState().loaded) return; void loadCloud().then((answer) => { if ('value' in answer) answer.value.cloud.filter((item) => item.state === 'working').slice(-3).forEach((item) => follow(item.id)); }); }, []);
}

const failed = (error: string) => { useNewChannel.setState({ step: '', error }); return false; };
/**
 * Starts the start screen's message in the cloud: a Claude Code session or a Codex task, listed under the project; for
 * Gemini, whose remote agents have no way in but their terminal, a terminal channel. The message stays in the box until it began.
 */
export async function startInCloud(directory: string): Promise<boolean> {
  const { text, images, choice, step } = useNewChannel.getState(); const { engine, profileId } = choice; if (step || !text.trim()) return false;
  if (engine === 'custom') return failed('Only Claude Code, Codex and Gemini work in the cloud.');
  if (!window.codingHub) return failed('Starting an agent needs the desktop app.');
  const cloud = useCloudChoice.getState(); const task = text.trim(); const place = { directory, ...(profileId ? { profileId } : {}) }; useNewChannel.setState({ step: 'Starting in the cloud…', error: '' });
  try {
    if (engine === 'gemini') return await startGemini(directory, task, cloud.level);
    const environment = cloud.environments[directory]?.trim(); if (engine === 'codex' && !environment) return failed('Say which Codex environment it runs in: its name or ID, from chatgpt.com/codex.');
    const { model, effort } = cloud.models.claude ?? {};
    const answer = await ask(engine === 'claude' ? { action: 'cloud-start', engine, task, level: cloud.level, ...(model ? { model } : {}), ...(effort ? { effort: effort as CloudEffort } : {}), ...place } : { action: 'cloud-start-codex', task, environment, ...place });
    if ('error' in answer) return failed(answer.error);
    const shown = waiting(); sent(text, images); const id = answer.value.id!; follow(id); if (shown) openCloud(id); return true;
  } catch (error) { return failed(error instanceof Error ? error.message : 'The session could not be started.'); }
}
async function startGemini(directory: string, task: string, level: CloudLevel): Promise<boolean> {
  if (!makeRoom()) return failed(`All ${MAX_CHANNELS} places are taken. Close or finish a channel first.`);
  const { text, images, choice } = useNewChannel.getState(); const state = useWorkspaceStore.getState(); const { model } = useCloudChoice.getState().models.gemini ?? {};
  const made = newChannelSession({ ...choice, models: undefined, level: 'ask' }, task, directory, state.rootDirectory); if (made.config.engine === 'gemini') made.config = { ...made.config, chat: undefined, ...(model ? { model } : {}) };
  const sessions = [...state.sessions, made]; useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, state.layoutMode) });
  await startSession(made.id, { cloud: { engine: 'gemini', ...(model ? { model } : {}), level: level === 'plan' ? 'plan' : 'edits', prompt: task } });
  const started = useWorkspaceStore.getState().sessions.find((item) => item.id === made.id);
  if (started?.status !== 'running') { removeChannel(made.id); return failed(started?.error ?? 'Gemini could not be started.'); }
  const shown = waiting(); sent(text, images); if (shown) { useSidebar.setState({ project: null }); openChannel(made.id); } return true;
}
/** Lists a session started somewhere else, by its link, and reads it. */
export async function addCloud(link: string, directory: string): Promise<boolean> {
  const { profileId, engine } = useNewChannel.getState().choice; const answer = await ask({ action: 'cloud-add', link, directory, ...(profileId && (engine === 'claude' || engine === 'codex') ? { profiles: { [engine]: profileId } } : {}) });
  if ('error' in answer) { useNewChannel.setState({ error: answer.error }); return false; }
  useNewChannel.setState({ error: '' }); openCloud(answer.value.id!); return true;
}

const LEVEL: Record<CloudLevel, PermissionLevel> = { plan: 'ask', edits: 'edits', auto: 'auto' };
/**
 * A Claude Code session goes on here in a chat of its own, in its own copy of the project: Claude Code puts the session's
 * branch there. It is a copy: the one in the cloud stays as it is, and nothing goes back to it. The conversation so far is
 * known to Claude but not shown again, so the page it came from keeps it.
 */
export async function continueHere(from: CloudSession): Promise<boolean> {
  const { id } = from; const say = (error: string) => { useCloudStore.setState((state) => ({ errors: { ...state.errors, [id]: error } })); useNewChannel.setState({ step: '', settingUp: null }); return false; };
  if (useNewChannel.getState().step) return say('Another channel is being started. Try again in a moment.');
  if (from.profileId && useAccountStore.getState().loaded && !useAccountStore.getState().profiles.some((profile) => profile.id === from.profileId)) return say('The account it was started with is no longer in Trace.');
  say(''); useNewChannel.setState({ step: 'Starting…', error: '' });
  try {
    if (!makeRoom()) return say(`All ${MAX_CHANNELS} places are taken. Close or finish a channel first.`);
    // Without the shared rules: Claude Code refuses a folder with changes. The host applies them as soon as it has begun.
    const { tree, note } = await ownCopy(cloudHome(from.directory, useWorktrees.getState().list), false); await refreshWorktrees(); useNewChannel.setState({ step: 'Bringing the conversation here…' });
    if (!makeRoom()) return say(`All ${MAX_CHANNELS} places are taken. Close or finish a channel first.`);
    const state = useWorkspaceStore.getState(); const made = newChannelSession({ engine: 'claude', ...(from.profileId ? { profileId: from.profileId } : {}), level: LEVEL[from.level ?? 'edits'], copy: true }, from.title, tree.directory, state.rootDirectory);
    if (made.config.engine === 'claude') made.config = { ...made.config, ...(from.model ? { model: from.model } : {}), ...(from.effort ? { effort: from.effort } : {}) };
    // What did not install is told in the person's own first message, which they see before it goes.
    if (note) chatDrafts.set(made.id, { text: note, images: [] });
    const sessions = [...state.sessions, made]; useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, state.layoutMode) });
    await startSession(made.id, { teleport: from.remote }); const started = useWorkspaceStore.getState().sessions.find((item) => item.id === made.id);
    if (started?.status !== 'running') { removeChannel(made.id); return say(started?.error ?? 'Claude Code could not be started.'); }
    useCloudStore.setState((now) => ({ here: [...now.here, made.id] })); useNewChannel.setState({ step: '', bare: null }); openChannel(made.id); return true;
  } catch (error) { return say(error instanceof Error ? error.message : 'It could not be continued here.'); }
}
