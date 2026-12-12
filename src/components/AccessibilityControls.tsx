import { HelpTip } from './HelpTip';
import { Switch } from './Switch';
import { useEffect, useRef, useState } from 'react';
import { recordChange } from '../state/settings-section';
import { SavedNote } from './settings/SettingRows';
import { CircleAlert, Keyboard } from 'lucide-react';
import { jumpToChannel } from './shell/StatusBar';
import { openCommandMenu } from './CommandMenu';
import { channelsOf, useWorkspaceStore } from '../state/workspace-store';
import { CHANNEL_KEYS, channelKey } from './channel-key';
import { MOD_KEY } from './platform';
import { INTERFACE_SCALES, stepScale, zoomKey, zoomKeyIsTrace } from './interface-scale';
import { setScreenReaderChoice, setScreenReaderSystem } from '../state/screen-reader';
/** `screenReader`: terminals build xterm's accessibility tree even when the OS reports no screen reader (state/screen-reader.ts; absent before 1.71.0). */
export interface DisplaySettings { scale: number; density: 'comfortable' | 'compact'; contrast: boolean; screenReader?: boolean }
const defaults: DisplaySettings = { scale: 100, density: 'comfortable', contrast: false };
/** Until the person chooses, Higher contrast follows the system's own setting (macOS Increase contrast, a Windows contrast theme). */
const systemContrast = () => typeof matchMedia === 'function' && matchMedia('(prefers-contrast: more)').matches;
function load(): DisplaySettings { const unset = { ...defaults, contrast: systemContrast() }; try { const value = JSON.parse(localStorage.getItem('coding-hub-display') ?? 'null'); return value && (INTERFACE_SCALES as readonly number[]).includes(value.scale) && ['comfortable', 'compact'].includes(value.density) && typeof value.contrast === 'boolean' ? value : unset; } catch { return unset; } }
function apply(value: DisplaySettings) { document.documentElement.style.zoom = String(value.scale / 100); document.documentElement.style.setProperty('--display-scale', String(value.scale / 100)); document.documentElement.dataset.density = value.density; document.documentElement.dataset.contrast = value.contrast ? 'high' : 'normal'; setScreenReaderChoice(value.screenReader === true); }
/** Who hears of new display settings: the Settings card, which shows them, and the notice a zoom key raises (`byKey`). */
const listeners = new Set<(value: DisplaySettings, saved: boolean, byKey: boolean) => void>();
/** Applies display settings at once and keeps them in this Electron profile; `saved` false when they could not be kept. */
function store(next: DisplaySettings, byKey = false): boolean {
  apply(next); let saved = true; try { localStorage.setItem('coding-hub-display', JSON.stringify(next)); } catch { saved = false; }
  for (const listener of listeners) listener(next, saved, byKey);
  return saved;
}
/** The one display setting a change made, as Settings lists it. */
export function displayChange(before: DisplaySettings, next: DisplaySettings): { key: keyof DisplaySettings; label: string; shown: string } {
  return next.scale !== before.scale ? { key: 'scale', label: 'Interface scale', shown: `${next.scale}%` } : next.density !== before.density ? { key: 'density', label: 'Information density', shown: next.density === 'compact' ? 'Compact' : 'Comfortable' } : next.contrast !== before.contrast ? { key: 'contrast', label: 'Higher contrast', shown: next.contrast ? 'On' : 'Off' } : { key: 'screenReader', label: 'Screen reader support in terminals', shown: next.screenReader ? 'On' : 'Off' };
}
/** Undo of one display setting: only that one goes back, on top of the settings now (a later change to another stays). */
export const undoDisplay = (now: DisplaySettings, before: DisplaySettings, key: keyof DisplaySettings): DisplaySettings => ({ ...now, [key]: before[key] });
export function useAccessibility() {
  useEffect(() => {
    apply(load());
    // The OS's screen reader turns terminals' accessibility tree on by itself, without a setting (host.onScreenReader).
    const stopScreenReader = window.codingHub?.onScreenReader?.(setScreenReaderSystem);
    const handler = (event: KeyboardEvent) => {
      // Keys typed into another computer's screen are that computer's: this listener runs first (capture, on the window),
      // so it took Ctrl+Shift+F, F1 and Alt+1–8 and its page change closed the screen (before 1.31.1).
      if (event.target instanceof Element && event.target.closest('.linked-screen')) return;
      // Ctrl+=, Ctrl+- and Ctrl+0 (Cmd on a Mac) step Interface scale, which is kept, instead of Chromium's zoom, which
      // was not (the menu has no zoom from 1.60.0); never while the person types in a field (interface-scale.ts).
      const step = zoomKey(event);
      if (step && zoomKeyIsTrace(event.target)) { event.preventDefault(); event.stopPropagation(); const current = load(); store({ ...current, scale: stepScale(current.scale, step) }, true); return; }
      // Alt+Shift+Left/Right moves the focused channel's tile, as dragging its handle does (WCAG 2.1.1; Move earlier/later on the tile).
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.target instanceof Element) {
        const tile = event.target.closest<HTMLElement>('[data-session]'); const id = tile?.dataset.session;
        if (id && !useWorkspaceStore.getState().focusedSessionId) { event.preventDefault(); event.stopPropagation(); useWorkspaceStore.getState().moveTile(id, event.key === 'ArrowLeft' ? -1 : 1); return; }
      }
      const channel = channelKey(event);
      if (channel !== null) {
        const state = useWorkspaceStore.getState(); const session = channelsOf(state.sessions)[channel];
        if (session) {
          // As Answer on a notice does (its key hint is this shortcut): the workspace, the channel isolated if another is, its grid scrolled to the tile.
          event.preventDefault(); event.stopPropagation(); jumpToChannel(session.id);
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); event.stopPropagation(); openCommandMenu('files'); }
      // F6 in a channel leaves its terminal or chat for the tile's own buttons: Tab in a terminal goes to the CLI, so this
      // is the way out that is not a jump elsewhere (WCAG 2.1.2).
      if (event.key === 'F6' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.target instanceof Element) {
        const head = event.target.closest('.session-tile')?.querySelector<HTMLElement>('.tr-tile-head button:not(:disabled)');
        if (head) { event.preventDefault(); event.stopPropagation(); head.focus(); return; }
      }
      if (event.key === 'F1') { event.preventDefault(); event.stopPropagation(); useWorkspaceStore.getState().setView('help'); }
    };
    window.addEventListener('keydown', handler, true); return () => { window.removeEventListener('keydown', handler, true); stopScreenReader?.(); };
  }, []);
}
/** The size a zoom key set, for a moment among the notices: the keys work anywhere, and Settings may be closed. */
export function ScaleNotice() {
  const [notice, setNotice] = useState<{ scale: number; saved: boolean } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hear = (next: DisplaySettings, saved: boolean, byKey: boolean) => { if (!byKey) return; setNotice({ scale: next.scale, saved }); clearTimeout(timer); timer = setTimeout(() => setNotice(null), 2500); };
    listeners.add(hear); return () => { listeners.delete(hear); clearTimeout(timer); };
  }, []);
  if (!notice) return null;
  return <article className="tr-toast" aria-label="Interface scale">
    <header><strong>Interface scale {notice.scale}%</strong></header>
    <p>{notice.saved ? `Kept, as in Settings → Appearance and keyboard. ${MOD_KEY}+0 goes back to 100%.` : 'Applies now but could not be saved.'}</p>
  </article>;
}
export function AccessibilityControls() {
  const [value, setValue] = useState(load); const [error, setError] = useState('');
  // A zoom key changes the scale while Settings is open too.
  useEffect(() => { const hear = (next: DisplaySettings, saved: boolean) => { setValue(next); setError(saved ? '' : 'Display settings apply now but could not be saved.'); }; listeners.add(hear); return () => { listeners.delete(hear); }; }, []);
  // Each change says Saved in the card's head and goes in Settings' list of changes, with an Undo that puts it back.
  const [saved, setSaved] = useState(false); const timer = useRef<number | undefined>(undefined); useEffect(() => () => window.clearTimeout(timer.current), []);
  const update = (next: DisplaySettings) => {
    const before = value; const { key, label, shown } = displayChange(before, next);
    // Saved only when it was kept (the listener says so otherwise); Undo puts back this one setting.
    if (!store(next)) return; setSaved(true); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setSaved(false), 2500);
    recordChange(label, shown, async () => { if (!store(undoDisplay(load(), before, key))) throw new Error('Display settings could not be saved.'); });
  };
  return <article className="storage-card ui-card settings-card"><div className="ui-card-head"><Keyboard aria-hidden="true" /><h3>Display and keyboard</h3><HelpTip label="Help: display on a small window" text="On small windows, lower the scale or use compact density." /><SavedNote shown={saved} /></div>
    <div className="settings-fields"><label className="ui-field">Interface scale<select aria-label="Interface scale" value={value.scale} onChange={(e) => update({ ...value, scale: Number(e.target.value) })}>{INTERFACE_SCALES.map((scale) => <option key={scale} value={scale}>{scale}%</option>)}</select></label><label className="ui-field">Information density<select aria-label="Information density" value={value.density} onChange={(e) => update({ ...value, density: e.target.value as DisplaySettings['density'] })}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label><span className="ui-switch-line"><Switch id="higher-contrast" checked={value.contrast} onChange={(on) => update({ ...value, contrast: on })} /><label htmlFor="higher-contrast">Higher contrast</label></span><span className="ui-switch-line"><Switch id="screen-reader-terminals" checked={value.screenReader === true} onChange={(on) => update({ ...value, screenReader: on })} describedBy="screen-reader-terminals-hint" /><label htmlFor="screen-reader-terminals">Screen reader support in terminals</label></span></div>
    <p className="ui-hint" id="screen-reader-terminals-hint">Lets a screen reader read what agents write in terminal channels. On by itself while the computer reports a screen reader.</p>
    <p className="ui-hint">These apply at once and stay in this Electron profile. Terminal font size is below.</p>{error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
    <dl className="settings-facts settings-keys" aria-label="Keyboard shortcuts"><dt><kbd>{CHANNEL_KEYS}</kbd></dt><dd>Focuses a channel</dd><dt><kbd>F1</kbd></dt><dd>Opens help</dd><dt><kbd>F6</kbd></dt><dd>In a channel, leaves its terminal or chat for the channel's buttons</dd><dt><kbd>{MOD_KEY}+=</kbd> <kbd>{MOD_KEY}+-</kbd></dt><dd>Makes all of Trace bigger or smaller (Interface scale); <kbd>{MOD_KEY}+0</kbd> goes back to 100%</dd><dt><kbd>{MOD_KEY}+Shift+F</kbd></dt><dd>Searches files, notes and rules from the command field</dd><dt><kbd>{MOD_KEY}+Shift+P</kbd></dt><dd>Opens commands</dd><dt><kbd>Tab</kbd></dt><dd>Follows keyboard focus; inside a terminal it passes to the CLI</dd><dt><kbd>Alt+Shift+←</kbd> <kbd>Alt+Shift+→</kbd></dt><dd>Moves the focused channel’s tile earlier or later</dd></dl></article>;
}
