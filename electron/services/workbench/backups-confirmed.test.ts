import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Backups } from './backups';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));
const temporary = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backups-')); roots.push(root); return root; };

/** A restore or delete the person already confirmed on a phone or linked computer (remote-work.ts) does not ask the computer again; one that is not confirmed still does. */
describe('backups confirmed elsewhere', () => {
  function service() {
    const base = temporary(); const active = path.join(base, 'active'); const profile = path.join(base, 'profile'); fs.mkdirSync(active); fs.mkdirSync(profile); fs.writeFileSync(path.join(active, 'tasks.json'), '[]');
    const asks = { restore: vi.fn(async () => false), delete: vi.fn(async () => false) };
    return { backups: new Backups(base, active, profile, '1.86.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: asks.restore, confirmDelete: asks.delete }), asks, base };
  }
  it('deletes without asking when confirmed, and asks (and stops on a no) when not', async () => {
    const { backups, asks } = service(); const { record } = await backups.execute({ action: 'backup-create', includeLogs: false }) as { record: { id: string } };
    expect(await backups.execute({ action: 'backup-delete', id: record.id })).toBeNull(); expect(asks.delete).toHaveBeenCalledTimes(1); expect(backups.list()).toHaveLength(1);
    expect(await backups.execute({ action: 'backup-delete', id: record.id }, true)).toEqual([]); expect(asks.delete).toHaveBeenCalledTimes(1); expect(backups.list()).toHaveLength(0);
  });
  it('restores without asking when confirmed, and asks (and stops on a no) when not', async () => {
    const { backups, asks } = service(); const { record } = await backups.execute({ action: 'backup-create', includeLogs: false }) as { record: { id: string } };
    expect(await backups.execute({ action: 'backup-restore', id: record.id })).toBeNull(); expect(asks.restore).toHaveBeenCalledTimes(1); expect(backups.restartRequired).toBe(false);
    expect(await backups.execute({ action: 'backup-restore', id: record.id }, true)).toMatchObject({ restartRequired: true }); expect(asks.restore).toHaveBeenCalledTimes(1); expect(backups.restartRequired).toBe(true);
  });
});
