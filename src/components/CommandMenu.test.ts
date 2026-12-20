import { describe, expect, it } from 'vitest';
import { openCommandMenu, openerChannel, useCommandMenu } from './CommandMenu';

describe('the command field’s scope', () => {
  it('counts each ask, so Ctrl+Shift+F in the open field switches it to Files', () => {
    useCommandMenu.setState({ open: false, scope: 'all', asked: 0 });
    openCommandMenu(); expect(useCommandMenu.getState()).toEqual({ open: true, scope: 'all', asked: 1 });
    openCommandMenu('files'); expect(useCommandMenu.getState()).toEqual({ open: true, scope: 'files', asked: 2 });
    // Asked for Files again (the person moved to another chip meanwhile): a new ask, so the field goes back to Files.
    openCommandMenu('files'); expect(useCommandMenu.getState().asked).toBe(3);
  });
});

describe('the channel the command menu was opened in', () => {
  // It was written only by Ctrl+Shift+P, so the top bar's button kept an earlier channel and ran plugin channel actions on it.
  it('is the tile around what held the keyboard, and none from the top bar’s button or a page', () => {
    const inTile = { closest: (selector: string) => selector === '.session-tile' ? { getAttribute: (name: string) => name === 'data-session' ? 'ch-2' : null } : null };
    expect(openerChannel(inTile)).toBe('ch-2');
    expect(openerChannel({ closest: () => null })).toBeNull(); expect(openerChannel(null)).toBeNull();
  });
});
