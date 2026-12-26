import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearAttachments, safeName, saveAttachment } from './attachments';

describe('files sent to this computer for a chat', () => {
  let root = ''; beforeEach(async () => { root = await realpath(await mkdtemp(path.join(tmpdir(), 'trace-attach-'))); }); afterEach(() => rm(root, { recursive: true, force: true }));
  it('are kept under their own name, each in a folder of its own that others cannot read', async () => {
    const data = Buffer.from('name,qty\n').toString('base64'); const first = await saveAttachment(root, 'Stock list.csv', data); const second = await saveAttachment(root, 'Stock list.csv', data);
    expect(first).not.toBe(second); expect(path.basename(first)).toBe('Stock list.csv'); expect(await readFile(first, 'utf8')).toBe('name,qty\n');
    if (process.platform !== 'win32') { expect((await stat(first)).mode & 0o777).toBe(0o600); expect((await stat(path.dirname(first))).mode & 0o777).toBe(0o700); }
  });
  it('never leave that folder, whatever they are called', async () => {
    for (const name of ['../../escape.txt', '..\\..\\escape.txt', '/etc/passwd', '..', '', '.ssh', 'a"b\n.txt', 'NUL.txt', 'x'.repeat(400) + '.pdf']) {
      const file = await saveAttachment(root, name, ''); expect(path.dirname(path.dirname(file)), name).toBe(root); expect(path.basename(file), name).toMatch(/^[^."\n][^"\n]{0,120}$/);
    }
    expect(safeName('NUL.txt')).toBe('_NUL.txt'); expect(safeName('x'.repeat(400) + '.pdf')).toMatch(/^x+\.pdf$/);
  });
  it('are removed after 14 days, and nothing else in the folder is', async () => {
    const old = await saveAttachment(root, 'old.txt', ''); const fresh = await saveAttachment(root, 'new.txt', ''); await mkdir(path.join(root, 'notes'));
    const then = new Date(Date.now() - 15 * 86_400_000); await utimes(path.dirname(old), then, then); await utimes(path.join(root, 'notes'), then, then);
    await clearAttachments(root); expect((await readdir(root)).sort()).toEqual([path.basename(path.dirname(fresh)), 'notes'].sort()); await clearAttachments(path.join(root, 'none'));
  });
});
