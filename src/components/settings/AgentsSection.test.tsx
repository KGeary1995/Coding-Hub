import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { KeptNote } from './AgentsSection';
import type { PlanLimits } from '../../../shared/plan-limits';

const reading = (extra: Partial<PlanLimits> = {}): PlanLimits => ({ engine: 'hermes', account: 'Default', windows: [{ label: 'Day', usedPercent: 8, resets: null }], plan: null, checkedAt: new Date().toISOString(), error: null, ...extra });

describe('an agent’s plan limits in Settings → Agents', () => {
  it('says when a kept reading was read, with why on hover, as Usage does', () => {
    expect(renderToStaticMarkup(<KeptNote limits={reading({ kept: 'No gateway.' })} />)).toMatch(/^<small class="tr-agent-kept" title="No gateway\.">as of .+<\/small>$/);
  });
  it('says nothing for a reading the last check read', () => {
    expect(renderToStaticMarkup(<KeptNote limits={reading()} />)).toBe('');
  });
});
