import { useEffect, useState } from 'react';
import { CircleCheck, Circle, X, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, ListChecks } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { updatePreferences, useHubStore } from '../state/hub-store';
import { useWorkspaceStore } from '../state/workspace-store';
import { useAutoCheckStore } from '../state/auto-check-store';
import { openProjectFolder } from './shell/views';
import { showNew } from '../state/sidebar';
import { isAgentConfig } from '../../shared/types';
import { unfoldGuide, useGuideStore } from '../state/guide-store';
import { openSettings } from '../state/settings-section';
import { useStartScreen } from '../state/start-screen';

/** The guide's steps, each done once it has happened, with what does the next ones. */
export function guideSteps({ root, running, turned, checked, phoneSeen }: { root: string | null; running: boolean; turned: boolean; checked: boolean; phoneSeen: boolean }) {
  return [
    { done: Boolean(root), title: 'Open a project', text: 'The folder with your code. Agents work inside it.', action: root ? null : { label: 'Open project', run: () => void openProjectFolder() } },
    { done: running, title: 'Start an agent', text: 'New channel, top left: say what you want done and press Enter. Each channel is one agent.', action: running ? null : { label: 'New channel', run: () => showNew() } },
    { done: turned, title: 'Ask it for something', text: 'Type in the channel what you want done and press Enter, for example “add a dark mode”.', action: null },
    { done: checked, title: 'Watch Trace check the work', text: 'After each turn that changes files, Trace runs your project’s tests and shows the result on the channel. Undo last turn puts the files back if you do not like a change.', action: null },
    { done: phoneSeen, title: 'Use it from your phone', text: 'Follow and answer your agents anywhere.', action: { label: 'Set up the phone', run: () => { useGuideStore.setState({ phoneSeen: true }); openSettings('devices'); } } },
  ];
}

/**
 * Getting started (1.39.0): a small panel for a new person, each step ticked when it has happened (not when it was
 * read), with a button that does it. Hidden for good with its ×, or once every step is done; Help's command menu entry
 * "Show the getting started guide" brings it back.
 */
/** Whether this guide is drawn: once the saved settings say it was not hidden, on the workspace, inline exactly while the start screen shows. */
export const guideShown = ({ loaded, seen, view, startShown, inline }: { loaded: boolean; seen: boolean; view: string; startShown: boolean; inline: boolean }) => loaded && !seen && view === 'workspace' && startShown === inline;
/** The step buttons the guide draws: inline, not the first (the start screen's own Open project). */
export const stepAction = (step: { action: { label: string } | null; done: boolean }, index: number, inline: boolean) => Boolean(step.action && !step.done && !(inline && index === 0));

/**
 * Whether the guide folds by itself: when a channel comes to need the person, or the window becomes too small for it
 * beside the channels. Only as either starts while Trace is open, so one the person unfolds again stays open (audit 1.72
 * A2): the first look (`before` null) is not a change, nor is the guide drawn again (audit-all A5).
 */
export const foldsNow = (before: { waiting: boolean; cramped: boolean } | null, now: { waiting: boolean; cramped: boolean }) =>
  Boolean(before) && ((now.waiting && !before?.waiting) || (now.cramped && !before?.cramped));
/** Whether the guide shows its steps: the start screen's (`inline`) follows only the person's own fold, the one beside the channels also its own (guideSaw). */
export const guideOpen = (state: { open: boolean; autoFolded: boolean }, inline: boolean) => state.open && (inline || !state.autoFolded);
/** The guide beside the channels sees `now`: it folds itself on a change (foldsNow), and what it saw is kept in the store for the next look. */
export function guideSaw(now: { waiting: boolean; cramped: boolean }) {
  const { last } = useGuideStore.getState(); if (last && last.waiting === now.waiting && last.cramped === now.cramped) return;
  useGuideStore.setState({ last: now, ...(foldsNow(last, now) ? { autoFolded: true } : {}) });
}
/** Too small for the guide beside the channels: under 1100 × 640 px of page (the window's size over Interface scale). */
export const crampedFor = (width: number, height: number, scale: number) => width / scale < 1100 || height / scale < 640;
const scaleNow = () => Number(getComputedStyle(document.documentElement).getPropertyValue('--display-scale')) || 1;
/** The window's crampedFor, kept current as it is resized or Interface scale changes (which resizes the page too). */
function useCramped() {
  const read = () => typeof window !== 'undefined' && crampedFor(window.innerWidth, window.innerHeight, scaleNow());
  const [cramped, setCramped] = useState(read);
  useEffect(() => { const update = () => setCramped(read()); window.addEventListener('resize', update); const observer = new MutationObserver(update); observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] }); return () => { window.removeEventListener('resize', update); observer.disconnect(); }; }, []);
  return cramped;
}

/**
 * `inline`: drawn in the start screen's own layout, under its cards. Otherwise it stands beside the channels, in the
 * workspace's own layout (WorkspaceView): it floated over the lower right until the 1.72 audit, where it hid a tile's
 * state, a waiting channel's approval and the notices. Folded, it is a narrow rail with its count.
 */
export function GettingStarted({ inline = false }: { inline?: boolean }) {
  const startShown = useStartScreen((state) => state.shown);
  const { loaded, seen } = useHubStore(useShallow((state) => ({ loaded: state.preferencesLoaded, seen: state.preferences.guideSeen === true })));
  const { root, running, view, waiting } = useWorkspaceStore(useShallow((state) => ({ root: state.rootDirectory, running: state.sessions.some((session) => isAgentConfig(session.config) && session.status === 'running'), view: state.activeView, waiting: state.sessions.some((session) => Boolean(session.attention)) })));
  const checked = useAutoCheckStore((state) => state.ran);
  const { turned, phoneSeen, open } = useGuideStore(useShallow((s) => ({ turned: s.turned, phoneSeen: s.phoneSeen, open: guideOpen(s, inline) }))); const [error, setError] = useState('');
  const cramped = useCramped();
  const shown = guideShown({ loaded, seen, view, startShown, inline });
  useEffect(() => { if (!inline && shown) guideSaw({ waiting, cramped }); }, [inline, shown, waiting, cramped]);
  if (!shown) return null;
  const hide = () => { void updatePreferences({ guideSeen: true }).catch((e: Error) => setError(e.message)); };
  const steps = guideSteps({ root, running, turned, checked, phoneSeen });
  const left = steps.filter((step) => !step.done).length;
  const count = left ? `${steps.length - left} of ${steps.length} done` : 'All done';
  if (!inline && !open) return <aside className="getting-started docked folded" aria-label="Getting started">
    <button type="button" className="quiet-button small icon-button" aria-label={`Unfold the guide, ${count}`} aria-expanded={false} title={`Getting started: ${count}`} onClick={unfoldGuide}><ChevronLeft size={14} aria-hidden="true" /></button>
    <ListChecks size={16} aria-hidden="true" /><span className="getting-started-rail-count tnum" aria-hidden="true">{steps.length - left}/{steps.length}</span>
  </aside>;
  return <aside className={`getting-started ${inline ? 'inline ui-card' : 'docked'}`} aria-label="Getting started">
    <div className="getting-started-head">
      <strong>Getting started</strong><span className="ui-hint">{count}</span>
      <button type="button" className="quiet-button small icon-button" aria-label={open ? 'Fold the guide' : 'Unfold the guide'} aria-expanded={open} onClick={() => open ? useGuideStore.setState({ open: false }) : unfoldGuide()}>{inline ? (open ? <ChevronDown size={14} /> : <ChevronUp size={14} />) : <ChevronRight size={14} />}</button>
      <button type="button" className="quiet-button small icon-button" aria-label="Hide the guide" title="Hide the guide (the command menu can show it again)" onClick={hide}><X size={14} /></button>
    </div>
    {open && <ol>{steps.map((step, index) => <li key={step.title} className={step.done ? 'done' : ''}>
      {step.done ? <CircleCheck size={16} aria-label="Done" /> : <Circle size={16} aria-label="Not done yet" />}
      <div><strong>{step.title}</strong><p>{step.text}</p>{step.action && stepAction(step, index, inline) && <button type="button" className="button secondary small" onClick={step.action.run}>{step.action.label}</button>}</div>
    </li>)}</ol>}
    {!left && open && <button type="button" className="button primary small" onClick={hide}>Done: hide the guide</button>}
    {error && <p className="error" role="alert">{error}</p>}
  </aside>;
}

/** Shows the guide again (the command menu's entry). */
export function showGettingStarted() {
  void updatePreferences({ guideSeen: false }).then(() => { unfoldGuide(); useWorkspaceStore.getState().setView('workspace'); }).catch(() => {});
}
