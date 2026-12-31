import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { BotExtra } from '../bots/extra';
import { BotStore } from '../bots/store';
import { BotTeams } from '../bots/teams';
import { Backups, allowed } from './backups';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));
const TASK = '66666666-6666-4666-8666-666666666666';

/** Bots and added agents in a backup (docs/bots.md, section 2): what they are comes back, paused; no secret is ever in the file. */
describe('bots and added agents in backups', () => {
  function service() {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'backups-bots-'))); roots.push(base); const active = path.join(base, 'active'); const profile = path.join(base, 'profile'); fs.mkdirSync(active); fs.mkdirSync(profile);
    const write = (name: string, value: unknown) => { const file = path.join(active, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
    const backups = new Backups(base, active, profile, '1.120.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    const make = async () => (await backups.execute({ action: 'backup-create', includeLogs: true }) as { record: { id: string } }).record.id;
    const names = (id: string) => (JSON.parse(gunzipSync(fs.readFileSync(path.join(base, 'backups', `${id}.hub-backup.gz`))).toString()) as { entries: { path: string; content: string }[] }).entries;
    const restore = async (id: string) => (await backups.execute({ action: 'backup-restore', id }) as { restoredPath: string }).restoredPath;
    return { active, write, make, names, restore };
  }
  const bot = (engine: 'claude' | 'codex' | 'gemini', directory: string) => ({ name: engine, title: '', avatar: { kind: 'initial' as const, color: '#336699' }, engine: { engine, model: '' }, folder: { kind: 'project' as const, directory }, instructions: `Work as ${engine}.`, facts: ['A fact.'], skills: [], apps: [], permissions: 'ask' as const, routineLevel: 'ask' as const, budgets: { runsPerDay: 5, minutesPerRun: 10 } });

  it('brings Claude Code, Codex and Gemini bots, their routines, teams and choices back paused, with no run going on', async () => {
    const { active, make, restore } = service(); const store = new BotStore(active); const ids: string[] = [];
    for (const engine of ['claude', 'codex', 'gemini'] as const) { const made = store.saveBot(bot(engine, active)); ids.push(made.id); store.saveRoutine(made.id, { name: 'Morning', instruction: 'Look.', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' }, target: 'task', paused: false }); }
    store.change(ids[0], (item) => ({ ...item, routines: item.routines.map((routine) => ({ ...routine, active: { taskId: TASK, sessionId: TASK } })) }));
    fs.writeFileSync(path.join(active, 'bot-teams.json'), JSON.stringify({ teams: [{ id: TASK, directory: active, paused: false, lead: ids[0], createdAt: '2026-12-27T00:00:00.000Z' }], bots: { [ids[1]]: { role: 'reviewer' } } }));
    fs.writeFileSync(path.join(active, 'bots-extra.json'), JSON.stringify({ routines: {}, quiet: null, bots: { [ids[1]]: { outside: true } }, webhooks: { routines: {}, bots: { [ids[0]]: { id: TASK, shown: 'hook', url: 'https://example.com/private-hook', send: 'every', local: false } } } }));
    const restored = await restore(await make()); const back = new BotStore(restored).data();
    expect(back.pausedAll).toBe(true); expect(back.bots.map((item) => [item.id, item.engine.engine, item.instructions, item.routines.length])).toEqual(ids.map((id, index) => [id, ['claude', 'codex', 'gemini'][index], `Work as ${['claude', 'codex', 'gemini'][index]}.`, 1]));
    expect(back.bots[0].routines[0].active).toBeUndefined(); expect(store.data().pausedAll).toBe(false); expect(store.data().bots[0].routines[0].active).toBeDefined();
    // A folder inside Trace's storage follows it, for the bots and their team alike, so they stay one team.
    expect(back.bots.map((item) => item.folder)).toEqual(ids.map(() => ({ kind: 'project', directory: restored }))); const teams = new BotTeams(restored).data(); expect(teams.teams[0]).toMatchObject({ directory: restored, lead: ids[0] }); expect(teams.bots[ids[1]].role).toBe('reviewer');
    const extra = new BotExtra(restored).data(); expect(extra.bots[ids[1]].outside).toBe(true); expect(extra.webhooks).toEqual({ routines: {}, bots: {} });
  });
  it('never holds a secret, what bots did, or the confirmation that lets an added agent start', async () => {
    const { write, make, names, restore } = service(); const secret = ['bot-secrets.json', 'bot-send-secrets.json', 'discord.json', 'discord-secret.json', 'discord-posts.json', 'discord-identify.json', 'agents-confirmed.json', 'agents-received.json', 'bot-chats.json', 'bot-removed.json', 'bots/runs/a.json', 'bots/rooms/a.json', 'agents/Not An Id.json', 'agents/deep/aider.json', 'agents/notes.txt'];
    for (const name of secret) { write(name, { secret: 'PRIVATE' }); expect(allowed(name, true), name).toBe(false); }
    write('agents/aider.json', { id: 'aider' }); write('bots-extra.json', { quiet: null, webhooks: { bots: { x: { url: 'https://example.com/PRIVATE' } } } });
    const id = await make(); expect(names(id).map((entry) => entry.path).sort()).toEqual(['agents/aider.json', 'bots-extra.json']); expect(names(id).some((entry) => Buffer.from(entry.content, 'base64').toString().includes('PRIVATE'))).toBe(false);
    const restored = await restore(id); expect(JSON.parse(fs.readFileSync(path.join(restored, 'agents/aider.json'), 'utf8'))).toEqual({ id: 'aider' }); expect(fs.existsSync(path.join(restored, 'agents-confirmed.json'))).toBe(false);
  });
  it('holds which channels bots’ tasks opened, so a restored one still asks', async () => {
    const { write, make, restore } = service(); write('bot-task-channels.json', [TASK]); expect(new BotStore(await restore(await make())).taskChannels()).toEqual([TASK]);
  });
  it('keeps damaged bots as they are, and leaves out alert settings it cannot read', async () => {
    const { write, make, names, restore } = service(); write('bots.json', '{ broken'); write('bots-extra.json', '{ "url": "https://example.com/PRIVATE'); const id = await make();
    expect(names(id).map((entry) => entry.path)).toEqual(['bots.json']); const restored = await restore(id); expect(fs.readFileSync(path.join(restored, 'bots.json'), 'utf8')).toBe('{ broken'); expect(() => new BotStore(restored).data()).toThrow(/could not be read/);
  });
});
