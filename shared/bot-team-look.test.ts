import { describe, expect, it } from 'vitest';
import { localTime, teamLine, turnName, type TeamLook } from './bot-team-look';

/** A team's bots in one line each (docs/bots.md, sections 19.2 and 21.4). */
const look = (change: Partial<TeamLook> = {}): TeamLook => ({ id: 'b1', name: 'Bram', title: 'Builder', state: 'idle', paused: null, what: null, since: null, waiting: 0, last: null, ...change });
const at = '2027-01-02T14:03:00Z'; const same = (text: string) => text;

describe('a team’s bots, a line each', () => {
  it('says the name, the title, what it does and since when, what waits, and how its last run ended', () => {
    expect(teamLine(look(), same)).toBe('**Bram** (Builder) is idle. Nothing has run yet.');
    expect(teamLine(look({ title: ' ', state: 'working', what: 'a message from CH1 (Ward)', since: at, waiting: 2, last: { what: 'Morning check', result: 'done', at } }), same)).toBe(`**Bram** is working on a message from CH1 (Ward) since ${localTime(at)}. 2 requests wait. Last: Morning check, done (${localTime(at)}).`);
    expect(teamLine(look({ state: 'approval', what: 'Morning check', since: at, waiting: 1 }), same)).toBe(`**Bram** (Builder) is waiting for an approval in Morning check since ${localTime(at)}. 1 request waits. Nothing has run yet.`);
    // A turn whose start or message Trace does not know (its chat was kept through a restart).
    expect(teamLine(look({ state: 'working' }), same)).toBe('**Bram** (Builder) is working. Nothing has run yet.');
    expect(teamLine(look({ last: { what: 'Check', result: 'held', at } }), same)).toContain('Check, not sent (');
  });
  it('says who paused it, also while what it does is still going', () => {
    expect(teamLine(look({ state: 'paused', paused: 'bot' }), same)).toContain('is paused.'); expect(teamLine(look({ state: 'paused', paused: 'team' }), same)).toContain('is paused with its team.'); expect(teamLine(look({ state: 'paused', paused: 'all' }), same)).toContain('is paused, as every bot is.');
    expect(teamLine(look({ state: 'working', what: 'Check', paused: 'all' }), same)).toContain('is working on Check (paused, as every bot is).');
  });
  it('writes what people and agents named with the marks taken out, as its caller says', () => {
    expect(teamLine(look({ name: 'B*', title: 'T_', state: 'working', what: 'x`y', last: { what: 'z|', result: 'done', at } }), (text) => text.replace(/[*_`|]/g, '#'))).toMatch(/^\*\*B#\*\* \(T#\) is working on x#y\. Last: z#, done/);
  });
  it('names a turn by its first line: Discord, the person’s own, and nothing for one Trace sent', () => {
    expect(turnName('[Discord · Kim]')).toBe('a message from Discord'); expect(turnName('Fix the login')).toBe('a message written in its chat');
    for (const head of ['[Routine "Check" · schedule]', '[Handoff from Scout · 1]', '[Message from CH1 (Ward) · 00aa11bb]', '[Team room · 1]']) expect(turnName(head), head).toBeNull();
  });
});
