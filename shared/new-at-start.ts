import type { HubPreferences } from './hub';

/**
 * What a Trace update brought to agents that they only get as they start: a chat the background runner kept through that
 * update goes on without it, so Trace says so and offers to restart it (UpdatedAgents.tsx). An entry for each new thing
 * an agent is told of or given at launch (a skill, a tool); new-at-start.test.ts fails when what they get changes, as a
 * reminder. `released`: when its version came out, for a run started by a Trace that did not note its version (1.107.1 and earlier).
 */
export interface NewAtStart { version: string; released: string; /** Follows "to get". */ what: string; /** The setting that turns it off: nothing is missing while it is off. */ setting?: keyof HubPreferences & ('watchVideos' | 'channelTools') }
export const NEW_AT_START: readonly NewAtStart[] = [
  { version: '1.102.0', released: '2026-12-26T08:14:00Z', what: 'watching and listening to videos', setting: 'watchVideos' },
  { version: '1.126.0', released: '2026-12-30T00:00:00Z', what: 'messaging your project’s bots', setting: 'channelTools' },
];

const older = (a: string, b: string) => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false; };
/**
 * What a run started by an earlier Trace was not given. `trace`: the version that started it, as the runner kept it;
 * without one, only a start before the release counts, so a chat is never said to lack what it may have.
 */
export function missingFrom(run: { trace?: unknown; startedAt?: string | null }, isOn: (setting: NonNullable<NewAtStart['setting']>) => boolean, list = NEW_AT_START): string[] {
  const { trace, startedAt } = run;
  return list.filter((item) => (!item.setting || isOn(item.setting)) && (typeof trace === 'string' && /^\d+\.\d+\.\d+/.test(trace) ? older(trace, item.version) : Boolean(startedAt) && Date.parse(startedAt!) < Date.parse(item.released))).map((item) => item.what);
}
