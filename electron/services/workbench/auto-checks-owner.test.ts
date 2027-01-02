import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TurnSnapshots } from '../repository/turn-snapshots';
import { AutoChecks } from './auto-checks';
import type { DueCheck } from './due-checks';

/** Real Git in each test. */
vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = []; afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const later = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
/** Channels of each CLI: who made a change is told the same way for all. */
const a = { id: 'a', engine: 'claude' }; const b = { id: 'b', engine: 'codex' }; const c = { id: 'c', engine: 'gemini' };

/** Automatic checks with the snapshots main.ts gives them, in a Git folder whose checks fail; each turn ends for both, as in main.ts checkEvent. */
async function shared() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-owner-'))); roots.push(folder);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, stdio: 'pipe' });
  const write = (text: string) => fs.writeFileSync(path.join(folder, 'work.txt'), text);
  git('init', '-q'); fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } })); write('before\n'); git('add', '.'); git('commit', '-q', '-m', 'Baseline');
  const snapshots = new TurnSnapshots({ publish: () => {}, settleMs: 10 }); const to: string[] = []; const saves: DueCheck[][] = []; const channels = [a, b, c];
  const checks = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async (id) => { to.push(id); }, publish: () => {}, save: (due) => { saves.push(due); },
    turnChanged: async (id, where, since, landed) => snapshots.turnChanged(channels.find((channel) => channel.id === id)!, where, since, landed), run: async () => ({ passed: false, output: '' }) });
  for (const channel of channels) await snapshots.started(channel, folder); await checks.started(folder); await later();
  const begin = async (channel: typeof a) => { await snapshots.turnStarting(channel, folder); await later(); };
  const end = async (channel: typeof a) => { const landed = snapshots.turnEnded(channel, folder); checks.turnEnded(channel.id, folder); await landed; await later(); };
  return { snapshots, checks, to, saves, write, begin, end };
}

describe('who is sent a failure, told by real snapshots', () => {
  it('is the one that edited when another only answered after it, here and after a quit', async () => {
    await Promise.all([[a, b], [b, c], [c, a]].map(async ([first, second]) => {
      const { checks, to, saves, write, begin, end } = await shared(); await begin(first); write('edited\n'); await end(first); await begin(second); await end(second);
      await checks.pause(); expect(saves.at(-1)).toMatchObject([{ sessions: [first.id, second.id], owner: first.id }]);
      checks.resume(); await vi.waitFor(() => { expect(to).toEqual([first.id]); }, { timeout: 15_000, interval: 50 });
    }));
  });
  it('is the last when both edited in turn, and as before the last when one edited while the other worked', async () => {
    const turns = await shared(); await turns.begin(a); turns.write('one\n'); await turns.end(a); await turns.begin(b); turns.write('two\n'); await turns.end(b);
    const over = await shared(); await over.begin(a); await over.begin(b); over.write('whose?\n'); await over.end(b); await over.end(a);
    await vi.waitFor(() => { expect(turns.to).toEqual(['b']); expect(over.to).toEqual(['a']); }, { timeout: 15_000, interval: 50 });
  });
});
