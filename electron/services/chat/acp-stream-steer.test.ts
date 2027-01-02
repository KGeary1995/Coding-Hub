import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { HERMES_STEER } from '../../../shared/hermes';
import { AcpStream } from './acp-stream';

/**
 * Writing while Hermes works (docs/hermes.md): a message sent during a turn goes as a prompt of `/steer <text>`, which
 * `hermes acp` 0.23.6 answers with its "⏩ Steer queued for the active turn: …" line once its gateway took it in
 * (acp_adapter/gateway_commands.py `_steer`), or else submits as the next turn. Requests are answered here as it does.
 */
function hermes(commands = ['compress', 'steer', 'queue'], image = true) {
  const events: ChatEvent[] = []; const prompts: { id: number; text: string; images: number }[] = []; const turns: boolean[] = [];
  let stream!: AcpStream;
  const reply = (id: number, message: Record<string, unknown>) => queueMicrotask(() => stream.push(JSON.stringify({ jsonrpc: '2.0', id, ...message }) + '\n'));
  stream = new AcpStream((line) => {
    const message = JSON.parse(line) as { id?: number; method?: string; params?: { prompt?: { type: string; text?: string }[] } };
    if (message.method === 'initialize') reply(message.id!, { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image } } } });
    else if (message.method === 'session/new') reply(message.id!, { result: { sessionId: 's-1', modes: { currentModeId: 'default' }, models: { currentModelId: 'nous:m', availableModels: [] } } });
    else if (message.method === 'session/prompt') { const blocks = message.params?.prompt ?? []; prompts.push({ id: message.id!, text: blocks.filter((block) => block.type === 'text').map((block) => block.text).join(''), images: blocks.filter((block) => block.type === 'image').length }); }
  }, (event) => events.push(event), { cwd: '/project', permissions: 'ask', onTurn: (_id, running) => turns.push(running) }, { name: 'Hermes Agent', prefix: 'acp', modes: {}, cumulativeUsage: true, steer: HERMES_STEER });
  stream.start();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const update = (value: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-1', update: value } }) + '\n');
  const say = (text: string, messageId = 'm-1') => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
  const answer = async (index: number, message: Record<string, unknown> = { result: { stopReason: 'end_turn' } }) => { reply(prompts[index].id, message); await settle(); };
  const done = () => events.filter((event) => event.type === 'done');
  const notices = () => events.filter((event): event is Extract<ChatEvent, { type: 'notice' }> => event.type === 'notice').map((event) => event.text);
  const said = () => events.filter((event): event is Extract<ChatEvent, { type: 'delta' }> => event.type === 'delta').map((event) => event.text).join('');
  const ready = async () => { await settle(); update({ sessionUpdate: 'available_commands_update', availableCommands: commands.map((name) => ({ name, description: name })) }); };
  return { stream, events, prompts, turns, update, say, answer, done, notices, said, ready, settle };
}

describe('a message written while Hermes works', () => {
  it('joins the running turn with /steer, hides Hermes’ line saying so, and the reply ends once', async () => {
    const chat = hermes(); await chat.ready();
    chat.stream.send('Fix the tests', []); chat.say('Looking');
    chat.stream.send('  Also the docs  ', []);
    expect(chat.prompts.map((prompt) => prompt.text)).toEqual(['Fix the tests', '/steer Also the docs']);
    chat.say(`${HERMES_STEER.taken}Also the docs\n`, ''); await chat.answer(1);
    chat.say(' at both'); await chat.answer(0);
    expect(chat.said()).toBe('Looking at both');
    expect(chat.done()).toEqual([{ type: 'done', isError: false, error: null }]);
    expect(chat.prompts).toHaveLength(2);
  });
  it('waits until the turn has said something, so Hermes knows the turn it joins', async () => {
    const chat = hermes(); await chat.ready();
    chat.stream.send('One', []); chat.stream.send('Two', []);
    expect(chat.prompts.map((prompt) => prompt.text)).toEqual(['One']);
    chat.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking' } });
    expect(chat.prompts.map((prompt) => prompt.text)).toEqual(['One', '/steer Two']);
  });
  it('sends a message with images, a command or one behind them as the next turn, together, and says so', async () => {
    const chat = hermes(); await chat.ready();
    chat.stream.send('One', []); chat.say('Working');
    chat.stream.send('See this', [{ mediaType: 'image/png', data: 'AAAA' }]); chat.stream.send('And this', []); chat.stream.send('/compress', []);
    expect(chat.prompts).toHaveLength(1);
    expect(chat.notices()).toEqual(['Hermes Agent takes this message once its reply ends (it adds only text to a reply under way).', 'Hermes Agent takes this message once its reply ends.']);
    await chat.answer(0);
    expect(chat.done()).toEqual([]);
    expect(chat.prompts[1]).toMatchObject({ text: 'See this\n\nAnd this\n\n/compress', images: 1 });
    await chat.answer(1); expect(chat.done()).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('sends a message Hermes refused to add as the next turn', async () => {
    const chat = hermes(); await chat.ready();
    chat.stream.send('One', []); chat.say('Working'); chat.stream.send('Two', []);
    await chat.answer(1, { error: { code: -32603, message: 'unsupported_control' } });
    await chat.answer(0);
    expect(chat.prompts.map((prompt) => prompt.text)).toEqual(['One', '/steer Two', 'Two']);
    await chat.answer(2); expect(chat.done()).toHaveLength(1);
  });
  it('shows and counts the turn Hermes ran a message as when there was no turn left to join', async () => {
    const chat = hermes(); await chat.ready();
    chat.stream.send('One', []); chat.say('First'); chat.stream.send('Two', []);
    await chat.answer(0, { result: { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10 } } });
    expect(chat.done()).toEqual([]);
    chat.say('Second', 'm-2');
    await chat.answer(1, { result: { stopReason: 'end_turn', usage: { inputTokens: 250, outputTokens: 30 } } });
    expect(chat.said()).toBe('FirstSecond');
    expect(chat.events.filter((event) => event.type === 'agent-usage').map((event) => (event as Extract<ChatEvent, { type: 'agent-usage' }>).tokens)).toEqual([{ input: 100, output: 10, cached: 0, cacheWrite: 0, reasoning: null }, { input: 150, output: 20, cached: 0, cacheWrite: 0, reasoning: null }]);
    expect(chat.done()).toEqual([{ type: 'done', isError: false, error: null }]);
  });
  it('says that the reply goes on in another turn for a message the turn did not take, and not for one it took', async () => {
    for (const how of ['taken', 'refused', 'no turn left']) {
      const chat = hermes(); await chat.ready(); let onward = 0; chat.stream.onward = () => { onward++; };
      chat.stream.send('One', []); chat.say('Working'); chat.stream.send('Two', []);
      if (how === 'taken') { chat.say(`${HERMES_STEER.taken}Two\n`, ''); await chat.answer(1); } else if (how === 'refused') await chat.answer(1, { error: { code: -32603, message: 'unsupported_control' } });
      expect(onward, `${how}, while the turn runs`).toBe(0); await chat.answer(0); expect(onward, how).toBe(how === 'taken' ? 0 : 1); expect(chat.done(), how).toHaveLength(how === 'taken' ? 1 : 0);
    }
  });
  it('never sends again a message whose own turn failed once the turn before it had ended', async () => {
    const chat = hermes(); await chat.ready();
    chat.stream.send('One', []); chat.say('Working'); chat.stream.send('Two', []);
    await chat.answer(0); await chat.answer(1, { error: { code: -32603, message: 'admitted_turn_failed' } });
    expect(chat.prompts).toHaveLength(2); expect(chat.done()).toEqual([{ type: 'done', isError: true, error: 'Hermes Agent: admitted_turn_failed' }]);
  });
  it('after Stop, goes on with a message the turn did not take, and says a message it took may be lost', async () => {
    const chat = hermes(); await chat.ready();
    chat.stream.send('One', []); chat.say('Working'); chat.stream.send('Two', []);
    chat.say(`${HERMES_STEER.taken}Two\n`, ''); await chat.answer(1);
    chat.stream.send('Three', [{ mediaType: 'image/png', data: 'AAAA' }]);
    chat.stream.interrupt(); await chat.answer(0, { result: { stopReason: 'cancelled' } });
    expect(chat.notices().slice(1)).toEqual(['Hermes Agent may not have read the message you sent during its reply. Send it again if it is not answered.', 'Stopped. Hermes Agent goes on with the message you sent since.']);
    expect(chat.prompts.at(-1)).toMatchObject({ text: 'Three', images: 1 }); expect(chat.done()).toEqual([]);
  });
  it('ends the turn for Hermes’ record when the message left for the next turn starts none', async () => {
    // An image-only message to a Hermes without images: it ends at once, with no turn.
    const chat = hermes(undefined, false); await chat.ready();
    chat.stream.send('One', []); chat.say('Working'); chat.stream.send('', [{ mediaType: 'image/png', data: 'AAAA' }]);
    await chat.answer(0);
    expect(chat.prompts).toHaveLength(1); expect(chat.done()).toEqual([{ type: 'done', isError: true, error: 'Hermes Agent does not take images.' }]);
    expect(chat.turns).toEqual([true, false]);
    // The stream failed while the turn ran: the message left ends with the reason, and so does the turn.
    const failing = hermes(); await failing.ready();
    failing.stream.send('One', []); failing.say('Working'); failing.stream.send('Two', [{ mediaType: 'image/png', data: 'AAAA' }]);
    (failing.stream as unknown as { failed: string }).failed = 'Gone.'; await failing.answer(0);
    expect(failing.done()).toEqual([{ type: 'done', isError: true, error: 'Gone.' }]); expect(failing.turns).toEqual([true, false]);
  });
  it('waits for the next turn when Hermes does not list /steer (an older Hermes)', async () => {
    const chat = hermes(['compress']); await chat.ready();
    chat.stream.send('One', []); chat.say('Working'); chat.stream.send('Two', []);
    expect(chat.prompts).toHaveLength(1);
    await chat.answer(0); expect(chat.prompts.map((prompt) => prompt.text)).toEqual(['One', 'Two']);
  });
});
