import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MemoryLock } from '../../shared/hub';
import { FirstSync, notesPlace } from './HubPanels';
import { lockQuestion, lockWords, MemoryLockCard, namesOf, NOT_COVERED, Strangers } from './MemoryLock';

const OFF: MemoryLock = { on: false, state: 'off', available: true, left: null, problem: null };
const actions = { set: () => {}, fetchKey: () => {}, enterCode: () => {}, showCode: () => {} };
const card = (lock: Partial<MemoryLock>, more: { asking?: 'on' | 'off'; busy?: boolean; waiting?: boolean } = {}) => renderToStaticMarkup(<MemoryLockCard lock={{ ...OFF, ...lock }} computers={['Desk', 'Laptop']} busy={more.busy ?? false} waiting={more.waiting ?? false} asking={more.asking ?? null} setAsking={() => {}} actions={actions} />);

describe('encryption of the notes on Google Drive, on the Memory page', () => {
  it('is off until turned on, and asks first with the computers to update', () => {
    expect(card({})).toContain('aria-checked="false"'); expect(card({})).toContain('can read the notes there'); expect(card({})).not.toContain('Encrypt them'); expect(card({})).not.toContain('Show recovery code');
    const asked = card({}, { asking: 'on' }); expect(asked).toContain('Update Trace on Desk and Laptop and any other computer first'); expect(asked).toContain('puts plain ones back'); expect(asked).toContain('>Encrypt them<'); expect(asked).toContain('>Not now<'); expect(asked).toMatch(/<details class="ui-how" open="">/); expect(card({})).toMatch(/<details class="ui-how">/);
    expect(lockQuestion([])).toContain('Update Trace on your other computers first'); expect(namesOf(['A', 'B', 'C'])).toBe('A, B and C');
  });
  it('always says what stays readable, and what losing the key means', () => {
    for (const state of ['off', 'on', 'needs-key'] as const) for (const line of NOT_COVERED) expect(card({ state, on: state !== 'off' })).toContain(line);
    expect(NOT_COVERED.join(' ')).toMatch(/folder names.*FileVault or BitLocker.*AI-Coding-Hub-Sync.*30 days.*cannot be read again/);
  });
  it('shows how far it is, and offers the recovery code only where the key is', () => {
    const on = card({ on: true, state: 'on' }); expect(on).toContain('aria-checked="true"'); expect(on).toContain('Show recovery code'); expect(on).toContain('not in Google Drive');
    expect(card({ on: true, state: 'on', left: 1 })).toContain('Encrypting the notes on Google Drive: 1 project to go.'); expect(lockWords({ ...OFF, left: 3 })).toBe('Putting plain notes back on Google Drive: 3 projects to go.');
    expect(card({ on: true, state: 'on' }, { asking: 'off' })).toContain('puts plain notes back on Google Drive');
  });
  it('offers both ways to the key where it is missing, and neither where it could not be kept', () => {
    const needs = card({ on: true, state: 'needs-key' }); expect(needs).toContain('Get the key from my other computers'); expect(needs).toContain('Recovery code<input'); expect(needs).toContain('autoComplete="off"'); expect(needs).not.toContain('Show recovery code'); expect(needs).toContain('Nothing syncs from this computer until it has the key.');
    expect(needs).toContain('someone must be there to say yes'); const waits = card({ on: true, state: 'needs-key' }, { waiting: true }); expect(waits).toContain('Waiting for an answer…'); expect(waits).toContain('closes after 2 minutes'); expect(waits).toMatch(/Recovery code<input(?![^>]*disabled)/);
    expect(card({ on: true, state: 'needs-key', problem: 'Its record cannot be read.' })).toContain('Its record cannot be read.');
    const cannot = card({ on: true, state: 'needs-key', available: false }); expect(cannot).not.toContain('Get the key'); expect(cannot).toContain('cannot keep the key safely');
  });
  it('cannot be turned on without a safe place for the key or without Drive, and can always be turned off', () => {
    const disabled = /role="switch"[^>]*disabled=""/; expect(card({ available: false })).toMatch(disabled); expect(card({ state: 'offline' })).toMatch(disabled); expect(card({})).not.toMatch(disabled);
    expect(card({ on: true, state: 'offline', available: false })).not.toMatch(disabled); expect(lockWords({ ...OFF, state: 'elsewhere' })).toContain('nothing syncs from this one');
  });
  it('names plain notes that this computer does not have before they are brought in', () => {
    expect(renderToStaticMarkup(<Strangers notes={[]} busy={false} onBringIn={() => {}} />)).toBe('');
    const html = renderToStaticMarkup(<Strangers notes={Array.from({ length: 7 }, (_, index) => ({ id: String(index), title: `<b>Note ${index}` }))} busy={false} onBringIn={() => {}} />);
    expect(html).toContain('7 notes on Google Drive are not encrypted and not on this computer'); expect(html).toContain('&lt;b&gt;Note 4'); expect(html).not.toContain('Note 5'); expect(html).toContain('and 2 more'); expect(html).toContain('Bring them in'); expect(html).toContain('Your agents read every note brought in.');
  });
});
describe('a project nobody has said yes or no to', () => {
  it('gets the choice instead of the switch; an unreadable Drive is not a no', () => {
    expect(notesPlace(null)).toBeNull(); expect(notesPlace({ here: false, by: null, chosen: false })).toBe('undecided'); expect(notesPlace({ here: false, by: null, chosen: null })).toBe('synced'); expect(notesPlace({ here: false, by: null, chosen: true })).toBe('synced');
    expect(notesPlace({ here: true, by: null, chosen: false })).toBe('kept'); expect(notesPlace({ here: false, by: 'Desk', chosen: true })).toBe('kept');
    const html = renderToStaticMarkup(<FirstSync busy={false} onSync={() => {}} onKeep={() => {}} />); expect(html).toContain('Sync it'); expect(html).toContain('Keep it here'); expect(html).toContain('only on this computer until you choose');
  });
});
