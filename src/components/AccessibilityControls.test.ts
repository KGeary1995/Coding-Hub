import { describe, expect, it } from 'vitest';
import { displayChange, undoDisplay } from './AccessibilityControls';

describe('display settings in Settings', () => {
  const start = { scale: 100, density: 'comfortable' as const, contrast: false };
  it('names the one setting a change made', () => {
    expect(displayChange(start, { ...start, scale: 110 })).toEqual({ key: 'scale', label: 'Interface scale', shown: '110%' });
    expect(displayChange(start, { ...start, density: 'compact' })).toEqual({ key: 'density', label: 'Information density', shown: 'Compact' });
    expect(displayChange(start, { ...start, contrast: true })).toEqual({ key: 'contrast', label: 'Higher contrast', shown: 'On' });
  });
  it('undoes only that setting, keeping a later change to another', () => {
    const later = { scale: 110, density: 'compact' as const, contrast: false };
    expect(undoDisplay(later, start, 'scale')).toEqual({ scale: 100, density: 'compact', contrast: false });
  });
});
