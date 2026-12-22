import { useEffect, useMemo, useState } from 'react';
import { modelChoices } from '../../shared/model-name';
import type { ClaudeModelCatalog } from '../../shared/workbench';
import { useHubStore } from '../state/hub-store';
import { workbench } from './workbench';

/** Never show another profile’s list while switching accounts. The host coalesces concurrent reads. */
export function useClaudeModels(wanted: boolean, profile?: string) {
  const ids = useHubStore(state => state.catalog.claudeModels);
  const fallback = useMemo(() => modelChoices({ engine: 'claude', ids }), [ids]);
  const profileId = profile || undefined;
  const [result, setResult] = useState<{ profileId?: string; catalog: ClaudeModelCatalog }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!wanted || !window.codingHub) { setResult(undefined); return; }
    let active = true; let reading = false;
    const read = async (refresh = false) => {
      if (reading) return;
      reading = true;
      try {
        const catalog = await workbench<ClaudeModelCatalog>({ action: 'claude-models', profileId, refresh });
        if (active) setResult({ profileId, catalog });
      } catch { if (active) setResult({ profileId, catalog: { source: 'catalog', models: fallback } }); }
      finally { reading = false; }
    };
    const check = () => { if (!document.hidden) void read(); };
    void read(revision > 0);
    window.addEventListener('focus', check);
    const timer = setInterval(check, 15 * 60 * 1000);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', check); };
  }, [wanted, profileId, revision, fallback]);
  const current = result?.profileId === profileId ? result?.catalog : undefined;
  return { defaults: current?.defaults, models: current?.models ?? fallback, fallback: current?.source === 'catalog', refresh: () => setRevision(value => value + 1) };
}
