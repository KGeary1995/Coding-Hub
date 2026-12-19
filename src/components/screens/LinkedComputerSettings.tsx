import { useState } from 'react';
import type { LinkedComputer } from '../../../shared/remote';
import { PHONE_SETTINGS, type PhoneSetting, type PhoneSettings, type PhoneSettingsChange } from '../../../shared/phone-settings';
import { SETTINGS_SECTIONS } from '../../../shared/settings-index';
import { settingNumber } from '../../../phone/screens';
import { workbench } from '../../runtime/workbench';
import { LinkedPanel } from './LinkedPanel';

const REFUSED: Record<PhoneSetting['kind'], string> = { switch: '', tokens: 'A whole number of 1 or more, or empty for none.', dollars: 'An amount of 0.01 or more, or empty for none.', percent: 'A whole number from 50 to 99, or empty for 80.' };
/** A budget's field: saved when it is left or Enter is pressed, if it holds a different number that computer would take. */
function BudgetField({ setting, value, onSave, onRefuse, disabled }: { setting: PhoneSetting; value: number | null; onSave: (value: number | null) => void; onRefuse: () => void; disabled: boolean }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const commit = () => { const next = settingNumber(setting.kind, text); if (next === undefined) { onRefuse(); return; } if (next !== value) onSave(next); };
  return <input className="ui-input linked-prefs-number" type="number" disabled={disabled} aria-label={setting.name} value={text} placeholder={setting.kind === 'percent' ? '80' : 'None'} onChange={(event) => setText(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}
/**
 * Another computer's everyday settings (its phones' Settings: what agents may do, alerts and budgets), read from it and
 * saved there as each is changed. Only these: anything that takes a path, a program or a secret (sync, backups, phone access,
 * sign-ins) is changed on that computer itself, and the computer refuses the rest.
 */
export function PrefsView({ computer, values, save, refuse }: { computer: LinkedComputer; values: PhoneSettings; save: (field: string, change: PhoneSettingsChange) => void; refuse: (field: keyof PhoneSettings) => void }) {
  return <>{SETTINGS_SECTIONS.map((section) => { const settings = PHONE_SETTINGS.filter((setting) => setting.section === section.id); return settings.length ? <div key={section.id} className="ui-card"><div className="ui-card-head"><h3>{section.title}</h3></div>
    {settings.map((setting) => { const value = values[setting.field];
      return <label key={setting.field} className="linked-prefs-row"><span><strong>{setting.name}</strong><small className="muted">{setting.note}</small></span>
        {setting.kind === 'switch' ? <input type="checkbox" role="switch" checked={value === true} disabled={!computer.connected} onChange={(event) => save(setting.field, { [setting.field]: event.target.checked })} />
          : <BudgetField key={String(value)} setting={setting} disabled={!computer.connected} value={value as number | null} onSave={(next) => save(setting.field, { [setting.field]: next })} onRefuse={() => refuse(setting.field)} />}</label>; })}</div> : null; })}
    <p className="muted">Everything else in Settings is changed on {computer.name}: backups, sync, phone access, other computers, sign-ins and updates.</p></>;
}
export function LinkedComputerSettings({ computer, onChannels }: { computer: LinkedComputer; onChannels: () => void }) {
  const [now, setNow] = useState<PhoneSettings | null>(null); const [said, setSaid] = useState<{ field: string; text: string; error: boolean } | null>(null);
  return <LinkedPanel<PhoneSettings> computer={computer} title="Settings" request={(id) => ({ action: 'linked-prefs', id })} onChannels={onChannels}>{(read) => {
    const values = now ?? read;
    const save = (field: string, change: PhoneSettingsChange) => {
      setSaid(null);
      void workbench<PhoneSettings>({ action: 'linked-prefs-change', id: computer.id, change }).then((answer) => { setNow(answer); setSaid({ field, text: `Saved on ${computer.name}.`, error: false }); }).catch((reason: Error) => setSaid({ field, text: reason.message, error: true }));
    };
    const refuse = (field: keyof PhoneSettings) => setSaid({ field, text: REFUSED[PHONE_SETTINGS.find((setting) => setting.field === field)!.kind], error: true });
    return <><PrefsView computer={computer} values={values} save={save} refuse={refuse} />{said && <p className={said.error ? 'error-message' : 'muted'} role={said.error ? 'alert' : 'status'}>{PHONE_SETTINGS.find((setting) => setting.field === said.field)?.name}: {said.text}</p>}</>;
  }}</LinkedPanel>;
}
