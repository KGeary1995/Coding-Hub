/**
 * The phone's text size as a number (1 at the default), for the parts whose sizes are not the phone's own: the chat
 * (src/styles/chat.css, shared with the desktop) takes it as `--text-scale` (phone.css). It is read from --u, the unit
 * phone.css sizes its own type in, so the two always agree, Dynamic Type and the cap included (audit A5).
 */

/** The scale a measured 16-unit length gives, rounded so a redraw is not asked for a rounding difference. */
export function textScale(sixteenUnits: number): number {
  if (!Number.isFinite(sixteenUnits) || sixteenUnits <= 0) return 1;
  return Math.round((sixteenUnits / 16) * 100) / 100;
}

/** Measures the scale now and whenever it may have changed (iOS changes Dynamic Type while the app is away). */
export function followTextScale() {
  const probe = document.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:calc(16 * var(--u));height:0;';
  document.body.append(probe);
  const measure = () => { const scale = textScale(probe.getBoundingClientRect().width); const root = document.documentElement; if (root.style.getPropertyValue('--text-scale') !== String(scale)) root.style.setProperty('--text-scale', String(scale)); };
  measure();
  window.addEventListener('resize', measure); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') measure(); });
}
