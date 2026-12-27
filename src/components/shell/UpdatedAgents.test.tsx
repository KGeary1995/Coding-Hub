import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { dismissedRuns, dismissRuns, namesOf, updatedWords } from '../../runtime/updated-agents';
import { UpdatedAgentsCard } from './UpdatedAgents';

const WHAT = ['watching and listening to videos'];
const card = (names: string[], working: string[], more = {}) => renderToStaticMarkup(<UpdatedAgentsCard names={names} working={working} missing={WHAT} restarting={false} error={null} onRestart={() => {}} onDismiss={() => {}} {...more} />);
describe('channels kept running from before an update', () => {
  it('names them and what they lack', () => {
    expect(namesOf(['A'])).toBe('A'); expect(namesOf(['A', 'B'])).toBe('A and B'); expect(namesOf(['A', 'B', 'C'])).toBe('A, B and C'); expect(namesOf(['A', 'B', 'C', 'D'])).toBe('A, B and 2 more');
    expect(updatedWords(['Docs'], [], WHAT)).toBe('Docs started before Trace was updated and does not have what the update brought: watching and listening to videos.');
    expect(updatedWords(['Docs'], ['Docs'], WHAT)).toMatch(/It is busy now, and can be restarted after\.$/); expect(updatedWords(['Docs', 'Login'], ['Login'], WHAT)).toMatch(/^Docs and Login .*Login is busy now, and can be restarted after\.$/);
  });
  it('offers to restart only those that are free', () => {
    expect(card(['Docs'], [])).toContain('Restart it</button>'); expect(card(['Docs', 'Login', 'Site'], [])).toContain('Restart 3 channels</button>'); expect(card(['Docs', 'Login'], ['Login'])).toContain('Restart 1 channel</button>');
    const all = card(['Docs'], ['Docs']); expect(all).toContain('Busy now</button>'); expect(all).toMatch(/<button[^>]*disabled=""[^>]*>[^]*Busy now/);
    expect(card(['Docs'], [], { restarting: true })).toContain('Restarting…'); expect(card(['Docs'], [], { error: 'The channel could not start.' })).toContain('role="alert">The channel could not start.');
  });
  it('remembers which runs it was dismissed for, and reads nothing from a damaged list', () => {
    const kept: Record<string, string> = {}; const store = { getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => { kept[key] = value; } };
    expect(dismissRuns(['a', 'b'], store)).toEqual(['a', 'b']); expect(dismissRuns(['b', 'c'], store)).toEqual(['a', 'b', 'c']); expect(dismissedRuns(store)).toEqual(['a', 'b', 'c']);
    expect(dismissedRuns({ getItem: () => '{oops', setItem: () => {} })).toEqual([]); expect(dismissedRuns({ getItem: () => '{"a":1}', setItem: () => {} })).toEqual([]);
  });
});
