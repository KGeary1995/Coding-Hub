import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatBlock } from '../../../shared/chat';
import type { ChatItem, SubagentActivity, ToolResult } from '../../state/chat-store';
import { answeredChoices, followsBottom, Item, type ItemProps, questionAnswer, sameItem, stepLine, TableBar, useWorkingWord, WORKING_WORDS, workingText } from './ChatParts';
import { seatViews } from './seat-view';

const said = (id: string, text: string, streaming = ''): ChatItem => ({ kind: 'assistant', id, blocks: [{ type: 'text', text }], streaming });
const answer = () => () => {}; const view = () => {};
const props = (item: ChatItem, results: Record<string, ToolResult> = {}): ItemProps => ({ item, results, agent: 'Claude', answer, view });

/**
 * There is no DOM here, so this draws the thread as React would decide to: an item is drawn again only when sameItem
 * says its props changed (Item is React.memo with sameItem). Counted per item across a streamed piece.
 */
function redrawn(before: ItemProps[], after: ItemProps[]) { return after.filter((next, index) => !before[index] || !sameItem(before[index], next)).map((next) => next.item.id); }

describe('a chat thread draws again only what changed', () => {
  it('Item is memoized with sameItem', () => {
    expect((Item as unknown as { compare: unknown }).compare).toBe(sameItem);
  });
  it('a streamed piece redraws only the message being streamed, not the settled ones', () => {
    const settled = Array.from({ length: 200 }, (_, index) => said(`m${index}`, `Message **${index}**`));
    const streaming = said('live', '', 'Hel');
    const results = {};
    const before = [...settled, streaming].map((item) => props(item, results));
    // A delta: the store copies the items array and replaces only the streaming item; settled items keep their object.
    const after = [...settled, { ...streaming, streaming: 'Hello' }].map((item) => props(item, results));
    expect(redrawn(before, after)).toEqual(['live']);
  });
  it('a new answer handler on every render would redraw everything, so callers keep it steady', () => {
    const item = said('a', 'Done.');
    expect(sameItem(props(item), { ...props(item), answer: () => () => {} })).toBe(false);
  });
  it('a tool result redraws only the message holding that tool call', () => {
    const tool: ChatBlock = { type: 'tool', id: 't1', name: 'Bash', input: { command: 'ls' } };
    const withTool: ChatItem = { kind: 'assistant', id: 'b', blocks: [tool], streaming: '' };
    const other = said('c', 'Other.');
    const before = { t0: { text: 'old', isError: false, image: false } };
    const after = { ...before, t1: { text: 'files', isError: false, image: false } };
    expect(sameItem(props(other, before), props(other, after))).toBe(true);
    expect(sameItem(props(withTool, before), props(withTool, after))).toBe(false);
  });
});

describe('a message that does not match this version still draws', () => {
  it('a tool call without its input, and a block of an unknown kind, do not stop the thread', () => {
    const odd = { kind: 'assistant', id: 'x', streaming: '', blocks: [{ type: 'tool', id: 't', name: 'Mystery' }, { type: 'diagram', text: 'new' }, { type: 'text', text: 'Still here.' }] } as unknown as ChatItem;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = renderToStaticMarkup(<Item {...props(odd)} />);
    error.mockRestore();
    expect(html).toContain('Mystery'); expect(html).toContain('Still here.'); expect(html).not.toContain('diagram');
  });
  it('an approval whose input is null', () => {
    const asks = { kind: 'permission', id: 'p', toolName: 'Bash', description: 'Run it', input: null, canAllowEdits: false, answer: null } as unknown as ChatItem;
    const html = renderToStaticMarkup(<Item {...props(asks)} />);
    expect(html).toContain('wants to use Bash'); expect(html).toContain('Allow');
  });
});

describe('what a tool call does, in full', () => {
  const asking = (toolName: string, input: Record<string, unknown>, answer: 'allowed' | null = null): ChatItem => ({ kind: 'permission', id: 'p', toolName, description: '', input, canAllowEdits: true, answer });
  it('an approval for an edit shows what it removes and adds, each edit of a MultiEdit, and a new file’s content', () => {
    const edit = renderToStaticMarkup(<Item {...props(asking('Edit', { file_path: '/p/src/a.ts', old_string: 'const a = 1;', new_string: 'const a = 2;' }))} />);
    expect(edit).toContain('<pre>p/src/a.ts</pre>'); expect(edit).toContain('<pre class="removed">const a = 1;</pre><pre class="added">const a = 2;</pre>');
    const many = renderToStaticMarkup(<Item {...props(asking('MultiEdit', { file_path: '/p/b.ts', edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'm', new_string: 'n' }] }))} />);
    expect(many.match(/class="chat-diff"/g)).toHaveLength(2);
    // Shown under another name (Claude's display name): the input decides.
    const write = renderToStaticMarkup(<Item {...props(asking('Create file', { file_path: '/p/new.md', content: '# New\n' }))} />);
    expect(write).toContain('<pre class="added"># New\n</pre>'); expect(write).not.toContain('class="removed"');
  });
  it('a command or a list of file names adds nothing more; the changes fold away once answered', () => {
    expect(renderToStaticMarkup(<Item {...props(asking('Bash', { command: 'npm test' }))} />)).not.toContain('chat-permission-changes');
    expect(renderToStaticMarkup(<Item {...props(asking('File changes', { files: ['a.ts'] }))} />)).not.toContain('chat-permission-changes');
    expect(renderToStaticMarkup(<Item {...props(asking('Edit', { old_string: 'a', new_string: 'b' }, 'allowed'))} />)).toMatch(/class="chat-permission allowed"[\s\S]*chat-permission-changes/);
  });
  it('a Bash card shows its whole command when opened, as its one-line summary cuts it short', () => {
    const command = 'npm run build && node scripts/desktop-smoke.cjs --long-flag value '.repeat(4);
    const call: ChatItem = { kind: 'assistant', id: 'b', blocks: [{ type: 'tool', id: 't', name: 'Bash', input: { command } }], streaming: '' };
    const html = renderToStaticMarkup(<Item {...props(call)} />);
    expect(html).toContain(`<pre class="chat-tool-input">${command.replace(/&/g, '&amp;')}</pre>`);
  });
});

describe('a command or file change from Codex or Gemini CLI', () => {
  const asking = (toolName: string, input: Record<string, unknown>): ChatItem => ({ kind: 'permission', id: 'p', toolName, description: 'Run it', input, canAllowEdits: true, answer: null });
  it('a Shell approval shows its whole command, and a file-change approval the files with their folders', () => {
    const command = 'npm run build && node scripts/remote-smoke.cjs && node scripts/workbench-smoke.cjs && node scripts/design-smoke.cjs --long';
    expect(command.length).toBeGreaterThan(120);
    expect(renderToStaticMarkup(<Item {...props(asking('Shell', { command }))} />)).toContain(`<pre>${command.replace(/&/g, '&amp;')}</pre>`);
    expect(renderToStaticMarkup(<Item {...props(asking('File changes', { files: ['/p/src/a.ts', '/p/docs/b.md'] }))} />)).toContain('<pre>/p/src/a.ts\n/p/docs/b.md</pre>');
  });
  it('offers Codex’s session-wide allow to a Codex seat whatever its name, and Claude’s to a Claude seat named Codex', () => {
    const draw = (agent: string, engine: 'claude' | 'codex') => renderToStaticMarkup(<Item {...props(asking('Shell', { command: 'ls' }))} agent={agent} engine={engine} />);
    expect(draw('Reviewer', 'codex')).toContain('Allow for this session'); expect(draw('Reviewer', 'codex')).not.toContain('Allow edits this run');
    expect(draw('Codex', 'claude')).toContain('Allow edits this run');
    // Without a seat (an older caller), the name decides as before.
    expect(renderToStaticMarkup(<Item {...props(asking('Shell', { command: 'ls' }))} agent="Codex" />)).toContain('Allow for this session');
  });
});

describe('answering an approval', () => {
  it('asks for the handler when the person answers, not when the card is drawn', () => {
    const sent: string[] = []; let run = 'first';
    const answerFor = vi.fn((id: string) => (allow: boolean) => { sent.push(`${run}:${id}:${allow}`); });
    const asks: ChatItem = { kind: 'permission', id: 'p', toolName: 'Bash', description: '', input: {}, canAllowEdits: false, answer: null };
    const draw = (Item as unknown as { type: (props: ItemProps) => ReactElement<{ answer: (allow: boolean) => void }> }).type;
    const card = draw({ ...props(asks), answer: answerFor });
    expect(answerFor).not.toHaveBeenCalled();
    run = 'second'; card.props.answer(true);
    expect(sent).toEqual(['second:p:true']);
  });
});

describe('a Round Table message waiting to go', () => {
  it('says how many images it carries, also on a phone or linked computer, which gets only the count', () => {
    const table = { partner: { sessionId: 'p', runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'discussing' as const, agreed: false, waiting: 'Also the docs.' };
    const bar = (extra: object) => renderToStaticMarkup(<TableBar leadEngine="claude" table={{ ...table, ...extra }} busy={false} onRequest={() => {}} />);
    expect(bar({ waitingImageCount: 2 })).toContain(' + 2 images');
    expect(bar({ waitingImages: [{ mediaType: 'image/png', data: 'AA==' }] })).toContain(' + 1 image');
    expect(bar({})).not.toContain('image');
  });
});


describe('a Round Table bar and its token counts', () => {
  const table = { partner: { sessionId: 'p', runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false };
  const counted = (lead: number, partner: number) => seatViews(table, 'claude').map((seat, index) => ({ ...seat, tokens: index ? partner : lead }));
  it('names who is making the changes in a part of its own, so a narrow tile can take the name out and keep the status on its line', () => {
    const html = renderToStaticMarkup(<TableBar leadEngine="claude" table={{ ...table, phase: 'acting' as const }} busy onRequest={() => {}} />);
    expect(html).toMatch(/<span class="table-status" aria-live="polite"><span class="table-acting-who">[^<]+ <\/span><span class="table-acting-what">making the changes<\/span><\/span>/);
    // Any other state is its plain words.
    expect(renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy={false} onRequest={() => {}} />)).toContain('<span class="table-status" aria-live="polite">Your turn</span>');
  });
  it('shows a seat whose usage is not measured yet as a dash, and keeps 0 for a counted zero', () => {
    const seats = [...counted(12_400, 0), { ...counted(0, 0)[1], id: 'g', engine: 'gemini' as const, name: 'Gemini CLI', working: 'Gemini CLI', colour: 'gemini' as const, tokens: null }];
    const html = renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy={false} seats={seats} onRequest={() => {}} />);
    expect(html).toMatch(/<b class="seat-text-codex">Codex 0<\/b> · <b class="seat-text-gemini">Gemini CLI —<\/b>/);
    expect(html).toContain('Gemini CLI — (—: not measured yet)');
  });
  it('says who is writing, not "Your turn", while the lead writes a reply nobody asked it for', () => {
    const bar = (busy: boolean) => renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy={busy} onRequest={() => {}} />);
    expect(bar(true)).toContain('<span class="table-status" aria-live="polite">Claude is working</span>'); expect(bar(true)).not.toContain('Your turn');
    expect(bar(false)).toContain('<span class="table-status" aria-live="polite">Your turn</span>');
    // A hidden seat that is the one working is named, not the lead.
    const seats = counted(0, 0).map((seat, index) => index ? { ...seat, state: 'working' } : seat);
    expect(renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy seats={seats} onRequest={() => {}} />)).toContain('<span class="table-status" aria-live="polite">Codex is working</span>');
  });
  it('keeps who drives and the counts in a tooltip as well as in the bar, so a narrow tile can take them out of the bar', () => {
    const html = renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy={false} seats={counted(12_400, 800)} onRequest={() => {}} />);
    expect(html).toContain('<span class="table-group" title="Claude drives · Codex reviews. New tokens today: Claude 12k · Codex 800">');
    expect(html).toContain('<span class="table-roles">Claude drives · Codex reviews</span>');
    expect(html).toMatch(/class="table-tokens tnum"[^>]*><b class="seat-text-claude">Claude 12k<\/b> · <b class="seat-text-codex">Codex 800<\/b>/);
  });
  it('has no counts where it is given none (a phone, a linked computer)', () => {
    const html = renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy={false} onRequest={() => {}} />);
    expect(html).not.toContain('tokens'); expect(html).toContain('<span class="table-group" title="Claude drives · Codex reviews">');
  });
  it('keeps Swap’s label as its name where a narrow tile shows only its icon', () => {
    expect(renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy={false} onRequest={() => {}} />)).toMatch(/<span class="table-swap">Swap<\/span><\/button>/);
  });
});

describe('Claude’s questions (AskUserQuestion)', () => {
  const asked = (answer: 'allowed' | 'denied' | null = null, answers?: Record<string, string>): ChatItem => ({ kind: 'permission', id: 'q1', toolName: 'AskUserQuestion', description: '', canAllowEdits: false, answer, ...(answers ? { answers } : {}),
    input: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: '' }], multiSelect: false }, { question: 'Which sizes?', header: 'Size', options: [{ label: 'S', description: '' }, { label: 'M', description: '' }], multiSelect: true }] } });
  it('draws a question card with its options and Other, not an Allow/Deny approval', () => {
    const html = renderToStaticMarkup(<Item {...props(asked())} />);
    expect(html).toContain('Claude asks you 2 questions'); expect(html).toContain('Which colour?'); expect(html).toContain('Warm'); expect(html).toContain('type="radio"'); expect(html).toContain('type="checkbox"');
    expect(html).toContain('Other'); expect(html).toContain('Send answers'); expect(html).toContain('Skip'); expect(html).not.toContain('>Allow<');
    // Nothing chosen yet: sending waits until every question has an answer.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Send answers/);
    expect(renderToStaticMarkup(<Item {...props(asked('allowed'))} />)).toContain('Answered');
  });
  it('shows what was chosen once answered, in a window that did not answer too, and nothing for a Skip', () => {
    const html = renderToStaticMarkup(<Item {...props(asked('allowed', { 'Which colour?': 'Blue', 'Which sizes?': 'S, a tall one' }))} />);
    expect(html).toContain('Answered'); expect(html).toContain('Your answer: Blue'); expect(html).toContain('Your answer: S, a tall one');
    // Blue, S and Other are ticked; Red and M are not.
    expect(html.match(/checked=""/g)).toHaveLength(3); expect(html).toMatch(/<input type="radio" name="q1-0" checked=""\/><span><b>Blue/);
    const skipped = renderToStaticMarkup(<Item {...props(asked('denied'))} />); expect(skipped).toContain('Skipped'); expect(skipped).not.toContain('Your answer');
    expect(renderToStaticMarkup(<Item {...props(asked('allowed'))} />)).not.toContain('Your answer');
  });
  it('reads an answer back into its choices, with text no option has as Other', () => {
    const one = { question: 'Which colour?', header: '', multiSelect: false, options: [{ label: 'Red', description: '' }, { label: 'Red, dark', description: '' }] };
    expect(answeredChoices(one, 'Red, dark')).toEqual(['Red, dark']); expect(answeredChoices(one, 'teal')).toEqual(['\u0000other']); expect(answeredChoices(one, '')).toEqual([]);
    expect(answeredChoices({ ...one, multiSelect: true }, 'Red, teal')).toEqual(['Red', '\u0000other']);
  });
  it('joins several choices, with Other’s text in its place, as one answer', () => {
    expect(questionAnswer(['S', 'M'], '')).toBe('S, M');
    expect(questionAnswer(['Red', '\u0000other'], '  teal ')).toBe('Red, teal');
    expect(questionAnswer(['\u0000other'], '   ')).toBe('');
  });
  it('an approval of any other tool stays an approval', () => {
    const html = renderToStaticMarkup(<Item {...props({ kind: 'permission', id: 'b', toolName: 'Bash', description: '', canAllowEdits: false, answer: null, input: { command: 'ls' } })} />);
    expect(html).toContain('>Allow<'); expect(html).not.toContain('Send answer');
  });
});

describe('the working line', () => {
  it('shows a playful word alone in a chat, and who works at a table', () => {
    expect(workingText(['Claude'], 'Razzle-dazzling', false)).toBe('Razzle-dazzling…');
    expect(workingText(['Claude', 'Codex'], 'Pondering', true)).toBe('Claude and Codex: Pondering…');
    expect(WORKING_WORDS).toContain('Razzle-dazzling'); expect(new Set(WORKING_WORDS).size).toBe(WORKING_WORDS.length);
  });
  it('keeps one word while the chat works and picks again for the next reply', () => {
    const random = vi.spyOn(Math, 'random');
    let seen = ''; const Probe = ({ busy }: { busy: boolean }) => { seen = useWorkingWord(busy); return null; };
    // One component's hook across renders: a ref held by a function component rendered by hand is not kept, so the
    // pick is checked through Math.random calls instead.
    random.mockReturnValue(0); renderToStaticMarkup(<Probe busy />); expect(seen).toBe(WORKING_WORDS[0]);
    random.mockReturnValue(0.999); renderToStaticMarkup(<Probe busy />); expect(seen).toBe(WORKING_WORDS.at(-1));
    random.mockRestore();
  });
});

describe('a subagent under its Agent call', () => {
  const call = (id: string): ChatItem => ({ kind: 'assistant', id: `m-${id}`, blocks: [{ type: 'tool', id, name: 'Agent', input: { description: `Agent ${id}` } }], streaming: '' });
  const working: SubagentActivity = { first: 0, ended: false, steps: [{ kind: 'text', text: 'Looking at the app.' }, { kind: 'tool', id: 'r1', name: 'Read', summary: 'src/app.ts' }, { kind: 'result', toolUseId: 'r1', text: 'export const app = 1;', isError: false }] };
  it('is folded, with its latest action while it works, and its steps inside', () => {
    const html = renderToStaticMarkup(<Item {...props(call('a'))} agents={{ a: working }} />);
    expect(html).toContain('chat-subagent running'); expect(html).not.toMatch(/<details[^>]*chat-subagent[^>]* open/);
    expect(html).toContain('title="Reading src/app.ts"'); expect(html).toContain('working…');
    // Open, each step: the words, and the tool call with what it returned.
    expect(html).toContain('Looking at the app.'); expect(html).toContain('export const app = 1;');
    expect(html.indexOf('Agent a')).toBeLessThan(html.indexOf('chat-subagent'));
  });
  it('says when it finished, how many steps it took and how many are not shown', () => {
    const html = renderToStaticMarkup(<Item {...props(call('a'), { a: { text: 'report', isError: false, image: false } })} agents={{ a: { ...working, first: 40, ended: true } }} />);
    expect(html).toContain('chat-subagent done'); expect(html).toContain('Finished · 43 steps'); expect(html).toContain('40 earlier steps not shown');
  });
  it('draws parallel subagents each under its own call, and none under a call without one', () => {
    const item: ChatItem = { kind: 'assistant', id: 'm', streaming: '', blocks: [{ type: 'tool', id: 'a', name: 'Agent', input: {} }, { type: 'tool', id: 'b', name: 'Agent', input: {} }, { type: 'tool', id: 'c', name: 'Bash', input: { command: 'ls' } }] };
    const html = renderToStaticMarkup(<Item {...props(item)} agents={{ a: working, b: { first: 0, ended: false, steps: [{ kind: 'tool', id: 'g', name: 'Grep', summary: 'TODO in src' }] } }} />);
    expect(html.match(/chat-subagent /g)).toHaveLength(2);
    expect(html.indexOf('Reading src/app.ts')).toBeLessThan(html.indexOf('Searching for TODO in src'));
  });
  it('a new step redraws only the message whose Agent call it belongs to', () => {
    const results = {}; const item = call('a'); const before = { a: working }; const after = { ...before, b: working };
    expect(sameItem({ ...props(item, results), agents: before }, { ...props(item, results), agents: after })).toBe(true);
    expect(sameItem({ ...props(item, results), agents: before }, { ...props(item, results), agents: { a: { ...working, ended: true } } })).toBe(false);
  });
  it('names what a step does in one line', () => {
    expect(stepLine({ kind: 'tool', id: 'x', name: 'Bash', summary: 'npm test\nmore' })).toBe('Running npm test');
    expect(stepLine({ kind: 'tool', id: 'x', name: 'mcp__memory__read', summary: '' })).toBe('mcp__memory__read');
    expect(stepLine({ kind: 'text', text: `\n${'w'.repeat(200)}\nsecond` })).toBe(`${'w'.repeat(120)}…`);
  });
});

describe('following a reply as it comes', () => {
  const box = (top: number) => ({ scrollTop: top, scrollHeight: 2000, clientHeight: 500 }) as HTMLElement;
  it('stops following once the person scrolls up, even a little near the bottom, and follows again at the bottom', () => {
    const last = { current: 0 };
    expect(followsBottom(box(1500), last)).toBe(true);
    // A wheel's first small step up during a fast reply: still within 40 px of the bottom, but it stops following.
    expect(followsBottom(box(1480), last)).toBe(false);
    expect(followsBottom(box(1000), last)).toBe(false);
    // Back down to the bottom: following again.
    expect(followsBottom(box(1470), last)).toBe(true);
  });
  it('keeps following when the thread shrinks under it (the working row goes as a turn ends)', () => {
    const last = { current: 0 };
    expect(followsBottom(box(1500), last)).toBe(true);
    // The row's 60 px go: the browser clamps scrollTop from 1500 to 1440, the box still at its very bottom.
    expect(followsBottom({ scrollTop: 1440, scrollHeight: 1940, clientHeight: 500 } as HTMLElement, last)).toBe(true);
    // A real step up afterwards still stops it.
    expect(followsBottom({ scrollTop: 1420, scrollHeight: 1940, clientHeight: 500 } as HTMLElement, last)).toBe(false);
  });
});
