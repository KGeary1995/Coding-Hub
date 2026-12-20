import { describe, expect, it } from 'vitest';
import { failedChannel, templateSummary, templateTarget } from './WorkflowCenter';
import { createSession } from '../state/workspace-store';
import type { ProjectTemplate } from '../../shared/productivity';

describe('a project template in words', () => {
  it('lists its channels by name and model, then its rules and checks, never the raw settings', () => {
    const claude = { ...createSession('claude'), title: 'Planner' }; const shell = createSession('shell');
    const template = { id: 't', name: 'Review setup', description: '', rules: '', checks: [{ name: 'Tests', steps: [], timeoutSeconds: 60 }], createdAt: '', workspace: { version: 1, rootDirectory: null, sessions: [claude, shell] } } as unknown as ProjectTemplate;
    expect(templateSummary(template)).toEqual(['CH1 Planner (Default model)', 'CH2 Terminal (terminal)', 'Shared rules: not included', 'Checks: 1']);
  });
});

describe('a channel Failed runs offers', () => {
  it('is one that stopped with an error, never a healthy one', () => {
    const channel = createSession('codex');
    expect(failedChannel({ ...channel, status: 'running' })).toBe(false);
    expect(failedChannel({ ...channel, status: 'exited', exitCode: 0 })).toBe(false);
    expect(failedChannel({ ...channel, status: 'exited', exitCode: 1 })).toBe(true);
    expect(failedChannel({ ...channel, status: 'error' })).toBe(true);
    expect(failedChannel({ ...channel, status: 'idle', error: 'Codex was not found' })).toBe(true);
  });
});

describe('the target project of Apply template', () => {
  it('is the project open now each time Apply opens, or empty with none, never a folder kept from an earlier Apply', () => {
    expect(templateTarget('/projects/now')).toBe('/projects/now');
    expect(templateTarget(null)).toBe('');
  });
});
