import { describe, expect, it } from 'vitest';
import { engineOffered, engineOffNote, enginesInUse } from './engine-use';

describe('the engines used on this computer (Settings → Agents)', () => {
  it('has every engine on unless it was switched off, so older preferences and unreadable ones change nothing', () => {
    expect(enginesInUse(undefined)).toEqual({ claude: true, codex: true, gemini: true });
    expect(enginesInUse({ useCodex: false, useGemini: true })).toEqual({ claude: true, codex: false, gemini: true });
  });
  it('offers a built-in engine only when it is on, and terminals and custom agents always', () => {
    const use = enginesInUse({ useCodex: false, useGemini: false });
    expect(['claude', 'codex', 'gemini', 'shell', 'custom'].filter((engine) => engineOffered(use, engine))).toEqual(['claude', 'shell', 'custom']);
    expect(engineOffNote('codex')).toBe('Codex is switched off in Settings → Agents. This channel keeps working until you close it.');
  });
});
