import { describe, expect, it } from 'vitest';
import type { ManagedWorktree } from '../../shared/project-tools';
import { CLOUD_DEFAULT, cloudHome, cloudStale, cloudWhen, cloudWord, readCloudChoice } from './cloud-store';

describe('what a session in the cloud is started with, from last time', () => {
  it('is read as saved, each part by itself', () => {
    expect(readCloudChoice('{"level":"auto","models":{"claude":{"model":"opus","effort":"high"},"gemini":{"model":"gemini-4-neon-high"},"codex":{"model":"x"}},"environments":{"/alpha":"website","/beta":4}}')).toEqual({ level: 'auto', models: { claude: { model: 'opus', effort: 'high' }, gemini: { model: 'gemini-4-neon-high' } }, environments: { '/alpha': 'website' } });
    expect(readCloudChoice('{"level":"full"}')).toEqual(CLOUD_DEFAULT); for (const saved of [null, 'nonsense', '3']) expect(readCloudChoice(saved)).toEqual(CLOUD_DEFAULT);
  });
});
describe('a session’s line', () => {
  it('says it works, failed or has a reply not seen, else when something was last said', () => {
    expect([cloudWord({ state: 'working', unread: true }), cloudWord({ state: 'failed', unread: false }), cloudWord({ state: 'done', unread: true }), cloudWord({ state: 'done', unread: false }), cloudWord({ state: 'unknown', unread: false })]).toEqual(['working', 'failed', 'done', null, null]);
    expect(cloudWhen({ createdAt: 'a', items: [] })).toBe('a'); expect(cloudWhen({ createdAt: 'a', items: [{ kind: 'user', text: 'x', at: 'b' }] })).toBe('b');
  });
  it('is under the project its copy is of', () => {
    const trees = [{ directory: '/copies/one', repository: '/alpha' }] as ManagedWorktree[]; expect(cloudHome('/copies/one', trees)).toBe('/alpha'); expect(cloudHome('/beta', trees)).toBe('/beta');
  });
  it('is read again on opening only after a minute', () => { const now = Date.parse('2026-12-28T01:00:00Z'); expect(cloudStale({ checkedAt: null }, now)).toBe(true); expect(cloudStale({ checkedAt: '2026-12-28T00:59:30Z' }, now)).toBe(false); expect(cloudStale({ checkedAt: '2026-12-28T00:58:00Z' }, now)).toBe(true); });
});
