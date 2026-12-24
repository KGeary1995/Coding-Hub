import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { controlNotice, ControlNoticeCard, resetControlNotice } from './ControlNotice';

afterEach(() => resetControlNotice());
describe('the notice of what another computer did here', () => {
  it('is asked for once per window, as the host hands it out once', async () => {
    const ask = vi.fn(async () => ({ message: 'Restarted from Laptop.' }));
    expect(await controlNotice(ask)).toEqual({ message: 'Restarted from Laptop.' }); expect(await controlNotice(ask)).toEqual({ message: 'Restarted from Laptop.' }); expect(ask).toHaveBeenCalledOnce();
  });
  it('is nothing when there is none, or the host cannot say', async () => {
    expect(await controlNotice(async () => null)).toBeNull(); resetControlNotice();
    expect(await controlNotice(async () => { throw new Error('closing'); })).toBeNull();
  });
  it('shows the text as text, with a way to dismiss it', () => {
    const html = renderToStaticMarkup(<ControlNoticeCard text="Updated to 1.64.0 from <b>Laptop</b>." onDismiss={() => {}} />);
    expect(html).toContain('From another computer'); expect(html).toContain('Updated to 1.64.0 from &lt;b&gt;Laptop&lt;/b&gt;.'); expect(html).toContain('aria-label="Dismiss the notice from another computer"');
  });
});
