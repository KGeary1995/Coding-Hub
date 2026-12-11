import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentEntry } from '../../shared/agents';
import type { PlanLimits } from '../../shared/plan-limits';
import { hermesAgentOn, resetText, setPlanLimits, usePlanLimits } from './plan-limits-store';
import { useAgentStore } from './agent-store';

const now = Date.parse('2026-11-18T12:00:00Z');
const at = (resets: string | null) => resetText({ label: 'Session', usedPercent: 40, resets }, now);

describe('plan limit reset text', () => {
  it('counts down to an ISO reset time in the future', () => {
    expect(at('2026-11-18T12:20:00Z')).toBe('in 20 min');
    expect(at('2026-11-18T15:00:00Z')).toBe('in 3 h');
  });
  it('says nothing for a reset time that has passed, instead of "in 1 min"', () => {
    expect(at('2026-11-15T23:12:54.000Z')).toBeNull();
    expect(at('2026-11-18T12:00:00Z')).toBeNull();
  });
  it('shows a reset the CLI words itself as written, even one Date.parse would read as another year', () => {
    expect(at('Nov 4')).toBe('Nov 4');
    expect(at('Oct 31 at 7:59am')).toBe('Oct 31 at 7:59am');
    expect(at(null)).toBeNull();
  });
});

describe('Hermes’ readings only while its agent is on (Settings → Agents)', () => {
  const reading = (engine: PlanLimits['engine']): PlanLimits => ({ engine, account: 'Default', windows: [{ label: 'Week', usedPercent: 3, resets: null }], plan: null, checkedAt: '2026-12-10T12:00:00.000Z', error: null });
  const hermes = (active: boolean) => ({ id: 'hermes', active } as AgentEntry);
  beforeEach(() => { useAgentStore.setState({ agents: [], loaded: false, error: '' }); usePlanLimits.setState({ limits: [] }); });
  it('follows the host while the agent list is unknown: not read yet, or its read failed', () => {
    expect(hermesAgentOn({ agents: [], loaded: false, error: '' })).toBe(true);
    expect(hermesAgentOn({ agents: [hermes(false)], loaded: true, error: 'The host did not answer.' })).toBe(true);
    expect(hermesAgentOn({ agents: [hermes(true)], loaded: true, error: '' })).toBe(true);
    expect(hermesAgentOn({ agents: [hermes(false)], loaded: true, error: '' })).toBe(false);
    expect(hermesAgentOn({ agents: [], loaded: true, error: '' })).toBe(false);
  });
  it('drops Hermes from every view the moment its agent is switched off, and keeps it out of later readings', () => {
    useAgentStore.setState({ agents: [hermes(true)], loaded: true, error: '' });
    setPlanLimits([reading('claude'), reading('hermes')]); expect(usePlanLimits.getState().limits.map((item) => item.engine)).toEqual(['claude', 'hermes']);
    useAgentStore.setState({ agents: [hermes(false)], loaded: true, error: '' });
    expect(usePlanLimits.getState().limits.map((item) => item.engine)).toEqual(['claude']);
    setPlanLimits([reading('claude'), reading('hermes')]); expect(usePlanLimits.getState().limits.map((item) => item.engine)).toEqual(['claude']);
    // A failed read of the list hides nothing.
    useAgentStore.setState({ error: 'The host did not answer.' }); setPlanLimits([reading('hermes')]); expect(usePlanLimits.getState().limits).toHaveLength(1);
  });
});
