import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DEFAULT_PREFERENCES, type DayUsage, type HubPreferences, type UsageRecord } from '../../../shared/hub';
import type { ProjectTemplate } from '../../../shared/productivity';
import { DeviceSync, githubRepository, SYNC_FOLDER } from './device-sync';
import { execFileSync } from 'node:child_process';
import { RulesService } from './rules';
import { repriced } from './telemetry';
import { load, save } from '../workbench/local-store';
import { templateSchema } from '../workbench/workflows';
import { z } from 'zod';
import { CustomAgents } from '../agents/agents';
import { setBackupRoot } from './file-backups';
import type { AgentDefinition } from '../../../shared/agent-definition';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const temporary = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'device-sync-')); roots.push(root); return root; };

/** One simulated computer: its own storage, sharing the Drive folder with the others. */
function computer(drive: string, name: string, usage: UsageRecord[] = []) {
  const root = temporary(); fs.writeFileSync(path.join(root, 'machine.json'), JSON.stringify({ id: randomUUID(), name }));
  let preferences: HubPreferences = { ...DEFAULT_PREFERENCES, prices: [], driveDirectory: drive, syncDevices: true };
  const rules = new RulesService(root);
  const sync = new DeviceSync(root, () => preferences, (next) => { preferences = next; }, rules, () => usage);
  return { root, rules, sync, get preferences() { return preferences; }, set preferences(next: HubPreferences) { preferences = next; } };
}
const setRules = (rules: RulesService, content: string) => rules.save(content, rules.read([]).revision, []);
const template = (name: string): ProjectTemplate => {
  const ids = [randomUUID(), randomUUID()];
  return { id: randomUUID(), name, description: '', rules: '', checks: [], createdAt: new Date().toISOString(), workspace: { version: 1, rootDirectory: null, layoutMode: 'columns', focusedSessionId: null,
    sessions: ids.map((id) => ({ id, title: 'Claude', createdAt: new Date().toISOString(), config: { engine: 'claude', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, binding: { mode: 'workspace' } })),
    tiles: ids.map((sessionId, index) => ({ sessionId, x: index * 6, y: 0, w: 6, h: 12, minW: 3, minH: 10 })) } as ProjectTemplate['workspace'] };
};
const templates = (root: string) => load(root, 'project-templates.json', z.array(templateSchema), []) as ProjectTemplate[];
const record = (runId: string): UsageRecord => ({ runId, sessionId: 's', engine: 'claude', model: 'm', cwd: '/p', timestamp: new Date().toISOString(), input: 10, output: 5, cached: 0, cacheWrite: 0, reasoning: null, context: null, cost: null });

describe('device sync', () => {
  it('reads the sync folder ahead without changing it, and says nothing of one that is missing or turned off', async () => {
    const drive = temporary(); const desk = computer(drive, 'desk', [record('d1')]); await desk.sync.warm(); expect(fs.existsSync(path.join(drive, SYNC_FOLDER))).toBe(false); desk.sync.sync(true);
    const folder = path.join(drive, SYNC_FOLDER); const files = () => fs.readdirSync(folder, { recursive: true }).map(String).sort(); const before = files(); const read = vi.spyOn(fs.promises, 'readFile');
    try {
      await desk.sync.warm(); const names = read.mock.calls.map(([file]) => path.relative(folder, String(file))); expect(names).toContain('settings.json'); expect(names).toContain(path.join('usage', `${desk.sync.machine.id}.json`)); expect(files()).toEqual(before);
      read.mockClear(); desk.preferences = { ...desk.preferences, syncDevices: false }; await desk.sync.warm(); expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
  });
  it('moves the computer on the less used folder of the same Drive to the others by itself, once, and tells the others meanwhile', () => {
    const drive = temporary(); const inner = path.join(drive, 'Coding Hub'); fs.mkdirSync(inner);
    const desk = computer(drive, 'desk', [record('d1')]); const laptop = computer(drive, 'laptop', [record('l1')]); const mac = computer(inner, 'mac', [record('m1')]);
    const joined: unknown[] = []; mac.sync.onJoined = (moved) => joined.push(moved);
    expect(desk.sync.sync(true).elsewhere ?? null).toBeNull();
    laptop.sync.sync(true);
    // Before the Mac has looked: the others are told it syncs elsewhere, and are not moved (two computers use their folder).
    fs.mkdirSync(path.join(inner, SYNC_FOLDER, 'usage'), { recursive: true }); fs.writeFileSync(path.join(inner, SYNC_FOLDER, 'usage', mac.sync.machine.id + '.json'), '{}');
    expect(desk.sync.sync(true).elsewhere).toMatchObject({ directory: fs.realpathSync(inner), switchHere: false }); expect(desk.preferences.driveDirectory).toBe(drive);
    // The Mac moves itself to the folder two computers use, says so, and from then on shares its usage.
    mac.sync.sync(true); expect(mac.preferences.driveDirectory).toBe(fs.realpathSync(drive));
    expect(joined).toEqual([expect.objectContaining({ from: inner, to: fs.realpathSync(drive), computers: expect.arrayContaining(['desk', 'laptop']) })]);
    expect(mac.sync.sync(true)).toMatchObject({ elsewhere: null, joined: { directory: fs.realpathSync(drive), from: inner } });
    expect(desk.sync.sync(true).elsewhere ?? null).toBeNull(); expect(desk.sync.otherUsage().map((item) => item.runId).sort()).toEqual(['l1', 'm1']);
    // Moved back by the person: it is told, with the button, and not moved again.
    mac.preferences = { ...mac.preferences, driveDirectory: inner };
    const back = mac.sync.sync(true); expect(mac.preferences.driveDirectory).toBe(inner); expect(back.elsewhere).toMatchObject({ switchHere: true }); expect(back.joined ?? null).toBeNull(); expect(joined).toHaveLength(1);
  });
  it('does nothing until it is switched on and the Drive folder exists', () => {
    const drive = temporary(); const a = computer(drive, 'desk');
    a.preferences = { ...a.preferences, syncDevices: false }; a.sync.sync();
    expect(fs.existsSync(path.join(drive, SYNC_FOLDER))).toBe(false);
    a.preferences = { ...a.preferences, syncDevices: true, driveDirectory: path.join(drive, 'missing') };
    expect(a.sync.sync()).toMatchObject({ enabled: true, connected: false, lastSync: null, error: expect.stringContaining('was not found') });
  });

  it('says why a Drive folder from another kind of computer cannot be used, instead of skipping sync quietly', () => {
    const a = computer(temporary(), 'mac');
    a.preferences = { ...a.preferences, driveDirectory: process.platform === 'win32' ? 'My Drive\\Coding Hub' : 'G:\\My Drive\\Coding Hub' };
    expect(a.sync.sync()).toMatchObject({ connected: false, error: expect.stringContaining('is not a full folder path on this computer') });
    a.preferences = { ...a.preferences, driveDirectory: '' };
    expect(a.sync.status()).toMatchObject({ connected: false, error: expect.stringContaining('No Google Drive folder is selected') });
  });

  it('carries settings and rules to a new computer, and later changes either way', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop');
    a.preferences = { ...a.preferences, terminalFontSize: 16, prices: [{ model: 'm', input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }] }; setRules(a.rules, 'Run the tests.');
    a.sync.sync(); const status = b.sync.sync();
    // A computer that never changed its own settings takes the other's instead of reporting a conflict.
    expect(b.preferences).toMatchObject({ terminalFontSize: 16, driveDirectory: drive, syncDevices: true }); expect(b.preferences.prices).toHaveLength(1);
    expect(b.rules.content()).toBe('Run the tests.'); expect(status.conflicts).toEqual([]); expect(status.rulesFrom?.name).toBe('desk'); /* They wait for approval here before a start applies them (rules.ts adopt). */ expect(b.rules.read([]).pending?.from).toBe('desk');
    // Then a change on the laptop reaches the desk.
    b.preferences = { ...b.preferences, terminalFontSize: 12 }; b.sync.sync(); a.sync.sync();
    expect(a.preferences.terminalFontSize).toBe(12);
    expect(a.sync.status().computers.map((item) => item.name)).toEqual(['laptop']);
  });

  it('holds a change made on both computers as a conflict, and settles it either way', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop');
    setRules(a.rules, 'Shared start.'); a.sync.sync(); b.sync.sync();
    setRules(a.rules, 'Desk edit.'); setRules(b.rules, 'Laptop edit.');
    a.sync.sync(); const held = b.sync.sync();
    expect(held.conflicts).toEqual([expect.objectContaining({ document: 'rules', from: 'desk' })]);
    expect(b.rules.content()).toBe('Laptop edit.');
    b.sync.resolve('rules', 'local'); a.sync.sync();
    expect(a.rules.content()).toBe('Laptop edit.'); expect(b.sync.status().conflicts).toEqual([]);
    setRules(a.rules, 'Desk again.'); setRules(b.rules, 'Laptop again.'); a.sync.sync(); b.sync.sync();
    b.sync.resolve('rules', 'remote'); expect(b.rules.content()).toBe('Desk again.');
  });

  it('treats edits made on both computers while Drive was offline as a conflict, but takes a run of edits made on one', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop');
    setRules(a.rules, 'Start.'); a.sync.sync(); b.sync.sync();
    // The laptop edits twice in a row; the desk, which changed nothing, takes the newest without asking.
    setRules(b.rules, 'Laptop 1.'); b.sync.sync(); setRules(b.rules, 'Laptop 2.'); b.sync.sync();
    expect(a.sync.sync().conflicts).toEqual([]); expect(a.rules.content()).toBe('Laptop 2.');
    // Now both publish to their own copy of the Drive folder before Drive catches up.
    const offline = temporary(); fs.cpSync(path.join(drive, SYNC_FOLDER), path.join(offline, SYNC_FOLDER), { recursive: true });
    b.preferences = { ...b.preferences, driveDirectory: offline };
    setRules(a.rules, 'Desk offline.'); a.sync.sync(); setRules(b.rules, 'Laptop offline.'); b.sync.sync();
    // Drive keeps the laptop's file.
    fs.copyFileSync(path.join(offline, SYNC_FOLDER, 'rules.json'), path.join(drive, SYNC_FOLDER, 'rules.json'));
    expect(a.sync.sync().conflicts).toEqual([expect.objectContaining({ document: 'rules', from: 'laptop' })]);
    expect(a.rules.content()).toBe('Desk offline.');
    // Keeping the desk's version publishes it as a successor, which the laptop then takes without a conflict.
    a.sync.resolve('rules', 'local'); b.preferences = { ...b.preferences, driveDirectory: drive };
    expect(b.sync.sync().conflicts).toEqual([]); expect(b.rules.content()).toBe('Desk offline.');
  });

  it('keeps every template when the shared folder comes back empty, but still takes one deleted on another computer', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const one = template('Web app'); const two = template('API');
    save(a.root, 'project-templates.json', [one, two]); a.sync.sync();
    const shared = path.join(drive, SYNC_FOLDER, 'templates');
    // Drive signed in to another account, or still downloading: the folder is there but empty.
    fs.rmSync(path.join(drive, SYNC_FOLDER), { recursive: true }); a.sync.sync();
    expect(templates(a.root).map((entry) => entry.name)).toEqual(['Web app', 'API']);
    expect(fs.readdirSync(shared).sort()).toEqual([one.id + '.json', two.id + '.json'].sort());
    // One deleted on another computer (its file removed while the other is still there) is removed here too.
    fs.unlinkSync(path.join(shared, one.id + '.json')); a.sync.sync();
    expect(templates(a.root).map((entry) => entry.name)).toEqual(['API']);
  });
  it('keeps a template whose shared file cannot be read, and repairs the shared copy', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const item = template('Web app');
    save(a.root, 'project-templates.json', [item]); a.sync.sync();
    const file = path.join(drive, SYNC_FOLDER, 'templates', item.id + '.json'); fs.writeFileSync(file, '{"half": ');
    expect(a.sync.sync().error).toMatch(/could not be read/);
    expect(templates(a.root).map((entry) => entry.id)).toEqual([item.id]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).id).toBe(item.id);
  });

  it('publishes usage again to a new Drive folder or after its file was deleted, and survives an unreadable state file', () => {
    const drive = temporary(); const a = computer(drive, 'desk', [record('run-a')]); a.sync.sync();
    const own = (folder: string) => path.join(folder, SYNC_FOLDER, 'usage', JSON.parse(fs.readFileSync(path.join(a.root, 'machine.json'), 'utf8')).id + '.json');
    fs.unlinkSync(own(drive)); a.sync.sync(); expect(fs.existsSync(own(drive))).toBe(true);
    const moved = temporary(); a.preferences = { ...a.preferences, driveDirectory: moved }; a.sync.sync(); expect(fs.existsSync(own(moved))).toBe(true);
    fs.writeFileSync(path.join(a.root, 'device-sync.json'), 'not json');
    expect(a.sync.sync().error).toBeTruthy();
    fs.rmSync(path.join(a.root, 'device-sync.json')); expect(a.sync.sync()).toMatchObject({ error: null });
  });

  it('keeps templates when sync moves to a different Drive folder, and publishes them there', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const item = template('Web app');
    save(a.root, 'project-templates.json', [item]); a.sync.sync();
    const moved = temporary(); a.preferences = { ...a.preferences, driveDirectory: moved }; a.sync.sync();
    expect(templates(a.root).map((entry) => entry.id)).toEqual([item.id]);
    expect(fs.existsSync(path.join(moved, SYNC_FOLDER, 'templates', item.id + '.json'))).toBe(true);
  });

  it('reports unreadable preferences instead of throwing, and lists a run seen twice only once', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop', [record('same-run')]); const c = computer(drive, 'restored', [record('same-run')]);
    b.sync.sync(); c.sync.sync(); a.sync.sync();
    expect(a.sync.otherUsage().map((item) => item.runId)).toEqual(['same-run']);
    const broken = new DeviceSync(a.root, () => { throw new Error('preferences.json could not be read.'); }, () => {}, a.rules, () => []);
    expect(() => broken.sync()).not.toThrow(); expect(broken.sync().error).toMatch(/could not be read/); expect(broken.otherUsage()).toEqual([]);
  });

  it('keeps working with a damaged identity file: sync pauses and says why, and the file is left alone', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); fs.writeFileSync(path.join(a.root, 'machine.json'), '{broken');
    let sync!: DeviceSync; expect(() => { sync = new DeviceSync(a.root, () => a.preferences, () => {}, a.rules, () => []); }).not.toThrow();
    expect(sync.sync().error).toMatch(/machine\.json/); expect(fs.readFileSync(path.join(a.root, 'machine.json'), 'utf8')).toBe('{broken');
    expect(fs.existsSync(path.join(drive, SYNC_FOLDER, 'settings.json'))).toBe(false);
  });

  it('drops another computer’s Claude account profile from a template it imports', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop'); const item = template('Profiles');
    (item.workspace.sessions[0].config as { accountProfileId?: string }).accountProfileId = randomUUID();
    save(a.root, 'project-templates.json', [item]); a.sync.sync(); b.sync.sync();
    expect((templates(b.root)[0].workspace.sessions[0].config as { accountProfileId?: string }).accountProfileId).toBeUndefined();
    expect((templates(a.root)[0].workspace.sessions[0].config as { accountProfileId?: string }).accountProfileId).toBeDefined();
  });

  it('merges templates as a set and passes deletions on', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop');
    const first = template('Web app'); const second = template('CLI');
    save(a.root, 'project-templates.json', [first]); save(b.root, 'project-templates.json', [second]);
    a.sync.sync(); b.sync.sync(); a.sync.sync();
    expect(templates(a.root).map((item) => item.name).sort()).toEqual(['CLI', 'Web app']);
    expect(templates(b.root).map((item) => item.name).sort()).toEqual(['CLI', 'Web app']);
    save(b.root, 'project-templates.json', templates(b.root).filter((item) => item.id !== first.id)); b.sync.sync(); a.sync.sync();
    expect(templates(a.root).map((item) => item.name)).toEqual(['CLI']);
    expect(fs.existsSync(path.join(drive, SYNC_FOLDER, 'templates', first.id + '.json'))).toBe(false);
  });

  // Before, the other computer took every known template missing at once for a lost folder and wrote its copies back.
  it('passes on the deletion of the only template, or of every one, instead of taking it for a lost folder', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop'); const only = template('Web app');
    const files = () => fs.readdirSync(path.join(drive, SYNC_FOLDER, 'templates')).filter((name) => name.endsWith('.json'));
    save(a.root, 'project-templates.json', [only]); a.sync.sync(); b.sync.sync(); expect(templates(b.root).map((item) => item.id)).toEqual([only.id]);
    save(a.root, 'project-templates.json', []); a.sync.sync(); b.sync.sync(); a.sync.sync();
    expect(templates(b.root)).toEqual([]); expect(templates(a.root)).toEqual([]); expect(files()).toEqual([]);
    const one = template('API'); const two = template('CLI');
    save(b.root, 'project-templates.json', [one, two]); b.sync.sync(); a.sync.sync(); expect(templates(a.root)).toHaveLength(2);
    save(b.root, 'project-templates.json', []); b.sync.sync(); a.sync.sync(); b.sync.sync();
    expect(templates(a.root)).toEqual([]); expect(templates(b.root)).toEqual([]); expect(files()).toEqual([]);
  });
  it('shares usage labelled with the computer it came from, and never rewrites another computer’s file', () => {
    const drive = temporary(); const a = computer(drive, 'desk', [record('run-a')]); const b = computer(drive, 'laptop', [record('run-b'), { ...record('run-c'), incomplete: true }]);
    a.sync.sync(); b.sync.sync(); a.sync.sync();
    // A run whose usage could not all be read is shared with its warning, not left out.
    expect(a.sync.otherUsage()).toEqual([expect.objectContaining({ runId: 'run-b', machine: 'laptop' }), expect.objectContaining({ runId: 'run-c', incomplete: true })]);
    expect(b.sync.otherUsage()).toEqual([expect.objectContaining({ runId: 'run-a', machine: 'desk' })]);
    expect(fs.readdirSync(path.join(drive, SYNC_FOLDER, 'usage'))).toHaveLength(2);
    a.preferences = { ...a.preferences, syncDevices: false }; expect(a.sync.otherUsage()).toEqual([]);
  });

  it('shares Gemini CLI runs in their own file, so an older version still reads the rest', () => {
    const drive = temporary(); const gemini = { ...record('run-g'), engine: 'gemini' as const, source: 'cli-logs' as const };
    const usage = [record('run-a'), gemini]; const a = computer(drive, 'desk', usage); const b = computer(drive, 'laptop');
    a.sync.sync(); b.sync.sync();
    expect(b.sync.otherUsage().map((item) => [item.runId, item.engine, item.machine]).sort()).toEqual([['run-a', 'claude', 'desk'], ['run-g', 'gemini', 'desk']]);
    // The Claude and Codex file holds no Gemini record, which an older version's schema would refuse whole.
    const id = JSON.parse(fs.readFileSync(path.join(a.root, 'machine.json'), 'utf8')).id as string;
    const main = JSON.parse(fs.readFileSync(path.join(drive, SYNC_FOLDER, 'usage', id + '.json'), 'utf8')) as { value: { engine: string }[] };
    expect(main.value.map((item) => item.engine)).toEqual(['claude']);
    // Its Gemini runs gone, the file is emptied, not left to show them.
    usage.splice(1); a.sync.sync(true); b.sync.sync();
    expect(b.sync.otherUsage().map((item) => item.runId)).toEqual(['run-a']);
  });
  it('shares Hermes Agent’s runs in their own file too (docs/hermes.md)', () => {
    const drive = temporary(); const hermes = { ...record('run-h'), engine: 'hermes' as const, source: 'acp' as const, agent: 'Hermes Agent', model: 'nous:openai/gpt-5.5', models: [{ model: 'nous:openai/gpt-5.5', input: 1, output: 2, cached: 0, cacheWrite: 0 }] };
    const custom = { ...record('run-c'), engine: 'custom' as const, source: 'acp' as const };
    const a = computer(drive, 'desk', [record('run-a'), hermes, custom]); const b = computer(drive, 'laptop');
    a.sync.sync(); b.sync.sync();
    expect(b.sync.otherUsage().map((item) => [item.runId, item.engine, item.machine]).sort()).toEqual([['run-a', 'claude', 'desk'], ['run-h', 'hermes', 'desk']]);
    expect(b.sync.otherUsage().find((item) => item.runId === 'run-h')!.models).toEqual(hermes.models);
    const id = JSON.parse(fs.readFileSync(path.join(a.root, 'machine.json'), 'utf8')).id as string;
    expect(fs.readdirSync(path.join(drive, SYNC_FOLDER, 'usage')).filter((name) => name.startsWith(id)).sort()).toEqual([`${id}.hermes.json`, `${id}.json`]);
    const main = JSON.parse(fs.readFileSync(path.join(drive, SYNC_FOLDER, 'usage', id + '.json'), 'utf8')) as { value: { engine: string }[] };
    expect(main.value.map((item) => item.engine)).toEqual(['claude']);
  });
  it('gathers and publishes this computer’s usage every few minutes, not on every tick, and at once for Sync now', () => {
    const drive = temporary(); const usage = [record('run-a')]; let gathered = 0;
    const root = temporary(); fs.writeFileSync(path.join(root, 'machine.json'), JSON.stringify({ id: randomUUID(), name: 'desk' }));
    const preferences: HubPreferences = { ...DEFAULT_PREFERENCES, prices: [], driveDirectory: drive, syncDevices: true };
    const sync = new DeviceSync(root, () => preferences, () => {}, new RulesService(root), () => { gathered++; return usage; });
    const own = path.join(drive, SYNC_FOLDER, 'usage', JSON.parse(fs.readFileSync(path.join(root, 'machine.json'), 'utf8')).id + '.json');
    const published = () => JSON.parse(fs.readFileSync(own, 'utf8')).value.map((item: UsageRecord) => item.output);
    sync.sync(); expect(gathered).toBe(1); expect(published()).toEqual([5]);
    usage[0] = { ...usage[0], output: 50 }; sync.sync(); sync.sync();
    expect(gathered).toBe(1); expect(published()).toEqual([5]);
    sync.sync(true); expect(gathered).toBe(2); expect(published()).toEqual([50]);
    // Once five minutes have passed, a plain tick gathers and publishes again.
    usage[0] = { ...usage[0], output: 70 }; sync.sync(); expect(gathered).toBe(2);
    const later = Date.now() + 5 * 60_000; const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try { sync.sync(); expect(gathered).toBe(3); expect(published()).toEqual([70]); } finally { clock.mockRestore(); }
    // A lost device-sync.json does not rewrite a usage file that already holds the same records.
    const marked = JSON.parse(fs.readFileSync(own, 'utf8')); marked.updatedAt = '2026-01-01T00:00:00.000Z'; fs.writeFileSync(own, JSON.stringify(marked));
    const written = fs.readFileSync(own, 'utf8'); fs.rmSync(path.join(root, 'device-sync.json'));
    expect(sync.sync(true).error).toBeNull(); expect(fs.readFileSync(own, 'utf8')).toBe(written);
  });
  it('shares each computer’s total for the day, at most once a minute, only once its logs are read, and only for the same day', () => {
    const drive = temporary(); const desk = computer(drive, 'desk'); const mac = computer(drive, 'mac');
    let totals: DayUsage = { day: '2026-12-12', claude: 500_000, codex: 67_170, cost: 2.5, complete: false }; desk.sync.dayTotals = () => totals;
    const own = path.join(drive, SYNC_FOLDER, 'usage', desk.sync.machine.id + '.days.json');
    // A long day still being read is not published: the others would see too little.
    desk.sync.sync(true); expect(fs.existsSync(own)).toBe(false);
    totals = { ...totals, complete: true }; desk.sync.sync(true);
    expect(JSON.parse(fs.readFileSync(own, 'utf8')).value).toEqual({ day: '2026-12-12', tokens: 567_170, cost: 2.5 });
    mac.sync.sync(); expect(mac.sync.otherDays('2026-12-12')).toEqual([{ machine: 'desk', tokens: 567_170, cost: 2.5, updatedAt: expect.any(String) }]);
    // Another day (one computer past midnight), or sync turned off: not counted. An older Trace's usage list skips the file.
    expect(mac.sync.otherDays('2026-12-13')).toEqual([]); expect(mac.sync.otherUsage()).toEqual([]);
    mac.preferences = { ...mac.preferences, syncDevices: false }; expect(mac.sync.otherDays('2026-12-12')).toEqual([]); mac.preferences = { ...mac.preferences, syncDevices: true };
    // Growing: a plain tick within the minute writes nothing; after it, or for Sync now, the new total goes out.
    totals = { ...totals, claude: 600_000 }; desk.sync.sync(); expect(JSON.parse(fs.readFileSync(own, 'utf8')).value.tokens).toBe(567_170);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    try { desk.sync.sync(); expect(JSON.parse(fs.readFileSync(own, 'utf8')).value.tokens).toBe(667_170); } finally { clock.mockRestore(); }
    // An unreadable file from another computer is skipped, not an error; a removed one is forgotten.
    fs.writeFileSync(own, '{'); mac.sync.sync(); expect(mac.sync.otherDays('2026-12-12')).toHaveLength(1);
    fs.rmSync(own); mac.sync.sync(); expect(mac.sync.otherDays('2026-12-12')).toEqual([]);
  });
  it('reads another computer’s usage records that carry fields a newer version added', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop', [record('run-b')]); b.sync.sync();
    const file = fs.readdirSync(path.join(drive, SYNC_FOLDER, 'usage')).map((name) => path.join(drive, SYNC_FOLDER, 'usage', name))[0];
    const document = JSON.parse(fs.readFileSync(file, 'utf8')); document.value[0].addedLater = 1; fs.writeFileSync(file, JSON.stringify(document));
    a.sync.sync(); expect(a.sync.otherUsage()).toEqual([expect.objectContaining({ runId: 'run-b', machine: 'laptop' })]);
  });
  it('shares a run’s tokens by model, so the other computer prices each at its own rate, and still reads a run without them', () => {
    const drive = temporary(); const a = computer(drive, 'desk');
    const mixed = { ...record('run-m'), model: 'claude-opus-5-5', input: 1000, output: 100, models: [{ model: 'claude-opus-5-5', input: 900, output: 90, cached: 0, cacheWrite: 0 }, { model: 'claude-haiku-5-5', input: 100, output: 10, cached: 0, cacheWrite: 0 }] };
    const b = computer(drive, 'laptop', [mixed, record('run-old')]); b.sync.sync(); a.sync.sync();
    const synced = a.sync.otherUsage(); expect(synced.find((item) => item.runId === 'run-m')?.models).toEqual(mixed.models);
    const rates = [{ model: 'claude-opus-5-5', input: 10, output: 50, cacheRead: 0, cacheWrite: 0 }, { model: 'claude-haiku-5-5', input: 1, output: 5, cacheRead: 0, cacheWrite: 0 }, { model: 'm', input: 2, output: 2, cacheRead: 0, cacheWrite: 0 }];
    expect(repriced(synced.find((item) => item.runId === 'run-m')!, rates).cost).toBeCloseTo((900 * 10 + 90 * 50 + 100 * 1 + 10 * 5) / 1e6, 12);
    // Five-minute cache writes stay with their model: the run's own total is not taken for a model that had none.
    expect(repriced({ ...mixed, cacheWrite: 1e6, cacheWrite5m: 1e6, models: [{ model: 'claude-opus-5-5', input: 0, output: 0, cached: 0, cacheWrite: 1e6 }] }, []).cost).toBeCloseTo(8, 9);
    expect(repriced({ ...mixed, cacheWrite: 1e6, models: [{ model: 'claude-opus-5-5', input: 0, output: 0, cached: 0, cacheWrite: 1e6, cacheWrite5m: 1e6 }] }, []).cost).toBeCloseTo(5, 9);
    // An older Trace's record has totals only: priced at its model.
    expect(repriced(synced.find((item) => item.runId === 'run-old')!, rates).cost).toBeCloseTo(30 / 1e6, 12);
  });
  it('takes the shared templates back when this computer’s template file is missing, instead of deleting them for everyone', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); const b = computer(drive, 'laptop'); const item = template('Web app');
    save(a.root, 'project-templates.json', [item]); a.sync.sync(); b.sync.sync();
    fs.rmSync(path.join(a.root, 'project-templates.json')); a.sync.sync(); b.sync.sync();
    expect(fs.existsSync(path.join(drive, SYNC_FOLDER, 'templates', item.id + '.json'))).toBe(true);
    expect(templates(a.root).map((entry) => entry.id)).toEqual([item.id]); expect(templates(b.root).map((entry) => entry.id)).toEqual([item.id]);
  });
  it('makes a sub-folder removed by hand again on the next sync', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); a.sync.sync();
    fs.rmSync(path.join(drive, SYNC_FOLDER, 'computers'), { recursive: true });
    expect(a.sync.sync().error).toBeNull(); expect(fs.readdirSync(path.join(drive, SYNC_FOLDER, 'computers'))).toHaveLength(1);
  });
  it('rewrites this computer’s own record in the sync folder when it was cut short, instead of failing on every sync', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); a.sync.sync();
    const own = path.join(drive, SYNC_FOLDER, 'computers', a.sync.machine.id + '.json'); fs.writeFileSync(own, '{"version": 1, "mach');
    expect(a.sync.sync().error).toBeNull(); expect(JSON.parse(fs.readFileSync(own, 'utf8')).machine.id).toBe(a.sync.machine.id);
  });
  it('says a settings file cut short in the sync folder could not be read and was left as it is', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); a.sync.sync();
    const file = path.join(drive, SYNC_FOLDER, 'settings.json'); fs.writeFileSync(file, '{"half": ');
    expect(a.sync.sync().error).toMatch(/settings\.json in the sync folder could not be read\. It was left as it is\./); expect(fs.readFileSync(file, 'utf8')).toBe('{"half": ');
  });
  it('refuses a sub-folder that became a link after the sync folder was prepared', () => {
    const drive = temporary(); const a = computer(drive, 'desk'); a.sync.sync(); const outside = temporary();
    const usage = path.join(drive, SYNC_FOLDER, 'usage'); fs.rmSync(usage, { recursive: true });
    // A junction needs no Developer Mode on Windows; elsewhere the type is ignored and a symbolic link is made.
    fs.symlinkSync(outside, usage, 'junction');
    expect(a.sync.sync().error).toContain('link'); expect(fs.readdirSync(outside)).toHaveLength(0);
  });

  it('keeps syncing the other parts when one shared file is unreadable', () => {
    const drive = temporary(); const a = computer(drive, 'desk', [record('run-a')]); a.sync.sync();
    fs.writeFileSync(path.join(drive, SYNC_FOLDER, 'settings.json'), '{"broken": true}');
    setRules(a.rules, 'Still syncs.'); const status = a.sync.sync();
    expect(status.error).toMatch(/settings\.json/);
    expect(JSON.parse(fs.readFileSync(path.join(drive, SYNC_FOLDER, 'rules.json'), 'utf8')).value.content).toBe('Still syncs.');
  });
});

describe('device sync of custom agents', () => {
  afterEach(() => setBackupRoot(null));
  const agent = (name = 'Fake agent'): AgentDefinition => ({ schema: 1, id: 'fake', name, program: { command: process.execPath, args: ['--plain'] }, status: { quietSeconds: 4 } });
  /** A computer whose custom agents sync, and whose dialogs always say yes. */
  function withAgents(drive: string, name: string) {
    const machine = computer(drive, name); setBackupRoot(machine.root);
    const agents = new CustomAgents(machine.root, { confirmSave: async () => true, confirmRun: async () => true }, { environment: async () => ({ ...process.env as Record<string, string> }) });
    machine.sync.agents = agents; return { ...machine, agents };
  }
  const shared = (drive: string) => path.join(drive, SYNC_FOLDER, 'agents');

  it('carries a definition to the other computer, where it is off until confirmed there, and never carries the confirmations', async () => {
    const drive = temporary(); const desk = withAgents(drive, 'desk'); const laptop = withAgents(drive, 'laptop');
    await desk.agents.save(agent()); desk.sync.sync(); laptop.sync.sync();
    expect(fs.readdirSync(shared(drive))).toEqual(['fake.json']); expect(fs.readdirSync(path.join(drive, SYNC_FOLDER)).some((name) => name.includes('confirmed'))).toBe(false);
    const arrived = (await laptop.agents.list()).agents[0];
    expect(arrived).toMatchObject({ id: 'fake', active: false, synced: { from: 'desk', changed: false }, definition: agent() });
    await expect(laptop.agents.launchable('fake', process.env as Record<string, string>)).rejects.toMatchObject({ code: 'AGENT_NOT_CONFIRMED' });
    await laptop.agents.activate('fake'); laptop.sync.sync(); desk.sync.sync();
    expect((await laptop.agents.list()).agents[0]).toMatchObject({ active: true, synced: null }); expect((await desk.agents.list()).agents[0].active).toBe(true);
    // Changed on the laptop: the desk takes it, and it is off there until confirmed again.
    await laptop.agents.save(agent('Renamed'), 'fake'); laptop.sync.sync(); desk.sync.sync();
    expect((await desk.agents.list()).agents[0]).toMatchObject({ active: false, synced: { from: 'laptop', changed: true }, definition: { name: 'Renamed' } });
    // Removed on the desk: removed on the laptop too.
    desk.agents.remove('fake'); desk.sync.sync(); laptop.sync.sync();
    expect((await laptop.agents.list()).agents).toEqual([]); expect(desk.sync.status().error).toBeNull();
  });

  it('never takes a missing shared file as a removal, and lets the newer change win when both computers changed one', async () => {
    const drive = temporary(); const desk = withAgents(drive, 'desk'); const laptop = withAgents(drive, 'laptop');
    await desk.agents.save(agent()); desk.sync.sync(); laptop.sync.sync();
    fs.rmSync(path.join(shared(drive), 'fake.json')); laptop.sync.sync();
    expect((await laptop.agents.list()).agents).toHaveLength(1); expect(fs.existsSync(path.join(shared(drive), 'fake.json'))).toBe(true);
    desk.sync.sync(); expect((await desk.agents.list()).agents[0].active).toBe(true);
    // Both change it before syncing: the laptop's older change gives way to the desk's newer one.
    await laptop.agents.activate('fake'); await laptop.agents.save(agent('Laptop'), 'fake'); const past = new Date(Date.now() - 60_000); fs.utimesSync(path.join(laptop.root, 'agents', 'fake.json'), past, past);
    await desk.agents.save(agent('Desk'), 'fake'); desk.sync.sync(); laptop.sync.sync();
    expect((await laptop.agents.list()).agents[0]).toMatchObject({ active: false, definition: { name: 'Desk' } });
  });

  it('leaves a shared file it cannot read alone, and says so', async () => {
    const drive = temporary(); const desk = withAgents(drive, 'desk');
    desk.sync.sync(); fs.writeFileSync(path.join(shared(drive), 'odd.json'), '{"version":1}');
    expect(desk.sync.sync().error).toContain('shared agent definition could not be read'); expect((await desk.agents.list()).agents).toEqual([]);
  });
});

describe('projects between computers (several projects; the owner’s choice of 2026-11-25)', () => {
  const repo = (remote: string | null) => { const dir = temporary(); execFileSync('git', ['init', '-q'], { cwd: dir }); if (remote) execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir }); return dir; };
  it('reads a GitHub remote as owner/repository, and nothing else', () => {
    expect(githubRepository('https://github.com/KGeary1995/Coding-Hub.git')).toBe('KGeary1995/Coding-Hub');
    expect(githubRepository('git@github.com:acme/web-app.git\n')).toBe('acme/web-app'); expect(githubRepository('https://github.com/acme/x')).toBe('acme/x');
    expect(githubRepository('https://gitlab.com/acme/x.git')).toBeNull(); expect(githubRepository('/local/bare.git')).toBeNull();
    // Only from the address's start: not github.com named inside another host's path or name.
    for (const remote of ['https://evil.example/github.com/acme/x.git', 'https://notgithub.com/acme/x', 'git@evil.example:github.com/acme/x', 'https://github.com.evil.example/acme/x', 'ftp://github.com/acme/x']) expect(githubRepository(remote), remote).toBeNull();
    // Every form Git writes for GitHub: http, git://, www., a port, any SSH user.
    for (const remote of ['http://github.com/acme/x', 'git://github.com/acme/x.git', 'https://www.github.com/acme/x', 'ssh://git@github.com:22/acme/x.git', 'ssh://deploy@github.com/acme/x', 'deploy@github.com:acme/x.git']) expect(githubRepository(remote), remote).toBe('acme/x');
    expect(githubRepository('https://user@github.com/acme/x')).toBe('acme/x'); expect(githubRepository('ssh://git@github.com/acme/x.git')).toBe('acme/x');
  });
  it('offers the other computer\'s projects with a GitHub remote, and not one this computer has opened', async () => {
    const drive = temporary(); const mac = computer(drive, 'Mac'); const pc = computer(drive, 'PC');
    mac.preferences = { ...mac.preferences, recentProjects: [repo('https://github.com/acme/web-app.git'), repo(null), repo('https://gitlab.com/acme/other.git'), repo('ssh://git@github.com:22/acme/api.git'), repo('https://evil.example/github.com/acme/trap.git')] };
    // The origins are read in the background: shared from the sync after.
    mac.sync.sync(true); pc.sync.sync(true); expect(await pc.sync.syncedProjects()).toEqual([]);
    await mac.sync.remotesRead(); mac.sync.sync(true); pc.sync.sync(true);
    expect(await pc.sync.syncedProjects()).toEqual([{ name: expect.any(String), repository: 'acme/web-app', machine: 'Mac' }, { name: expect.any(String), repository: 'acme/api', machine: 'Mac' }]);
    // Sync turned off on the PC: nothing is offered.
    pc.preferences = { ...pc.preferences, syncDevices: false }; expect(await pc.sync.syncedProjects()).toEqual([]); pc.preferences = { ...pc.preferences, syncDevices: true };
    // Once the PC has its own clone of it, it is not offered there again.
    pc.preferences = { ...pc.preferences, recentProjects: [repo('git@github.com:acme/web-app.git'), repo('git://github.com/acme/api')] }; pc.sync.sync(true); await pc.sync.remotesRead();
    expect(await pc.sync.syncedProjects()).toEqual([]);
    expect(await mac.sync.syncedProjects()).toEqual([]);
  });
  it('reads a project without a GitHub origin again after a while, and does not write its file short while origins are read', async () => {
    const drive = temporary(); const mac = computer(drive, 'Mac'); const pc = computer(drive, 'PC'); const web = repo(null);
    mac.preferences = { ...mac.preferences, recentProjects: [web] }; mac.sync.sync(true); await mac.sync.remotesRead(); mac.sync.sync(true);
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/web-app.git'], { cwd: web });
    mac.sync.sync(true); await mac.sync.remotesRead(); mac.sync.sync(true); pc.sync.sync(true); expect(await pc.sync.syncedProjects()).toEqual([]);
    const now = Date.now(); const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    try { mac.sync.sync(true); await mac.sync.remotesRead(); mac.sync.sync(true); } finally { clock.mockRestore(); }
    pc.sync.sync(true); expect(await pc.sync.syncedProjects()).toMatchObject([{ repository: 'acme/web-app', machine: 'Mac' }]);
    // Another project added: its origin is being read, so the file keeps the list it has rather than losing web-app.
    mac.preferences = { ...mac.preferences, recentProjects: [repo('https://github.com/acme/api.git'), web] }; mac.sync.sync(true);
    pc.sync.sync(true); expect(await pc.sync.syncedProjects()).toMatchObject([{ repository: 'acme/web-app' }]);
    await mac.sync.remotesRead(); mac.sync.sync(true); pc.sync.sync(true); expect((await pc.sync.syncedProjects()).map((item) => item.repository).sort()).toEqual(['acme/api', 'acme/web-app']);
  });
});
