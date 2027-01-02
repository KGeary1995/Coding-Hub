import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ChatThread, applyChatEvent, chatAnswered, chatSuggestionUsed, chatEnded, chatFailed, chatNotice, chatSent, chatStarted, chatWithdrawn, chatWorking, chatDrafts, chatWaiting, holdMessage, retryMessage, retryRemote, seatOwner, STOPPED, flushChatDeltas, forgetChatsExcept, forgetLinkedChatsExcept, useChatStore } from './chat-store';
import { workingText } from '../components/chat/ChatParts';

const items = () => useChatStore.getState().threads.s.items;
const event = (value: Parameters<typeof applyChatEvent>[0]['event']) => applyChatEvent({ sessionId: 's', runId: 'r', event: value });

describe('chat threads', () => {
  beforeEach(() => { useChatStore.setState({ threads: {} }); chatStarted('s', 'r', false); });
  it('clears effort when resuming and rejects updates for the previous run', () => {
    const ready = { type: 'ready' as const, conversationId: 'c', model: 'gpt-6.3-astra', effort: 'High' };
    event(ready);
    expect(useChatStore.getState().threads.s.effort).toBe('High');
    chatStarted('s', 'next', true, 'Codex', true); event(ready);
    expect(useChatStore.getState().threads.s.effort).toBeUndefined();
  });
  it('keeps a suggested reply while the chat rests, until it is used, a message is sent or a turn starts (1.60)', () => {
    const suggestion = () => useChatStore.getState().threads.s.suggestion ?? null;
    event({ type: 'suggestion', text: 'Now add a test.', by: { model: 'gpt-6-luna', tokens: 24119 } });
    expect(suggestion()).toEqual({ text: 'Now add a test.', by: { model: 'gpt-6-luna', tokens: 24119 } });
    chatSuggestionUsed('s'); expect(suggestion()).toBeNull();
    event({ type: 'suggestion', text: 'Again.' }); chatSent('s', 'Something else', []); expect(suggestion()).toBeNull();
    // One that comes while a reply is under way is already out of date.
    event({ type: 'suggestion', text: 'Late.' }); expect(suggestion()).toBeNull();
    event({ type: 'done', isError: false, error: null }); event({ type: 'suggestion', text: 'Next.' }); expect(suggestion()?.text).toBe('Next.');
    event({ type: 'user', text: 'from the phone', images: 0, remote: true }); expect(suggestion()).toBeNull();
    event({ type: 'done', isError: false, error: null }); event({ type: 'suggestion', text: 'Next.' });
    event({ type: 'delta', messageId: 'm', text: 'Hel' }); flushChatDeltas('s'); expect(suggestion()).toBeNull();
  });
  it('shows a message sent from a phone or another computer, but not a message sent from this window twice', () => {
    chatSent('s', 'from here', []);
    applyChatEvent({ sessionId: 's', runId: 'r', event: { type: 'user', text: 'from here', images: 0 } });
    applyChatEvent({ sessionId: 's', runId: 'r', event: { type: 'user', text: 'from the phone', images: 0, remote: true } });
    const thread = useChatStore.getState().threads.s;
    expect(thread.items.filter((item) => item.kind === 'user').map((item) => (item as { text: string }).text)).toEqual(['from here', 'from the phone']);
    expect(thread.busy).toBe(true);
  });
  it('shows the images of a message sent from a phone or another computer as the host’s thumbnails, or how many there were', () => {
    const url = (tag: string) => `data:image/jpeg;base64,${tag}`;
    event({ type: 'user', text: 'look', images: 2, thumbnails: [url('QQ=='), url('Qg==')], remote: true });
    // None could be made (an image the computer could not read), or a linked computer on another version sent none.
    event({ type: 'user', text: 'and this', images: 3, remote: true });
    event({ type: 'user', text: '', images: 1, remote: true });
    // Only one of three drawn; and what is not the host's thumbnail (an address, a script) is never shown.
    event({ type: 'user', text: 'partly', images: 3, thumbnails: [url('QQ=='), 'https://example.com/a.png', 'javascript:alert(1)'], remote: true });
    const users = items().filter((item) => item.kind === 'user');
    expect(users).toMatchObject([
      { text: 'look', images: [url('QQ=='), url('Qg==')] }, { text: 'and this\n[3 images]', images: [] }, { text: '[1 image]', images: [] },
      { text: 'partly\n[2 more images]', images: [url('QQ==')] },
    ]);
  });
  it('shows a resumed conversation’s images as the thumbnails the computer made of them, counting those it has none of', () => {
    useChatStore.setState({ threads: {} }); chatStarted('s', 'r', true);
    event({ type: 'history', messages: [{ role: 'user', text: 'old', images: 1 }, { role: 'user', text: 'new', images: 1, thumbnails: ['data:image/jpeg;base64,QQ=='] }], results: {} });
    expect(items().filter((item) => item.kind === 'user')).toMatchObject([{ text: 'old\n[1 image]', images: [] }, { text: 'new', images: ['data:image/jpeg;base64,QQ=='] }]);
  });
  it('leaves a hierarchy table’s builder at rest when a phone gives the table a task (it goes to the planner first)', () => {
    event({ type: 'table', table: { kind: 'hierarchy' } as never });
    event({ type: 'user', text: 'build the thing', images: 0, remote: true });
    expect(useChatStore.getState().threads.s.busy).toBe(false);
    expect(items().at(-1)).toMatchObject({ kind: 'user', text: 'build the thing' });
  });
  it('shows a table at work from an @name turn for another seat, before that seat has written anything', () => {
    const seats = [{ sessionId: 's', runId: 'r', engine: 'claude' }, { sessionId: 'p', runId: 'r2', engine: 'codex' }];
    chatStarted('p', 'r2', false);
    chatSent('s', '@Codex run the tests', [], false);
    event({ type: 'table', table: { seats, phase: 'answering' } as never });
    const thread = () => useChatStore.getState().threads;
    // The lead is not answering, and Codex is reasoning and running commands with no text yet: Stop must still show.
    expect(thread().s.busy).toBe(false); expect(thread().p.busy).toBe(false);
    expect(chatWorking(thread().s, [thread().p])).toBe(true);
    expect(workingText([], null, true)).toBe('The Round Table: Working…');
    event({ type: 'table', table: { seats, phase: 'idle' } as never });
    expect(chatWorking(thread().s, [thread().p])).toBe(false);
    // A chat with no table is at work only while it replies.
    expect(chatWorking({ ...thread().s, table: null }, [])).toBe(false);
  });
  it('leaves a discussion table’s lead at rest when a phone writes to another seat only, and busy when it writes to it', () => {
    event({ type: 'table', table: { seats: [{ sessionId: 's', runId: 'r', engine: 'claude' }, { sessionId: 'p', runId: 'r2', engine: 'codex' }] } as never });
    event({ type: 'user', text: '@Codex is this safe?', images: 0, remote: true });
    expect(useChatStore.getState().threads.s.busy).toBe(false);
    event({ type: 'user', text: '@Claude and you?', images: 0, remote: true });
    expect(useChatStore.getState().threads.s.busy).toBe(true);
  });
  it('keeps a reply under way working when a message sent during it is refused, and ends a message’s own working state', () => {
    chatSent('s', 'go', []); event({ type: 'delta', messageId: 'm', text: 'Working' }); flushChatDeltas();
    chatSent('s', '@Nobody hi', [], false); chatFailed('s', 'No seat is called @Nobody.', false);
    expect(useChatStore.getState().threads.s.busy).toBe(true); expect(items().at(-1)).toMatchObject({ kind: 'notice', error: true });
    event({ type: 'done', isError: false, error: null }); chatSent('s', 'again', []); chatFailed('s', 'Not delivered.');
    expect(useChatStore.getState().threads.s.busy).toBe(false);
    // A message Trace tries again later leaves the thread.
    const id = chatSent('s', '/compact', []); chatWithdrawn('s', id); expect(items().some((item) => item.kind === 'user' && item.text === '/compact')).toBe(false);
  });
  it('takes a refused message out of the thread with its reason, so sending it again shows it once', () => {
    const first = chatSent('s', 'fix it', []); chatFailed('s', 'The agent is busy.', true, first);
    const again = chatSent('s', 'fix it', []); chatFailed('s', 'Still busy.', true, again); chatSent('s', 'fix it', []);
    expect(items().filter((item) => item.kind === 'user').map((item) => item.kind === 'user' && item.text)).toEqual(['fix it']);
    expect(items().filter((item) => item.kind === 'notice').map((item) => item.kind === 'notice' && item.text)).toEqual(['The agent is busy.', 'Still busy.']);
  });
  it('streams a reply, then merges the per-block messages Claude sends under one id', () => {
    chatSent('s', 'hello', [{ mediaType: 'image/png', data: 'AAAA' }]);
    expect(items()[0]).toMatchObject({ kind: 'user', text: 'hello', images: ['data:image/png;base64,AAAA'] });
    expect(useChatStore.getState().threads.s.busy).toBe(true);
    event({ type: 'delta', messageId: 'm1', text: 'Hel' }); event({ type: 'delta', messageId: 'm1', text: 'lo' }); flushChatDeltas();
    expect(items()[1]).toMatchObject({ kind: 'assistant', streaming: 'Hello', blocks: [] });
    event({ type: 'assistant', messageId: 'm1', blocks: [{ type: 'thinking', text: 'hmm' }] });
    event({ type: 'assistant', messageId: 'm1', blocks: [{ type: 'text', text: 'Hello' }] });
    event({ type: 'assistant', messageId: 'm1', blocks: [{ type: 'tool', id: 't1', name: 'Bash', input: { command: 'ls' } }] });
    event({ type: 'assistant', messageId: 'm1', blocks: [{ type: 'tool', id: 't1', name: 'Bash', input: { command: 'ls' } }] });
    expect(items()).toHaveLength(2);
    expect(items()[1]).toMatchObject({ streaming: '', blocks: [{ type: 'thinking' }, { type: 'text', text: 'Hello' }, { type: 'tool', id: 't1' }] });
    event({ type: 'tool-result', toolUseId: 't1', text: 'a.txt', isError: false, image: false });
    expect(useChatStore.getState().threads.s.results.t1).toEqual({ text: 'a.txt', isError: false, image: false });
    event({ type: 'done', isError: false, error: null });
    expect(useChatStore.getState().threads.s.busy).toBe(false);
  });
  it('tracks approvals, keeps an interrupted reply, and ignores events from an older run', () => {
    event({ type: 'permission', requestId: 'p1', toolName: 'Write', description: 'notes.txt', input: {}, canAllowEdits: true });
    chatAnswered('s', 'p1', true);
    expect(items()[0]).toMatchObject({ kind: 'permission', answer: 'allowed' });
    event({ type: 'permission', requestId: 'p2', toolName: 'Bash', description: '', input: {}, canAllowEdits: false });
    event({ type: 'delta', messageId: 'm2', text: 'partial' });
    event({ type: 'done', isError: true, error: 'Interrupted by the person.' });
    expect(items().find((item) => item.kind === 'assistant')).toMatchObject({ blocks: [{ type: 'text', text: 'partial' }], streaming: '' });
    expect(items().at(-1)).toMatchObject({ kind: 'notice', error: true, text: 'Interrupted by the person.' });
    chatEnded('s');
    expect(items().find((item) => item.kind === 'permission' && item.id === 'p2')).toMatchObject({ answer: 'closed' });
    applyChatEvent({ sessionId: 's', runId: 'old', event: { type: 'notice', text: 'stale' } });
    expect(items().some((item) => item.kind === 'notice' && item.text === 'stale')).toBe(false);
  });
  it('closes a reply Claude started by itself when it is told the reply ended, as it closes any reply', () => {
    // No message was sent: the reply's text arriving is what shows the chat as working.
    event({ type: 'delta', messageId: 'm1', text: 'The release is ' }); event({ type: 'delta', messageId: 'm1', text: 'published.' }); flushChatDeltas();
    expect(useChatStore.getState().threads.s.busy).toBe(true);
    event({ type: 'settled' });
    const thread = useChatStore.getState().threads.s;
    expect(thread.busy).toBe(false);
    // Its streamed text is kept as the reply, and no error line is added.
    expect(thread.items.at(-1)).toMatchObject({ kind: 'assistant', streaming: '', blocks: [{ type: 'text', text: 'The release is published.' }] });
    expect(thread.items.some((item) => item.kind === 'notice' && item.error)).toBe(false);
  });
  it('starts a fresh conversation empty and keeps a resumed one with a note', () => {
    chatSent('s', 'first', []);
    chatStarted('s', 'r2', true);
    expect(items().map((item) => item.kind)).toEqual(['user', 'notice']);
    chatStarted('s', 'r3', false);
    expect(items()).toEqual([]);
  });
  it('frees the conversations of channels removed from the workspace', () => {
    chatStarted('gone', 'r2', false); chatSent('gone', 'hi', [{ mediaType: 'image/png', data: 'AAAA' }]);
    forgetChatsExcept(['s']); expect(Object.keys(useChatStore.getState().threads)).toEqual(['s']);
  });
  it('frees the unsent message of a channel removed, and keeps the others’', () => {
    chatDrafts.set('s', { text: 'still writing', images: [] }); chatDrafts.set('gone', { text: 'never sent', images: [] });
    forgetChatsExcept(['s']); expect([...chatDrafts.keys()]).toEqual(['s']); chatDrafts.clear();
  });
  it('keeps a linked computer’s threads when this computer’s channels change, and frees them once that computer goes', () => {
    chatStarted('pc-2:remote', 'r9', false); chatNotice('pc-2:remote', 'from the other computer');
    forgetChatsExcept(['s']); expect(Object.keys(useChatStore.getState().threads).sort()).toEqual(['pc-2:remote', 's']);
    forgetLinkedChatsExcept(['pc-2']); expect(Object.keys(useChatStore.getState().threads).sort()).toEqual(['pc-2:remote', 's']);
    forgetLinkedChatsExcept([]); expect(Object.keys(useChatStore.getState().threads)).toEqual(['s']);
  });
  it('gathers streamed text and draws it once a frame, before anything that follows it', () => {
    let updates = 0; const stop = useChatStore.subscribe(() => { updates++; });
    for (let piece = 0; piece < 50; piece++) event({ type: 'delta', messageId: 'm', text: 'x' });
    expect(updates).toBe(0); expect(items()).toEqual([]);
    flushChatDeltas(); expect(updates).toBe(1); expect(items()[0]).toMatchObject({ kind: 'assistant', streaming: 'x'.repeat(50) });
    event({ type: 'delta', messageId: 'm', text: '!' }); event({ type: 'notice', text: 'after' }); stop();
    expect(items().map((item) => item.kind)).toEqual(['assistant', 'notice']); expect(items()[0]).toMatchObject({ streaming: 'x'.repeat(50) + '!' });
    event({ type: 'delta', messageId: 'm2', text: 'old run' }); chatStarted('s', 'r2', false); flushChatDeltas();
    expect(items()).toEqual([]);
  });
  it('updates the thread at most once a frame while a reply streams faster than the screen draws', () => {
    flushChatDeltas(); vi.useFakeTimers();
    const frames = new Map<number, FrameRequestCallback>(); let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    let drawn = 0; const screen = setInterval(() => { drawn++; const due = [...frames.values()]; frames.clear(); for (const callback of due) callback(0); }, 16);
    let updates = 0; const stop = useChatStore.subscribe(() => { updates++; });
    try {
      for (let second = 0; second < 3; second++) {
        updates = 0; drawn = 0;
        for (let piece = 0; piece < 500; piece++) { event({ type: 'delta', messageId: 'm', text: 'x' }); vi.advanceTimersByTime(2); }
        expect(updates).toBeGreaterThan(0); expect(updates).toBeLessThanOrEqual(drawn);
      }
      vi.advanceTimersByTime(200); expect(items()[0]).toMatchObject({ streaming: 'x'.repeat(1500) });
    } finally { stop(); clearInterval(screen); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
  it('closes an approval left open when its reply ends', () => {
    event({ type: 'permission', requestId: 'p', toolName: 'Bash', description: 'ls', input: {}, canAllowEdits: false });
    event({ type: 'done', isError: true, error: 'Interrupted.' });
    expect(items().find((item) => item.kind === 'permission')).toMatchObject({ answer: 'closed' });
  });
  it('shows a resumed conversation\'s earlier messages, unless the thread still shows the conversation', () => {
    useChatStore.setState({ threads: {} }); chatStarted('s', 'r', true);
    event({ type: 'history', messages: [{ role: 'user', text: 'hi', images: 1 }, { role: 'assistant', messageId: 'm', blocks: [{ type: 'tool', id: 't', name: 'Bash', input: {} }] }], results: { t: { text: 'ok', isError: false, image: false } } });
    expect(items().map((item) => item.kind)).toEqual(['user', 'assistant', 'notice']); expect(items()[0]).toMatchObject({ text: 'hi\n[1 image]' });
    expect(useChatStore.getState().threads.s.results.t).toMatchObject({ text: 'ok' });
    event({ type: 'history', messages: [{ role: 'user', text: 'again', images: 0 }], results: {} }); expect(items()).toHaveLength(3);
    event({ type: 'user', text: 'new', images: 0 }); expect(items()).toHaveLength(3);
  });
  it('shows a chat taken up in the middle of a reply as working, with or without earlier messages, until that reply ends', () => {
    const busy = () => useChatStore.getState().threads.s.busy;
    useChatStore.setState({ threads: {} }); chatStarted('s', 'r', true);
    event({ type: 'history', messages: [{ role: 'user', text: 'hi', images: 0 }], results: {}, working: true }); expect(busy()).toBe(true);
    event({ type: 'done', isError: false, error: null }); expect(busy()).toBe(false);
    useChatStore.setState({ threads: {} }); chatStarted('s', 'r', true);
    event({ type: 'history', messages: [], results: {}, working: true }); expect(busy()).toBe(true); expect(items().map((item) => item.kind)).toEqual(['notice']);
  });
  it('keeps what a request says of where it runs, what more it asks for and the tool’s own name, for its card', () => {
    const asked = (requestId: string, more: object) => event({ type: 'permission', requestId, toolName: 'Shell', description: '', input: { command: 'ls' }, canAllowEdits: false, ...more });
    asked('p1', { beyond: true, folders: ['/etc'], tool: 'Bash' }); asked('p2', {});
    expect(items().find((item) => item.id === 'p1')).toMatchObject({ beyond: true, folders: ['/etc'], tool: 'Bash' }); expect(items().find((item) => item.id === 'p2')).not.toHaveProperty('beyond'); expect(items().find((item) => item.id === 'p2')).not.toHaveProperty('folders');
  });
  it('shows a question answered in another window as answered, with its answers; a Skip or a closed one without (after 1.62.0)', () => {
    const asked = (requestId: string) => event({ type: 'permission', requestId, toolName: 'AskUserQuestion', description: '', input: { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }] }] }, canAllowEdits: false });
    const card = (id: string) => items().find((item) => item.kind === 'permission' && item.id === id) as Extract<ReturnType<typeof items>[number], { kind: 'permission' }>;
    asked('q1'); event({ type: 'permission-done', requestId: 'q1', answers: { 'Which colour?': 'Red' } });
    expect(card('q1')).toMatchObject({ answer: 'allowed', answers: { 'Which colour?': 'Red' } });
    // Answered here: the window marks it as the host's event did, and keeps the answers.
    chatAnswered('s', 'q1', true); expect(card('q1').answers).toEqual({ 'Which colour?': 'Red' });
    asked('q2'); chatAnswered('s', 'q2', false); event({ type: 'permission-done', requestId: 'q2' }); expect(card('q2')).toMatchObject({ answer: 'denied' }); expect(card('q2').answers).toBeUndefined();
    asked('q3'); event({ type: 'permission-done', requestId: 'q3' }); expect(card('q3').answer).toBe('closed');
    // From an older or newer Trace: answers that are not text are left out.
    asked('q4'); event({ type: 'permission-done', requestId: 'q4', answers: 'Red' } as unknown as Parameters<typeof event>[0]); expect(card('q4').answer).toBe('closed');
  });
  it('keeps the thread when a linked computer\'s newer Trace sends an event type this version does not know', () => {
    event({ type: 'assistant', messageId: 'm', blocks: [{ type: 'text', text: 'Hello' }] });
    const before = useChatStore.getState().threads.s;
    event({ type: 'some-newer-event' } as unknown as Parameters<typeof event>[0]);
    expect(useChatStore.getState().threads.s).toBe(before);
    event({ type: 'notice', text: 'later' });
    expect(items().map((item) => item.kind)).toEqual(['assistant', 'notice']);
  });
  it('keeps an approval the agent still waits on after its reply, and ends tool calls that got no result (T3 Code checklist)', () => {
    event({ type: 'assistant', messageId: 'a1', blocks: [{ type: 'tool', id: 't1', name: 'Bash', input: { command: 'ls' } }, { type: 'tool', id: 't2', name: 'Read', input: {} }] });
    event({ type: 'tool-result', toolUseId: 't2', text: 'ok', isError: false, image: false });
    event({ type: 'permission', requestId: 'p1', toolName: 'Bash', description: 'ls', input: {}, canAllowEdits: false });
    event({ type: 'permission', requestId: 'p2', toolName: 'Bash', description: 'pwd', input: {}, canAllowEdits: false });
    event({ type: 'done', isError: false, error: null, open: ['p2'] });
    const answers = items().filter((item) => item.kind === 'permission').map((item) => (item as { answer: unknown }).answer);
    expect(answers).toEqual(['closed', null]);
    const results = useChatStore.getState().threads.s.results;
    expect(results.t1).toEqual({ text: '', isError: false, image: false, ended: true }); expect(results.t2).toMatchObject({ text: 'ok' });
    // A result that comes later (a background task) still replaces it; the run's end ends what is left.
    event({ type: 'tool-result', toolUseId: 't1', text: 'late', isError: false, image: false }); expect(useChatStore.getState().threads.s.results.t1).toMatchObject({ text: 'late' });
    event({ type: 'assistant', messageId: 'a2', blocks: [{ type: 'tool', id: 't3', name: 'Bash', input: {} }] }); chatEnded('s');
    expect(useChatStore.getState().threads.s.results.t3).toMatchObject({ ended: true });
  });
  describe('subagents', () => {
    const agents = () => useChatStore.getState().threads.s.agents ?? {};
    const step = (parentId: string, index: number, text = `step ${index}`) => event({ type: 'subagent', parentId, index, step: { kind: 'text', text } });
    it('keeps each subagent’s steps apart, under its Agent call, and ends it with its call’s result', () => {
      step('a', 0); step('b', 0); step('a', 1);
      expect(agents().a).toEqual({ steps: [{ kind: 'text', text: 'step 0' }, { kind: 'text', text: 'step 1' }], first: 0, ended: false });
      expect(agents().b.steps).toHaveLength(1);
      // A subagent's own steps are not the agent's messages.
      expect(items()).toEqual([]);
      event({ type: 'tool-result', toolUseId: 'a', text: 'report', isError: false, image: false });
      expect(agents().a.ended).toBe(true); expect(agents().b.ended).toBe(false);
      // A background subagent's call returned as it started: a later step shows it at work again.
      step('a', 2); expect(agents().a.ended).toBe(false);
    });
    it('keeps a subagent’s last 200 steps, counting those before, and does not add a step twice', () => {
      for (let index = 0; index < 250; index++) step('a', index);
      expect(agents().a.steps).toHaveLength(200); expect(agents().a.first).toBe(50); expect(agents().a.steps[0]).toEqual({ kind: 'text', text: 'step 50' });
      step('a', 120, 'again'); expect(agents().a.steps.at(-1)).toEqual({ kind: 'text', text: 'step 249' });
      // A phone that joins late gets the last steps only: the count starts where they do.
      chatStarted('s', 'r', false); step('c', 180); expect(agents().c).toMatchObject({ first: 180, steps: [{ text: 'step 180' }] });
      // A kind of step a newer linked computer might send is left out.
      event({ type: 'subagent', parentId: 'c', index: 181, step: { kind: 'plan' } as never }); expect(agents().c.steps).toHaveLength(1);
    });
    it('ends every subagent when the reply or the run ends, keeping the thread object when none runs', () => {
      step('a', 0); step('b', 0); event({ type: 'done', isError: false, error: null });
      expect(Object.values(agents()).map((agent) => agent.ended)).toEqual([true, true]);
      const before = agents(); event({ type: 'settled' }); expect(agents()).toBe(before);
      step('a', 1); chatEnded('s'); expect(agents().a.ended).toBe(true);
    });
  });
});

describe('Send again after a reply that ended in an error', () => {
  const png = { mediaType: 'image/png' as const, data: 'AAAA' };
  beforeEach(() => { useChatStore.setState({ threads: {} }); });
  it('sends exactly the message that reply answered, with its images, even one without words', () => {
    chatSent('s', 'first', []); chatSent('s', '', [png]); chatFailed('s', 'The reply failed.');
    expect(retryMessage(useChatStore.getState().threads.s.items)).toEqual({ text: '', images: [png] });
  });
  it('offers nothing when the thread does not end in that error, or the message went back in the box', () => {
    chatSent('s', 'hello', []); expect(retryMessage(useChatStore.getState().threads.s.items)).toBeNull();
    const sent = chatSent('s', 'second', []); chatFailed('s', 'Not delivered.', true, sent);
    expect(retryMessage(useChatStore.getState().threads.s.items)).toBeNull();
  });
  it('offers nothing for a message whose images are another device’s thumbnails', () => {
    const said = { kind: 'user' as const, id: 'u', text: 'look', images: ['data:image/png;base64,AAAA'], at: '' }; const failed = { kind: 'notice' as const, id: 'n', text: 'failed', error: true };
    expect(retryMessage([said, failed])).toBeNull(); expect(retryMessage([{ ...said, whole: true as const }, failed])).toEqual({ text: 'look', images: [png] });
  });
});

describe('the 1.72 audit fixes in the thread store', () => {
  beforeEach(() => { useChatStore.setState({ threads: {} }); chatStarted('s', 'r', false); });
  it('shows a model or effort that waits for the next message as waiting, until the reply ends or a turn took it', () => {
    event({ type: 'ready', conversationId: 'c', model: 'gpt-6-luna' }); event({ type: 'model', model: 'gpt-6.2-sol', effort: 'low', next: true });
    expect(useChatStore.getState().threads.s).toMatchObject({ model: 'gpt-6.2-sol', effort: 'Low', later: true });
    // Claude's model, answered after its effort, does not say that the effort has begun.
    event({ type: 'model', model: 'gpt-6-sol' }); expect(useChatStore.getState().threads.s.later).toBe(true);
    event({ type: 'done', isError: false, error: null }); expect(useChatStore.getState().threads.s.later).toBe(false);
    event({ type: 'model', effort: 'high', next: true }); event({ type: 'model', effort: 'high', next: false }); expect(useChatStore.getState().threads.s.later).toBe(false);
  });
  it('says a reply the person stopped plainly, not as an error, and offers no Send again for it (I3)', () => {
    chatSent('s', 'build it', []); event({ type: 'done', isError: true, error: STOPPED, stopped: 'you' });
    expect(items().at(-1)).toMatchObject({ kind: 'notice', text: 'Stopped by you.', error: false }); expect(retryMessage(items())).toBeNull();
    // Any other error stays one, with Send again.
    chatSent('s', 'again', []); event({ type: 'done', isError: true, error: 'The API returned 529.' });
    expect(items().at(-1)).toMatchObject({ kind: 'notice', text: 'The API returned 529.', error: true }); expect(retryMessage(items())).toEqual({ text: 'again', images: [] });
  });
  it('says "Stopped by you." only for a Stop the person pressed: Discord\'s and Trace\'s own say so, and a host that does not say is plain (B1)', () => {
    const said = (stopped?: 'you' | 'discord' | 'trace') => { chatSent('s', 'go', []); event({ type: 'done', isError: true, error: STOPPED, ...(stopped ? { stopped } : {}) }); return items().at(-1); };
    expect(said('discord')).toMatchObject({ kind: 'notice', text: 'Stopped from Discord.', error: false });
    expect(said('trace')).toMatchObject({ kind: 'notice', text: 'Stopped.', error: false });
    expect(said()).toMatchObject({ kind: 'notice', text: 'Stopped.', error: false });
    expect(retryMessage(items())).toBeNull();
  });
  it('finds the channel whose Round Table a chat sits at, from one pass kept for each version of the threads (P2)', () => {
    const table = (partner: string, seats: string[] = []) => ({ partner: { sessionId: partner, runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false, ...(seats.length ? { seats: seats.map((sessionId) => ({ sessionId, runId: 'r', engine: 'codex' as const })) } : {}) });
    const empty = { runId: null, items: [], results: {}, busy: false, model: null };
    const threads: Record<string, ChatThread> = { lead: { ...empty, table: table('codex1', ['lead', 'codex1', 'tests']) }, other: { ...empty, table: table('codex2') }, alone: empty };
    expect(seatOwner(threads, 'codex1')).toBe('lead'); expect(seatOwner(threads, 'tests')).toBe('lead'); expect(seatOwner(threads, 'codex2')).toBe('other');
    // The lead is not seated at its own table, and a chat at no table is at none.
    expect(seatOwner(threads, 'lead')).toBeNull(); expect(seatOwner(threads, 'alone')).toBeNull();
  });
});

describe('a message written while Gemini or a custom agent replies (2026-12-19)', () => {
  const image = { mediaType: 'image/png', data: 'AA==' } as never;
  it('is held with the ones written before it, in order, with every image', () => {
    const first = holdMessage(null, 'First', []); expect(first).toEqual({ text: 'First', images: [] });
    expect(holdMessage(first, 'Second', [image])).toEqual({ text: 'First\n\nSecond', images: [image] });
    expect(holdMessage(undefined, '', [image])).toEqual({ text: '', images: [image] });
  });
  it('goes with the channel when it leaves the workspace', () => {
    chatWaiting.set('gone', holdMessage(null, 'x', [])); chatWaiting.set('kept', holdMessage(null, 'y', []));
    forgetChatsExcept(['kept']); expect([...chatWaiting.keys()]).toEqual(['kept']); chatWaiting.clear();
  });
});

describe('Send again on a phone or in another computer’s tab', () => {
  const sent = { text: 'look', images: [{ mediaType: 'image/png' as const, data: 'AAAA' }] };
  const said = (text: string, images: string[] = []) => ({ kind: 'user' as const, id: 'u', text, images, at: '' }); const failed = { kind: 'notice' as const, id: 'n', text: 'failed', error: true };
  it('sends again what this device last sent when the thread ends in that error, though it holds only thumbnails of the images', () => {
    expect(retryRemote([said('look', ['data:image/jpeg;base64,QQ==']), failed], sent)).toBe(sent);
    expect(retryRemote([said('look\n[1 image]'), failed], sent)).toBe(sent);
    const plain = { text: 'again', images: [] }; expect(retryRemote([said('again'), failed], plain)).toBe(plain);
  });
  it('offers nothing for a message from another device, with nothing sent from this one, or when the thread does not end in the error', () => {
    expect(retryRemote([said('someone else'), failed], sent)).toBeNull(); expect(retryRemote([said('look\n[1 image]'), failed], null)).toBeNull();
    expect(retryRemote([said('look\n[1 image]'), failed, said('look\n[1 image]')], sent)).toBeNull();
    expect(retryRemote([said('look\n[1 image]'), { ...failed, withdrawn: true as const }], sent)).toBeNull(); expect(retryRemote([said('look\n[1 image]'), { ...failed, error: false }], sent)).toBeNull();
  });
});

describe('the command list from another computer', () => {
  beforeEach(() => { useChatStore.setState({ threads: {} }); });
  it('keeps only well-formed commands, so a malformed list from a newer Trace cannot break the box', () => {
    chatStarted('pc:s', 'r', false);
    applyChatEvent({ sessionId: 'pc:s', runId: 'r', event: { type: 'commands', commands: [{ name: 'context', description: 'Show usage', source: 'claude' }, { name: 5, description: 'x', source: 'claude' }, { name: 'odd', description: 'x', source: 'elsewhere' }, null, 'text'] as never } });
    expect(useChatStore.getState().threads['pc:s'].commands).toEqual([{ name: 'context', description: 'Show usage', source: 'claude' }]);
    applyChatEvent({ sessionId: 'pc:s', runId: 'r', event: { type: 'commands', commands: 'nope' as never } }); expect(useChatStore.getState().threads['pc:s'].commands).toEqual([]);
  });
});
