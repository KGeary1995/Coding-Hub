import { describe, expect, it } from 'vitest';
import { HUB_READS, workbenchWrite } from './backup-gate';

describe('what waits out a backup', () => {
  // Before, only task-save of the task, agent, scheduled job and plugin requests was refused while a backup copied Trace's data.
  it('refuses every workbench write, and only writes', () => {
    for (const action of ['task-save', 'task-remove', 'task-send', 'task-pr', 'task-status', 'agent-save', 'agent-remove', 'agent-activate', 'agent-deactivate', 'bot-save', 'bot-delete', 'bot-pause', 'bot-run-now', 'bot-routine-save',
      'plugin-link', 'plugin-enable', 'plugin-remove', 'plugin-install', 'plugin-run', 'plugin-fetch', 'verification-run', 'verification-save', 'verification-delete', 'hook-save', 'hook-delete',
      'experiment-save', 'experiment-delete', 'trial-add', 'trial-delete']) expect(workbenchWrite(action), action).toBe(true);
    for (const action of ['task-list', 'task-watch', 'task-detail', 'agent-list', 'agent-browse', 'agent-fetch', 'agent-test', 'agent-models', 'agent-conversations', 'agent-draft',
      'bot-list', 'bot-runs', 'bot-cost', 'plugin-list', 'plugin-log', 'plugin-browse', 'plugin-check', 'verification-list', 'verification-fresh', 'verification-cancel', 'hook-list', 'hook-test', 'experiment-list',
      'backup-status', 'native-list', 'usage-today', 'remote-status']) expect(workbenchWrite(action), action).toBe(false);
  });
  it('lets the Drive folder status through: drive-status only reads it', () => {
    expect(HUB_READS).toContain('drive-status'); expect(HUB_READS).not.toContain('save-preferences');
  });
});
