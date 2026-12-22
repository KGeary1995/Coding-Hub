import { useEffect, useState } from 'react';
import type { RemoteBotAction, RemoteObjective, RemoteObjectives } from '../shared/remote';
import { api } from './api';
import { Confirm } from './bot-manage';

/** Refresh only the small progress response while the roster is visible. Older computers have no route. */
export function useObjectives(refresh: object | null) {
  const [goals, setGoals] = useState<RemoteObjectives>({});
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!refresh) return;
    const controller = new AbortController(); const { signal } = controller;
    let timer: number;
    const read = async () => {
      let delay = 15000;
      if (!document.hidden) try {
        const result: RemoteObjectives = await (await api('/api/bot-objectives', { signal })).json();
        if (signal.aborted) return;
        setGoals(result); setFailed(false);
        if (Object.values(result).some(g => g.state === 'running' || g.state === 'paused')) delay = 5000;
      } catch (error) {
        if (signal.aborted || (error as { status?: number }).status === 404) return;
        setFailed(true); setGoals({});
      }
      if (!signal.aborted) timer = window.setTimeout(read, delay);
    };
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refresh]);
  return { goals, failed };
}

type Control = Extract<RemoteBotAction, { action: 'objective-control' }>;
const words = { running: 'Running', paused: 'Paused', blocked: 'Blocked', done: 'Completed', cancelled: 'Cancelled' };
const result = { pause: 'Objective paused.', resume: 'Objective resumed.', cancel: 'Objective cancelled. Worktrees and drafts were kept.' };

export function ObjectiveProgress({ goal, team, canRun, paused, act }: {
  goal: RemoteObjective; team: string; canRun: boolean; paused: boolean; act: (request: Control, done: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const control = (command: Control['command']) => {
    setAsking(false); act({ action: 'objective-control', team, id: goal.id, command }, result[command]);
  };
  const active = goal.state !== 'done' && goal.state !== 'cancelled';
  return <div className="bot-objective">
    <strong>Objective · {words[goal.state]}</strong>
    <p className="meta">Started {new Date(goal.started).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
    <p className="meta">{[goal.edits ? 'Reviewed edits' : 'Read only', goal.docker && (goal.docker === 'remote' ? 'Remote Docker' : 'Local Docker'),
      goal.managed && (goal.managed === 'e2b' ? 'E2B' : 'Vercel Sandbox'), (goal.docker || goal.managed) && (goal.network ? 'Network on' : 'Network off'), goal.draft && 'Draft PRs allowed'].filter(Boolean).join(' · ')}</p>
    <p className="meta">{goal.done} of {goal.jobs} jobs done · {goal.calls} of {goal.maxCalls} calls · {goal.tokens.toLocaleString()} tokens</p>
    {goal.lastCheck !== undefined && <p className="meta">Last {goal.managed ? 'sandbox' : 'Docker'} check {goal.lastCheck ? 'passed' : 'failed'} · {goal.repairs} {goal.repairs === 1 ? 'repair' : 'repairs'}</p>}
    {goal.state === 'blocked' && <p className="meta">Review the blocker on the computer.</p>}
    {canRun && active && (asking ? <Confirm text="Cancel this objective? Worktrees and drafts will remain." yes="Yes, cancel" no="Keep objective" onYes={() => control('cancel')} onNo={() => setAsking(false)} />
      : <div className="row">
        {goal.state === 'running' && <button className="small" type="button" onClick={() => control('pause')}>Pause objective</button>}
        {goal.state === 'paused' && <button className="small" type="button" disabled={paused || !goal.canResume} onClick={() => control('resume')}>Resume objective</button>}
        <button type="button" className="small quiet" onClick={() => setAsking(true)}>Cancel objective</button>
      </div>)}
    {canRun && goal.state === 'paused' && (paused || !goal.canResume) && <p className="meta">{paused ? 'Resume the bots first.' : 'If the run stays paused, check it on the computer.'}</p>}
  </div>;
}
