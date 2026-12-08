import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTROL_NOTE_FILE, CONTROL_NOTE_MS, dropControlNote, dropStartNote, saveControlNote, startTraceFor, takeControlNote } from './trace-control-note';

const roots: string[] = [];
const root = () => { const made = fs.mkdtempSync(path.join(os.tmpdir(), 'control-note-')); roots.push(made); return made; };
afterEach(() => { for (const made of roots.splice(0)) fs.rmSync(made, { recursive: true, force: true }); });

describe('what another computer did, told once Trace is back', () => {
  it('says who restarted, updated or started Trace, once', () => {
    const here = root(); const at = 1_000_000;
    saveControlNote(here, 'restart', 'Laptop', null, at); expect(takeControlNote(here, '1.64.0', at + 5000)).toBe('Restarted from Laptop.');
    expect(fs.existsSync(path.join(here, CONTROL_NOTE_FILE))).toBe(false); expect(takeControlNote(here, '1.64.0', at + 6000)).toBeNull();
    saveControlNote(here, 'start', 'MacBook Air', null, at); expect(takeControlNote(here, '1.64.0', at + 5000)).toBe('Started from MacBook Air.');
    saveControlNote(here, 'update', 'Laptop', '1.64.0', at); expect(takeControlNote(here, '1.64.0', at + 60_000)).toBe('Updated to 1.64.0 from Laptop.');
  });
  it('says so when the update did not install, and nothing for an old or unreadable note', () => {
    const here = root(); const at = 1_000_000;
    saveControlNote(here, 'update', 'Laptop', '1.64.0', at); expect(takeControlNote(here, '1.63.1', at + 60_000)).toBe('Restarted from Laptop, but the update to 1.64.0 did not install. Trace is still 1.63.1.');
    saveControlNote(here, 'restart', 'Laptop', null, at); expect(takeControlNote(here, '1.64.0', at + CONTROL_NOTE_MS)).toBeNull();
    saveControlNote(here, 'restart', 'Laptop', null, at); expect(takeControlNote(here, '1.64.0', at - 1)).toBeNull();
    fs.writeFileSync(path.join(here, CONTROL_NOTE_FILE), 'not json'); expect(takeControlNote(here, '1.64.0', at)).toBeNull(); expect(fs.existsSync(path.join(here, CONTROL_NOTE_FILE))).toBe(false);
  });
  it('lets a running Trace drop a start note it did not use, and keeps the note of a Restart', () => {
    const here = root(); const at = Date.now();
    saveControlNote(here, 'start', 'Laptop', null, at); dropStartNote(here); expect(fs.existsSync(path.join(here, CONTROL_NOTE_FILE))).toBe(false);
    saveControlNote(here, 'restart', 'Laptop', null, at); dropStartNote(here); expect(takeControlNote(here, '1.64.0', at)).toBe('Restarted from Laptop.');
    dropStartNote(here); fs.writeFileSync(path.join(here, CONTROL_NOTE_FILE), '{'); dropStartNote(here); expect(fs.existsSync(path.join(here, CONTROL_NOTE_FILE))).toBe(false);
  });
  it('starts Trace through the start service only when it does not answer, noting who asked', async () => {
    const here = root(); let started = 0;
    await startTraceFor(here, 'Laptop', () => { started++; }, async () => true); expect(started).toBe(0); expect(fs.existsSync(path.join(here, CONTROL_NOTE_FILE))).toBe(false);
    await startTraceFor(here, 'Laptop', () => { started++; }, async () => false); expect(started).toBe(1); expect(takeControlNote(here, '1.64.0')).toBe('Started from Laptop.');
  });
  it('is dropped when the quit is called off, and keeps a strange name to plain text', () => {
    const here = root(); const at = 1_000_000;
    saveControlNote(here, 'restart', 'Laptop', null, at); dropControlNote(here); expect(takeControlNote(here, '1.64.0', at)).toBeNull();
    saveControlNote(here, 'restart', `Lap\u0007top‮${'x'.repeat(200)}`, null, at); expect(takeControlNote(here, '1.64.0', at)).toBe(`Restarted from Laptop${'x'.repeat(74)}.`);
    saveControlNote(here, 'start', '\u0000', null, at); expect(takeControlNote(here, '1.64.0', at)).toBe('Started from another computer.');
  });
});
