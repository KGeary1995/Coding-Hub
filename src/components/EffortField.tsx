import { defaultReasoningLabel, effortChoices, effortLabel, type ModelChoice } from '../../shared/model-name';
import type { CodexDefaults } from '../../shared/workbench';

export function EffortField({ engine, models, model, defaults, value = '', change, disabled, bot, seatLabel }: {
  engine: 'claude' | 'codex'; models: ModelChoice[]; model: string; defaults?: CodexDefaults;
  value?: string; change: (value: string) => void; disabled?: boolean; bot?: boolean; seatLabel?: string;
}) {
  const levels = effortChoices(engine, models, model, defaults);
  const saved = value && !levels.includes(value);
  return <label className="ui-field field">Reasoning effort
    <select aria-label={seatLabel ? `${seatLabel} reasoning effort` : bot ? 'Bot reasoning effort' : 'Reasoning effort'} disabled={disabled || (!levels.length && !value)} value={value} onChange={event => change(event.target.value)}>
      <option value="">{defaultReasoningLabel(models, model, engine === 'claude' && model && model !== defaults?.model ? undefined : defaults)}</option>
      {levels.map(level => <option key={level} value={level}>{effortLabel(level) || level}</option>)}
      {saved && <option value={value}>{value} · saved, unavailable</option>}
    </select>
    {(!seatLabel || saved || !levels.length) && <small className="ui-hint">{saved ? 'Choose a supported level or reset to the CLI default.' : !levels.length ? 'This model lists no effort levels.' : bot ? 'Applies to new runs and the next chat after the current reply.' : 'Applies when the local channel starts.'}</small>}
  </label>;
}
