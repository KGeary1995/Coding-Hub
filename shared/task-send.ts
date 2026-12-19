/**
 * Whether a task may be typed into its channel now: the window's Send offers it for a task in To do or Review, and for one being
 * worked on only once its channel stopped or failed (Send again). Any other (one the agent is working on, or done) would be typed a
 * second time, with a new send mark, while its first send is still being answered. `todo` and `working` are the phone's names of
 * `queued` and `active`. The host checks it again for a phone's request, so a screen that offers it more is not believed.
 */
export const taskSendable = (task: { status: string; outcome?: string; sessionId: string | null }) => Boolean(task.sessionId)
  && (task.status === 'queued' || task.status === 'todo' || task.status === 'review' || ((task.status === 'active' || task.status === 'working') && (task.outcome === 'stopped' || task.outcome === 'failed')));
