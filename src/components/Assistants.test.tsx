import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectorStatus } from '../../shared/connector';
import { connectorNote } from '../state/connector-store';
import { AssistantsView } from './Assistants';

const base: ConnectorStatus = { preview: true, canEncrypt: true, enabled: true, widened: false, log: [], host: 'trace.me.workers.dev', publicKey: 'KEY=', state: 'connected', problem: null, signIn: null, assistants: [], projects: [{ directory: '/work/app', name: 'app', refusal: null }, { directory: '/home', name: 'home', refusal: 'This folder holds sign-ins.' }] };
const html = (change: Partial<ConnectorStatus>) => renderToStaticMarkup(<AssistantsView status={{ ...base, ...change }} ask={async () => {}} />);

describe('the Assistants card', () => {
  it('shows the address to add, and the code only while sign-in is open', () => {
    expect(html({})).toContain('https://trace.me.workers.dev/mcp'); expect(html({})).not.toContain('Sign-in code');
    expect(html({ signIn: { code: '12345678', expiresAt: new Date(Date.now() + 60_000).toISOString() } })).toContain('1234 5678');
  });
  it('shows an assistant with every project off at first, and a refused folder that cannot be turned on', () => {
    const page = html({ assistants: [{ id: 'a', name: 'Claude', domain: 'claude.ai', added: new Date().toISOString(), lastUsed: null, projects: [] }] });
    expect(page).toContain('It sees nothing yet'); expect(page).not.toContain('Connect Trace to the relay</label></span><span class="ui-switch-line"><button type="button" role="switch" aria-checked="true"'); expect(page).toContain('This folder holds sign-ins.'); expect(page.match(/aria-checked="false"/g)).toHaveLength(2);
  });
  it('says why it cannot be used where the key cannot be encrypted', () => { expect(html({ canEncrypt: false, publicKey: null })).toContain('cannot encrypt'); expect(html({ canEncrypt: false, publicKey: null })).not.toContain('Set up the connector'); });
  const claude = { id: 'a', name: 'Claude', domain: 'claude.ai', added: new Date().toISOString(), lastUsed: null, projects: ['/work/app'] };
  it('offers Pause while on, says Paused and Resume while off, and asks again after an update that shows more', () => {
    expect(html({ assistants: [claude] })).toMatch(/Pause<\/button>/); const paused = html({ enabled: false, state: 'off', assistants: [claude] }); expect(paused).toContain('>Paused<'); expect(paused).toContain('Resume</button>'); expect(paused).not.toMatch(/Pause<\/button>/);
    expect(html({ enabled: false, state: 'off' })).toContain('Connect Trace to the relay</button>'); expect(html({ enabled: false, state: 'off', widened: true, assistants: [claude] })).toContain('stays off until you turn it on');
  });
  it('shows the log in words, with why a call was refused', () => {
    const page = html({ log: [{ at: new Date().toISOString(), assistant: 'Claude', tool: 'read_channel', channel: 'Fix <it>', result: 'ok' }, { at: new Date().toISOString(), assistant: 'Claude', tool: 'odd', channel: null, result: 'TOOL' }] });
    expect(page).toContain('Claude: read “Fix &lt;it&gt;”'); expect(page).toContain('odd (refused: no such tool)'); expect(html({})).not.toContain('What they asked for');
  });
  it('is named in the status bar only while an assistant could be reading', () => {
    expect(connectorNote({ ...base, assistants: [claude, { ...claude, name: 'ChatGPT', projects: [] }] })).toContain('Claude can read the agents in 1 project; ChatGPT can read nothing yet');
    for (const change of [{}, { assistants: [claude], state: 'off' as const }, { assistants: [claude], preview: false }]) expect(connectorNote({ ...base, ...change })).toBeNull(); expect(connectorNote(null)).toBeNull();
  });
});
