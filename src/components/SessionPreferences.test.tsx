import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionPreferences } from './SessionPreferences';
import type { Session } from '../../shared/types';

describe('a channel’s name and budget alerts', () => {
  const session = { id: 's1', title: 'Implementation', status: 'running', config: { engine: 'claude', model: '', resumeId: '11111111-1111-4111-8111-111111111111' }, binding: { mode: 'workspace' } } as unknown as Session;
  // They sat inside the fieldset that locks launch settings, so a running channel could not be renamed or given an alert.
  it('stay open while the channel runs; only a fresh conversation next time, a launch setting, waits', () => {
    const html = renderToStaticMarkup(<SessionPreferences session={session} busy />);
    expect(html).toMatch(/<input aria-label="Channel name"[^>]*value="Implementation"/); expect(html.match(/<input[^>]*disabled/)).toBeNull();
    expect(html).toMatch(/<button type="button" class="quiet-button small" disabled="">Start a fresh conversation next time/);
    expect(renderToStaticMarkup(<SessionPreferences session={session} />)).toMatch(/<button type="button" class="quiet-button small">Start a fresh conversation next time/);
  });
});
