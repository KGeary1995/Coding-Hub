import { describe, expect, it } from 'vitest';
import { readNumber } from './number-field';

describe('a number setting', () => {
  it('takes a number in its range, rounded when it is a whole one', () => {
    expect(readNumber('75', { min: 50, max: 99, whole: true })).toEqual({ value: 75 });
    expect(readNumber('80.4', { min: 50, max: 99, whole: true })).toEqual({ value: 80 });
    expect(readNumber('0.5', { min: 0.01 })).toEqual({ value: 0.5 });
  });
  it('says what is wrong instead of changing what was typed', () => {
    expect(readNumber('7', { min: 50, max: 99 })).toEqual({ error: 'Type a number from 50 to 99.' });
    expect(readNumber('0', { min: 0.01 })).toEqual({ error: 'Type 0.01 or more.' });
    expect(readNumber('abc', { min: 1 })).toEqual({ error: 'Type a number.' });
  });
  it('keeps to the largest value the computer keeps, said readably', () => {
    expect(readNumber('2000000000000', { min: 1, max: 1e12 })).toEqual({ error: 'Type a number from 1 to 1,000,000,000,000.' });
  });
  it('lets an optional field be emptied, and no other', () => {
    expect(readNumber('  ', { min: 1, optional: true })).toEqual({ value: undefined });
    expect(readNumber('', { min: 10, max: 22 })).toEqual({ error: 'Type a number.' });
  });
});
