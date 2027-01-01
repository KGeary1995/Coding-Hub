import { describe, expect, it, vi } from 'vitest';
import type { RemoteProject, RemoteStartModels } from '../shared/remote';
import { NewWork, offered, offeredEfforts } from './new-work';

const list = (id: string): RemoteStartModels => ({ models: [{ id, name: id }] }); const project = (directory: string): RemoteProject[] => [{ directory, name: directory, open: true }];
/** An answer given when the test says so. */
const held = <T,>() => { let give!: (value: T) => void; let fail!: (error: Error) => void; const answer = new Promise<T>((resolve, reject) => { give = resolve; fail = reject; }); return { read: () => answer, give, fail }; };
const HERE = { id: null }; const MINI = { id: 'mini' }; const turn = () => new Promise((resolve) => setTimeout(resolve));
const sheet = () => { const seen: string[] = []; const projects: string[] = []; const work: NewWork<{ id: string | null }> = new NewWork(HERE as { id: string | null }, (listed) => projects.push(...listed.map((item) => item.directory)), () => seen.push(work.found.models[0]?.id ?? 'none')); return { work, seen, projects }; };

describe('what the phone’s + lists', () => {
  it('is the latest agent’s models, however late an earlier one answers', async () => {
    const { work, seen } = sheet(); const claude = held<RemoteStartModels>(); const codex = held<RemoteStartModels>();
    work.models(claude.read); work.models(codex.read); codex.give(list('gpt')); await turn(); claude.give(list('opus')); await work.settled(); expect(work.found).toEqual(list('gpt')); expect(seen).toEqual(['none', 'none', 'gpt']);
  });
  it('is waited for by a Start pressed early: the projects, then the models asked once they are there', async () => {
    const first = held<RemoteProject[]>(); const claude = held<RemoteStartModels>(); const work: NewWork<{ id: string | null }> = new NewWork(HERE as { id: string | null }, () => work.models(claude.read), () => {}); let done = false;
    work.open(HERE, first.read); const start = work.settled().then(() => { done = true; }); first.give([]); await turn(); expect(done).toBe(false); claude.give(list('opus')); await start; expect(work.found).toEqual(list('opus'));
  });
  it('waits for the projects also when another agent was chosen before they were there', async () => {
    const { work, projects } = sheet(); const first = held<RemoteProject[]>(); let done = false; work.open(HERE, first.read); work.models(async () => list('gpt')); const start = work.settled().then(() => { done = true; }); await turn(); expect(done).toBe(false); first.give(project('/app')); await start; expect(projects).toEqual(['/app']);
  });
  it('stays with its computer when the phone goes over to another and an agent is chosen then, until it is opened for that one', async () => {
    const { work, projects } = sheet(); work.open(HERE, async () => project('/here')); await work.settled(); const ask = vi.fn(async (_on: { id: string | null }) => list('opus'));
    work.models(ask); await work.settled(); expect(ask).toHaveBeenLastCalledWith(HERE); expect(work.on).toBe(HERE);
    const read = vi.fn(async (_on: { id: string | null }) => project('/there')); work.open(MINI, read); expect(work.found.models).toEqual([]); await work.settled(); expect(read).toHaveBeenCalledExactlyOnceWith(MINI); expect(work.on).toBe(MINI); expect(projects).toEqual(['/here', '/there']); work.models(ask); expect(ask).toHaveBeenLastCalledWith(MINI);
  });
  it('drops the projects and models of the computer before, answered late', async () => {
    const { work, projects } = sheet(); const old = held<RemoteProject[]>(); const models = held<RemoteStartModels>(); work.open(HERE, old.read); work.models(models.read); work.open(MINI, async () => project('/there')); old.give(project('/here')); models.give(list('opus')); await work.settled(); await turn(); expect(projects).toEqual(['/there']); expect(work.found.models).toEqual([]);
  });
  it('is no models from a Trace that has no such list, and unlisted from a computer that gave no answer', async () => {
    const { work } = sheet(); work.models(async () => { throw Object.assign(new Error('Not found.'), { status: 404 }); }); await work.settled(); expect(work.found).toEqual({ models: [] }); work.models(async () => { throw new TypeError('Failed to fetch'); }); await work.settled(); expect(work.found).toEqual({ models: [], unlisted: true });
  });
  it('does not wait for a computer that never answers once it is opened for another', async () => {
    const { work, projects } = sheet(); work.open(HERE, () => new Promise(() => {})); work.models(() => new Promise(() => {})); work.open(MINI, async () => project('/there')); await work.settled(); expect(projects).toEqual(['/there']);
  });
  it('says when a computer did not list its projects, and no longer once it does or for another computer', async () => {
    const { work, projects } = sheet(); expect(work.silent).toBe(false); work.open(HERE, async () => { throw new TypeError('Failed to fetch'); }); await work.placed(); expect(work.silent).toBe(true); expect(projects).toEqual([]);
    const late = held<RemoteProject[]>(); work.open(HERE, late.read); expect([work.silent, work.waiting]).toEqual([false, true]); late.give(project('/app')); await work.placed(); expect([work.silent, work.waiting]).toEqual([false, false]); expect(projects).toEqual(['/app']);
    const old = held<RemoteProject[]>(); work.open(HERE, old.read); work.open(MINI, async () => []); old.fail(new Error('off')); await work.placed(); await turn(); expect(work.silent).toBe(false);
  });
  it('waits for the projects alone when nothing needs a model', async () => {
    const { work } = sheet(); const first = held<RemoteProject[]>(); let done = false; work.open(HERE, first.read); work.models(() => new Promise(() => {})); const wait = work.placed().then(() => { done = true; }); await turn(); expect(done).toBe(false); first.give(project('/app')); await wait;
  });
  it('keeps the model and effort chosen last when the list is not the agent’s own, and only then', () => {
    const last = { model: 'gpt-6.2-sol', effort: 'high' }; const kept = { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' };
    expect(offered({ models: [], unlisted: true }, last)).toEqual({ models: [kept], shown: true }); expect(offered({ ...list('known'), unlisted: true }, last)).toEqual({ models: [...list('known').models, kept], shown: true }); expect(offered({ models: [], unlisted: true }, { effort: 'high' })).toEqual({ models: [], shown: true });
    expect(offered({ models: [], unlisted: true })).toEqual({ models: [], shown: false }); expect(offered({ models: [] }, last)).toEqual({ models: [], shown: false }); expect(offered(list('new'), last)).toEqual({ models: list('new').models, shown: true }); expect(offered({ ...list('gpt-6.2-sol'), unlisted: true }, last).models).toHaveLength(1);
  });
  it('keeps an effort chosen last that Trace does not know of, with its own model and while no list says which that one has', () => {
    const last = { model: 'gpt-old', effort: 'max' }; const found: RemoteStartModels = { models: [], unlisted: true }; const { models } = offered(found, last); const levels = ['none', 'low', 'medium', 'high', 'xhigh'];
    expect(offeredEfforts('codex', found, models, 'gpt-old', [undefined, last])).toEqual([...levels, 'max']); expect(offeredEfforts('codex', found, models, '', [undefined, last])).toEqual(levels); expect(offeredEfforts('codex', found, [], '', [{ model: '', effort: 'minimal' }, last])).toEqual([...levels, 'minimal']);
    expect(offeredEfforts('codex', found, models, 'gpt-old', [{ model: 'gpt-old', effort: 'high' }, last])).toEqual([...levels, 'max']); expect(offeredEfforts('codex', { models }, models, 'gpt-old', [last])).toEqual(levels);
    const named = [{ id: 'gpt-old', name: 'Old', efforts: ['low'] }]; expect(offeredEfforts('codex', { models: named, unlisted: true }, named, 'gpt-old', [last])).toEqual(['low']); expect(offeredEfforts('claude', found, [], '', [{ effort: 'max' }])).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });
});
