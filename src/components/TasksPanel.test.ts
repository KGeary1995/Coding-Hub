import { describe, expect, it } from 'vitest';
import { moveTargets } from './TasksPanel';
import { TASK_COLUMNS } from '../state/task-store';

describe('Move to… on a task', () => {
  it('offers every other column, so each move a drag makes can be made by the keyboard', () => {
    expect(moveTargets('active').map((column) => column.label)).toEqual(['To do', 'Ready for review', 'Done']);
    expect(moveTargets('done').map((column) => column.status)).toEqual(['queued', 'active', 'review']);
  });
  it('says Ready for review in plain words, not the agent’s signal line', () => {
    expect(TASK_COLUMNS.find((column) => column.status === 'review')?.hint).toBe('The agent says it is finished');
  });
});
