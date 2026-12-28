import { describe, expect, it } from 'vitest';
import { cloudTerminalSchema, cloudDestination } from '../../../shared/cloud-terminal';
import type { EngineInfo } from '../../../shared/ipc';
import { cloudArguments } from './cloud-terminal';

const id = '11111111-1111-4111-8111-111111111111';
const info = (engine: EngineInfo['engine']): EngineInfo => ({ engine, available: true, executable: '/fixture', version: null, supportsNoDaemon: false, supportsModel: true, supportsConfig: true, supportsCloud: true, supportsCloudTarget: true, supportsResume: true, error: null });
describe('provider-hosted terminal arguments', () => {
  it.each([
    [{ engine: 'claude', action: 'create', task: 'Check project notes' }, ['--cloud', 'Check project notes']],
    [{ engine: 'claude', action: 'attach', session: 'session_abc' }, ['--cloud', 'session_abc']],
    [{ engine: 'codex' }, ['--cloud']],
    [{ engine: 'codex', environment: 'env_123' }, ['--cloud', '--env', 'env_123']],
    [{ engine: 'codex', session: id }, ['resume', '--cloud', id]],
    [{ engine: 'gemini' }, ['--remote-agent']],
    [{ engine: 'gemini', project: 'Docs team', session: id }, ['--remote-agent', '--project', 'Docs team', '--conversation', id]],
    [{ engine: 'gemini', newProject: undefined, model: 'gemini-4-neon-high', effort: 'high', level: 'edits', prompt: '- look\nat it' }, ['--remote-agent', '--model', 'gemini-4-neon-high', '--effort', 'high', '--mode', 'accept-edits', '--prompt-interactive=- look\nat it']],
    [{ engine: 'gemini', level: 'plan' }, ['--remote-agent', '--mode', 'plan']],
  ])('keeps inputs in their own arguments for %j', (data, args) => {
    const cloud = cloudTerminalSchema.parse(data);
    expect(cloudArguments(cloud, info(cloud.engine))).toEqual(args);
    expect(cloudDestination(cloud)).toBeTruthy();
    expect(() => cloudArguments(cloud, { ...info(cloud.engine), supportsCloud: false })).toThrow(/does not advertise/);
  });
  it('uses the task subcommand only when advertised, independently of interactive cloud sessions', () => {
    const tasks = { ...info('codex'), supportsCloud: false, supportsCloudTasks: true, supportsResume: false };
    for (const [input, args] of [
      [{ job: 'browse' }, ['cloud']],
      [{ job: 'exec', environment: 'env1', task: 'Review it' }, ['cloud', 'exec', '--env', 'env1', 'Review it']],
      [{ job: 'status', session: 'task_123' }, ['cloud', 'status', 'task_123']],
      [{ job: 'diff', session: 'task_123' }, ['cloud', 'diff', 'task_123']],
    ] as const) {
      const request = cloudTerminalSchema.parse({ engine: 'codex', ...input });
      expect(cloudArguments(request, tasks)).toEqual(args);
      expect(cloudDestination(request)).toBeTruthy();
      expect(() => cloudArguments(request, info('codex'))).toThrow(/does not advertise/);
    }
    for (const input of [{ job: 'exec', task: 'Missing environment' }, { job: 'diff', session: '--help' }, { job: 'browse', task: 'extra' }])
      expect(cloudTerminalSchema.safeParse({ engine: 'codex', ...input }).success).toBe(false);
  });
  it('only creates a separate remote project with explicit CLI support', () => {
    const cloud = cloudTerminalSchema.parse({ engine: 'gemini', newProject: true });
    expect(cloudDestination(cloud)).toContain('New remote project');
    expect(() => cloudArguments(cloud, info('gemini'))).toThrow(/does not advertise/);
    expect(cloudArguments(cloud, { ...info('gemini'), supportsNewCloudProject: true })).toEqual(['--remote-agent', '--new-project']);
    for (const conflict of [{ project: 'Existing' }, { session: id }]) {
      expect(cloudTerminalSchema.safeParse({ ...cloud, ...conflict }).success).toBe(false);
    }
  });
  it('says why the CLI could not be checked, not that it lacks the option', () => {
    const failed = (engine: EngineInfo['engine']): EngineInfo => ({ engine, available: false, executable: '/fixture', version: null, supportsNoDaemon: false, supportsModel: false, supportsConfig: false, error: 'CLI version/help check failed or timed out.' });
    for (const input of [{ engine: 'claude', action: 'create', task: 'Check project notes' }, { engine: 'codex' }, { engine: 'codex', job: 'browse' }, { engine: 'gemini' }]) {
      const cloud = cloudTerminalSchema.parse(input);
      expect(() => cloudArguments(cloud, failed(cloud.engine))).toThrow('CLI version/help check failed or timed out.');
      expect(() => cloudArguments(cloud, { ...failed(cloud.engine), error: null })).toThrow('CLI is unavailable.');
    }
  });
  it('refuses invalid or ambiguous destinations and additional arguments', () => {
    for (const data of [{ engine: 'codex', environment: '--help' }, { engine: 'codex', session: id, environment: 'other' }, { engine: 'claude', action: 'attach', session: 'Do something' }, { engine: 'claude', action: 'create', task: ' --help' }, { engine: 'claude', action: 'create', task: 'session_xyz' }, { engine: 'gemini', project: 'a\nb' }, { engine: 'codex', args: ['--help'] }]) {
      expect(cloudTerminalSchema.safeParse(data).success).toBe(false);
    }
  });
});
