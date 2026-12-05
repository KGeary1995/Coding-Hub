import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { CHAT_ARGS, ClaudeStream } from './claude-stream';

/**
 * Replay fixtures recorded from the real Claude Code (T3 Code's practice: hand-written protocol frames guess at what the
 * CLI sends; a recording does not). Each fixture is what Claude wrote, line by line, with what Trace did between them
 * (sent a message, answered a request) and what Trace wrote back. Replaying it through ClaudeStream must give the same
 * writes, and the checks below say what the person sees.
 *
 * To record them again (needs Claude Code signed in; a few short haiku replies): `npm run record:claude`. The recorder
 * keeps only what the stream reads, and replaces this computer's paths and Claude's ids, so no personal detail is kept.
 */
const FIXTURES = path.join(__dirname, 'fixtures', 'claude');
type Entry = { out: string } | { in: string } | { act: 'send'; text: string } | { act: 'answer'; requestId: string; allow: boolean; answers?: Record<string, string> } | { act: 'interrupt' };
interface Fixture { claude: string; launch: string[]; level: 'ask' | 'edits' | 'full'; entries: Entry[] }

/** Ids Trace gives its requests and messages, the same in a recording and its replay. */
const counter = () => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; };

function replay(fixture: Fixture) {
  const events: ChatEvent[] = []; const written: string[] = [];
  const stream = new ClaudeStream((line) => written.push(line.trim()), (event) => { if (event.type !== 'delta') events.push(event); }, fixture.level, fixture.level, counter());
  stream.start();
  for (const entry of fixture.entries) {
    if ('out' in entry) stream.push(`${entry.out}\n`);
    else if ('act' in entry) { if (entry.act === 'send') stream.send(entry.text, []); else if (entry.act === 'answer') stream.answer(entry.requestId, entry.allow, false, entry.answers); else stream.interrupt(); }
  }
  return { events, written, expected: fixture.entries.flatMap((entry) => 'in' in entry ? [entry.in] : []) };
}
const load = (name: string): Fixture => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8'));
const dones = (events: ChatEvent[]) => events.filter((event) => event.type === 'done');

describe('Claude Code recordings replayed through ClaudeStream', () => {
  it.each(['reply', 'question', 'mid-reply', 'approve', 'compact'])('writes back to Claude exactly what it wrote when recorded (%s)', (name) => {
    const { written, expected } = replay(load(name)); expect(written).toEqual(expected);
  });
  it('ends Compact (/compact sent as a message) as a reply of its own, so the chat does not stay working', () => {
    expect(dones(replay(load('compact')).events)).toEqual([{ type: 'done', isError: false, error: null }, { type: 'done', isError: false, error: null }]);
  });
  it('ends a plain reply once, with its text', () => {
    const { events } = replay(load('reply'));
    expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
    expect(JSON.stringify(events.filter((event) => event.type === 'assistant'))).toContain('PONG');
  });
  it('shows Claude’s question and gives Claude the chosen answer', () => {
    const { events } = replay(load('question'));
    expect(events.find((event) => event.type === 'permission')).toMatchObject({ toolName: 'AskUserQuestion' });
    expect(JSON.stringify(events.filter((event) => event.type === 'assistant'))).toMatch(/Blue/);
    expect(dones(events)).toHaveLength(1);
  });
  it('folds a message sent during a reply into it: one end for both messages', () => {
    const { events } = replay(load('mid-reply'));
    const text = JSON.stringify(events.filter((event) => event.type === 'assistant'));
    expect(text).toContain('ALPHA'); expect(text).toContain('BETA'); expect(dones(events)).toHaveLength(1);
  });
  it('asks before writing at Ask, and Claude goes on once allowed', () => {
    const { events } = replay(load('approve'));
    const asked = events.filter((event): event is Extract<ChatEvent, { type: 'permission' }> => event.type === 'permission');
    expect(asked).toHaveLength(1); expect(JSON.stringify(asked[0].input)).toContain('a.txt');
    expect(events.some((event) => event.type === 'permission-done')).toBe(true); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
});

/** Records the fixtures from the real Claude Code: only with CLAUDE_RECORD=1 (npm run record:claude). */
describe.runIf(process.env.CLAUDE_RECORD === '1')('recording Claude Code', () => {
  it('records every fixture', async () => {
    fs.mkdirSync(FIXTURES, { recursive: true });
    await record('reply', 'edits', (stream) => stream.send('Reply with exactly the word PONG and nothing else.', []), () => {});
    await record('question', 'edits', (stream) => stream.send('Use the AskUserQuestion tool to ask me one question: "Which colour?" with options Red and Blue. Then reply with only my answer.', []),
      (event, stream) => { if (event.type === 'permission' && event.toolName === 'AskUserQuestion') stream.answer(event.requestId, true, false, { 'Which colour?': 'Blue' }); });
    let second = false;
    // At Full access, so the command runs without an approval while the second message arrives.
    await record('mid-reply', 'full', (stream) => stream.send('Run the shell command `ping -n 3 127.0.0.1` and then reply with the word ALPHA.', []),
      (event, stream) => { if (!second && event.type === 'assistant') { second = true; stream.send('Also, after ALPHA, write the word BETA on its own line.', []); } });
    await record('approve', 'ask', (stream) => stream.send('Create a file named a.txt containing x. Then reply DONE.', []),
      (event, stream) => { if (event.type === 'permission') stream.answer(event.requestId, true); });
  }, 600000);
  // Compact (IdleCompact, the Compact button) sends /compact as a message: it must end as a reply, or the chat stays working.
  it('records the compact fixture', async () => {
    fs.mkdirSync(FIXTURES, { recursive: true }); let compacting = false;
    await record('compact', 'edits', (stream) => stream.send('Reply with exactly the word PONG and nothing else.', []),
      (event, stream) => { if (!compacting && event.type === 'done') { compacting = true; stream.send('/compact', []); } }, 2);
  }, 600000);
});

/** Haiku, without this account's own settings, CLAUDE.md and MCP servers (a recording must not depend on, or hold, them). */
const LAUNCH = ['--model', 'haiku', '--allow-dangerously-skip-permissions', '--setting-sources', 'project', '--strict-mcp-config'];
const MODE = { ask: 'default', edits: 'acceptEdits', full: 'bypassPermissions' } as const;
/** The Claude lines a stream reads; the rest (its commands, hooks, limits, thinking counts) is left out of a fixture. */
const KEPT = new Set(['assistant', 'user', 'result', 'control_request', 'control_response', 'stream_event']);

/** `turns`: how many replies the recording waits to end (each `done`). */
async function record(name: string, level: Fixture['level'], begin: (stream: ClaudeStream) => void, react: (event: ChatEvent, stream: ClaudeStream) => void, turns = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-record-')); const entries: Entry[] = [];
  const scrub = (line: string) => line.split(dir).join('<project>').split(dir.replace(/\\/g, '\\\\')).join('<project>').split(os.homedir()).join('<home>').split(os.homedir().replace(/\\/g, '\\\\')).join('<home>')
    // Streamed tool input comes in pieces that can split a path: the account name goes wherever it is.
    .split(os.userInfo().username).join('user');
  const launch = [...LAUNCH, '--permission-mode', MODE[level]];
  const child = spawn('claude', [...CHAT_ARGS, ...launch], { cwd: dir, shell: process.platform === 'win32' });
  let finished!: () => void; const ended = new Promise<void>((resolve) => { finished = resolve; }); const timer = setTimeout(() => finished(), 180000);
  let stream!: ClaudeStream; let acting = false; let ended_ = 0;
  // What Trace does in reply is recorded as an act, in place; its writes are recorded too, for the replay to compare.
  const act = <T>(entry: Entry, run: () => T) => { entries.push(entry); acting = true; try { return run(); } finally { acting = false; } };
  // Claude gets the real lines and paths; the fixture keeps them scrubbed, and its replay reads and writes the scrubbed ones.
  stream = new ClaudeStream((line) => { entries.push({ in: scrub(line.trim()) }); child.stdin.write(line.endsWith('\n') ? line : `${line}\n`); },
    (event) => { if (event.type === 'done' && ++ended_ >= turns) finished(); if (!acting) react(event, proxy); }, level, level, counter());
  const proxy = new Proxy(stream, { get: (target, key) => key === 'send' ? (text: string, images: never[]) => act({ act: 'send', text }, () => target.send(text, images))
    : key === 'answer' ? (requestId: string, allow: boolean, allowEdits?: boolean, answers?: Record<string, string>) => act({ act: 'answer', requestId, allow, ...(answers ? { answers } : {}) }, () => target.answer(requestId, allow, allowEdits, answers))
    : key === 'interrupt' ? () => act({ act: 'interrupt' }, () => target.interrupt()) : Reflect.get(target, key) });
  let buffer = '';
  child.stdout.on('data', (data) => {
    buffer += String(data); let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1); if (!line) continue;
      let message: { type?: string; subtype?: string; isReplay?: boolean } & Record<string, unknown>; try { message = JSON.parse(line); } catch { continue; }
      const init = message.type === 'system' && message.subtype === 'init';
      if (!init && !KEPT.has(message.type ?? '')) continue;
      // The init carries Claude's tools, servers and plugins: only what the stream reads is kept.
      // The handshake's answer lists this account's commands, skills and plugins: kept empty.
      const handshake = message.type === 'control_response' && (message.response as { response?: { commands?: unknown } } | undefined)?.response?.commands !== undefined;
      const kept = init ? JSON.stringify({ type: 'system', subtype: 'init', session_id: message.session_id, model: message.model, permissionMode: message.permissionMode })
        : handshake ? JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: (message.response as { request_id?: unknown }).request_id, response: { commands: [] } } }) : scrub(line);
      entries.push({ out: kept }); stream.push(`${line}\n`);
    }
  });
  stream.start(); act({ act: 'send', text: '' }, () => {}); entries.pop(); begin(proxy);
  await ended; clearTimeout(timer); child.kill();
  const version = await new Promise<string>((resolve) => { const probe = spawn('claude', ['--version'], { shell: process.platform === 'win32' }); let text = ''; probe.stdout.on('data', (data) => { text += String(data); }); probe.on('close', () => resolve(text.trim())); });
  const fixture: Fixture = { claude: version, launch, level, entries };
  fs.writeFileSync(path.join(FIXTURES, `${name}.json`), JSON.stringify(fixture, null, 1) + '\n');
  // Claude (started through a shell on Windows) may still hold the folder a moment: it is a temporary folder either way.
  await new Promise((resolve) => setTimeout(resolve, 1000)); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Left for the system's temp cleanup. */ }
}
