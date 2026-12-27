import { describe, expect, it } from 'vitest';
import type { PermissionLevel } from '../../../shared/types';
import { GeminiStream } from './gemini-stream';
import { asked, dones, loadRecording, notices, record, replayEntries, said, type Entry, type Make, type Recording } from './fixtures/recorder';

/**
 * Real Gemini CLI recordings (fixtures/recorder.ts), replayed: the same writes, and the checks below say what the person
 * sees. To record them again (needs `agy` signed in; a few short replies): `npm run record:gemini`, or one of them with
 * `npm run record:gemini -- <name>`. Only what the stream reads is kept, without this computer's paths or account name.
 */
interface Fixture { gemini: string; launch: string[]; level: PermissionLevel; model: string; entries: Entry[] }
const stream = (cwd: string, { level, model }: Pick<Fixture, 'level' | 'model'>): Make => (write, emit) => new GeminiStream(write, emit, { cwd, model, permissions: level });
const load = (name: string) => loadRecording<Fixture>('gemini', name);
const replay = (fixture: Fixture) => replayEntries(stream('<project>', fixture), fixture.entries);

describe('Gemini CLI recordings replayed through GeminiStream', () => {
  it.each(['reply', 'mid-reply', 'approve', 'decline', 'model'])('writes back to Gemini exactly what it wrote when recorded (%s)', (name) => {
    const { written, expected } = replay(load(name)); expect(written).toEqual(expected);
  });
  it('ends a plain reply once, with its text', () => {
    const { events } = replay(load('reply')); expect(said(events)).toContain('PONG'); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('answers a message sent during a reply once that reply ends, as a reply of its own', () => {
    const { events } = replay(load('mid-reply')); expect(said(events)).toContain('ALPHA'); expect(said(events)).toContain('BETA'); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }, { type: 'done', isError: false, error: null }]);
  });
  it('asks before a command, and Gemini goes on once allowed', () => {
    const { events } = replay(load('approve'));
    expect(asked(events).length).toBeGreaterThan(0); expect(JSON.stringify(asked(events)[0].input)).toContain('a.txt');
    expect(events.some((event) => event.type === 'permission-done')).toBe(true); expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('ends the reply once after a no', () => {
    const { events } = replay(load('decline')); expect(asked(events).length).toBeGreaterThan(0); expect(dones(events)).toHaveLength(1);
  });
  it('says once that a model chosen during a reply has begun, and nothing for one changed back', () => {
    const { events } = replay(load('model')); expect(notices(events)).toEqual(['Now using Gemini 4 Carbon, Medium.']); expect(dones(events)).toHaveLength(3);
  });
});

/** The updates the stream reads. Its list of commands holds this account's skills and plugins: kept empty. */
const UPDATES = new Set(['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk', 'tool_call', 'tool_call_update', 'usage_update', 'config_option_update', 'current_mode_update']);
const values = (options: unknown) => Array.isArray(options) ? options.map((option: Record<string, unknown>) => ({ id: option.id, currentValue: option.currentValue })) : options;
const keep = (message: Record<string, unknown>) => {
  if (message.method === 'session/update') {
    const params = message.params as { sessionId?: unknown; update?: Record<string, unknown> }; const update = params.update ?? {};
    if (!UPDATES.has(String(update.sessionUpdate))) return null;
    return { ...message, params: { sessionId: params.sessionId, update: update.configOptions ? { sessionUpdate: update.sessionUpdate, configOptions: values(update.configOptions) } : update } };
  }
  if (message.method !== undefined) return message.method === 'session/request_permission' ? message : null;
  const result = message.result as Record<string, unknown> | undefined; if (!result) return message;
  // The handshake and the new session list the account's models and settings: only what the stream reads.
  if (result.agentCapabilities) return { jsonrpc: '2.0', id: message.id, result: {} };
  const models = result.models as { availableModels?: { modelId?: unknown }[] } | undefined;
  return { jsonrpc: '2.0', id: message.id, result: { ...(result.sessionId ? { sessionId: result.sessionId } : {}), ...(result.stopReason ? { stopReason: result.stopReason } : {}), ...(result.configOptions ? { configOptions: values(result.configOptions) } : {}), ...(models ? { models: { availableModels: models.availableModels?.map(({ modelId }) => ({ modelId })) } } : {}) } };
};
const gemini = (name: string, level: PermissionLevel, steps: Pick<Recording, 'begin' | 'react' | 'turns'>) => {
  const options = { level, model: 'gemini-4-hydrogen-low' }; const launch = ['acp'];
  return record({ engine: 'gemini', name, command: 'agy', args: launch, make: (cwd) => stream(cwd, options), keep, about: (version) => ({ gemini: version, launch, ...options }), ...steps });
};

/** Records from the real Gemini CLI: only with GEMINI_RECORD (npm run record:gemini). Side by side, each in a folder of its own. */
describe.runIf(process.env.GEMINI_RECORD)('recording Gemini', () => {
  const each = (name: string, run: () => Promise<void>) => it.runIf(process.env.GEMINI_RECORD === '1' || process.env.GEMINI_RECORD === name).concurrent(`records ${name}`, run, 240000);
  // Not at Ask: Gemini then only plans, and writes the plan to a file in its own folder.
  each('reply', () => gemini('reply', 'full', { begin: (hand) => hand.send('Reply with exactly the word PONG and nothing else.') }));
  each('mid-reply', () => { let second = false; return gemini('mid-reply', 'full', { turns: 2, begin: (hand) => hand.send('Run the shell command `sleep 4` and then reply with the word ALPHA.'),
    react: (event, hand) => { if (!second && event.type === 'assistant') { second = true; hand.send('Also, after ALPHA, write the word BETA on its own line.'); } } }); });
  each('approve', () => gemini('approve', 'edits', { begin: (hand) => hand.send('Run the shell command `touch a.txt`. Then reply DONE.'), react: (event, hand) => { if (event.type === 'permission') hand.answer(event.requestId, true); } }));
  each('decline', () => gemini('decline', 'edits', { begin: (hand) => hand.send('Run the shell command `touch a.txt`, once. If it is not allowed, do not try another way: reply with only the word PAPAYA.'), react: (event, hand) => { if (event.type === 'permission') hand.answer(event.requestId, false); } }));
  // Its effort is part of the model. Chosen during the first reply; during the second, another and back.
  each('model', () => { let replies = 0; let picked = false; return gemini('model', 'full', { turns: 3, begin: (hand) => hand.send('Say OK.'),
    react: (event, hand) => {
      if (event.type !== 'done' && event.type !== 'ready' && event.type !== 'model' && replies < 2 && !picked) { picked = true; if (replies === 1) hand.model({ model: 'gemini-4-hydrogen-low' }); hand.model({ model: 'gemini-4-carbon-medium' }); }
      if (event.type === 'done') { replies++; picked = false; hand.send('Say OK.'); }
    } }); });
});
