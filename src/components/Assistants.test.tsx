import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectorStatus } from '../../shared/connector';
import { connectorNote } from '../state/connector-store';
import { AssistantsView } from './Assistants';
import { AskCard } from './shell/AssistantAsks';

const base: ConnectorStatus = { preview: true, canEncrypt: true, enabled: true, widened: false, log: [], asks: [], host: 'trace.me.workers.dev', publicKey: 'KEY=', state: 'connected', problem: null, signIn: null, accounts: [{ id: 'default-codex', name: 'Default', engine: 'codex', agent: 'Codex' }, { id: 'w1', name: 'Work', engine: 'claude', agent: 'Claude Code' }, { id: 'w2', name: 'Work', engine: 'codex', agent: 'Codex' }], assistants: [], projects: [{ directory: '/work/app', name: 'app', refusal: null }, { directory: '/home', name: 'home', refusal: 'This folder holds sign-ins.' }] };
const html = (change: Partial<ConnectorStatus>) => renderToStaticMarkup(<AssistantsView status={{ ...base, ...change }} ask={async () => {}} />);

describe('the Assistants card', () => {
  const claude = { id: 'a', name: 'Claude', domain: 'claude.ai', added: new Date().toISOString(), lastUsed: null, control: [] as string[], unasked: [] as { directory: string; until: string; full: boolean }[], full: false, accounts: null as string[] | null, projects: ['/work/app'] };
  it('shows the address to add, and the code only while sign-in is open', () => {
    expect(html({})).toContain('https://trace.me.workers.dev/mcp'); expect(html({})).not.toContain('Sign-in code');
    expect(html({ signIn: { code: '12345678', expiresAt: new Date(Date.now() + 60_000).toISOString() } })).toContain('1234 5678');
  });
  it('shows an assistant with every project off at first, and a refused folder that cannot be turned on', () => {
    const page = html({ assistants: [{ id: 'a', name: 'Claude', domain: 'claude.ai', added: new Date().toISOString(), lastUsed: null, control: [], unasked: [], full: false, accounts: null, projects: [] }] });
    expect(page).toContain('It sees nothing yet'); expect(page).toContain('This folder holds sign-ins.'); expect(page.match(/<option value="off" selected="">/g)).toHaveLength(2); expect(page).toMatch(/aria-label="home: what Claude may do" disabled=""/); expect(page).not.toContain('Don’t ask me');
  });
  it('offers a week without asking only where it may control, and lets a folder that left the list be turned off', () => {
    const open = html({ assistants: [{ ...claude, control: ['/work/app'], projects: ['/work/app', '/gone/old'], unasked: [{ directory: '/work/app', until: new Date(Date.now() + 86_400_000).toISOString(), full: false }] }] });
    expect(open).toMatch(/aria-checked="true"[\s\S]*Don’t ask me in app for 7 days/); expect(open).toContain('Until '); expect(open).toContain('<strong>old</strong>'); expect(open).not.toMatch(/old: what Claude may do" disabled/); expect(open).toContain('May act on agents with Full access');
    expect(html({ assistants: [{ ...claude, ended: true }] })).toContain('Its 90 days are over');
  });
  it('offers not to be asked for Full access only on top of both other switches, and says what that gives up', () => {
    const live = (full: boolean) => [{ directory: '/work/app', until: new Date(Date.now() + 86_400_000).toISOString(), full }]; const page = (more: object) => html({ assistants: [{ ...claude, control: ['/work/app'], ...more }] }); const offer = 'Don’t ask me for agents with Full access in app either';
    expect(page({ full: true })).not.toContain(offer); expect(page({ unasked: live(false) })).not.toContain(offer); expect(page({ full: true, unasked: live(false) })).toMatch(/aria-checked="false"[^>]*>(?:(?!aria-checked)[\s\S])*Don’t ask me for agents with Full access/); expect(page({ full: true, unasked: live(false) })).toContain('Agents with Full access still ask you');
    expect(page({ full: true, unasked: live(true) })).not.toContain('Agents with Full access still ask you'); expect(page({ full: true, unasked: live(true) })).toContain('nothing stands between');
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
    for (const change of [{}, { assistants: [claude], state: 'off' as const }, { assistants: [claude], preview: false }]) expect(connectorNote({ ...base, ...change })).toBeNull(); expect(connectorNote(null)).toBeNull();
  });
});
