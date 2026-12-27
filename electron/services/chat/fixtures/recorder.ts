import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatEvent, ModelChange } from '../../../../shared/chat';
import type { ChatStream } from '../claude-stream';

/**
 * Recordings of the real Claude Code, Codex and Gemini CLI, replayed through their streams (claude-, codex- and
 * gemini-replay.test.ts). Hand-written protocol frames guess at what a CLI sends; a recording does not (T3 Code's
 * practice). Each holds what the program wrote, line by line, with what Trace did between them and wrote back.
 */
export type Act = { act: 'send'; text: string } | { act: 'answer'; requestId: string; allow: boolean; answers?: Record<string, string>; reason?: string } | { act: 'model'; model?: string; effort?: string } | { act: 'strict' } | { act: 'interrupt' };
export type Entry = { out: string } | { in: string } | Act;
/** Trace's own ids, the same in a recording and its replay. */
export const counter = () => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; };

function perform(stream: ChatStream, entry: Act) {
  if (entry.act === 'send') stream.send(entry.text, []);
  else if (entry.act === 'answer') stream.answer(entry.requestId, entry.allow, false, entry.answers, entry.reason);
  else if (entry.act === 'model') stream.setModel!({ ...(entry.model ? { model: entry.model } : {}), ...(entry.effort ? { effort: entry.effort } : {}) });
  // What Trace does before a turn from Discord: Codex then asks about whatever it does not count as safe.
  else if (entry.act === 'strict') stream.strictAsk!(true);
  else stream.interrupt();
}
export type Make = (write: (line: string) => void, emit: (event: ChatEvent) => void) => ChatStream;

export function replayEntries(make: Make, entries: Entry[]) {
  const events: ChatEvent[] = []; const written: string[] = [];
  const stream = make((line) => written.push(line.trim()), (event) => { if (event.type !== 'delta') events.push(event); });
  stream.start();
  for (const entry of entries) { if ('out' in entry) stream.push(`${entry.out}\n`); else if ('act' in entry) perform(stream, entry); }
  stream.close();
  return { events, written, expected: entries.flatMap((entry) => 'in' in entry ? [entry.in] : []) };
}
export const loadRecording = <T>(engine: string, name: string): T => JSON.parse(fs.readFileSync(path.join(__dirname, engine, `${name}.json`), 'utf8'));
export const dones = (events: ChatEvent[]) => events.filter((event) => event.type === 'done');
export const said = (events: ChatEvent[]) => events.flatMap((event) => event.type === 'assistant' ? event.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []) : []).join('\n');
export const notices = (events: ChatEvent[]) => events.flatMap((event) => event.type === 'notice' ? [event.text] : []);
export const asked = (events: ChatEvent[]) => events.filter((event): event is Extract<ChatEvent, { type: 'permission' }> => event.type === 'permission');

/**
 * What would give this computer away, or null: a home folder or the account name, also when streamed pieces split it
 * (Gemini streams a file's path in parts), so the pieces are read joined too. Such a recording is not kept.
 */
export function givesAway(entries: Entry[], names: string[]): string | null {
  const pieces: string[] = []; const collect = (value: unknown, key = '') => { if (typeof value === 'string') { if (['text', 'thinking', 'partial_json', 'delta'].includes(key)) pieces.push(value); } else if (value && typeof value === 'object') for (const [name, item] of Object.entries(value)) collect(item, name); };
  for (const entry of entries) if ('out' in entry) collect(JSON.parse(entry.out));
  for (const text of [pieces.join(''), JSON.stringify(entries)]) {
    const home = /(?:\/Users\/|\/home\/|[A-Z]:\\+Users\\+)(?!user\b)[\w.-]+/.exec(text); if (home) return home[0];
    const name = names.find((item) => item.length > 2 && text.toLowerCase().includes(item.toLowerCase())); if (name) return name;
  }
  return null;
}

/** What the person does in a recording, each kept in its place. */
export interface Hand { send(text: string): void; answer(requestId: string, allow: boolean, more?: { answers?: Record<string, string>; reason?: string }): void; model(change: ModelChange & { effort?: string }): void; strict(): void; interrupt(): void }
/** About the account, in lines the streams read for something else. */
const ACCOUNT = new Set(['credential_expires_at', 'fallback_credit', 'fast_mode_disabled_reason']);
export interface Recording {
  engine: 'claude' | 'codex' | 'gemini'; name: string; command: string; args: string[]; make: (cwd: string) => Make;
  /** What of a line the program wrote goes in the recording: the message with only what the stream reads, or null for none of it. */
  keep: (message: Record<string, unknown>) => Record<string, unknown> | null;
  begin: (hand: Hand) => void; react?: (event: ChatEvent, hand: Hand) => void;
  /** How many replies end (each `done`) before it is over. */
  turns?: number;
  /** Written beside the entries: how the program was started. */
  about: (version: string) => Record<string, unknown>;
}

export async function record({ engine, name, command, args, make, keep, begin, react = () => {}, turns = 1, about }: Recording) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-record-'))); const entries: Entry[] = []; const shell = process.platform === 'win32';
  const hide = (text: string, value: string, as: string) => text.split(JSON.stringify(value).slice(1, -1)).join(as).split(value).join(as);
  // Streamed tool input comes in pieces that can split a path: the account name goes wherever it is.
  const scrub = (line: string) => hide(hide(hide(line, dir, '<project>'), os.homedir(), '<home>'), path.basename(dir), '<project>').split(os.userInfo().username).join('user');
  const child = spawn(command, args, { cwd: dir, shell, stdio: ['pipe', 'pipe', 'ignore'] });
  let finished!: (why: string) => void; const ended = new Promise<string>((resolve) => { finished = resolve; }); const timer = setTimeout(() => finished('it took more than three minutes'), 180000);
  child.on('error', (error) => finished(error.message)); child.on('close', () => finished('it closed'));
  let ends = 0;
  // The program gets the real lines and paths; the recording keeps them scrubbed, and its replay reads and writes those.
  const stream: ChatStream = make(dir)((line) => { entries.push({ in: scrub(line.trim()) }); child.stdin.write(line.endsWith('\n') ? line : `${line}\n`); },
    // After the stream is done with the line that said it, so an act's place in the recording is its place in the replay.
    (event) => { if (event.type === 'done' && ++ends >= turns) finished(''); else setImmediate(() => react(event, hand)); });
  const act = (entry: Act) => { entries.push(entry); perform(stream, entry); };
  const hand: Hand = { send: (text) => act({ act: 'send', text }), answer: (requestId, allow, more = {}) => act({ act: 'answer', requestId, allow, ...more }), model: (change) => act({ act: 'model', ...change } as Act), strict: () => act({ act: 'strict' }), interrupt: () => act({ act: 'interrupt' }) };
  let buffer = '';
  child.stdout.on('data', (data) => {
    buffer += String(data); let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
      let message: Record<string, unknown>; try { message = JSON.parse(line); } catch { continue; }
      const kept = keep(message); if (!kept) continue;
      const text = JSON.stringify(kept, (key, value: unknown) => ACCOUNT.has(key) ? undefined : value); entries.push({ out: scrub(text) }); stream.push(`${text}\n`);
    }
  });
  stream.start(); begin(hand);
  const why = await ended; clearTimeout(timer); stream.close(); child.kill();
  const version = await new Promise<string>((resolve) => { const probe = spawn(command, ['--version'], { shell }); let text = ''; probe.stdout.on('data', (data) => { text += String(data); }); probe.on('close', () => resolve(text.trim())); });
  // The program (started through a shell on Windows) may still hold the folder a moment: it is a temporary folder either way.
  await new Promise((resolve) => setTimeout(resolve, 1000)); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Left for the system's temp cleanup. */ }
  if (why) throw new Error(`${engine} ${name}: ${why}, after ${ends} of ${turns} replies. Last: ${entries.slice(-6).map((entry) => JSON.stringify(entry).slice(0, 300)).join('\n')}`);
  const away = givesAway(entries, [os.userInfo().username, os.hostname().split('.')[0]]); if (away) throw new Error(`${engine} ${name}: it holds “${away}”, so it was not saved. Record it again, with a prompt that names no file outside its folder.`);
  fs.mkdirSync(path.join(__dirname, engine), { recursive: true });
  fs.writeFileSync(path.join(__dirname, engine, `${name}.json`), JSON.stringify({ ...about(version), entries }, null, 1) + '\n');
}
