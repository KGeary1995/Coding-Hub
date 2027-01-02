import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BotInput, RoutineInput } from '../../../shared/bots';
import { avatarImage, BotStore } from './store';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const store = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-')); roots.push(root); return new BotStore(root, () => new Date('2026-12-07T10:00:00Z')); };
export const botInput = (change: Partial<BotInput> = {}): BotInput => ({ name: 'Ops', title: 'Release manager', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'own' }, instructions: 'Keep releases moving.', facts: ['Lives in London'], skills: [], apps: [], permissions: 'edits', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, ...change });
export const scheduled = (change: Partial<RoutineInput> = {}): RoutineInput => ({ name: 'Morning check', instruction: 'Check the release board.', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' }, target: 'chat', paused: false, ...change });

describe('BotStore', () => {
  it('saves a bot with its own chat id and folder, and keeps both across edits', () => {
    const bots = store(); const made = bots.saveBot(botInput());
    expect(made.chatSessionId).toMatch(/^[0-9a-f-]{36}$/); expect(made.paused).toBe(false);
    const edited = bots.saveBot({ ...botInput({ name: 'Ops 2' }), id: made.id });
    expect(edited.chatSessionId).toBe(made.chatSessionId); expect(bots.bots()).toHaveLength(1);
    expect(fs.statSync(bots.folderOf(made)).isDirectory()).toBe(true);
  });

  it('refuses routines with more permission than the bot, and bad fields', () => {
    const bots = store();
    expect(() => bots.saveBot(botInput({ permissions: 'ask', routineLevel: 'full' }))).toThrow(/more permission/);
    expect(() => bots.saveBot(botInput({ avatar: { kind: 'initial', color: 'red' } }))).toThrow();
    expect(() => bots.saveBot(botInput({ apps: [{ name: 'Linear', url: 'http://mcp.example.com' }] }))).toThrow();
    expect(() => bots.saveBot(botInput({ folder: { kind: 'project', directory: 'relative/folder' } }))).toThrow(/absolute/);
    // A model as a channel takes it (the bot's chat and task channels get it): the pickers' IDs pass, free text does not.
    for (const model of ['claude-opus-5-5', 'opus[1m]', 'gpt-6.1-sol', 'gemini-4-neon-high']) expect(() => bots.saveBot(botInput({ engine: { engine: 'claude', model } })), model).not.toThrow();
    expect(() => bots.saveBot(botInput({ engine: { engine: 'custom', agent: 'hermes', model: 'nous:openai/gpt-5.5' } }))).not.toThrow();
    for (const model of ['Opus 5.5', '--model']) expect(() => bots.saveBot(botInput({ engine: { engine: 'claude', model } })), model).toThrow(/exact ID/);
    expect(bots.saveBot(botInput({ engine: { engine: 'claude', model: ' opus ' } })).engine.model).toBe('opus');
    expect(() => bots.saveBot(botInput({ engine: { engine: 'claude', model: 'x'.repeat(161) } }))).toThrow();
    // A custom agent's model as its definition takes it (AGENT_MODEL): @ and + too, never an option or over 120.
    expect(bots.saveBot(botInput({ engine: { engine: 'custom', agent: 'hermes', model: 'ollama:llama3@latest' } })).engine.model).toBe('ollama:llama3@latest');
    for (const model of ['--yolo', 'two words', 'x'.repeat(121)]) expect(() => bots.saveBot(botInput({ engine: { engine: 'custom', agent: 'hermes', model } })), model).toThrow(/as the agent lists it/);
  });

  it('keeps a model saved before the check while it is unchanged, so other edits save, and refuses changing it to another bad one', () => {
    const bots = store(); const old = bots.saveBot(botInput()); bots.change(old.id, (item) => ({ ...item, engine: { engine: 'claude', model: 'Opus 5.5' } }));
    expect(bots.saveBot({ ...botInput({ name: 'Renamed', engine: { engine: 'claude', model: 'Opus 5.5' } }), id: old.id })).toMatchObject({ name: 'Renamed', engine: { model: 'Opus 5.5' } });
    expect(() => bots.saveBot({ ...botInput({ engine: { engine: 'claude', model: 'Opus 5' } }), id: old.id })).toThrow(/exact ID/);
    expect(bots.saveBot({ ...botInput({ engine: { engine: 'claude', model: 'opus' } }), id: old.id }).engine.model).toBe('opus');
    // A valid model saved with spaces round it is trimmed on the next save, though unchanged.
    bots.change(old.id, (item) => ({ ...item, engine: { engine: 'claude', model: 'opus ' } })); expect(bots.saveBot({ ...botInput({ engine: { engine: 'claude', model: 'opus ' } }), id: old.id }).engine.model).toBe('opus');
    const made = bots.saveBot(botInput());
    expect(() => bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'schedule', cron: '0 8 * *', timezone: 'Europe/London' } }))).toThrow();
    expect(() => bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'Nowhere/Here' } }))).toThrow();
    expect(() => bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'github', repos: ['not a repo'], events: ['pr-opened'] } }))).toThrow();
    // GitHub's names: nothing that climbs out of repos/<owner>/<name>, nor an owner GitHub would refuse.
    for (const bad of ['../..', 'o/..', 'o/.', '../r', '-o/r', 'o-/r', 'o--p/r', 'o_p/r', `${'o'.repeat(40)}/r`]) expect(() => bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'github', repos: [bad], events: ['pr-opened'] } })), bad).toThrow(/as GitHub writes it/);
    for (const good of ['o/.github', 'my-org/repo.js', 'O9/r_e-p.o', `${'o'.repeat(39)}/r`]) expect(() => bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'github', repos: [good], events: ['pr-opened'] } })), good).not.toThrow();
  });

  it('checks an avatar picture by its bytes', () => {
    const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64')}`;
    expect(avatarImage(png)).toBe(true);
    expect(avatarImage(`data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`)).toBe(false);
    expect(avatarImage('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(avatarImage(`data:image/jpeg;base64,${Buffer.alloc(97 * 1024, 0xff).toString('base64')}`)).toBe(false);
  });

  it('gives a webhook routine a secret once, keeps it out of bots.json, and drops it with the routine', () => {
    const bots = store(); const made = bots.saveBot(botInput());
    const saved = bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'webhook' } }));
    expect(saved.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(bots.secretOf(saved.routine.id)).toEqual({ botId: made.id, secret: saved.secret });
    expect(fs.readFileSync(path.join((bots as unknown as { root: string }).root, 'bots.json'), 'utf8')).not.toContain(saved.secret!);
    // Saved again: no new secret is shown.
    expect(bots.saveRoutine(made.id, { ...scheduled({ trigger: { kind: 'webhook' }, name: 'Renamed' }), id: saved.routine.id }).secret).toBeUndefined();
    const again = bots.newSecret(made.id, saved.routine.id); expect(again).not.toBe(saved.secret);
    bots.deleteRoutine(made.id, saved.routine.id); expect(bots.secretOf(saved.routine.id)).toBeNull();
  });

  it('keeps webhook secrets as the system encrypts them, seals a plain one on first read, and keeps them plain without a keychain', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-')); roots.push(root); let available = true;
    const cipher = { available: () => available, encrypt: (text: string) => Buffer.from(`sealed:${text}`).toString('base64'), decrypt: (value: string) => Buffer.from(value, 'base64').toString().replace(/^sealed:/, '') };
    const file = path.join(root, 'bot-secrets.json'); const bots = new BotStore(root, () => new Date('2026-12-07T10:00:00Z'), cipher); const made = bots.saveBot(botInput());
    const saved = bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'webhook' } }));
    expect(fs.readFileSync(file, 'utf8')).not.toContain(saved.secret!); expect(bots.secretOf(saved.routine.id)).toEqual({ botId: made.id, secret: saved.secret }); expect(bots.plainSecrets()).toBe(false);
    // A file an earlier Trace wrote: its plain secret still checks signatures, and is sealed as it is first read.
    const plain = 'p'.repeat(43); fs.writeFileSync(file, JSON.stringify({ routines: { [saved.routine.id]: { botId: made.id, secret: plain } } }));
    expect(bots.secretOf(saved.routine.id)).toEqual({ botId: made.id, secret: plain }); expect(fs.readFileSync(file, 'utf8')).not.toContain(plain);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).routines[saved.routine.id]).toEqual({ botId: made.id, sealed: expect.any(String) });
    // No keychain: a new secret is kept plain, says so, and still works; a plain one is left as it is.
    available = false; const fresh = bots.newSecret(made.id, saved.routine.id); expect(fs.readFileSync(file, 'utf8')).toContain(fresh);
    expect(bots.secretOf(saved.routine.id)).toEqual({ botId: made.id, secret: fresh }); expect(bots.plainSecrets()).toBe(true);
    // Once the system can encrypt again, it is sealed.
    available = true; expect(bots.secretOf(saved.routine.id)!.secret).toBe(fresh); expect(fs.readFileSync(file, 'utf8')).not.toContain(fresh); expect(bots.plainSecrets()).toBe(false);
  });

  it('keeps plain secrets working when encrypting throws though the system says it can encrypt', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-')); roots.push(root);
    const broken = { available: () => true, encrypt: (): string => { throw new Error('keychain locked'); }, decrypt: (value: string) => value };
    const bots = new BotStore(root, () => new Date('2026-12-07T10:00:00Z'), broken); const made = bots.saveBot(botInput());
    const saved = bots.saveRoutine(made.id, scheduled({ trigger: { kind: 'webhook' } }));
    expect(bots.secretOf(saved.routine.id)).toEqual({ botId: made.id, secret: saved.secret }); expect(bots.plainSecrets()).toBe(true);
    const plain = 'q'.repeat(43); fs.writeFileSync(path.join(root, 'bot-secrets.json'), JSON.stringify({ routines: { [saved.routine.id]: { botId: made.id, secret: plain } } }));
    expect(bots.secretOf(saved.routine.id)).toEqual({ botId: made.id, secret: plain }); expect(fs.readFileSync(path.join(root, 'bot-secrets.json'), 'utf8')).toContain(plain);
  });

  it('keeps a routine’s checkedAt across edits that leave its trigger, and starts it again from now when the trigger changes', () => {
    let now = new Date('2026-12-07T10:00:00Z'); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-')); roots.push(root);
    const bots = new BotStore(root, () => now); const made = bots.saveBot(botInput());
    const first = bots.saveRoutine(made.id, scheduled()).routine; now = new Date('2026-12-08T10:00:00Z');
    expect(bots.saveRoutine(made.id, { ...scheduled({ instruction: 'Changed.' }), id: first.id }).routine.checkedAt).toBe(first.checkedAt);
    expect(bots.saveRoutine(made.id, { ...scheduled({ trigger: { kind: 'schedule', cron: '0 9 * * *', timezone: 'UTC' } }), id: first.id }).routine.checkedAt).toBe(now.toISOString());
  });

  it('keeps the newest 200 runs per bot, and none once the bot is deleted', () => {
    const bots = store(); const made = bots.saveBot(botInput()); const routineId = bots.saveRoutine(made.id, scheduled()).routine.id;
    for (let i = 0; i < 205; i++) bots.putRun({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, botId: made.id, routineId, trigger: 'schedule', at: new Date(Date.UTC(2026, 11, 7, 0, i)).toISOString(), result: 'done', note: `run ${i}` });
    const runs = bots.runs(made.id); expect(runs).toHaveLength(200); expect(runs[0].note).toBe('run 5');
    bots.putRun({ ...runs[0], result: 'failed' }); expect(bots.runs(made.id)[0].result).toBe('failed');
    bots.deleteBot(made.id); expect(bots.runs(made.id)).toEqual([]);
  });

  it('keeps each routine where its agent can run it, and keeps a task routine’s last run across edits', () => {
    const bots = store(); const made = bots.saveBot(botInput());
    const { routine } = bots.saveRoutine(made.id, scheduled());
    // Trace has no run on its own for Gemini CLI: a bot with such a routine cannot become a Gemini one, one whose routines run in its chat can.
    bots.saveRoutine(made.id, { ...scheduled({ target: 'fresh' }), id: routine.id });
    expect(() => bots.saveBot({ ...botInput({ engine: { engine: 'gemini', model: '' } }), id: made.id })).toThrow(/Change where they run/);
    bots.saveRoutine(made.id, { ...scheduled({ target: 'chat' }), id: routine.id });
    expect(bots.saveBot({ ...botInput({ engine: { engine: 'gemini', model: '' } }), id: made.id }).routines[0].target).toBe('chat');
    bots.saveRoutine(made.id, { ...scheduled({ target: 'task' }), id: routine.id });
    bots.changeRoutine(made.id, routine.id, (item) => ({ ...item, active: { taskId: '11111111-1111-4111-8111-111111111111', sessionId: '22222222-2222-4222-8222-222222222222' } }));
    expect(bots.saveBot({ ...botInput({ engine: { engine: 'gemini', model: '' } }), id: made.id }).engine.engine).toBe('gemini');
    bots.saveRoutine(made.id, { ...scheduled({ target: 'task', name: 'Renamed' }), id: routine.id });
    expect(bots.bot(made.id).routines[0]).toMatchObject({ name: 'Renamed', active: { taskId: '11111111-1111-4111-8111-111111111111' } });
    expect(() => bots.saveRoutine(made.id, scheduled({ target: 'fresh' }))).toThrow(/Gemini/);
  });
});

describe('the bots’ runs a day, kept apart from their records (audit 1.79.0, finding 9)', () => {
  it('never writes over a starts file it cannot read (in use just now, or damaged): the other bots’ starts today are kept for when it reads again', () => {
    const kept = store(); const root = (kept as unknown as { root: string }).root; const file = path.join(root, 'bot-starts.json');
    const [a, b, runA, runB, runC] = ['a', 'b', 'c', 'd', 'e'].map((char) => `${char.repeat(8)}-1111-4111-8111-111111111111`);
    kept.countStart(a, runA, '2026-12-07T09:00:00Z'); const good = fs.readFileSync(file, 'utf8');
    // A read that fails for a moment (a half-written or locked file reads as this): nothing is written, and nothing is counted from it.
    fs.writeFileSync(file, '{ "day": "2026-12-'); kept.countStart(b, runB, '2026-12-07T09:30:00Z');
    expect(fs.readFileSync(file, 'utf8')).toBe('{ "day": "2026-12-'); expect(kept.startsToday(a).size).toBe(0);
    // Readable again: Ops's start is still there, and the next start is counted beside it.
    fs.writeFileSync(file, good); kept.countStart(b, runC, '2026-12-07T09:45:00Z');
    expect([...kept.startsToday(a)]).toEqual([runA]); expect([...kept.startsToday(b)]).toEqual([runC]);
    // Damaged for good: left as it is, never emptied.
    fs.writeFileSync(file, 'not json'); kept.countStart(a, runB, '2026-12-07T10:00:00Z'); expect(fs.readFileSync(file, 'utf8')).toBe('not json');
  });
});
