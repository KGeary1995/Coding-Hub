/**
 * What holds back an update, or a restart another computer asks for, in words: the one place for the errors of Restart
 * and install, a linked computer's or phone's answer and the Team dashboard. Kept apart from Electron so it is tested;
 * main.ts says what runs. Most channels hold nothing (PtyManager.updateBlockers), and neither does an automatic check
 * after a turn: it is stopped and runs again after the restart (AutoChecks.pause).
 */
export const WORK = {
  sandbox: 'an agent running in Docker',
  objective: 'a team objective (pause it, or let it finish)',
  bots: 'a bot’s run',
  signIn: 'an account sign-in',
  taskPullRequest: 'a task’s pull request and the checks it waits for',
  delivery: 'a commit, push or pull request from Ship',
  projectSetup: 'a project being created or cloned',
  projectChecks: 'the project checks',
  verification: 'a verification run',
  workflow: 'a workflow',
  worktree: 'a worktree being changed',
  worktreeSetup: 'a worktree’s setup',
  tableCopy: 'a Round Table’s copy of the project being made, read or removed',
  turnSnapshot: 'the snapshot for Undo last turn being saved',
  remoteCopy: 'a copy to or from another computer',
  cloud: 'a request to a cloud session',
  agentUpdate: 'an agent’s CLI being updated',
  driveNotes: 'the notes on Google Drive changing form',
  backup: 'a backup or restore',
} as const;
export type Work = keyof typeof WORK;
export interface HeldChannel { name: string; starting: boolean }
export interface UpdateHolds { channels: HeldChannel[]; work: Work[] }

/** What holds it, or null. `work` names every kind, so a new long job cannot be left without words. */
export function updateHolds(channels: HeldChannel[], work: Record<Work, boolean>): UpdateHolds | null {
  const held = (Object.keys(WORK) as Work[]).filter((kind) => work[kind]);
  return channels.length || held.length ? { channels, work: held } : null;
}
/** What a backup or restore waits for besides channels: the same work, and an automatic check after a turn, which would write into what it copies. */
export function holdsBackup(checkRunning: boolean, work: Record<Exclude<Work, 'backup'>, boolean>): boolean { return checkRunning || Object.values(work).some(Boolean); }
/** Each thing that holds it. `there`: for another computer or a phone, which get kinds and counts, never a channel's name. */
export function heldList({ channels, work }: UpdateHolds, where: 'here' | 'there' = 'here'): string[] {
  const starting = channels.filter((channel) => channel.starting).length; const running = channels.length - starting;
  const shown = where === 'here' ? [...new Set(channels.map(({ name, starting: soon }) => name + (soon ? ' (starting)' : '')))]
    : [...(running ? [running === 1 ? '1 channel' : `${running} channels`] : []), ...(starting ? [starting === 1 ? '1 channel that is starting' : `${starting} channels that are starting`] : [])];
  return [...shown, ...work.map((kind) => WORK[kind])];
}
/** The error or answer: what it waits for, and what to do. */
export function heldText(holds: UpdateHolds, where: 'here' | 'there' = 'here', what: 'update' | 'restart' = 'update'): string {
  const list = heldList(holds, where); const at = where === 'there' ? ' there' : ''; const one = list.length === 1 && !/^\d+ channels/.test(list[0]);
  const named = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  return `The ${what}${at} waits for ${named}. Stop ${one ? 'it' : 'each one'}${at} or let it finish, then try again.`;
}
/** What the question before an update says of channels: with none running, nothing. What would hold the update was refused before it. */
export function channelsThroughUpdate(running: boolean, startAgain: boolean): string {
  return !running ? '' : ` A channel shown as Keeps running works on through the restart.${startAgain ? ' Any other chat stops and starts again on its conversation after it; one stopped in the middle of a reply is asked to go on.' : ''}`;
}
