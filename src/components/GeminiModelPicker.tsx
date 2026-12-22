import { useEffect, useState } from 'react';
import type { GeminiModelCatalog } from '../../shared/workbench';
import type { GeminiCLIEngineConfig } from '../../shared/types';
import { workbench } from '../runtime/workbench';
import { MAX_MODEL_LENGTH, modelValue } from '../../shared/schemas';

/** Gemini CLI's model: one of the models agy lists for the signed-in account (each names its effort), or agy's default. */
export function GeminiModelPicker({ config, onChange }: { config: GeminiCLIEngineConfig; onChange: (config: GeminiCLIEngineConfig) => void }) {
  const [catalog, setCatalog] = useState<GeminiModelCatalog | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false; setBusy(true); setError(''); setCatalog(null);
    void workbench<GeminiModelCatalog>({ action: 'gemini-models', profileId: config.accountProfileId }).then((value) => { if (!cancelled) setCatalog(value); }).catch((failure) => { if (!cancelled) setError(failure.message); }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [config.accountProfileId, revision]);
  const listed = catalog?.models.some((item) => item.model === config.model);
  return <label className="model-control ui-field">Model
    {catalog ? <select aria-label="gemini model" value={config.model} onChange={(event) => onChange({ ...config, model: event.target.value })}>
      <option value="">Gemini’s default</option>
      {catalog.models.map((item) => <option key={item.model} value={item.model}>{item.displayName}</option>)}
      {config.model && !listed && <option value={config.model}>{config.model} · saved, not listed now</option>}
    </select> : <input aria-label="gemini model" placeholder="Gemini’s default" maxLength={MAX_MODEL_LENGTH} value={config.model} onChange={(event) => { const model = modelValue(event.target.value); if (model !== null) onChange({ ...config, model }); }} spellCheck={false} />}
    <small className="ui-hint">{busy ? 'Loading models from Gemini…' : catalog ? `${catalog.models.length} models your account can use, as Gemini lists them. The name includes the effort (Low to XHigh).` : 'Enter an exact model ID, or leave blank for Gemini’s default.'} Applies when the channel starts.</small>
    <button type="button" className="quiet-button small" disabled={busy} onClick={() => setRevision((value) => value + 1)}>Refresh Gemini models</button>
    {error && <small className="ui-hint error-message" role="alert">{error}</small>}
  </label>;
}
