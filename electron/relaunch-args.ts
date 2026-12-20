/**
 * The arguments Trace starts again with (app.relaunch): its own, with --hidden only when it is to start hidden in the
 * tray. app.relaunch() with none reuses the current ones, so a Trace started hidden (at sign-in, by the start service)
 * came back hidden after a Restart from its open window, or after being opened again while it quit.
 */
/**
 * A Trace that started hidden: it waits in the tray; with no tray icon (closing to the tray off) its window shows, except
 * after Windows' install on the person's quit (`quiet`), where it waits minimized on the taskbar: never running with
 * nothing to show it is there (the owner's decision, 2026-12-07), and not in front of a person who had quit it.
 */
export function hiddenStartWindow(tray: boolean, quiet: boolean): 'tray' | 'show' | 'minimized' {
  return tray ? 'tray' : quiet ? 'minimized' : 'show';
}
export function relaunchArgs(argv: readonly string[], hidden: boolean): string[] {
  return [...argv.slice(1).filter((arg) => arg !== '--hidden'), ...(hidden ? ['--hidden'] : [])];
}
