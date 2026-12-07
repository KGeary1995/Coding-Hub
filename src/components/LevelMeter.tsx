import { limitLevel } from '../state/plan-limits-store';

/**
 * A level against a known limit, as a segmented meter (docs/design/midnight/README.md, section 3: `.ui-level`): the lit
 * segments take the level's colour, green, orange from 75% and red from 90% (`limitLevel`, as the plan limits' numbers
 * turn). A segment lights once the level reaches into it, so the meter never reads lower than its number. `percent` may
 * pass 100; the meter is then full and its value text says how far over it is.
 *
 * Draw one only where there is a limit (AGENTS.md, rule 7): a level with no window (Claude Code's context) is a count,
 * never a meter. `label` names it for a screen reader (`role="meter"`); `decorative` hides it instead, where the words
 * beside it already say the level (the status bar's plan chips).
 */
export function LevelMeter({ percent, label, segments = 10, decorative = false, className = '' }: { percent: number; label?: string; segments?: number; decorative?: boolean; className?: string }) {
  const value = Math.max(0, Number.isFinite(percent) ? percent : 0);
  const lit = Math.min(segments, Math.ceil((value / 100) * segments - 1e-9));
  const rounded = Math.round(value);
  const meter = decorative ? { 'aria-hidden': true } : { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(100, rounded), 'aria-valuetext': `${rounded}%` };
  return <span className={`ui-level ${limitLevel(value)}${className ? ` ${className}` : ''}`} {...meter}>
    {Array.from({ length: segments }, (_, index) => <i key={index} className={index < lit ? 'on' : undefined} />)}
  </span>;
}
