import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectorStatus } from '../../shared/connector';
import { AssistantsView } from './Assistants';

const base: ConnectorStatus = { preview: true, canEncrypt: true, enabled: true, host: 'trace.me.workers.dev', publicKey: 'KEY=', state: 'connected', problem: null, signIn: null, assistants: [], projects: [{ directory: '/work/app', name: 'app', refusal: null }, { directory: '/home', name: 'home', refusal: 'This folder holds sign-ins.' }] };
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
});
