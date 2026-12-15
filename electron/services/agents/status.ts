import { Terminal } from '@xterm/headless';
import type { AgentDefinition } from '../../../shared/agent-definition';
import { isPersonInput } from '../../../shared/terminal-input';
import { measureLikeTheCLIs } from '../../../shared/terminal-width';
import { cleanMessage, OscSequences } from '../cli/attention';

/** How many of the screen's last lines with text a `waiting` pattern is tried on. */
const RECENT_LINES = 6;
/** Keys that only move the choice at a question (arrows, Tab, Shift+Tab): they do not answer it. */
const MOVES = /\x1b\[[ABCDZ]|\x1bO[ABCD]|\t/g;
export type CustomStatusChange = { kind: 'waiting'; message: string } | { kind: 'resolved' } | { kind: 'turn-ended' };

/**
 * A custom agent's run read for Needs you and Done (docs/custom-agents.md), from the signals its definition names:
 * OSC 9, 777 and 99 notifications and OSC 7501 program status; `waiting` patterns over the screen's last six lines with text; `turnEnd` patterns over the line the
 * cursor sits on (else the last line with text); and `quietSeconds` without output. A turn can end only after the person
 * (or Trace for them) pressed Enter in the channel and the agent printed something after that, so the program's own start
 * screen is never read as a finished turn. The screen is an off-screen copy, as for ScreenReader.
 */
export class CustomStatusReader {
  private terminal: Terminal;
  private osc: { code: '9' | '777' | '99'; sequences: OscSequences }[];
  /** OSC 7501, the Program Status Protocol (`state=working|done|blocked|error|idle`), read with the other notifications. */
  private program: OscSequences | null;
  /** OSC 7501 said blocked: Needs you holds until it reports another state, whatever the screen shows. */
  private held = false;
  /** A notification asked (its text is never drawn on the screen): Needs you holds until the person types, a later notification or the turn's end. */
  private notified = false;
  private waiting: RegExp[]; private turnEnd: RegExp[]; private quietMs: number;
  /** Enter was pressed and that turn has not ended yet; `answered` is when, `output` says the agent printed since, and `typed` that an Enter started it. */
  private armed = false; private answered = 0; private output = false; private typed = false;
  private asking: string | null = null;
  private quiet?: ReturnType<typeof setTimeout>; private reading?: ReturnType<typeof setTimeout>; private disposed = false;
  constructor(status: AgentDefinition['status'], cols: number, rows: number, private report: (change: CustomStatusChange) => void, private options: { checkMs?: number; quietMs?: number } = {}) {
    this.terminal = new Terminal({ cols, rows, scrollback: 1, allowProposedApi: true }); measureLikeTheCLIs(this.terminal);
    this.osc = status?.osc ? (['9', '777', '99'] as const).map((code) => ({ code, sequences: new OscSequences(code) })) : [];
    this.program = status?.osc ? new OscSequences('7501') : null;
    // The schema compiled each one already; a pattern that still fails is left out rather than stopping the run.
    const compile = (patterns: string[] | undefined) => (patterns ?? []).flatMap((value) => { try { return [new RegExp(value)]; } catch { return []; } });
    this.waiting = compile(status?.waiting); this.turnEnd = compile(status?.turnEnd);
    this.quietMs = options.quietMs ?? (status?.quietSeconds ?? 0) * 1000;
  }

  /**
   * What the window's terminal sent: Enter starts a turn (and answers a question the agent asked). Only a key the person
   * pressed that can answer lets a notification's question go: focus and mouse reports and the terminal's own replies
   * arrive without the person, and an arrow or Tab only moves the choice (as PtyManager.writeRemote says).
   */
  input(data: string) { if (isPersonInput(data.replace(MOVES, ''))) this.notified = false; if (/[\r\n]/.test(data)) { this.begin(); this.typed = true; } }
  /** A turn starts: Enter in the channel, or a run started with its first request as arguments (`firstRequest`). */
  begin() { this.armed = true; this.answered = Date.now(); this.output = false; this.typed = false; this.wait(); }
  /**
   * A turn started and has not ended, as far as the definition's signals tell: never when it names none that end one. A turn
   * an Enter started counts once the agent printed after it, so an Enter on an empty line (the prompt drawn again at once)
   * does not leave open a turn that no signal will end (Undo's turn-start snapshot would then be skipped for good).
   */
  get turnOpen() { return this.armed && (this.output || !this.typed) && (this.osc.length > 0 || this.turnEnd.length > 0 || this.quietMs > 0); }

  push(data: string) {
    if (this.disposed) return;
    for (const { code, sequences } of this.osc) for (const body of sequences.push(data)) {
      // OSC 9 is the text; OSC 777 is notify;title;body; OSC 99 (kitty) is metadata;payload. OSC 9;4 is a progress bar.
      if (code === '9' && /^4;/.test(body)) continue;
      const message = cleanMessage(code === '777' ? body.split(';').slice(1).join(' ') : code === '99' ? body.slice(body.indexOf(';') + 1) : body);
      if (this.waiting.some((pattern) => pattern.test(message))) { this.notified = true; this.ask(message || 'Waiting for your answer'); }
      else { this.notified = false; if (this.armed) this.ended(); }
    }
    for (const body of this.program?.push(data) ?? []) this.programStatus(body);
    this.terminal.write(data);
    // The echo of the Enter that started the turn is not the agent's answer.
    if (this.armed && Date.now() - this.answered > 250) this.output = true;
    if (!this.reading) this.reading = setTimeout(() => { this.reading = undefined; this.check(); }, this.options.checkMs ?? 300);
    this.wait();
  }
  resize(cols: number, rows: number) { this.terminal.write('', () => { if (!this.disposed && (cols !== this.terminal.cols || rows !== this.terminal.rows)) this.terminal.resize(cols, rows); }); }
  dispose() { this.disposed = true; clearTimeout(this.quiet); clearTimeout(this.reading); this.terminal.dispose(); }

  /** Quiet time starts again with each output, only while a turn is open. */
  private wait() { clearTimeout(this.quiet); if (this.quietMs > 0 && this.armed) { this.quiet = setTimeout(() => { if (this.armed && this.output && !this.asking) this.ended(); }, this.quietMs); this.quiet.unref?.(); } }
  /**
   * One OSC 7501 report: `state=…:app=…[:kind=permission|question|auth][:msg=<base64>]`. Hermes Agent 0.23.6 sends idle at
   * its start, working and done around each turn (seen 2026-12-06), and blocked while an approval, a question or a sign-in waits.
   */
  private programStatus(body: string) {
    const fields = new Map(body.split(':').map((pair) => { const at = pair.indexOf('='); return [at < 0 ? pair : pair.slice(0, at), at < 0 ? '' : pair.slice(at + 1)] as const; }));
    const state = fields.get('state');
    if (state === 'blocked') {
      let message = ''; try { message = cleanMessage(Buffer.from(fields.get('msg') ?? '', 'base64').toString('utf8')); } catch { /* Its kind says enough. */ }
      const kind = fields.get('kind'); this.held = true;
      this.ask(message || (kind === 'permission' ? 'Waiting for your approval' : kind === 'auth' ? 'Waiting for you to sign in' : 'Waiting for your answer')); return;
    }
    if (this.held) { this.held = false; if (this.asking) { this.asking = null; this.report({ kind: 'resolved' }); } }
    // Working with no turn open (a message it started by itself): a turn is open now, and its done ends it.
    if (state === 'working' && !this.armed) { this.armed = true; this.answered = Date.now(); this.typed = false; this.output = true; this.wait(); }
    else if ((state === 'done' || state === 'error') && this.armed) this.ended();
  }
  private ask(message: string) { if (this.asking === message) return; this.asking = message; this.report({ kind: 'waiting', message }); }
  private ended() { this.notified = false; this.armed = false; this.output = false; clearTimeout(this.quiet); this.report({ kind: 'turn-ended' }); }

  private check() {
    if (this.disposed) return;
    this.terminal.write('', () => {
      if (this.disposed) return;
      const buffer = this.terminal.buffer.active; const lines: string[] = [];
      for (let row = 0; row < this.terminal.rows; row++) lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '');
      // Only the bottom of the screen: a question answered earlier can still be visible higher up.
      const question = this.waiting.length ? lines.filter((line) => line.trim()).slice(-RECENT_LINES).find((line) => this.waiting.some((pattern) => pattern.test(line))) : undefined;
      if (question !== undefined) { this.ask(cleanMessage(question) || 'Waiting for your answer'); return; }
      if (this.asking && !this.held && !this.notified) { this.asking = null; this.report({ kind: 'resolved' }); }
      if (!this.armed || !this.output || !this.turnEnd.length) return;
      // The prompt line as typed up to the cursor keeps its trailing space ("> "); the last line with text, without it.
      const cursor = buffer.getLine(buffer.viewportY + buffer.cursorY)?.translateToString(false, 0, buffer.cursorX) ?? '';
      const last = [...lines].reverse().find((line) => line.trim()) ?? '';
      if (this.turnEnd.some((pattern) => (cursor.trim() && pattern.test(cursor)) || pattern.test(last))) this.ended();
    });
  }
}
