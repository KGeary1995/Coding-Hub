import { describe, expect, it } from 'vitest';
import { draftStore } from './drafts';

const DAY = 86_400_000;
function storage(initial?: string) {
  let value = initial ?? null; let full = false;
  return { getItem: () => value, setItem: (_key: string, next: string) => { if (full) throw new Error('QuotaExceededError'); value = next; }, removeItem: () => { value = null; }, fill: () => { full = true; }, now: () => value };
}
describe('unsent messages kept on the phone', () => {
  it('are there when the app is opened again, and gone from the phone once sent', () => {
    const store = storage(); const first = draftStore(() => store); first.set('ch1', 'Fix the lo'); first.set('ch1', 'Fix the login'); first.set('chat:ch2', 'And the tests');
    const again = draftStore(() => store); expect(again.get('ch1')).toBe('Fix the login'); expect(again.under('chat:')).toEqual([['ch2', 'And the tests']]); expect(again.get('ch3')).toBe('');
    again.set('ch1', ''); again.set('chat:ch2', ''); expect(store.now()).toBeNull(); expect(draftStore(() => store).get('ch1')).toBe('');
  });
  it('go after 14 days, all at once when the phone is unpaired, and the oldest first past 50', () => {
    const store = storage(); let at = 0; const drafts = draftStore(() => store, () => at); drafts.set('old', 'words'); at = 10 * DAY; drafts.set('new', 'words');
    const later = draftStore(() => store, () => 15 * DAY); expect(later.get('old')).toBe(''); expect(later.get('new')).toBe('words');
    for (let i = 0; i < 50; i++) later.set(`c${i}`, 'words'); expect(later.get('new')).toBe(''); expect(later.get('c0')).toBe('words'); later.clear(); expect(store.now()).toBeNull();
  });
  it('last while the app is open where the browser keeps nothing, and say a reload would lose them', () => {
    const store = storage(); const drafts = draftStore(() => store); drafts.set('ch1', 'kept'); expect(drafts.atRisk()).toBe(false);
    store.fill(); drafts.set('ch1', 'kept, and more'); expect(drafts.get('ch1')).toBe('kept, and more'); expect(drafts.atRisk()).toBe(true);
    const none = draftStore(() => { throw new Error('SecurityError'); }); none.set('ch1', 'words'); expect(none.get('ch1')).toBe('words'); expect(none.atRisk()).toBe(true);
  });
  it('start empty when what was saved cannot be read', () => { for (const saved of ['{oops', '{"a":1}', '[{"key":1},null]']) expect(draftStore(() => storage(saved)).under('')).toEqual([]); });
});
