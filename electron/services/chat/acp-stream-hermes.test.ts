import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { AcpStream, hermesSubagentStep, turnGain } from './acp-stream';
import { STALE_GATEWAY } from './hermes-gateway';
import { ACP_TURN_ONE, ACP_TURN_TWO, SESSION_USAGE, SUBAGENT } from './fixtures/hermes-gateway-0.23.6';

/**
 * A Hermes Agent chat (docs/hermes.md) driven in memory: Trace's ACP requests are answered as `hermes acp` 0.23.6 answers
 * them, and the gateway's events for its session come through `gatewayEvent`, as watchHermesSession delivers them.
 */
function hermes(resumeId?: string) {
  const events: ChatEvent[] = []; const prompts: number[] = [];
  let stream!: AcpStream;
  const reply = (id: number, result: unknown) => queueMicrotask(() => stream.push(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'));
  stream = new AcpStream((line) => {
    const message = JSON.parse(line) as { id?: number; method?: string };
    if (message.method === 'initialize') reply(message.id!, { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } });
    else if (message.method === 'session/new') reply(message.id!, { sessionId: 'local-6a975b4d', modes: { currentModeId: 'default' }, models: { currentModelId: 'nous:upstage/solar-mini-4-5:free', availableModels: [] } });
    else if (message.method === 'session/load') reply(message.id!, { modes: { currentModeId: 'default' }, models: { currentModelId: 'nous:upstage/solar-mini-4-5:free', availableModels: [] } });
    else if (message.method === 'session/prompt') prompts.push(message.id!);
  }, (event) => events.push(event), { cwd: '/project', permissions: 'ask', ...(resumeId ? { resumeId } : {}) }, { name: 'Hermes Agent', prefix: 'acp', modes: {}, cumulativeUsage: true });
  stream.start();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const answer = async (result: unknown) => { reply(prompts.at(-1)!, result); await settle(); };
  const update = (value: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'local-6a975b4d', update: value } }) + '\n');
  const usage = () => events.filter((event): event is Extract<ChatEvent, { type: 'agent-usage' }> => event.type === 'agent-usage');
  return { stream, events, answer, update, usage, settle };
}

describe('a Hermes chat’s usage and its gateway events', () => {
  it('counts each turn as what the session’s counters gained, not the counters again (Hermes sends its session’s totals)', async () => {
    const chat = hermes(); await chat.settle();
    chat.stream.send('Reply with just the word: ok', []); await chat.answer(ACP_TURN_ONE);
    chat.stream.send('Count to 600', []); await chat.answer(ACP_TURN_TWO);
    expect(chat.usage().map((event) => event.tokens)).toEqual([
      { input: 11700, output: 12, cached: 0, cacheWrite: 0, reasoning: 9 },
      { input: 16790 - 11700, output: 3332 - 12, cached: 0, cacheWrite: 0, reasoning: 40 - 9 },
    ]);
  });
  it('counts all of them again once they went down (Hermes built its agent again)', () => {
    const before = { input: 900, output: 90, cached: 50, cacheWrite: 0, reasoning: null };
    expect(turnGain({ input: 100, output: 10, cached: 0, cacheWrite: 0, reasoning: null }, before)).toEqual({ input: 100, output: 10, cached: 0, cacheWrite: 0, reasoning: null });
    expect(turnGain({ input: 1000, output: 95, cached: 50, cacheWrite: 0, reasoning: 3 }, before)).toEqual({ input: 100, output: 5, cached: 0, cacheWrite: 0, reasoning: 3 });
  });
  it('starts from the session’s counters the gateway reports before the first turn (a conversation taken up again)', async () => {
    const chat = hermes('local-6a975b4d'); await chat.settle();
    chat.stream.gatewayEvent('trace.stats', { input_tokens: 10000, output_tokens: 2, cache_read_tokens: 0, reasoning_tokens: 1 });
    chat.stream.send('Go on', []); await chat.answer(ACP_TURN_ONE);
    expect(chat.usage()[0].tokens).toEqual({ input: 1700, output: 10, cached: 0, cacheWrite: 0, reasoning: 8 });
  });
  it('does not count a taken-up conversation’s first turn when it ends before the gateway said its counters', async () => {
    const chat = hermes('local-6a975b4d'); await chat.settle();
    // The gateway's session.stats comes about 2 s after the viewer attaches: this turn ended first, and its counters hold every earlier turn.
    chat.stream.send('Go on', []); await chat.answer(ACP_TURN_ONE);
    chat.stream.gatewayEvent('trace.stats', { input_tokens: 0, output_tokens: 0 });
    chat.stream.send('Count to 600', []); await chat.answer(ACP_TURN_TWO);
    expect(chat.usage().map((event) => event.tokens)).toEqual([{ input: 16790 - 11700, output: 3332 - 12, cached: 0, cacheWrite: 0, reasoning: 40 - 9 }]);
  });
  it('takes no counters from a session.stats that failed (an empty answer)', async () => {
    const chat = hermes('local-6a975b4d'); await chat.settle();
    chat.stream.gatewayEvent('trace.stats', {});
    chat.stream.send('Go on', []); await chat.answer(ACP_TURN_ONE);
    expect(chat.usage()).toEqual([]);
  });
  it('counts all of a turn’s counters again when Hermes built its agent again, though they went up (its model calls started anew)', async () => {
    const chat = hermes(); await chat.settle();
    chat.stream.send('One', []); chat.stream.gatewayEvent('session.usage', { ...SESSION_USAGE, api_calls: 3 }); await chat.answer(ACP_TURN_ONE);
    // A new agent: its calls counted from 1, its counters already past the old ones.
    chat.stream.send('Two', []); chat.stream.gatewayEvent('session.usage', { ...SESSION_USAGE, api_calls: 1 }); await chat.answer(ACP_TURN_TWO);
    expect(chat.usage()[1].tokens).toEqual({ input: 16790, output: 3332, cached: 0, cacheWrite: 0, reasoning: 40 });
  });
  it('counts a turn as the model that answered, and says once when Hermes fell back to another', async () => {
    const chat = hermes(); await chat.settle();
    chat.stream.send('Hi', []); chat.stream.gatewayEvent('session.usage', SESSION_USAGE); await chat.answer(ACP_TURN_ONE);
    expect(chat.usage()[0].model).toBe('nous:upstage/solar-mini-4-5:free');
    chat.stream.send('Again', []);
    chat.stream.gatewayEvent('session.usage', { ...SESSION_USAGE, model: 'deepseek/deepseek-v4-flash-0731', fallback_model: 'deepseek/deepseek-v4-flash-0731', api_calls: 2 });
    chat.stream.gatewayEvent('session.usage', { ...SESSION_USAGE, model: 'deepseek/deepseek-v4-flash-0731', fallback_model: 'deepseek/deepseek-v4-flash-0731', api_calls: 3 });
    await chat.answer(ACP_TURN_TWO);
    expect(chat.usage()[1].model).toBe('nous:deepseek/deepseek-v4-flash-0731');
    expect(chat.events.filter((event) => event.type === 'notice' && /fell back/.test(event.text))).toEqual([{ type: 'notice', text: 'Hermes Agent fell back to nous:deepseek/deepseek-v4-flash-0731 from nous:upstage/solar-mini-4-5:free for this turn, so it is counted as that model.' }]);
    // Between turns (a keep-alive's usage) nothing changes, and a model name Trace cannot store is ignored.
    chat.stream.gatewayEvent('session.usage', { ...SESSION_USAGE, model: 'bad model name' }); expect(chat.events.filter((event) => event.type === 'notice')).toHaveLength(1);
  });
  it('puts a delegation’s subagent steps under its delegate_task card, without their thinking', async () => {
    const chat = hermes(); await chat.settle();
    chat.stream.send('Look into the config', []);
    chat.stream.gatewayEvent('subagent.start', SUBAGENT.start); // Before any delegation: nowhere to show it.
    chat.update({ sessionUpdate: 'tool_call', toolCallId: 'tc-7', title: 'delegate_task: Find where the config is read', kind: 'other', rawInput: { goal: 'Find where the config is read' } });
    for (const [type, payload] of [['subagent.start', SUBAGENT.start], ['subagent.thinking', SUBAGENT.thinking], ['subagent.tool', SUBAGENT.tool], ['subagent.complete', SUBAGENT.complete]] as const) chat.stream.gatewayEvent(type, payload);
    expect(chat.events.filter((event) => event.type === 'subagent')).toEqual([
      { type: 'subagent', parentId: 'tc-7', index: 0, step: { kind: 'text', text: 'Task 1 of 2: Find where the config is read' } },
      { type: 'subagent', parentId: 'tc-7', index: 1, step: { kind: 'tool', id: 'hermes-sub-sa-1-1', name: 'search_files', summary: 'readConfig' } },
      { type: 'subagent', parentId: 'tc-7', index: 2, step: { kind: 'text', text: 'Task 1 of 2: Finished: It is read in config.ts.' } },
    ]);
    expect(hermesSubagentStep('subagent.complete', { goal: 'x', task_count: 1, task_index: 0, status: 'timeout' }, 0)).toEqual({ kind: 'text', text: 'Ended (timeout).' });
    expect(hermesSubagentStep('subagent.progress', SUBAGENT.tool, 0)).toBeNull();
  });
  it('says when the gateway runs older code than the installed Hermes', async () => {
    const chat = hermes(); await chat.settle(); chat.stream.gatewayEvent('trace.stale', {});
    expect(chat.events).toContainEqual({ type: 'notice', text: STALE_GATEWAY });
  });
});
