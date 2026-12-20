import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { macStartService } from './mac-start-service';
import { MAC_OPEN } from './services/remote/mac-start-agent';
// The real `open` is never run: what it would be started with is kept instead (screen-service-server's execFileSync stays real).
const spawned = vi.hoisted(() => [] as { file: string; args: string[]; env: NodeJS.ProcessEnv | undefined }[]);
vi.mock('node:child_process', async (actual) => ({ ...await actual<typeof import('node:child_process')>(), spawn: (file: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => { spawned.push({ file, args, env: options.env }); return { on() { return this; }, unref() {} }; } }));
import { START_FILE } from './services/remote/screen-service-server';
import { CONTROL_NOTE_FILE } from './services/remote/trace-control-note';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); });
const COMPUTER = 'c'.repeat(43);
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); return check(); };
function place(version = '1.64.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-start-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'remote-devices.json'), JSON.stringify([{ id: crypto.randomUUID(), name: 'Laptop', tokenHash: createHash('sha256').update(COMPUTER).digest('hex'), createdAt: new Date().toISOString(), lastSeen: null, kind: 'computer' }]));
  const app = path.join(root, 'Trace.app'); fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  const plist = (v: string) => fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<dict><key>CFBundleShortVersionString</key><string>${v}</string></dict>`); plist(version);
  // A Mac's path, with forward slashes, as bundleOf reads it (Windows takes them too).
  return { root, program: `${app.split(path.sep).join('/')}/Contents/MacOS/Trace`, plist };
}
async function started(options: { answers?: boolean; version?: string } = {}) {
  const { root, program, plist } = place(options.version); let opened = 0; const exits: number[] = [];
  const running = await macStartService({ root, name: 'MacBook', port: 0, program, open: () => { opened++; }, answers: async () => options.answers ?? false }, (code) => exits.push(code), 20);
  cleanup.push(() => running?.stop()); const port = running!.port;
  const ask = () => fetch(`http://127.0.0.1:${port}/api/screen/open-trace`, { method: 'POST', headers: { Authorization: `Bearer ${COMPUTER}` } });
  return { root, plist, ask, exits, opened: () => opened };
}

describe('the Mac start service (plain Node, run by its LaunchAgent)', () => {
  it('starts Trace for a linked computer and notes who asked, for the notice once Trace is up', async () => {
    const service = await started(); expect((await service.ask()).status).toBe(200);
    expect(await until(() => service.opened() === 1)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(service.root, CONTROL_NOTE_FILE), 'utf8'))).toMatchObject({ kind: 'start', from: 'Laptop' });
  });
  it('starts nothing and notes nothing while Trace already answers', async () => {
    const service = await started({ answers: true }); expect((await service.ask()).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50)); expect(service.opened()).toBe(0); expect(fs.existsSync(path.join(service.root, CONTROL_NOTE_FILE))).toBe(false);
  });
  it('stays stopped once turned off (exit 0), and is started again on a new version (exit 1)', async () => {
    const off = await started(); fs.writeFileSync(path.join(off.root, START_FILE), JSON.stringify({ enabled: false }));
    expect(await until(() => off.exits.length > 0)).toBe(true); expect(off.exits).toEqual([0]);
    const updated = await started(); updated.plist('1.65.0');
    expect(await until(() => updated.exits.length > 0)).toBe(true); expect(updated.exits).toEqual([1]);
  });
  it('starts Trace through `open` without ELECTRON_RUN_AS_NODE, which `open` would pass on and Trace would run as plain Node', async () => {
    const { root, program } = place(); const before = process.env.ELECTRON_RUN_AS_NODE; process.env.ELECTRON_RUN_AS_NODE = '1'; process.env.TRACE_TEST_KEPT = 'yes';
    cleanup.push(() => { if (before === undefined) delete process.env.ELECTRON_RUN_AS_NODE; else process.env.ELECTRON_RUN_AS_NODE = before; delete process.env.TRACE_TEST_KEPT; });
    const running = await macStartService({ root, name: 'MacBook', port: 0, program, answers: async () => false }, () => {}, 20); cleanup.push(() => running?.stop());
    expect((await fetch(`http://127.0.0.1:${running!.port}/api/screen/open-trace`, { method: 'POST', headers: { Authorization: `Bearer ${COMPUTER}` } })).status).toBe(200);
    expect(await until(() => spawned.length === 1)).toBe(true);
    expect(spawned[0].file).toBe(MAC_OPEN); expect(spawned[0].args).toContain('--hidden');
    expect(spawned[0].env).toBeDefined(); expect(spawned[0].env).not.toHaveProperty('ELECTRON_RUN_AS_NODE'); expect(spawned[0].env?.TRACE_TEST_KEPT).toBe('yes');
    expect(process.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });
  it('loads no Electron module, so macOS never counts Trace.app as open for it', () => {
    const seen = new Set<string>(); const outside = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return; seen.add(file);
      for (const match of fs.readFileSync(file, 'utf8').matchAll(/^import (?!type )[^;]*?from '([^']+)'/gm)) {
        const spec = match[1]; if (!spec.startsWith('.')) { outside.add(spec); continue; }
        const base = path.resolve(path.dirname(file), spec); walk(fs.existsSync(base + '.ts') ? base + '.ts' : path.join(base, 'index.ts'));
      }
    };
    walk(path.join(__dirname, 'mac-start-service.ts'));
    expect([...outside].filter((spec) => !spec.startsWith('node:'))).toEqual(['zod']);
  });
});
