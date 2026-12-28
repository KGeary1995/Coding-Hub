import { create } from 'zustand';
import type { CloudEngine, CloudLevel, CloudSession } from '../../shared/cloud-sessions';
import type { ManagedWorktree } from '../../shared/project-tools';
import { within } from './projects';

/** What Trace is doing with a session now: one thing at a time each, as the host does. */
export type CloudBusy = 'reading' | 'earlier' | 'sending' | 'changing' | 'applying';
/** The cloud sessions the sidebar lists (docs/cloud-sessions.md). `said`: messages sent from here that no read has brought back yet; `drafts`: what is being written; `notes`: what Codex said of the changes it applied; `here`: the channels of this window that go on from one. */
export const useCloudStore = create<{ sessions: CloudSession[]; loaded: boolean; busy: Record<string, CloudBusy | undefined>; errors: Record<string, string>; said: Record<string, string[]>; drafts: Record<string, string>; notes: Record<string, string>; here: string[] }>(() => ({ sessions: [], loaded: false, busy: {}, errors: {}, said: {}, drafts: {}, notes: {}, here: [] }));

/** The project a session is listed under: one started from a copy (a worktree) is the project's the copy is of. */
export const cloudHome = (directory: string, worktrees: readonly ManagedWorktree[]) => worktrees.find((tree) => within(directory, tree.directory))?.repository ?? directory;

/** A row's word, or null when the time says more. */
export type CloudWord = 'working' | 'done' | 'failed' | null;
export const cloudWord = (session: Pick<CloudSession, 'state' | 'unread'>): CloudWord => session.state === 'working' ? 'working' : session.state === 'failed' ? 'failed' : session.unread ? 'done' : null;
/** When something was last said in it, as far as Trace has read. */
export const cloudWhen = (session: Pick<CloudSession, 'items' | 'createdAt'>) => session.items.at(-1)?.at ?? session.createdAt;

/** What a session in the cloud is started with, kept from the last one on this computer: apart from a channel's own choices, whose words mean other things here. */
export interface CloudChoice { level: CloudLevel; /** By agent; none is the account's own default. */ models: Partial<Record<'claude' | 'gemini', { model?: string; effort?: string }>>; /** Codex's environment, by project folder. */ environments: Record<string, string> }
const KEY = 'trace-cloud-choice'; const LEVELS: CloudLevel[] = ['plan', 'edits', 'auto'];
export const CLOUD_DEFAULT: CloudChoice = { level: 'edits', models: {}, environments: {} };
export function readCloudChoice(saved: string | null): CloudChoice {
  try {
    const value = JSON.parse(saved ?? 'null') as Partial<CloudChoice> | null; if (!value || typeof value !== 'object') return CLOUD_DEFAULT; const text = (item: unknown) => typeof item === 'string' && item ? item : undefined;
    const model = (engine: 'claude' | 'gemini') => { const own = value.models?.[engine]; const model = text(own?.model); const effort = text(own?.effort); return model || effort ? { [engine]: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } } : {}; };
    return { level: LEVELS.includes(value.level!) ? value.level! : 'edits', models: { ...model('claude'), ...model('gemini') }, environments: Object.fromEntries(Object.entries(value.environments ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) };
  } catch { return CLOUD_DEFAULT; }
}
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const useCloudChoice = create<CloudChoice>(() => readCloudChoice(stored()));
export function chooseCloud(patch: Partial<CloudChoice>) { useCloudChoice.setState(patch); const { level, models, environments } = useCloudChoice.getState(); try { localStorage.setItem(KEY, JSON.stringify({ level, models, environments })); } catch { /* It lasts for this window. */ } }

/** A session added by its link that was never read, or one read so long ago that opening it reads it again. */
export const cloudStale = (session: Pick<CloudSession, 'checkedAt'>, now = Date.now()) => !session.checkedAt || now - Date.parse(session.checkedAt) > 60_000;
export const cloudAgent: Record<CloudEngine, string> = { claude: 'Claude Code', codex: 'Codex' };
