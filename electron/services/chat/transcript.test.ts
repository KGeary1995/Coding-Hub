import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEPT_THUMBNAIL_DATA, KEPT_THUMBNAIL_MESSAGES } from '../../../shared/chat';
import { chatHistory, chatText, geminiHistory, resumedHistory, taskHistory, writtenReplies } from './transcript';
import { withInstructions } from '../../../shared/bot-chat';
import { field, writeGeminiConversation } from './gemini-conversation.fixture';

/** transcript.ts READ_LIMIT: the most read after a task's prompt. */
const READ_BYTES = 8 * 1024 * 1024;
const file = (lines: unknown[]) => { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-')); const target = path.join(directory, 'conversation.jsonl'); fs.writeFileSync(target, lines.map((line) => JSON.stringify(line)).join('\n') + '\n'); return target; };

describe('chat transcripts', () => {
  it('reads a resumed Claude conversation: messages, merged reply blocks, tool results, without the CLI\'s own context', () => {
    const history = chatHistory('claude', file([
      { type: 'mode', mode: 'default' },
      { type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } },
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Look at this' }, { type: 'image', source: {} }] } },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'thinking', thinking: 'hmm' }] } },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Running it.' }] } },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a.txt', is_error: false }] } },
      { type: 'assistant', isSidechain: true, message: { id: 'side', content: [{ type: 'text', text: 'subagent' }] } },
      'not json',
    ]));
    expect(history.messages).toEqual([
      { role: 'user', text: 'Look at this', images: 1 },
      { role: 'assistant', messageId: 'm1', blocks: [{ type: 'thinking', text: 'hmm' }, { type: 'text', text: 'Running it.' }, { type: 'tool', id: 't1', name: 'Bash', input: { command: 'ls' } }] },
    ]);
    expect(history.results).toEqual({ t1: { text: 'a.txt', isError: false, image: false } });
  });
  it('reads a resumed Codex conversation, leaving out the context it adds to the first message', () => {
    const history = chatHistory('codex', file([
      { type: 'session_meta', payload: { id: 't', cwd: '/p' } },
      { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…</environment_context>' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:' }, { type: 'input_text', text: 'Fix it' }] } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"command":["ls"]}' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'a.txt' } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', id: 'r1', content: [{ type: 'output_text', text: 'Done.' }] } },
    ]));
    expect(history.messages).toEqual([
      { role: 'user', text: 'Fix it', images: 1 },
      { role: 'assistant', messageId: 'c1', blocks: [{ type: 'tool', id: 'c1', name: 'shell', input: { command: ['ls'] } }] },
      { role: 'assistant', messageId: 'r1', blocks: [{ type: 'text', text: 'Done.' }] },
    ]);
    expect(history.results.c1).toMatchObject({ text: 'a.txt' });
  });
  it('gives the images of a resumed conversation’s newest messages thumbnails, counting the rest and those it could not draw', async () => {
    const drawn: string[][] = [];
    const draw = async (images: { mediaType: string; data: string }[]) => { drawn.push(images.map((image) => `${image.mediaType} ${image.data}`)); return images.flatMap((image) => image.data === 'BAD' ? [] : [`data:image/jpeg;base64,${image.data}`]); };
    const claudeImage = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
    const asked = (index: number, ...images: unknown[]) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `m${index}` }, ...images] } });
    const lines = [...Array.from({ length: KEPT_THUMBNAIL_MESSAGES + 1 }, (_, index) => asked(index, claudeImage(`I${index}`))), asked(90, claudeImage('BAD'), claudeImage('OK')), asked(91, { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } })];
    const history = await resumedHistory('claude', file(lines), draw);
    const users = history.messages.filter((message) => message.role === 'user');
    // The newest KEPT_THUMBNAIL_MESSAGES messages with images that could be read; an image kept by address is only counted.
    expect(drawn).toHaveLength(KEPT_THUMBNAIL_MESSAGES); expect(drawn[0]).toEqual(['image/png BAD', 'image/png OK']);
    expect(users.at(-1)).toEqual({ role: 'user', text: 'm91', images: 1 });
    expect(users.at(-2)).toEqual({ role: 'user', text: 'm90', images: 2, thumbnails: ['data:image/jpeg;base64,OK'] });
    expect(users[0]).toEqual({ role: 'user', text: 'm0', images: 1 }); expect(users[1]).toEqual({ role: 'user', text: 'm1', images: 1 });
    expect(users[2]).toEqual({ role: 'user', text: 'm2', images: 1, thumbnails: ['data:image/jpeg;base64,I2'] });
    // A Codex rollout keeps its images as data URLs.
    const codex = await resumedHistory('codex', file([{ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD' }, { type: 'input_image', image_url: 'data:' }, { type: 'input_text', text: 'Fix it' }] } }]), draw);
    expect(codex.messages).toEqual([{ role: 'user', text: 'Fix it', images: 2, thumbnails: ['data:image/jpeg;base64,QUJD'] }]); expect(drawn.at(-1)).toEqual(['image/jpeg QUJD']);
    // Without a drawer (a search through past conversations), nothing is drawn.
    expect(chatHistory('claude', file(lines)).messages.some((message) => message.role === 'user' && message.thumbnails)).toBe(false);
  });
  it('keeps a resumed conversation’s thumbnails within KEPT_THUMBNAIL_DATA, newest first', async () => {
    const big = 'A'.repeat(Math.ceil(KEPT_THUMBNAIL_DATA / 2.5));
    const lines = [0, 1, 2].map((index) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `m${index}` }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } }] } }));
    const history = await resumedHistory('claude', file(lines), async () => [`data:image/jpeg;base64,${big}`]);
    expect(history.messages.map((message) => message.role === 'user' && message.thumbnails ? message.thumbnails.length : 0)).toEqual([0, 1, 1]);
  });
  it('reads a long task from its own prompt, past the window a resumed chat shows, across pieces and multi-byte text', async () => {
    const said = (text: string, id: string) => ({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } });
    const target = file([
      { type: 'user', message: { role: 'user', content: 'Task t-00000001: Earlier.' } }, said('Old reply', 'm0'),
      { type: 'user', message: { role: 'user', content: 'Task t-0000abcd: Long task.\n\nDetails' } },
      ...Array.from({ length: 450 }, (_, index) => said('é'.repeat(10000) + index, `m${index + 1}`)), said('All done.\nTASK COMPLETE', 'last'),
    ]);
    expect(fs.statSync(target).size).toBeGreaterThan(8 * 1024 * 1024);
    expect(chatHistory('claude', target).messages.some((message) => message.role === 'user' && message.text.includes('Task t-0000abcd:'))).toBe(false);
    const history = await taskHistory('claude', target, 'Task t-0000abcd:');
    // The prompt, then only the end of what followed (the reply is at the end): not 9 MB of messages each time Tasks looks.
    expect(history?.messages[0]).toEqual({ role: 'user', text: 'Task t-0000abcd: Long task.\n\nDetails', images: 0 }); expect(history?.messages).toHaveLength(201); expect(history?.results).toEqual({});
    expect(history?.messages.at(-1)).toEqual({ role: 'assistant', messageId: 'last', blocks: [{ type: 'text', text: 'All done.\nTASK COMPLETE' }] });
    expect(history?.messages.slice(1, -1).every((message) => message.role === 'assistant' && message.blocks[0].type === 'text' && /^é{10000}\d+$/.test(message.blocks[0].text))).toBe(true);
    expect(JSON.stringify(history).length).toBeLessThan(READ_BYTES);
    // It ends where the next task was sent, also when that is far past the task's own prompt.
    const next = file([
      { type: 'user', message: { role: 'user', content: 'Task t-0000abcd: First.' } }, ...Array.from({ length: 900 }, (_, index) => said('x'.repeat(10000) + index, `a${index}`)), said('Mine.\nTASK COMPLETE', 'mine'),
      { type: 'user', message: { role: 'user', content: 'Task t-0000beef: Second.' } }, said('Theirs.\nTASK COMPLETE', 'theirs'),
    ]);
    const first = await taskHistory('claude', next, 'Task t-0000abcd:');
    expect(first?.messages[0]).toMatchObject({ role: 'user', text: 'Task t-0000abcd: First.' }); expect(first?.messages.at(-1)).toEqual({ role: 'assistant', messageId: 'mine', blocks: [{ type: 'text', text: 'Mine.\nTASK COMPLETE' }] });
    expect((await taskHistory('claude', next, 'Task t-0000beef:'))?.messages.map((message) => message.role === 'user' ? message.text : message.messageId)).toEqual(['Task t-0000beef: Second.', 'theirs']);
    // A mark only the agent quoted is not the task's prompt; a mark nobody sent is not found.
    expect(await taskHistory('claude', file([said('I saw Task t-0000ffff: in the log', 'q')]), 'Task t-0000ffff:')).toBeNull();
    expect((await taskHistory('codex', file([{ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Task t-00000002: Fix.' }] } }, { type: 'response_item', payload: { type: 'message', role: 'assistant', id: 'r', content: [{ type: 'output_text', text: 'Fixed.' }] } }]), 'Task t-00000002:'))?.messages).toEqual([{ role: 'user', text: 'Task t-00000002: Fix.', images: 0 }, { role: 'assistant', messageId: 'r', blocks: [{ type: 'text', text: 'Fixed.' }] }]);
    expect(await taskHistory('claude', path.join(os.tmpdir(), 'missing-transcript.jsonl'), 'Task t-00000003:')).toBeNull();
  });
  it('gives an agent’s last replies whole, with every folder each was written in', () => {
    const long = 'x'.repeat(60_000) + 'end'; const said = (cwd: string | undefined, text: string, id: string, more = {}) => ({ type: 'assistant', cwd, message: { id, content: [{ type: 'text', text }] }, ...more });
    const claude = file([{ type: 'user', cwd: '/a', message: { role: 'user', content: 'Hi' } }, said('/a', 'first', '1'), said('/a', long, '2'), said('/b', 'more', '2'), { type: 'assistant', cwd: '/b', message: { id: '3', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'tool_use', id: 't', name: 'Bash', input: {} }] } }, said('/b', 'a helper', '4', { isSidechain: true }), said('/b', 'from b', '5'), said(undefined, 'nowhere', '6'), said('/a', 'half', '7'), said(undefined, 'known', '7')]);
    expect(writtenReplies('claude', claude, 10)).toEqual([{ text: 'first', folders: ['/a'] }, { text: `${long}\nmore`, folders: ['/a', '/b'] }, { text: 'from b', folders: ['/b'] }, { text: 'nowhere', folders: [] }, { text: 'half\nknown', folders: [] }]); expect(writtenReplies('claude', claude, 2).map((reply) => reply.text)).toEqual(['nowhere', 'half\nknown']);
    const codex = (text: string) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });
    expect(writtenReplies('codex', file([codex('before'), { type: 'session_meta', payload: { cwd: '/a' } }, codex('in a'), { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'move' }] } }, { type: 'turn_context', payload: { cwd: '/b' } }, codex('in b'), { type: 'turn_context', payload: {} }, codex('lost')]), 10)).toEqual([{ text: 'before', folders: [] }, { text: 'in a', folders: ['/a'] }, { text: 'in b', folders: ['/b'] }, { text: 'lost', folders: [] }]);
    expect(writtenReplies('claude', '/nowhere/at/all.jsonl', 3)).toEqual([]);
  });
  it('writes the conversation as text for the run\'s saved output', () => {
    expect(chatText({ type: 'user', text: 'two\nlines', images: 2 })).toBe('\r\n› two\r\nlines [2 images]\r\n');
    expect(chatText({ type: 'assistant', messageId: 'm', blocks: [{ type: 'thinking', text: 'x' }, { type: 'text', text: 'Hi' }, { type: 'tool', id: 't', name: 'Bash', input: {} }] })).toBe('\r\nHi\r\n  ⏺ Bash\r\n');
    expect(chatText({ type: 'delta', messageId: 'm', text: 'H' })).toBe('');
    expect(chatText({ type: 'done', isError: true, error: 'Interrupted.' })).toBe('\r\nInterrupted.\r\n');
  });
});

/** Each test writes a real SQLite conversation (250 steps in one): longer than the 5 s default on a busy Windows runner. */
describe('Gemini conversations', { timeout: 60_000 }, () => {
  const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-transcript-'));
  it('reads what the person typed and what Gemini replied, thought and ran, not its tools\' output or agy\'s own messages', () => {
    const file = writeGeminiConversation(home(), [
      // A slash command's expansion is a part of its own (field 3 → 2), not text; the text as typed is field 2.
      { input: '/plan Make it fast', parts: [' Make it fast'], images: 2 },
      { thinking: 'Looking at the code.', tools: [{ id: 'call_1', name: 'read_file', input: '{"Path":"C:/a.ts"}' }, { id: 'call_2', name: 'run_command', input: 'not json' }] },
      { toolOutput: 'what the command printed' }, { agentMessage: '[Message] a reminder from agy' },
      { reply: 'Done: it is fast now.', thinking: 'Wrapping up.' },
      // A step compacted by agy keeps only its parts.
      { parts: ['Second ', 'question'] },
      { raw: Uint8Array.from([0xff, 0xff, 0xff]), kind: 15 }, { raw: field(1, 14), kind: 14 }, { reply: '' },
    ]);
    expect(geminiHistory(file)).toEqual([
      { role: 'user', text: '/plan Make it fast', images: 2 },
      { role: 'assistant', messageId: 'step-1', blocks: [{ type: 'thinking', text: 'Looking at the code.' }, { type: 'tool', id: 'call_1', name: 'read_file', input: { Path: 'C:/a.ts' } }, { type: 'tool', id: 'call_2', name: 'run_command', input: { input: 'not json' } }] },
      { role: 'assistant', messageId: 'step-4', blocks: [{ type: 'thinking', text: 'Wrapping up.' }, { type: 'text', text: 'Done: it is fast now.' }] },
      { role: 'user', text: 'Second question', images: 0 },
    ]);
    expect(chatHistory('gemini', file)).toEqual({ type: 'history', messages: geminiHistory(file), results: {} });
  });
  it('keeps the latest messages and cuts long texts, and gives null for a file it cannot read', () => {
    const file = writeGeminiConversation(home(), Array.from({ length: 250 }, (_, index) => index % 2 ? { reply: `Reply ${index}` } : { input: index === 248 ? 'é'.repeat(30000) : `Prompt ${index}` }));
    const history = chatHistory('gemini', file); expect(history.messages).toHaveLength(200); expect(history.messages.at(-1)).toMatchObject({ messageId: 'step-249' });
    expect(history.messages.at(-2)).toEqual({ role: 'user', text: 'é'.repeat(20000), images: 0 });
    expect(geminiHistory(path.join(home(), 'missing.db'))).toBeNull();
    const notDatabase = path.join(home(), 'conversation.db'); fs.writeFileSync(notDatabase, 'not a database'); expect(geminiHistory(notDatabase)).toBeNull();
    expect(chatHistory('gemini', notDatabase)).toEqual({ type: 'history', messages: [], results: {} });
  });
  it('leaves out the instructions Trace put ahead of a bot\'s message, however long, and nothing the person wrote', () => {
    const long = `You are Gem.\n${'x'.repeat(30000)}\n[End of your instructions]\nand more`; const quoted = `Why does it say ${withInstructions('You are Gem.', 'Hi')}?`;
    const file = writeGeminiConversation(home(), [{ input: withInstructions(long, 'Hello') }, { parts: [withInstructions(long, 'From its parts')] }, { input: quoted }]);
    expect(geminiHistory(file)).toEqual([{ role: 'user', text: 'Hello', images: 0 }, { role: 'user', text: 'From its parts', images: 0 }, { role: 'user', text: quoted, images: 0 }]);
  });
  it('writes nothing beside agy\'s file, which can be a write-ahead-log database at rest', () => {
    const root = home(); const file = writeGeminiConversation(root, [{ input: 'Hello' }], undefined, true);
    expect(geminiHistory(file)).toEqual([{ role: 'user', text: 'Hello', images: 0 }]);
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  });
});
