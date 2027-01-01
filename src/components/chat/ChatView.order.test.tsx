import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentConfig, Session } from '../../../shared/types';
import { ChatView } from './ChatView';
import { RemoteChat } from './RemoteChat';

/** The labels of the message box's row, in the order they are drawn. */
const row = (html: string) => [...html.slice(html.indexOf('class="chat-input-row"')).matchAll(/<(?:button|select|textarea)[^>]*aria-label="([^"]*)"/g)].map(([, label]) => label.split(':')[0]);
const session = (config: object, status: Session['status']) => ({ id: 's', runId: status === 'running' ? 'r' : null, title: 'Chat', status, config: { ...config, chat: true } as AgentConfig, binding: { mode: 'shared' }, tokens: {}, logs: [] }) as unknown as Session;

/* Drawn to text, so React says that layout effects do nothing. */
beforeAll(() => { const say = console.error; vi.spyOn(console, 'error').mockImplementation((...args) => { if (!String(args[0]).includes('useLayoutEffect')) say(...args); }); });

describe('the order of the buttons at the message box, the same as on the start screen', () => {
  it.each([['Claude', { engine: 'claude', model: '', thinking: {}, tokenLimits: {} }], ['Codex', { engine: 'codex', model: '', reasoningEffort: null }], ['Gemini', { engine: 'gemini', model: '' }]] as const)('%s: model, permissions, what opens something, the box, files, Send', (name, config) => {
    for (const status of ['idle', 'running'] as const) {
      const found = row(renderToStaticMarkup(<ChatView session={session(config, status)} />)).filter((label) => label !== 'Side question');
      expect(found, status).toEqual(['Model', 'Permissions', 'Round Table', `Message to ${name}`, 'Attach files', 'Send']);
    }
  });
  it('on another computer’s tab too, where the phone keeps its one + first', () => {
    const draw = (compact: boolean) => row(renderToStaticMarkup(<RemoteChat sessionId="s" runId="r" engine="claude" running compact={compact} send={async () => {}} />));
    expect(draw(false)).toEqual(['Message to Claude', 'Attach files or take a photo', 'Send']); expect(draw(true)).toEqual(['Attach or add an agent', 'Message to Claude', 'Send']);
  });
});
