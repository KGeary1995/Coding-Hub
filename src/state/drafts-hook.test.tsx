// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useDraft } from './drafts';

let host: HTMLElement; let root: ReturnType<typeof createRoot>;
let write: (next: string | ((current: string) => string)) => void = () => {};
function Field({ name }: { name: string }) { const [text, setText] = useDraft(name, ''); write = setText; return <p>{text || 'empty'}</p>; }
const draw = (name: string) => act(() => root.render(<Field name={name} />));
beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); root = createRoot(host); });
afterEach(() => act(() => root.unmount()));

it('redraws on each change, outlives the component, and shows the draft of the key it is given', () => {
  draw('hook:a'); expect(host.textContent).toBe('empty');
  act(() => write('first')); act(() => write((text) => `${text} line`)); expect(host.textContent).toBe('first line');
  draw('hook:b'); expect(host.textContent).toBe('empty'); act(() => write('other'));
  act(() => root.unmount()); root = createRoot(host); draw('hook:a'); expect(host.textContent).toBe('first line');
  draw('hook:b'); expect(host.textContent).toBe('other'); act(() => write('')); expect(host.textContent).toBe('empty');
});
