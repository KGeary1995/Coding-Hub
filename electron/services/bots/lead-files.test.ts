import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { sourceFile } from './lead-files';
import { codexFile, claudeFile } from '../chat/file-request';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

it('verifies an existing source file under the exact project and rejects aliases, links, hidden and sensitive paths', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lead-files-'))); roots.push(root);
  const dir = path.join(root, 'project'); const other = dir + '-other';
  for (const folder of [dir, other, path.join(dir, '.git')]) fs.mkdirSync(folder);
  const file = path.join(dir, 'page.ts'); fs.writeFileSync(file, 'test');
  expect(sourceFile(dir, file)?.relative).toBe('page.ts');
  for (const bad of [path.join(other, 'page.ts'), ...['.git/a.ts', 'AGENTS.md', 'secret.php', 'build.exe', '.env.ts'].map((name) => path.join(dir, name))]) {
    fs.writeFileSync(bad, 'hidden'); expect(sourceFile(dir, bad)).toBeUndefined();
  }
  for (const bad of ['page.ts', file + ':data.txt', file + '\n', path.join(dir, 'new.ts'), dir + path.sep + '..' + path.sep + path.basename(dir) + path.sep + 'page.ts'])
    expect(sourceFile(dir, bad)).toBeUndefined();
  fs.linkSync(file, path.join(other, 'linked.ts')); expect(sourceFile(dir, file)).toBeUndefined();
  fs.symlinkSync(other, path.join(dir, 'alias'), 'junction');
  expect(sourceFile(dir, path.join(dir, 'alias', 'page.ts'))).toBeUndefined();
});

it('rejects new files, moves, deletes, replace-all, multiple changes and unexpected fields', () => {
  const update = { path: '/p/page.ts', kind: { type: 'update' }, diff: 'one edit' };
  for (const changes of [[], [update, update], [{ ...update, kind: { type: 'update', movePath: '/elsewhere' } }],
    [{ ...update, kind: { type: 'delete' } }], [{ ...update, kind: { type: 'add' } }], [{ ...update, extra: true }]])
    expect(codexFile(changes)).toBeUndefined();
  const edit = { file_path: update.path, old_string: 'before', new_string: 'after' };
  expect(claudeFile('Edit', edit)?.action).toBe('edit');
  expect(claudeFile('Edit', { ...edit, replace_all: true })).toBeUndefined();
  expect(claudeFile('Write', edit)).toBeUndefined();
});
