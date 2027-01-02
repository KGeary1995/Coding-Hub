// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LearnedItem } from '../../shared/bot-learning';
import { LearnedFolded } from './LearnedFolded';
import { LearnedList } from './BotsPanel';
import { BotLearned } from '../../phone/screens';
import { LinkedLearned } from './screens/LinkedBots';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let page: HTMLElement; let undone: string[];
beforeEach(() => { undone = []; page = document.createElement('div'); document.body.append(page); root = createRoot(page); });
afterEach(() => { act(() => root.unmount()); page.remove(); });
const one = (n: number, change: Partial<LearnedItem> = {}): LearnedItem => ({ id: `l${n}`, kind: 'lesson', status: 'saved', routineId: 'r1', routine: 'Review a pull request', run: null, at: new Date(2026, 11, n, 12).toISOString(), text: `Lesson ${n}.\nAnd more of ${n}.`, ...change });
const some = (count: number) => Array.from({ length: count }, (_, index) => one(index + 1));
const draw = (items: LearnedItem[], busy = false) => act(async () => { root.render(<LearnedFolded items={items} from={(item) => `From ${item.routine}`} busy={busy} onUndo={(item) => undone.push(item.id)} />); });
const row = (id: string) => page.querySelector<HTMLDetailsElement>(`[data-learned="${id}"] > details`)!; const part = (name: string) => [...page.querySelectorAll<HTMLDetailsElement>('details.learned-part')].find((item) => item.querySelector('summary')!.textContent!.startsWith(name))!;
const open = (details: HTMLDetailsElement, on = true) => act(async () => { details.open = on; details.dispatchEvent(new Event('toggle')); });
const undo = (id: string) => act(async () => { const button = row(id).querySelector('button')!; button.focus(); button.click(); });

describe('lessons in effect, folded', () => {
  it('begins with a line, the newest three closed rows, and a closed part with the rest, newest first', async () => {
    await draw(some(6)); expect(page.querySelector('.learned-line')!.textContent).toMatch(/^12 lessons from 1 routine, the newest /);
    expect([...page.querySelectorAll('.learned-parts > ul > li')].map((item) => item.getAttribute('data-learned'))).toEqual(['l6', 'l5', 'l4']); expect([...page.querySelectorAll('details')].some((item) => item.open)).toBe(false);
    expect(part('Review a pull request').querySelector('summary')!.textContent).toBe('Review a pull request (6)'); expect([...part('Review').querySelectorAll('li[data-learned]')].map((item) => item.getAttribute('data-learned'))).toEqual(['l3', 'l2', 'l1']);
    expect(row('l6').querySelector('summary > span')!.textContent).toBe('Lesson 6.'); expect(row('l6').textContent).toContain('And more of 6.'); expect(row('l6').textContent).toContain('From Review a pull request'); expect(row('l6').querySelector('button')!.textContent).toBe('Undo');
  });
  it('keeps what is open open when the list is read again, also a row that a newer one pushed into its part', async () => {
    await draw(some(6)); await open(row('l4')); await open(part('Review')); await draw(some(6)); expect(row('l4').open).toBe(true); expect(part('Review').open).toBe(true);
    await draw(some(7)); expect(part('Review').contains(row('l4'))).toBe(true); expect(row('l4').open).toBe(true); await open(row('l4'), false); await draw(some(8)); expect(row('l4').open).toBe(false);
  });
  it('gives the focus after Undo to the next row, else the one before, never one in a closed part', async () => {
    await draw(some(6)); await open(row('l6')); await undo('l6'); expect(undone).toEqual(['l6']); await draw(some(5)); expect(document.activeElement).toBe(row('l5').querySelector('summary'));
    await open(row('l3')); await undo('l3'); await draw(some(5).filter((item) => item.id !== 'l3')); expect(document.activeElement).toBe(row('l2').querySelector('summary'));
    await open(part('Review')); await open(row('l1')); await undo('l1'); await draw([one(5), one(4), one(2)]); expect(document.activeElement).toBe(row('l2').querySelector('summary'));
  });
  it('gives it to the line when no row is left, and leaves it where the person went meanwhile', async () => {
    await draw([one(1)]); await open(row('l1')); await undo('l1'); await draw([{ ...one(1), status: 'undone' }]); expect(page.contains(document.activeElement)).toBe(true); expect(document.activeElement).not.toBe(document.body);
    const other = document.createElement('button'); document.body.append(other); await draw(some(2)); await open(row('l2')); await undo('l2'); other.focus(); await draw(some(1)); expect(document.activeElement).toBe(other); other.remove();
  });
  it('gives it to the words said when none is left, as the last lesson is undone', async () => {
    const list = (items: LearnedItem[]) => act(async () => { root.render(<LearnedFolded items={items} from={() => ''} onUndo={(item) => undone.push(item.id)} none="No lessons yet" />); });
    await list([one(1)]); await open(row('l1')); await undo('l1'); await list([]); const line = page.querySelector('.learned-line')!; expect(line.textContent).toBe('No lessons yet'); expect(document.activeElement).toBe(line);
  });
  it('undoes a skill by its name, and gives the focus to the other one', async () => {
    const skill = (n: number, name: string) => one(n, { kind: 'skill', text: `How to ${name}.`, skill: { name, description: '', instructions: `How to ${name}.` } }); const two = [skill(2, 'read checks'), skill(1, 'sort issues')];
    await draw(two); await open(row('l2')); expect(row('l2').querySelector('summary')!.textContent).toBe('Skill: read checks'); expect(row('l2').querySelector('button')!.getAttribute('aria-label')).toBe('Undo the skill read checks');
    await undo('l2'); expect(undone).toEqual(['l2']); await draw([two[1]]); expect(document.activeElement).toBe(row('l1').querySelector('summary'));
  });
  const ids = (name: string) => [...part(name).querySelectorAll('li[data-learned]')].map((item) => item.getAttribute('data-learned')); const more = (name: string) => part(name).querySelector<HTMLButtonElement>(':scope > button'); const press = (name: string) => act(async () => { const button = more(name)!; button.focus(); button.click(); });
  const day = (n: number, change: Partial<LearnedItem> = {}) => one(n, { at: new Date(2026, 0, n, 12).toISOString(), ...change }); const many = (count: number, change: Partial<LearnedItem> = {}) => Array.from({ length: count }, (_, index) => day(index + 1, change));
  it('shows a long part ten at a time, and gives the focus to the first new row', async () => {
    await draw(many(28)); await open(part('Review')); expect(ids('Review')).toEqual(Array.from({ length: 10 }, (_, index) => `l${25 - index}`)); expect(more('Review')!.textContent).toBe('Show 10 more');
    await press('Review'); expect(ids('Review')).toHaveLength(20); expect(document.activeElement).toBe(row('l15').querySelector('summary')); expect(more('Review')!.textContent).toBe('Show 5 more');
    await press('Review'); expect(ids('Review')).toHaveLength(25); expect(document.activeElement).toBe(row('l5').querySelector('summary')); expect(more('Review')).toBeNull();
    await draw(many(13)); expect(more('Review')).toBeNull(); expect(ids('Review')).toHaveLength(10);
  });
  it('keeps what is shown when newer ones come and when one is undone', async () => {
    await draw(many(28)); await open(part('Review')); await draw(many(30)); expect(ids('Review')).toEqual(Array.from({ length: 12 }, (_, index) => `l${27 - index}`)); expect(more('Review')!.textContent).toBe('Show 10 more');
    await press('Review'); expect(ids('Review').at(-1)).toBe('l6'); await open(row('l6')); await undo('l6'); await draw(many(30).filter((item) => item.id !== 'l6')); expect(ids('Review').at(-1)).toBe('l7'); expect(document.activeElement).toBe(row('l7').querySelector('summary')); expect(more('Review')!.textContent).toBe('Show 5 more');
  });
  it('shows undone ones ten at a time too', async () => { await draw(many(12, { status: 'undone' })); expect(ids('Undone')).toHaveLength(10); await open(part('Undone')); await press('Undone'); expect(ids('Undone')).toHaveLength(12); expect(document.activeElement).toBe(row('l2').querySelector('summary')); });
  it('says on a closed row how many more lessons it holds, and not once it is open', async () => {
    await draw([one(3, { text: 'A.\nB.\nC.' }), one(2), one(1, { text: 'Alone.' })]); const mark = (id: string) => row(id).querySelector('.learned-more');
    expect(mark('l3')!.querySelector('[aria-hidden="true"]')!.textContent).toBe('+2'); expect(mark('l3')!.querySelector('.tr-sr-only')!.textContent).toBe('and 2 more lessons'); expect(mark('l2')!.querySelector('.tr-sr-only')!.textContent).toBe('and 1 more lesson'); expect(mark('l1')).toBeNull();
    expect(row('l3').querySelector('summary > span')!.contains(mark('l3'))).toBe(false); await open(row('l3')); expect(mark('l3')).toBeNull();
  });
  it('does not undo twice while the first is under way', async () => { await draw(some(1), true); expect(row('l1').querySelector('button')!.getAttribute('aria-disabled')).toBe('true'); await undo('l1'); expect(undone).toEqual([]); });
});

describe('the same on every screen', () => {
  const waiting = one(1, { id: 'p', status: 'pending', text: 'Waits.\nAll of it.' }); const all = [...some(6), waiting, one(2, { id: 'u', status: 'undone', text: 'Taken back.' })];
  const sent = all.map(({ kind, status, routine, at, text }) => ({ kind, status, routine, at, text }));
  const folded = (text: string) => { const at = [...page.querySelectorAll('li, p, div')].filter((item) => item.textContent!.includes(text)).at(-1)!; return Boolean(at.closest('details.learned-part, [data-learned]')); };
  it('a bot’s settings: what waits whole and first, undone ones in a closed part of their own', async () => {
    await act(async () => { root.render(<LearnedList name="Ops" view={{ on: true, items: all }} busy={false} onSwitch={() => {}} onApprove={() => {}} onDismiss={() => {}} onUndo={() => {}} onReview={() => {}} />); });
    expect(folded('Waits.')).toBe(false); expect(page.textContent!.indexOf('Waits.')).toBeLessThan(page.textContent!.indexOf('12 lessons')); expect(part('Undone (1)').open).toBe(false); expect(part('Undone').querySelector('button')).toBeNull(); expect(part('Review a pull request (6)')).toBeTruthy();
  });
  it('the phone and a linked computer, to read', async () => {
    for (const element of [<BotLearned bot={{ name: 'Ops', learned: sent }} />, <LinkedLearned bot={{ name: 'Ops', learned: sent }} />]) {
      await act(async () => { root.render(element); }); expect(page.textContent).toContain('12 lessons from 1 routine'); expect(page.textContent).not.toContain('newest 20'); expect(folded('Waits.')).toBe(false); expect(page.querySelectorAll('.learned-parts > ul > li')).toHaveLength(3); expect(part('Review a pull request (6)')).toBeTruthy(); expect(part('Undone (1)')).toBeTruthy(); expect(page.querySelector('button')).toBeNull();
      const first = page.querySelector<HTMLDetailsElement>('[data-learned] > details')!; const text = first.querySelector('summary > span')!.textContent; await open(first); await act(async () => { root.render({ ...element, props: { bot: { name: 'Ops', learned: sent.map((item) => ({ ...item })) } } }); });
      const again = page.querySelector<HTMLDetailsElement>('[data-learned] > details')!; expect(again.querySelector('summary > span')!.textContent).toBe(text); expect(again.open).toBe(true);
    }
  });
  it('the phone and a linked computer say when only the newest 20 entries were sent', async () => {
    const learned = some(20).map(({ kind, status, routine, at, text }) => ({ kind, status, routine, at, text }));
    for (const element of [<BotLearned bot={{ name: 'Ops', learned }} />, <LinkedLearned bot={{ name: 'Ops', learned }} />]) { await act(async () => { root.render(element); }); expect(page.textContent).toContain('In the newest 20 entries: 40 lessons from 1 routine'); }
  });
});
