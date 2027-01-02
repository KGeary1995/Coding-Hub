/** The hub's requests that only read: they go on during a backup or an update restart. Every other one changes something. */
export const HUB_READS = ['usage', 'catalog', 'preferences', 'drive-status', 'device-sync-status', 'synced-projects', 'rules-read', 'inventory', 'drive-conflicts', 'memory-list', 'memory-items', 'memory-place', 'memory-undecided', 'memory-lock', 'memory-lock-show', 'memory-strangers', 'memory-key', 'memory-projects', 'memory-commits', 'memory-entries', 'tools-check'];

/** Workbench families whose requests change Trace's local data, but for the reads below. */
const WRITING = ['verification-', 'hook-', 'task-', 'agent-', 'bot-', 'plugin-', 'experiment-', 'trial-'];
/**
 * The requests of those families that change nothing a backup copies: lists, checks, Git reads, and runs of a program
 * that keep nothing (agent-test, agent-draft, agent-models list it in memory only; a fetched agent goes to a temporary
 * folder). plugin-fetch is not one: its download goes into the plugins folder.
 */
const READS = new Set(['verification-list', 'verification-fresh', 'verification-cancel', 'hook-list', 'hook-test', 'task-list', 'task-watch', 'task-detail',
  'agent-list', 'agent-browse', 'agent-fetch', 'agent-test', 'agent-models', 'agent-conversations', 'agent-draft', 'bot-list', 'bot-runs', 'bot-cost', 'plugin-list', 'plugin-log', 'plugin-browse', 'plugin-check', 'experiment-list']);
/** Whether a workbench request changes local data, so it waits out a backup copying it. A new action is a write until listed. */
export const workbenchWrite = (action: string) => WRITING.some((family) => action.startsWith(family)) && !READS.has(action);
