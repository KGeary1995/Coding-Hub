import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Lock, TriangleAlert } from 'lucide-react';
import type { DeviceSyncStatus, MemoryLock, MemoryNote } from '../../shared/hub';
import { hubCall } from '../state/hub-store';
import { ConfirmStep } from './ConfirmStep';
import { Feedback, useOperation } from './HubPanels';
import { SwitchField } from './Switch';

/** How often the page asks how far the encryption of the notes on Drive is while it runs. */
const LEFT_MS = 3000;
/** "Desk", "Desk and Laptop", "Desk, Laptop and Studio". */
export const namesOf = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
/** What is asked before encryption is turned on. Trace knows the computers that sync here, not which version each runs. */
export function lockQuestion(computers: string[]): string {
  return `Encrypt the notes on Google Drive? Update Trace on ${computers.length ? `${namesOf(computers)} and any other computer` : 'your other computers'} first: an older version cannot read encrypted notes and puts plain ones back. Each computer then needs the key, from this one or by the recovery code.`;
}
/** One line under the switch, by what this computer's choice comes to. */
export function lockWords(lock: MemoryLock): string {
  if (!lock.available && !lock.on) return 'This computer cannot keep the key safely, so notes cannot be encrypted from here.';
  if (lock.state === 'offline') return lock.on ? 'On. Google Drive cannot be read right now; notes are encrypted before they go there.' : 'Google Drive cannot be read right now.';
  if (lock.state === 'elsewhere') return 'Another computer encrypts the notes on Google Drive, and it is off here, so nothing syncs from this one. Turn it on here, or off there.';
  if (lock.state === 'needs-key') return 'Nothing syncs from this computer until it has the key.';
  if (lock.left) return `${lock.state === 'on' ? 'Encrypting the notes on Google Drive' : 'Putting plain notes back on Google Drive'}: ${lock.left} ${lock.left === 1 ? 'project' : 'projects'} to go.`;
  if (lock.state === 'on') return 'Notes are encrypted on this computer before they go to Google Drive. Your other computers need the key to read them.';
  return 'Off: anyone who can open your Google Drive can read the notes there.';
}
/** What encryption leaves as it is, said before and after it is turned on. */
export const NOT_COVERED = [
  'Project folder names, and each note’s date and size, stay visible on Google Drive.',
  'Notes on your computers are not encrypted by Trace. FileVault or BitLocker does that.',
  'The AI-Coding-Hub-Sync folder, with settings, shared rules and usage, is not changed.',
  'Google Drive keeps the deleted plain copies in its Trash for up to 30 days.',
  'If every computer and the recovery code are lost, the copies on Google Drive cannot be read again.',
];
export interface LockActions { set(on: boolean): void; fetchKey(): void; enterCode(code: string): void; showCode(): void }
/** The card itself: `asking` is the question that stands open. */
export function MemoryLockCard({ lock, computers, busy, error = '', notice = '', waiting = false, actions, asking = null, setAsking }: { lock: MemoryLock; computers: string[]; busy: boolean; error?: string; notice?: string; /** The question stands open on another computer. */ waiting?: boolean; actions: LockActions; asking?: 'on' | 'off' | null; setAsking: (asking: 'on' | 'off' | null) => void }) {
  const [code, setCode] = useState(''); const needs = lock.state === 'needs-key';
  useEffect(() => { if (!needs) setCode(''); }, [needs]);
  return <article className="ui-card memory-lock"><div className="ui-card-head"><Lock aria-hidden="true" /><h3>Encryption</h3></div>
    <div className="memory-keep"><SwitchField checked={lock.on} disabled={busy || waiting || (!lock.on && (!lock.available || lock.state === 'offline'))} onChange={(next) => setAsking(next ? 'on' : 'off')}>Encrypt notes on Google Drive</SwitchField><p className="ui-hint" role="status">{lockWords(lock)}</p>
      {asking === 'on' && !lock.on && <ConfirmStep question={lockQuestion(computers)} action="Encrypt them" keep="Not now" busy={busy} actionClassName="button small primary" onConfirm={() => actions.set(true)} onCancel={() => setAsking(null)} />}
      {asking === 'off' && lock.on && <ConfirmStep question="Stop encrypting? This computer puts plain notes back on Google Drive. While another computer still encrypts them, nothing syncs from here until it is off there too." action="Stop encrypting" keep="Go on encrypting" busy={busy} actionClassName="button small primary" onConfirm={() => actions.set(false)} onCancel={() => setAsking(null)} />}
    </div>
    {needs && <div className="ui-banner warning memory-lock-key"><KeyRound aria-hidden="true" /><div><span>{lock.problem ?? 'The notes on Google Drive are encrypted, and this computer does not have the key.'}</span>
      {lock.available ? <><button type="button" className="button primary small" disabled={busy || waiting} onClick={actions.fetchKey}>{waiting ? 'Waiting for an answer…' : 'Get the key from my other computers'}</button>
        <span className="ui-hint" role="status">{waiting ? 'Answer the question Trace shows on a computer that has the key. It closes after 2 minutes.' : 'Trace asks on the computer that has the key, so someone must be there to say yes.'}</span>
        <form className="hub-toolbar" onSubmit={(event) => { event.preventDefault(); if (code.trim()) actions.enterCode(code); }}><label className="ui-field">Recovery code<input value={code} maxLength={200} autoComplete="off" spellCheck={false} onChange={(event) => setCode(event.target.value)} /></label><button className="button secondary small" disabled={busy || !code.trim()}>Use this code</button></form></>
        : <span>This computer cannot keep the key safely, so it cannot read them.</span>}</div></div>}
    {lock.state === 'on' && <div className="memory-lock-code"><button type="button" className="button secondary small" disabled={busy} onClick={actions.showCode}><KeyRound size={14} aria-hidden="true" />Show recovery code</button><span className="ui-hint">Keep it in a password manager or on paper, not in Google Drive.</span></div>}
    <Feedback error={error} notice={notice} />
    {/* Open beside the question, so it is read before the yes. */}
    <details key={asking ?? ''} className="ui-how" open={asking === 'on'}><summary>What this does not cover</summary><div><ul className="memory-lock-not">{NOT_COVERED.map((line) => <li key={line}>{line}</li>)}</ul></div></details>
  </article>;
}
/** Encryption of the notes on Drive, for every project. `onState`: read again by the page, which shows what waits because of it. */
export function MemoryLockSetting({ driveDirectory, onState }: { driveDirectory: string; onState: (state: MemoryLock['state'] | null) => void }) {
  const [lock, setLock] = useState<MemoryLock | null>(null); const [computers, setComputers] = useState<string[]>([]); const [asking, setAsking] = useState<'on' | 'off' | null>(null); const op = useOperation();
  const read = useCallback(async () => { const value = await hubCall<MemoryLock>({ action: 'memory-lock' }); setLock(value); return value; }, []);
  useEffect(() => { let active = true; hubCall<MemoryLock>({ action: 'memory-lock' }).then((value) => { if (active) setLock(value); }).catch(() => { /* The card is left out. */ }); return () => { active = false; }; }, [driveDirectory]);
  useEffect(() => { let active = true; hubCall<DeviceSyncStatus>({ action: 'device-sync-status' }).then((status) => { if (active) setComputers(status.computers.filter((item) => item.id !== status.machine.id).map((item) => item.name)); }).catch(() => { /* Asked without names. */ }); return () => { active = false; }; }, []);
  useEffect(() => { onState(lock?.state ?? null); }, [lock?.state, onState]);
  const [waiting, setWaiting] = useState(false); const running = lock !== null && lock.left !== null;
  useEffect(() => { if (!running) return; const timer = setInterval(() => void read().catch(() => { /* Asked again. */ }), LEFT_MS); return () => clearInterval(timer); }, [running, read]);
  // Read again after a failure too: a key that turned out to be missing is asked for here.
  const act = (work: () => Promise<unknown>, notice: string) => void op.run(async () => { setAsking(null); try { await work(); } finally { await read().catch(() => { /* As it was. */ }); } if (notice) op.setNotice(notice); });
  // Waits for a person at the other computer, so it holds nothing else up: a recovery code can be typed meanwhile, and then its answer no longer matters.
  const fetchKey = () => { setWaiting(true); op.setError(''); op.setNotice(''); void (async () => {
    let failed = ''; try { await hubCall({ action: 'memory-lock-fetch' }); } catch (error) { failed = error instanceof Error ? error.message : 'The key could not be fetched.'; }
    const now = await read().catch(() => null); setWaiting(false); if (now?.state === 'on') { if (!failed) op.setNotice('This computer has the key now.'); } else if (failed) op.setError(failed);
  })(); };
  if (!lock) return null;
  return <MemoryLockCard lock={lock} computers={computers} waiting={waiting} busy={op.busy} error={op.error} notice={op.notice} asking={asking} setAsking={setAsking} actions={{
    set: (on) => act(() => hubCall({ action: 'memory-lock-set', on }), on ? 'Notes are encrypted from now on. Show the recovery code and save it, so the notes can be read if this computer is lost.' : 'This computer no longer encrypts notes.'),
    fetchKey, enterCode: (code) => act(() => hubCall({ action: 'memory-lock-code', code }), 'This computer has the key now.'),
    showCode: () => act(() => hubCall({ action: 'memory-lock-show' }), ''),
  }} />;
}
/** Titles shown of the plain notes Drive has and this computer does not. */
const SHOWN = 5;
/** Plain notes found on Drive while they are encrypted: not brought in by themselves, since agents read every note here. */
export function Strangers({ notes, busy, onBringIn }: { notes: Pick<MemoryNote, 'id' | 'title'>[]; busy: boolean; onBringIn: () => void }) {
  if (!notes.length) return null; const one = notes.length === 1;
  return <div className="ui-banner warning memory-strangers"><TriangleAlert aria-hidden="true" /><div><span>{one ? '1 note on Google Drive is not encrypted and not on this computer' : `${notes.length} notes on Google Drive are not encrypted and not on this computer`}. An older Trace wrote {one ? 'it' : 'them'}, or someone else who can open that folder. Your agents read every note brought in.</span>
    <ul>{notes.slice(0, SHOWN).map((note) => <li key={note.id}>{note.title}</li>)}{notes.length > SHOWN && <li>and {notes.length - SHOWN} more</li>}</ul>
    <button type="button" className="button secondary small" disabled={busy} onClick={onBringIn}>Bring {one ? 'it' : 'them'} in</button></div></div>;
}
