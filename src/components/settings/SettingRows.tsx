import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Check, FolderOpen, TriangleAlert, type LucideIcon } from 'lucide-react';
import { create } from 'zustand';
import type { HubPreferences, UsageRecord } from '../../../shared/hub';
import { hubCall, updatePreferences, useHubStore } from '../../state/hub-store';
import { forgetChange, recordChange, revertChanges, type SettingChange } from '../../state/settings-section';
import { refreshSynced } from '../../runtime/use-native-host';
import { Switch } from '../Switch';
import { readNumber } from './number-field';

/** Bumped after a change to the Drive folder settings, so Sync between computers reads its state again. */
export const useSyncKey = create<{ key: number }>(() => ({ key: 0 }));
const BUDGETS: (keyof HubPreferences)[] = ['dailyTokens', 'dailyCost', 'limitWarning', 'prices'];
const SYNC: (keyof HubPreferences)[] = ['syncDevices', 'driveDirectory', 'folderId'];
/** Something a saved change sets going that did not work: the setting itself was saved (and can be undone). */
export class FollowUpError extends Error {}
/** What a saved change sets going: the day's budgets are measured again, and a sync turned on (or moved) runs once now. */
async function afterSave(keys: (keyof HubPreferences)[], saved: HubPreferences) {
  const step = async (what: string, work: () => Promise<void>) => { try { await work(); } catch (e) { throw new FollowUpError(`${what}: ${e instanceof Error ? e.message : 'it did not answer'}`); } };
  if (keys.some((key) => BUDGETS.includes(key))) await step('Today’s use could not be measured again', async () => useHubStore.getState().setUsage(await hubCall<UsageRecord[]>({ action: 'usage' })));
  if (!keys.some((key) => SYNC.includes(key))) return;
  // Sync between computers reads its state again whether or not the sync could run.
  try { if (saved.syncDevices) await step('Sync between computers could not run now', async () => { await hubCall({ action: 'device-sync-now' }); await refreshSynced(); }); }
  finally { useSyncKey.setState((state) => ({ key: state.key + 1 })); }
}
/**
 * Saves preferences as soon as a setting changes (no Save bar since 1.65), through the host's update-preferences (the
 * config is written with a hash check, a backup and an atomic replace), and lists the change with an Undo that puts back
 * exactly what was there. The change is listed as soon as it is saved; what it sets going after (a sync, the day's use)
 * fails as a FollowUpError, which says so without saying the setting failed.
 */
export async function savePreferences(changes: Partial<HubPreferences>, label: string, value: string, unset: (keyof HubPreferences)[] = []): Promise<HubPreferences> {
  const before = useHubStore.getState().preferences; const keys = [...Object.keys(changes), ...unset] as (keyof HubPreferences)[];
  const saved = await updatePreferences(changes, unset);
  recordChange(label, value, async () => { const back = revertChanges(useHubStore.getState().preferences, before, keys); await afterSave(keys, await updatePreferences(back.changes, back.unset)); });
  await afterSave(keys, saved);
  return saved;
}

/**
 * Undoes a listed change and takes it off the list; returns what went wrong, or ''. One put back whose follow-up did not
 * work (a FollowUpError) is off the list too: nothing is left to undo.
 */
export async function undoChange(change: SettingChange): Promise<string> {
  try { await change.undo(); forgetChange(change.id); return ''; }
  catch (e) { if (e instanceof FollowUpError) forgetChange(change.id); return e instanceof Error ? e.message : 'The change could not be undone.'; }
}

/** A change in hand: busy while it saves, its error, and "Saved" beside it for a moment after. */
export function useSave() {
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [note, setNote] = useState(''); const [saved, setSaved] = useState(false); const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = () => { setSaved(true); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setSaved(false), 2500); };
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setError(''); setNote('');
    try { await work(); flash(); }
    // Saved, and something after it did not work: said as a note, not as the setting failing.
    catch (e) { if (e instanceof FollowUpError) { flash(); setNote(e.message); } else setError(e instanceof Error ? e.message : 'The setting could not be saved.'); } finally { setBusy(false); }
  }
  return { busy, error, note, saved, setError, run };
}
/** "Saved": the setting's own confirmation, beside its words, read out politely. */
export function SavedNote({ shown }: { shown: boolean }) { return <span className="tr-saved" role="status">{shown && <><Check aria-hidden="true" />Saved</>}</span>; }

/** A card of settings (the section's cards, docs/design/midnight section 6). */
export function SettingsCard({ title, icon: Icon, badge, actions, caption, advanced, wide, className = '', children }: { title: string; icon: LucideIcon; badge?: ReactNode; actions?: ReactNode; caption?: ReactNode; advanced?: boolean; wide?: boolean; className?: string; children: ReactNode }) {
  return <article className={`ui-card tr-settings-card${wide ? ' tr-wide' : ''} ${className}`.trim()} aria-label={title}>
    <div className="ui-card-head"><Icon aria-hidden="true" /><h3>{title}</h3>{badge}{advanced && <span className="ui-badge neutral">Advanced</span>}{actions && <div className="ui-card-actions">{actions}</div>}</div>
    {caption && <p className="tr-card-caption">{caption}</p>}
    <div className="tr-setting-rows">{children}</div>
  </article>;
}

interface RowWords { label: string; hint?: ReactNode; applies?: string; help?: string; advanced?: boolean }
/** A setting's words: its label, its Advanced mark and Saved, one line about it, when it reaches channels, and its error. */
function Words({ id, label, hint, applies, advanced, saved, error, note, control = true, children }: RowWords & { id: string; saved: boolean; error: string; note?: string; control?: boolean; children?: ReactNode }) {
  return <div className="tr-setting-text">
    <div className="tr-setting-line">{control ? <label htmlFor={id}>{label}</label> : label && <span className="tr-setting-name" id={id}>{label}</span>}{advanced && <span className="ui-badge neutral">Advanced</span>}<SavedNote shown={saved} /></div>
    {hint && <p className="tr-setting-hint" id={`${id}-hint`}>{hint}</p>}{applies && <p className="tr-setting-applies">{applies}</p>}
    {children}{note && <p className="tr-setting-note" role="status">{note}</p>}{error && <p className="error-message" role="alert">{error}</p>}
  </div>;
}
/** The attributes Settings reads off a setting: its name (Find a setting marks it) and what the panel beside says of it. */
const rowData = ({ label, help, applies }: RowWords) => ({ 'data-setting': label, 'data-help': help, 'data-applies': applies ?? 'At once' });

/** A switch before its words: a preference saved as it is pressed. `on` reads it (on unless false, by default). */
export function PrefSwitch<K extends keyof HubPreferences>({ field, on = (value) => value !== false, disabled, restart, ...words }: RowWords & { field: K; on?: (value: HubPreferences[K]) => boolean; disabled?: boolean; restart?: boolean }) {
  const value = useHubStore((state) => state.preferences[field]); const checked = on(value);
  // A setting that needs a restart says so while it differs from what Trace started with, wherever Settings has been since.
  const started = useHubStore((state) => state.startedWith ? on(state.startedWith[field]) : checked);
  return <SwitchRow {...words} checked={checked} disabled={disabled} restart={restart ? started : undefined} onChange={(next) => savePreferences({ [field]: next } as Partial<HubPreferences>, words.label, next ? 'On' : 'Off')} />;
}
/** A switch row for any setting that saves itself (`onChange` saves it). `restart`: how Trace started; a restart is asked for while it differs. */
export function SwitchRow({ checked, onChange, disabled, restart, children, ...words }: RowWords & { checked: boolean; onChange: (on: boolean) => Promise<unknown>; disabled?: boolean; restart?: boolean; children?: ReactNode }) {
  const id = useId(); const save = useSave();
  return <div className="tr-setting switch" {...rowData(words)}>
    <Switch id={id} checked={checked} disabled={disabled} busy={save.busy} describedBy={words.hint ? `${id}-hint` : undefined} onChange={(next) => void save.run(() => onChange(next))} />
    <Words id={id} {...words} saved={save.saved} error={save.error} note={save.note}>
      {restart !== undefined && checked !== restart && <p className="tr-setting-restart" role="status"><TriangleAlert aria-hidden="true" />Restart Trace to use this.</p>}{children}
    </Words>
  </div>;
}
/** Anything that is not one value (a list, facts, buttons) under a setting's label, found by search all the same. */
export function BlockRow({ children, ...words }: RowWords & { children: ReactNode }) {
  const id = useId();
  return <div className="tr-setting block" {...rowData(words)}><Words id={id} {...words} saved={false} error="" control={false}>{children}</Words></div>;
}

/**
 * A field that saves when it is left or Enter is pressed, not on each key (a half-typed 75 is not 7): `commit` turns the
 * text into the value to save, or says what is wrong with it, beside the field. Escape puts the saved value back.
 */
export function FieldRow({ value, commit, onSave, type = 'text', unit, placeholder, min, max, step, wide, mono, button, ...words }: RowWords & { value: string; commit: (text: string) => { error: string } | { value: unknown }; onSave: (value: unknown) => Promise<unknown>; type?: 'text' | 'number'; unit?: string; placeholder?: string; min?: number; max?: number; step?: number | 'any'; wide?: boolean; mono?: boolean; button?: ReactNode }) {
  const id = useId(); const save = useSave(); const [text, setText] = useState(value); const editing = useRef(false); const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!editing.current) setText(value); }, [value]);
  const done = () => {
    if (save.busy) return; editing.current = false;
    // A number field with letters in it reads as empty: said so, not saved as "none".
    if (input.current?.validity.badInput) { save.setError('Type a number.'); return; }
    if (text === value) { save.setError(''); return; }
    const result = commit(text); if ('error' in result) { save.setError(result.error); return; }
    void save.run(() => onSave(result.value));
  };
  return <div className="tr-setting field" {...rowData(words)}>
    <Words id={id} {...words} saved={save.saved} error={save.error} note={save.note}>
      <div className="tr-setting-control"><input ref={input} id={id} type={type} className={`${wide ? 'wide' : ''}${mono ? ' mono' : ''}`} value={text} placeholder={placeholder} min={min} max={max} step={step} spellCheck={false} aria-invalid={save.error ? true : undefined} aria-describedby={words.hint ? `${id}-hint` : undefined} readOnly={save.busy} aria-busy={save.busy || undefined}
        onChange={(e) => { editing.current = true; setText(e.target.value); }} onBlur={done}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } else if (e.key === 'Escape' && (text !== value || e.currentTarget.validity.badInput)) { e.preventDefault(); e.stopPropagation(); editing.current = false; /* Letters in a number field read as '' to React, so an empty setting's field is cleared here. */ if (e.currentTarget.validity.badInput) e.currentTarget.value = value; setText(value); save.setError(''); } }} />
        {unit && <span className="tr-setting-unit">{unit}</span>}{button}</div>
    </Words>
  </div>;
}
/** A number preference: empty saves `empty` (none); otherwise a number in range, rounded when `whole`. */
export function PrefNumber<K extends keyof HubPreferences>({ field, min, max, whole, empty, ...rest }: RowWords & { field: K; min: number; max?: number; whole?: boolean; empty?: 'none' | 'unset'; unit?: string; placeholder?: string; step?: number | 'any' }) {
  const value = useHubStore((state) => state.preferences[field]) as number | null | undefined;
  const commit = (text: string) => readNumber(text, { min, max, whole, optional: Boolean(empty) });
  const onSave = (next: unknown) => next === undefined ? (empty === 'none' ? savePreferences({ [field]: null } as Partial<HubPreferences>, rest.label, 'None') : savePreferences({}, rest.label, 'Default', [field])) : savePreferences({ [field]: next } as Partial<HubPreferences>, rest.label, String(next));
  return <FieldRow {...rest} type="number" min={min} max={max} value={value === null || value === undefined ? '' : String(value)} commit={commit} onSave={onSave} />;
}
/** A folder: typed and saved when left, or chosen with the system's folder picker and saved at once. */
export function PrefFolder({ field, ...rest }: RowWords & { field: 'driveDirectory'; placeholder?: string }) {
  const value = useHubStore((state) => state.preferences[field]); const save = useSave();
  const choose = <button type="button" className="button secondary" disabled={!window.codingHub} aria-disabled={save.busy || undefined} onClick={() => save.busy || void save.run(async () => { const directory = await window.codingHub?.pickDirectory(); if (directory) await savePreferences({ [field]: directory }, rest.label, directory); })}><FolderOpen aria-hidden="true" />Choose folder</button>;
  return <>{save.error && <p className="error-message" role="alert">{save.error}</p>}{save.note && <p className="tr-setting-note" role="status">{save.note}</p>}<FieldRow {...rest} wide mono value={value} commit={(text) => ({ value: text.trim() })} onSave={(next) => savePreferences({ [field]: next as string }, rest.label, String(next) || 'None')} button={choose} /></>;
}
