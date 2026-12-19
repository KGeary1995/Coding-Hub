import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedBotTeams, LinkedComputer, RemoteRoom } from '../../../shared/remote';

vi.mock('../../runtime/workbench', () => ({ workbench: vi.fn() }));
const { LinkedBotTeamsView, LinkedTeamRoom, linkedTeamLine, RoomLog } = await import('./LinkedBots');

const computer: LinkedComputer = { id: 'c1', name: 'MacBook', url: null, linked: true, connected: true, error: null, channels: [] };
const more = { agent: 'Claude Code', state: 'idle' as const, lastRun: null, nextAt: null, routines: [] };
const team: LinkedBotTeams['teams'][number] = { key: 'tabcdefabcdefabcdefab', name: 'Coding-Hub', paused: false, lead: 'scout', bots: [{ ...more, id: 'scout', name: 'Scout', title: 'Team lead', doing: 'Ready', paused: false }, { ...more, id: 'vera', name: 'Vera', title: '', needs: 2, paused: false }] };
const room: RemoteRoom = { team: { key: team.key, name: team.name, paused: false, lead: 'scout' }, working: [{ botId: 'vera', work: 'w2', state: 'working' }], messages: [
  { kind: 'person', id: 'p1', at: '2026-12-15T09:00:00.000Z', text: '<b>Review it</b>', ask: 'Review it' },
  { kind: 'handoff', id: 'h1', at: '2026-12-15T09:00:02.000Z', fromName: 'Scout', toName: 'Vera', note: 'Read the diff.' },
  { kind: 'work', id: 'w2', at: '2026-12-15T09:00:03.000Z', botId: 'vera', name: 'Vera', request: 'p1', state: 'working' },
  { kind: 'work', id: 'w3', at: '2026-12-15T09:00:04.000Z', botId: 'tess', name: 'Tess', request: 'p1', state: 'failed', text: 'The tests did not start.' }] };

describe('another computer’s bots and team rooms, on its tab (docs/bots.md, sections 23.9 and 24.5)', () => {
  it('says a team in one line: its bots, what waits for the person, a pause and its lead', () => {
    expect(linkedTeamLine(team)).toBe('2 bots · 2 things wait for the person · led by Scout'); expect(linkedTeamLine({ ...team, bots: [], paused: true, lead: null })).toBe('No bots · paused');
  });
  it('draws the room as text, with Stop only on a card that is still under way', () => {
    const html = renderToStaticMarkup(<RoomLog room={room} busy={false} onStop={() => {}} />);
    expect(html).toContain('&lt;b&gt;Review it&lt;/b&gt;'); expect(html).toContain('Scout handed this to Vera'); expect(html).toContain('>Failed<'); expect(html).toContain('The tests did not start.');
    expect(html.match(/>Stop</g)).toHaveLength(1); expect(html).toContain('aria-label="Stop Vera’s work on this request"');
    expect(renderToStaticMarkup(<RoomLog room={{ ...room, messages: [] }} busy={false} onStop={() => {}} />)).toContain('Nothing has been asked of this team yet.');
  });
  it('opens with the way back and a note while it reads, and the bots’ list says it reads', () => {
    const open = renderToStaticMarkup(<LinkedTeamRoom computer={computer} team={team} onBack={() => {}} />); expect(open).toContain('Coding-Hub team room on MacBook'); expect(open).toContain('Reading the room on MacBook'); expect(open).not.toContain('<textarea');
    expect(renderToStaticMarkup(<LinkedBotTeamsView computer={computer} onChannels={() => {}} />)).toContain('Reading MacBook’s bots…');
  });
});
