import { describe, expect, it } from 'vitest';
import { menuMove } from './menu-keys';

describe('moving through a menu with the keyboard (audit A3)', () => {
  it('wraps with the arrows, jumps with Home and End, and starts at an end when nothing is focused', () => {
    expect(menuMove('ArrowDown', 0, 3)).toBe(1); expect(menuMove('ArrowDown', 2, 3)).toBe(0); expect(menuMove('ArrowDown', -1, 3)).toBe(0);
    expect(menuMove('ArrowUp', 0, 3)).toBe(2); expect(menuMove('ArrowUp', 2, 3)).toBe(1); expect(menuMove('ArrowUp', -1, 3)).toBe(2);
    expect(menuMove('Home', 2, 3)).toBe(0); expect(menuMove('End', 0, 3)).toBe(2);
  });
  it('leaves other keys alone, and an empty menu', () => {
    expect(menuMove('Enter', 0, 3)).toBeNull(); expect(menuMove('Escape', 0, 3)).toBeNull(); expect(menuMove('ArrowDown', -1, 0)).toBeNull();
  });
});
