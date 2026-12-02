import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackgroundRunner } from './background';
import { RUNNER_EXECUTABLE } from './kit';

const cleanup: string[] = [];
afterEach(() => { for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe('the program Trace\'s MCP servers run with', () => {
  it('is the answering runner\'s kit on Windows, never the install folder an update stops; nothing elsewhere or without a kit', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'server-program-')); cleanup.push(root);
    // No app files to make a kit from: no program, so Trace's own is used.
    const runner = new BackgroundRunner(root, path.join(root, 'no-app'), path.join(root, 'Trace.exe'));
    expect(runner.serverProgram('win32')).toBeNull(); expect(runner.serverProgram('darwin')).toBeNull();
    // The runner that answered names its kit: its copy of Electron is used, and only on Windows.
    const home = path.join(root, 'runner', 'kits', 'kit-1'); fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, RUNNER_EXECUTABLE), '');
    (runner as unknown as { home: string }).home = home;
    expect(runner.serverProgram('win32')).toBe(path.join(home, RUNNER_EXECUTABLE)); expect(runner.serverProgram('linux')).toBeNull();
  });
});
