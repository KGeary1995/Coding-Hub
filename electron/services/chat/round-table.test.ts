import { describe, expect, it } from 'vitest';
import { AT_FILE, AT_NOTE } from '../../../shared/at-file';
import type { ChatEnvelope, ChatEvent } from '../../../shared/chat';
import { chatRequestSchema } from '../../../shared/schemas';
import { allowAtFull, KEEP_IMAGES, RoundTables, type TableHost } from './round-table';

const CLAUDE = '11111111-1111-4111-8111-111111111111'; const CODEX = '22222222-2222-4222-8222-222222222222';

/** Two running chats in one folder; records what the coordinator sends and sets. */
function setup(options: { cwd?: string; engines?: ['claude' | 'codex', 'claude' | 'codex']; compacts?: boolean } = {}) {
  const [a, b] = options.engines ?? ['claude', 'codex'];
  const runs: Record<string, { sessionId: string; engine: 'claude' | 'codex'; cwd: string; owner: number; permissions?: 'ask' | 'edits' | 'full' }> = {
    [CLAUDE]: { sessionId: 'lead', engine: a, cwd: '/project', owner: 1 },
    [CODEX]: { sessionId: 'partner', engine: b, cwd: options.cwd ?? '/project', owner: 1 },
  };
  const sent: { runId: string; text: string }[] = []; const modes: Record<string, boolean> = {}; const answers: { runId: string; requestId: string; allow: boolean }[] = [];
  const interrupted: string[] = []; const events: ChatEnvelope[] = []; const compacted: string[] = [];
  const host: TableHost = {
    run: (runId) => runs[runId] ?? null,
    send: (runId, text) => { sent.push({ runId, text }); },
    setReadOnly: (runId, readOnly) => { modes[runId] = readOnly; },
    answer: (runId, requestId, allow) => { answers.push({ runId, requestId, allow }); },
    interrupt: (runId) => { interrupted.push(runId); },
    emit: (_owner, envelope) => { events.push(envelope); },
    ...(options.compacts === false ? {} : { compact: (runId: string) => { compacted.push(runId); return true; } }),
  };
  const tables = new RoundTables(host);
  const say = (runId: string, text: string) => { const event: ChatEvent = { type: 'assistant', messageId: `m-${Math.random()}`, blocks: [{ type: 'text', text }] }; tables.observe({ sessionId: runs[runId].sessionId, runId, event }); };
  const done = (runId: string) => tables.observe({ sessionId: runs[runId].sessionId, runId, event: { type: 'done', isError: false, error: null } });
  const observe = (runId: string, error: string | null) => tables.observe({ sessionId: runs[runId].sessionId, runId, event: { type: 'done', isError: error !== null, error } });
  const last = () => events.filter((envelope) => envelope.event.type === 'table').at(-1)!.event as Extract<ChatEvent, { type: 'table' }>;
  return { tables, sent, modes, answers, interrupted, say, done, observe, last, runs, events, compacted };
}

describe('Round Table', () => {
  it('says which run leads an open table (a message to its channel goes to the table), and not once it is closed', () => {
    const { tables } = setup(); expect(tables.leads(CLAUDE)).toBe(false);
    tables.open(1, CLAUDE, CODEX, 'claude', 0); expect(tables.leads(CLAUDE)).toBe(true); expect(tables.leads(CODEX)).toBe(false);
    tables.close(CLAUDE); expect(tables.leads(CLAUDE)).toBe(false);
  });
  it('keeps what a seat said by itself, between turns, out of its next answer, and does not move on its end', () => {
    const { tables, sent, say, last, runs } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 0);
    // The lead reports on a background task of its own: nobody asked, and the table stays as it is.
    say(CLAUDE, 'The release is published.');
    tables.observe({ sessionId: runs[CLAUDE].sessionId, runId: CLAUDE, event: { type: 'settled' } });
    expect(sent).toEqual([]); expect(last().table?.phase).toBe('idle');
    // With a round to discuss, the lead's answer goes to the reviewer: only the answer the table asked for.
    const next = setup(); next.tables.open(1, CLAUDE, CODEX, 'claude', 1);
    next.say(CLAUDE, 'Unasked words from before.');
    next.tables.send(CLAUDE, 'Which port?', []);
    next.say(CLAUDE, 'Port 8080.'); next.done(CLAUDE); next.say(CODEX, 'Agreed.'); next.done(CODEX);
    const toCodex = next.sent.filter((item) => item.runId === CODEX).map((item) => item.text).join(' | ');
    expect(toCodex).toContain('Port 8080.'); expect(toCodex).not.toContain('Unasked words');
  });
  it('passes no answer on that names a file with @, in the discussion, the record or the work, and leaves the person’s own as written', () => {
    const { tables, sent, say, done } = setup(); tables.open(1, CLAUDE, CODEX, 'claude', 1); tables.send(CLAUDE, 'Look at @src/a.ts', []); expect(sent).toHaveLength(2); for (const { text } of sent) expect(text).toContain('Look at @src/a.ts');
    say(CLAUDE, 'As @/etc/hosts says.'); done(CLAUDE); say(CODEX, 'FINDING high src/a.ts:1 — see @/etc/passwd'); done(CODEX); say(CLAUDE, 'Mail me@example.com or @x.'); done(CLAUDE); say(CODEX, 'Or @~/.ssh/config.'); done(CODEX);
    expect(sent).toHaveLength(5); for (const { text } of sent.slice(2)) { expect(text).not.toMatch(AT_FILE); expect(text).toContain(AT_NOTE); }
    expect(sent[2].text).toContain('see &#64;/etc/passwd'); expect(sent[3].text).toContain('As &#64;/etc/hosts says.'); expect(sent[4].text).toContain('Or &#64;~/.ssh/config.');
  });
  it('sends the person’s message to both, then each the other’s answer, for the set number of rounds', () => {
    const { tables, sent, modes, say, done, last } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 1);
    tables.send(CLAUDE, 'How should phones start channels?', []);
    expect(sent.map((item) => item.runId)).toEqual([CLAUDE, CODEX]);
    expect(sent[0].text).toContain('You are the driver'); expect(sent[1].text).toContain('You are the reviewer'); expect(sent[1].text).toContain('How should phones start channels?');
    // Nobody edits while they discuss, the driver included; both are told so with the message.
    expect(modes).toEqual({ [CLAUDE]: true, [CODEX]: true }); for (const item of sent) expect(item.text).toContain('Discuss this first'); expect(sent[1].text).toContain('Claude Code carries it out');
    say(CLAUDE, 'A per-phone switch.'); done(CLAUDE);
    expect(sent).toHaveLength(2); expect(last().table).toMatchObject({ phase: 'answering', round: 0 });
    say(CODEX, 'Agree, plus Face ID.'); done(CODEX);
    // Round 1: each gets the other's answer, without the introduction again.
    expect(sent.slice(2)).toEqual([
      { runId: CLAUDE, text: expect.stringContaining('Codex answered:\n\nAgree, plus Face ID.') },
      { runId: CODEX, text: expect.stringContaining('Claude Code answered:\n\nA per-phone switch.') },
    ]);
    expect(sent[2].text).not.toContain('You are the driver'); expect(last().table).toMatchObject({ phase: 'discussing', round: 1 });
    say(CLAUDE, 'Fine.'); done(CLAUDE); say(CODEX, 'Fine too.'); done(CODEX);
    // Rounds used up: no third exchange. The driver alone goes on: it may edit again, is shown what the reviewer said
    // last (it had not seen that), and is told to do the work.
    expect(sent).toHaveLength(5); expect(sent[4].runId).toBe(CLAUDE); expect(last().table).toMatchObject({ phase: 'acting', agreed: false });
    expect(sent[4].text).toContain('[Trace Round Table · the discussion is over: after 1 of 1 round] Codex answered:\n\nFine too.'); expect(sent[4].text).toContain('Now carry out what the person asked');
    expect(modes).toEqual({ [CLAUDE]: false, [CODEX]: true });
    say(CLAUDE, 'Added the switch.'); done(CLAUDE);
    expect(sent).toHaveLength(5); expect(last().table).toMatchObject({ phase: 'idle', agreed: false });
  });

  it('declines the driver’s edits while they discuss, and lets them through once the discussion is over', () => {
    const { tables, answers, say, done, runs } = setup(); tables.open(1, CLAUDE, CODEX, 'claude', 1);
    const edit = (requestId: string) => tables.observe({ sessionId: runs[CLAUDE].sessionId, runId: CLAUDE, event: { type: 'permission', requestId, toolName: 'Edit', input: {} } as ChatEvent });
    tables.send(CLAUDE, 'Rename the flag.', []);
    expect(edit('r1')).toContain('files change once the discussion is over'); expect(answers).toEqual([{ runId: CLAUDE, requestId: 'r1', allow: false }]);
    say(CLAUDE, 'I would rename it.'); done(CLAUDE); say(CODEX, 'Yes.'); done(CODEX); say(CLAUDE, 'AGREE'); done(CLAUDE); say(CODEX, 'AGREE'); done(CODEX);
    // Its turn to do the work: the edit is the person's to approve, as in any chat.
    expect(edit('r2')).toBeNull(); expect(answers).toHaveLength(1);
  });

  it('with no rounds there is no discussion: the driver starts at once', () => {
    const { tables, sent, modes, say, done, last } = setup(); tables.open(1, CLAUDE, CODEX, 'claude', 0);
    tables.send(CLAUDE, 'Fix the typo.', []);
    expect(modes).toEqual({ [CLAUDE]: false, [CODEX]: true }); for (const item of sent) expect(item.text).not.toContain('Discuss this first');
    say(CLAUDE, 'Fixed.'); done(CLAUDE); say(CODEX, 'Looks right.'); done(CODEX);
    expect(sent).toHaveLength(2); expect(last().table).toMatchObject({ phase: 'idle' });
  });

  it('does not start the work after Stop, a failed turn, or a new message from the person', () => {
    const stopped = setup(); stopped.tables.open(1, CLAUDE, CODEX, 'claude', 1);
    stopped.tables.send(CLAUDE, 'Go', []); stopped.say(CLAUDE, 'Plan'); stopped.tables.stop(CLAUDE); stopped.done(CLAUDE); stopped.done(CODEX);
    expect(stopped.sent).toHaveLength(2); expect(stopped.last().table).toMatchObject({ phase: 'idle' }); expect(stopped.modes[CLAUDE]).toBe(false);
    const failed = setup(); failed.tables.open(1, CLAUDE, CODEX, 'claude', 1);
    failed.tables.send(CLAUDE, 'Go', []); failed.say(CLAUDE, 'Plan'); failed.done(CLAUDE); failed.observe(CODEX, 'usage limit');
    expect(failed.sent).toHaveLength(2); expect(failed.last().table).toMatchObject({ phase: 'idle' });
    // A new message while they discuss takes the place of the rest, the work included: it is discussed from the start.
    const again = setup(); again.tables.open(1, CLAUDE, CODEX, 'claude', 1);
    again.tables.send(CLAUDE, 'Go', []); again.say(CLAUDE, 'Plan'); again.done(CLAUDE); again.tables.send(CLAUDE, 'No, the other file', []); again.say(CODEX, 'Ok'); again.done(CODEX);
    expect(again.sent.slice(2).map((item) => item.runId)).toEqual([CLAUDE, CODEX]); expect(again.sent[2].text).toContain('No, the other file'); expect(again.last().table).toMatchObject({ phase: 'answering' });
  });

  it('ends the discussion early when both agents agree', () => {
    const { tables, sent, say, done, last } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 3);
    tables.send(CLAUDE, 'Plan?', []); say(CLAUDE, 'Plan A'); done(CLAUDE); say(CODEX, 'Plan A too'); done(CODEX);
    say(CLAUDE, 'AGREE'); done(CLAUDE); say(CODEX, '**AGREE**.'); done(CODEX);
    // No further round: the driver does the work, with nothing more to be shown (the other only agreed).
    expect(sent).toHaveLength(5); expect(sent[4].runId).toBe(CLAUDE); expect(sent[4].text).toContain('the discussion is over: you both agree] Now carry out'); expect(last().table).toMatchObject({ phase: 'acting', agreed: true, round: 1 });
    say(CLAUDE, 'Done as planned.'); done(CLAUDE);
    expect(sent).toHaveLength(5); expect(last().table).toMatchObject({ phase: 'idle', agreed: true, round: 1 });
  });

  it('allows the reviewer’s commands at Full access only, still declines its edits, and leaves the driver’s to the person', () => {
    const { tables, answers, runs } = setup(); tables.open(1, CLAUDE, CODEX, 'codex', 0);
    const ask = (runId: string, requestId: string, toolName: string) => tables.observe({ sessionId: runs[runId].sessionId, runId, event: { type: 'permission', requestId, toolName, description: '', input: {}, canAllowEdits: false } });
    for (const level of ['ask', 'edits'] as const) { runs[CLAUDE].permissions = level; expect(ask(CLAUDE, `c-${level}`, 'Bash')).toBeNull(); }
    expect(answers).toEqual([]);
    runs[CLAUDE].permissions = 'full'; runs[CODEX].permissions = 'full';
    expect(ask(CLAUDE, 'c1', 'Bash')).toBe(''); expect(ask(CLAUDE, 'c2', 'Edit')).toContain('reviewer does not edit'); expect(ask(CODEX, 'x1', 'Shell')).toBeNull();
    expect(answers).toEqual([{ runId: CLAUDE, requestId: 'c1', allow: true }, { runId: CLAUDE, requestId: 'c2', allow: false }]);
  });
  it('keeps the reviewer read-only, declines its edits, and swaps roles without restarting', () => {
    const { tables, modes, answers, sent, say, done } = setup();
    tables.open(1, CLAUDE, CODEX, 'codex', 0);
    expect(modes).toEqual({ [CLAUDE]: true, [CODEX]: false });
    const declined = tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'permission', requestId: 'r1', toolName: 'Edit', description: '', input: {}, canAllowEdits: true } });
    expect(declined).toContain('reviewer does not edit'); expect(answers).toEqual([{ runId: CLAUDE, requestId: 'r1', allow: false }]);
    // The driver's own approvals are left to the person.
    expect(tables.observe({ sessionId: 'partner', runId: CODEX, event: { type: 'permission', requestId: 'r2', toolName: 'File changes', description: '', input: {}, canAllowEdits: true } })).toBeNull();
    tables.setDriver(CLAUDE, 'claude');
    expect(modes).toEqual({ [CLAUDE]: false, [CODEX]: true });
    tables.send(CLAUDE, 'Go', []);
    expect(sent.at(-2)!.text).toContain('You are the driver'); expect(sent.at(-1)!.text).toContain('You are the reviewer');
    say(CLAUDE, 'Done'); done(CLAUDE); say(CODEX, 'Looks right'); done(CODEX);
    // No rounds: they answer the person only.
    expect(sent).toHaveLength(2);
  });

  it('lets busy agents finish when the person writes again, then sends the new messages to both together', () => {
    const { tables, sent, interrupted, say, done } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, 'First', []); say(CLAUDE, 'Working'); done(CLAUDE);
    tables.send(CLAUDE, 'Actually, second', []); tables.send(CLAUDE, 'And third', []);
    expect(interrupted).toEqual([]); expect(sent).toHaveLength(2);
    say(CODEX, 'Still working'); done(CODEX);
    // The waiting messages go next, in place of a discussion round.
    expect(sent.slice(2).map((item) => [item.runId, item.text.split('\n\n[Trace Round Table]')[0]])).toEqual([[CLAUDE, 'Actually, second\n\nAnd third'], [CODEX, 'Actually, second\n\nAnd third']]);
  });

  it('refuses a waiting message that would take the images past ten, instead of dropping them', () => {
    const { tables } = setup(); const image = { mediaType: 'image/png' as const, data: 'AAAA' };
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, 'First', []); tables.send(CLAUDE, 'Six', Array(6).fill(image));
    expect(() => tables.send(CLAUDE, 'Five more', Array(5).fill(image))).toThrow(/at most 10/);
    expect(() => tables.send(CLAUDE, 'Four more', Array(4).fill(image))).not.toThrow();
  });

  it('still stops both agents on Stop', () => {
    const { tables, interrupted } = setup(); const host = (tables as unknown as { host: TableHost }).host; const interrupt = host.interrupt; const reasons: string[] = [];
    host.interrupt = (runId, by) => { reasons.push(by); interrupt(runId, by); };
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, 'First', []); tables.stop(CLAUDE);
    // The person's Stop: both replies say "Stopped by you." (B1).
    expect(interrupted).toEqual([CLAUDE, CODEX]); expect(reasons).toEqual(['you', 'you']);
  });

  it('keeps a message sent before Stop and sends it to both once they have stopped', () => {
    const { tables, sent, done, last } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, 'First', []); tables.send(CLAUDE, 'Also this', []);
    tables.stop(CLAUDE);
    expect(last().table!.waiting).toBe('Also this');
    done(CLAUDE); done(CODEX);
    expect(sent.slice(2).map((item) => [item.runId, item.text.split('\n\n[Trace Round Table]')[0]])).toEqual([[CLAUDE, 'Also this'], [CODEX, 'Also this']]);
  });

  it('seated again after a restart: no joining summary, and no new brief', () => {
    const { tables, sent, say, last } = setup();
    tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Build the phone chat view', images: 0 } });
    say(CLAUDE, 'Started on ChatView for the phone.');
    tables.open(1, CLAUDE, CODEX, 'claude', 2, { rejoin: true });
    expect(last().table!.phase).toBe('idle'); expect(sent).toHaveLength(0);
    tables.send(CLAUDE, 'Go on', []);
    // Only the line that says to discuss first comes with it.
    expect(sent.map((item) => item.text.split('\n\n')[0])).toEqual(['Go on', 'Go on']); for (const item of sent) expect(item.text.split('\n\n')[1]).toMatch(/^\[Trace Round Table\] Discuss this first/);
  });

  it('waits for an agent still in a turn from before, and never takes that turn for an answer', () => {
    const { tables, sent, interrupted, say, done, last, runs } = setup();
    (runs[CLAUDE] as { busy?: boolean }).busy = true;
    tables.open(1, CLAUDE, CODEX, 'claude', 2, { rejoin: true });
    expect(interrupted).toEqual([CLAUDE]);
    // The person writes while Claude is still in that old turn: it waits.
    tables.send(CLAUDE, 'What now?', []);
    expect(sent).toHaveLength(0); expect(last().table!.waiting).toBe('What now?');
    // The old turn ends: not an answer; the waiting message goes to both.
    say(CLAUDE, 'Half of an old reply.'); done(CLAUDE);
    expect(sent.map((item) => [item.runId, item.text.split('\n\n[Trace Round Table]')[0]])).toEqual([[CLAUDE, 'What now?'], [CODEX, 'What now?']]);
    say(CLAUDE, 'Answer.'); done(CLAUDE); say(CODEX, 'AGREE'); done(CODEX);
    expect(sent[2]).toMatchObject({ runId: CLAUDE }); expect(sent[2].text).toContain('AGREE');
    expect(sent[3].text).toContain('Answer.'); expect(sent[3].text).not.toContain('Half of an old reply.');
  });

  it('says so when the record is full, and makes room by dropping verified findings first', async () => {
    const { tables, say, done, last, events } = setup();
    const at = new Date().toISOString(); const finding = (n: number, status: 'open' | 'verified') => ({ id: `F${n}`, severity: 'low' as const, evidence: '', text: `f${n}`, status, response: '', check: '', reviewedAt: null, changedAt: null, round: 1, at });
    tables.open(1, CLAUDE, CODEX, 'claude', 0, { findings: [finding(1, 'verified'), ...Array.from({ length: 49 }, (_, i) => finding(i + 2, 'open'))] });
    tables.send(CLAUDE, 'Review it', []);
    say(CLAUDE, 'Done.'); done(CLAUDE); say(CODEX, 'FINDING high a.ts:1 — new one\nFINDING low b.ts:2 — another'); done(CODEX);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const findings = last().table!.findings!;
    // F1 (verified) made room for F51; the next has no room, and the thread says so.
    expect(findings).toHaveLength(50); expect(findings.at(-1)).toMatchObject({ id: 'F51', text: 'new one' }); expect(findings.some((item) => item.id === 'F1')).toBe(false);
    expect(events.find((envelope) => envelope.event.type === 'notice')?.event).toMatchObject({ text: expect.stringContaining('1 new finding was not recorded') });
  });

  it('has the leading agent sum up a conversation already under way for the newcomer', () => {
    const { tables, sent, say, done, last } = setup();
    tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Build the phone chat view', images: 0 } });
    say(CLAUDE, 'Started on ChatView for the phone.');
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    expect(last().table!.phase).toBe('joining');
    expect(sent).toEqual([{ runId: CLAUDE, text: expect.stringContaining('Codex is joining now') }]);
    say(CLAUDE, 'Goal: phone chat. State: ChatView started.'); done(CLAUDE);
    expect(sent[1].runId).toBe(CODEX);
    expect(sent[1].text).toContain('Goal: phone chat. State: ChatView started.');
    expect(sent[1].text).toContain('The person: Build the phone chat view');
    expect(sent[1].text).toContain('Claude Code: Started on ChatView for the phone.');
    // Its acknowledgement does not start a discussion.
    say(CODEX, 'Caught up.'); done(CODEX);
    expect(sent).toHaveLength(2); expect(last().table!.phase).toBe('idle');
  });

  it('seats two of the same agent (from 1.26), refuses different folders and a chat already at a table, and closes when a chat ends', () => {
    const twins = setup({ engines: ['claude', 'claude'] }); expect(twins.tables.open(1, CLAUDE, CODEX, 'claude', 1)).toMatchObject({ driverSeat: 'lead', seats: [{ sessionId: 'lead' }, { sessionId: 'partner' }] });
    twins.tables.send(CLAUDE, 'Go', []); expect(twins.sent[0].text).toContain('with the person and Claude Code 2.'); expect(twins.sent[1].text).toContain('The others call you Claude Code 2.');
    expect(() => setup({ cwd: '/other' }).tables.open(1, CLAUDE, CODEX, 'claude', 1)).toThrow('same folder');
    const { tables, modes, last } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 1);
    expect(() => tables.open(1, CODEX, CLAUDE, 'claude', 1)).toThrow('already');
    tables.ended(CODEX);
    expect(last().table).toBeNull(); expect(modes).toEqual({ [CLAUDE]: false, [CODEX]: false });
    // A run that ended is not the person closing it: the window keeps the table to seat both again.
    expect(last().closed).toBeUndefined();
    expect(() => tables.send(CLAUDE, 'x', [])).toThrow('no Round Table');
  });
  it('ends the discussion when a turn fails, says which agent, and relays no "(no answer)"', () => {
    const { tables, sent, say, done, last, events, runs } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 3);
    tables.send(CLAUDE, 'Plan?', []); say(CLAUDE, 'Plan A'); done(CLAUDE);
    tables.observe({ sessionId: runs[CODEX].sessionId, runId: CODEX, event: { type: 'done', isError: true, error: 'Usage limit reached.' } });
    expect(sent).toHaveLength(2); expect(last().table).toMatchObject({ phase: 'idle' });
    expect(events.find((envelope) => envelope.event.type === 'notice')?.event).toMatchObject({ text: 'Codex ended its turn early, so the Round Table discussion ends here: Usage limit reached.' });
    // A turn Stop ended is not a failure: no notice.
    const stopped = setup(); stopped.tables.open(1, CLAUDE, CODEX, 'claude', 3); stopped.tables.send(CLAUDE, 'Plan?', []); stopped.tables.stop(CLAUDE);
    for (const runId of [CLAUDE, CODEX]) stopped.tables.observe({ sessionId: stopped.runs[runId].sessionId, runId, event: { type: 'done', isError: true, error: 'Interrupted.' } });
    expect(stopped.events.some((envelope) => envelope.event.type === 'notice')).toBe(false);
    // The next message starts a fresh discussion with its rounds.
    stopped.tables.send(CLAUDE, 'Again', []); stopped.say(CLAUDE, 'A'); stopped.done(CLAUDE); stopped.say(CODEX, 'B'); stopped.done(CODEX);
    expect(stopped.sent.at(-1)!.text).toContain('round 1 of 3');
  });
  it('declines a reviewer’s edit by the tool’s own name when Claude shows another name', () => {
    const { tables, answers } = setup(); tables.open(1, CLAUDE, CODEX, 'codex', 0);
    expect(tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'permission', requestId: 'r1', toolName: 'Edit file', tool: 'Edit', description: '', input: {}, canAllowEdits: true } })).toContain('reviewer does not edit');
    expect(answers).toEqual([{ runId: CLAUDE, requestId: 'r1', allow: false }]);
  });
  it('stops the other agent at work before lifting its read-only when one seat’s process ends', () => {
    const { tables, interrupted, modes } = setup(); const order: string[] = [];
    const host = (tables as unknown as { host: TableHost }).host; const interrupt = host.interrupt; const setReadOnly = host.setReadOnly;
    host.interrupt = (runId, by) => { order.push(`interrupt ${runId} ${by}`); interrupt(runId, by); }; host.setReadOnly = (runId, readOnly) => { order.push(`readOnly ${runId} ${readOnly}`); setReadOnly(runId, readOnly); };
    tables.open(1, CLAUDE, CODEX, 'codex', 2); tables.send(CLAUDE, 'Review', []); order.length = 0;
    tables.ended(CODEX);
    // Trace's own stop, not the person's: its reply does not say "Stopped by you." (B1).
    expect(interrupted).toEqual([CLAUDE]); expect(order[0]).toBe(`interrupt ${CLAUDE} trace`); expect(modes[CLAUDE]).toBe(false);
  });
  it('passes the lead’s summary to a newcomer whose old turn ended after it', () => {
    const { tables, sent, say, done, last, runs } = setup();
    tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Build the phone chat view', images: 0 } });
    say(CLAUDE, 'Started on ChatView for the phone.');
    (runs[CODEX] as { busy?: boolean }).busy = true;
    tables.open(1, CLAUDE, CODEX, 'claude', 2); expect(last().table!.phase).toBe('joining');
    say(CLAUDE, 'Goal: phone chat.'); done(CLAUDE);
    expect(sent).toHaveLength(1);
    done(CODEX);
    expect(sent[1]).toMatchObject({ runId: CODEX, text: expect.stringContaining('Goal: phone chat.') }); expect(last().table!.phase).toBe('answering');
  });
  it('does not start the newcomer when Stop or an error ends the lead’s joining summary', () => {
    for (const how of ['stop', 'error'] as const) {
      const { tables, sent, say, observe, last } = setup();
      tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Build it', images: 0 } }); say(CLAUDE, 'Started.');
      tables.open(1, CLAUDE, CODEX, 'claude', 2); expect(last().table!.phase).toBe('joining');
      if (how === 'stop') tables.stop(CLAUDE);
      say(CLAUDE, 'Summary.'); observe(CLAUDE, how === 'error' ? 'Usage limit reached.' : null);
      expect(sent).toHaveLength(1); expect(last().table).toMatchObject({ phase: 'idle' });
    }
  });
  it('relays the end of a long answer, not its start', () => {
    const { tables, sent, say, done } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 1); tables.send(CLAUDE, 'Go', []);
    say(CLAUDE, `${'x'.repeat(13_000)}\nFiles changed: a.ts. Checks: tests pass.`); done(CLAUDE); say(CODEX, 'Ok.'); done(CODEX);
    const relayed = sent.find((item) => item.runId === CODEX && item.text.includes('Claude Code answered:'))!.text;
    expect(relayed).toContain('[… earlier part shortened by Trace]\n'); expect(relayed).toContain('Files changed: a.ts. Checks: tests pass.'); expect(relayed).not.toContain('x'.repeat(12_001));
  });
  it('marks a table the person closed, so every window forgets it and stops its partner', () => {
    const { tables, last } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 1); tables.close(CLAUDE);
    expect(last()).toEqual({ type: 'table', table: null, closed: true });
  });
});

describe('Round Table review record', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  it('records the reviewer findings, passes them to the driver only after the files are noted, and follows them to verified', async () => {
    const { tables, sent, say, done, last } = setup(); let state = 'a'.repeat(64);
    (tables as unknown as { host: TableHost }).host.stateOf = async () => state;
    tables.open(1, CLAUDE, CODEX, 'claude', 3);
    tables.send(CLAUDE, 'Review the change.', []); expect(sent[1].text).toContain('FINDING high|medium|low');
    say(CLAUDE, 'I changed the parser.'); done(CLAUDE);
    say(CODEX, 'Two problems.\nFINDING high src/parse.ts:40 — drops the last line\nFINDING low docs/a.md — typo'); done(CODEX);
    // Nobody starts the next turn until the record and the files' state are in.
    expect(sent).toHaveLength(2); await settle();
    expect(last().table!.findings).toMatchObject([{ id: 'F1', severity: 'high', evidence: 'src/parse.ts:40', status: 'open', reviewedAt: 'a'.repeat(12) }, { id: 'F2', severity: 'low', status: 'open' }]);
    expect(last().table!.findings![0].filesChanged).toBeUndefined();
    const driverTurn = sent.find((item) => item.runId === CLAUDE && item.text.includes('Open findings'))!; expect(driverTurn.text).toContain('F1 (high, src/parse.ts:40): drops the last line');
    state = 'b'.repeat(64);
    say(CLAUDE, 'FIXED F1: kept the last line\nDECLINED F2: the typo is in a quote'); done(CLAUDE); say(CODEX, 'Waiting for the fix.'); done(CODEX); await settle();
    expect(last().table!.findings!.map((item) => item.status)).toEqual(['fixed', 'declined']); expect(last().table!.findings![0]).toMatchObject({ reviewedAt: 'a'.repeat(12), changedAt: 'b'.repeat(12) });
    expect(sent.at(-1)!.text).toContain('waiting for your check'); expect(sent.at(-1)!.runId).toBe(CODEX);
    say(CLAUDE, 'Done.'); done(CLAUDE); say(CODEX, 'VERIFIED F1\nREOPENED F2: it is not a quote'); done(CODEX); await settle();
    expect(last().table!.findings!.map((item) => item.status)).toEqual(['verified', 'open']);
  });
  it('marks a finding uncertain when files changed while it was reviewed, and reads answers before a waiting message goes', async () => {
    const { tables, sent, say, done, last } = setup(); let state = 'a'.repeat(64);
    (tables as unknown as { host: TableHost }).host.stateOf = async () => state;
    tables.open(1, CLAUDE, CODEX, 'claude', 3); tables.send(CLAUDE, 'Fix and review.', []);
    state = 'c'.repeat(64); // The driver edits while the reviewer reads.
    tables.send(CLAUDE, 'Also check the docs.', []);
    say(CLAUDE, 'Edited.'); done(CLAUDE); say(CODEX, 'FINDING medium src/x.ts:1 — off by one'); done(CODEX); await settle();
    expect(last().table!.findings![0]).toMatchObject({ id: 'F1', filesChanged: true, reviewedAt: 'c'.repeat(12) });
    expect(sent.slice(-2).map((item) => item.text)).toEqual([expect.stringContaining('Also check the docs.'), expect.stringContaining('Also check the docs.')]);
  });
});

describe('Round Table after a restart', () => {
  const image = { mediaType: 'image/png' as const, data: 'iVBORw0KGgo=' };
  it('publishes a message queued while the agents work, so a restart before they finish keeps its text and images', () => {
    const before = setup(); before.tables.open(1, CLAUDE, CODEX, 'claude', 2); before.tables.send(CLAUDE, 'Start.', []);
    before.tables.send(CLAUDE, 'Then check the docs.', [image]);
    const saved = before.last().table!; expect(saved).toMatchObject({ waiting: 'Then check the docs.', waitingImages: [image] });
    // Trace quits before either agent finishes; the window saved that state, and the table opens again from it.
    const after = setup(); after.tables.open(1, CLAUDE, CODEX, 'claude', 2, { findings: saved.findings, waiting: saved.waiting, waitingImages: saved.waitingImages });
    expect(after.last().table).toMatchObject({ waiting: 'Then check the docs.', waitingKept: true }); expect(after.sent).toHaveLength(0);
    expect(() => after.tables.send(CLAUDE, 'Something new', [])).toThrow(/Send it or drop it first/);
    after.tables.waiting(CLAUDE, true);
    expect(after.sent.map((item) => item.runId)).toEqual([CLAUDE, CODEX]); expect(after.sent[0].text).toContain('Then check the docs.');
    expect(after.last().table!.waiting).toBeUndefined();
  });
  it('keeps a seat’s @name catch-up note through a restart, and gives it with the seat’s next message', () => {
    const before = setup(); before.tables.open(1, CLAUDE, CODEX, 'claude', 0);
    before.tables.send(CLAUDE, '@Codex is the cache safe?', []); before.say(CODEX, 'Yes, keyed per user.'); before.done(CODEX);
    const saved = before.last().table!;
    expect(saved.missed).toEqual([{ session: 'lead', notes: [expect.stringContaining('Yes, keyed per user.')] }]);
    // The window saves it, and the host takes it back when the table opens again.
    expect(chatRequestSchema.safeParse({ action: 'table-open', sessionId: 'lead', runId: CLAUDE, partner: { sessionId: 'partner', runId: CODEX }, driver: 'claude', rounds: 0, rejoin: true, missed: saved.missed }).success).toBe(true);
    const after = setup(); after.tables.open(1, CLAUDE, CODEX, 'claude', 0, { rejoin: true, missed: saved.missed });
    after.tables.send(CLAUDE, 'Then ship it.', []);
    const toClaude = after.sent.find((item) => item.runId === CLAUDE)!.text;
    expect(toClaude).toContain('The person wrote to Codex only'); expect(toClaude).toContain('Yes, keyed per user.');
    expect(after.sent.find((item) => item.runId === CODEX)!.text).not.toContain('while you waited');
    // Given once: the state no longer carries it.
    expect(after.last().table!.missed).toBeUndefined();
  });
  it('refuses to send a kept @name message whose seat is gone, and keeps it to drop', () => {
    const { tables, sent, last } = setup();
    // Saved as "@Gemini …" at a table that had a Gemini seat; it opens again with Claude Code and Codex.
    tables.open(1, CLAUDE, CODEX, 'claude', 2, { waiting: '@Gemini check the docs' });
    expect(() => tables.waiting(CLAUDE, true)).toThrow(expect.objectContaining({ code: 'TABLE_NAME', message: expect.stringContaining('for @Gemini') }));
    expect(sent).toEqual([]); expect(last().table).toMatchObject({ waiting: '@Gemini check the docs', waitingKept: true });
    tables.waiting(CLAUDE, false); expect(last().table!.waiting).toBeUndefined();
  });
  it('keeps findings, and an image-only message, and says when images are too large to keep', () => {
    const { tables, sent, last } = setup();
    const finding = { id: 'F1', severity: 'high' as const, evidence: 'a.ts:1', text: 'bug', status: 'fixed' as const, response: 'done', check: '', reviewedAt: 'aaaaaaaaaaaa', changedAt: null, round: 1, at: '2026-11-10T00:00:00.000Z' };
    tables.open(1, CLAUDE, CODEX, 'claude', 2, { findings: [finding], waitingImages: [image] });
    expect(last().table).toMatchObject({ findings: [finding], waiting: '', waitingImages: [image], waitingKept: true });
    tables.stop(CLAUDE); expect(last().table!.waitingKept).toBe(true); tables.waiting(CLAUDE, false); expect(sent).toHaveLength(0); expect(last().table!.waiting).toBeUndefined();
    const big = setup(); big.tables.open(1, CLAUDE, CODEX, 'claude', 2); big.tables.send(CLAUDE, 'Go.', []);
    big.tables.send(CLAUDE, 'Look at these.', [{ mediaType: 'image/png', data: 'A'.repeat(KEEP_IMAGES + 4) }]);
    expect(big.last().table).toMatchObject({ waiting: 'Look at these.', waitingImagesDropped: 1 }); expect(big.last().table!.waitingImages).toBeUndefined();
  });
  it('a kept message that was only images too large to keep is not held empty: the table takes messages, and says so', () => {
    const { tables, sent, last, events } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 2, { waiting: '' });
    expect(last().table!.waiting).toBeUndefined(); expect(last().table!.waitingKept).toBeUndefined();
    expect(events.some((envelope) => envelope.event.type === 'notice' && envelope.event.text.includes('only images'))).toBe(true);
    tables.send(CLAUDE, 'Go on.', []); expect(sent.map((each) => each.runId)).toEqual([CLAUDE, CODEX]);
  });
});

describe('a seat’s turn aside: its automatic handoff (1.47)', () => {
  const notices = (events: ChatEnvelope[]) => events.flatMap((envelope) => envelope.event.type === 'notice' ? [envelope.event.text] : []);
  it('asks one seat alone while the table rests: nothing relayed, no answer, no round, nothing read into the record', () => {
    const { tables, sent, say, done, last, events } = setup(); tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.aside(CLAUDE, CODEX, 'Save a handoff.');
    expect(sent).toEqual([{ runId: CODEX, text: 'Save a handoff.' }]);
    expect(notices(events).at(-1)).toBe('Codex\'s context is nearly full, so Trace asked it alone to save a handoff.');
    say(CODEX, 'FINDING high src/a.ts:1 — saved the handoff'); done(CODEX);
    // The reply goes to no other seat, starts no round and is no finding.
    expect(sent).toHaveLength(1); expect(last().table).toMatchObject({ phase: 'idle', round: 0, findings: [] });
    // The next message is the person's, to every seat, with nothing of the handoff turn in it.
    tables.send(CLAUDE, 'Next question', []); expect(sent.slice(1).map((item) => item.runId)).toEqual([CLAUDE, CODEX]);
    for (const item of sent.slice(1)) expect(item.text).not.toContain('saved the handoff');
    expect(last().table).toMatchObject({ phase: 'answering', round: 0 });
  });
  it('keeps the person’s message waiting while the handoff turn runs, and sends it to every seat once it ends', () => {
    const { tables, sent, done, last } = setup(); tables.open(1, CLAUDE, CODEX, 'claude', 1);
    tables.aside(CLAUDE, CLAUDE, 'Save a handoff.');
    tables.send(CLAUDE, 'Next question', []);
    expect(sent).toHaveLength(1); expect(last().table).toMatchObject({ phase: 'idle', waiting: 'Next question' });
    done(CLAUDE);
    expect(sent.slice(1).map((item) => item.runId)).toEqual([CLAUDE, CODEX]); expect(sent[2].text).toContain('Next question');
    expect(last().table).toMatchObject({ phase: 'answering' }); expect(last().table!.waiting).toBeUndefined();
  });
  it('is refused while a seat works, a message waits or the chat does not sit there, and changes nothing then', () => {
    const { tables, sent, done } = setup(); tables.open(1, CLAUDE, CODEX, 'claude', 0);
    tables.send(CLAUDE, 'Question', []); expect(sent).toHaveLength(2);
    expect(() => tables.aside(CLAUDE, CODEX, 'Save a handoff.')).toThrow('at work');
    // The driver finished (no rounds): one seat busy is enough to wait.
    done(CLAUDE); expect(() => tables.aside(CLAUDE, CLAUDE, 'Save a handoff.')).toThrow('at work');
    tables.send(CLAUDE, 'Queued', []); done(CODEX);
    expect(() => tables.aside(CLAUDE, '33333333-3333-4333-8333-333333333333', 'Save a handoff.')).toThrow('does not sit');
    expect(sent.filter((item) => item.text === 'Save a handoff.')).toEqual([]);
    expect(() => tables.aside(CODEX, CODEX, 'Save a handoff.')).toThrow('no Round Table');
  });
  it('compacts a seat as a turn of its own, and says why; an agent that cannot compact is refused and stays free', () => {
    const { tables, sent, done, compacted, events, last } = setup(); tables.open(1, CLAUDE, CODEX, 'claude', 1);
    tables.aside(CLAUDE, CODEX, null);
    expect(compacted).toEqual([CODEX]); expect(sent).toEqual([]); expect(notices(events).at(-1)).toContain('Codex\'s handoff is saved in shared memory, so Trace compacts its conversation');
    tables.send(CLAUDE, 'After', []); expect(sent).toEqual([]); done(CODEX);
    expect(sent.map((item) => item.runId)).toEqual([CLAUDE, CODEX]); expect(last().table).toMatchObject({ phase: 'answering' });
    const plain = setup({ compacts: false }); plain.tables.open(1, CLAUDE, CODEX, 'claude', 1);
    expect(() => plain.tables.aside(CLAUDE, CODEX, null)).toThrow('cannot compact');
    plain.tables.send(CLAUDE, 'Now', []); expect(plain.sent.map((item) => item.runId)).toEqual([CLAUDE, CODEX]);
  });
});

describe('a read-only seat at Full access', () => {
  it('is allowed its commands at once, but Claude’s questions wait for the person (an unanswered Allow told Claude nobody answered)', () => {
    const answered: string[] = []; const host = { run: () => ({ permissions: 'full' }), answer: (_runId: string, requestId: string) => { answered.push(requestId); } } as unknown as Parameters<typeof allowAtFull>[0];
    expect(allowAtFull(host, 'r', { requestId: 'b1', toolName: 'Bash', input: { command: 'ls' } })).toBe(true);
    expect(allowAtFull(host, 'r', { requestId: 'q1', toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [{ label: 'A' }] }] } })).toBe(false);
    expect(answered).toEqual(['b1']);
  });
});

describe('a message for some seats only (@names at its start, from 1.59.1)', () => {
  it('goes to the named seat alone, with no rounds, and the other seat sees it and the answer with its next message', () => {
    const { tables, sent, say, done, last, events } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, '@Codex is the cache safe here?', []);
    expect(sent.map((item) => item.runId)).toEqual([CODEX]);
    expect(sent[0].text).toContain('@Codex is the cache safe here?'); expect(sent[0].text).toContain('The person wrote this to you only');
    expect(events.some((envelope) => envelope.event.type === 'notice' && envelope.event.text.startsWith('Sent to Codex only.'))).toBe(true);
    say(CODEX, 'Yes, it is keyed per user.'); done(CODEX);
    // No discussion round follows: the table rests.
    expect(sent).toHaveLength(1); expect(last().table?.phase).toBe('idle');
    // The next message to everyone brings Claude up to date first, once.
    tables.send(CLAUDE, 'Then ship it.', []);
    const toClaude = sent.filter((item) => item.runId === CLAUDE).map((item) => item.text);
    expect(toClaude).toHaveLength(1); expect(toClaude[0]).toContain('The person wrote to Codex only'); expect(toClaude[0]).toContain('Yes, it is keyed per user.');
    expect(toClaude[0].indexOf('keyed per user')).toBeLessThan(toClaude[0].indexOf('Then ship it.'));
    expect(sent.filter((item) => item.runId === CODEX).at(-1)!.text).not.toContain('while you waited');
  });
  it('lets the driver edit when it alone is asked, and keeps the reviewer read-only', () => {
    const { tables, modes } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, '@Claude fix the typo in the README', []);
    expect(modes[CLAUDE]).toBe(false); expect(modes[CODEX]).toBe(true);
  });
  it('sends "@ClaudeCode2" to that numbered seat alone, and lists numbered names so, which reads the same before any text', () => {
    const { tables, sent } = setup({ engines: ['claude', 'claude'] });
    tables.open(1, CLAUDE, CODEX, 'claude', 0);
    expect(() => tables.send(CLAUDE, '@Gemini hi', [])).toThrow(expect.objectContaining({ code: 'TABLE_NAME', message: expect.stringContaining('@ClaudeCode and @ClaudeCode2;') }));
    tables.send(CLAUDE, '@ClaudeCode2 look at this', []); expect(sent.map((item) => item.runId)).toEqual([CODEX]);
  });
  it('refuses a name no seat answers to, and does not merge a waiting message for other seats', () => {
    const { tables, sent } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 0);
    expect(() => tables.send(CLAUDE, '@Gemini hi', [])).toThrow(expect.objectContaining({ code: 'TABLE_NAME', message: expect.stringContaining('@ClaudeCode and @Codex') }));
    expect(sent).toEqual([]);
    // Codex is busy with the first, so the next ones wait: another for Codex joins it, one for everyone is refused.
    tables.send(CLAUDE, '@Codex first', []); tables.send(CLAUDE, '@Codex and also this', []);
    expect(() => tables.send(CLAUDE, 'everyone now', [])).toThrow(expect.objectContaining({ code: 'TABLE_WAITING_OTHER', message: expect.stringContaining('A message for Codex is already waiting') }));
    expect(sent.map((item) => item.runId)).toEqual([CODEX]);
  });
  it('treats every seat named as a message to everyone, with its discussion', () => {
    const { tables, sent } = setup();
    tables.open(1, CLAUDE, CODEX, 'claude', 1);
    tables.send(CLAUDE, '@Claude @Codex what do you both think?', []);
    expect(sent.map((item) => item.runId)).toEqual([CLAUDE, CODEX]); expect(sent[0].text).toContain('Discuss this first');
  });
});

describe('an agent seated by an @name in a chat under way (from 1.59.1)', () => {
  it('gets the lead’s summary and the latest messages with the message that called it, and answers it alone', () => {
    const { tables, sent, say, done, runs } = setup();
    // The chat so far, before any table.
    tables.observe({ sessionId: runs[CLAUDE].sessionId, runId: CLAUDE, event: { type: 'user', text: 'Add a dark mode', images: 0 } });
    say(CLAUDE, 'Dark mode added behind a setting.');
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    // The lead sums the conversation up for Codex first; the message that called Codex waits for that.
    expect(sent.map((item) => item.runId)).toEqual([CLAUDE]); expect(sent[0].text).toContain('Write a short summary');
    tables.send(CLAUDE, '@Codex does the dark mode look right?', []);
    say(CLAUDE, 'Summary: dark mode is in, behind a setting.'); done(CLAUDE);
    const toCodex = sent.filter((item) => item.runId === CODEX).map((item) => item.text);
    expect(toCodex).toHaveLength(1);
    expect(toCodex[0]).toContain('Summary: dark mode is in'); expect(toCodex[0]).toContain('Dark mode added behind a setting.');
    expect(toCodex[0].indexOf('Summary: dark mode')).toBeLessThan(toCodex[0].indexOf('@Codex does the dark mode look right?'));
    // Only Codex was asked.
    expect(sent.filter((item) => item.runId === CLAUDE)).toHaveLength(1);
  });
});

describe('raising Rounds while a turn is under way', () => {
  it('does not start a discussion after an @name turn, Stop, a failed turn or a joining summary', () => {
    for (const how of ['direct', 'stop', 'error', 'joining'] as const) {
      const { tables, sent, say, done, observe, last } = setup();
      if (how === 'joining') { tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Build it', images: 0 } }); say(CLAUDE, 'Started.'); }
      tables.open(1, CLAUDE, CODEX, 'claude', 0);
      if (how === 'direct') tables.send(CLAUDE, '@Codex is it safe?', []);
      if (how === 'stop' || how === 'error') tables.send(CLAUDE, 'Plan?', []);
      if (how === 'stop') tables.stop(CLAUDE);
      if (how === 'joining') { say(CLAUDE, 'Summary.'); done(CLAUDE); }
      const before = sent.length;
      tables.setRounds(CLAUDE, 3);
      if (how === 'error') { say(CLAUDE, 'A.'); done(CLAUDE); say(CODEX, 'B.'); observe(CODEX, 'Usage limit reached.'); }
      else { if (how === 'stop') { say(CLAUDE, 'A.'); done(CLAUDE); } say(CODEX, 'B.'); done(CODEX); }
      expect(sent.slice(before).filter((item) => item.text.includes('round 1 of 3'))).toEqual([]);
      expect(last().table).toMatchObject({ phase: 'idle', rounds: 3 });
    }
  });
});

describe('the lead’s joining summary', () => {
  it('is not read into the review record', () => {
    const { tables, say, done, last } = setup();
    tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Review the parser', images: 0 } }); say(CLAUDE, 'Started.');
    // Codex drives, so the lead is a reviewer whose lines would be read as findings.
    tables.open(1, CLAUDE, CODEX, 'codex', 1);
    say(CLAUDE, 'Summary: we found\nFINDING high src/parse.ts:40 — drops the last line'); done(CLAUDE);
    say(CODEX, 'Caught up.'); done(CODEX);
    expect(last().table).toMatchObject({ phase: 'idle', findings: [] });
  });
  it('is not passed on when it failed, even if the newcomer’s old turn ends after it: the latest messages go instead, with why', () => {
    for (const waiting of [false, true]) {
      const { tables, sent, say, observe, done, last, runs } = setup();
      tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Build the phone chat view', images: 0 } }); say(CLAUDE, 'Started on ChatView.');
      (runs[CODEX] as { busy?: boolean }).busy = true;
      tables.open(1, CLAUDE, CODEX, 'claude', 2);
      if (waiting) tables.send(CLAUDE, '@Codex what is left?', []);
      say(CLAUDE, 'Half a summ'); observe(CLAUDE, 'Usage limit reached.');
      done(CODEX);
      if (!waiting) { expect(sent).toHaveLength(1); expect(last().table).toMatchObject({ phase: 'idle' }); tables.send(CLAUDE, 'What is left?', []); }
      const toCodex = sent.filter((item) => item.runId === CODEX).map((item) => item.text);
      expect(toCodex).toHaveLength(1); expect(toCodex[0]).not.toContain('Half a summ');
      expect(toCodex[0]).toContain('Claude Code could not write a summary of it for you'); expect(toCodex[0]).toContain('The person: Build the phone chat view');
    }
  });
  it('is passed on when it was complete before Stop, which ends only the newcomer’s old turn', () => {
    for (const waiting of [false, true]) {
      const { tables, sent, say, done, last, runs } = setup();
      tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Add a dark mode', images: 0 } }); say(CLAUDE, 'Dark mode added.');
      (runs[CODEX] as { busy?: boolean }).busy = true;
      tables.open(1, CLAUDE, CODEX, 'claude', 2);
      if (waiting) tables.send(CLAUDE, '@Codex does it look right?', []);
      say(CLAUDE, 'Summary: dark mode is in.'); done(CLAUDE);
      tables.stop(CLAUDE); done(CODEX);
      // Stop starts nobody: without a waiting message the summary goes with the person's next one.
      if (!waiting) { expect(sent.filter((item) => item.runId === CODEX)).toEqual([]); expect(last().table).toMatchObject({ phase: 'idle' }); tables.send(CLAUDE, 'What is left?', []); }
      const toCodex = sent.filter((item) => item.runId === CODEX).map((item) => item.text);
      expect(toCodex).toHaveLength(1); expect(toCodex[0]).toContain('Summary: dark mode is in.'); expect(toCodex[0]).not.toContain('could not write a summary');
    }
  });
  it('names no file with @ to the newcomers, nor do the messages before it: failed, stopped, or complete before Stop', () => {
    for (const how of ['failed', 'stopped', 'complete'] as const) {
      const { tables, sent, say, observe, done, runs } = setup();
      tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Build it', images: 0 } }); say(CLAUDE, 'It says @/etc/a here.');
      (runs[CODEX] as { busy?: boolean }).busy = true; tables.open(1, CLAUDE, CODEX, 'claude', 2);
      if (how === 'complete') { say(CLAUDE, 'Summary: see @/etc/b.'); done(CLAUDE); tables.stop(CLAUDE); }
      else if (how === 'stopped') { say(CLAUDE, 'Half @/etc/b'); tables.stop(CLAUDE); done(CLAUDE); }
      else { say(CLAUDE, 'Half @/etc/b'); observe(CLAUDE, 'Usage limit reached.'); }
      done(CODEX); tables.send(CLAUDE, 'What is left?', []);
      const toCodex = sent.filter((item) => item.runId === CODEX).map((item) => item.text); expect(toCodex, how).toHaveLength(1);
      expect(toCodex[0], how).toContain('It says &#64;/etc/a here.'); expect(toCodex[0].includes('Summary: see &#64;/etc/b.'), how).toBe(how === 'complete'); expect(toCodex[0].includes('(it was stopped)'), how).toBe(how === 'stopped');
      expect(toCodex[0], how).not.toMatch(AT_FILE);
    }
  });
  it('reaches a newcomer whose old turn ends after it, with the message that waited', () => {
    const { tables, sent, say, done, runs } = setup();
    tables.observe({ sessionId: 'lead', runId: CLAUDE, event: { type: 'user', text: 'Add a dark mode', images: 0 } }); say(CLAUDE, 'Dark mode added.');
    (runs[CODEX] as { busy?: boolean }).busy = true;
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, '@Codex does it look right?', []);
    say(CLAUDE, 'Summary: dark mode is in.'); done(CLAUDE);
    expect(sent.filter((item) => item.runId === CODEX)).toEqual([]);
    done(CODEX);
    const toCodex = sent.filter((item) => item.runId === CODEX).map((item) => item.text);
    expect(toCodex).toHaveLength(1); expect(toCodex[0]).toContain('Summary: dark mode is in.'); expect(toCodex[0]).toContain('@Codex does it look right?');
  });
});

describe('a seat whose chat already failed (its done comes inside send)', () => {
  it('does not settle the table, or lift the driver’s read-only, while the other seats are still to start', () => {
    const { tables, sent, modes, last, runs } = setup();
    const host = (tables as unknown as { host: TableHost }).host; const send = host.send;
    host.send = (runId, text, images) => { send(runId, text, images); if (runId === CLAUDE) tables.observe({ sessionId: runs[CLAUDE].sessionId, runId: CLAUDE, event: { type: 'done', isError: true, error: 'Restart the channel to try again.' } }); };
    tables.open(1, CLAUDE, CODEX, 'claude', 2);
    tables.send(CLAUDE, 'Plan?', []);
    expect(sent.map((item) => item.runId)).toEqual([CLAUDE, CODEX]);
    // Codex is still at work: the table waits for it, and the driver stays read-only.
    expect(last().table).toMatchObject({ phase: 'answering' }); expect(modes[CLAUDE]).toBe(true);
  });
});
