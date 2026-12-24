/**
 * The least contrast xterm gives a terminal's text (`minimumContrastRatio`): WCAG's 4.5:1 while Higher contrast is on
 * (Settings → Appearance and keyboard), else 1, which leaves each CLI's own colours as it chose them.
 */
let high = false; const listeners = new Set<(ratio: number) => void>();
export const terminalContrast = () => high ? 4.5 : 1;
export function setTerminalContrast(on: boolean) { if (high === on) return; high = on; for (const listener of listeners) listener(terminalContrast()); }
export function onTerminalContrast(listener: (ratio: number) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
