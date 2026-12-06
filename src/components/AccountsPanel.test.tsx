import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SameAccountWarning } from './AccountsPanel';

describe('profiles on one Claude account', () => {
  it('names the profiles and the account, and says how to sign one in to another account', () => {
    const html = renderToStaticMarkup(<SameAccountWarning groups={[{ email: 'me@example.com', organization: 'Mine', names: ['Personal', 'Work'] }]} />);
    expect(html).toContain('Personal and Work are signed in to the same Claude account'); expect(html).toContain('(me@example.com, Mine)');
    expect(html).toContain('share its limits'); expect(html).toContain('Reconnect Claude profile');
  });
  it('shows nothing when every profile has an account of its own', () => {
    expect(renderToStaticMarkup(<SameAccountWarning groups={[]} />)).toBe('');
  });
});
