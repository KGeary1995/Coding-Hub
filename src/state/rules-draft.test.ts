import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardUnsavedRules, NO_DRAFT, useRulesDraft, warnBeforeUnload } from './rules-draft';

afterEach(() => { useRulesDraft.setState(NO_DRAFT); });
const unload = () => { const event = { preventDefault: vi.fn(), returnValue: undefined as unknown } as unknown as BeforeUnloadEvent; warnBeforeUnload(event); return event; };

describe('a kept Shared rules draft and the window', () => {
  it('holds a reload only while a draft is kept', () => {
    expect(unload().preventDefault).not.toHaveBeenCalled();
    useRulesDraft.setState({ text: 'my draft', revision: 'r1', base: '' });
    const event = unload(); expect(event.preventDefault).toHaveBeenCalled(); expect(event.returnValue).toBe('');
  });
  it('tells the host when a draft starts and ends, so closing or quitting asks first', () => {
    const unsavedWork = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const addEventListener = vi.fn(); const removeEventListener = vi.fn();
    vi.stubGlobal('window', { codingHub: { unsavedWork }, addEventListener, removeEventListener });
    const stop = guardUnsavedRules();
    try {
      expect(addEventListener).toHaveBeenCalledWith('beforeunload', warnBeforeUnload);
      useRulesDraft.setState({ text: 'a', revision: 'r1', base: '' }); useRulesDraft.setState({ text: 'ab', revision: 'r1', base: '' }); useRulesDraft.setState(NO_DRAFT);
      expect(unsavedWork.mock.calls).toEqual([['Shared rules'], [null]]);
    } finally { stop(); vi.unstubAllGlobals(); }
    expect(removeEventListener).toHaveBeenCalledWith('beforeunload', warnBeforeUnload);
  });
});
