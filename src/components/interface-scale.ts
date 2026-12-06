import { MAC } from './platform';

/** Settings → Interface scale's sizes (%), smallest first; 100 is Trace as Windows' display scaling draws it. */
export const INTERFACE_SCALES = [80, 90, 100, 110, 125] as const;
export type ScaleStep = 'bigger' | 'smaller' | 'reset';

/**
 * What a zoom key asks of Interface scale, or null: Ctrl+= or Ctrl++ bigger, Ctrl+- smaller, Ctrl+0 back to 100% (Cmd on
 * a Mac), on the main keys or the number pad, read by the character the keyboard's layout gives. Ctrl+Shift+- is Ctrl+_,
 * which xterm sends to the CLI (^_, undo in Claude Code's prompt), so it is left alone, as is Ctrl+Alt (AltGr on Windows).
 */
export function zoomKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>, mac = MAC): ScaleStep | null {
  if (event.altKey || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return null;
  return event.key === '=' || event.key === '+' ? 'bigger' : event.key === '-' ? 'smaller' : event.key === '0' ? 'reset' : null;
}

/** The size a step goes to: the next one up or down, staying at 80% and 125%; a size not in the list starts from 100%. */
export function stepScale(scale: number, step: ScaleStep): number {
  if (step === 'reset') return 100;
  const at = INTERFACE_SCALES.indexOf(scale as typeof INTERFACE_SCALES[number]);
  const next = (at < 0 ? INTERFACE_SCALES.indexOf(100) : at) + (step === 'bigger' ? 1 : -1);
  return INTERFACE_SCALES[Math.min(Math.max(next, 0), INTERFACE_SCALES.length - 1)];
}

/**
 * Whether a zoom key pressed in `target` is Trace's. Not in a field the person types in, nor in another computer's
 * screen, whose keys are that computer's. A terminal is no field here: xterm sends the CLI nothing for Ctrl+=, Ctrl+-
 * or Ctrl+0 (xterm 6), and these keys resized Trace from a terminal before too (as Chromium's zoom, until 1.60.0).
 */
export function zoomKeyIsTrace(target: EventTarget | null): boolean {
  const element = target as Element | null; if (typeof element?.closest !== 'function') return true;
  if (element.closest('.linked-screen')) return false;
  if (element.closest('.xterm')) return true;
  const field = element.closest('input, textarea, [contenteditable="true"], [contenteditable=""]');
  return !field || (field.tagName === 'INPUT' && UNTYPED.has((field as HTMLInputElement).type));
}
/** Input types nobody types in (a checkbox, a slider, a button): a zoom key pressed on one is Trace's. */
const UNTYPED = new Set(['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image']);
