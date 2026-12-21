import { useState } from 'react';
import { Cloud } from 'lucide-react';
import type { CLIEngine } from '../../shared/types';
import { cloudTerminalSchema, type CloudTerminal } from '../../shared/cloud-terminal';

/** Keep the destination in this open form only. A normal start always uses the local CLI. */
export function CloudTerminalControl({ engine, start, available }: { engine: CLIEngine; start: (cloud: CloudTerminal) => void; available: boolean }) {
  const [attach, setAttach] = useState(false);
  const [task, setTask] = useState(''); const [session, setSession] = useState(''); const [target, setTarget] = useState('');
  const claude = engine === 'claude'; const gemini = engine === 'gemini';
  const value = cloudTerminalSchema.safeParse({
    engine, ...(attach ? { session: session.trim() } : {}),
    ...(claude ? attach ? { action: 'attach' } : { action: 'create', task } : {}),
    ...(target.trim() && (gemini || (!attach && !claude)) ? { [gemini ? 'project' : 'environment']: target.trim() } : {}),
  });
  return <details className="cloud-terminal">
    <summary><Cloud size={15} aria-hidden="true" />Cloud terminal</summary>
    <label className="ui-field">Cloud session
      <select value={attach ? 'attach' : 'create'} onChange={event => setAttach(event.target.value === 'attach')}>
        <option value="create">Start a new session</option>
        <option value="attach">Resume by ID</option>
      </select>
    </label>
    {(gemini || (!attach && !claude)) && <label className="ui-field">{gemini ? 'Remote project name or ID' : 'Cloud environment ID'}
      <input value={target} maxLength={128} autoComplete="off" placeholder="Provider default" onChange={event => setTarget(event.target.value)} />
    </label>}
    {attach ? <label className="ui-field">{gemini ? 'Conversation ID' : 'Cloud session ID'}
      <input value={session} maxLength={128} placeholder={claude ? 'session_…' : gemini ? 'Conversation ID' : 'Session UUID'} autoComplete="off" spellCheck={false} onChange={event => setSession(event.target.value)} />
    </label> : claude && <label className="ui-field">Task for Claude
      <input value={task} maxLength={1000} autoComplete="off" placeholder="Describe the task without secrets" onChange={event => setTask(event.target.value)} />
      <small className="ui-hint">Claude may upload uncommitted changes. The task is visible in the CLI arguments. Use the session ID it returns to reconnect.</small>
    </label>}
    <small className="ui-hint">Uses the selected account and the provider’s cloud permissions and model. Local tools and permission settings stay here. Regular Start opens a local terminal.</small>
    {!available && <small className="ui-hint">Choose a working folder first.</small>}
    {!value.success && (attach ? session : task || target) && <small className="ui-hint" role="status">Check the {attach ? 'session ID' : claude ? 'task' : 'destination'}. Use a single line without command flags.</small>}
    <button type="button" className="button secondary" disabled={!value.success || !available} onClick={() => { if (value.success) start(value.data); }}>Review cloud launch</button>
  </details>;
}
