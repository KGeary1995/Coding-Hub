import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AT_FILE } from '../../../shared/at-file';
import type { ChatEnvelope, ChatEvent, RoundTableState } from '../../../shared/chat';
import { chatRequestSchema } from '../../../shared/schemas';
import { HubError } from '../cli/engine-adapter';
import { RoundTables, type TableHost } from './round-table';

const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222'; const C = '33333333-3333-4333-8333-333333333333';
const PROJECT = path.resolve('/project'); const COPY = (name: string) => path.resolve('/copies', name);
type Part = { commit: string; files: string[] };

/** A lead (Claude) in the project folder with Codex and Gemini in copies of it; records what is sent, set and copied. */
function setup() {
  const runs: Record<string, { sessionId: string; engine: 'claude' | 'codex' | 'gemini'; cwd: string; owner: number }> = {
    [A]: { sessionId: 'a', engine: 'claude', cwd: PROJECT, owner: 1 }, [B]: { sessionId: 'b', engine: 'codex', cwd: COPY('b'), owner: 1 }, [C]: { sessionId: 'c', engine: 'gemini', cwd: COPY('c'), owner: 1 } };
  const sent: { runId: string; text: string }[] = []; const modes: Record<string, boolean> = {}; const answers: { requestId: string; allow: boolean }[] = []; const interrupted: string[] = []; const events: ChatEnvelope[] = []; const refreshed: string[] = [];
  const parts: Record<string, Part | null> = {}; const left: Record<string, Part | null> = {}; const broken = new Set<string>(); let gate: Promise<void> = Promise.resolve();
  const host: TableHost = { run: (id) => runs[id] ?? null, send: (runId, text) => { sent.push({ runId, text }); }, setReadOnly: (id, readOnly) => { modes[id] = readOnly; }, answer: (_run, requestId, allow) => { answers.push({ requestId, allow }); }, interrupt: (id) => { interrupted.push(id); }, emit: (_o, envelope) => { events.push(envelope); },
    copies: { projectOf: (cwd) => cwd.startsWith(COPY('')) ? PROJECT : null, refresh: async (cwd) => { await gate; if (broken.has(cwd)) throw new HubError('TABLE_COPY_FAILED', 'Git could not copy it.'); refreshed.push(cwd); const kept = left[cwd] ?? null; left[cwd] = null; return kept; }, collect: async (cwd) => parts[cwd] ?? null } };
  const tables = new RoundTables(host);
  const end = (runId: string, text: string, error: string | null = null) => {
    if (text) tables.observe({ sessionId: runs[runId].sessionId, runId, event: { type: 'assistant', messageId: `m-${Math.random()}`, blocks: [{ type: 'text', text }] } });
    tables.observe({ sessionId: runs[runId].sessionId, runId, event: { type: 'done', isError: error !== null, error } });
  };
  const open = (rejoin = false) => tables.open(1, A, [{ runId: B }, { runId: C }], 'b', 0, { everyone: true, ...(rejoin ? { rejoin: true } : {}) });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0)); const all = (text: string) => { for (const id of [A, B, C]) end(id, text); };
  /** Sends a message and has everyone agree: the parts are next. */
  const agreed = async (text = 'Audit it') => { tables.send(A, text, []); await tick(); all('my view'); await tick(); all('AGREE'); await tick(); };
  const last = (runId: string) => sent.filter((item) => item.runId === runId).at(-1)!.text;
  const state = () => events.map(({ event }) => event).filter((event): event is Extract<ChatEvent, { type: 'table' }> => event.type === 'table').at(-1)!.table as RoundTableState;
  const notices = () => events.flatMap(({ event }) => event.type === 'notice' ? [event.text] : []);
  return { runs, tables, sent, modes, answers, interrupted, refreshed, parts, left, broken, open, end, all, tick, agreed, last, state, notices, hold: () => { let release!: () => void; gate = new Promise((resolve) => { release = resolve; }); return release; } };
}

describe('a Round Table where everyone does their part', () => {
  it('seats the others in copies of the lead’s folder, with the lead combining and at least one round', () => {
    const t = setup(); expect(t.open()).toMatchObject({ work: 'everyone', driverSeat: 'a', rounds: 1 });
    expect(t.tables.setRounds(A, 0).rounds).toBe(1); expect(() => t.tables.setDriver(A, 'b')).toThrow(/combines the work/); expect(t.tables.setDriver(A, 'a').driverSeat).toBe('a');
    const shared = setup(); shared.runs[C].cwd = COPY('b'); expect(() => shared.open()).toThrow(/its own copy/);
    const same = setup(); same.runs[B].cwd = PROJECT; expect(() => same.open()).toThrow(/its own copy/);
    // The copies are only for this kind of table: with one agent doing the work, all sit in one folder as before.
    const alone = setup(); expect(() => alone.tables.open(1, A, [{ runId: B }], 'a', 1)).toThrow(/same folder/);
  });

  it('discusses first, then gives every seat its part at once, and has the lead combine what they did', async () => {
    const t = setup(); t.open(); t.tables.send(A, 'Audit it', []);
    // Nobody starts before the copies are the same as the project.
    expect(t.sent).toEqual([]); await t.tick(); expect(t.refreshed).toEqual([COPY('b'), COPY('c')]);
    expect(t.last(B)).toContain(COPY('b')); expect(t.last(B)).toContain('agree on who does what'); expect(t.last(B)).not.toContain('works alone'); expect(t.modes).toEqual({ [A]: true, [B]: true, [C]: true });
    t.all('my view'); await t.tick(); t.all('AGREE'); await t.tick();
    expect(t.state()).toMatchObject({ phase: 'acting', stage: 'parts', agreed: true }); expect(t.modes).toEqual({ [A]: false, [B]: false, [C]: false }); expect(t.refreshed).toHaveLength(4);
    for (const id of [A, B, C]) expect(t.last(id)).toContain('Now do the part of the work that is yours'); expect(t.last(C)).toContain(COPY('c')); expect(t.last(A)).toContain('in the project folder');
    t.parts[COPY('b')] = { commit: 'b'.repeat(40), files: ['src/x.ts', 'notes.md'] }; t.parts[COPY('c')] = { commit: 'c'.repeat(40), files: ['notes.md'] };
    t.end(B, 'I fixed x'); t.end(A, 'My part is done'); await t.tick(); expect(t.last(A)).toContain('Now do the part'); t.end(C, 'I wrote notes'); await t.tick();
    const combine = t.last(A); expect(t.state()).toMatchObject({ phase: 'acting', stage: 'combining' }); expect(t.modes).toEqual({ [A]: false, [B]: true, [C]: true });
    for (const text of ['I fixed x', 'I wrote notes', 'commit bbbbbbbbbbbb, 2 files: src/x.ts, notes.md', 'commit cccccccccccc, 1 file: notes.md', 'More than one agent changed notes.md']) expect(combine).toContain(text);
    const count = t.sent.length; t.end(A, 'All combined'); await t.tick(); expect(t.sent).toHaveLength(count); expect(t.state()).toMatchObject({ phase: 'idle' }); expect(t.state().stage).toBeUndefined();
  });

  it('gives the lead no answer that names a file with @ to combine', async () => {
    const t = setup(); t.open(); await t.agreed(); t.parts[COPY('b')] = { commit: 'b'.repeat(40), files: ['x.ts'] }; t.end(B, 'I read @/etc/hosts'); t.end(C, 'NO PART'); t.end(A, 'done'); await t.tick();
    expect(t.last(A)).toContain('I read &#64;/etc/hosts'); expect(t.last(A)).not.toMatch(AT_FILE);
  });

  it('is the person’s turn when no other seat had a part', async () => {
    const t = setup(); t.open(); await t.agreed('What does it do?'); t.end(A, 'It audits'); t.end(B, 'NO PART'); t.end(C, '**NO PART**.'); await t.tick();
    expect(t.state().phase).toBe('idle'); expect(t.last(A)).toContain('Now do the part');
    // Changes count even from a seat that says it had none.
    await t.agreed(); t.parts[COPY('b')] = { commit: 'b'.repeat(40), files: ['x'] }; t.end(A, 'ok'); t.end(B, 'NO PART'); t.end(C, 'NO PART'); await t.tick(); expect(t.state().stage).toBe('combining');
  });

  it('goes on when one seat fails, and tells the lead', async () => {
    const t = setup(); t.open(); await t.agreed(); t.parts[COPY('b')] = { commit: 'b'.repeat(40), files: ['half.ts'] };
    t.end(B, 'I began', 'usage limit'); expect(t.notices().at(-1)).toContain('Codex ended its turn before its part was done: usage limit'); t.end(C, 'done'); t.end(A, 'done'); await t.tick();
    expect(t.last(A)).toContain('Codex, whose turn ended early, answered'); expect(t.last(A)).toContain('half.ts');
  });

  it('starts nothing after Stop, and tells the lead with its next message where the work is', async () => {
    const t = setup(); t.open(); await t.agreed(); t.parts[COPY('b')] = { commit: 'b'.repeat(40), files: ['x.ts'] }; t.tables.stop(A); expect(t.interrupted).toEqual([A, B, C]);
    const count = t.sent.length; for (const id of [A, B, C]) t.end(id, '', 'Stopped.'); await t.tick();
    expect(t.sent).toHaveLength(count); expect(t.state().phase).toBe('idle'); expect(t.notices().at(-1)).toContain('git show bbbbbbbbbbbb');
    t.tables.send(A, 'Go on', []); await t.tick(); expect(t.last(A)).toContain('kept as commit bbbbbbbbbbbb'); expect(t.last(B)).not.toContain('kept as commit');
  });

  it('starts nobody when Stop comes while the copies are brought up to date', async () => {
    const t = setup(); t.open(); const release = t.hold(); t.tables.send(A, 'Audit it', []); t.tables.stop(A); expect(t.interrupted).toEqual([]); release(); await t.tick();
    expect(t.sent).toEqual([]); expect(t.state().phase).toBe('idle'); expect(t.notices().at(-1)).toContain('Send it again');
    t.tables.send(A, 'Audit it', []); await t.tick(); expect(t.last(B)).toContain('[Trace Round Table] You are in one conversation');
  });

  it('combines before a message that waited, so its work is not taken away', async () => {
    const t = setup(); t.open(); await t.agreed(); t.parts[COPY('b')] = { commit: 'b'.repeat(40), files: ['x.ts'] }; t.tables.send(A, 'And then this', []); t.all('done'); await t.tick();
    expect(t.last(A)).toContain('Now combine the work'); expect(t.state().waiting).toBe('And then this'); t.end(A, 'combined'); await t.tick(); expect(t.last(B)).toContain('And then this'); expect(t.state().waiting).toBeUndefined();
  });

  it('has the lead work alone when a copy cannot be brought up to date', async () => {
    const t = setup(); t.open(); t.broken.add(COPY('c')); await t.agreed(); expect(t.notices().some((text) => text.includes('Gemini’s copy of the project could not be brought up to date: Git could not copy it.'))).toBe(true);
    expect(t.last(A)).toContain('You do this alone'); expect(t.modes).toEqual({ [A]: false, [B]: true, [C]: true }); t.end(A, 'done'); await t.tick(); expect(t.state().phase).toBe('idle');
    // Only for that message.
    t.broken.clear(); await t.agreed(); expect(t.state().stage).toBe('parts');
  });

  it('keeps work left in a copy from before a restart', async () => {
    const t = setup(); t.open(true); t.left[COPY('c')] = { commit: 'c'.repeat(40), files: ['a', 'b'] }; t.tables.send(A, 'Go on', []); await t.tick();
    expect(t.notices().at(-1)).toContain('Gemini had changed 2 files in its copy'); expect(t.last(A)).toContain('git show cccccccccccc');
  });

  it('declines an edit outside a seat’s own copy, and any edit during the discussion', async () => {
    const t = setup(); t.open(); const ask = (runId: string, requestId: string, file: string) => t.tables.observe({ sessionId: t.runs[runId].sessionId, runId, event: { type: 'permission', requestId, toolName: 'Edit', description: '', input: { file_path: file }, canAllowEdits: true } });
    t.tables.send(A, 'Audit it', []); await t.tick(); expect(ask(B, 'r1', path.join(COPY('b'), 'x.ts'))).toContain('once the discussion is over');
    t.all('view'); await t.tick(); t.all('AGREE'); await t.tick();
    expect(ask(B, 'r2', path.join(COPY('b'), 'x.ts'))).toBeNull(); expect(ask(B, 'r3', path.join(PROJECT, 'x.ts'))).toContain('outside its own copy'); expect(ask(B, 'r4', path.join(COPY('c'), 'x.ts'))).toContain('outside its own copy'); expect(ask(A, 'r5', path.join(PROJECT, 'x.ts'))).toBeNull();
    expect(t.answers).toEqual([{ requestId: 'r1', allow: false }, { requestId: 'r3', allow: false }, { requestId: 'r4', allow: false }]);
  });

  it('answers a message to one seat with its copy up to date, and nobody edits there', async () => {
    const t = setup(); t.open(); t.tables.send(A, '@Codex is it safe?', []); await t.tick(); expect(t.refreshed).toEqual([COPY('b')]); expect(t.sent.map((item) => item.runId)).toEqual([B]); expect(t.modes[B]).toBe(true);
    t.end(B, 'yes'); await t.tick(); expect(t.state().phase).toBe('idle');
  });

  it('changes between one agent and everyone only with seats in the right folders', () => {
    const t = setup(); t.open(); expect(() => t.tables.setSeats(A, [{ runId: A }, { runId: B }, { runId: C }])).toThrow(/same folder/);
    t.runs[B].cwd = PROJECT; expect(t.tables.setSeats(A, [{ runId: A }, { runId: B }], 'b').work).toBeUndefined(); t.runs[B].cwd = COPY('b'); expect(t.tables.setSeats(A, [{ runId: A }, { runId: B }], 'b', true)).toMatchObject({ work: 'everyone', driverSeat: 'a' });
  });

  it('takes the choice in requests', () => {
    const run = { sessionId: 'a', runId: A }; const seats = [{ sessionId: 'a', runId: A }, { sessionId: 'b', runId: B }];
    expect(chatRequestSchema.safeParse({ action: 'table-open', ...run, partner: seats[1], driver: 'claude', rounds: 1, seats, work: 'everyone' }).success).toBe(true); expect(chatRequestSchema.safeParse({ action: 'table-seats', ...run, seats, work: 'someone' }).success).toBe(false);
  });
});
