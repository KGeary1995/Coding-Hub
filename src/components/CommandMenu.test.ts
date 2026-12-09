import { describe, expect, it } from 'vitest';
import { openCommandMenu, useCommandMenu } from './CommandMenu';

describe('the command field’s scope', () => {
  it('counts each ask, so Ctrl+Shift+F in the open field switches it to Files', () => {
    useCommandMenu.setState({ open: false, scope: 'all', asked: 0 });
    openCommandMenu(); expect(useCommandMenu.getState()).toEqual({ open: true, scope: 'all', asked: 1 });
    openCommandMenu('files'); expect(useCommandMenu.getState()).toEqual({ open: true, scope: 'files', asked: 2 });
    // Asked for Files again (the person moved to another chip meanwhile): a new ask, so the field goes back to Files.
    openCommandMenu('files'); expect(useCommandMenu.getState().asked).toBe(3);
  });
});
