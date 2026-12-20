import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { COMMAND, keyCommand, pointerCommands } from './screen-input';

describe('what Trace writes to the administrator helper', () => {
  it('is always one of the commands the protected helper takes', () => {
    const lines = [...pointerCommands(0, 0, 1, 0, 1920, 1080), ...pointerCommands(1919, 1079, 0, 1 | 8 | 16, 1920, 1080), ...pointerCommands(5, 5, 8 | 16 | 32 | 64, 0, 1920, 1080),
      ...[0xff0d, 0xff51, 0xffe3, 0x61, 0x010020ac, 0x10ffff].flatMap((keysym) => [keyCommand(keysym, true), keyCommand(keysym, false)]).filter((line): line is string => line !== null)];
    expect(lines.length).toBeGreaterThan(10); for (const line of lines) expect(COMMAND.test(line), line).toBe(true);
    for (const line of ['Start-Process calc', 'k 65 1 0; rm x', 'm 1 2 3', 'k 9999 1 0', '']) expect(COMMAND.test(line), line).toBe(false);
  });
});

// The protected helper (native/trace-input.c) takes exactly the lines WindowsInput writes (COMMAND); run where it was built (Windows CI).
const helperExe = path.join(__dirname, '..', '..', '..', 'dist-electron', 'native', 'trace-input.exe');
describe('the protected helper\'s grammar', () => {
  it.runIf(process.platform === 'win32' && fs.existsSync(helperExe))('accepts exactly the commands WindowsInput writes', () => {
    const lines = ['m 1 2 3 4', 'm -1 -2 3 -4', 'k 13 1 0', 'c 65 1', 'c 1114111 0', 'm 1  2 3 4', 'm 1 2 3 4 ', ' m 1 2 3 4', 'k 1234 1 0', 'k 13 2 0', 'c 12345678 1', 'm 1234567 1 1 1', 'm 1 2 -3 4', 'k -1 1 0', 'c 65', 'x 1 2', 'm --1 2 3 4', 'c 0065 1', 'm 123456 -123456 12345 -123456'];
    const run = spawnSync(helperExe, ['--check'], { input: lines.join('\n') + '\n', encoding: 'utf8' });
    expect(run.status).toBe(0); expect(run.stdout.trim().split(/\r?\n/)).toEqual(lines.map((line) => COMMAND.test(line) ? 'ok' : 'bad'));
  });
  it.runIf(process.platform === 'win32' && fs.existsSync(helperExe))('is a Windows program, so the administrator task opens no console window on the desktop', () => {
    // The PE header's Subsystem field: 2 is a Windows program, 3 a console one (which the task showed as a window).
    const file = fs.readFileSync(helperExe); const header = file.readUInt32LE(0x3c);
    expect(file.readUInt16LE(header + 24 + 68)).toBe(2);
  });
});
