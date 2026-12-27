import { describe, expect, it } from 'vitest';
import { forgetUndoExcept, receiveUndo, setUndoNotice, useUndoStore } from './undo-store';

describe('Undo last turn in the window', () => {
  it('forgets a removed channel’s status and notice, and keeps the others’', () => {
    const status = (sessionId: string) => ({ sessionId, available: true }) as Parameters<typeof receiveUndo>[0];
    for (const id of ['gone', 'kept']) { receiveUndo(status(id)); setUndoNotice(id, { text: 'Files restored.', failed: false }); }
    forgetUndoExcept(['kept']);
    expect(Object.keys(useUndoStore.getState().bySession)).toEqual(['kept']); expect(Object.keys(useUndoStore.getState().notices)).toEqual(['kept']);
  });
});
