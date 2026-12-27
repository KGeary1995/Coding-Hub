/**
 * Messages written on this phone and not sent yet, kept on it until they are: closing the app, or the phone ending it in
 * the background, lost them (they were in memory only). Words alone, by channel (`chat:` before a chat's, `new` for work
 * not started yet); pictures are not kept. Gone once sent, when the phone is unpaired, and after 14 days.
 */
const KEY = 'trace-remote-drafts'; const KEPT_FOR = 14 * 86_400_000; const MOST = 50;
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface Drafts {
  get(key: string): string;
  /** Keeps the words as they are now; none forgets them. */ set(key: string, text: string): void;
  /** Those whose key starts with `prefix`, by the rest of it. */ under(prefix: string): [string, string][];
  /** Whether reloading the app would lose any: this phone's browser would not keep them. */ atRisk(): boolean;
  clear(): void;
}
export function draftStore(store: () => Store, now: () => number = Date.now): Drafts {
  const drafts = new Map<string, { text: string; at: number }>(); let kept = true;
  try {
    const saved: unknown = JSON.parse(store().getItem(KEY) ?? '[]');
    if (Array.isArray(saved)) for (const item of saved as { key?: unknown; text?: unknown; at?: unknown }[]) if (typeof item?.key === 'string' && typeof item.text === 'string' && item.text && typeof item.at === 'number' && now() - item.at < KEPT_FOR) drafts.set(item.key, { text: item.text, at: item.at });
  } catch { /* Unreadable: it starts with none. */ }
  const save = () => { try { if (drafts.size) store().setItem(KEY, JSON.stringify([...drafts].map(([key, draft]) => ({ key, ...draft })))); else store().removeItem(KEY); kept = true; } catch { kept = false; } };
  return {
    get: (key) => drafts.get(key)?.text ?? '',
    set: (key, text) => {
      if (text === (drafts.get(key)?.text ?? '')) return;
      // The latest goes last, so the oldest is the one dropped.
      drafts.delete(key); if (text) drafts.set(key, { text, at: now() }); if (drafts.size > MOST) drafts.delete(drafts.keys().next().value!); save();
    },
    under: (prefix) => [...drafts].filter(([key]) => key.startsWith(prefix)).map(([key, { text }]) => [key.slice(prefix.length), text]),
    atRisk: () => !kept && drafts.size > 0,
    clear: () => { drafts.clear(); save(); },
  };
}
