import { HelpTip } from './HelpTip';
import { Switch } from './Switch';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { recordChange } from '../state/settings-section';
import { SavedNote } from './settings/SettingRows';
import { CircleAlert, Keyboard } from 'lucide-react';
import { jumpToChannel } from './shell/StatusBar';
import { openCommandMenu } from './CommandMenu';
import { channelsOf, useWorkspaceStore } from '../state/workspace-store';
import { CHANNEL_KEYS, channelKey } from './channel-key';
import { MOD_KEY } from './platform';
import { f6IsProgram, LEAVE_KEY, leavesAny, movePane } from './shell/pane-keys';
import { INTERFACE_SCALES, stepScale, zoomKey, zoomKeyIsTrace } from './interface-scale';
import { setScreenReaderChoice, setScreenReaderSystem } from '../state/screen-reader';
import { setTerminalContrast } from '../state/terminal-contrast';
/** `screenReader`: terminals build xterm's accessibility tree even when the OS reports no screen reader (state/screen-reader.ts; absent before 1.71.0). */
export interface DisplaySettings { scale: number; density: 'comfortable' | 'compact'; contrast: boolean; screenReader?: boolean }
const defaults: DisplaySettings = { scale: 100, density: 'comfortable', contrast: false };
/** Until the person chooses, Higher contrast follows the system's own setting (macOS Increase contrast, a Windows contrast theme). */
const systemContrast = () => typeof matchMedia === 'function' && matchMedia('(prefers-contrast: more)').matches;
function load(): DisplaySettings { const unset = { ...defaults, contrast: systemContrast() }; try { const value = JSON.parse(localStorage.getItem('coding-hub-display') ?? 'null'); return value && (INTERFACE_SCALES as readonly number[]).includes(value.scale) && ['comfortable', 'compact'].includes(value.density) && typeof value.contrast === 'boolean' ? value : unset; } catch { return unset; } }
function apply(value: DisplaySettings) { document.documentElement.style.zoom = String(value.scale / 100); document.documentElement.style.setProperty('--display-scale', String(value.scale / 100)); document.documentElement.dataset.density = value.density; document.documentElement.dataset.contrast = value.contrast ? 'high' : 'normal'; setScreenReaderChoice(value.screenReader === true); setTerminalContrast(value.contrast); }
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
/** The engine of the channel an element is in, by its tile. */
const sessionEngine = (element: Element) => { const id = element.closest<HTMLElement>('[data-session]')?.dataset.session; return id ? useWorkspaceStore.getState().sessions.find((session) => session.id === id)?.config.engine : undefined; };
export function useAccessibility() {
  useEffect(() => {
    apply(load());
    // The OS's screen reader turns terminals' accessibility tree on by itself, without a setting (host.onScreenReader).
    const stopScreenReader = window.codingHub?.onScreenReader?.(setScreenReaderSystem);
    const handler = (event: KeyboardEvent) => {
      // Keys typed into another computer's screen are that computer's: this listener runs first (capture, on the window),
      // so it took Ctrl+Shift+F, F1 and Alt+1–9 and its page change closed the screen (before 1.31.1).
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
      // F6 and Shift+F6 move between the sidebar, the channels and the status bar (shell/pane-keys.ts). In a terminal or
      // chat F6 first leaves it for its channel: Tab there goes to the CLI, so this is the way out (WCAG 2.1.2). In a shell's
      // or a custom program's terminal F6 is the program's (f6IsProgram); Ctrl+F6 (Cmd+F6 on a Mac) moves from anywhere, so it always leaves.
      if (event.key === 'F6' && !event.altKey && (!event.metaKey || leavesAny(event)) && event.target instanceof Element && (leavesAny(event) || !f6IsProgram(sessionEngine(event.target), Boolean(event.target.closest('.xterm')))) && movePane(event.target, event.shiftKey ? -1 : 1)) { event.preventDefault(); event.stopPropagation(); return; }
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
  // One setting per row, as every other card in Settings: its words beside a switch or over a list (2026-12-12; until then
  // the four sat in one line and the screen reader switch's words stood apart from it, under the line).
  const row = (id: string, label: string, hint: string, help: string, control: ReactNode, field = true) => <div className={`tr-setting ${field ? 'field' : 'switch'}`} data-setting={label} data-help={help} data-applies="At once">
    {!field && control}<div className="tr-setting-text"><div className="tr-setting-line"><label htmlFor={id}>{label}</label></div><p className="tr-setting-hint" id={`${id}-hint`}>{hint}</p>{field && <div className="tr-setting-control">{control}</div>}</div></div>;
  return <article className="storage-card ui-card settings-card tr-settings-card" aria-label="Display and keyboard"><div className="ui-card-head"><Keyboard aria-hidden="true" /><h3>Display and keyboard</h3><HelpTip label="Help: display on a small window" text="On small windows, lower the scale or use compact density." /><SavedNote shown={saved} /></div>
    <div className="tr-setting-rows">
      {row('interface-scale', 'Interface scale', 'How big Trace draws everything.', `Makes all of Trace bigger or smaller; ${MOD_KEY}+= and ${MOD_KEY}+- do the same anywhere, and ${MOD_KEY}+0 goes back to 100%.`, <select id="interface-scale" aria-label="Interface scale" aria-describedby="interface-scale-hint" value={value.scale} onChange={(e) => update({ ...value, scale: Number(e.target.value) })}>{INTERFACE_SCALES.map((scale) => <option key={scale} value={scale}>{scale}%</option>)}</select>)}
      {row('information-density', 'Information density', 'Compact sets rows and cards closer together.', 'Comfortable leaves more room around rows and cards; Compact fits more on a small window.', <select id="information-density" aria-label="Information density" aria-describedby="information-density-hint" value={value.density} onChange={(e) => update({ ...value, density: e.target.value as DisplaySettings['density'] })}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select>)}
      {row('higher-contrast', 'Higher contrast', 'Draws a frame round every card, row and control.', 'Raises the borders of controls and tiles and the dimmest marks.', <Switch id="higher-contrast" checked={value.contrast} onChange={(on) => update({ ...value, contrast: on })} describedBy="higher-contrast-hint" />, false)}
      {row('screen-reader-terminals', 'Screen reader support in terminals', 'Lets a screen reader read what agents write in terminal channels. On by itself while the computer reports a screen reader.', 'Terminal channels read out what agents write. Trace turns it on by itself while the computer reports a screen reader.', <Switch id="screen-reader-terminals" checked={value.screenReader === true} onChange={(on) => update({ ...value, screenReader: on })} describedBy="screen-reader-terminals-hint" />, false)}
      <div className="tr-setting block" data-setting="Keyboard shortcuts" data-help="Keys that work anywhere in Trace." data-applies="At once"><div className="tr-setting-text"><div className="tr-setting-line"><span className="tr-setting-name">Keyboard shortcuts</span></div>
        <dl className="settings-facts settings-keys" aria-label="Keyboard shortcuts"><dt><kbd>{MOD_KEY}+N</kbd></dt><dd>Starts a new channel (on Windows and Linux not from inside a terminal, where Ctrl+N is the program’s)</dd><dt><kbd>{CHANNEL_KEYS}</kbd></dt><dd>Goes to a channel</dd><dt><kbd>F1</kbd></dt><dd>Opens help</dd><dt><kbd>F6</kbd> <kbd>Shift+F6</kbd></dt><dd>Moves to the next or previous part: the sidebar, each channel, the status bar while the sidebar is hidden. In a terminal or chat, F6 first leaves it for its channel. In a shell or program channel's terminal F6 goes to the program: use <kbd>{LEAVE_KEY}</kbd>, which works everywhere</dd><dt><kbd>Enter</kbd></dt><dd>On a channel, types in its terminal or chat (or starts it)</dd><dt><kbd>{MOD_KEY}+=</kbd> <kbd>{MOD_KEY}+-</kbd></dt><dd>Makes all of Trace bigger or smaller (Interface scale); <kbd>{MOD_KEY}+0</kbd> goes back to 100%</dd><dt><kbd>{MOD_KEY}+Shift+F</kbd></dt><dd>Searches files, notes and rules from the command field</dd><dt><kbd>{MOD_KEY}+Shift+P</kbd></dt><dd>Opens commands</dd><dt><kbd>Tab</kbd></dt><dd>Moves through the controls; from a channel's buttons to the next channel. Inside a terminal it goes to the CLI</dd><dt><kbd>Alt+Shift+←</kbd> <kbd>Alt+Shift+→</kbd></dt><dd>Moves the focused channel’s tile earlier or later</dd></dl></div></div>
    </div>
    <p className="ui-hint ui-help-line">These apply at once, on this computer only. Terminal font size is in Terminal.<HelpTip label="Help: where display settings are kept" text="They are kept in Trace's Electron profile on this computer, not with the preferences that sync between computers." /></p>{error && <p role="alert" className="ui-banner danger"><CircleAlert aria-hidden="true" /><span>{error}</span></p>}
  </article>;
}
