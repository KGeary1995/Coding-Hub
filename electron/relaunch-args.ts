/**
 * The arguments Trace starts again with (app.relaunch): its own, with --hidden only when it is to start hidden in the
 * tray. app.relaunch() with none reuses the current ones, so a Trace started hidden (at sign-in, by the start service)
 * came back hidden after a Restart from its open window, or after being opened again while it quit.
 */
export function relaunchArgs(argv: readonly string[], hidden: boolean): string[] {
  return [...argv.slice(1).filter((arg) => arg !== '--hidden'), ...(hidden ? ['--hidden'] : [])];
}
