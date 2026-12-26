import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectorStatus } from '../../shared/connector';
import { connectorNote } from '../state/connector-store';
import { AssistantsView, assistantLine } from './Assistants';
import { AskCard } from './shell/AssistantAsks';

const base: ConnectorStatus = { preview: true, canEncrypt: true, enabled: true, widened: false, log: [], asks: [], host: 'trace.me.workers.dev', publicKey: 'KEY=', state: 'connected', problem: null, signIn: null, accounts: [{ id: 'default-codex', name: 'Default', engine: 'codex', agent: 'Codex' }, { id: 'w1', name: 'Work', engine: 'claude', agent: 'Claude Code' }, { id: 'w2', name: 'Work', engine: 'codex', agent: 'Codex' }], assistants: [], projects: [{ directory: '/work/app', name: 'app', refusal: null }, { directory: '/home', name: 'home', refusal: 'This folder holds sign-ins.' }] };
const html = (change: Partial<ConnectorStatus>) => renderToStaticMarkup(<AssistantsView status={{ ...base, ...change }} ask={async () => {}} />);

describe('the Assistants card', () => {
  const claude = { id: 'a', name: 'Claude', domain: 'claude.ai', added: new Date().toISOString(), lastUsed: null, control: [] as string[], unasked: [] as { directory: string; until: string; full: boolean }[], full: false, alone: false, accounts: null as string[] | null, projects: ['/work/app'] };
  it('shows the address to add, and the code only while sign-in is open', () => {
    expect(html({})).toContain('https://trace.me.workers.dev/mcp'); expect(html({})).not.toContain('Sign-in code');
    expect(html({ signIn: { code: '12345678', expiresAt: new Date(Date.now() + 60_000).toISOString() } })).toContain('1234 5678');
  });
  it('shows an assistant with every project off at first, and a refused folder that cannot be turned on', () => {
    const page = html({ assistants: [{ id: 'a', name: 'Claude', domain: 'claude.ai', added: new Date().toISOString(), lastUsed: null, control: [], unasked: [], full: false, alone: false, accounts: null, projects: [] }] });
    expect(page).toContain('It sees nothing yet'); expect(page).toContain('This folder holds sign-ins.'); expect(page.match(/<option value="off" selected="">/g)).toHaveLength(2); expect(page).toMatch(/aria-label="home: what Claude may do" disabled=""/); expect(page).not.toContain('asks you first"'); expect(page).toMatch(/<details class="assistant" open=""/);
  });
  it('offers a week without asking only where it may control, and lets a folder that left the list be turned off', () => {
    const open = html({ assistants: [{ ...claude, control: ['/work/app'], projects: ['/work/app', '/gone/old'], unasked: [{ directory: '/work/app', until: new Date(Date.now() + 86_400_000).toISOString(), full: false }] }] });
    expect(open).toMatch(/app: whether Claude asks you first"[\s\S]*<option value="week" selected="">/); expect(open).toContain('Doesn’t ask you until '); expect(open).toMatch(/<details class="assistant" aria-label/); expect(open).toContain('<strong>old</strong>'); expect(open).not.toMatch(/old: what Claude may do" disabled/); expect(open).toContain('May act on agents with Full access');
    expect(html({ assistants: [{ ...claude, ended: true }] })).toContain('Its 90 days are over');
  });
  it('offers not to be asked for Full access only where it may act on such agents, and says what stands while it is on', () => {
    const live = (full: boolean) => [{ directory: '/work/app', until: new Date(Date.now() + 86_400_000).toISOString(), full }]; const page = (more: object) => html({ assistants: [{ ...claude, control: ['/work/app'], ...more }] });
    expect(page({})).toMatch(/<option value="full" disabled="">/); expect(page({ full: true })).toMatch(/<option value="full">/); expect(page({ full: true, unasked: live(false) })).toContain('Agents with Full access still ask you'); expect(page({})).not.toContain('unread by you');
    expect(page({ full: true, unasked: live(true) })).toMatch(/<option value="full" selected="">/); expect(page({ full: true, unasked: live(true) })).not.toContain('Agents with Full access still ask you'); expect(page({ full: true, unasked: live(true) })).toContain('nothing stands between');
    // Turned down since: the host asks again, and so does the row.
    expect(page({ full: false, unasked: live(true) })).toMatch(/<option value="week" selected="">/);
  });
  it('has one switch for working without the person, which stands above the choices for each project and says what is given up', () => {
    const page = (more: object) => html({ assistants: [{ ...claude, control: ['/work/app'], ...more }] }); const off = page({}); expect(off).toContain('Works without me'); expect(off).toContain('never waits for your yes'); expect(off).toContain('whether Claude asks you first');
    const on = page({ alone: true, unasked: [{ directory: '/work/app', until: new Date(Date.now() + 86_400_000).toISOString(), full: false }] }); expect(on).toContain('Doesn’t ask you · '); expect(on).toContain('nothing stands between that and this computer'); expect(on).toContain('those with Full access too'); for (const gone of ['whether Claude asks you first', 'May act on agents with Full access', 'Doesn’t ask you until', 'reaches agents unread by you']) expect(on).not.toContain(gone);
  });
  it('says in one line what an assistant may do', () => {
    const unasked = (directory: string) => ({ directory, until: '', full: false }); const now = new Date().toISOString();
    expect(assistantLine({ ...claude, projects: [] })).toBe('Sees nothing yet · not used yet'); expect(assistantLine(claude)).toBe('Reads 1 project · not used yet');
    expect(assistantLine({ ...claude, projects: ['/a', '/b'], control: ['/a'] })).toBe('Controls 1 project, reads 1 · asks you first · not used yet');
    expect(assistantLine({ ...claude, projects: ['/a', '/b'], control: ['/a', '/b'], unasked: [unasked('/a')] })).toContain('Controls 2 projects · doesn’t ask you in 1 · '); expect(assistantLine({ ...claude, projects: ['/a', '/b'], control: ['/a', '/b'], unasked: [unasked('/a'), unasked('/b')], lastUsed: now })).toMatch(/doesn’t ask you in any · used /);
    expect(assistantLine({ ...claude, control: ['/work/app'], alone: true })).toBe('Controls 1 project · works without you · not used yet'); expect(assistantLine({ ...claude, alone: true })).toBe('Reads 1 project · not used yet');
    expect(assistantLine({ ...claude, ended: true })).toBe('Its 90 days are over: connect it again');
  });
  it('folds the projects it has nothing in, and keeps the relay’s address and key folded once saved', () => {
    const page = html({ assistants: [claude] }); expect(page).toContain('1 more project, off'); expect(page).toMatch(/<details class="ui-how"><summary>Connection details/); expect(html({ host: null, enabled: false, state: 'off' })).toMatch(/<details class="ui-how" open=""><summary>Connection details/);
    expect(html({})).toMatch(/<details class="ui-how" open=""><summary>What they can and cannot do/); expect(page).toMatch(/<details class="ui-how"><summary>What they can and cannot do/); expect(page).toContain('Leave out projects with patient, client or other regulated information');
  });
  it('lists the accounts by name only once the person keeps an assistant to some', () => {
    expect(html({ assistants: [claude] })).toContain('Only agents on the accounts I choose'); expect(html({ assistants: [claude] })).not.toContain('Work (Claude Code, Codex)');
    const page = html({ assistants: [{ ...claude, accounts: ['w1', 'w2'] }] }); expect(page).toMatch(/Work \(Claude Code, Codex\)/); expect(page).toContain('Default (Codex)'); expect(page).toContain('not told of agents on any other account');
  });
  it('shows a request whole, with what the agent may do', () => {
    const ask = { id: 'q', assistant: 'Claude', kind: 'message' as const, project: 'app', channel: 'Fix <it>', agent: 'Codex', account: 'Work', level: 'Full access', full: true, state: 'idle', text: `first\n${'x'.repeat(3900)}end`, at: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() };
    const card = renderToStaticMarkup(<AskCard ask={ask} decide={async () => {}} />); expect(card).toContain('Claude wants to message “Fix &lt;it&gt;”'); expect(card).toContain('xend'); expect(card).toContain('Codex · Work account · app'); expect(card).toContain('Full access: it acts without asking you'); expect(card).toMatch(/Don’t send<\/button>.*>Send<\/button>/); expect(card).toContain('10 more minutes'); expect(card).toContain('What it wrote, 3,909 characters: read it to the end'); expect(card.match(/disabled=""/g)).toHaveLength(2);
  });
  it('says why it cannot be used where the key cannot be encrypted', () => { expect(html({ canEncrypt: false, publicKey: null })).toContain('cannot encrypt'); expect(html({ canEncrypt: false, publicKey: null })).not.toContain('Set up the connector'); });
  it('offers Pause while on, says Paused and Resume while off, and asks again after an update that shows more', () => {
    expect(html({ assistants: [claude] })).toMatch(/Pause<\/button>/); const paused = html({ enabled: false, state: 'off', assistants: [claude] }); expect(paused).toContain('>Paused<'); expect(paused).toContain('Resume</button>'); expect(paused).not.toMatch(/Pause<\/button>/);
    expect(html({ enabled: false, state: 'off' })).toContain('Connect Trace to the relay</button>'); expect(html({ enabled: false, state: 'off', widened: true, assistants: [claude] })).toContain('stays off until you turn it on');
  });
  it('shows the log in words, with why a call was refused', () => {
    const page = html({ log: [{ at: new Date().toISOString(), assistant: 'Claude', tool: 'read_channel', channel: 'Fix <it>', result: 'ok' }, { at: new Date().toISOString(), assistant: 'Claude', tool: 'odd', channel: null, result: 'TOOL' }, { at: new Date().toISOString(), assistant: 'Claude', tool: 'send_message', channel: 'A', result: 'declined' }] }); expect(page).toContain('message to “A” (you said no)');
    expect(page).toContain('Claude: read “Fix &lt;it&gt;”'); expect(page).toContain('odd (refused: no such tool)'); expect(html({})).not.toContain('What they asked for');
  });
  it('is named in the status bar only while an assistant could be reading', () => {
    expect(connectorNote({ ...base, assistants: [claude, { ...claude, name: 'ChatGPT', projects: [] }] })).toContain('Claude can read the agents in 1 project; ChatGPT can read nothing yet');
    expect(connectorNote({ ...base, assistants: [{ ...claude, projects: ['/work/app', '/b'], control: ['/b'], unasked: [{ directory: '/b', until: '', full: false }] }] })).toContain('Claude can control the agents in 1 project (without asking you in some) and read the agents in 1 project');
    expect(connectorNote({ ...base, assistants: [{ ...claude, control: ['/work/app'], alone: true }] })).toContain('Claude can control the agents in 1 project (without asking you)');
    for (const change of [{}, { assistants: [claude], state: 'off' as const }, { assistants: [claude], preview: false }]) expect(connectorNote({ ...base, ...change })).toBeNull(); expect(connectorNote(null)).toBeNull();
  });
});
