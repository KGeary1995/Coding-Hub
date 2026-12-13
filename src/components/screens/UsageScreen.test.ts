import { describe, expect, it } from 'vitest';
import { delta } from '../../state/usage-summary';
import { changeText, costText } from './UsageScreen';

describe('changeText', () => {
  it('reads an ordinary change as an arrow and a percentage, against the days before in words', () => {
    expect(changeText(delta(120, 100), 14)).toBe('▲ 20% on the 14 days before');
    expect(changeText(delta(80, 100), 7)).toBe('▼ 20% on the 7 days before');
    expect(changeText(delta(100, 100), 1)).toBe('▲ 0% on yesterday');
  });
  it('says so when there is no earlier window to compare with', () => {
    expect(changeText(delta(5, 0), 14)).toBe('nothing in the 14 days before');
    expect(changeText(delta(5, 0), 1)).toBe('nothing yesterday');
  });
  it('puts a change from a near-zero window in words, not a five-digit figure', () => {
    // The defect: 1,026,190 tokens after 1,000 read "▲ 102519%".
    expect(changeText(delta(1_026_190, 1_000), 14)).toBe('more than 10× the 14 days before');
    expect(changeText(delta(1_100, 100), 14)).toBe('more than 10× the 14 days before');
    expect(changeText(delta(1_099, 100), 14)).toBe('▲ 999% on the 14 days before');
  });
});

describe('the estimated cost', () => {
  it('is $0.00 when nothing was used, and a dash only when tokens were used at no known price', () => {
    expect(costText(0, null)).toBe('$0.00');
    expect(costText(1200, null)).toBe('—');
    expect(costText(1200, 1.5)).toBe('$1.50');
  });
});
