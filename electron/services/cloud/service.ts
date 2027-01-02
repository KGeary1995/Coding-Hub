import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { IPty, IPtyForkOptions } from 'node-pty';
import { z } from 'zod';
import { cloudEffort, cloudModel, cloudRequestSchema } from '../../../shared/cloud-requests';
import { cloudUrl, readCloudLink, sameMessage, titleLine, type CloudEngine, type CloudItem, type CloudSession, type CloudSessions } from '../../../shared/cloud-sessions';
import type { DiscoveredEngine } from '../cli/discovery';
import { HubError } from '../cli/engine-adapter';
import { stopProcess } from '../cli/stop-process';
import { spawnChatProcess, type ChatProcess } from '../chat/chat-process';
import { directory, load, save } from '../workbench/local-store';
import { closedBefore, isOpen, joinItems, readEvents, type CloudChange, type CloudPage } from './events';

/**
 * The cloud sessions this computer knows (docs/cloud-sessions.md), each used through its agent's own CLI and sign-in:
 * Trace has no address or key of its own for them.
 *
 * Claude Code (checked with 2.1.358, 2026-12-27): `--cloud=<task>` starts one, only in a terminal, so Trace gives it one
 * nobody sees; `-p --cloud <id>` puts a message in and does not wait; and `list_events`, a tool Claude Code brings itself
 * and does not document, reads it. A small model is asked to call that tool, and only the tool's own result is taken:
 * asked without the tool at hand, the model wrote a call and a result of its own. The run is ended as soon as the result
 * is here, so what a session says is never read by a model that could act on it.
 *
 * Codex (0.172.0): `codex cloud exec`, `list`, `status`, `diff` and `apply`. A new task carries the text, the environment
 * and the branch and nothing else (cloud-tasks-client/src/http.rs), so there is no model, effort or access to choose, and
 * no command sends a task another message.
 */
export const LIST_EVENTS = 'mcp__claude-code-remote__list_events';
const FILE = 'cloud-sessions.json'; export const MAX_CLOUD = 40; const MAX_ITEMS = 400; const PAGE = 100; const DIFF_LIMIT = 200_000; const KEEP_BYTES = 3_500_000;
const ended = z.enum(['done', 'failed']); const item = z.union([z.object({ kind: z.enum(['user', 'assistant', 'note']), text: z.string(), at: z.string().nullable(), failed: z.literal(true).optional(), unsure: z.literal(true).optional(), last: z.literal(true).optional(), turn: ended.optional(), told: z.literal(true).optional(), task: z.string().optional() }), z.object({ kind: z.literal('tool'), name: z.string(), input: z.string(), output: z.string().optional(), failed: z.literal(true).optional(), ended: z.literal(true).optional(), together: z.literal(true).optional(), last: z.literal(true).optional(), turn: ended.optional(), at: z.string().nullable() })]);
const saved = z.object({ sessions: z.array(z.object({
  id: z.uuid(), engine: z.enum(['claude', 'codex']), remote: z.string(), url: z.string(), directory: z.string(), profileId: z.uuid().optional(), title: z.string(), createdAt: z.string(),
  state: z.enum(['unknown', 'working', 'done', 'failed']), checkedAt: z.string().nullable(), unread: z.boolean(), replied: z.literal(true).optional(), waiting: z.array(z.string()).optional(), items: z.array(item), task: item.optional(), first: z.string().optional(), last: z.string().optional(), earlier: z.boolean().optional(), closed: ended.optional(),
  model: z.string().optional(), effort: z.string().optional(), asked: z.object({ model: z.string().optional(), effort: z.string().optional() }).optional(), level: z.enum(['plan', 'edits', 'auto']).optional(),
  environment: z.string().optional(), diff: z.string().optional(), diffCut: z.boolean().optional() })).max(200) });

/** A session as the person is asked about it, before anything leaves this computer. */
export interface CloudStart { engine: CloudEngine; task: string; directory: string; environment?: string; profileId?: string }
export interface CloudDependencies {
  root: string;
  /** The CLI as found for this account, and the environment it runs in. */
  engine: (engine: CloudEngine, profileId?: string) => Promise<{ found: DiscoveredEngine; env: Record<string, string> }>;
  terminal: (file: string, args: string[], options: IPtyForkOptions) => IPty;
  /** A Claude Code account as the person named it. */
  account: (profileId?: string) => string;
  open: (url: string) => Promise<unknown>;
  /** The person's yes, in a window of the system's: the task leaves this computer, and Claude may take the project with it. */
  confirm: (start: CloudStart) => Promise<boolean>;
  spawn?: typeof spawnChatProcess; stop?: typeof stopProcess; folder?: string; timeoutMs?: number; now?: () => Date;
}
interface Ran { code: number; out: string; err: string }
/** A CLI's own words for what went wrong, on one line and never long. */
const why = (text: string) => { const lines = stripVTControlCharacters(text).split(/\r?\n/).map((line) => line.trim()).filter((line) => /\w/.test(line)); return (lines.find((line) => /^error/i.test(line)) ?? lines.at(-1) ?? '').replace(/^error:\s*/i, '').slice(0, 300); };
const NAME = { claude: 'Claude Code', codex: 'Codex' } as const;
/** A conversation read back to its start, with the task Trace wrote down in front when Claude Code did not give it (seen 2027-01-01). It is there when a message before anything Claude did is the same. */
function withTask(items: CloudItem[], task?: CloudItem): CloudItem[] {
  if (task?.kind !== 'user') return items; const began = items.findIndex((one) => one.kind === 'assistant' || one.kind === 'tool');
  return (began < 0 ? items : items.slice(0, began)).some((one) => one.kind === 'user' && sameMessage(one.text, task.text)) ? items : [task, ...items];
}

export class CloudSessionService {
  private sessions: CloudSession[] | null = null; private busy = new Set<string>(); private changes = 0; private stops = new Set<() => void>(); private closing = false;
  constructor(private host: CloudDependencies) {}
  /** Something is being started, sent or applied to the project: the app is not restarted or restored in the middle of it. A read may be cut off. */
  get changing() { return this.changes > 0; }
  dispose() { this.closing = true; for (const stop of [...this.stops]) stop(); }

  private list(): CloudSession[] { return this.sessions ??= load(this.host.root, FILE, saved, { sessions: [] }).sessions as CloudSession[]; }
  private keep(next: CloudSession[]) {
    // The file has a limit: the longest conversation gives up its oldest part first, which claude.ai still has. Where that part ended is not known, so it is not read again (`first`).
    let kept = next.map((session) => session.items.length > MAX_ITEMS ? { ...session, items: session.items.slice(-MAX_ITEMS), task: undefined, first: undefined, earlier: true } : session);
    // As the file writes it, indented: that is what its limit counts.
    const sizes = new Map<CloudSession, number>(); const size = (session: CloudSession) => { let bytes = sizes.get(session); if (bytes === undefined) sizes.set(session, bytes = Buffer.byteLength(JSON.stringify({ sessions: [session] }, null, 2))); return bytes; };
    for (let turn = 0; turn < 200 && kept.reduce((sum, session) => sum + size(session), 0) > KEEP_BYTES; turn++) {
      const largest = kept.reduce((a, b) => size(b) > size(a) ? b : a);
      kept = kept.map((session) => session !== largest ? session : session.items.length > 1 ? { ...session, items: session.items.slice(Math.ceil(session.items.length / 2)), task: undefined, first: undefined, earlier: true } : { ...session, items: [], task: undefined, diff: undefined, diffCut: true });
    }
    save(this.host.root, FILE, { sessions: kept }); this.sessions = kept;
  }
  private get(id: string) { const session = this.list().find((other) => other.id === id); if (!session) throw new HubError('CLOUD_GONE', 'Trace no longer lists that cloud session.'); return session; }
  private put(id: string, patch: Partial<CloudSession>) { this.keep(this.list().map((session) => session.id === id ? { ...session, ...patch } : session)); }
  private now() { return (this.host.now?.() ?? new Date()).toISOString(); }
  /** One thing at a time for each session: two reads would add the same events twice. */
  private async alone<T>(key: string, run: () => Promise<T>, reads = false): Promise<T> {
    if (this.closing) throw new HubError('HOST_CLOSING', 'Trace is closing.');
    if (this.busy.has(key)) throw new HubError('CLOUD_BUSY', key === 'start' ? 'Another cloud session is being started. Try again in a moment.' : 'Trace is still working with that session. Try again in a moment.');
    this.busy.add(key); if (!reads) this.changes++; try { return await run(); } finally { this.busy.delete(key); if (!reads) this.changes--; }
  }

  async request(payload: unknown): Promise<CloudSessions> {
    const parsed = cloudRequestSchema.safeParse(payload); if (!parsed.success) throw new HubError('INVALID_REQUEST', 'That request for a cloud session could not be read. Check what you typed: a message can be up to 20,000 characters.');
    const request = parsed.data; const all = (more: Partial<CloudSessions> = {}): CloudSessions => ({ cloud: this.list(), ...more });
    switch (request.action) {
      case 'cloud-list': return all();
      case 'cloud-start': return all({ id: await this.alone('start', () => this.startClaude(request)) });
      case 'cloud-start-codex': return all({ id: await this.alone('start', () => this.startCodex(request)) });
      case 'cloud-add': return all({ id: this.add(request) });
      case 'cloud-check': await this.alone(request.id, () => this.check(this.get(request.id)), true); return all();
      case 'cloud-earlier': await this.alone(request.id, () => this.earlier(this.get(request.id)), true); return all();
      case 'cloud-send': await this.alone(request.id, async () => { const session = this.claude(request.id); await this.say(session, request.text); this.put(session.id, { state: 'working' }); }); return all();
      case 'cloud-model': await this.alone(request.id, () => this.change(this.claude(request.id), request.model, request.effort)); return all();
      case 'cloud-apply': return all({ said: await this.alone(request.id, () => this.apply(this.get(request.id))) });
      case 'cloud-seen': if (this.get(request.id).unread) this.put(request.id, { unread: false }); return all();
      case 'cloud-rename': this.get(request.id); this.put(request.id, { title: request.title }); return all();
      // The address is made from the ID again, never taken from the file.
      case 'cloud-open': { const { engine, remote } = this.get(request.id); await this.host.open(cloudUrl(engine, remote)); return all(); }
      case 'cloud-remove': this.get(request.id); this.keep(this.list().filter((session) => session.id !== request.id)); return all();
    }
  }

  private claude(id: string) { const session = this.get(id); if (session.engine !== 'claude') throw new HubError('CLOUD_CODEX', 'Codex takes no further messages for a cloud task from its command line. Go on with it on chatgpt.com, or start a new one.'); return session; }
  private room() { if (this.list().length >= MAX_CLOUD) throw new HubError('CLOUD_LIMIT', `Trace lists at most ${MAX_CLOUD} cloud sessions. Remove one you no longer need: it stays with Claude or Codex.`); }
  private async found(engine: CloudEngine, profileId?: string) {
    const { found, env } = await this.host.engine(engine, profileId); const { executable, info } = found;
    if (!executable || !info.available) throw new HubError('ENGINE_UNAVAILABLE', info.error ?? `${NAME[engine]} was not found on this computer.`);
    if (engine === 'claude' ? !info.supportsCloud : !info.supportsCloudTasks) throw new HubError('CLOUD_UNAVAILABLE', `This version of ${NAME[engine]} has no cloud sessions. Update it, then try again.`);
    return { file: executable.file, args: executable.prefixArgs, env: { ...env, ...executable.extraEnv } };
  }
  private add(request: { link: string; directory: string; profileId?: string; profiles?: { claude?: string; codex?: string } }): string {
    const named = readCloudLink(request.link); if (!named) throw new HubError('CLOUD_LINK', 'That is not the address or ID of a cloud session. Copy the link from claude.ai/code or chatgpt.com/codex.');
    const known = this.list().find((session) => session.engine === named.engine && session.remote === named.remote); if (known) return known.id;
    const profileId = request.profiles ? request.profiles[named.engine] : request.profileId;
    return this.made({ ...named, directory: directory(request.directory), ...(profileId ? { profileId } : {}), title: named.engine === 'claude' ? 'Claude Code session' : 'Codex task', state: 'unknown' });
  }
  private made(session: Pick<CloudSession, 'engine' | 'remote' | 'directory' | 'title' | 'state'> & Partial<CloudSession>): string {
    this.room(); const id = randomUUID();
    this.keep([...this.list(), { items: [], checkedAt: null, unread: false, ...session, id, url: cloudUrl(session.engine, session.remote), createdAt: this.now() }]); return id;
  }

  private async agreed(start: CloudStart) {
    const yes = await this.host.confirm(start); if (this.closing) throw new HubError('HOST_CLOSING', 'Trace is closing.');
    if (!yes) throw new HubError('START_CANCELLED', 'The cloud session was cancelled. Nothing was sent.');
  }
  private async startClaude(request: { task: string; model?: string; effort?: string; level: 'plan' | 'edits' | 'auto'; directory: string; profileId?: string }): Promise<string> {
    this.room(); const cwd = directory(request.directory); const cli = await this.found('claude', request.profileId);
    const mode = { plan: 'plan', edits: 'acceptEdits', auto: 'auto' }[request.level];
    // The task is one argument, joined with `=`: one that starts with a dash is still the task, and one that is an ID or a link starts nothing.
    if (readCloudLink(request.task)) throw new HubError('CLOUD_LINK', 'That is a session you already have. Use “Add a session you already started”.');
    const args = [...cli.args, ...(request.model ? ['--model', request.model] : []), ...(request.effort ? ['--effort', request.effort] : []), '--permission-mode', mode, `--cloud=${request.task}`];
    await this.agreed({ engine: 'claude', task: request.task, directory: cwd, ...(request.profileId ? { profileId: request.profileId } : {}) });
    const shown = await this.inTerminal(cli.file, args, { cwd, env: cli.env, account: this.host.account(request.profileId) });
    const made = /Created\s*cloud\s*session:\s*([^\r\n]*)/.exec(shown); const remote = /session_[A-Za-z0-9]{8,80}/.exec(made ? shown.slice(made.index) : '')?.[0];
    if (!remote) throw new HubError('CLOUD_START', `Claude Code did not start the session. ${why(shown) || 'It gave no reason.'}`);
    return this.made({ engine: 'claude', remote, directory: cwd, ...(request.profileId ? { profileId: request.profileId } : {}), title: made![1].trim().slice(0, 100) || titleLine(request.task), state: 'working', level: request.level, ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}),
      items: [{ kind: 'user', text: request.task, at: this.now() }] });
  }
  private async startCodex(request: { task: string; environment: string; directory: string; profileId?: string }): Promise<string> {
    this.room(); const cwd = directory(request.directory);
    await this.found('codex', request.profileId); await this.agreed({ engine: 'codex', task: request.task, environment: request.environment, directory: cwd, ...(request.profileId ? { profileId: request.profileId } : {}) });
    // `-`: the task comes by standard input, where no other program on the computer sees it.
    const ran = await this.run('codex', request.profileId, ['cloud', 'exec', '--env', request.environment, '-'], { stdin: request.task, cwd });
    const remote = /task_[A-Za-z0-9_]{4,120}/.exec(ran.out)?.[0];
    if (!remote) throw new HubError('CLOUD_START', `Codex did not start the task. ${why(ran.err || ran.out) || 'It gave no reason.'}`);
    return this.made({ engine: 'codex', remote, directory: cwd, ...(request.profileId ? { profileId: request.profileId } : {}), title: titleLine(request.task), state: 'working', environment: request.environment, items: [{ kind: 'user', text: request.task, at: this.now() }] });
  }

  private async check(session: CloudSession): Promise<void> {
    if (session.engine === 'codex') return this.checkCodex(session);
    let { items, first, last, earlier, closed, waiting, task } = session; let state = session.state; const fresh: CloudItem[] = []; const changes: CloudChange[] = [];
    // Its turn had ended: a call an older Trace left open takes no result of the next.
    if (state !== 'working') items = joinItems(items, [], { over: true });
    for (let turn = 0; turn < 5; turn++) {
      const page = await this.read(session, last ? { after_id: last } : {}, waiting, last ? items.filter(isOpen).length : 0); const start = !last;
      // The first page read is the newest one. The task Trace itself wrote down when it started it may be on it, on an earlier one, or missing.
      if (start) closed = page.closed; else if (!items.length) closed = closedBefore({ items, closed }, page.closed);
      if (start) { [task] = items; items = page.more ? page.items : withTask(page.items, task); if (!page.more) task = undefined; first = page.first; earlier = page.more; } else items = joinItems(items, page.items, page);
      fresh.push(...page.items); changes.push(...page.changes ?? []); waiting = page.waiting?.slice(-20); if (page.state) state = page.state; if (page.last) last = page.last;
      if (start || !page.more) break;
    }
    const replied = session.replied || fresh.some((one) => one.kind === 'assistant'); const works = state === 'working';
    this.put(session.id, { items, task, first, last, earlier, closed, state: state === 'unknown' ? 'done' : state, checkedAt: this.now(), /* One added by its link has all it says read before. */ unread: session.unread || (replied && !works && session.state !== 'unknown'), replied: replied && works ? true : undefined, waiting, ...this.confirmed(session, changes) });
  }
  /** A change of model or effort counts once Claude Code says it took that very one: an answer to an earlier one says nothing of the last. */
  private confirmed(session: CloudSession, changes: readonly CloudChange[]): Partial<CloudSession> {
    const asked = { ...session.asked }; const now: Partial<CloudSession> = {};
    for (const { kind, value, ok } of changes) {
      // One typed on claude.ai counts too, as long as it can be given to a chat here (Continue on this computer).
      if (ok && (kind === 'model' ? cloudModel : cloudEffort).safeParse(value).success) now[kind] = value;
      if (asked[kind] === value) delete asked[kind];
    }
    return { ...now, asked: asked.model || asked.effort ? asked : undefined };
  }
  private async earlier(session: CloudSession): Promise<void> {
    if (session.engine !== 'claude' || !session.earlier) return; const long = () => new HubError('CLOUD_LONG', 'This conversation is longer than Trace keeps. Read its start on claude.ai.');
    if (!session.first) throw long(); const page = await this.read(session, { before_id: session.first });
    // The oldest are dropped first when the list is full, so what was just asked for is shown only while there is room.
    if (session.items.length + page.items.length > MAX_ITEMS) throw long();
    const items = joinItems(page.items, session.items, { over: session.state !== 'working', closed: session.closed });
    this.put(session.id, { closed: closedBefore(page, session.closed), items: page.more ? items : withTask(items, session.task), task: page.more ? session.task : undefined, first: page.first ?? session.first, earlier: page.more });
  }
  /** One page of a Claude Code session, word for word as the tool gave it. */
  private async read(session: CloudSession, at: { after_id?: string; before_id?: string }, waiting?: readonly string[], calls = 0): Promise<CloudPage> {
    const input = { session_id: session.remote, limit: PAGE, ...at }; let call: string | null = null; let result: { text: string; failed: boolean } | null = null; let rest = '';
    const ran = await this.run('claude', session.profileId, ['-p', '--model', 'haiku', '--effort', 'low', '--max-turns', '3', '--allowedTools', LIST_EVENTS, '--permission-mode', 'dontAsk', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--output-format', 'stream-json', '--verbose',
      '--system-prompt', 'You call the one tool you are asked for, once. Find it with ToolSearch first if you must.'], {
      stdin: `Call ${LIST_EVENTS} once with exactly this input, then stop: ${JSON.stringify(input)}`,
      onOut: (data) => {
        rest += data; const lines = rest.split('\n'); rest = lines.pop() ?? '';
        for (const line of lines) {
          let event: { type?: string; message?: { content?: unknown } }; try { event = JSON.parse(line); } catch { continue; }
          for (const block of Array.isArray(event.message?.content) ? event.message.content as Record<string, any>[] : []) {
            // Only this session's, and only at the place asked for: a page from elsewhere would be shown as this conversation.
            if (event.type === 'assistant' && block.type === 'tool_use' && block.name === LIST_EVENTS && block.input?.session_id === session.remote && block.input?.after_id === at.after_id && block.input?.before_id === at.before_id) call = String(block.id);
            if (event.type === 'user' && block.type === 'tool_result' && call && block.tool_use_id === call) {
              result = { text: typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? block.content.map((part: { text?: unknown }) => typeof part?.text === 'string' ? part.text : '').join('\n') : '', failed: block.is_error === true };
              return true;
            }
          }
        }
        return false;
      } });
    const got = result as { text: string; failed: boolean } | null;
    if (!got) throw new HubError('CLOUD_READ', `Claude Code could not read the session. ${why(ran.err) || 'Check that this account is signed in with claude.ai and Claude Code is up to date, or open the session on claude.ai.'}`);
    if (got.failed) throw new HubError('CLOUD_READ', /not found/i.test(got.text) ? 'Claude has no such session on this account. It may have been deleted, or belong to another account.' : `Claude Code could not read the session. ${why(got.text)}`);
    const page = readEvents(got.text, waiting, calls);
    if (!page.last && !/^\[no messages on this page\]$/m.test(got.text)) throw new HubError('CLOUD_READ', 'Claude Code gave the session in a form this version of Trace cannot read. Open it on claude.ai, and look for a Trace update.');
    return page;
  }
  private async say(session: CloudSession, text: string): Promise<void> {
    const ran = await this.run('claude', session.profileId, ['-p', '--cloud', session.remote, '--output-format', 'json'], { stdin: text });
    let answer: { ok?: unknown; error?: unknown } | null = null; try { answer = JSON.parse(ran.out.trim()); } catch { /* Not its answer. */ }
    if (answer?.ok !== true) throw new HubError('CLOUD_SEND', `The message did not reach the session. ${why(typeof answer?.error === 'string' ? answer.error : ran.err || ran.out)}`.trim());
  }
  private async change(session: CloudSession, model?: string, effort?: string): Promise<void> {
    const ask = (more: { model?: string; effort?: string }) => { const now = this.get(session.id).asked; this.put(session.id, { asked: { ...now, ...more } }); };
    if (model) { await this.say(session, `/model ${model}`); ask({ model }); }
    if (effort) { await this.say(session, `/effort ${effort}`); ask({ effort }); }
  }

  private async checkCodex(session: CloudSession): Promise<void> {
    const listed = await this.run('codex', session.profileId, ['cloud', 'list', '--json', '--limit', '20']);
    const row = z.object({ tasks: z.array(z.object({ id: z.string(), title: z.string().catch(''), status: z.string().catch(''), environment_label: z.string().nullish().catch(null) }).passthrough()) }).safeParse((() => { try { return JSON.parse(listed.out); } catch { return null; } })());
    const task = row.success ? row.data.tasks.find((one) => one.id === session.remote) : undefined; let status = task?.status.toLowerCase() ?? '';
    // An older task is not in the list: its own status line says it ("[READY] Title").
    if (!task) { const own = await this.run('codex', session.profileId, ['cloud', 'status', session.remote]); const line = /^\[(\w+)\] ?(.*)$/m.exec(stripVTControlCharacters(own.out)); if (!line) throw new HubError('CLOUD_READ', `Codex could not read the task. ${why(own.err || own.out || listed.err)}`.trim()); status = line[1].toLowerCase(); }
    const state = status === 'ready' || status === 'applied' ? 'done' : status === 'error' ? 'failed' : 'working'; let patch: Partial<CloudSession> = {};
    if (state === 'done') {
      const ran = await this.run('codex', session.profileId, ['cloud', 'diff', session.remote]);
      // Codex fails the same way for a task without changes, and says so. Any other failure is no answer: what was read before stays, and it is read again.
      if (ran.code !== 0 && !/no diff available/i.test(ran.err + ran.out)) throw new HubError('CLOUD_READ', `Codex finished the task, but could not give its changes. ${why(ran.err || ran.out)}`.trim());
      patch = ran.code === 0 ? { diff: ran.out.slice(0, DIFF_LIMIT), diffCut: ran.out.length > DIFF_LIMIT } : { diff: undefined, diffCut: false };
    }
    this.put(session.id, { state, checkedAt: this.now(), unread: session.unread || (state !== 'working' && session.state === 'working'), ...(session.title === 'Codex task' && task?.title ? { title: task.title.slice(0, 100) } : {}), ...(!session.environment && task?.environment_label ? { environment: task.environment_label } : {}), ...patch });
  }
  private async apply(session: CloudSession): Promise<string> {
    if (session.engine !== 'codex') throw new HubError('CLOUD_APPLY', 'Only a Codex task’s changes are applied. Continue a Claude Code session on this computer instead.');
    const ran = await this.run('codex', session.profileId, ['cloud', 'apply', session.remote], { cwd: directory(session.directory) });
    const said = why(ran.out); if (ran.code !== 0) throw new HubError('CLOUD_APPLY', `Codex could not apply all of it. ${said || why(ran.err)}`.trim());
    return said;
  }

  /** Runs a CLI to its end, or until `onOut` says it has what it needs. */
  private async run(engine: CloudEngine, profileId: string | undefined, args: string[], options: { stdin?: string; cwd?: string; onOut?: (data: string) => boolean } = {}): Promise<Ran> {
    const cli = await this.found(engine, profileId); if (this.closing) throw new HubError('HOST_CLOSING', 'Trace is closing.');
    let child: ChatProcess; try { child = (this.host.spawn ?? spawnChatProcess)(cli.file, [...cli.args, ...args], { cwd: options.cwd ?? this.host.folder ?? os.tmpdir(), env: cli.env }); } catch { throw new HubError('CLOUD_CLI', `${NAME[engine]} could not be started.`); }
    let out = ''; let err = ''; let ended = false; let late = false;
    return new Promise<Ran>((resolve, reject) => {
      let exited!: () => void; const exit = new Promise<void>((done) => { exited = done; });
      const stop = () => { void (this.host.stop ?? stopProcess)(child, exit).catch(() => {}); };
      const end = (code: number) => { if (ended) return; ended = true; clearTimeout(timer); if (late) reject(new HubError('CLOUD_SLOW', `${NAME[engine]} did not answer in time. Check the connection, then try again.`)); else resolve({ code, out, err }); };
      const timer = setTimeout(() => { late = true; stop(); end(1); }, this.host.timeoutMs ?? 90_000); timer.unref?.(); this.stops.add(stop);
      child.onData((data) => { if (ended) return; out = (out + data).slice(-8_000_000); if (options.onOut?.(data)) { stop(); end(0); } });
      child.onStderr((data) => { err = (err + data).slice(-20_000); });
      child.onExit(({ exitCode }) => { this.stops.delete(stop); exited(); end(exitCode); });
      if (options.stdin !== undefined) child.write(options.stdin); child.end?.();
    });
  }
  /**
   * Starts a session in a terminal nobody sees and gives back what it wrote. Wide, so an address is never broken over two
   * lines. A question, as whether the folder is trusted, is the person's to answer, and nobody sees it there: the start ends and says where to.
   */
  private inTerminal(file: string, args: string[], options: { cwd: string; env: Record<string, string>; account: string }): Promise<string> {
    // Trust and the like are kept for each account apart.
    const answer = `Open a Claude Code terminal in ${path.basename(options.cwd)} with the same account (${options.account}), answer it there, and start the cloud session again.`;
    let pty: IPty; try { pty = this.host.terminal(file, args, { name: 'xterm-256color', cols: 500, rows: 50, cwd: options.cwd, env: { ...options.env, TERM: 'xterm-256color' } }); } catch { throw new HubError('CLOUD_CLI', 'Claude Code could not be started.'); }
    return new Promise((resolve, reject) => {
      let raw = ''; let shown = ''; let ended = false; let exited!: () => void; const exit = new Promise<void>((done) => { exited = done; });
      const stop = () => { void (this.host.stop ?? stopProcess)(pty, exit).catch(() => {}); };
      const end = (error?: HubError) => { if (ended) return; ended = true; clearTimeout(timer); if (error) reject(error); else resolve(shown); };
      const timer = setTimeout(() => { stop(); end(new HubError('CLOUD_SLOW', 'Claude Code did not say in time that the session started. Look on claude.ai/code before you try again: it may be there.')); }, this.host.timeoutMs ?? 120_000); timer.unref?.(); this.stops.add(stop);
      pty.onData((data) => {
        raw = (raw + data).slice(-200_000); shown = stripVTControlCharacters(raw.replace(/\x1b\[\d*[CG]/g, ' '));
        // Once the session is made, its own title may well speak of trust.
        // Read without spaces: Claude Code moves to each word's column instead of writing them (2.1.358), which counts as one above.
        const said = shown.replace(/\s+/g, ''); if (/Createdcloudsession:/.test(said)) return;
        if (/doyoutrust|trustthisfolder|trustthe(?:files|contents)/i.test(said)) { stop(); end(new HubError('CLOUD_TRUST', `Claude Code wants to know first whether you trust ${path.basename(options.cwd)}. ${answer}`)); }
        else if (/entertoconfirm/i.test(said)) { const asked = shown.slice(shown.lastIndexOf('\u2500') + 1).split(/[\r\n]+/).map((line) => line.replace(/\s+/g, ' ').trim()).find((line) => /\p{L}/u.test(line))?.slice(0, 120); stop(); end(new HubError('CLOUD_ASKS', `Claude Code asks something first${asked ? `: \u201c${asked}\u201d` : ''}. ${answer}`)); }
      });
      pty.onExit(() => { this.stops.delete(stop); exited(); end(); });
    });
  }
}
