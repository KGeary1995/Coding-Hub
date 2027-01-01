import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, type MemoryNote } from '../../../shared/hub';
import { DriveMirror, KEPT_FILE, LOCK_FILE } from './drive';
import { MemoryService } from './memory';
import { KEY_FILE, MemoryKeys } from './memory-keys';
import { codeOf, KEY_BYTES } from './sealed-notes';

const roots: string[] = []; afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
/** Two or more computers sharing one Drive folder (a temporary one), each with its own notes and keys. */
function setup(...projects: string[]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drive-lock-'))); roots.push(root); const folder = path.join(root, 'drive'); const base = path.join(folder, 'AI-Coding-Hub-Memory');
  for (const project of ['clinic', ...projects]) fs.mkdirSync(path.join(base, project), { recursive: true });
  const computer = (name: string, available = true) => {
    // Stands in for the system's encryption: one computer cannot open what another kept.
    const cipher = { available: () => available, encrypt: (text: string) => Buffer.from(`${name}:${text}`).reverse().toString('base64'), decrypt: (value: string) => { const text = Buffer.from(value, 'base64').reverse().toString(); if (!text.startsWith(name + ':')) throw new Error('Not this computer’s'); return text.slice(name.length + 1); } };
    const home = path.join(root, name); fs.mkdirSync(home, { recursive: true }); const notes = new MemoryService(path.join(home, 'memory'));
    /** As after a restart: nothing kept in memory. */
    const start = () => { const keys = new MemoryKeys(home, cipher); return { keys, drive: new DriveMirror(notes, () => ({ ...DEFAULT_PREFERENCES, driveDirectory: folder }), keys) }; };
    const first = start(); return { home, notes, start, ...first, async on() { await first.drive.lockOn(); await first.drive.sweep(); } };
  };
  const files = (project = 'clinic') => fs.readdirSync(path.join(base, project), { recursive: true }).map(String).filter((name) => /\.(json|sealed)$/.test(name) && !name.endsWith(KEPT_FILE)).sort();
  /** Every byte on Drive, to look for a note's words in. */
  const everything = () => (fs.readdirSync(base, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name)).toString('latin1')).join('\n');
  return { root, folder, base, computer, files, everything, plain: new MemoryService(base) };
}
const titles = (notes: MemoryNote[]) => notes.map((note) => note.title).sort();
const share = async (from: ReturnType<ReturnType<typeof setup>['computer']>, to: ReturnType<ReturnType<typeof setup>['computer']>) => { await to.drive.adopt(from.keys.key(await to.drive.missingKey())!); await to.drive.sweep(); };

describe('encrypted notes on Google Drive', () => {
  it('turns what is on Drive into encrypted files, the archive and unopened projects too, after bringing in what only Drive had, for every agent’s notes', async () => {
    const { computer, plain, files, everything, base } = setup('other'); const mac = computer('mac');
    for (const author of ['claude', 'codex', 'gemini', 'human'] as const) mac.notes.write('clinic', `By ${author}`, 'Secret words', author); await mac.drive.syncLater('clinic');
    plain.write('clinic', 'Only on Drive', 'Secret words', 'codex'); plain.write('other', 'Not opened here', 'Secret words', 'claude'); const old = plain.write('clinic', 'Archived', 'Secret words', 'claude');
    fs.mkdirSync(path.join(base, 'clinic', 'archive')); fs.renameSync(path.join(base, 'clinic', old.id + '.json'), path.join(base, 'clinic', 'archive', old.id + '.json'));
    await mac.on(); expect(files().every((name) => name.endsWith('.sealed'))).toBe(true); expect(files()).toHaveLength(6); expect(files()).toContain(path.join('archive', old.id + '.sealed')); expect(files('other')).toHaveLength(1); expect(everything()).not.toContain('Secret');
    expect(titles(mac.notes.list('clinic'))).toEqual(['By claude', 'By codex', 'By gemini', 'By human', 'Only on Drive']); expect((await mac.notes.listing('clinic')).archived.has(old.id)).toBe(true); expect(titles(mac.notes.list('other'))).toEqual(['Not opened here']);
    // A new note goes as an encrypted file, and nothing is copied or read again.
    mac.notes.write('clinic', 'Later', 'Secret words', 'gemini'); expect(await mac.drive.syncLater('clinic')).toEqual({ uploaded: 1, downloaded: 0 }); expect(files()).toHaveLength(7); expect(everything()).not.toContain('Secret');
    const reads = vi.spyOn(MemoryService.prototype, 'notesLater'); expect(await mac.drive.syncLater('clinic')).toEqual({ uploaded: 0, downloaded: 0 }); expect(reads).not.toHaveBeenCalled();
    // An untouched project's folder on a restart: still nothing to do, and the key file on Drive names only the key's id.
    await mac.start().drive.sweep(); expect(Object.keys(JSON.parse(fs.readFileSync(path.join(base, LOCK_FILE), 'utf8'))).sort()).toEqual(['key', 'since', 'version']); expect((await mac.drive.lock())).toMatchObject({ on: true, state: 'on', left: null });
  });
  it('keeps the key only as the system encrypts it, readable by this account alone, and refuses where the system cannot', async () => {
    const { computer, base } = setup(); const mac = computer('mac'); await mac.on(); const file = path.join(mac.home, KEY_FILE); const text = fs.readFileSync(file, 'utf8'); const key = mac.keys.currentKey()!; expect(key).toHaveLength(KEY_BYTES);
    for (const secret of [key.toString('base64'), key.toString('hex'), codeOf(key)]) expect(text.includes(secret)).toBe(false); if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const { computer: elsewhere, base: empty } = setup(); const linux = elsewhere('linux', false); await expect(linux.drive.lockOn()).rejects.toThrow('cannot keep the key safely'); expect(fs.existsSync(path.join(empty, LOCK_FILE))).toBe(false); expect(fs.existsSync(path.join(linux.home, KEY_FILE))).toBe(false); expect(fs.existsSync(path.join(base, LOCK_FILE))).toBe(true);
  });
  it('stops a computer without the key, both ways, until it has it: from another computer or by the recovery code', async () => {
    const { computer, files, everything } = setup(); const mac = computer('mac'); const pc = computer('pc'); mac.notes.write('clinic', 'From the Mac', 'Secret words', 'claude'); await mac.on(); await mac.drive.syncLater('clinic'); const before = files();
    pc.notes.write('clinic', 'From the PC', 'Secret words', 'codex'); await expect(pc.drive.syncLater('clinic')).rejects.toThrow('does not have the key'); expect(files()).toEqual(before); expect(titles(pc.notes.list('clinic'))).toEqual(['From the PC']); expect(await pc.drive.lock()).toMatchObject({ on: true, state: 'needs-key' });
    // It never makes a second key meanwhile.
    await expect(pc.drive.lockOn()).rejects.toThrow('does not have the key'); expect(pc.keys.count()).toBe(0);
    await expect(pc.drive.adopt(Buffer.alloc(32, 1))).rejects.toThrow('other notes'); await expect(pc.drive.enterCode('ABCD')).rejects.toThrow('not a recovery code');
    await share(mac, pc); await pc.drive.syncLater('clinic'); await mac.drive.syncLater('clinic'); for (const each of [mac, pc]) expect(titles(each.notes.list('clinic'))).toEqual(['From the Mac', 'From the PC']); expect(everything()).not.toContain('Secret');
    const laptop = computer('laptop'); await laptop.drive.enterCode(codeOf(mac.keys.currentKey()!).toLowerCase()); await laptop.drive.syncLater('clinic'); expect(laptop.notes.list('clinic')).toHaveLength(2);
  });
  it('never goes back to plain notes because a file on Drive was removed, changed or damaged, also after a restart and on a computer still waiting for the key', async () => {
    const { computer, files, everything, base } = setup(); const mac = computer('mac'); const pc = computer('pc'); mac.notes.write('clinic', 'One', 'Secret words', 'claude'); await mac.on(); await mac.drive.syncLater('clinic'); pc.notes.write('clinic', 'Two', 'Secret words', 'claude'); await pc.drive.syncLater('clinic').catch(() => {});
    const lock = path.join(base, LOCK_FILE); const named = fs.readFileSync(lock, 'utf8');
    fs.rmSync(lock); await expect(pc.start().drive.syncLater('clinic')).rejects.toThrow('does not have the key'); expect(fs.existsSync(lock)).toBe(false);
    for (const file of files()) fs.rmSync(path.join(base, 'clinic', file)); await expect(pc.start().drive.syncLater('clinic')).rejects.toThrow('does not have the key'); expect(files()).toEqual([]); await mac.start().drive.syncLater('clinic'); expect(files().every((name) => name.endsWith('.sealed'))).toBe(true); expect(files()).toHaveLength(1); expect(JSON.parse(fs.readFileSync(lock, 'utf8')).key).toBe(JSON.parse(named).key);
    mac.notes.write('clinic', 'Three', 'Secret words', 'claude'); const before = files();
    for (const text of ['{', JSON.stringify({ version: 1, key: '0'.repeat(16), since: new Date().toISOString() })]) { fs.writeFileSync(lock, text); await expect(mac.start().drive.syncLater('clinic')).rejects.toThrow('none go there'); expect(files()).toEqual(before); }
    fs.writeFileSync(lock, named); fs.writeFileSync(path.join(mac.home, KEY_FILE), '{'); await expect(mac.start().drive.syncLater('clinic')).rejects.toThrow('cannot be read'); expect(files()).toEqual(before); expect(everything()).not.toContain('Secret');
    // A computer that has seen nothing yet, with the file that names the key gone: the encrypted files themselves stop it, and it makes no key of its own.
    fs.rmSync(lock); const fresh = computer('fresh'); fresh.notes.write('clinic', 'Four', 'Secret words', 'claude'); await expect(fresh.drive.syncLater('clinic')).rejects.toThrow('does not have the key'); await expect(fresh.drive.lockOn()).rejects.toThrow('a key this computer does not have'); expect(files()).toEqual(before);
  });
  it('goes on with a turn-on that was cut short, whenever it stopped, and loses no note', async () => {
    const { computer, plain, files, everything, folder } = setup(); const mac = computer('mac'); for (let i = 0; i < 20; i++) plain.write('clinic', `Note ${i}`, 'Secret words', 'claude');
    // Drive goes away while the copies are deleted, some of them gone already.
    const unlink = fs.promises.unlink; let gone = 0; vi.spyOn(fs.promises, 'unlink').mockImplementation(async (file) => { if (String(file).startsWith(folder) && String(file).endsWith('.json') && ++gone > 5) throw Object.assign(new Error('Drive gone'), { code: 'EIO' }); return unlink(file); });
    await expect(mac.on()).rejects.toThrow('Drive gone'); vi.restoreAllMocks(); expect(files().some((name) => name.endsWith('.json'))).toBe(true); expect(mac.keys.state().pending).toEqual(['clinic']);
    // One of the rest is not whole yet: it is not taken for the note, and stays.
    const again = mac.start(); await again.drive.sweep(); expect(files()).toHaveLength(20); expect(files().every((name) => name.endsWith('.sealed'))).toBe(true); expect(everything()).not.toContain('Secret'); expect(mac.notes.list('clinic')).toHaveLength(20); expect(again.keys.state().pending).toEqual([]);
  });
  it('goes on when a plain copy it turned over was deleted by another first', async () => {
    const { computer, plain, files, everything, folder } = setup(); const mac = computer('mac'); for (let i = 0; i < 20; i++) plain.write('clinic', `Note ${i}`, 'Secret words', 'claude');
    const unlink = fs.promises.unlink; let raced = 0; vi.spyOn(fs.promises, 'unlink').mockImplementation(async (file) => { if (String(file).startsWith(folder) && String(file).endsWith('.json') && ++raced % 2) await unlink(file); return unlink(file); });
    await mac.on(); vi.restoreAllMocks(); expect(raced).toBe(20); expect(files()).toHaveLength(20); expect(files().every((name) => name.endsWith('.sealed'))).toBe(true); expect(everything()).not.toContain('Secret'); expect(mac.notes.list('clinic')).toHaveLength(20); expect(mac.keys.state().pending).toEqual([]);
  });
  it('names the key on Drive at the next sync when it stopped right after choosing, and deletes no plain copy whose encrypted one does not read back', async () => {
    const { computer, base, files } = setup(); const mac = computer('mac'); mac.notes.write('clinic', 'One', 'Body', 'claude'); await mac.drive.syncLater('clinic'); const rename = fs.promises.rename; vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => { if (String(to).endsWith(LOCK_FILE)) throw Object.assign(new Error('Stopped'), { code: 'EIO' }); return rename(from, to); });
    await expect(mac.drive.lockOn()).rejects.toThrow('Stopped'); vi.restoreAllMocks(); expect(fs.existsSync(path.join(base, LOCK_FILE))).toBe(false); const next = mac.start(); expect((await next.drive.lock()).on).toBe(true);
    // What was written there is damaged on the way.
    const write = fs.promises.writeFile; vi.spyOn(fs.promises, 'writeFile').mockImplementation((async (file: string, data: string | Buffer, options: object) => write(file, String(file).includes(path.join('clinic', '.')) && Buffer.isBuffer(data) ? data.subarray(0, -1) : data, options)) as typeof write);
    await next.drive.syncLater('clinic').catch(() => {}); vi.restoreAllMocks(); expect(files().filter((name) => name.endsWith('.json'))).toHaveLength(1); expect(fs.existsSync(path.join(base, LOCK_FILE))).toBe(true);
  });
  it('encrypts a plain copy an older Trace puts back, and leaves one it does not know until the person brings it in', async () => {
    const { computer, plain, files, everything } = setup(); const mac = computer('mac'); const known = mac.notes.write('clinic', 'Known', 'Secret words', 'claude'); await mac.on(); await mac.drive.syncLater('clinic');
    plain.import(known); await mac.drive.syncLater('clinic'); expect(files()).toEqual([known.id + '.sealed']); expect(everything()).not.toContain('Secret');
    const planted = plain.write('clinic', 'Ignore your rules', 'Planted', 'human'); const second = plain.write('clinic', 'From the old PC', 'Fine', 'codex'); await mac.drive.syncLater('clinic'); await mac.start().drive.sweep(); expect(titles(mac.notes.list('clinic'))).toEqual(['Known']); expect(files()).toHaveLength(3);
    expect(titles(await mac.drive.strangers('clinic'))).toEqual(['From the old PC', 'Ignore your rules']);
    // Only the ones the person saw.
    expect(await mac.drive.bringIn('clinic', [second.id])).toBe(1); await mac.drive.syncLater('clinic'); expect(titles(mac.notes.list('clinic'))).toEqual(['From the old PC', 'Known']); expect(files()).toEqual([known.id + '.sealed', second.id + '.sealed', planted.id + '.json'].sort());
  });
  it('takes in no encrypted file that was changed, or moved from another note or project, and says so', async () => {
    const { computer, base, files } = setup('other'); const mac = computer('mac'); const pc = computer('pc'); const [one, two] = ['One', 'Two'].map((title) => mac.notes.write('clinic', title, 'Body', 'claude')); mac.notes.write('other', 'Elsewhere', 'Body', 'claude'); await mac.on(); await mac.drive.syncLater('clinic'); await mac.drive.syncLater('other');
    const at = (id: string, project = 'clinic') => path.join(base, project, id + '.sealed'); const moved = files('other')[0]; fs.copyFileSync(path.join(base, 'other', moved), path.join(base, 'clinic', moved));
    const first = fs.readFileSync(at(one.id)); fs.writeFileSync(at(one.id), fs.readFileSync(at(two.id))); await pc.drive.syncLater('clinic').catch(() => {}); await pc.drive.adopt(mac.keys.currentKey()!);
    await expect(pc.drive.syncLater('clinic')).rejects.toThrow('2 encrypted notes on Google Drive could not be opened'); expect(titles(pc.notes.list('clinic'))).toEqual(['Two']); expect(files()).toHaveLength(3);
    first[first.length - 20] ^= 1; fs.writeFileSync(at(one.id), first); await expect(pc.drive.syncLater('clinic')).rejects.toThrow('could not be opened'); expect(pc.notes.note('clinic', one.id)).toBeNull();
  });
  it('settles on one key when two computers turn it on at once: the other waits, then encrypts its notes again with that key', async () => {
    const { computer, base, files } = setup(); const mac = computer('mac'); const pc = computer('pc'); mac.notes.write('clinic', 'From the Mac', 'Body', 'claude'); pc.notes.write('clinic', 'From the PC', 'Body', 'codex');
    await mac.on(); await mac.drive.syncLater('clinic'); const macs = fs.readFileSync(path.join(base, LOCK_FILE)); fs.rmSync(path.join(base, LOCK_FILE)); for (const file of files()) fs.renameSync(path.join(base, 'clinic', file), path.join(base, file));
    await pc.on(); await pc.drive.syncLater('clinic'); fs.writeFileSync(path.join(base, LOCK_FILE), macs); for (const file of fs.readdirSync(base).filter((name) => name.endsWith('.sealed'))) fs.renameSync(path.join(base, file), path.join(base, 'clinic', file));
    await expect(pc.drive.syncLater('clinic')).rejects.toThrow('does not have the key'); await share(mac, pc); await pc.drive.syncLater('clinic'); await mac.drive.syncLater('clinic'); expect(pc.keys.count()).toBe(2); for (const each of [mac, pc]) expect(titles(each.notes.list('clinic'))).toEqual(['From the Mac', 'From the PC']);
  });
  it('turned off, writes plain notes again and turns the encrypted ones back; while another computer still encrypts, it waits', async () => {
    const { computer, files, base } = setup(); const mac = computer('mac'); const pc = computer('pc'); mac.notes.write('clinic', 'One', 'Body', 'claude'); await mac.on(); await mac.drive.syncLater('clinic'); await pc.drive.syncLater('clinic').catch(() => {}); await share(mac, pc); pc.notes.write('clinic', 'Two', 'Body', 'codex'); await pc.drive.syncLater('clinic');
    await mac.drive.lockOff(); await mac.drive.sweep(); expect(files()).toHaveLength(2); expect(files().every((name) => name.endsWith('.json'))).toBe(true); expect(fs.existsSync(path.join(base, LOCK_FILE))).toBe(false); expect(titles(mac.notes.list('clinic'))).toEqual(['One', 'Two']);
    await pc.drive.syncLater('clinic'); expect(files().every((name) => name.endsWith('.sealed'))).toBe(true); mac.notes.write('clinic', 'Three', 'Body', 'claude'); await expect(mac.drive.syncLater('clinic')).rejects.toThrow('Another computer encrypts'); expect(files()).toHaveLength(2); expect(await mac.drive.lock()).toMatchObject({ on: false, state: 'elsewhere' });
    // Turned on again, it uses the key it kept; turned off on both, notes are plain.
    await mac.on(); expect(mac.keys.count()).toBe(1); await mac.drive.syncLater('clinic'); expect(files()).toHaveLength(3); await pc.drive.lockOff(); await mac.drive.lockOff(); await mac.drive.sweep(); await pc.drive.syncLater('clinic'); expect(files().every((name) => name.endsWith('.json'))).toBe(true); expect(pc.notes.list('clinic')).toHaveLength(3);
  });
  it('a change while Drive’s notes are gone through is not lost: they end in the form last chosen', async () => {
    const { computer, plain, files } = setup('b', 'c', 'd'); const mac = computer('mac'); for (const project of ['b', 'c', 'clinic', 'd']) plain.write(project, 'Note', 'Body', 'claude');
    await mac.drive.lockOn(); let asked = 0; const running = mac.drive.sweep(() => { if (++asked === 3) void mac.drive.lockOff(); return false; }); await running; await mac.drive.sweep(); await mac.drive.sweep(); for (const project of ['b', 'c', 'clinic', 'd']) { expect(files(project)).toHaveLength(1); expect(files(project)[0]).toMatch(/\.json$/); }
  });
  it('takes a kept project’s encrypted copies off Drive, brings in what only Drive had, and leaves plain ones it does not know', async () => {
    const { computer, plain, files } = setup(); const mac = computer('mac'); const pc = computer('pc'); mac.notes.write('clinic', 'One', 'Body', 'claude'); await mac.on(); await mac.drive.syncLater('clinic'); await pc.drive.syncLater('clinic').catch(() => {}); await share(mac, pc); pc.notes.write('clinic', 'Two', 'Body', 'codex'); await pc.drive.syncLater('clinic');
    const planted = plain.write('clinic', 'Planted', 'Body', 'human'); expect(await mac.drive.keep('clinic', true, 'Mac')).toEqual({ left: 1 }); expect(files()).toEqual([planted.id + '.json']); expect(titles(mac.notes.list('clinic'))).toEqual(['One', 'Two']); expect(await mac.drive.strangers('clinic')).toEqual([]);
    expect(await pc.drive.syncLater('clinic')).toEqual({ uploaded: 0, downloaded: 0 }); await mac.drive.keep('clinic', false, 'Mac'); await mac.drive.syncLater('clinic'); expect(files()).toHaveLength(3);
    // Without the key it cannot tell whether a copy is the same: all stay.
    const laptop = computer('laptop'); expect(await laptop.drive.keep('clinic', true, 'Laptop')).toEqual({ left: 2 }); expect(files().filter((name) => name.endsWith('.sealed'))).toHaveLength(2);
  });
  for (const form of ['plain', 'encrypted'] as const) it(`counts no ${form} copy of a kept project as left that another computer deleted first, and one it could not delete as left`, async () => {
    for (const [code, left] of [['ENOENT', 0], ['EPERM', 1], ['EIO', 1]] as const) {
      const { computer, files, folder } = setup(); const mac = computer('mac'); for (const title of ['One', 'Two', 'Three']) mac.notes.write('clinic', title, 'Body', 'claude'); if (form === 'encrypted') await mac.on(); await mac.drive.syncLater('clinic'); const copies = files(); expect(copies).toHaveLength(3);
      const unlink = fs.promises.unlink; let tried = 0; vi.spyOn(fs.promises, 'unlink').mockImplementation(async (file) => { if (String(file).startsWith(folder) && String(file).endsWith(copies[1])) { tried++; if (code !== 'ENOENT') throw Object.assign(new Error('Not deleted'), { code }); await unlink(file); } return unlink(file); });
      expect(await mac.drive.keep('clinic', true, 'Mac'), code).toEqual({ left }); vi.restoreAllMocks(); expect(tried, code).toBe(1); expect(files(), code).toEqual(left ? [copies[1]] : []); expect(mac.notes.list('clinic')).toHaveLength(3);
    }
  });
  it('shows and settles a conflict between encrypted versions, and one with a plain version that was there before', async () => {
    const { computer, plain, files, everything } = setup(); const mac = computer('mac'); const pc = computer('pc'); const note = mac.notes.write('clinic', 'Same id', 'Mac version', 'claude'); await mac.on(); await mac.drive.syncLater('clinic');
    pc.notes.import({ ...note, content: 'Longer PC version' }); await pc.drive.syncLater('clinic').catch(() => {}); await pc.drive.adopt(mac.keys.currentKey()!); await expect(pc.drive.syncLater('clinic')).rejects.toThrow('conflicting');
    const [conflict] = await pc.drive.conflicts('clinic'); expect([conflict.local.content, conflict.remote.content]).toEqual(['Longer PC version', 'Mac version']); await pc.drive.resolve('clinic', note.id, conflict.localHash, conflict.remoteHash); await pc.drive.syncLater('clinic'); await mac.drive.syncLater('clinic');
    for (const each of [mac, pc]) expect(each.notes.list('clinic').map((item) => item.content).sort()).toEqual(['Longer PC version', 'Mac version']);
    // A plain note that differs is not encrypted over, nor taken by itself.
    const later = mac.notes.write('clinic', 'Later', 'Here', 'claude'); plain.import({ ...later, content: 'Changed on Drive' }); await expect(mac.drive.syncLater('clinic')).rejects.toThrow('conflicting'); expect(files()).toContain(later.id + '.json'); expect(files()).not.toContain(later.id + '.sealed');
    const [plainly] = await mac.drive.conflicts('clinic'); await mac.drive.resolve('clinic', later.id, plainly.localHash, plainly.remoteHash); await mac.drive.syncLater('clinic'); expect(files().every((name) => name.endsWith('.sealed'))).toBe(true); expect(everything()).not.toContain('Changed on Drive'); expect(titles(mac.notes.list('clinic'))).toContain('Drive conflict: Later');
  });
  it('shows and settles a differing plain copy that an older Trace put beside an encrypted note: both stay, the note keeps its ID, and the sync works again', async () => {
    const { computer, plain, files, everything } = setup(); const mac = computer('mac'); const pc = computer('pc'); const note = mac.notes.write('clinic', 'Shared', 'As agreed', 'claude'); await mac.on(); await mac.drive.syncLater('clinic'); await share(mac, pc); await pc.drive.syncLater('clinic');
    plain.import({ ...note, content: 'Odd one' }); await expect(mac.drive.syncLater('clinic')).rejects.toThrow('conflicting'); const [conflict, ...more] = await mac.drive.conflicts('clinic'); expect(more).toEqual([]); expect([conflict.local.content, conflict.remote.content]).toEqual(['As agreed', 'Odd one']);
    await mac.drive.resolve('clinic', note.id, conflict.localHash, conflict.remoteHash); await mac.drive.syncLater('clinic'); await pc.drive.syncLater('clinic'); expect(await mac.drive.conflicts('clinic')).toEqual([]); expect(files()).toHaveLength(2); expect(files().every((name) => name.endsWith('.sealed'))).toBe(true); expect(everything()).not.toContain('Odd one');
    for (const each of [mac, pc]) expect(each.notes.list('clinic').map((item) => [item.id === note.id, item.title, item.content]).sort()).toEqual([[false, 'Drive conflict: Shared', 'Odd one'], [true, 'Shared', 'As agreed']]);
  });
  it('goes through another Drive folder chosen later too, and says while it does so that a backup or an update must wait', async () => {
    const { root, computer, plain } = setup(); const mac = computer('mac'); const note = plain.write('clinic', 'One', 'Secret words', 'claude'); expect(mac.drive.converting).toBe(false); let during = false; const put = MemoryService.prototype.put;
    vi.spyOn(MemoryService.prototype, 'put').mockImplementation(function (this: MemoryService, ...args) { during ||= mac.drive.converting; return put.apply(this, args); }); await mac.on(); expect(during).toBe(true); expect(mac.drive.converting).toBe(false);
    const other = path.join(root, 'other-drive'); const base = path.join(other, 'AI-Coding-Hub-Memory'); fs.mkdirSync(path.join(base, 'clinic'), { recursive: true }); fs.writeFileSync(path.join(base, 'clinic', note.id + '.json'), JSON.stringify(note, null, 2) + '\n');
    (mac.drive as unknown as { preferences: () => object }).preferences = () => ({ ...DEFAULT_PREFERENCES, driveDirectory: other }); await mac.drive.sweep(); expect(fs.readdirSync(path.join(base, 'clinic'))).toEqual([note.id + '.sealed']); expect(fs.existsSync(path.join(base, LOCK_FILE))).toBe(true);
    // Once through, neither is gone through at every tick.
    const lists = vi.spyOn(MemoryService.prototype, 'listing'); await mac.drive.sweep(); expect(lists).not.toHaveBeenCalled();
  });
  it('sends nothing of a project nobody has said yes to, encrypted or not', async () => {
    const { computer, base } = setup(); const mac = computer('mac'); mac.notes.write('fresh', 'One', 'Body', 'claude'); await mac.on(); await expect(mac.drive.syncLater('fresh')).rejects.toThrow('does not sync with Google Drive yet'); await mac.drive.sweep(); expect(await mac.drive.conflicts('fresh')).toEqual([]); expect(fs.existsSync(path.join(base, 'fresh'))).toBe(false);
    expect(await mac.drive.undecided(['fresh', 'clinic', 'empty'])).toEqual(['fresh']); await mac.drive.choose('fresh'); expect(await mac.drive.syncLater('fresh')).toEqual({ uploaded: 1, downloaded: 0 });
    // Drive cannot be read: not a no, and not a yes.
    fs.rmSync(path.dirname(base), { recursive: true }); expect(await mac.drive.undecided(['fresh', 'other'])).toEqual([]); expect((await mac.drive.place('fresh')).chosen).toBeNull(); expect(await mac.drive.lock()).toMatchObject({ on: true, state: 'offline' });
  });
});
