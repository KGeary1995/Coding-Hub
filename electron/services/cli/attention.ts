import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { listenLoopback, savedToken } from './loopback';

/** Strips control characters and bounds the length of a CLI-provided message before it reaches the UI. */
export function cleanMessage(text: string) {
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * The bodies of one OSC code's sequences (`ESC ] code ; body BEL|ST`) in terminal output. Chunks can split a sequence,
 * so an unfinished one is carried into the next call.
 */
export class OscSequences {
  private carry = '';
  private opening: string;
  /** `longest`: an unfinished sequence carried into the next chunk, at most (a longer one is dropped). */
  constructor(code: string, private longest = 2048) { this.opening = `\x1b]${code};`; }
  push(chunk: string): string[] {
    const text = this.carry + chunk; this.carry = '';
    const bodies: string[] = []; let index = 0;
    for (;;) {
      const start = text.indexOf(this.opening, index);
      if (start < 0) break;
      const end = text.slice(start).search(/\x07|\x1b\\/);
      if (end < 0) { if (text.length - start <= this.longest) this.carry = text.slice(start); break; }
      bodies.push(text.slice(start + this.opening.length, start + end));
      index = start + end + 1;
    }
    // A sequence can also be cut inside its opening bytes.
    if (!this.carry) { const tail = text.slice(-this.opening.length + 1); for (let length = this.opening.length - 1; length > 0; length--) if (tail.endsWith(this.opening.slice(0, length))) { this.carry = this.opening.slice(0, length); break; } }
    return bodies;
  }
}

/**
 * Extracts OSC 9 desktop notifications (Codex's approval requests) from terminal output.
 * `OSC 9;4` is ConEmu/Windows Terminal progress, not a notification, and is ignored.
 */
/**
 * Whether a Codex notification asks for an approval. Its approval notices have three wordings (codex-rs/tui chatwidget
 * notifications.rs): "Approval requested: …" (a command), "Approval requested by …" (an MCP server) and "Codex wants to
 * edit …". The end of a turn shows the reply's first words instead, or "Agent turn complete", so anything else is that.
 * Only a reply that itself began with one of those wordings would be taken for an approval.
 */
export const codexApproval = (message: string) => /^(Approval requested(: | by )|Codex wants to edit )/.test(message);

export class OscNotifications {
  private sequences = new OscSequences('9');
  push(chunk: string): string[] { return this.sequences.push(chunk).filter((body) => !/^4;/.test(body)).map(cleanMessage).filter(Boolean); }
}

export type GeminiStatus = { state: 'blocked'; message: string } | { state: 'working' | 'idle' | 'done' | 'failed' };
/**
 * Gemini CLI's status (agy 1.4.0+, with AGY_CLI_OSC7501=on): `ESC ] 7501 ; state=working|idle|blocked|done|failed`
 * followed by `:key=value` fields; a blocked one has `kind` (permission, question) and `msg`, the question in base64,
 * such as "Approve Bash: git status". Seen with agy 1.5.12.
 */
export class GeminiStatusReader {
  // A question (a long command to approve) is base64 in the sequence: room for one of several kilobytes split across chunks.
  private sequences = new OscSequences('7501', 16384);
  push(chunk: string): GeminiStatus[] {
    return this.sequences.push(chunk).flatMap((body): GeminiStatus[] => {
      const fields = new Map(body.split(':').map((field) => { const at = field.indexOf('='); return [at < 0 ? field : field.slice(0, at), at < 0 ? '' : field.slice(at + 1)] as const; }));
      const state = fields.get('state');
      if (state === 'blocked') {
        let message = ''; try { message = cleanMessage(Buffer.from(fields.get('msg') ?? '', 'base64').toString('utf8')); } catch { /* No readable question. */ }
        return [{ state, message: message || (fields.get('kind') === 'question' ? 'Gemini has a question for you.' : 'Gemini is waiting for your approval.') }];
      }
      return state === 'working' || state === 'idle' || state === 'done' || state === 'failed' ? [{ state }] : [];
    });
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Claude Code notification types that mean the person has to act before the agent continues. */
const NEEDS_PERSON = new Set(['permission_prompt', 'elicitation_dialog']);

/**
 * A loopback endpoint for Claude Code's HTTP `Notification` hook. Each run gets its own secret
 * path, so only the CLI the app launched can report that it is waiting.
 */
export class AttentionServer {
  private server: http.Server | null = null;
  private port: number | null = null;
  private runs = new Map<string, Buffer>();
  /** `onResolved` hears that the agent carried on (a tool finished or the turn ended), so a waiting prompt was answered. */
  /** `finished`: the turn ended (the Stop hook), so the agent is done with what it was asked. */
  /** `onSession` hears Claude Code's SessionStart: after `/clear` or `/resume` the run writes to that conversation instead. */
  /** `onContextWindow` hears the window size from Trace's status line in a terminal run (see claudeAttentionSettings). */
  constructor(private onAttention: (runId: string, message: string) => void, private onResolved: (runId: string, finished: boolean) => void = () => {}, private onSession: (runId: string, conversationId: string) => void = () => {}, private onContextWindow: (runId: string, size: number) => void = () => {}) {}

  /**
   * Starts listening on loopback: on `port` (the one it had last time) when free, so agents still running from before
   * reach it, and on any other otherwise. Sessions started before it is ready run without attention hooks.
   */
  async start(port?: number | null) {
    const server = http.createServer((request, response) => this.handle(request, response));
    this.port = await listenLoopback(server, port); this.server = server;
    // Kept for the server's life: a later error with no listener would be thrown in the main process.
    server.on('error', () => {});
  }
  get listening() { return this.port; }

  private handle(request: http.IncomingMessage, response: http.ServerResponse) {
    const done = (status: number) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end('{}'); };
    const match = /^\/hook\/([0-9a-f-]{36})\/([0-9a-f]{64})(\/resolved|\/finished|\/session|\/status)?$/.exec(request.url ?? '');
    const token = match && this.runs.get(match[1]);
    if (request.method !== 'POST' || !match || !token || !timingSafeEqual(token, Buffer.from(match[2], 'hex'))) { request.resume(); done(404); return; }
    // The path alone says the agent moved on; tool results can be large, so the body is never read.
    if (match[3] && match[3] !== '/session' && match[3] !== '/status') { request.resume(); done(200); this.onResolved(match[1], match[3] === '/finished'); return; }
    let size = 0; const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= 64 * 1024) chunks.push(chunk); });
    request.on('end', () => {
      let input: { notification_type?: unknown; message?: unknown; session_id?: unknown; context_window?: { context_window_size?: unknown } } | null = null;
      if (size <= 64 * 1024) try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* Not a hook payload. */ }
      // The status line prints whatever comes back: the model and how full the context is (statusLineText), since Claude
      // keeps the row whether or not it has text (an empty answer left an empty row under the prompt, before 1.44.1).
      if (match[3] === '/status') {
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end(input && typeof input === 'object' ? statusLineText(input as Record<string, unknown>) : '');
        const window = input?.context_window?.context_window_size; if (typeof window === 'number' && Number.isInteger(window) && window > 0) this.onContextWindow(match[1], window); return;
      }
      // SessionStart is a command hook (curl): an empty 204 keeps anything from being added to Claude's context.
      if (match[3] === '/session') { response.writeHead(204); response.end(); } else done(200);
      if (!input || typeof input !== 'object') return;
      try {
        // Only `session_id` is relied on; `transcript_path` is not trusted as a path, the conversation is found by its id.
        if (match[3] === '/session') { if (typeof input.session_id === 'string' && UUID.test(input.session_id)) this.onSession(match[1], input.session_id.toLowerCase()); return; }
        if (typeof input.notification_type === 'string' && NEEDS_PERSON.has(input.notification_type)) this.onAttention(match[1], cleanMessage(typeof input.message === 'string' ? input.message : '') || 'Waiting for your approval');
      } catch { /* Not a hook payload. */ }
    });
  }

  /** Returns the hook URL for a run, or null while the endpoint is unavailable. */
  register(runId: string) {
    if (this.port === null) return null;
    const token = randomBytes(32); this.runs.set(runId, token);
    return `http://127.0.0.1:${this.port}/hook/${runId}/${token.toString('hex')}`;
  }
  unregister(runId: string) { this.runs.delete(runId); }
  /** A run's token, kept with its terminal in the background runner. */
  token(runId: string) { return this.runs.get(runId)?.toString('hex') ?? null; }
  /** A run the background runner kept while Trace was closed: its agent still calls with the token it was started with. */
  restore(runId: string, hex: unknown) { const token = savedToken(hex); if (token) this.runs.set(runId, token); }
  close() { this.runs.clear(); this.server?.close(); this.server = null; this.port = null; }
}

/**
 * Claude `--settings` JSON that sends Notification hooks to the app (the type is filtered on arrival), and reports
 * finished tools and turns so a permission prompt answered before its notification arrived still clears.
 * With `curl`, SessionStart also reports which conversation the run is in, so a `/clear` or `/resume` inside the terminal
 * is followed. Claude Code skips HTTP hooks on SessionStart, so it is a command hook in exec form (no shell, no quoting)
 * that posts the hook's input as is.
 */
/**
 * The text of a Claude terminal's status line (the owner's choice of 2026-11-25: its row was otherwise empty): the model,
 * its effort and how full its context is, from what Claude Code passes (2.1.332: model.display_name, effort.level, absent
 * when the model has none, context_window.used_percentage, null until the first reply, and context_window_size). One line,
 * with control characters dropped, as the terminal prints it.
 */
export function statusLineText(input: Record<string, unknown>): string {
  const field = (value: unknown, key: string) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  const name = field(input.model, 'display_name'); const model = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 40) : '';
  const size = field(input.context_window, 'context_window_size'); const used = field(input.context_window, 'used_percentage');
  const window = typeof size === 'number' && Number.isInteger(size) && size > 0 ? (size >= 1_000_000 ? `${+(size / 1_000_000).toFixed(1)}M` : `${Math.round(size / 1000)}k`) : '';
  const context = window && typeof used === 'number' && Number.isFinite(used) && used >= 0 && used <= 100 ? `Context ${Math.round(used)}% of ${window}` : window ? `Context ${window}` : '';
  /** A level is a short lowercase word (low … max), shown capitalized ("High", xhigh as "Extra High"); anything else is left out rather than printed. */
  const level = field(input.effort, 'level'); const effort = level === 'xhigh' ? 'Extra High' : typeof level === 'string' && /^[a-z]{1,12}$/.test(level) ? level[0].toUpperCase() + level.slice(1) : '';
  return [model, effort, context].filter(Boolean).join(' | ');
}

export function claudeAttentionSettings(url: string, curl: string | null = null, statusLine = false, allow: readonly string[] = []) {
  const resolved = [{ hooks: [{ type: 'http', url: `${url}/resolved`, timeout: 5 }] }];
  const finished = [{ hooks: [{ type: 'http', url: `${url}/finished`, timeout: 5 }] }];
  const session = curl ? { SessionStart: [{ hooks: [{ type: 'command', command: curl, args: ['-s', '-m', '4', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', '@-', `${url}/session`], timeout: 5 }] }] } : {};
  // A terminal's status line receives the context window size; it posts that here and shows nothing (the answer is
  // empty). Only when the person has no status line of their own, which this would replace (see ownStatusLine).
  // A status line is one shell command; forward slashes and no quotes inside work in cmd and in Git Bash alike.
  const status = statusLine && curl ? { statusLine: { type: 'command', command: `"${curl.replace(/\\/g, '/')}" -s -m 2 -X POST --data-binary @- ${url}/status` } } : {};
  // Safe actions (shared/safe-actions.ts): permission rules join the person's own, which still apply (a deny there wins).
  return JSON.stringify({ hooks: { Notification: [{ hooks: [{ type: 'http', url, timeout: 5 }] }], PostToolUse: resolved, Stop: finished, ...session }, ...status, ...(allow.length ? { permissions: { allow } } : {}) });
}

/**
 * Whether the person set a status line of their own (user or project settings), which Trace's must not replace. A
 * file that cannot be read or parsed counts as having one, so Trace stays out of the way when unsure.
 */
export function ownStatusLine(claudeHome: string, cwd: string, read = (file: string) => fs.readFileSync(file, 'utf8')) {
  for (const file of [path.join(claudeHome, 'settings.json'), path.join(claudeHome, 'settings.local.json'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
    let text: string; try { text = read(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; return true; }
    try { const settings = JSON.parse(text) as { statusLine?: unknown }; if (settings && typeof settings === 'object' && settings.statusLine) return true; } catch { return true; }
  }
  return false;
}

/** The system's own curl (an absolute path, so nothing earlier on PATH stands in for it), or null when there is none. */
export function systemCurl(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env, exists = (file: string) => { try { return fs.statSync(file).isFile(); } catch { return false; } }) {
  const candidates = platform === 'win32' ? [path.win32.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'curl.exe')] : ['/usr/bin/curl', '/bin/curl'];
  return candidates.find(exists) ?? null;
}

/**
 * Exec-form command hooks (`args`) and the SessionStart payload were checked on Claude Code 2.1.319; when `args` arrived
 * is not documented, and an older CLI would run curl with no arguments, so earlier versions go without.
 */
export function supportsSessionHook(version: string | null) { return atLeast(version, 2, 1, 319); }

/**
 * Codex config that reports approval requests and the end of each turn as OSC 9 notifications in its terminal (the
 * turn's end from 1.33.2, for Done, event hooks and the channel tools). codexApproval tells them apart.
 */
export const CODEX_ATTENTION_CONFIG = ['tui.notifications=["approval-requested","agent-turn-complete"]', 'tui.notification_method="osc9"', 'tui.notification_condition="always"'];

/** HTTP hooks arrived in Claude Code 2.1.63; older versions do not document how they treat an unknown hook type. */
export function supportsHttpHooks(version: string | null) { return atLeast(version, 2, 1, 63); }

/** Whether a CLI's version text names `major.minor.patch` or later. */
export function atLeast(version: string | null, ...wanted: [number, number, number]) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (!match) return false;
  const found = match.slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (found[i] !== wanted[i]) return found[i] > wanted[i];
  return true;
}

/** Keeps the loopback hook request away from any configured HTTP proxy. */
export function withLoopbackNoProxy(env: Record<string, string | undefined>) {
  const current = env.NO_PROXY ?? env.no_proxy ?? '';
  const value = [...new Set([...current.split(',').map((entry) => entry.trim()).filter(Boolean), '127.0.0.1', 'localhost'])].join(',');
  return { NO_PROXY: value, no_proxy: value };
}
