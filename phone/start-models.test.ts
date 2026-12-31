import { describe, expect, it } from 'vitest';
import type { RemoteStartModels } from '../shared/remote';
import { StartModels } from './start-models';

const list = (id: string): RemoteStartModels => ({ models: [{ id, name: id }] });
/** An answer given when the test says so. */
const held = () => { let give!: (value: RemoteStartModels) => void; let fail!: (error: Error) => void; const answer = new Promise<RemoteStartModels>((resolve, reject) => { give = resolve; fail = reject; }); return { read: () => answer, give, fail }; };

describe('the models the phone’s + offers', () => {
  it('are the latest agent’s, however late an earlier one answers', async () => {
    const seen: string[] = []; const models = new StartModels(() => seen.push(models.found.models[0]?.id ?? 'none')); const claude = held(); const codex = held();
    models.ask('', claude.read); models.ask('', codex.read); codex.give(list('gpt')); await models.settled(); claude.give(list('opus')); await Promise.resolve(); await Promise.resolve();
    expect(models.found).toEqual(list('gpt')); expect(seen).toEqual(['none', 'none', 'gpt']);
  });
  it('are waited for by a Start pressed early, with the projects before them', async () => {
    const models = new StartModels(() => {}); const projects = held(); const claude = held(); let done = false; models.after(projects.read().then(() => models.ask('mini', claude.read)));
    const start = models.settled().then(() => { done = true; }); projects.give(list('x')); await new Promise((resolve) => setTimeout(resolve)); expect(done).toBe(false); claude.give(list('opus')); await start; expect(models.found).toEqual(list('opus')); expect(models.computer).toBe('mini');
  });
  it('are not sent to another computer than the one that listed them', async () => {
    const models = new StartModels(() => {}); const away = held(); models.ask('mini', away.read); const start = models.isOf(''); away.give(list('theirs')); expect(await start).toBe(false); expect(await models.isOf('mini')).toBe(true);
    models.ask('', () => Promise.resolve(list('here'))); expect(await models.isOf('')).toBe(true);
  });
  it('are none from a Trace that has no such list, and none while another computer is asked', async () => {
    const models = new StartModels(() => {}); const old = held(); models.ask('', () => Promise.resolve(list('opus'))); await models.settled(); expect(models.found.models).toHaveLength(1);
    models.ask('mini', old.read); expect(models).toMatchObject({ computer: 'mini', found: { models: [] } }); old.fail(new Error('Not found.')); await models.settled(); expect(models.found.models).toEqual([]);
    models.ask('mini', () => Promise.resolve(list('opus'))); models.ask('mini', null); await models.settled(); expect(models.found.models).toEqual([]);
  });
});
