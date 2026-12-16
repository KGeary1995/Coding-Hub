import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { QuietHours } from '../../../shared/bot-notify';
import { BotNotifier, noteBody, OUTSIDE_LABEL, PER_BOT, PER_HOUR, type BotNote } from './notify';
import { BotExtra } from './extra';
import { MAX_BOTS, MAX_ROUTINES } from '../../../shared/bots';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const BOT = '11111111-1111-4111-8111-111111111111'; const OTHER = '22222222-2222-4222-8222-222222222222'; const ROUTINE = '33333333-3333-4333-8333-333333333333';
function setup(start = '2026-12-08T12:00:00Z', quiet: QuietHours | null = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-notify-')); roots.push(root);
  const clock = { now: new Date(start) }; const phone: BotNote[] = []; const desktop: BotNote[] = []; const hours = { quiet }; const reach = { phone: true };
  const make = () => new BotNotifier(root, [{ quiet: 'hold', send: (note) => { phone.push(note); return reach.phone; } }, { quiet: 'drop', send: (note) => { desktop.push(note); } }], () => hours.quiet, () => clock.now);
  return { root, clock, phone, desktop, hours, reach, make, notifier: make() };
}
const tell = (said: string, change: Partial<Parameters<BotNotifier['tell']>[0]> = {}) => ({ botId: BOT, routineId: ROUTINE, title: 'Ops: Morning check', said, ...change });

describe('telling the person about bots', () => {
  it('sends to the phone and the desktop, and once per text a day for a routine, also after a restart', () => {
    const { clock, phone, desktop, make, notifier } = setup();
    expect(notifier.tell(tell('The build is red.'))).toEqual({ told: 'The build is red.', held: false });
    expect(phone).toEqual([{ botId: BOT, title: 'Ops: Morning check', body: 'The build is red.' }]); expect(desktop).toEqual(phone);
    // The same words (case and spaces aside) are a duplicate, from a new notifier too (bot-notify-seen.json).
    expect(make().tell(tell('  the BUILD   is red. '))).toEqual({ skipped: 'duplicate' });
    expect(notifier.tell(tell('The build is red.', { routineId: '44444444-4444-4444-8444-444444444444' }))).toMatchObject({ held: false });
    clock.now = new Date('2026-12-09T12:00:01Z'); expect(make().tell(tell('The build is red.'))).toMatchObject({ held: false }); expect(phone).toHaveLength(3);
  });

  it('keeps a run’s words for 20 hours, so tomorrow’s same report is told whatever its time, and never holds back a rule alert', () => {
    const { clock, phone, notifier } = setup('2026-12-08T09:00:30Z');
    notifier.tell(tell('Nothing new today.')); clock.now = new Date('2026-12-09T04:59:00Z'); expect(notifier.tell(tell('Nothing new today.'))).toEqual({ skipped: 'duplicate' });
    // The next morning's run, a few seconds earlier than yesterday's: told.
    clock.now = new Date('2026-12-09T09:00:10Z'); expect(notifier.tell(tell('Nothing new today.'))).toMatchObject({ held: false });
    const failed = { botId: BOT, routineId: ROUTINE, title: 'Ops: Morning check', rule: 'Failed: no such model.' };
    expect(notifier.tell(failed)).toMatchObject({ held: false }); expect(notifier.tell(failed)).toMatchObject({ held: false }); expect(notifier.tell({ ...failed, said: 'Same words.' })).toMatchObject({ held: false });
    expect(phone).toHaveLength(5);
    // The hourly caps still hold for them: 6 a bot this hour (yesterday's one aside).
    for (let i = 0; i < 3; i++) notifier.tell(failed); expect(phone.filter((note) => note.botId === BOT)).toHaveLength(1 + PER_BOT); expect(phone.at(-1)).toMatchObject({ title: 'More updates on the Bots page' });
  });

  it('keeps what it told through a clock set back, until now plus the window at most', () => {
    const { clock, root, make } = setup('2026-12-08T12:00:00Z');
    expect(make().tell(tell('The build is red.'))).toMatchObject({ held: false });
    // Set back two days: still a repeat, and the entry is dated now, not in the future.
    clock.now = new Date('2026-12-06T12:00:00Z'); expect(make().tell(tell('The build is red.'))).toEqual({ skipped: 'duplicate' });
    make().tell(tell('Something else.')); expect(Object.values(JSON.parse(fs.readFileSync(path.join(root, 'bot-notify-seen.json'), 'utf8')))).toEqual([clock.now.getTime(), clock.now.getTime()]);
    clock.now = new Date('2026-12-07T07:59:00Z'); expect(make().tell(tell('The build is red.'))).toEqual({ skipped: 'duplicate' });
    clock.now = new Date('2026-12-07T08:00:01Z'); expect(make().tell(tell('The build is red.'))).toMatchObject({ held: false });
  });

  it('tells at most 6 a bot and 20 in all an hour, then once that there is more, then nothing until the hour rolls', () => {
    const { clock, phone, notifier } = setup('2026-12-08T12:00:00Z');
    for (let i = 0; i < PER_BOT; i++) expect(notifier.tell(tell(`Update ${i}`))).toMatchObject({ held: false });
    expect(notifier.tell(tell('Update 6'))).toEqual({ skipped: 'capped' }); expect(notifier.tell(tell('Update 7'))).toEqual({ skipped: 'capped' });
    expect(phone).toHaveLength(PER_BOT + 1); expect(phone.at(-1)).toMatchObject({ botId: null, title: 'More updates on the Bots page' });
    // Another bot is not held back by the first one's cap, up to 20 in all.
    const bots = Array.from({ length: 4 }, (_, index) => `5555555${index}-5555-4555-8555-555555555555`);
    let told = PER_BOT; for (const botId of bots) for (let i = 0; i < PER_BOT; i++) if ('told' in notifier.tell(tell(`Other ${i}`, { botId }))) told++;
    expect(told).toBe(PER_HOUR); expect(phone).toHaveLength(PER_HOUR + 1);
    clock.now = new Date('2026-12-08T13:00:00Z'); expect(notifier.tell(tell('Update 6'))).toMatchObject({ held: false });
    // A capped text was never told, so it may be told in the next hour.
    expect(phone.at(-1)).toMatchObject({ body: 'Update 6' });
  });

  it('holds phone alerts through quiet hours, leaves the desktop out, and sends what waited as one after them, across a restart', async () => {
    const { clock, phone, desktop, make, notifier } = setup('2026-12-08T23:30:00Z', { from: '22:00', to: '07:00', timezone: 'UTC' });
    expect(notifier.tell(tell('The build is red.'))).toEqual({ told: 'The build is red.', held: true });
    expect(notifier.tell(tell('Standup ready.', { botId: OTHER, title: 'Standup: Daily standup' }))).toMatchObject({ held: true });
    expect(phone).toEqual([]); expect(desktop).toEqual([]);
    await notifier.flush(); expect(phone).toEqual([]);
    clock.now = new Date('2026-12-09T07:00:30Z'); const after = make(); await after.flush();
    expect(phone).toEqual([{ botId: null, title: 'While you were away: 2 updates', body: 'Ops: Morning check; Standup: Daily standup' }]); expect(desktop).toEqual([]);
    await after.flush(); expect(phone).toHaveLength(1);
    // One held alert goes as it was.
    clock.now = new Date('2026-12-09T23:00:00Z'); after.tell(tell('Night news.')); clock.now = new Date('2026-12-10T08:00:00Z'); await after.flush();
    expect(phone.at(-1)).toEqual({ botId: BOT, title: 'Ops: Morning check', body: 'Night news.' });
  });

  it('treats an unreadable list of held alerts as empty and replaces it, so it never blocks what waits after it', async () => {
    const { root, clock, phone, notifier } = setup('2026-12-08T23:30:00Z', { from: '22:00', to: '07:00', timezone: 'UTC' });
    const file = path.join(root, 'bot-notify-pending.json'); fs.writeFileSync(file, '{ not json');
    clock.now = new Date('2026-12-09T07:00:30Z'); await notifier.flush(); expect(phone).toEqual([]); expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ notes: [] });
    // Unreadable again while quiet hours hold an alert: the alert replaces it, and goes when they end.
    fs.writeFileSync(file, JSON.stringify({ notes: [{ botId: 'x' }] })); clock.now = new Date('2026-12-09T23:00:00Z');
    expect(notifier.tell(tell('Night news.'))).toMatchObject({ held: true }); clock.now = new Date('2026-12-10T07:30:00Z'); await notifier.flush();
    expect(phone).toEqual([{ botId: BOT, title: 'Ops: Morning check', body: 'Night news.' }]);
  });

  it('sends what waited to the desktop when no phone took it, so nothing held is lost', async () => {
    const { clock, phone, desktop, reach, notifier } = setup('2026-12-08T23:30:00Z', { from: '22:00', to: '07:00', timezone: 'UTC' });
    notifier.tell(tell('The build is red.')); notifier.tell(tell('Standup ready.', { botId: OTHER, title: 'Standup: Daily standup' })); expect(desktop).toEqual([]);
    reach.phone = false; clock.now = new Date('2026-12-09T07:00:30Z'); await notifier.flush();
    const away = { botId: null, title: 'While you were away: 2 updates', body: 'Ops: Morning check; Standup: Daily standup' };
    expect(phone).toEqual([away]); expect(desktop).toEqual([away]);
    // A phone that took it: the desktop is not told again.
    reach.phone = true; clock.now = new Date('2026-12-09T23:00:00Z'); notifier.tell(tell('Night news.')); clock.now = new Date('2026-12-10T08:00:00Z'); await notifier.flush(); expect(desktop).toEqual([away]); expect(phone).toHaveLength(2);
  });

  it('labels outside text, takes out its links and mentions, masks keys, and marks a run from while Trace was closed', () => {
    const body = noteBody({ said: 'PR from @mallory: see https://evil.example/x token ghp_abcdefghijklmnopqrstuvwxyz0123456789', untrusted: true });
    expect(body).toBe(`PR from mallory: see [link] token [redacted] ${OUTSIDE_LABEL}`);
    const closed = new Date(2026, 11, 8, 6, 5); expect(noteBody({ said: 'Standup ready.', closedAt: closed.toISOString() })).toBe('Standup ready. (while Trace was closed, 06:05)');
    const long = noteBody({ said: 'x'.repeat(400), untrusted: true }); expect(long).toHaveLength(200); expect(long.endsWith(`… ${OUTSIDE_LABEL}`)).toBe(true);
    expect(noteBody({ said: '   ' })).toBe('');
  });

  it('tells Trace’s rule first and the run’s line after it, cutting the run’s words before the rule', () => {
    expect(noteBody({ rule: 'Failed: no such model', said: 'Pick sonnet in its settings.' })).toBe('Failed: no such model. Pick sonnet in its settings.');
    expect(noteBody({ rule: 'Rate limited: 429. The routine waits an hour.', said: 'See https://evil.example/x', untrusted: true })).toBe(`Rate limited: 429. The routine waits an hour. See [link] ${OUTSIDE_LABEL}`);
    const long = noteBody({ rule: 'Failed: the build broke.', said: 'y'.repeat(400) }); expect(long).toHaveLength(200); expect(long.startsWith('Failed: the build broke. yyy')).toBe(true);
    expect(noteBody({ rule: 'z'.repeat(400), said: 'lost' })).toBe(`${'z'.repeat(199)}…`);
  });

  it('hashes Trace’s rule apart from a run’s words, so a run that copies the rule sentence does not stand for the real alert', () => {
    const { phone, notifier } = setup();
    expect(notifier.tell(tell('Failed: no such model.'))).toMatchObject({ held: false });
    expect(notifier.tell({ botId: BOT, routineId: ROUTINE, title: 'Ops: Morning check', rule: 'Failed: no such model.' })).toMatchObject({ told: 'Failed: no such model.' });
    expect(phone).toHaveLength(2);
  });
});

describe('bots-extra.json', () => {
  const ROUTINE_2 = '66666666-6666-4666-8666-666666666666';
  it('keeps each routine’s Tell me choice and the quiet hours, and forgets deleted routines', () => {
    const { root } = setup(); const extra = new BotExtra(root);
    expect(extra.notify(ROUTINE)).toBe('important'); expect(extra.quiet()).toBeNull();
    extra.setNotify(ROUTINE, 'always'); extra.setNotify(ROUTINE_2, 'never'); extra.setQuiet({ from: '22:00', to: '07:00', timezone: 'Europe/London' });
    const again = new BotExtra(root); expect(again.notify(ROUTINE)).toBe('always'); expect(again.notify(ROUTINE_2)).toBe('never'); expect(again.quiet()).toEqual({ from: '22:00', to: '07:00', timezone: 'Europe/London' });
    again.forget([ROUTINE]); expect(again.data().routines).toEqual({ [ROUTINE_2]: { notify: 'never' } });
    again.setQuiet(null); expect(again.quiet()).toBeNull();
  });
  it('reads a file with a key it does not know (a later Trace’s), dropping it, and trims to the caps rather than failing', () => {
    const { root } = setup(); const extra = new BotExtra(root); const file = path.join(root, 'bots-extra.json');
    fs.writeFileSync(file, JSON.stringify({ routines: { [ROUTINE]: { notify: 'always' } }, quiet: null, discord: { channel: 'x' } }));
    expect(extra.data()).toEqual({ routines: { [ROUTINE]: { notify: 'always' } }, quiet: null, bots: {}, webhooks: { routines: {}, bots: {} } }); expect(extra.notify(ROUTINE)).toBe('always');
    extra.setQuiet({ from: '22:00', to: '07:00', timezone: 'UTC' }); expect(JSON.parse(fs.readFileSync(file, 'utf8'))).not.toHaveProperty('discord');
    // 1,000 routines at most (50 bots of 20): the oldest choices go first; one saved again counts as new.
    const ids = Array.from({ length: MAX_BOTS * MAX_ROUTINES }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    fs.writeFileSync(file, JSON.stringify({ routines: Object.fromEntries(ids.map((id) => [id, { notify: 'never' }])), quiet: null }));
    extra.setNotify(ids[0], 'always'); extra.setNotify(ROUTINE, 'always');
    const kept = Object.keys(extra.data().routines); expect(MAX_BOTS * MAX_ROUTINES).toBe(1000); expect(kept).toHaveLength(1000); expect(kept).not.toContain(ids[1]); expect(kept.slice(-2)).toEqual([ids[0], ROUTINE]);
    expect(() => extra.setQuiet({ from: '22:00', to: '07:00', timezone: 'Mars/Base' })).toThrow(/alert settings could not be saved: Choose a time zone/);
  });

  it('refuses bad data, and leaves an unreadable file as it is', () => {
    const { root } = setup(); const extra = new BotExtra(root);
    expect(() => extra.setQuiet({ from: '25:00', to: '07:00', timezone: 'UTC' })).toThrow(); expect(() => extra.setQuiet({ from: '22:00', to: '07:00', timezone: 'Mars/Base' })).toThrow();
    expect(() => extra.setNotify(ROUTINE, 'loud' as never)).toThrow(); expect(() => extra.setNotify('not-a-uuid', 'always')).toThrow();
    const file = path.join(root, 'bots-extra.json'); expect(fs.existsSync(file)).toBe(false);
    for (const bad of ['{', JSON.stringify({ routines: { [ROUTINE]: { notify: 'loud' } }, quiet: null }), JSON.stringify({ routines: {}, quiet: { from: '22:00', to: '07:00' } })]) {
      fs.writeFileSync(file, bad);
      expect(() => extra.data()).toThrow(/could not be read/); expect(extra.notify(ROUTINE)).toBe('important'); expect(extra.quiet()).toBeNull();
      expect(() => extra.setNotify(ROUTINE, 'always')).toThrow(/could not be read/); expect(fs.readFileSync(file, 'utf8')).toBe(bad);
    }
  });
});

describe('Discord as a sink (section 18)', () => {
  it('is sent at once in quiet hours, marked silent, with the routine and the longer text; the phone’s waiting note keeps only its own fields', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-notify-')); roots.push(root); const discord: { note: BotNote; silent?: boolean }[] = []; const phone: BotNote[] = [];
    const hours = { quiet: { from: '22:00', to: '07:00', timezone: 'UTC' } as QuietHours | null }; const clock = { now: new Date('2026-12-08T23:00:00Z') };
    const notifier = new BotNotifier(root, [{ quiet: 'hold', send: (note) => { phone.push(note); return true; } }, { quiet: 'silent', send: (note, silent) => { discord.push({ note, silent }); } }], () => hours.quiet, () => clock.now);
    const long = 'word '.repeat(100).trim();
    expect(notifier.tell(tell(long, { routine: 'Morning check', summary: true }))).toMatchObject({ held: true });
    expect(discord).toHaveLength(1); expect(discord[0].silent).toBe(true); expect(discord[0].note).toMatchObject({ botId: BOT, routine: 'Morning check', summary: true, long });
    expect(discord[0].note.body.length).toBeLessThanOrEqual(200); expect(phone).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'bot-notify-pending.json'), 'utf8')).notes[0]).toEqual({ botId: BOT, title: 'Ops: Morning check', body: discord[0].note.body });
    hours.quiet = null; notifier.tell(tell('Out of quiet hours.', { routine: 'Morning check' })); expect(discord.at(-1)!.silent).toBe(false);
  });
});
