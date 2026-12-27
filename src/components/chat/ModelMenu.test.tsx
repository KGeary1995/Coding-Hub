import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ModelMenu } from './ModelMenu';

const button = (live: { model: string | null; effort?: string; later?: boolean }, busy: boolean, engine: 'claude' | 'codex' = 'codex') => renderToStaticMarkup(<ModelMenu sessionId="s" config={engine === 'codex' ? { engine, model: '', reasoningEffort: null, sandbox: 'workspace-write' } as never : { engine, model: '' } as never} directory={null} live={live} running busy={busy} disabled={false} onError={() => {}} />);

describe('the model beside the message box', () => {
  it('says a choice waits for the next message while the reply under way goes on without it, and only then', () => {
    const waiting = button({ model: 'gpt-6.2-sol', effort: 'Low', later: true }, true); expect(waiting).toContain('GPT-6.2 Sol'); expect(waiting).toContain('from your next message</small>'); expect(waiting).toMatch(/aria-describedby="([^"]+)".*id="\1"/s);
    expect(button({ model: 'gpt-6.2-sol', later: true }, false)).not.toContain('</small>'); expect(button({ model: 'gpt-6.2-sol' }, true)).not.toContain('chat-model-when');
  });
  it('tells Claude’s model from its effort in its tip', () => expect(button({ model: 'claude-opus-5-6' }, false, 'claude')).toContain('Another model applies from its next step, another effort from your next message.'));
});
