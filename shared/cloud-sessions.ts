/**
 * Cloud sessions in the sidebar (docs/cloud-sessions.md): Claude Code sessions and Codex tasks that run on their maker's
 * computers, not here. Trace starts, reads and writes to them through each agent's own CLI. A Gemini remote agent has no
 * way in but its terminal, so it is a cloud terminal channel instead (shared/cloud-terminal.ts).
 */
export type CloudEngine = 'claude' | 'codex';
/** What a Claude Code session in the cloud may do. It has no Ask and no Full access there: with Allow edits it ran a command too, unasked (tried 2026-12-27). */
export type CloudLevel = 'plan' | 'edits' | 'auto';
export const CLOUD_LEVELS: CloudLevel[] = ['plan', 'edits', 'auto'];
export const CLOUD_LEVEL_LABEL: Record<CloudLevel, string> = { plan: 'Plan only', edits: 'Allow edits', auto: 'Auto' };
export const CLOUD_LEVEL_HELP: Record<CloudLevel, string> = {
  plan: 'It reads and plans, and changes nothing.', edits: 'It edits files and runs commands on its own computer in the cloud.', auto: 'It works on its own, and Claude Code checks risky actions first.' };
/** Gemini's remote agents take no Auto. */
export const cloudLevelsFor = (engine: string) => engine === 'claude' ? CLOUD_LEVELS : engine === 'gemini' ? CLOUD_LEVELS.filter((level) => level !== 'auto') : [];

export type CloudItem =
  | { kind: 'user' | 'assistant' | 'note'; text: string; at: string | null; failed?: true; /** The turn ended after it. */ last?: true; /** Word of something in the background that is done. */ told?: true; /** Its ID, as the result of the call that started it names it. */ task?: string; /** Claude Code did not say whether it is a message or a tool's result, and no call was open. */ unsure?: true }
  | { kind: 'tool'; name: string; input: string; output?: string; failed?: true; /** Its turn ended before it gave anything. */ ended?: true; /** Others were open when a result came, and Claude Code does not say whose it was: they may be swapped. */ together?: true; last?: true; at: string | null };
/** Said where only the start of something was given. */
export const CLOUD_REST = '… The rest is on claude.ai.';
/** Whether a message as it was read back is this one: Claude Code may give only its start, and may put a backslash in it. */
export function sameMessage(read: string, own: string): boolean {
  const plain = (text: string) => text.replace(/[\s\\]+/g, ''); const cut = read.endsWith(CLOUD_REST); const start = plain(cut ? read.slice(0, -CLOUD_REST.length).replace(/(?:…|\.{3})\s*$/, '') : read);
  return cut ? start !== '' && plain(own).startsWith(start) : start === plain(own);
}
/** What a call says of itself, or is answered, when it goes on in the background (Claude Code 2.1.358). */
const BACKGROUND = /"run_in_background":\s*true/; const IN_BACKGROUND = /^(?:Command running in background|Async agent launched)/;
/** The ID that result names it by, as its notice will (a recorded agent's is the same in both: chat/fixtures/claude/background.json). */
const ITS_ID = /^(?:Command running in background with ID: |Async agent launched[^]*?\bagentId: )([\w-]{1,100})/;
const started = (item: CloudItem): { id?: string } | null => item.kind !== 'tool' || !(BACKGROUND.test(item.input) || IN_BACKGROUND.test(item.output ?? '')) ? null : { id: ITS_ID.exec(item.output ?? '')?.[1] };
/** How long after its last word a session may still go on by itself. */
const MAY_GO_ON = 3_600_000;
/**
 * How long ago the last word came of a Claude Code session whose turn ended while something it started may still run in the
 * background: once that is done, Claude goes on by itself. What was started since the person's last message counts. One with an
 * ID is done once a notice names it. Of those without, each notice that names none known, or else each turn that came by itself
 * and not with a known one's notice, counts as one done. After an hour without a word none is waited for. Null: it waits for nothing.
 */
export function mayGoOn(session: Pick<CloudSession, 'engine' | 'state' | 'items'>, now = Date.now()): number | null {
  if (session.engine !== 'claude' || session.state !== 'done') return null;
  const since = session.items.slice(session.items.map((item) => item.kind).lastIndexOf('user') + 1); const last = Date.parse(session.items.map((item) => item.at).filter(Boolean).at(-1) ?? '');
  const known = new Set(session.items.map((item) => started(item)?.id).filter(Boolean)); const heard = new Set<string>(); let loose = 0; let bare = 0; let turns = 0; let first = true; let brought = false;
  for (const item of since) {
    if (item.kind === 'note' && item.told) { if (item.task && known.has(item.task)) { heard.add(item.task); brought = true; } else { loose++; if (!item.task) bare++; } }
    if (item.last) { if (!first && !brought) turns++; first = false; brought = false; }
  }
  const begun = since.map(started).filter((one) => one !== null); const unnamed = begun.filter((one) => !one.id).length; const named = begun.filter((one) => one.id && !heard.has(one.id)).length;
  // A notice without an ID (a file of 1.130.0 has such) may be of one that has: it counts for those once the others are done.
  if (named <= Math.max(0, bare - unnamed) && unnamed <= Math.max(turns, loose)) return null;
  const ago = Math.max(0, now - last); return ago < MAY_GO_ON ? ago : null;
}
/** `unknown`: it has not been read yet. */
export type CloudState = 'unknown' | 'working' | 'done' | 'failed';
export interface CloudSession {
  id: string; engine: CloudEngine;
  /** Its ID and address with Claude or OpenAI. */ remote: string; url: string;
  directory: string; profileId?: string; title: string; createdAt: string;
  state: CloudState; /** When Trace last read it. */ checkedAt: string | null; /** A reply came that the person has not opened. */ unread: boolean; /** Claude: a reply was read before its turn ended, so its end still makes it unread. */ replied?: true;
  items: CloudItem[]; /** Claude: the task Trace started it with, while the messages before the first page are not all read. */ task?: CloudItem;
  /** Claude: the first and last event read, and whether there are earlier ones. */ first?: string; last?: string; earlier?: boolean;
  /** Claude: what it runs on as Trace set it (none: the account's own default), and a change it has not confirmed yet. */
  model?: string; effort?: string; asked?: { model?: string; effort?: string }; /** Its commands read without their answers yet. */ waiting?: string[]; /** What it was started with. */ level?: CloudLevel;
  /** Codex: where it runs, and what it changed. */ environment?: string; diff?: string; diffCut?: boolean;
}

export type CloudEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** What the window may ask (checked by cloud-requests.ts). */
export type CloudRequest = { action: 'cloud-list' }
  | { action: 'cloud-start'; engine: 'claude'; task: string; model?: string; effort?: CloudEffort; level: CloudLevel; directory: string; profileId?: string }
  | { action: 'cloud-start-codex'; task: string; environment: string; directory: string; profileId?: string }
  | { action: 'cloud-add'; link: string; directory: string; profileId?: string; profiles?: { claude?: string; codex?: string } }
  | { action: 'cloud-check' | 'cloud-earlier' | 'cloud-apply' | 'cloud-seen' | 'cloud-open' | 'cloud-remove'; id: string }
  | { action: 'cloud-send'; id: string; text: string } | { action: 'cloud-model'; id: string; model?: string; effort?: CloudEffort } | { action: 'cloud-rename'; id: string; title: string };
/** Every request answers with the whole list, so the window never holds a half of it. */
export interface CloudSessions { cloud: CloudSession[]; /** The session the request made or found. */ id?: string; /** What the CLI said of it (what Codex applied). */ said?: string }

export const CLAUDE_ID = /^session_[A-Za-z0-9]{8,80}$/; const CODEX_ID = /^task_[A-Za-z0-9_]{4,120}$/;
/** The session a link or an ID names, or null. Only the two makers' own addresses: a link is opened later with a click. */
export function readCloudLink(link: string): { engine: CloudEngine; remote: string } | null {
  const value = link.trim(); let last = value;
  if (/^https?:/i.test(value)) {
    let url: URL; try { url = new URL(value); } catch { return null; }
    if (url.protocol !== 'https:' || !(url.hostname === 'claude.ai' && url.pathname.startsWith('/code/')) && !(url.hostname === 'chatgpt.com' && url.pathname.startsWith('/codex/'))) return null;
    last = url.pathname.replace(/\/+$/, '').split('/').at(-1) ?? '';
  }
  return CLAUDE_ID.test(last) ? { engine: 'claude', remote: last } : CODEX_ID.test(last) ? { engine: 'codex', remote: last } : null;
}
export const cloudUrl = (engine: CloudEngine, remote: string) => engine === 'claude' ? `https://claude.ai/code/${remote}` : `https://chatgpt.com/codex/tasks/${remote}`;
export const CLOUD_SITE: Record<CloudEngine, string> = { claude: 'claude.ai', codex: 'chatgpt.com' };
/** A cloud session's name until it has one of its own: its task's first line, cut short. */
export function titleLine(task: string): string { const line = task.trim().split('\n')[0].trim(); return line.length > 60 ? `${line.slice(0, 58).trimEnd()}…` : line || 'Cloud session'; }
