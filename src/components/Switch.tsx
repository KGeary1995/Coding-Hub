import { useId, type ReactNode } from 'react';

/**
 * The switch (docs/design/midnight/README.md, section 3: `.ui-switch`): a setting that acts as soon as it is pressed. A
 * button with role="switch", so Space and Enter press it and a screen reader says on or off; its words are a label
 * (`htmlFor` its id) or `label`.
 */
export function Switch({ checked, onChange, id, label, describedBy, disabled = false, busy = false, small = false }: { checked: boolean; onChange: (on: boolean) => void; id?: string; label?: string; describedBy?: string; disabled?: boolean; busy?: boolean; small?: boolean }) {
  // While its change saves (`busy`) it stays focusable, so the keyboard stays on it: presses are ignored, not disabled.
  return <button type="button" role="switch" id={id} className={`ui-switch${small ? ' small' : ''}`} aria-checked={checked} aria-label={label} aria-describedby={describedBy} disabled={disabled} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => { if (!busy) onChange(!checked); }} />;
}
/** A switch with its words after it, on one line, where a check box that acted at once stood among other controls. */
export function SwitchField({ checked, onChange, disabled = false, label, children }: { checked: boolean; onChange: (on: boolean) => void; disabled?: boolean; label?: string; children: ReactNode }) {
  const id = useId();
  return <span className="ui-switch-line"><Switch id={id} checked={checked} onChange={onChange} disabled={disabled} label={label} /><label htmlFor={id}>{children}</label></span>;
}
