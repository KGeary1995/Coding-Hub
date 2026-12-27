import { describe, expect, it } from 'vitest';
import type { PermissionLevel } from '../../../shared/types';
import { CodexStream } from './codex-stream';
import { asked, counter, dones, loadRecording, notices, record, replayEntries, said, type Entry, type Make, type Recording } from './fixtures/recorder';

/**
 * Real Codex recordings (fixtures/recorder.ts), replayed: the same writes, and the checks below say what the person sees.
 * To record them again (needs Codex signed in; a few short replies): `npm run record:codex`, or one of them with
 * `npm run record:codex -- <name>`. Only what the stream reads is kept, without this computer's paths or account name.
 */
interface Fixture { codex: string; launch: string[]; level: PermissionLevel; model: string; effort: string; entries: Entry[] }
const stream = (cwd: string, { level, model, effort }: Pick<Fixture, 'level' | 'model' | 'effort'>): Make => (write, emit) => new CodexStream(write, emit, { cwd, model, reasoningEffort: effort, permissions: level, ids: counter() });
const load = (name: string) => loadRecording<Fixture>('codex', name);
const replay = (fixture: Fixture) => replayEntries(stream('<project>', fixture), fixture.entries);

describe('Codex recordings replayed through CodexStream', () => {
  it.each(['reply', 'mid-reply', 'approve', 'decline', 'model'])('writes back to Codex exactly what it wrote when recorded (%s)', (name) => {
    const { written, expected } = replay(load(name)); expect(written).toEqual(expected);
  });
  it('ends a plain reply once, with its text', () => {
    const { events } = replay(load('reply')); expect(said(events)).toBe('PONG'); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('folds a message sent during a reply into it: one end for both messages', () => {
    const { events } = replay(load('mid-reply')); expect(said(events)).toContain('ALPHA'); expect(said(events)).toContain('BETA'); expect(dones(events)).toHaveLength(1);
  });
  it('asks before a command, and Codex goes on once allowed', () => {
    const { events } = replay(load('approve'));
    expect(asked(events).length).toBeGreaterThan(0); expect(JSON.stringify(asked(events)[0].input)).toContain('a.txt');
    expect(events.some((event) => event.type === 'permission-done')).toBe(true); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('goes on after a no, and ends the reply once', () => {
    const { events } = replay(load('decline')); expect(asked(events).length).toBeGreaterThan(0); expect(said(events)).toContain('PAPAYA'); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('says once that a model and an effort chosen during a reply have begun, and nothing for an effort changed back', () => {
    const { events } = replay(load('model')); expect(notices(events)).toEqual(['Now using GPT-6 Sol, Medium.']); expect(dones(events)).toHaveLength(3);
  });
});

/** The notifications and requests the stream reads; the rest (the account, its limits, MCP servers, plugins) is left out. */
const KEPT = new Set(['turn/started', 'turn/completed', 'item/started', 'item/completed', 'item/agentMessage/delta', 'thread/tokenUsage/updated', 'error', 'serverRequest/resolved', 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval']);
const keep = (message: Record<string, unknown>) => {
  if (message.method !== undefined) return KEPT.has(String(message.method)) ? message : null;
  const result = message.result as Record<string, unknown> | undefined; if (!result) return message;
  // The handshake names this computer; the thread's answer holds its settings and instructions: only what the stream reads.
  const thread = result.thread as { id?: unknown } | undefined;
  return { id: message.id, result: thread ? { thread: { id: thread.id }, model: result.model, reasoningEffort: result.reasoningEffort, approvalPolicy: result.approvalPolicy, sandbox: result.sandbox } : result.turn || result.turnId ? result : {} };
};
const codex = (name: string, level: PermissionLevel, steps: Pick<Recording, 'begin' | 'react' | 'turns'>) => {
  const options = { level, model: 'gpt-6-luna', effort: 'low' }; const launch = ['app-server'];
  return record({ engine: 'codex', name, command: 'codex', args: launch, make: (cwd) => stream(cwd, options), keep, about: (version) => ({ codex: version, launch, ...options }), ...steps });
};
const THREE = 'Run the shell commands `echo 1`, `echo 2` and `echo 3`, each in a step of its own, one after another, never together. Then say OK.';

/** Records from the real Codex: only with CODEX_RECORD (npm run record:codex). Side by side, each in a folder of its own. */
describe.runIf(process.env.CODEX_RECORD)('recording Codex', () => {
  const each = (name: string, run: () => Promise<void>) => it.runIf(process.env.CODEX_RECORD === '1' || process.env.CODEX_RECORD === name).concurrent(`records ${name}`, run, 240000);
  each('reply', () => codex('reply', 'edits', { begin: (hand) => hand.send('Reply with exactly the word PONG and nothing else.') }));
  each('mid-reply', () => { let second = false; return codex('mid-reply', 'full', { begin: (hand) => hand.send('Run the shell command `sleep 4` and then reply with the word ALPHA.'),
    react: (event, hand) => { if (!second && event.type === 'assistant') { second = true; hand.send('Also, after ALPHA, write the word BETA on its own line.'); } } }); });
  // Strict, so it asks whatever this account's own settings say.
  each('approve', () => codex('approve', 'ask', { begin: (hand) => { hand.strict(); hand.send('Run the shell command `touch a.txt`. Then reply DONE.'); }, react: (event, hand) => { if (event.type === 'permission') hand.answer(event.requestId, true); } }));
  each('decline', () => codex('decline', 'ask', { begin: (hand) => { hand.strict(); hand.send('Run the shell command `touch a.txt`, once. If it is not allowed, do not try another way: reply with only the word PAPAYA.'); }, react: (event, hand) => { if (event.type === 'permission') hand.answer(event.requestId, false); } }));
  each('model', () => { let replies = 0; let picked = false; return codex('model', 'full', { turns: 3, begin: (hand) => hand.send(THREE),
    react: (event, hand) => {
      if (event.type === 'tool-result' && !picked) { picked = true; if (replies === 0) hand.model({ model: 'gpt-6-sol', effort: 'medium' }); else { hand.model({ effort: 'low' }); hand.model({ effort: 'medium' }); } }
      if (event.type === 'done') { replies++; picked = false; hand.send(replies === 1 ? THREE : 'Say OK.'); }
    } }); });
});
