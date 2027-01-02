import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { UndoStatus } from '../../../shared/undo';
import { heldInput, snapshotsFor, TurnGate, TurnSnapshots, SNAPSHOT_KEEP } from './turn-snapshots';
/** Many real Git commands in each test: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function fixture(commit = true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-undo-'))); roots.push(root);
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  const write = (name: string, text: string) => { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), text); };
  const read = (name: string) => fs.existsSync(path.join(repo, name)) ? fs.readFileSync(path.join(repo, name), 'utf8') : null;
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  write('.gitignore', 'node_modules/\n*.log\n'); write('keep.txt', 'one\n'); write('src/edit.txt', 'original\n'); write('src/gone.txt', 'still here\n');
  if (commit) { git('add', '.'); git('commit', '-q', '-m', 'Baseline'); }
  const published: UndoStatus[] = []; const snapshots = new TurnSnapshots({ publish: (status) => published.push(status), settleMs: 10 });
  return { root, repo, git, write, read, published, snapshots };
}
const agent = { id: 'ch-1', engine: 'claude' }; const other = { id: 'ch-2', engine: 'codex' };
const refs = (git: (...args: string[]) => string) => git('for-each-ref', '--format=%(refname)', 'refs/trace').split('\n').filter(Boolean);

describe('Undo last turn', () => {
  it('snapshots every agent channel, Gemini too, and never a shell or a Round Table seat', async () => {
    expect(['claude', 'codex', 'gemini'].map((engine) => snapshotsFor({ id: 'x', engine }))).toEqual([true, true, true]);
    expect(snapshotsFor({ id: 'x', engine: 'shell' })).toBe(false); expect(snapshotsFor({ id: 'x', engine: 'codex', seatedAt: 'lead' })).toBe(false);
    const { repo, git, write, snapshots, published } = fixture();
    const gemini = { id: 'gem-1', engine: 'gemini' };
    await snapshots.started(gemini, repo); write('src/edit.txt', 'Gemini changed this\n'); await snapshots.turnEnded(gemini, repo);
    expect(refs(git)).toEqual(['refs/trace/snapshots/gem-1/1', 'refs/trace/snapshots/gem-1/2']);
    expect(published.at(-1)).toEqual({ sessionId: 'gem-1', available: true, canUndo: true, canRedo: false });
    const shell = { id: 'sh-1', engine: 'shell' };
    await snapshots.started(shell, repo); await snapshots.turnEnded(shell, repo);
    expect(refs(git).some((ref) => ref.includes('sh-1'))).toBe(false);
  });

  it('deletes a closed channel\u2019s Undo copies and Redo, leaves another channel\u2019s alone, and drops its waiting end-of-turn snapshot', async () => {
    const { repo, git, write, snapshots } = fixture(); const other = { id: 'ch-2', engine: 'codex' };
    await snapshots.started(agent, repo); write('src/edit.txt', 'first turn\n'); await snapshots.turnEnded(agent, repo);
    await snapshots.started(other, repo); write('keep.txt', 'two\n'); await snapshots.turnEnded(other, repo);
    await snapshots.restore(agent, repo);
    expect(refs(git).filter((ref) => ref.includes('/ch-1')).some((ref) => ref.startsWith('refs/trace/redo/'))).toBe(true);
    // A turn that has just ended waits for its last writes (settleMs): closing the channel now must not snapshot it after all.
    write('src/edit.txt', 'second turn\n'); const ending = snapshots.turnEnded(agent, repo);
    await snapshots.forget(agent.id, repo); await ending; await new Promise((resolve) => setTimeout(resolve, 60));
    expect(refs(git).filter((ref) => ref.includes('/ch-1'))).toEqual([]);
    expect(refs(git).filter((ref) => ref.includes('/ch-2')).length).toBeGreaterThan(0);
    // No folder, a folder that is gone and one that is no repository: nothing to do, and no error.
    await snapshots.forget('ch-9', null); await snapshots.forget('ch-9', path.join(repo, 'missing')); await snapshots.forget('ch-9', os.tmpdir());
    expect(snapshots.running).toBe(false);
  });
  it('takes a snapshot without changing the index, HEAD, branches or stash, and skips one when nothing changed', async () => {
    const { repo, git, write, snapshots } = fixture();
    write('src/edit.txt', 'staged\n'); git('add', 'src/edit.txt'); write('src/edit.txt', 'staged then edited\n'); git('stash', 'list');
    const before = { head: git('rev-parse', 'HEAD'), branches: git('branch', '--list'), staged: git('diff', '--cached', '--name-only'), status: git('status', '--porcelain'), stash: git('stash', 'list'), index: fs.readFileSync(path.join(repo, '.git', 'index')) };
    await snapshots.started(agent, repo); await snapshots.turnEnded(agent, repo);
    expect(refs(git)).toEqual(['refs/trace/snapshots/ch-1/1']);
    expect({ head: git('rev-parse', 'HEAD'), branches: git('branch', '--list'), staged: git('diff', '--cached', '--name-only'), status: git('status', '--porcelain'), stash: git('stash', 'list'), index: fs.readFileSync(path.join(repo, '.git', 'index')) }).toEqual(before);
    // The snapshot holds the file as it is on disk, not as staged.
    expect(git('show', 'refs/trace/snapshots/ch-1/1:src/edit.txt')).toBe('staged then edited\n');
  });

  it('sees an edit of the same size made in the second Git wrote its index, however much later it looks', async () => {
    const { repo, git, write, read, snapshots } = fixture(); const file = path.join(repo, 'keep.txt'); const second = () => Math.floor(fs.statSync(file).mtimeMs / 1000);
    // Git tells such an edit from the index file's own time, so the copy a snapshot reads with has to keep it. Early in a second, so both writes fit in it.
    for (let tries = 0, staged = -1; staged !== second(); tries++) {
      expect(tries).toBeLessThan(10); await new Promise((resolve) => setTimeout(resolve, 1010 - Date.now() % 1000));
      write('keep.txt', 'six\n'); git('add', 'keep.txt'); staged = second(); write('keep.txt', 'two\n');
    }
    await new Promise((resolve) => setTimeout(resolve, 1010 - Date.now() % 1000));
    await snapshots.started(agent, repo); expect(git('show', 'refs/trace/snapshots/ch-1/1:keep.txt')).toBe('two\n');
    // So Undo puts back what was there before the turn, not what Git had staged.
    write('keep.txt', 'agent edit\n'); await snapshots.turnEnded(agent, repo); await snapshots.restore(agent, repo); expect(read('keep.txt')).toBe('two\n');
  });

  it('puts back modified and deleted files, removes added ones, leaves ignored files, and Redo takes it back', async () => {
    const { repo, write, read, snapshots, published } = fixture();
    write('node_modules/lib/index.js', 'ignored\n'); write('debug.log', 'ignored log\n');
    await snapshots.started(agent, repo);
    write('src/edit.txt', 'agent edit\n'); fs.rmSync(path.join(repo, 'src', 'gone.txt')); write('src/new/added.txt', 'new file\n'); write('node_modules/lib/index.js', 'changed while ignored\n');
    await snapshots.turnEnded(agent, repo);
    expect(await snapshots.preview(agent, repo)).toMatchObject({ files: 3 });
    expect(await snapshots.restore(agent, repo)).toMatchObject({ files: 3, status: { canUndo: false, canRedo: true } });
    expect([read('src/edit.txt'), read('src/gone.txt'), read('src/new/added.txt'), fs.existsSync(path.join(repo, 'src', 'new'))]).toEqual(['original\n', 'still here\n', null, false]);
    expect([read('node_modules/lib/index.js'), read('debug.log')]).toEqual(['changed while ignored\n', 'ignored log\n']);
    // The turn ending after the undo (nothing changed since) keeps Redo.
    await snapshots.turnEnded(agent, repo); expect(published.at(-1)).toMatchObject({ canRedo: true });
    expect(await snapshots.preview(agent, repo, true)).toMatchObject({ files: 3 });
    expect(await snapshots.restore(agent, repo, true)).toMatchObject({ files: 3, status: { canUndo: true, canRedo: false } });
    expect([read('src/edit.txt'), read('src/gone.txt'), read('src/new/added.txt')]).toEqual(['agent edit\n', null, 'new file\n']);
    await expect(snapshots.restore(agent, repo, true)).rejects.toMatchObject({ code: 'REDO_NOTHING' });
  });

  it('asked as a turn ends, answers once that turn is snapshotted, and is not held up by one let go', async () => {
    const { repo, write, snapshots } = fixture();
    await snapshots.started(agent, repo); write('keep.txt', 'turn 1\n'); const ending = snapshots.turnEnded(agent, repo);
    // A phone's Channel sheet asks once: told "nothing to undo" here, it would show none until opened again.
    expect(await snapshots.status(agent, repo)).toMatchObject({ canUndo: true }); await ending;
    // The next turn starts before that snapshot is due: it is let go, and the status is still answered.
    const cut = snapshots.turnEnded(agent, repo); const asked = snapshots.status(agent, repo); await snapshots.started(agent, repo);
    await Promise.all([cut, asked]); expect(await asked).toMatchObject({ available: true, canUndo: true });
  });

  it('undoes turn by turn, and files changed after an undo end its Redo', async () => {
    const { repo, write, read, snapshots } = fixture();
    await snapshots.started(agent, repo);
    write('keep.txt', 'turn 1\n'); await snapshots.turnEnded(agent, repo);
    write('keep.txt', 'turn 2\n'); await snapshots.turnEnded(agent, repo);
    await snapshots.restore(agent, repo); expect(read('keep.txt')).toBe('turn 1\n');
    await snapshots.restore(agent, repo); expect(read('keep.txt')).toBe('one\n');
    await expect(snapshots.restore(agent, repo)).rejects.toMatchObject({ code: 'UNDO_NOTHING' });
    write('keep.txt', 'turn 3\n'); expect((await snapshots.turnEnded(agent, repo), await snapshots.status(agent, repo))).toMatchObject({ canUndo: true, canRedo: false });
  });

  it('refuses a Redo that would overwrite or delete files changed after the undo, and finishes one stopped halfway', async () => {
    const { repo, git, write, read, snapshots } = fixture();
    await snapshots.started(agent, repo); write('src/edit.txt', 'agent edit\n'); write('src/added.txt', 'agent file\n'); await snapshots.turnEnded(agent, repo);
    await snapshots.restore(agent, repo); expect(read('src/edit.txt')).toBe('original\n');
    // The person edits a file the turn changed, and adds a file where the turn had one: no snapshot has run since.
    write('src/edit.txt', 'person edit\n'); write('src/added.txt', 'person file\n');
    await expect(snapshots.preview(agent, repo, true)).rejects.toMatchObject({ code: 'REDO_CHANGED' });
    await expect(snapshots.restore(agent, repo, true)).rejects.toMatchObject({ code: 'REDO_CHANGED' });
    expect([read('src/edit.txt'), read('src/added.txt')]).toEqual(['person edit\n', 'person file\n']);
    // A file the turn never touched counts too: Redo would write it back as it was.
    write('src/edit.txt', 'original\n'); fs.rmSync(path.join(repo, 'src', 'added.txt')); write('keep.txt', 'person\n');
    await expect(snapshots.restore(agent, repo, true)).rejects.toMatchObject({ code: 'REDO_CHANGED' }); expect(read('keep.txt')).toBe('person\n');
    // Files already as Redo has them (an undo that stopped halfway): Redo finishes the rest.
    write('keep.txt', 'one\n'); write('src/added.txt', 'agent file\n');
    expect(await snapshots.restore(agent, repo, true)).toMatchObject({ files: 1 });
    expect([read('src/edit.txt'), read('src/added.txt')]).toEqual(['agent edit\n', 'agent file\n']);
    expect(refs(git).filter((ref) => ref.includes('redo'))).toEqual([]);
  });

  it('goes on with an Undo when only a file it does not touch is saved after it read the files, and Redo keeps that save', async () => {
    const { repo, write, read, snapshots } = fixture();
    await snapshots.started(agent, repo); write('src/edit.txt', 'agent edit\n'); await snapshots.turnEnded(agent, repo);
    // Another channel's agent saves an unrelated file once Undo has read the files.
    const real = fs.promises.lstat; let saved = false;
    const lstat = vi.spyOn(fs.promises, 'lstat').mockImplementation(async (...args: Parameters<typeof real>) => {
      if (!saved && String(args[0]).replace(/\\/g, '/').endsWith('src/edit.txt')) { saved = true; write('keep.txt', 'other channel\n'); }
      return real(...args);
    });
    try { expect(await snapshots.restore(agent, repo)).toMatchObject({ files: 1 }); } finally { lstat.mockRestore(); }
    expect(saved).toBe(true); expect([read('src/edit.txt'), read('keep.txt')]).toEqual(['original\n', 'other channel\n']);
    await snapshots.restore(agent, repo, true); expect([read('src/edit.txt'), read('keep.txt')]).toEqual(['agent edit\n', 'other channel\n']);
  });

  it('refuses an Undo when a folder is made meanwhile where it would put back a file, and keeps what is in it', async () => {
    const { repo, read, snapshots } = fixture();
    await snapshots.started(agent, repo); fs.rmSync(path.join(repo, 'src', 'gone.txt')); await snapshots.turnEnded(agent, repo);
    // Another channel's agent makes a folder of that name once Undo has read and checked the files.
    const real = fs.promises.lstat; let saved = false;
    const lstat = vi.spyOn(fs.promises, 'lstat').mockImplementation(async (...args: Parameters<typeof real>) => {
      try { return await real(...args); }
      finally { if (!saved && String(args[0]).replace(/\\/g, '/').endsWith('src/gone.txt')) { saved = true; fs.mkdirSync(path.join(repo, 'src', 'gone.txt')); fs.writeFileSync(path.join(repo, 'src', 'gone.txt', 'new.txt'), 'other channel\n'); } }
    });
    try { await expect(snapshots.restore(agent, repo)).rejects.toMatchObject({ code: 'UNDO_CHANGED' }); } finally { lstat.mockRestore(); }
    expect(saved).toBe(true); expect(read('src/gone.txt/new.txt')).toBe('other channel\n');
  });
  it('refuses an Undo or Redo when a file is saved after it read the files, and keeps that file', async () => {
    const { repo, git, write, read, snapshots } = fixture();
    await snapshots.started(agent, repo); write('src/edit.txt', 'agent edit\n'); await snapshots.turnEnded(agent, repo);
    // Another channel's agent saves the file once Undo has read the files and is checking what it would write.
    const real = fs.promises.lstat; let saved = false;
    const lstat = vi.spyOn(fs.promises, 'lstat').mockImplementation(async (...args: Parameters<typeof real>) => {
      if (!saved && String(args[0]).replace(/\\/g, '/').endsWith('src/edit.txt')) { saved = true; write('src/edit.txt', 'other channel\n'); }
      return real(...args);
    });
    try { await expect(snapshots.restore(agent, repo)).rejects.toMatchObject({ code: 'UNDO_CHANGED' }); } finally { lstat.mockRestore(); }
    expect(saved).toBe(true); expect(read('src/edit.txt')).toBe('other channel\n'); expect(refs(git).filter((ref) => ref.includes('redo'))).toEqual([]);
    // Tried again, it puts back the last snapshot (that save came after it), and Redo brings the other channel's version back.
    await snapshots.restore(agent, repo); expect(read('src/edit.txt')).toBe('agent edit\n');
    await snapshots.restore(agent, repo, true); expect(read('src/edit.txt')).toBe('other channel\n');
  });

  it('does only what its question showed: an edit, a new file or another folder since the preview refuse it, and no file changes', async () => {
    const { repo, git, write, read, snapshots } = fixture(); const other = fixture();
    await snapshots.started(agent, repo); write('src/edit.txt', 'agent edit\n'); await snapshots.turnEnded(agent, repo);
    const noRedo = () => expect(refs(git).filter((ref) => ref.includes('redo'))).toEqual([]);
    // Another file edited while the question is open: planned afresh, Undo would put back that edit and leave the turn's.
    let shown = await snapshots.preview(agent, repo); expect(shown).toMatchObject({ files: 1, between: false });
    write('keep.txt', 'person\n');
    await expect(snapshots.restore(agent, repo, false, shown.token)).rejects.toMatchObject({ code: 'UNDO_STALE' });
    expect([read('src/edit.txt'), read('keep.txt')]).toEqual(['agent edit\n', 'person\n']); noRedo();
    expect(await snapshots.preview(agent, repo)).toMatchObject({ files: 1, between: true });
    // A new file while the question is open.
    write('keep.txt', 'one\n'); shown = await snapshots.preview(agent, repo); write('src/third.txt', 'new\n');
    await expect(snapshots.restore(agent, repo, false, shown.token)).rejects.toMatchObject({ code: 'UNDO_STALE' });
    expect([read('src/edit.txt'), read('src/third.txt')]).toEqual(['agent edit\n', 'new\n']); noRedo();
    // The channel's folder moved to another repository while the question is open.
    fs.rmSync(path.join(repo, 'src', 'third.txt')); shown = await snapshots.preview(agent, repo);
    await snapshots.started(agent, other.repo); other.write('src/edit.txt', 'other edit\n'); await snapshots.turnEnded(agent, other.repo);
    await expect(snapshots.restore(agent, other.repo, false, shown.token)).rejects.toMatchObject({ code: 'UNDO_STALE' }); expect(other.read('src/edit.txt')).toBe('other edit\n');
    // An Undo's question does not confirm a Redo; the question as shown goes through, and so does its Redo.
    expect(await snapshots.restore(agent, repo, false, shown.token)).toMatchObject({ files: 1 }); expect(read('src/edit.txt')).toBe('original\n');
    await expect(snapshots.restore(agent, repo, true, shown.token)).rejects.toMatchObject({ code: 'UNDO_STALE' }); expect(read('src/edit.txt')).toBe('original\n');
    const redo = await snapshots.preview(agent, repo, true);
    expect(await snapshots.restore(agent, repo, true, redo.token)).toMatchObject({ files: 1 }); expect(read('src/edit.txt')).toBe('agent edit\n');
  });

  it('never deletes ignored files where a file and a folder swap places', async () => {
    const { repo, git, write, read, snapshots } = fixture();
    write('out', 'a file\n'); write('dist/a.txt', 'a\n');
    await snapshots.started(agent, repo);
    // The turn makes the file `out` a folder (ignored files land in it) and the folder `dist` a file with an ignored file beside it.
    fs.rmSync(path.join(repo, 'out')); write('out/kept.txt', 'tracked\n'); write('out/run.log', 'ignored\n');
    fs.rmSync(path.join(repo, 'dist'), { recursive: true }); write('dist', 'now a file\n');
    await snapshots.turnEnded(agent, repo);
    await expect(snapshots.preview(agent, repo)).rejects.toMatchObject({ code: 'UNDO_IGNORED_IN_WAY', message: expect.stringContaining('out') });
    await expect(snapshots.restore(agent, repo)).rejects.toMatchObject({ code: 'UNDO_IGNORED_IN_WAY' });
    expect([read('out/run.log'), read('out/kept.txt'), read('dist')]).toEqual(['ignored\n', 'tracked\n', 'now a file\n']);
    // The refused Undo leaves no Redo, which would have nothing to take back.
    expect(refs(git).filter((ref) => ref.includes('redo'))).toEqual([]); expect(await snapshots.status(agent, repo)).toMatchObject({ canRedo: false });
    // With the ignored file moved away, Undo puts both back.
    fs.rmSync(path.join(repo, 'out', 'run.log'));
    await snapshots.restore(agent, repo); expect([read('out'), read('dist/a.txt')]).toEqual(['a file\n', 'a\n']);
    // Redo the other way: an ignored file where the folder `dist` would go back is a file in the way too.
    write('dist/b.log', 'ignored\n');
    await expect(snapshots.restore(agent, repo, true)).rejects.toMatchObject({ code: 'UNDO_IGNORED_IN_WAY', message: expect.stringContaining('dist') });
    expect(read('dist/b.log')).toBe('ignored\n');
  });

  it('goes back to just before the last turn: edits made between turns stay', async () => {
    const { repo, git, write, read, snapshots } = fixture();
    await snapshots.started(agent, repo); write('keep.txt', 'turn 1\n'); await snapshots.turnEnded(agent, repo);
    // The person edits a file, then sends the next message; the turn changes another file.
    write('src/gone.txt', 'person edit\n'); await snapshots.turnStarting(agent, repo);
    write('src/edit.txt', 'turn 2\n'); await snapshots.turnEnded(agent, repo);
    expect(await snapshots.preview(agent, repo)).toEqual(expect.objectContaining({ files: 1, between: false }));
    await snapshots.restore(agent, repo);
    expect([read('src/edit.txt'), read('src/gone.txt'), read('keep.txt')]).toEqual(['original\n', 'person edit\n', 'turn 1\n']);
    // Nothing changed between a turn's end and the next start: no new snapshot, and that one counts as before the turn.
    const count = refs(git).length; await snapshots.turnStarting(agent, repo); expect(refs(git)).toHaveLength(count);
    write('keep.txt', 'turn 3\n'); await snapshots.turnEnded(agent, repo);
    expect(await snapshots.preview(agent, repo)).toEqual(expect.objectContaining({ files: 1, between: false }));
  });

  it('says when Undo would put back edits made after the last turn rather than the turn', async () => {
    const { repo, write, read, snapshots } = fixture();
    await snapshots.started(agent, repo); write('keep.txt', 'turn 1\n'); await snapshots.turnEnded(agent, repo);
    write('src/gone.txt', 'person edit\n');
    expect(await snapshots.preview(agent, repo)).toEqual(expect.objectContaining({ files: 1, between: true }));
    // A turn that changed nothing after the person's edit: Undo would still only put back that edit.
    await snapshots.turnStarting(agent, repo); await snapshots.turnEnded(agent, repo);
    expect(await snapshots.preview(agent, repo)).toEqual(expect.objectContaining({ files: 1, between: true }));
    await snapshots.restore(agent, repo); expect([read('src/gone.txt'), read('keep.txt')]).toEqual(['still here\n', 'turn 1\n']);
  });

  it('starts a turn only when the channel is not mid-turn or asking for an approval, and replaces a pending end snapshot', async () => {
    const { repo, git, write, snapshots } = fixture();
    await snapshots.started(agent, repo); await snapshots.turnStarting(agent, repo);
    write('keep.txt', 'mid-turn\n'); await snapshots.turnStarting(agent, repo); expect(refs(git)).toHaveLength(1);
    const ended = snapshots.turnEnded(agent, repo); snapshots.activity({ type: 'attention', sessionId: agent.id });
    await snapshots.turnStarting(agent, repo); expect(refs(git)).toHaveLength(1);
    snapshots.activity({ type: 'answered', sessionId: agent.id }); await snapshots.turnStarting(agent, repo); await ended;
    expect(refs(git)).toEqual(['refs/trace/snapshots/ch-1/1', 'refs/trace/snapshots/ch-1/2']);
    expect(git('log', '-1', '--format=%s', 'refs/trace/snapshots/ch-1/2').trim()).toBe('Trace snapshot before a turn');
  });

  it('takes no turn-start snapshot while the run says it is mid-turn, though no Enter through Trace started that turn', async () => {
    const { repo, git, write } = fixture(); let mid = true;
    const snapshots = new TurnSnapshots({ publish: () => {}, settleMs: 10, midTurn: () => mid });
    // A first request given as launch arguments: the turn is under way, and the person presses Enter in it.
    await snapshots.started(agent, repo); write('keep.txt', 'first half of the turn\n');
    expect(snapshots.turnStarting(agent, repo)).toBeNull(); expect(refs(git)).toHaveLength(1);
    mid = false; await snapshots.turnStarting(agent, repo); expect(refs(git)).toHaveLength(2);
  });
  it('an Enter that starts no turn (an empty line, /clear) does not hold back the next turn\'s snapshot', async () => {
    const { repo, git, write } = fixture(); let mid = false; const wait = () => new Promise((resolve) => setTimeout(resolve, 80));
    const snapshots = new TurnSnapshots({ publish: () => {}, settleMs: 10, openCheckMs: 20, midTurn: () => mid });
    await snapshots.started(agent, repo);
    // While the CLI says a turn is under way, the channel stays open.
    const first = snapshots.turnStarting(agent, repo); mid = true; await first; await wait(); mid = false; expect(snapshots.turnStarting(agent, repo)).toBeNull();
    // Quiet, and no turn under way: the next Enter takes its snapshot.
    await wait(); write('keep.txt', 'person edit\n'); await snapshots.turnStarting(agent, repo); expect(refs(git)).toHaveLength(2);
  });
  it('puts back files changed by a turn whose end has not settled yet', async () => {
    const { repo, write, read, snapshots } = fixture();
    await snapshots.started(agent, repo); write('keep.txt', 'mid-turn\n');
    expect(await snapshots.restore(agent, repo)).toMatchObject({ files: 1 }); expect(read('keep.txt')).toBe('one\n');
  });

  it('keeps the newest snapshots only', async () => {
    const { repo, git, write } = fixture(); const snapshots = new TurnSnapshots({ publish: () => {}, settleMs: 10, keep: 5 });
    await snapshots.started(agent, repo);
    for (let turn = 1; turn <= 7; turn++) { write('keep.txt', `turn ${turn}\n`); await snapshots.started(agent, repo); }
    const kept = refs(git); expect(kept).toHaveLength(5); expect(kept).not.toContain('refs/trace/snapshots/ch-1/1');
    // 40 by default: a turn adds one snapshot unless the files changed between turns, so that is about 20 turns or more.
    expect(SNAPSHOT_KEEP).toBe(40);
  }, 60_000);
  it('adds one snapshot per turn when nothing changes between turns', async () => {
    const { repo, git, write, snapshots } = fixture();
    await snapshots.started(agent, repo);
    for (let turn = 1; turn <= 3; turn++) { await snapshots.turnStarting(agent, repo); write('keep.txt', `turn ${turn}\n`); await snapshots.turnEnded(agent, repo); }
    expect(refs(git)).toHaveLength(4);
  });
  it('gives the agent a turn\'s message or Enter only after its snapshot, and keeps later keys in order', async () => {
    const { repo, git, write, read, snapshots } = fixture(); await snapshots.started(agent, repo); write('keep.txt', 'turn 1\n'); await snapshots.turnEnded(agent, repo);
    const order: string[] = []; const problems: string[] = [];
    const gate = new TurnGate({ snapshot: () => { const job = snapshots.turnStarting(agent, repo); if (job) order.push('snapshot asked'); return job && job.then(() => { order.push('snapshot taken'); }); }, notStarted: (id) => snapshots.turnNotStarted(id), problem: (kind) => problems.push(kind) });
    // The person edits a file, then presses Enter; the agent writes at once when it gets it.
    write('src/gone.txt', 'person edit\n');
    const typed = gate.deliver(agent.id, true, () => { order.push('enter'); write('src/edit.txt', 'agent at once\n'); });
    // A key typed meanwhile waits behind the Enter; with nothing held, keys go at once (not a promise).
    const after = gate.deliver(agent.id, false, () => { order.push('key'); });
    expect(order).toEqual(['snapshot asked']); await typed; await after;
    expect(order).toEqual(['snapshot asked', 'snapshot taken', 'enter', 'key']); expect(gate.deliver(agent.id, false, () => 'now')).toBe('now');
    expect(git('show', 'refs/trace/snapshots/ch-1/3:src/edit.txt')).toBe('original\n'); expect(git('show', 'refs/trace/snapshots/ch-1/3:src/gone.txt')).toBe('person edit\n');
    await snapshots.turnEnded(agent, repo); await snapshots.restore(agent, repo);
    expect([read('src/edit.txt'), read('src/gone.txt')]).toEqual(['original\n', 'person edit\n']); expect(problems).toEqual([]);
    // Mid-turn, Enter (an approval, a queued message) goes at once: no snapshot is due.
    await gate.deliver(agent.id, true, () => {}); expect(gate.deliver(agent.id, true, () => 'mid-turn')).toBe('mid-turn');
  });
  it('sends anyway when the snapshot fails or is slow, and a refused message does not start the turn', async () => {
    const problems: string[] = []; let started = 0; const stopped: string[] = [];
    const gate = new TurnGate({ snapshot: (id) => id === 'slow' ? new Promise(() => {}) : id === 'fails' ? Promise.reject(new Error('git')) : (started++, Promise.resolve()), notStarted: (id) => stopped.push(id), problem: (kind) => problems.push(kind), waitMs: 50 });
    expect(await gate.deliver('slow', true, () => 'sent')).toBe('sent'); expect(await gate.deliver('fails', true, () => 'sent')).toBe('sent'); expect(problems).toEqual(['slow', 'failed']);
    await expect(gate.deliver('ok', true, () => { throw new Error('empty message'); })).rejects.toThrow('empty message'); expect([started, stopped]).toEqual([1, ['ok']]);
  });
  it('passes on the failure of keys held for a snapshot, noted once, and nothing for keys that went at once', async () => {
    let failures = 0; const failed = () => { failures++; }; const stopped: string[] = [];
    const gate = new TurnGate({ snapshot: (id) => id === 'idle' ? Promise.resolve() : null, notStarted: (id) => stopped.push(id), problem: () => {} });
    // The run ended while Enter waited for the snapshot (writeSession and the phone's input): the sender hears so.
    const stale = heldInput(gate.deliver('idle', true, () => { throw Object.assign(new Error('This channel has stopped.'), { code: 'STALE_SESSION' }); }), failed);
    await expect(stale).rejects.toMatchObject({ code: 'STALE_SESSION' }); expect([failures, stopped]).toEqual([1, ['idle']]);
    expect(await heldInput(gate.deliver('idle', true, () => {}), failed)).toBeUndefined(); expect(failures).toBe(1);
    // Not held: sent at once, so a failure is thrown to the caller there and then, not through heldInput.
    expect(heldInput(gate.deliver('busy', false, () => {}), failed)).toBeUndefined();
    expect(() => gate.deliver('busy', true, () => { throw new Error('stopped'); })).toThrow('stopped'); expect(failures).toBe(1);
  });

  it('works in a repository with no commits yet', async () => {
    const { repo, git, write, read, snapshots } = fixture(false);
    await snapshots.started(agent, repo); write('keep.txt', 'agent\n'); write('fresh.txt', 'new\n'); await snapshots.turnEnded(agent, repo);
    expect(git('cat-file', '-p', 'refs/trace/snapshots/ch-1/1')).not.toMatch(/^parent /m);
    await snapshots.restore(agent, repo);
    expect([read('keep.txt'), read('fresh.txt')]).toEqual(['one\n', null]);
    expect(() => git('rev-parse', '-q', '--verify', 'HEAD')).toThrow();
  });

  it('refuses a folder that is not a Git repository', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-undo-plain-'))); roots.push(root);
    const published: UndoStatus[] = []; const snapshots = new TurnSnapshots({ publish: (status) => published.push(status), settleMs: 10 });
    await snapshots.started(agent, root);
    expect(published).toEqual([expect.objectContaining({ available: false, reason: expect.stringContaining('not one') })]);
    await expect(snapshots.restore(agent, root)).rejects.toMatchObject({ code: 'UNDO_NOT_GIT' });
  });

  it('never runs a filter, hook or fsmonitor that the repository’s config names, and restores bytes exactly', async () => {
    const { root, repo, git, write, snapshots } = fixture(); const marker = path.join(root, 'ran').replace(/\\/g, '/');
    git('config', 'core.fsmonitor', `echo fsmonitor >> "${marker}"; false`);
    git('config', 'filter.evil.clean', `echo clean >> "${marker}"; cat`); git('config', 'filter.evil.smudge', `echo smudge >> "${marker}"; cat`); git('config', 'filter.evil.required', 'true');
    fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true }); for (const hook of ['reference-transaction', 'post-index-change', 'pre-commit']) fs.writeFileSync(path.join(repo, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> "${marker}"\n`, { mode: 0o755 });
    write('.gitattributes', '*.txt filter=evil text eol=crlf\n'); write('src/edit.txt', 'lf only\nline two\n');
    await snapshots.started(agent, repo); write('src/edit.txt', 'agent\n'); await snapshots.turnEnded(agent, repo);
    await snapshots.restore(agent, repo); await snapshots.restore(agent, repo, true); await snapshots.restore(agent, repo);
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readFileSync(path.join(repo, 'src', 'edit.txt'), 'utf8')).toBe('lf only\nline two\n');
  });

  it('tells the automatic checks whether a channel\'s last turn changed the files, and not when another channel worked meanwhile', async () => {
    const { repo, write, snapshots } = fixture(); const other = { id: 'ch-2', engine: 'codex' }; const later = () => new Promise((resolve) => setTimeout(resolve, 5));
    await snapshots.started(agent, repo); expect(await snapshots.turnChanged(agent, repo)).toBeNull();
    await snapshots.turnStarting(agent, repo); write('src/edit.txt', 'agent edit\n'); await snapshots.turnEnded(agent, repo);
    expect(await snapshots.turnChanged(agent, repo)).toBe(true);
    await snapshots.turnStarting(agent, repo); await snapshots.turnEnded(agent, repo); expect(await snapshots.turnChanged(agent, repo)).toBe(false);
    // A turn that started with no snapshot (it ended twice with no start between): its start is not known.
    write('keep.txt', 'unseen start\n'); await snapshots.turnEnded(agent, repo); expect(await snapshots.turnChanged(agent, repo)).toBeNull();
    // Another channel's turn during this one: snapshots hold the whole folder, so its changes would look like this one's.
    await later(); await snapshots.turnStarting(agent, repo); await later(); await snapshots.started(other, repo); await snapshots.turnStarting(other, repo);
    write('src/edit.txt', 'other edit\n'); await snapshots.turnEnded(other, repo); await snapshots.turnEnded(agent, repo);
    expect(await snapshots.turnChanged(agent, repo)).toBeNull(); expect(await snapshots.turnChanged(other, repo)).toBeNull();
    // Another channel at work now: the same.
    await later(); await snapshots.turnStarting(agent, repo); write('keep.txt', 'agent again\n'); await snapshots.turnEnded(agent, repo);
    snapshots.activity({ type: 'attention', sessionId: other.id }); expect(await snapshots.turnChanged(agent, repo)).toBeNull();
    // Idle again, and nothing of it since this turn began: this turn is told apart.
    snapshots.activity({ type: 'answered', sessionId: other.id }); expect(await snapshots.turnChanged(agent, repo)).toBe(true);
    expect(await snapshots.turnChanged({ id: 'sh-1', engine: 'shell' }, repo)).toBeNull();
    // A start snapshot that read the files after TurnGate let the message go: the turn's first writes may be in it.
    const real = Date.now; let shift = 0; const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
    try { const starting = snapshots.turnStarting(agent, repo); shift = 4000; await starting; } finally { clock.mockRestore(); }
    write('keep.txt', 'slow start\n'); await snapshots.turnEnded(agent, repo); expect(await snapshots.turnChanged(agent, repo)).toBeNull();
  });

  it('tells the automatic checks about every turn that ended since their last run, not only the last', async () => {
    const { repo, write, snapshots } = fixture(); await snapshots.started(agent, repo); const since = Date.now();
    // A turn that edits, then before the checks run a quick answer that edits nothing: still this channel's change.
    await snapshots.turnStarting(agent, repo); write('src/edit.txt', 'agent edit\n'); await snapshots.turnEnded(agent, repo);
    await snapshots.turnStarting(agent, repo); await snapshots.turnEnded(agent, repo);
    expect(await snapshots.turnChanged(agent, repo)).toBe(false); expect(await snapshots.turnChanged(agent, repo, since)).toBe(true);
    // Only turns that ended since then count; none did: it cannot be told.
    const later = Date.now() + 1; expect(await snapshots.turnChanged(agent, repo, later)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 5)); await snapshots.turnStarting(agent, repo); await snapshots.turnEnded(agent, repo);
    expect(await snapshots.turnChanged(agent, repo, later)).toBe(false);
  });

  it('as Trace quits, waits for the end of a turn still being snapshotted', async () => {
    const { repo, write, snapshots } = fixture(); await snapshots.started(agent, repo); await snapshots.turnStarting(agent, repo); write('src/edit.txt', 'agent edit\n'); const ending = snapshots.turnEnded(agent, repo);
    expect(await snapshots.turnChanged(agent, repo, 0)).toBeNull(); const asked = snapshots.turnChanged(agent, repo, 0, true);
    // Its channel is stopped meanwhile, which changes nothing.
    snapshots.activity({ type: 'exit', sessionId: agent.id }); expect(await asked).toBe(true); await ending;
  });
  it('as Trace quits, still counts a channel as at work that is stopped before the answer', async () => {
    for (const work of [(snapshots: TurnSnapshots, repo: string) => snapshots.turnStarting(other, repo), async (snapshots: TurnSnapshots) => { snapshots.activity({ type: 'attention', sessionId: other.id }); }]) {
      const { repo, write, snapshots } = fixture(); const later = () => new Promise((resolve) => setTimeout(resolve, 5));
      await snapshots.started(other, repo); await work(snapshots, repo); await later(); await snapshots.started(agent, repo); await snapshots.turnStarting(agent, repo); write('src/edit.txt', 'whose?\n'); await snapshots.turnEnded(agent, repo);
      const asked = snapshots.turnChanged(agent, repo, 0, true); snapshots.activity({ type: 'exit', sessionId: other.id }); expect(await asked).toBeNull();
    }
  });
  describe('whose change it was, where channels share a repository', () => {
    const later = () => new Promise((resolve) => setTimeout(resolve, 5));
    /** Two channels that have started; `turn` is a whole turn, with an edit or only an answer. */
    async function shared() {
      const made = fixture(); const { repo, write, snapshots } = made; await snapshots.started(agent, repo); await snapshots.started(other, repo); await later();
      const turn = async (channel: typeof agent, text?: string) => { await snapshots.turnStarting(channel, repo); await later(); if (text) write('src/edit.txt', text); await snapshots.turnEnded(channel, repo); await later(); };
      const both = async () => [await snapshots.turnChanged(agent, repo, 0), await snapshots.turnChanged(other, repo, 0)];
      return { ...made, turn, both };
    }
    it('tells turns that followed each other apart, whichever came first, and also while the next is under way', async () => {
      const { repo, write, snapshots, turn, both } = await shared(); await turn(agent, 'agent edit\n'); await turn(other); expect(await both()).toEqual([true, false]); expect(await snapshots.turnChanged(agent, repo, 0, true)).toBe(true);
      await turn(other, 'other edit\n'); await turn(agent); expect(await both()).toEqual([true, true]);
      await snapshots.turnStarting(other, repo); write('keep.txt', 'at work\n'); expect(await snapshots.turnChanged(agent, repo, 0)).toBe(true); expect(await snapshots.turnChanged(agent, repo, 0, true)).toBe(true);
    });
    it('cannot tell when the other’s turn began in this one, or this one in the other’s, or before this one’s end was snapshotted', async () => {
      const inside = await shared(); await inside.snapshots.turnStarting(agent, inside.repo); await later(); await inside.turn(other); await inside.snapshots.turnEnded(agent, inside.repo); expect(await inside.both()).toEqual([null, null]);
      const gap = await shared(); await gap.snapshots.turnStarting(agent, gap.repo); gap.write('src/edit.txt', 'agent edit\n'); await later();
      // The end is reported; the other's message goes before its snapshot is taken (settleMs).
      const ending = gap.snapshots.turnEnded(agent, gap.repo); await gap.snapshots.turnStarting(other, gap.repo); await ending; await later(); await gap.snapshots.turnEnded(other, gap.repo); expect(await gap.both()).toEqual([null, null]);
    });
    it('cannot tell when one of its turns overlapped and another did not', async () => {
      const { repo, snapshots, turn, both } = await shared(); await turn(agent, 'agent edit\n'); await snapshots.turnStarting(agent, repo); await later(); await snapshots.turnStarting(other, repo); await snapshots.turnEnded(other, repo); await snapshots.turnEnded(agent, repo); expect((await both())[0]).toBeNull();
    });
    it('still counts a turn cut off in the middle, by a stopped channel, a failed reply or a closed channel', async () => {
      for (const cut of [(snapshots: TurnSnapshots) => snapshots.activity({ type: 'exit', sessionId: other.id }), (snapshots: TurnSnapshots) => snapshots.chatActivity(other.id, 'done'), (snapshots: TurnSnapshots, repo: string) => snapshots.forget(other.id, repo)]) {
        const { repo, snapshots, turn } = await shared(); await snapshots.turnStarting(other, repo); await later(); const mine = snapshots.turnStarting(agent, repo); await mine; await later(); await cut(snapshots, repo); await later(); await snapshots.turnEnded(agent, repo);
        expect(await snapshots.turnChanged(agent, repo, 0)).toBeNull(); const since = Date.now(); await later(); await turn(agent, 'alone\n'); expect(await snapshots.turnChanged(agent, repo, since)).toBe(true);
      }
    });
    it('counts a turn whose start was not seen from the last thing known of its channel', async () => {
      const { snapshots, repo, turn } = await shared(); await turn(agent, 'agent edit\n'); await snapshots.turnEnded(other, repo); expect(await snapshots.turnChanged(agent, repo, 0)).toBeNull();
      const late = fixture(); await late.snapshots.started(agent, late.repo); await later(); await late.snapshots.turnStarting(agent, late.repo); late.write('src/edit.txt', 'x\n'); await late.snapshots.turnEnded(agent, late.repo); await late.snapshots.turnEnded(other, late.repo);
      expect(await late.snapshots.turnChanged(agent, late.repo, 0)).toBeNull();
    });
    it('a message another channel refused, or one it only started for, is no turn', async () => {
      const { snapshots, repo, turn } = await shared(); await snapshots.turnStarting(other, repo); snapshots.turnNotStarted(other.id); await later(); await turn(agent, 'agent edit\n'); expect(await snapshots.turnChanged(agent, repo, 0)).toBe(true);
      const since = Date.now(); await later(); await snapshots.turnStarting(agent, repo); await snapshots.started(other, repo); await snapshots.turnEnded(agent, repo); expect(await snapshots.turnChanged(agent, repo, since)).toBe(false);
    });
    it('is not disturbed by a channel at work in another repository', async () => {
      const { snapshots, repo, turn } = await shared(); const elsewhere = fixture(); await snapshots.started(other, elsewhere.repo); await snapshots.turnStarting(other, elsewhere.repo); await later(); await turn(agent, 'agent edit\n'); expect(await snapshots.turnChanged(agent, repo, 0)).toBe(true);
    });
    it('cannot tell once the other’s turns of that time, or its own, are no longer kept', async () => {
      const { snapshots, repo, turn } = await shared(); await turn(agent, 'agent edit\n'); const since = Date.now(); await later();
      for (let count = 0; count < 22; count++) { await snapshots.turnStarting(other, repo); await snapshots.turnEnded(other, repo); } expect(await snapshots.turnChanged(agent, repo, 0)).toBeNull(); expect(await snapshots.turnChanged(other, repo, 0)).toBeNull();
      await later(); await turn(agent, 'again\n'); expect(await snapshots.turnChanged(agent, repo, since)).toBe(true);
    });
  });

  it('knows when a channel is mid-turn', () => {
    const { snapshots } = fixture();
    expect(snapshots.busy('t')).toBe(false);
    snapshots.activity({ type: 'data', sessionId: 't' }); expect(snapshots.busy('t')).toBe(true);
    snapshots.activity({ type: 'exit', sessionId: 't' }); expect(snapshots.busy('t')).toBe(false);
    snapshots.activity({ type: 'attention', sessionId: 't' }); expect(snapshots.busy('t')).toBe(true);
    snapshots.activity({ type: 'answered', sessionId: 't' }); expect(snapshots.busy('t')).toBe(false);
    snapshots.chatActivity('c', 'user'); expect(snapshots.busy('c')).toBe(true);
    snapshots.chatActivity('c', 'done'); expect(snapshots.busy('c')).toBe(false);
  });
});
