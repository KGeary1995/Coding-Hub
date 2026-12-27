/** The words and the dismissals of "Restart to get what's new", shared by the window (UpdatedAgents.tsx) and the phone. */

/** The runs whose notice was dismissed: it is not shown for them again when Trace next opens and takes them up. */
const KEY = 'coding-hub-updated-agents';
type Store = Pick<Storage, 'getItem' | 'setItem'>;
export function dismissedRuns(store: Store = localStorage): string[] { try { const value: unknown = JSON.parse(store.getItem(KEY) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; } catch { return []; } }
export function dismissRuns(runs: string[], store: Store = localStorage): string[] { const next = [...new Set([...dismissedRuns(store), ...runs])].slice(-50); try { store.setItem(KEY, JSON.stringify(next)); } catch { /* It lasts for this window. */ } return next; }

/** Two names at most, then how many more. */
export const namesOf = (names: string[]) => names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ').replace(/, ([^,]*)$/, names.length > 1 ? ' and $1' : ', $1');
/** What it says: `names`, all of them; `working`, those among them in the middle of something, which are left alone. */
export function updatedWords(names: string[], working: string[], missing: string[]) {
  const one = names.length === 1;
  return `${namesOf(names)} started before Trace was updated and ${one ? 'does' : 'do'} not have what the update brought: ${missing.join(', ')}.${working.length ? ` ${one ? 'It is' : namesOf(working) + (working.length === 1 ? ' is' : ' are')} busy now, and can be restarted after.` : ''}`;
}
/** The button for the ones that can be restarted now, and what restarting does, asked once before it. */
export const restartLabel = (ready: number, all: number) => ready === 1 ? all === 1 ? 'Restart it' : 'Restart 1 channel' : `Restart ${ready} channels`;
export const restartWarning = (ready: number) => `${ready === 1 ? 'It stops and starts' : 'Each stops and starts'} again on ${ready === 1 ? 'its' : 'its own'} conversation. Anything ${ready === 1 ? 'it' : 'they'} left running in the background stops.`;
