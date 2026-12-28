// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const projects = vi.hoisted(() => ({ list: [{ directory: '/work/alpha', name: 'alpha', open: true }] as { directory: string; name: string; open: boolean; ofAnother?: true }[] }));
vi.mock('./api', () => ({ api: vi.fn(async () => ({ json: async () => ({ projects: projects.list }) })) }));
import type { RemoteBots } from '../shared/remote';
import { AddBotForm, AddTeamForm, COPY_NOTE } from './bot-manage';

/** Copying a bot, clicked through: a copy may bring Full access with it, so nothing is sent before the person's yes, and only that yes says so. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let page: HTMLElement; const manage = vi.fn(async (_request: unknown, _done: string) => true); const close = vi.fn();
const button = (name: string) => [...page.querySelectorAll('button')].find((item) => item.textContent === name)!; const click = (name: string) => act(async () => { button(name).click(); });
const set = (field: string, value: string) => act(async () => {
  const label = [...page.querySelectorAll('label')].find((item) => item.textContent!.startsWith(field))!; const control = label.querySelector<HTMLInputElement | HTMLSelectElement>('input, select')!;
  const kind = control.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement; Object.getOwnPropertyDescriptor(kind.prototype, 'value')!.set!.call(control, value); control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});
beforeEach(() => { manage.mockClear(); manage.mockResolvedValue(true); close.mockClear(); page = document.createElement('div'); document.body.append(page); root = createRoot(page); });
afterEach(() => { act(() => root.unmount()); page.remove(); });

describe('a copy of a bot, made on the phone', () => {
  const show = () => act(async () => { root.render(<AddBotForm team={{ key: 'web', name: 'Web' }} bots={[{ id: 'bot-1', name: 'Vera' }]} hasLead manage={manage} close={close} />); });
  it('is asked about first, not made on Not now, and says it was confirmed on yes', async () => {
    await show(); await set('Name', ' Vera 2 '); await set('As', 'copy:bot-1'); await click('Add'); expect(page.textContent).toContain(COPY_NOTE); expect(manage).not.toHaveBeenCalled();
    await click('Not now'); expect(page.textContent).not.toContain(COPY_NOTE); expect(manage).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
    await click('Add'); await click('Yes, make the copy'); expect(manage.mock.calls).toEqual([[{ action: 'bot-add', team: 'web', name: 'Vera 2', copyOf: 'bot-1', confirmFull: true }, 'Vera 2 joined Web.']]); expect(close).toHaveBeenCalledTimes(1);
  });
  it('stays open when the computer refuses it; a bot by its role is added at once, without a word of Full access', async () => {
    manage.mockResolvedValue(false); await show(); await set('Name', 'Vera 2'); await set('As', 'copy:bot-1'); await click('Add'); await click('Yes, make the copy'); expect(manage).toHaveBeenCalledTimes(1); expect(close).not.toHaveBeenCalled(); expect(button('Add')).toBeTruthy();
    manage.mockClear(); await set('As', 'reviewer'); await click('Add'); expect(manage.mock.calls[0][0]).toEqual({ action: 'bot-add', team: 'web', name: 'Vera 2', role: 'reviewer' });
  });
});
describe('Add a team on the phone', () => {
  afterEach(() => { projects.list = [{ directory: '/work/alpha', name: 'alpha', open: true }]; });
  const show = () => act(async () => { root.render(<AddTeamForm teams={[]} manage={manage} close={close} />); });
  it('leaves out a copy of another project, which the computer would refuse, also as the first choice', async () => {
    projects.list = [{ directory: '/work/alpha-copy', name: 'alpha-copy', open: true, ofAnother: true }, { directory: '/work/alpha', name: 'alpha', open: false }];
    await show(); expect(page.textContent).not.toContain('alpha-copy'); await click('Add the team'); expect(manage.mock.calls[0][0]).toEqual({ action: 'team-add', directory: '/work/alpha', start: 'lead' });
  });
  it('says so when only copies are listed', async () => {
    projects.list = [{ directory: '/work/alpha-copy', name: 'alpha-copy', open: true, ofAnother: true }]; await show(); expect(page.textContent).toContain('The computer lists no project to add a team for.');
  });
});
describe('a team like another one, made on the phone', () => {
  const teams = [{ key: 'web', name: 'Web' }] as unknown as RemoteBots['teams']; const show = () => act(async () => { root.render(<AddTeamForm teams={teams} manage={manage} close={close} />); });
  it('is asked about first too; a new team with only a lead is not', async () => {
    await show(); await set('Begin with', 'like:web'); await click('Add the team'); expect(page.textContent).toContain(COPY_NOTE); expect(manage).not.toHaveBeenCalled(); await click('Not now'); expect(manage).not.toHaveBeenCalled();
    await click('Add the team'); await click('Yes, make the copies'); expect(manage.mock.calls[0]).toEqual([{ action: 'team-add', directory: '/work/alpha', start: { like: 'web' }, confirmFull: true }, 'A team for alpha was added.']); expect(close).toHaveBeenCalledTimes(1);
    manage.mockClear(); await set('Begin with', 'lead'); await click('Add the team'); expect(manage.mock.calls[0][0]).toEqual({ action: 'team-add', directory: '/work/alpha', start: 'lead' });
  });
});
