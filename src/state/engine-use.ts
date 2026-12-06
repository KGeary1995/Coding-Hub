import type { EngineUse } from '../../shared/engine-use';
import { useHubStore } from './hub-store';

/** The built-in engines used on this computer (Settings → Agents; shared/engine-use.ts), from the saved preferences. */
export function useEngineUse(): EngineUse {
  const claude = useHubStore((state) => state.preferences.useClaude !== false);
  const codex = useHubStore((state) => state.preferences.useCodex !== false);
  const gemini = useHubStore((state) => state.preferences.useGemini !== false);
  return { claude, codex, gemini };
}
