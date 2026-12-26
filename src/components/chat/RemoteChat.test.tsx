import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoundTableState } from '../../../shared/chat';
// Server rendering reads a store's initial state, so the threads come from this stand-in.
let threads: Record<string, unknown> = {};
vi.mock('../../state/chat-store', async (actual) => ({ ...(await actual<typeof import('../../state/chat-store')>()), EMPTY_THREAD: null, useChatStore: (select: (state: { threads: Record<string, unknown> }) => unknown) => select({ threads }), chatAnswered: () => {}, chatSuggestionUsed: () => {} }));
const { RemoteChat } = await import('./RemoteChat'); const { listenInto } = await import('../../runtime/dictation');
const { tableSeatIds } = await import('./seat-view');
const { joinsReply } = await import('./ChatParts');

const table: RoundTableState = { kind: 'hierarchy', partner: { sessionId: 'rev', runId: 'r', engine: 'codex' }, planner: { sessionId: 'plan', runId: 'p', engine: 'claude' }, driver: 'claude', rounds: 2, round: 1, phase: 'answering', agreed: false,
  chain: { step: 'reviewing', task: 'Add a footer', plan: '1. Edit', report: '', reviewRound: 1, finalRound: 0, verdict: null, note: '' } };
const said = (id: string, order: number, text: string) => ({ kind: 'assistant' as const, id, order, blocks: [{ type: 'text' as const, text }], streaming: '' });

describe('a hierarchy Round Table on the phone and other computers', () => {
  it('shows the planner’s messages with the builder’s and the reviewer’s, labelled, under the steps bar', () => {
    threads = {
      lead: { runId: 'l', items: [said('b1', 2, 'Built the footer.')], results: {}, busy: false, model: null, table },
      plan: { runId: 'p', items: [{ kind: 'user', id: 'u', order: 0, text: '[Step: plan] …', images: [], at: '' }, said('p1', 1, 'Plan: 1. Edit page.html')], results: {}, busy: false, model: null },
      rev: { runId: 'r', items: [said('r1', 3, 'Reviewing now.')], results: {}, busy: true, model: null },
    };
    const follow = vi.fn(() => () => {});
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} follow={follow} />);
    expect(html).toContain('Round Table · hierarchy'); expect(html).toContain('Codex reviewing (round 1 of 2)');
    // In order: planner, builder, reviewer; Trace's prompt to the planner stays out.
    expect(html.indexOf('Plan: 1. Edit page.html')).toBeLessThan(html.indexOf('Built the footer.')); expect(html.indexOf('Built the footer.')).toBeLessThan(html.indexOf('Reviewing now.'));
    expect(html).not.toContain('[Step: plan]'); expect(html).toContain('Claude · Planner'); expect(html).toContain('Claude · Builder'); expect(html).toContain('Codex · Reviewer');
    expect(html).not.toContain('Models');
  });
  it('shows Codex’s challenge to the plan as the reviewer’s message, and the challenge step on the bar', () => {
    const challenging: RoundTableState = { ...table, chain: { ...table.chain!, step: 'challenging' } };
    threads = {
      lead: { runId: 'l', items: [], results: {}, busy: false, model: null, table: challenging },
      plan: { runId: 'p', items: [said('p1', 1, 'Plan: 1. Edit page.html')], results: {}, busy: false, model: null },
      rev: { runId: 'r', items: [{ kind: 'user', id: 'u', order: 0, text: '[Step: challenge the plan] …', images: [], at: '' }, said('r1', 2, 'CHALLENGE high — misses mobile')], results: {}, busy: true, model: null },
    };
    const follow = vi.fn(() => () => {});
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} follow={follow} />);
    expect(html).toContain('Codex challenging the plan…'); expect(html).toContain('Codex · Reviewer'); expect(html).toContain('CHALLENGE high — misses mobile');
    expect(html).not.toContain('[Step: challenge the plan]'); expect(html).toMatch(/Codex: [A-Z][a-z-]+…/); expect(html).not.toMatch(/gemini/i);
  });
});


describe('a Round Table with several seats on the phone and other computers', () => {
  const seat = (id: string, engine: 'claude' | 'codex', extra: object = {}) => ({ sessionId: id, runId: `run-${id}`, engine, ...extra });
  const discussion: RoundTableState = { partner: { sessionId: 'b', runId: 'run-b', engine: 'codex' }, driver: 'claude', driverSeat: 'lead', rounds: 2, round: 1, phase: 'discussing', agreed: false, seats: [seat('lead', 'claude'), seat('b', 'codex'), seat('c', 'claude', { name: 'Tester' }), seat('d', 'codex')] };
  it('merges every seat’s messages with its name, says all agents, and counts every busy seat as working', () => {
    threads = {
      lead: { runId: 'l', items: [said('l1', 1, 'I will edit.')], results: {}, busy: false, model: null, table: discussion },
      b: { runId: 'b', items: [said('b1', 2, 'Looks fine.')], results: {}, busy: true, model: null },
      c: { runId: 'c', items: [{ kind: 'user', id: 'u', order: 0, text: 'Trace prompt', images: [], at: '' }, said('c1', 3, 'Missing a test.')], results: {}, busy: true, model: null },
      d: { runId: 'd', items: [{ kind: 'permission', id: 'ask', order: 4, toolName: 'Bash', description: '', input: { command: 'ls' }, canAllowEdits: false, answer: null }], results: {}, busy: false, model: null },
    };
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} follow={() => () => {}} />);
    expect(html.indexOf('I will edit.')).toBeLessThan(html.indexOf('Looks fine.')); expect(html.indexOf('Looks fine.')).toBeLessThan(html.indexOf('Missing a test.'));
    expect(html).toContain('Claude Code · Edits files'); expect(html).toContain('Codex · Reviews'); expect(html).toContain('Tester · Reviews'); expect(html).toContain('Codex 2 wants to use Bash'); expect(html).not.toContain('Trace prompt');
    expect(html).toContain('Codex 2: waiting for your answer'); expect(html).not.toContain('aria-label="Stop all agents"'); expect(html).toContain('Stop all'); expect(html).toContain('aria-label="Agent that edits files"'); expect(html).not.toContain('>Seats<');
    expect(html).toContain('placeholder="Message all 4 agents, or start with @name for one"');
  });
  it('shows a suggested reply greyed inside the empty box on its own chat, and none at a Round Table (1.60)', () => {
    const resting = { runId: 'l', items: [said('a1', 1, 'Done.')], results: {}, busy: false, model: null, suggestion: { text: 'Now add a test.', by: { model: 'gpt-6-luna', tokens: 24119 } } };
    threads = { lead: resting };
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="codex" running send={async () => {}} />);
    expect(html).toContain('chat-suggestion'); expect(html).toContain('Now add a test.'); expect(html).toContain('24,119 tokens, counted in this chat&#x27;s usage');
    // In the box's own frame, right after it, in the place of the box's hint; the words are not the box's text, so Send stays off.
    expect(html).toMatch(/<div class="chat-input-box suggested"><textarea[^>]*placeholder=""[^>]*><\/textarea><div class="chat-suggestion">/); expect(html).toMatch(/aria-label="Send" disabled=""/);
    threads = { lead: { ...resting, table } };
    expect(renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="codex" running send={async () => {}} follow={() => () => {}} />)).not.toContain('chat-suggestion');
    threads = { lead: { ...resting, busy: true } };
    const busy = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="codex" running send={async () => {}} />);
    expect(busy).not.toContain('chat-suggestion'); expect(busy).toContain('<div class="chat-input-box"><textarea');
  });
  it('lists every other seat to follow, and none for a chat that leads no table', () => {
    expect(tableSeatIds(discussion, 'lead')).toEqual(['b', 'c', 'd']); expect(tableSeatIds({ ...discussion, seats: undefined }, 'lead')).toEqual(['b']);
  });
});

describe('images on the phone and other computers', () => {
  it('shows the thumbnails of a message sent from any device, each opening the image viewer, and the count of those it has none of', () => {
    const url = 'data:image/jpeg;base64,QQ==';
    threads = { lead: { runId: 'l', items: [{ kind: 'user', id: 'u1', order: 1, text: 'from the phone', images: [url, url], at: '' }, { kind: 'user', id: 'u2', order: 2, text: 'older\n[1 image]', images: [], at: '' }], results: {}, busy: false, model: null } };
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} />);
    expect(html.match(new RegExp(`<img src="${url}"`, 'g'))).toHaveLength(2);
    expect(html).toContain('aria-label="Enlarge image 1"'); expect(html).toContain('aria-label="Enlarge image 2"'); expect(html).toContain('[1 image]');
  });
});

describe('writing while the agent works', () => {
  it('keeps Send on during the reply of Claude, Codex and Hermes Agent, not of Gemini or another custom agent', () => {
    expect([joinsReply('claude'), joinsReply('codex'), joinsReply('custom', 'hermes')]).toEqual([true, true, true]);
    expect([joinsReply('gemini'), joinsReply('custom', 'fake-acp'), joinsReply('custom')]).toEqual([false, false, false]);
  });
});

describe('the phone’s microphone', () => {
  it('starts again after dictation could not start: the stop of a start that already ended is not kept', () => {
    let starts = 0; let fails = true;
    class Fake { onresult = () => {}; onerror = () => {}; onend = () => {}; start() { starts++; if (fails) throw new Error('busy'); } stop() {} }
    vi.stubGlobal('window', { SpeechRecognition: Fake }); vi.stubGlobal('navigator', { language: 'en-US' });
    try {
      // The button's own press: stop when something is kept, else start.
      const slot: { current: (() => void) | null } = { current: null }; const ended: string[] = [];
      const press = () => { if (slot.current) { slot.current(); return; } listenInto(slot, () => {}, (failure) => ended.push(failure)); };
      press(); expect(ended).toEqual(['Dictation could not start. Try again.']); expect(slot.current).toBeNull();
      fails = false; press(); expect(starts).toBe(2); expect(slot.current).toBeTypeOf('function'); expect(ended).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('a chat on a watch-only phone', () => {
  const line = 'This phone can watch only. Allow it to start and stop agents in Settings → Phone and computers on the computer.';
  const asked = { kind: 'permission' as const, id: 'p1', order: 2, toolName: 'Bash', description: 'Run the tests', input: { command: 'npm test' }, canAllowEdits: false, answer: null };
  it('shows the line instead of the message box, and no Allow or Deny on a request', () => {
    threads = { lead: { runId: 'l', items: [said('a1', 1, 'Running the tests.'), asked], results: {}, busy: true, model: null } };
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} watchOnly={line} />);
    expect(html).toContain(`<p class="chat-watch-only" role="note">${line}</p>`); expect(html).not.toContain('chat-composer'); expect(html).not.toContain('>Allow<'); expect(html).not.toContain('>Deny<');
    expect(html).toContain('wants to use Bash');
  });
  it('keeps them for a phone that may run agents, and for another computer’s tab', () => {
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} />);
    expect(html).toContain('chat-composer'); expect(html).toContain('>Allow<'); expect(html).not.toContain('chat-watch-only');
  });
});

describe('a Round Table on a watch-only phone', () => {
  const line = 'This phone can watch only. Allow it to start and stop agents in Settings → Phone and computers on the computer.';
  it('shows its bar with every control turned off and the line saying why, instead of buttons that press to nothing', () => {
    threads = { lead: { runId: 'l', items: [], results: {}, busy: false, model: null, table }, plan: { runId: 'p', items: [], results: {}, busy: false, model: null }, rev: { runId: 'r', items: [], results: {}, busy: false, model: null } };
    const html = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} follow={() => () => {}} watchOnly={line} />);
    expect(html).toContain('<fieldset class="table-locked" disabled="" aria-describedby="table-watch-only">'); expect(html).toContain(`<p id="table-watch-only" class="chat-watch-only">${line}</p>`);
    const open = renderToStaticMarkup(<RemoteChat sessionId="lead" runId="l" engine="claude" running send={async () => {}} follow={() => () => {}} />);
    expect(open).not.toContain('table-locked');
  });
});
