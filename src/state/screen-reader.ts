/**
 * Whether terminals build xterm's accessibility tree (`screenReaderMode`), so a screen reader can read a channel's output:
 * on when the person turns on Screen reader support (Settings → Appearance and keyboard), or when the OS reports a screen
 * reader (Electron's accessibility support, host.onScreenReader). Off otherwise: the tree costs work on every line written.
 */
let chosen = false; let system = false; const listeners = new Set<(on: boolean) => void>();
export const screenReaderOn = () => chosen || system;
const tell = () => { const on = screenReaderOn(); for (const listener of listeners) listener(on); };
export function setScreenReaderChoice(on: boolean) { if (chosen === on) return; chosen = on; tell(); }
export function setScreenReaderSystem(on: boolean) { if (system === on) return; system = on; tell(); }
export function onScreenReader(listener: (on: boolean) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
