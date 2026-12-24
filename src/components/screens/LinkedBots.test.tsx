import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedBotTeams, LinkedComputer, RemoteRoom } from '../../../shared/remote';

vi.mock('../../runtime/workbench', () => ({ workbench: vi.fn() }));
const { firstShown, LinkedBotRoster, LinkedBotTeamsView, linkedDoing, linkedDoingWords, LinkedTeamRoom, linkedTeamLine, RoomLog } = await import('./LinkedBots');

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
    expect(linkedTeamLine(team)).toBe('2 bots · 2 things wait for you · led by Scout'); expect(linkedTeamLine(team, [{ botId: team.bots[0].id, waiting: 'Approve Bash' }, { botId: 'elsewhere', waiting: 'Approve Bash' }])).toBe('2 bots · 3 things wait for you · led by Scout'); expect(linkedTeamLine({ ...team, bots: [], paused: true, lead: null })).toBe('No bots · paused');
  });
  it('draws the room as text, with Stop only on a card that is still under way', () => {
    const html = renderToStaticMarkup(<RoomLog room={room} busy={false} onStop={() => {}} />);
    expect(html).toContain('&lt;b&gt;Review it&lt;/b&gt;'); expect(html).toContain('Scout handed this to Vera'); expect(html).toContain('>Failed<'); expect(html).toContain('The tests did not start.');
    expect(html.match(/>Stop</g)).toHaveLength(1); expect(html).toContain('aria-label="Stop Vera’s work on this request"');
    expect(renderToStaticMarkup(<RoomLog room={{ ...room, messages: [] }} busy={false} onStop={() => {}} />)).toContain('Nothing has been asked of this team yet.');
  });
  it('lists each team with its room and pause and its bots with what each is doing, a running chat’s state over the list’s', () => {
    const own = { key: 'own', name: 'Not in a project', paused: false, lead: null, own: true as const, bots: [{ ...more, id: 'solo', name: 'Solo', title: '', paused: true, state: 'paused' as const }] };
    const html = renderToStaticMarkup(<LinkedBotRoster computer={computer} data={{ pausedAll: false, teams: [team, own] }} shown={{ kind: 'bot', id: 'vera' }} chats={[{ botId: 'scout', name: 'Scout', busy: true, waiting: 'Approve Write: notes.txt' }]} act={() => {}} open={() => {}} />);
    expect(html).toContain('aria-label="Open Coding-Hub’s team room"'); expect(html).toContain('aria-label="Pause the team Coding-Hub"'); expect(html).not.toContain('the team Not in a project');
    expect(html).toContain('Needs you: Approve Write: notes.txt'); expect(html).toMatch(/aria-current="true" aria-label="Vera, Needs you, /); expect(html.match(/aria-current/g)).toHaveLength(1);
  });
  it('says what a bot is doing: paused before all, then what its chat there says, then the list', () => {
    const idle = { ...more, id: 'a', name: 'A', title: '', paused: false };
    expect(linkedDoing(idle)).toBe('idle'); expect(linkedDoing(idle, { busy: true, waiting: null })).toBe('working'); expect(linkedDoing({ ...idle, state: 'queued' })).toBe('waiting'); expect(linkedDoing({ ...idle, needs: 1 })).toBe('needs');
    expect(linkedDoing({ ...idle, state: 'paused' }, { busy: true, waiting: 'x' })).toBe('paused'); expect(linkedDoing({ ...idle, state: 'paused', problem: 'A routine needs a new secret' })).toBe('needs');
    expect(linkedDoingWords(idle, false, { busy: true, waiting: null })).toBe('Replying in its chat'); expect(linkedDoingWords({ ...idle, state: 'running', doing: 'Working on Morning' }, false, { busy: true, waiting: null })).toBe('Working on Morning');
  });
  it('opens the first team’s room by itself, or the first bot where no team has one', () => {
    expect(firstShown({ pausedAll: false, teams: [{ ...team, bots: [] }, team] })).toEqual({ kind: 'room', team: team.key }); expect(firstShown({ pausedAll: false, teams: [{ ...team, own: true }] })).toEqual({ kind: 'bot', id: 'scout' }); expect(firstShown({ pausedAll: false, teams: [] })).toBeNull();
  });
  it('opens with the way back and a note while it reads, and the bots’ list says it reads', () => {
    const open = renderToStaticMarkup(<LinkedTeamRoom computer={computer} team={team} onBack={() => {}} />); expect(open).toContain('Coding-Hub team room on MacBook'); expect(open).toContain('Reading the room on MacBook'); expect(open).not.toContain('<textarea');
    expect(renderToStaticMarkup(<LinkedBotTeamsView computer={computer} />)).toContain('Reading MacBook’s bots…');
  });
});
