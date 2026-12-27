import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import type { PermissionLevel } from '../../../shared/types';
import { CHAT_ARGS, ClaudeStream } from './claude-stream';
import { asked, counter, dones, loadRecording, notices, record, replayEntries, said, type Entry, type Make, type Recording } from './fixtures/recorder';

/**
 * Real Claude Code recordings (fixtures/recorder.ts), replayed: the same writes, and the checks below say what the person
 * sees. To record them again (needs Claude Code signed in; a few short replies): `npm run record:claude`, or one of them
 * with `npm run record:claude -- <name>`. Only what the stream reads is kept, without this computer's paths or account name.
 */
interface Fixture { claude: string; launch: string[]; level: PermissionLevel; effort?: string; entries: Entry[] }
/** `effort`: the one the chat was launched with, as for a chat the background runner keeps, which is never asked for Claude's settings. */
const stream = (level: PermissionLevel, effort?: string): Make => (write, emit) => new ClaudeStream(write, emit, level, level, counter(), undefined, false, effort);
const load = (name: string) => loadRecording<Fixture>('claude', name);
const replay = (fixture: Fixture) => replayEntries(stream(fixture.level, fixture.effort), fixture.entries);

describe('Claude Code recordings replayed through ClaudeStream', () => {
  it.each(['reply', 'question', 'mid-reply', 'approve', 'compact', 'decline', 'subagent', 'background', 'auto', 'model'])('writes back to Claude exactly what it wrote when recorded (%s)', (name) => {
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
  it('gives Claude the reason for a no, and Claude goes on with it', () => {
    const { events } = replay(load('decline'));
    expect(asked(events)).toHaveLength(1); expect(said(events)).toContain('PAPAYA'); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('shows a subagent’s steps under the call that started it, and its answer as Claude’s', () => {
    const { events } = replay(load('subagent'));
    expect(events.filter((event) => event.type === 'subagent').length).toBeGreaterThan(0); expect(said(events)).toContain('MANGO'); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('holds the reply open while a background subagent works, and ends it once, with its answer', () => {
    const { events } = replay(load('background'));
    expect(said(events)).toContain('MANGO'); expect(dones(events)).toHaveLength(1); expect(events.at(-1)).toMatchObject({ type: 'done', isError: false });
  });
  it('asks nothing at Auto, and does not say that Auto is off', () => {
    const { events } = replay(load('auto'));
    expect(asked(events)).toEqual([]); expect(notices(events)).toEqual([]); expect(said(events)).toContain('DONE');
  });
  it('says once that a model and an effort chosen during a reply have begun, and nothing for an effort changed back', () => {
    const { events } = replay(load('model'));
    expect(notices(events)).toEqual(['Now using Sonnet 5.6, High.', 'Now using Sonnet 5.6, Low.']); expect(dones(events)).toHaveLength(3);
  });
});

/** Without this account's own settings, CLAUDE.md and MCP servers (a recording must not depend on, or hold, them). */
const LAUNCH = ['--allow-dangerously-skip-permissions', '--setting-sources', 'project', '--strict-mcp-config'];
const MODE: Record<PermissionLevel, string> = { ask: 'default', edits: 'acceptEdits', auto: 'auto', full: 'bypassPermissions' };
/** The Claude lines a stream reads; the rest (its commands, hooks, limits, thinking counts) is left out. */
const KEPT = new Set(['assistant', 'user', 'result', 'control_request', 'control_response', 'stream_event', 'command_lifecycle']);
const KEPT_SYSTEM = new Set(['background_tasks_changed', 'permission_denied', 'api_retry']);
const keep = (message: Record<string, unknown>) => {
  // The init carries Claude's tools, servers and plugins, and the handshake's answer this account's commands: only what the stream reads.
  if (message.type === 'system' && message.subtype === 'init') return { type: 'system', subtype: 'init', session_id: message.session_id, model: message.model, permissionMode: message.permissionMode };
  const response = message.response as { request_id?: unknown; response?: { commands?: unknown } } | undefined;
  if (message.type === 'control_response' && response?.response?.commands !== undefined) return { type: 'control_response', response: { subtype: 'success', request_id: response.request_id, response: { commands: [] } } };
  return KEPT.has(String(message.type)) || (message.type === 'system' && KEPT_SYSTEM.has(String(message.subtype))) ? message : null;
};
const claude = (name: string, level: PermissionLevel, steps: Pick<Recording, 'begin' | 'react' | 'turns'>, { model = 'haiku', effort }: { model?: string; effort?: string } = {}) => {
  const launch = ['--model', model, ...(effort ? ['--effort', effort] : []), ...LAUNCH, '--permission-mode', MODE[level]];
  return record({ engine: 'claude', name, command: 'claude', args: [...CHAT_ARGS, ...launch], make: () => stream(level, effort), keep, about: (version) => ({ claude: version, launch, level, ...(effort ? { effort } : {}) }), ...steps });
};
const THREE = 'Run the shell commands `echo 1`, `echo 2` and `echo 3`, each in a step of its own, one after another, never together. Then say OK.';

/** Records from the real Claude Code: only with CLAUDE_RECORD (npm run record:claude). Side by side, each in a folder of its own. */
describe.runIf(process.env.CLAUDE_RECORD)('recording Claude Code', () => {
  const each = (name: string, run: () => Promise<void>) => it.runIf(process.env.CLAUDE_RECORD === '1' || process.env.CLAUDE_RECORD === name).concurrent(`records ${name}`, run, 240000);
  each('reply', () => claude('reply', 'edits', { begin: (hand) => hand.send('Reply with exactly the word PONG and nothing else.') }));
  each('question', () => claude('question', 'edits', { begin: (hand) => hand.send('Use the AskUserQuestion tool to ask me one question: "Which colour?" with options Red and Blue. Then reply with only my answer.'),
    react: (event, hand) => { if (event.type === 'permission' && event.toolName === 'AskUserQuestion') hand.answer(event.requestId, true, { answers: { 'Which colour?': 'Blue' } }); } }));
  // At Full access, so the command runs without an approval while the second message arrives.
  each('mid-reply', () => { let second = false; return claude('mid-reply', 'full', { begin: (hand) => hand.send('Run the shell command `ping -n 3 127.0.0.1` and then reply with the word ALPHA.'),
    react: (event, hand) => { if (!second && event.type === 'assistant') { second = true; hand.send('Also, after ALPHA, write the word BETA on its own line.'); } } }); });
  each('approve', () => claude('approve', 'ask', { begin: (hand) => hand.send('Create a file named a.txt containing x. Then reply DONE.'), react: (event, hand) => { if (event.type === 'permission') hand.answer(event.requestId, true); } }));
  // Compact (IdleCompact, the Compact button) sends /compact as a message: it must end as a reply, or the chat stays working.
  each('compact', () => { let compacting = false; return claude('compact', 'edits', { turns: 2, begin: (hand) => hand.send('Reply with exactly the word PONG and nothing else.'),
    react: (event, hand) => { if (!compacting && event.type === 'done') { compacting = true; hand.send('/compact'); } } }); });
  each('decline', () => claude('decline', 'ask', { begin: (hand) => hand.send('Create a file named a.txt containing x. If I say no, do what I say instead.'),
    react: (event, hand) => { if (event.type === 'permission') hand.answer(event.requestId, false, { reason: 'Do not write any file. Reply with only the word PAPAYA.' }); } }));
  each('subagent', () => claude('subagent', 'full', { begin: (hand) => hand.send('Use the Agent tool once, in the foreground (run_in_background false), to have a general-purpose subagent run the shell command `echo MANGO` and report its output. Then reply with only what it reported.') }));
  each('background', () => claude('background', 'full', { begin: (hand) => hand.send('Use the Agent tool once, with run_in_background true, to have a general-purpose subagent run the shell command `sleep 5 && echo MANGO` and report its output. Do not wait or check on it: reply STARTED, and once it reports back, reply with only what it reported.') }));
  // Haiku has no Auto mode.
  each('auto', () => claude('auto', 'auto', { begin: (hand) => hand.send('Create a file named a.txt containing x. Then reply DONE.') }, { model: 'sonnet' }));
  // An effort changed back to the one it started on, then another model and effort, the effort changed for good.
  each('model', () => { let replies = 0; let picked = false; return claude('model', 'full', { turns: 3, begin: (hand) => hand.send(THREE),
    react: (event, hand) => {
      if (event.type === 'tool-result' && !picked) { picked = true; if (replies === 0) { hand.model({ effort: 'low' }); hand.model({ effort: 'high' }); hand.model({ model: 'claude-sonnet-5-6' }); } else hand.model({ effort: 'low' }); }
      if (event.type === 'done') { replies++; picked = false; hand.send(replies === 1 ? THREE : 'Say OK.'); }
    } }, { model: 'claude-opus-5-6', effort: 'high' }); });
});
