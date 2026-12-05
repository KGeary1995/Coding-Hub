import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { IdleCompact, idleCompactDue, idleCompactKept } from './IdleCompact';

const HOUR = 60 * 60 * 1000;
const usage = (used: number, minutesAgo: number) => ({ timestamp: new Date(Date.now() - 3 * HOUR).toISOString(), lastReply: new Date(Date.now() - minutesAgo * 60_000).toISOString(), context: { used, limit: 0 } }) as never;

describe('offering to compact a long chat left idle (T3 Code’s idle compaction)', () => {
  it('offers it only past 200k tokens and an hour after the last reply', () => {
    const now = Date.parse('2026-12-03T12:00:00Z'); const at = (ms: number) => new Date(now - ms).toISOString();
    expect(idleCompactDue({ lastReply: at(HOUR), context: { used: 250_000, limit: 0 } }, now)).toBe(true);
    expect(idleCompactDue({ lastReply: at(HOUR - 60_000), context: { used: 250_000, limit: 0 } }, now)).toBe(false);
    expect(idleCompactDue({ lastReply: at(2 * HOUR), context: { used: 200_000, limit: 0 } }, now)).toBe(false);
    expect(idleCompactDue({ lastReply: 'never', context: { used: 900_000, limit: 0 } }, now)).toBe(false);
    expect(idleCompactDue({ context: { used: 900_000, limit: 0 } }, now)).toBe(false);
    expect(idleCompactDue(undefined, now)).toBe(false);
  });
  it('counts the hour from the last reply, not from when the chat started (2026-12-04)', () => {
    // A chat started three hours ago that replied five minutes ago is not idle.
    expect(renderToStaticMarkup(<IdleCompact sessionId="s" runId="r" usage={usage(312_000, 5)} />)).toBe('');
  });
  it('keeps Keep for the channel when the chat view is drawn again (a maximised tile, another page)', () => {
    const idle = usage(312_000, 90) as unknown as { lastReply: string };
    idleCompactKept.set('kept', `r:${idle.lastReply}`);
    expect(renderToStaticMarkup(<IdleCompact sessionId="kept" runId="r" usage={idle as never} />)).toBe('');
    // A later reply, or another run, is offered again.
    expect(renderToStaticMarkup(<IdleCompact sessionId="kept" runId="r2" usage={idle as never} />)).toContain('>Keep</button>');
    idleCompactKept.delete('kept');
  });
  it('says how long the conversation is and offers Compact or Keep', () => {
    const html = renderToStaticMarkup(<IdleCompact sessionId="s" runId="r" usage={usage(312_000, 90)} />);
    expect(html).toContain('This conversation is long (312k tokens) and has been idle for over an hour.');
    expect(html).toContain('>Compact</button>'); expect(html).toContain('>Keep</button>');
    expect(renderToStaticMarkup(<IdleCompact sessionId="s" runId="r" usage={usage(312_000, 10)} />)).toBe('');
  });
});
