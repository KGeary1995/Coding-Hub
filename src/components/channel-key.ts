import { MAC } from './platform';

/** The channel shortcut as the person presses it on this computer: Option types characters on a Mac, so it uses Cmd there. */
export const CHANNEL_KEYS = MAC ? 'Cmd+1–9' : 'Alt+1–9';

/** One channel's key for a hint ("Alt 3", "Cmd 3" on a Mac); none from the tenth on, which has no digit of its own. */
export const channelKeyHint = (channel: number, mac = MAC) => channel <= 9 ? `${mac ? 'Cmd' : 'Alt'} ${channel}` : undefined;

/**
 * The channel (0 for the first) a key press focuses, or null. Alt+1–9 on Windows and Linux; Cmd+1–9 on a Mac, where
 * Option+digit types characters (# on a UK keyboard, [ ] | { on a German one) that must reach the terminal or field.
 * Top-row digits only: Alt+numpad digits are Windows character entry (Alt+0169).
 */
export function channelKey(event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'code'>, mac = MAC): number | null {
  if (!/^Digit[1-9]$/.test(event.code)) return null;
  const pressed = mac ? event.metaKey && !event.altKey && !event.ctrlKey : event.altKey && !event.ctrlKey && !event.metaKey;
  return pressed ? Number(event.code.slice(5)) - 1 : null;
}
