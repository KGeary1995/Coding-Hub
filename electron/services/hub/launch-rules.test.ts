import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HubPreferences } from '../../../shared/hub';
import { DEFAULT_PREFERENCES } from '../../../shared/hub';
import { HubError } from '../cli/engine-adapter';
import { LaunchError, LaunchRules } from './launch-rules';
import { RulesService } from './rules';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
/** Rules saved with no project, and a project without them. */
function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-rules-'))); roots.push(root);
  const project = path.join(root, 'project'); fs.mkdirSync(project); const rules = new RulesService(root); rules.save('Shared', rules.read([]).revision, []);
  return { project, rules };
}
const run = (cwd: string) => ({ sessionId: 'channel-1', cwd });

describe('the shared rules check of a channel\'s start (main.ts glue)', () => {
  it('applies the rules with valid preferences, the setting unset or on', async () => {
    const { project, rules } = setup(); const launch = new LaunchRules(() => rules, () => ({ ...DEFAULT_PREFERENCES }));
    const started = await launch.start('channel-1', async () => { launch.check(run(project)); return { runId: 'r1' }; });
    expect(started).toEqual({ runId: 'r1', rulesApplied: { directory: project } });
  });
  it('applies nothing when the preferences cannot be read or are invalid (fails closed), or the setting is off', () => {
    for (const preferences of [null, { ...DEFAULT_PREFERENCES, autoApplyRules: false } as HubPreferences]) {
      const { project, rules } = setup(); const launch = new LaunchRules(() => rules, () => preferences);
      expect(() => launch.check(run(project))).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' })); expect(fs.existsSync(path.join(project, 'CLAUDE.md'))).toBe(false);
    }
  });
  it('says what was applied with a start that failed afterwards, keeping its error; and nothing once that start is over', async () => {
    const { project, rules } = setup(); const launch = new LaunchRules(() => rules, () => ({ ...DEFAULT_PREFERENCES }));
    const failed = launch.start('channel-1', async () => { launch.check(run(project)); throw new HubError('RESUME_BUSY', 'This conversation is still active in another tile.'); });
    await expect(failed).rejects.toBeInstanceOf(LaunchError);
    await expect(failed).rejects.toMatchObject({ code: 'RESUME_BUSY', message: 'This conversation is still active in another tile.', rulesApplied: { directory: project } });
    // Applied now: the next start tells nothing, and an error that is not Trace's own passes as it is when nothing was applied.
    expect(await launch.start('channel-1', async () => { launch.check(run(project)); return { runId: 'r2' }; })).toEqual({ runId: 'r2' });
    await expect(launch.start('channel-1', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  });
  it('applies them once a chat runs that goes on from the cloud, and tells no later start of it', async () => {
    const { project, rules } = setup(); const launch = new LaunchRules(() => rules, () => ({ ...DEFAULT_PREFERENCES })); const started = await launch.start('channel-1', async () => ({ runId: 'r1' })); expect(started).toEqual({ runId: 'r1' }); expect(fs.existsSync(path.join(project, 'CLAUDE.md'))).toBe(false);
    launch.late(run(project)); expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).toContain('Shared'); expect(await launch.start('channel-1', async () => ({ runId: 'r2' }))).toEqual({ runId: 'r2' });
  });
  it('a failure that is not Trace\'s own after the rules were applied keeps the generic words', async () => {
    const { project, rules } = setup(); const launch = new LaunchRules(() => rules, () => ({ ...DEFAULT_PREFERENCES }));
    await expect(launch.start('channel-1', async () => { launch.check(run(project)); throw new Error('internal detail'); })).rejects.toMatchObject({ code: 'HOST_ERROR', rulesApplied: { directory: project } });
  });
});
