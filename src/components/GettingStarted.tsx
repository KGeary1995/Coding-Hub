import { useState } from 'react';
import { CircleCheck, Circle, X, ChevronDown, ChevronUp } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { updatePreferences, useHubStore } from '../state/hub-store';
import { useWorkspaceStore } from '../state/workspace-store';
import { useAutoCheckStore } from '../state/auto-check-store';
import { openProjectFolder } from './shell/Topbar';
import { isAgentConfig } from '../../shared/types';
import { useGuideStore } from '../state/guide-store';
import { openSettings } from '../state/settings-section';
import { useStartScreen } from '../state/start-screen';

/** The guide's steps, each done once it has happened, with what does the next ones. */
export function guideSteps({ root, running, turned, checked, phoneSeen }: { root: string | null; running: boolean; turned: boolean; checked: boolean; phoneSeen: boolean }) {
  return [
    { done: Boolean(root), title: 'Open a project', text: 'The folder with your code. Agents work inside it.', action: root ? null : { label: 'Open project', run: () => void openProjectFolder() } },
    { done: running, title: 'Start an agent', text: '+ Channel, top right: Claude Code, Codex or Gemini. Each channel is one agent.', action: running ? null : { label: 'Add Claude Code', run: () => useWorkspaceStore.getState().addSession('claude') } },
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
 * `inline`: drawn in the start screen's own layout, under its cards, instead of floating at the lower right where it hid
 * the engines' sign-in buttons and, at 150% on a laptop, half the screen. The floating guide steps aside meanwhile, and
 * the inline one leaves out the first step's button, which the start screen shows as its main action.
 */
export function GettingStarted({ inline = false }: { inline?: boolean }) {
  const startShown = useStartScreen((state) => state.shown);
  const { loaded, seen } = useHubStore(useShallow((state) => ({ loaded: state.preferencesLoaded, seen: state.preferences.guideSeen === true })));
  const { root, running, view } = useWorkspaceStore(useShallow((state) => ({ root: state.rootDirectory, running: state.sessions.some((session) => isAgentConfig(session.config) && session.status === 'running'), view: state.activeView })));
  const checked = useAutoCheckStore((state) => state.ran);
  const { turned, phoneSeen, open } = useGuideStore(useShallow((s) => ({ turned: s.turned, phoneSeen: s.phoneSeen, open: s.open }))); const [error, setError] = useState('');
  if (!guideShown({ loaded, seen, view, startShown, inline })) return null;
  const hide = () => { void updatePreferences({ guideSeen: true }).catch((e: Error) => setError(e.message)); };
  const steps = guideSteps({ root, running, turned, checked, phoneSeen });
  const left = steps.filter((step) => !step.done).length;
  return <aside className={`getting-started ${inline ? 'inline ui-card' : ''}`} aria-label="Getting started">
    <div className="getting-started-head">
      <strong>Getting started</strong><span className="ui-hint">{left ? `${steps.length - left} of ${steps.length} done` : 'All done'}</span>
      <button type="button" className="quiet-button small icon-button" aria-label={open ? 'Fold the guide' : 'Unfold the guide'} aria-expanded={open} onClick={() => useGuideStore.setState({ open: !open })}>{open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button>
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
  void updatePreferences({ guideSeen: false }).then(() => { useGuideStore.setState({ open: true }); useWorkspaceStore.getState().setView('workspace'); }).catch(() => {});
}
