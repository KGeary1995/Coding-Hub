import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveDueChecks, takeDueChecks } from './due-checks';

const roots: string[] = []; afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const root = () => { const made = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-due-checks-')); roots.push(made); return made; };
const file = (dir: string) => path.join(dir, 'due-checks.json');
const due = { folder: '/work/app', sessions: ['s1', 's2'], baseline: 'a'.repeat(64), fixes: 2 };

describe('the automatic checks a quit stopped', () => {
  it('are read once by the next start', () => {
    const dir = root(); saveDueChecks(dir, [due, { ...due, folder: '/work/b', baseline: null, fixes: 0 }]);
    expect(takeDueChecks(dir)).toEqual([due, { ...due, folder: '/work/b', baseline: null, fixes: 0 }]); expect(takeDueChecks(dir)).toEqual([]);
  });
  it('say whose change it was, no one’s too, and a list from before that was kept (1.132.1) still loads', () => {
    const dir = root(); const lists = [{ ...due, owner: 's1' }, { ...due, folder: '/work/b', owner: null }]; saveDueChecks(dir, lists); expect(takeDueChecks(dir)).toEqual(lists);
    fs.writeFileSync(file(dir), JSON.stringify({ checks: [due], savedAt: '2027-01-02T00:00:00.000Z' })); expect(takeDueChecks(dir)).toEqual([due]);
  });
  it('leave no file when there are none', () => { const dir = root(); saveDueChecks(dir, [due]); saveDueChecks(dir, []); expect(fs.existsSync(file(dir))).toBe(false); expect(takeDueChecks(dir)).toEqual([]); });
  it('are none, and the file goes, when it cannot be read', () => {
    for (const text of ['{not json', '{"checks":[{"folder":""}],"savedAt":"2027-01-01T00:00:00.000Z"}', JSON.stringify({ checks: [{ ...due, sessions: [] }], savedAt: new Date().toISOString() })]) {
      const dir = root(); fs.writeFileSync(file(dir), text); expect(takeDueChecks(dir)).toEqual([]); expect(fs.existsSync(file(dir))).toBe(false);
    }
  });
  it('are at most 64 folders, each with its latest 64 channels, so what is written can be read', () => {
    const dir = root(); const many = Array.from({ length: 70 }, (_, index) => ({ ...due, folder: `/work/${index}`, sessions: Array.from({ length: 70 }, (_each, at) => `s${at}`) }));
    saveDueChecks(dir, many); const read = takeDueChecks(dir); expect(read).toHaveLength(64); expect(read[0].sessions).toHaveLength(64); expect(read[0].sessions.at(-1)).toBe('s69');
  });
});
