import { useState } from 'react';
import { Cloud } from 'lucide-react';
import type { CLIEngine } from '../../shared/types';
import { cloudTerminalSchema, type CloudTerminal } from '../../shared/cloud-terminal';

/** Keep the destination in this open form only. A normal start always uses the local CLI. */
export function CloudTerminalControl({ engine, start, available }: { engine: CLIEngine; start: (cloud: CloudTerminal) => void; available: boolean }) {
  const [mode, setMode] = useState('create');
  const attach = mode === 'attach'; const newProject = engine === 'gemini' && mode === 'new-project';
  const [task, setTask] = useState(''); const [session, setSession] = useState(''); const [target, setTarget] = useState('');
  const claude = engine === 'claude'; const gemini = engine === 'gemini';
  const value = cloudTerminalSchema.safeParse({
    engine, ...(attach ? { session: session.trim() } : {}),
    ...(claude ? attach ? { action: 'attach' } : { action: 'create', task } : {}),
    ...(newProject ? { newProject: true } : target.trim() && (gemini || (!attach && !claude)) ? { [gemini ? 'project' : 'environment']: target.trim() } : {}),
  });
  return <details className="cloud-terminal">
    <summary><Cloud size={15} aria-hidden="true" />Cloud terminal</summary>
    <label className="ui-field">Cloud session
      <select value={mode} onChange={event => setMode(event.target.value)}>
        <option value="create">Start a new session</option>
        {gemini && <option value="new-project">Start in a new remote project</option>}
        <option value="attach">Resume by ID</option>
      </select>
    </label>
    {newProject && <small className="ui-hint">Antigravity will name the remote project after your folder. Attach resources separately to share files.</small>}
    {!newProject && (gemini || (!attach && !claude)) && <label className="ui-field">{gemini ? 'Remote project name or ID' : 'Cloud environment ID'}
      <input value={target} maxLength={128} autoComplete="off" placeholder="Provider default" onChange={event => setTarget(event.target.value)} />
    </label>}
    {attach ? <label className="ui-field">{gemini ? 'Conversation ID' : 'Cloud session ID'}
      <input value={session} maxLength={128} placeholder={claude ? 'session_…' : gemini ? 'Conversation ID' : 'Session UUID'} autoComplete="off" spellCheck={false} onChange={event => setSession(event.target.value)} />
      <small className="ui-hint">{claude ? 'Use the ID in the session link. If your account cannot attach, open the link in a browser.' : gemini ? 'Copy the ID after --conversation= when you exit the remote terminal.' : 'In the cloud terminal, open /status and copy the ID from the Session tab.'}</small>
    </label> : claude && <label className="ui-field">Task for Claude
      <input value={task} maxLength={1000} autoComplete="off" placeholder="Describe the task without secrets" onChange={event => setTask(event.target.value)} />
      <small className="ui-hint">Claude may upload uncommitted changes. The task is visible in the CLI arguments. Keep the session link. Reconnecting by ID requires account support.</small>
    </label>}
    <small className="ui-hint">Uses the selected account and the provider’s cloud permissions and model. Local tools and permission settings stay here. Regular Start opens a local terminal.</small>
    {!available && <small className="ui-hint">Choose a working folder first.</small>}
    {!value.success && (attach ? session : task || target) && <small className="ui-hint" role="status">Check the {attach ? 'session ID' : claude ? 'task' : 'destination'}. Use a single line without command flags.</small>}
    <button type="button" className="button secondary" disabled={!value.success || !available} onClick={() => { if (value.success) start(value.data); }}>Review cloud launch</button>
  </details>;
}
