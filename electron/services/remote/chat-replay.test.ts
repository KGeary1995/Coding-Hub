import { describe, expect, it } from 'vitest';
import { KEPT_THUMBNAIL_DATA, KEPT_THUMBNAIL_MESSAGES, SUBAGENT_REPLAY_STEPS, type ChatEvent } from '../../../shared/chat';
import { CHAT_REPLAY_BYTES, CHAT_REPLAY_EVENTS, ChatReplayBuffer, forFollowers, forWindow } from './chat-replay';

describe('chat replay', () => {
  it('keeps a run’s last events within the count and size limits, folding streamed text and old table states', () => {
    const buffer = new ChatReplayBuffer();
    for (let index = 0; index < CHAT_REPLAY_EVENTS + 50; index++) buffer.record({ sessionId: 's', runId: 'r', event: { type: 'notice', text: `n${index}` } });
    const kept = buffer.take('s').events; expect(kept).toHaveLength(CHAT_REPLAY_EVENTS); expect(kept[0]).toEqual({ type: 'notice', text: 'n50' });
    for (let index = 0; index < 5; index++) buffer.record({ sessionId: 's', runId: 'r', event: { type: 'notice', text: 'x'.repeat(600 * 1024) } });
    expect(JSON.stringify(buffer.take('s').events).length).toBeLessThanOrEqual(CHAT_REPLAY_BYTES + 100);
    // A new run starts a new thread.
    buffer.record({ sessionId: 's', runId: 'r2', event: { type: 'delta', messageId: 'm', text: 'a' } });
    buffer.record({ sessionId: 's', runId: 'r2', event: { type: 'delta', messageId: 'm', text: 'b' } });
    expect(buffer.take('s')).toEqual({ sessionId: 's', runId: 'r2', events: [{ type: 'delta', messageId: 'm', text: 'ab' }] });
    buffer.record({ sessionId: 's', runId: 'r2', event: { type: 'table', table: null } });
    buffer.record({ sessionId: 's', runId: 'r2', event: { type: 'assistant', messageId: 'm', blocks: [{ type: 'text', text: 'ab' }] } });
    buffer.record({ sessionId: 's', runId: 'r2', event: { type: 'table', table: null } });
    expect(buffer.take('s').events.map((event) => event.type)).toEqual(['assistant', 'table']);
    expect(buffer.take('other')).toEqual({ sessionId: 'other', runId: null, events: [] });
  });
  it('counts a streamed reply’s size piece by piece, as its JSON would be', () => {
    const buffer = new ChatReplayBuffer();
    for (let index = 0; index < 2000; index++) buffer.record({ sessionId: 's', runId: 'r', event: { type: 'delta', messageId: 'm', text: index % 2 ? 'a "quoted"\n' : 'plain ' } });
    const entry = (buffer as unknown as { sessions: Map<string, { events: { size: number }[]; bytes: number }> }).sessions.get('s')!;
    const json = JSON.stringify(buffer.take('s').events[0]).length;
    expect(entry.events[0].size).toBe(json); expect(entry.bytes).toBe(json);
  });
  it('trims a long resumed history from its oldest messages', () => {
    const buffer = new ChatReplayBuffer();
    const messages = Array.from({ length: 30 }, (_, index) => ({ role: 'user' as const, text: `${index}`.padEnd(100 * 1024, '.'), images: 0 }));
    buffer.record({ sessionId: 's', runId: 'r', event: { type: 'history', messages, results: {} } });
    const history = buffer.take('s').events[0] as { messages: { text: string }[] };
    expect(history.messages.length).toBeLessThan(30); expect(history.messages.at(-1)!.text.startsWith('29')).toBe(true);
    expect(JSON.stringify(history).length).toBeLessThanOrEqual(1024 * 1024);
  });
  it('gives followers a Round Table’s images as a count, so a table with 3 MB of them leaves the thread before it in place', () => {
    const buffer = new ChatReplayBuffer(); const image = { mediaType: 'image/png' as const, data: 'A'.repeat(3 * 1024 * 1024) };
    buffer.record({ sessionId: 's', runId: 'r', event: { type: 'notice', text: 'earlier' } });
    const table = { partner: { sessionId: 'p', runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false, kind: 'hierarchy' as const,
      chain: { step: 'implementing' as const, task: 't', plan: '', report: '', reviewRound: 0, finalRound: 0, verdict: null, note: '', images: [image] }, waiting: 'w', waitingImages: [image, image] };
    const envelope = { sessionId: 's', runId: 'r', event: { type: 'table' as const, table } }; const sent = forFollowers(envelope); buffer.record(sent);
    expect(buffer.take('s').events.map((event) => event.type)).toEqual(['notice', 'table']); expect(JSON.stringify(sent).length).toBeLessThan(2000);
    expect(sent.event).toMatchObject({ table: { waiting: 'w', waitingImageCount: 2, chain: { task: 't' } } }); expect(table.chain.images).toHaveLength(1); expect(table.waitingImages).toHaveLength(2);
    const plain = { sessionId: 's', runId: 'r', event: { type: 'table' as const, table: null } }; expect(forFollowers(plain)).toBe(plain);
  });
  it('leaves a discussion table’s catch-up notes out for followers (only the owning window saves them)', () => {
    const table = { partner: { sessionId: 'p', runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false, missed: [{ session: 'p', notes: ['x'.repeat(40_000)] }] };
    const sent = forFollowers({ sessionId: 's', runId: 'r', event: { type: 'table', table } });
    expect(sent.event).toMatchObject({ table: { phase: 'idle' } }); expect((sent.event as { table: object }).table).not.toHaveProperty('missed');
  });
  it('keeps each subagent’s last steps, and no more than a third of the replay for them all, so the conversation stays', () => {
    const buffer = new ChatReplayBuffer(); const record = (event: Parameters<ChatReplayBuffer['record']>[0]['event']) => buffer.record({ sessionId: 's', runId: 'r', event });
    record({ type: 'notice', text: 'the conversation' });
    for (let index = 0; index < 50; index++) record({ type: 'subagent', parentId: 'a', index, step: { kind: 'text', text: `a${index}` } });
    record({ type: 'subagent', parentId: 'b', index: 0, step: { kind: 'text', text: 'b0' } });
    const steps = (parentId: string) => buffer.take('s').events.flatMap((event) => event.type === 'subagent' && event.parentId === parentId ? [event.index] : []);
    expect(steps('a')).toEqual(Array.from({ length: SUBAGENT_REPLAY_STEPS }, (_, index) => 30 + index)); expect(steps('b')).toEqual([0]);
    for (let parent = 0; parent < 20; parent++) for (let index = 0; index < SUBAGENT_REPLAY_STEPS; index++) record({ type: 'subagent', parentId: `p${parent}`, index, step: { kind: 'text', text: 'x' } });
    const kept = buffer.take('s').events; expect(kept.filter((event) => event.type === 'subagent')).toHaveLength(CHAT_REPLAY_EVENTS / 3);
    expect(kept[0]).toEqual({ type: 'notice', text: 'the conversation' }); expect(kept.at(-1)).toMatchObject({ parentId: 'p19', index: SUBAGENT_REPLAY_STEPS - 1 });
  });
  it('keeps the thumbnails of the newest messages with images for a phone that opens the chat later, and counts the rest', () => {
    const buffer = new ChatReplayBuffer(); const record = (event: ChatEvent) => buffer.record({ sessionId: 's', runId: 'r', event });
    const url = (tag: string) => `data:image/jpeg;base64,${tag}`;
    record({ type: 'history', messages: [{ role: 'user', text: 'old', images: 1, thumbnails: [url('H0')] }, { role: 'user', text: 'newer', images: 1, thumbnails: [url('H1')] }], results: {} });
    for (let index = 0; index < KEPT_THUMBNAIL_MESSAGES; index++) record({ type: 'user', text: `m${index}`, images: 2, thumbnails: [url(`A${index}`), url(`B${index}`)], remote: true });
    const events = buffer.take('s').events; const users = events.filter((event) => event.type === 'user');
    // The newest KEPT_THUMBNAIL_MESSAGES keep theirs; the history's go first, its count stays.
    expect(users.every((event) => event.type === 'user' && event.thumbnails?.length === 2)).toBe(true);
    expect(events[0]).toEqual({ type: 'history', messages: [{ role: 'user', text: 'old', images: 1 }, { role: 'user', text: 'newer', images: 1 }], results: {} });
    record({ type: 'user', text: 'latest', images: 1, thumbnails: [url('Z')] });
    const after = buffer.take('s').events.filter((event) => event.type === 'user');
    expect(after[0]).toEqual({ type: 'user', text: 'm0', images: 2, remote: true }); expect(after.at(-1)).toMatchObject({ thumbnails: [url('Z')] });
    // Something that is not the host's thumbnail (a linked computer on another version) is dropped.
    record({ type: 'user', text: 'odd', images: 1, thumbnails: ['https://example.com/a.png'] });
    expect(buffer.take('s').events.at(-1)).toEqual({ type: 'user', text: 'odd', images: 1 });
  });
  it('keeps thumbnails within KEPT_THUMBNAIL_DATA, outside the replay’s byte budget so they do not push the conversation out', () => {
    const buffer = new ChatReplayBuffer(); const record = (event: ChatEvent) => buffer.record({ sessionId: 's', runId: 'r', event });
    const big = `data:image/jpeg;base64,${'A'.repeat(150 * 1024)}`;
    record({ type: 'notice', text: 'the conversation' });
    for (let index = 0; index < 3; index++) record({ type: 'user', text: `m${index}`, images: 10, thumbnails: Array(10).fill(big), remote: true });
    const events = buffer.take('s').events; expect(events[0]).toEqual({ type: 'notice', text: 'the conversation' });
    const data = events.reduce((sum, event) => sum + (event.type === 'user' ? (event.thumbnails ?? []).reduce((total, item) => total + item.length, 0) : 0), 0);
    expect(data).toBeLessThanOrEqual(KEPT_THUMBNAIL_DATA); expect(events.map((event) => event.type === 'user' ? event.thumbnails?.length ?? 0 : -1)).toEqual([-1, 0, 0, 10]);
    // A resumed history far over KEPT_THUMBNAIL_DATA keeps every message: only the older thumbnails are left out.
    const resumed = new ChatReplayBuffer();
    resumed.record({ sessionId: 's', runId: 'r', event: { type: 'history', messages: Array.from({ length: 4 }, (_, index) => ({ role: 'user' as const, text: `h${index}`, images: 10, thumbnails: Array(10).fill(big) })), results: {} } });
    const history = resumed.take('s').events[0];
    expect(history.type === 'history' && history.messages.map((message) => message.role === 'user' ? message.thumbnails?.length ?? 0 : -1)).toEqual([0, 0, 0, 10]);
  });
  it('sends the owning window no thumbnails of a message it sent itself', () => {
    const own = { sessionId: 's', runId: 'r', event: { type: 'user' as const, text: 'here', images: 1, thumbnails: ['data:image/jpeg;base64,QQ=='] } };
    expect(forWindow(own).event).toEqual({ type: 'user', text: 'here', images: 1 }); expect(own.event.thumbnails).toHaveLength(1);
    const phone = { ...own, event: { ...own.event, remote: true as const } }; expect(forWindow(phone)).toBe(phone);
  });
});

describe('the command list in the replay', () => {
  it('keeps only the latest one, which can be tens of kilobytes, among the events a phone is sent when it opens a chat', () => {
    const buffer = new ChatReplayBuffer(); const commands = (name: string) => ({ sessionId: 's', runId: 'r', event: { type: 'commands' as const, commands: [{ name, description: 'x', source: 'claude' as const }] } });
    buffer.record(commands('first')); buffer.record({ sessionId: 's', runId: 'r', event: { type: 'notice', text: 'hello' } }); buffer.record(commands('second'));
    const events = buffer.take('s').events; expect(events.filter((event) => event.type === 'commands')).toEqual([commands('second').event]); expect(events.at(-1)).toEqual(commands('second').event); expect(events).toHaveLength(2);
  });
});
