import { useActivityStore, ACTIVITY_WINDOW } from '../../state/activity-store';
import type { ChannelState } from '../../state/channel-state';
import { limitLevel } from '../../../shared/plan-limits';
import { TRACE_HEIGHT, TRACE_WIDTH, tracePath } from '../../state/trace';
import type { ChannelEngine } from '../../../shared/types';
import { compact } from '../shell/StatusBar';
import { Coins, Gauge } from 'lucide-react';
import { LevelMeter } from '../LevelMeter';

const EMPTY: readonly number[] = Array(ACTIVITY_WINDOW).fill(0);
/** Seconds with no output after which a trace is drawn faint: what it shows is past, and the channel is quiet now. */
export const RESTING_SECONDS = 15;
/**
 * A trace's look: 'quiet' (no output in its two minutes: not drawn), 'resting' (output earlier, none in the last
 * RESTING_SECONDS: drawn faint, so an old burst is not read as work now; audit 1.72, F17) or 'live'.
 */
export function traceState(samples: readonly number[]): 'quiet' | 'resting' | 'live' {
  if (!samples.some((sample) => sample > 0)) return 'quiet';
  return samples.slice(-RESTING_SECONDS).some((sample) => sample > 0) ? 'live' : 'resting';
}

/**
 * The channel's footer: at the left its context (or the channel's budget) as a level meter with its share, which turn
 * orange from 75% and red from 90%, or only the amount where the CLI reports no window (AGENTS.md, rule 7), and the channel's tokens today; at the right terminal output over the last two
 * minutes as a small trace with its rate. The trace is real output only; the state shows in its colour (set in tile.css
 * from the tile's state), never in invented data. `limitName` names what the meter measures ("Budget" when it falls
 * back to the channel's budget), and a chat channel (`chat`) has no trace: it has no terminal output, so the trace read
 * "0 chars/s" through every reply; its state badge says it is working. `tokens` is null while a channel's usage is not
 * measured (a Gemini CLI channel before its first request is read): that is drawn as "—", and 0 is a counted zero.
 * Gemini CLI reports no context window, so its footer has the tokens and no context.
 *
 * `place` 'head': the same numbers in the tile's header (the owner's choice of 2026-11-25, for the terminal's room), in short
 * (no labels, "today" for "tokens today", the rate in the trace's tooltip). Which of the two shows follows the tile's
 * width (tile.css). Plain words first (1.72; "tok" and "ctx" until then): an amount in context reads "145k in context",
 * drawn quieter than a share so it is not taken for one, and the technical detail is in the tooltip. A trace with no
 * output in its two minutes is not drawn: a flat line read as an empty field.
 */
export function ScopeStrip({ sessionId, state, engine, limit, limitLabel, limitName = 'Context', chat = false, tokens, tokensTitle = 'New tokens in this channel today', contextUsed, place = 'foot' }: { sessionId: string; state: ChannelState; engine: ChannelEngine; limit: number | null; limitLabel: string; limitName?: 'Context' | 'Budget'; chat?: boolean; tokens?: number | null; tokensTitle?: string; place?: 'head' | 'foot'; contextUsed?: number | null }) {
  const samples = useActivityStore((store) => store.samples[sessionId]) ?? EMPTY;
  const rate = samples.at(-1) ?? 0;
  const percent = limit === null ? 0 : limit * 100;
  const head = place === 'head';
  const trace = traceState(samples);
  return <div className={`tr-scope tr-tile-foot state-${state} ${head ? 'in-head' : 'in-foot'}`}>
    {engine !== 'shell' && <>
      {/* With a share to show, the meter carries the name ("Context 13%") and the label is for the eye only; without one
          there is no meter (an empty track read as 0%), and the label is the name of the amount. */}
      {limit !== null ? <span className="tr-foot-item" title={limitLabel}><Gauge size={12} aria-hidden="true" /><span className="tr-foot-label" aria-hidden="true">{limitName}</span>
        <LevelMeter className="tr-scope-limit" percent={percent} segments={head ? 6 : 10} label={limitLabel} />
        <b className={`tr-foot-value ${limitLevel(percent)}`}>{Math.round(percent)}%</b></span>
        : contextUsed ? <span className="tr-foot-item" title={`${contextUsed.toLocaleString()} tokens in context. Claude Code does not report its context window, so Trace shows no share of it.`}><Gauge size={12} aria-hidden="true" /><b className="tr-foot-value amount">{compact(contextUsed)}</b><span className="tr-foot-ctx"> in context</span></span> : null}
      <span className="tr-foot-item" title={tokensTitle}><Coins size={12} aria-hidden="true" /><b className="tr-foot-value">{tokens === null ? '—' : compact(tokens ?? 0)}</b> {head ? 'today' : <><span className="tr-foot-long">tokens </span>today</>}</span>
    </>}
    {!chat && <><svg className={`tr-scope-plot ${trace === 'live' ? '' : trace}`} viewBox={`0 0 ${TRACE_WIDTH} ${TRACE_HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`Terminal output over the last two minutes${rate ? `, ${compact(rate)} characters in the last second` : trace === 'resting' ? `, none in the last ${RESTING_SECONDS} seconds` : ', quiet'}`}>
      <path className="tr-scope-trace" d={tracePath(samples)} />
    </svg>
    {!head && <span className="tr-scope-rate" title="Terminal output, characters per second">{compact(rate)} chars/s</span>}</>}
  </div>;
}
