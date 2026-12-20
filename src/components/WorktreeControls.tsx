import { HelpTip } from './HelpTip';
import { useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { projectSetupText, SETUP_COMMAND_LIMIT, SETUP_COPY_LIMIT, type ManagedWorktree, type WorktreeProjectSetup, type WorktreeSetupResult } from '../../shared/project-tools';
import { installWorktree, readProjectSetup, saveProjectSetup, setupText, stopWorktreeSetup, tellWhenStarted } from '../runtime/task-worktree';
import { isAgentConfig, type Session } from '../../shared/types';
import { useWorkspaceStore } from '../state/workspace-store';
import { refreshWorktrees } from '../state/projects';
export function WorktreeControls({ session }: { session: Session }) {
  const root = useWorkspaceStore((s) => s.rootDirectory);
  const [trees, setTrees] = useState<ManagedWorktree[]>([]); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  /** The new worktree whose dependencies are installing, and how its setup went. */
  const [settingUp, setSettingUp] = useState<string | null>(null); const [setup, setSetup] = useState<WorktreeSetupResult | null>(null);
  async function refresh() { const result = await window.codingHub?.projectTools({ action: 'worktree-list' }); if (result?.ok) setTrees(result.value as ManagedWorktree[]); }
  useEffect(() => { void refresh(); }, []);
  const directory = session.binding.mode === 'independent' ? session.binding.cwd : root;
  return <div className="worktree-controls"><label className="ui-field">Managed worktree<select aria-label="Managed worktree" value={trees.some((tree) => tree.directory === directory) ? directory! : ''} disabled={busy} onChange={(event) => { /* Current folder goes back to the workspace folder; a setup note was about the worktree left. */ tellWhenStarted(session.id, null); useWorkspaceStore.getState().updateBinding(session.id, event.target.value ? { mode: 'independent', cwd: event.target.value } : { mode: 'workspace' }); }}><option value="">Current folder</option>{trees.map((tree) => <option key={tree.id} value={tree.directory}>{tree.branch} · {tree.repository}</option>)}</select></label><div className="ui-actions"><button type="button" className="button secondary" disabled={busy || !directory || !window.codingHub} onClick={() => void (async () => { setBusy(true); setError(''); setSetup(null); try { const result = await window.codingHub!.projectTools({ action: 'worktree-create', directory: directory! }); if (!result.ok) throw new Error(result.error.message); const tree = result.value as ManagedWorktree; /* Known first, so the channel stays in its repository's project (projects.ts). */ await refreshWorktrees(); useWorkspaceStore.getState().updateBinding(session.id, { mode: 'independent', cwd: tree.directory }); await refresh(); /* Its dependencies and the project's own setup before the channel starts here (installWorktree); a failure is told to its agent when it starts. */ setSettingUp(tree.id); const setup = await installWorktree(tree.id).finally(() => setSettingUp(null)); setSetup(setup); tellWhenStarted(session.id, setup); } catch (e) { setError(e instanceof Error ? e.message : 'Could not create worktree.'); } finally { setBusy(false); } })()}><GitBranch size={14} />{settingUp ? 'Setting up…' : busy ? 'Creating…' : 'Create isolated worktree'}</button>{settingUp && <button type="button" className="button secondary" onClick={() => stopWorktreeSetup(settingUp)}>Stop setup</button>}<HelpTip label="Help: isolated worktrees" text="The shared rules are applied to the worktree as its channel starts (unless that is turned off in Settings → Memory and rules), then review it in Changes. Changes are combined through your normal Git review." /></div>{/* What a new worktree leaves behind stays visible; the how-to is behind the help button. */}<small className="control-note">Starts from the current committed HEAD on a new branch. Uncommitted files stay in the original repository.</small>{directory && window.codingHub && <ProjectSetup directory={directory} />}{setup && <p className={setup.state === 'failed' ? 'error-message' : 'control-note'} role="status">{setupText(setup)}{setup.state === 'failed' ? isAgentConfig(session.config) ? ' The agent is told when this channel starts.' : setup.project ? ' Finish it before building or testing here.' : ' Install them before building or testing here.' : ''}</p>}{error && <p className="error-message" role="alert">{error}</p>}</div>;
}

/**
 * The project's own setup for its new worktrees (worktree-setup.ts), set once: files copied from the main folder and a
 * command of the person's, run after the install. What is set stays in view, the command as typed; the computer asks
 * before a new command is saved.
 */
export function ProjectSetup({ directory }: { directory: string }) {
  const [saved, setSaved] = useState<WorktreeProjectSetup | null>(null); const [copy, setCopy] = useState(''); const [command, setCommand] = useState('');
  const [open, setOpen] = useState(false); const [working, setWorking] = useState(false); const [problem, setProblem] = useState('');
  const show = (value: WorktreeProjectSetup) => { setSaved(value); setCopy(value.copy.join(', ')); setCommand(value.command ?? ''); };
  useEffect(() => { let live = true; setSaved(null); setProblem(''); readProjectSetup(directory).then((value) => { if (live) show(value); }).catch((e) => { if (live) setProblem(e instanceof Error ? e.message : 'The project setup could not be read.'); }); return () => { live = false; }; }, [directory]);
  const save = (files: string[], line: string | null) => void (async () => { setWorking(true); setProblem(''); try { show(await saveProjectSetup(directory, files, line)); setOpen(false); } catch (e) { setProblem(e instanceof Error ? e.message : 'The project setup could not be saved.'); } finally { setWorking(false); } })();
  const steps = saved ? projectSetupText(saved) : '';
  return <div className="worktree-project-setup">
    {steps ? <small className="control-note">After the install, new worktrees of this project also {saved!.copy.length ? <>copy {saved!.copy.map((item, at) => <span key={item}>{at ? ', ' : ''}<code>{item}</code></span>)} from {saved!.directory}</> : null}{saved!.copy.length && saved!.command ? ', then ' : ''}{saved!.command ? <>run, as you: <code>{saved!.command}</code></> : null}.</small>
      : saved && <small className="control-note">No setup of this project's own after the install.</small>}
    <div className="ui-actions"><button type="button" className="button secondary small" aria-expanded={open} disabled={!saved} onClick={() => setOpen(!open)}>{steps ? 'Change project setup' : 'Add project setup'}</button>{steps && <button type="button" className="button secondary small" disabled={working} onClick={() => save([], null)}>Clear project setup</button>}</div>
    {open && <form className="hub-form" onSubmit={(event) => { event.preventDefault(); const files = copy.split(/[,\n]/).map((item) => item.trim()).filter(Boolean); save(files, command.trim() || null); }}>
      <label className="ui-field">Copy from the main folder<input aria-label="Files to copy from the main folder" value={copy} placeholder=".env, config/local.json" spellCheck={false} onChange={(event) => setCopy(event.target.value)} /><small className="ui-hint">Up to {SETUP_COPY_LIMIT} files or folders inside {saved?.directory ?? 'the project'}, separated by commas. Something already in the new worktree is left as it is.</small></label>
      <label className="ui-field">Then run this command<input aria-label="Command to run in new worktrees" value={command} maxLength={SETUP_COMMAND_LIMIT} placeholder="npm run build" spellCheck={false} onChange={(event) => setCommand(event.target.value)} /><small className="ui-hint">Runs as you, in the new worktree, after its dependencies are installed and before its agent starts, without asking again. Trace asks once on this computer when you save a new command.</small></label>
      <div className="ui-actions"><button type="submit" className="button secondary small" disabled={working}>{working ? 'Saving…' : 'Save project setup'}</button><button type="button" className="button secondary small" disabled={working} onClick={() => { if (saved) show(saved); setOpen(false); }}>Cancel</button></div>
    </form>}
    {problem && <p className="error-message" role="alert">{problem}</p>}
  </div>;
}
