import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { panelRevision } from './panel-revision';

it('binds reports to a tracked, nonblank line at a clean revision', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-panel-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { windowsHide: true, stdio: 'pipe' });
  try {
    expect(await panelRevision(root)).toBeNull();
    git('init');
    const file = 'study.md'; const write = (text: string) => fs.writeFileSync(path.join(root, file), text);
    const commit = () => { git('add', file); git('-c', 'commit.gpgSign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'sample'); };
    write('One\n\nThree\n'); commit();
    const initial = await panelRevision(root, { file, line: 3 });
    expect(initial).toBe(git('rev-parse', 'HEAD').toString().trim());
    for (const line of [2, 4, 900]) expect(await panelRevision(root, { file, line })).toBeNull();
    expect(await panelRevision(root, { file: '../study.md', line: 1 })).toBeNull();
    write('Changed'); expect(await panelRevision(root)).toBeNull();
    git('add', file); expect(await panelRevision(root)).toBeNull();
    commit(); expect(await panelRevision(root)).not.toBe(initial);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}, 30000);
