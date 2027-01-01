// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { RemoteSide } from '../../../shared/remote';
import { useRemoteSides } from '../../state/remote-sides';
import { changeDraft, chatDraft, RemoteChat } from './RemoteChat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let cleanup: (() => void) | undefined; afterEach(() => { cleanup?.(); cleanup = undefined; useRemoteSides.setState({ bySession: {} }); changeDraft('lead', () => ({ text: '', images: [] })); });
const side = (status: RemoteSide['status']): RemoteSide => ({ id: 'side', engine: 'claude', agent: 'Claude', runId: null, status, error: status === 'exited' ? 'Claude has not saved this conversation yet.' : null });
const say = (value: RemoteSide | null) => useRemoteSides.setState({ bySession: { lead: { can: true, side: value } } });

describe('a question asked on the side as /btw, whose copy cannot start', () => {
  for (const [when, early] of [['before the computer has answered', true], ['after it', false]] as const) it(`goes back in the box once, when its panel says so ${when}`, async () => {
    say(null); changeDraft('lead', () => ({ text: '/btw too soon?', images: [] }));
    let answer = () => {}; const host = document.body.appendChild(document.createElement('div')); const root = createRoot(host); cleanup = () => { act(() => root.unmount()); host.remove(); };
    await act(async () => { root.render(<RemoteChat sessionId="lead" runId="r" engine="claude" running send={async () => {}} aside={() => new Promise<void>((resolve) => { answer = resolve; })} />); });
    const box = () => host.querySelector<HTMLTextAreaElement>('.chat-composer textarea')!; expect(box().value).toBe('/btw too soon?');
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.getAttribute('aria-label') === 'Send' || button.textContent!.trim() === 'Send')!.click(); });
    if (early) { await act(async () => say(side('exited'))); await act(async () => answer()); } else { await act(async () => answer()); expect(box().value, 'taken').toBe(''); await act(async () => say(side('exited'))); }
    expect(box().value).toBe('/btw too soon?'); expect(chatDraft('lead').text).toBe('/btw too soon?');
  });
  for (const [what, asked, written, left] of [['more was written to it', '/btw too soon?', '/btw too soon? And why?', '/btw too soon? And why?'], ['more was written to one typed otherwise', '/Btw   too soon?', '/Btw   too soon? And why?', '/Btw   too soon? And why?'], ['its words were changed', '/btw too soon?', '/btw far too soon?', '/btw far too soon?'], ['something else took its place', '/btw too soon?', 'Go on', '/btw too soon?\n\nGo on']] as const) it(`is not put before itself, nor lost, when ${what} while it was on its way`, async () => {
    say(null); changeDraft('lead', () => ({ text: asked, images: [] }));
    let answer = () => {}; const host = document.body.appendChild(document.createElement('div')); const root = createRoot(host); cleanup = () => { act(() => root.unmount()); host.remove(); };
    await act(async () => { root.render(<RemoteChat sessionId="lead" runId="r" engine="claude" running send={async () => {}} aside={() => new Promise<void>((resolve) => { answer = resolve; })} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(); }); await act(async () => changeDraft('lead', (draft) => ({ ...draft, text: written }))); await act(async () => say(side('exited'))); await act(async () => answer());
    expect(chatDraft('lead').text).toBe(left);
  });
  it('goes back before another one that came after something else had taken its place', async () => {
    say(null); changeDraft('lead', () => ({ text: '/btw too soon?', images: [] })); let answer = () => {}; const host = document.body.appendChild(document.createElement('div')); const root = createRoot(host); cleanup = () => { act(() => root.unmount()); host.remove(); };
    await act(async () => { root.render(<RemoteChat sessionId="lead" runId="r" engine="claude" running send={async () => {}} aside={() => new Promise<void>((resolve) => { answer = resolve; })} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(); }); const write = (text: string) => act(async () => changeDraft('lead', (draft) => ({ ...draft, text })));
    await write('Go on'); await act(async () => answer()); await write('/btw and this?'); await act(async () => say(side('exited')));
    expect(chatDraft('lead').text).toBe('/btw too soon?\n\n/btw and this?');
  });
  it('goes back before another one written after it was taken', async () => {
    say(null); changeDraft('lead', () => ({ text: '/btw too soon?', images: [] })); const host = document.body.appendChild(document.createElement('div')); const root = createRoot(host); cleanup = () => { act(() => root.unmount()); host.remove(); };
    await act(async () => { root.render(<RemoteChat sessionId="lead" runId="r" engine="claude" running send={async () => {}} aside={async () => {}} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(); }); expect(chatDraft('lead').text, 'taken').toBe(''); await act(async () => changeDraft('lead', (draft) => ({ ...draft, text: '/btw and this?' }))); await act(async () => say(side('exited')));
    expect(chatDraft('lead').text).toBe('/btw too soon?\n\n/btw and this?');
  });
  it('does not come back once the person, who had changed it while it was on its way, wrote another over it', async () => {
    say(null); changeDraft('lead', () => ({ text: '/btw too soon?', images: [] })); let answer = () => {}; const host = document.body.appendChild(document.createElement('div')); const root = createRoot(host); cleanup = () => { act(() => root.unmount()); host.remove(); };
    await act(async () => { root.render(<RemoteChat sessionId="lead" runId="r" engine="claude" running send={async () => {}} aside={() => new Promise<void>((resolve) => { answer = resolve; })} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(); }); const write = (text: string) => act(async () => changeDraft('lead', (draft) => ({ ...draft, text })));
    await write('/btw far too soon?'); await act(async () => answer()); expect(chatDraft('lead').text, 'it stays, as changed').toBe('/btw far too soon?'); await write('/btw and this?'); await act(async () => say(side('exited')));
    // All that went is what they wrote over themselves, in the box before them.
    expect(chatDraft('lead').text).toBe('/btw and this?');
  });
  it('goes back in the box once when the computer then refuses it, and says why', async () => {
    say(null); changeDraft('lead', () => ({ text: '/btw too soon?', images: [] }));
    let refuse = (_: Error) => {}; const host = document.body.appendChild(document.createElement('div')); const root = createRoot(host); cleanup = () => { act(() => root.unmount()); host.remove(); };
    await act(async () => { root.render(<RemoteChat sessionId="lead" runId="r" engine="claude" running send={async () => {}} aside={() => new Promise<void>((_, reject) => { refuse = reject; })} />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(); }); await act(async () => say(side('exited'))); await act(async () => refuse(new Error('That chat has ended.')));
    expect(host.querySelector<HTMLTextAreaElement>('.chat-composer textarea')!.value).toBe('/btw too soon?'); expect(chatDraft('lead').text).toBe('/btw too soon?'); expect(host.textContent).toContain('That chat has ended.');
  });
});
