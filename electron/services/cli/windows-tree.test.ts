import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { killWindowsTree, listProcesses, parseRows, treeOf, type ProcessRow } from './windows-tree';

const row = (pid: number, parent: number, started: number): ProcessRow => ({ pid, parent, started });
/** Trace (500) was started by an installer (700) that has ended; its window (510) is its child. */
const trace = [row(500, 700, 1000), row(510, 500, 1010)];

describe('the processes a program started (treeOf)', () => {
  it('takes its children and theirs, the program first', () => {
    const rows = [...trace, row(800, 500, 2000), row(810, 800, 2010), row(820, 810, 2020), row(900, 500, 2500)];
    expect(treeOf(rows, 800, [500])).toEqual([800, 810, 820]);
  });
  it('never takes Trace for the child of a program that got the ID of whatever started Trace', () => {
    // A channel's program is given ID 700, the installer's old one: by IDs alone Trace is its child (as taskkill /T reads it).
    const rows = [...trace, row(700, 500, 2000), row(710, 700, 2010)];
    expect(treeOf(rows, 700, [500])).toEqual([700, 710]);
    // Nor any other program whose parent's ID was given away, protected or not: it started before its "parent" did.
    expect(treeOf([...rows, row(950, 700, 1500)], 700, [])).toEqual([700, 710]);
  });
  it('never takes Trace or what Trace descends from, even when asked to end one of them', () => {
    const rows = [row(100, 4, 10), row(300, 100, 500), row(500, 300, 1000), row(510, 500, 1010), row(800, 500, 2000)];
    expect(treeOf(rows, 300, [500])).toEqual([]); expect(treeOf(rows, 100, [500])).toEqual([]); expect(treeOf(rows, 500, [500])).toEqual([]);
    expect(treeOf(rows, 800, [500])).toEqual([800]);
  });
  it('gives nothing for a program that has ended, and does not loop on a process listed as its own parent', () => {
    expect(treeOf(trace, 12345, [500])).toEqual([]); expect(treeOf([row(0, 0, 0), row(4, 0, 0), row(800, 4, 2000)], 800, [])).toEqual([800]);
  });
  it('reads the list Windows prints, leaving out lines that are not three numbers', () => {
    expect(parseRows('800 500 2000\r\n\r\nnot a line\r\n810 800 2010\r\n9 x 1\r\n')).toEqual([row(800, 500, 2000), row(810, 800, 2010)]);
  });
});

describe('ending a program and what it started (killWindowsTree)', () => {
  const run = async (rows: ProcessRow[] | null, pid: number, fail: Record<number, string> = {}) => {
    const ended: number[] = [];
    const done = killWindowsTree(pid, { self: 500, list: async () => { if (!rows) throw new Error('no list'); return rows; }, kill: (id) => { if (fail[id]) throw Object.assign(new Error(fail[id]), { code: fail[id] }); ended.push(id); } });
    return { ended, done };
  };
  it('ends the tree and leaves Trace alone when a program has the installer’s old ID', async () => {
    const { ended, done } = await run([...trace, row(700, 500, 2000), row(710, 700, 2010)], 700); await done; expect(ended).toEqual([700, 710]);
  });
  it('ends only the program itself when Windows cannot list its processes', async () => {
    const { ended, done } = await run(null, 700); await done; expect(ended).toEqual([700]);
  });
  it('is fine when the program is already gone, and fails when it could not be ended', async () => {
    const gone = await run(trace, 700); await gone.done; expect(gone.ended).toEqual([]);
    const raced = await run([...trace, row(700, 500, 2000)], 700, { 700: 'ESRCH' }); await raced.done;
    const denied = await run([...trace, row(700, 500, 2000), row(710, 700, 2010)], 700, { 700: 'EPERM' }); await expect(denied.done).rejects.toThrow('Windows process termination failed.'); expect(denied.ended).toEqual([710]);
  });
  it('refuses Trace itself, what Trace descends from, and system IDs', async () => {
    for (const pid of [500, 0, 4, -3]) await expect((await run(trace, pid)).done).rejects.toThrow('Not a process Trace may end.');
    const above = await run([row(300, 4, 500), row(500, 300, 1000)], 300); await expect(above.done).rejects.toThrow('Not a process Trace may end.'); expect(above.ended).toEqual([]);
  });
});

describe.runIf(process.platform === 'win32')('on this Windows computer', () => {
  it('lists this test and its parent, and ends a real program with the program it started', async () => {
    const rows = await listProcesses(); const me = rows.find((item) => item.pid === process.pid);
    expect(me).toBeDefined(); expect(me!.started).toBeGreaterThan(0); expect(rows.some((item) => item.pid === me!.parent)).toBe(true);
    // cmd starts ping and waits for it: two processes, parent and child.
    const child = spawn('cmd.exe', ['/d', '/c', 'ping -n 60 127.0.0.1 > NUL'], { windowsHide: true, stdio: 'ignore' }); const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));
    let tree: number[] = []; for (let n = 0; n < 40 && tree.length < 2; n++) { await new Promise((resolve) => setTimeout(resolve, 250)); tree = treeOf(await listProcesses(), child.pid!, [process.pid]); }
    expect(tree.length).toBeGreaterThanOrEqual(2); expect(tree[0]).toBe(child.pid);
    await killWindowsTree(child.pid!); await exited;
    await new Promise((resolve) => setTimeout(resolve, 500)); const after = await listProcesses();
    for (const pid of tree) expect(after.some((item) => item.pid === pid && tree.includes(item.parent) || item.pid === child.pid), `process ${pid} is gone`).toBe(false);
    expect(after.some((item) => item.pid === process.pid)).toBe(true);
  }, 60_000);
});

describe.runIf(process.platform === 'win32')('the process list', () => {
  it('comes quickly the second time (Trace’s own lister, or the kept PowerShell), and both lists hold this test', async () => {
    const first = await listProcesses(); const started = Date.now(); const second = await listProcesses(); const took = Date.now() - started;
    for (const rows of [first, second]) expect(rows.some((item) => item.pid === process.pid)).toBe(true);
    // A fresh PowerShell takes about half a second at best; the kept one answers from the process it already has.
    expect(took).toBeLessThan(3000);
  }, 60_000);
});
