import { z } from 'zod';
import { MAX_BOTS, MAX_ROUTINES } from '../../../shared/bots';
import { CLOCK_TIME, DEFAULT_NOTIFY, NOTIFY_POLICIES, type NotifyPolicy, type QuietHours } from '../../../shared/bot-notify';
import { validZone } from '../../../shared/cron';
import { load, save } from '../workbench/local-store';
import { HubError } from '../cli/engine-adapter';

/**
 * Bots' settings that came after bots.json (docs/bots.md, sections 14 and 15): each routine's "Tell me" choice, the quiet
 * hours, and each bot's "Use my Claude.ai connectors and plugins too" switch (`outside`) and Claude account profile
 * (`profile`), in `bots-extra.json`. Apart from bots.json, whose schema is strict, so a Trace before this one still reads its bots;
 * written as it is (local-store.ts: a temp file renamed, links refused). A routine with no entry is told `important`; a bot
 * with none uses only its own skills and apps, signed in as Claude Code's default login.
 */
const FILE = 'bots-extra.json';
export const notifyPolicySchema = z.enum(NOTIFY_POLICIES as [NotifyPolicy, ...NotifyPolicy[]]);
const clock = z.string().regex(CLOCK_TIME, 'Use a time such as 22:00.');
export const quietHoursSchema = z.object({ from: clock, to: clock, timezone: z.string().max(64).refine(validZone, 'Choose a time zone such as Europe/London.') }).strict();
const MAX_ENTRIES = MAX_BOTS * MAX_ROUTINES;
/**
 * Known keys strictly; a top-level key this Trace does not know (a later Trace's) is dropped on read rather than making
 * the whole file unreadable.
 */
const extraSchema = z.object({
  routines: z.record(z.uuid(), z.object({ notify: notifyPolicySchema }).strict()).refine((value) => Object.keys(value).length <= MAX_ENTRIES, 'Too many routines.'),
  quiet: quietHoursSchema.nullable(),
  // An entry's keys this Trace does not know (a later Trace's) are dropped, not a reason to refuse the file.
  bots: z.record(z.uuid(), z.object({ outside: z.boolean().optional(), profile: z.uuid().optional() }).strip()).refine((value) => Object.keys(value).length <= MAX_BOTS, 'Too many bots.').default({}),
}).strip();
type Extra = z.infer<typeof extraSchema>;
const EMPTY = (): Extra => ({ routines: {}, quiet: null, bots: {} });

export class BotExtra {
  constructor(private root: string) {}
  /** Throws (LOCAL_DATA) when the file cannot be read; it is then left as it is. */
  data(): Extra { return load(this.root, FILE, extraSchema, EMPTY()); }
  /** Within the caps (the newest choices kept), and a value that does not fit refused as a HubError, never a ZodError. */
  private write(data: Extra) {
    const routines = Object.fromEntries(Object.entries(data.routines).slice(-MAX_ENTRIES));
    const checked = extraSchema.safeParse({ ...data, routines });
    if (!checked.success) throw new HubError('LOCAL_DATA', `Bots’ alert settings could not be saved: ${checked.error.issues[0]?.message ?? 'a value does not fit'}.`);
    save(this.root, FILE, checked.data);
  }
  /** A routine's choice; `important` when it has none, or the file cannot be read (failures still reach the person). */
  notify(routineId: string): NotifyPolicy { try { return this.data().routines[routineId]?.notify ?? DEFAULT_NOTIFY; } catch { return DEFAULT_NOTIFY; } }
  /** The choice saved last is the newest, kept first when the caps trim. */
  setNotify(routineId: string, notify: NotifyPolicy) { const data = this.data(); const routines = { ...data.routines }; delete routines[routineId]; this.write({ ...data, routines: { ...routines, [routineId]: { notify } } }); }
  /**
   * Whether a bot may use what comes from outside Trace too (Claude.ai connectors, plugins, this computer's skills and MCP
   * servers). Off when it has no entry, or the file cannot be read: the safe way.
   */
  outside(botId: string): boolean { try { return this.data().bots[botId]?.outside === true; } catch { return false; } }
  /** The Claude account profile a bot runs as (claude-profiles.ts), or null for the default login, also while the file cannot be read. */
  profile(botId: string): string | null { try { return this.data().bots[botId]?.profile ?? null; } catch { return null; } }
  /**
   * A bot's switch and profile, each left as it was when not given. Only what differs from the default is kept (switch on, a
   * named profile): a bot with neither has no entry.
   */
  setBot(botId: string, change: { outside?: boolean; profile?: string | null }) {
    const data = this.data(); const bots = { ...data.bots }; const was = bots[botId] ?? {}; delete bots[botId];
    const outside = change.outside ?? was.outside === true; const profile = change.profile === undefined ? was.profile : change.profile ?? undefined;
    const entry = { ...(outside ? { outside: true as const } : {}), ...(profile ? { profile } : {}) };
    this.write({ ...data, bots: Object.keys(entry).length ? { ...bots, [botId]: entry } : bots });
  }
  /** A deleted bot's switch goes with it. */
  forgetBot(botId: string) { let data: Extra; try { data = this.data(); } catch { return; } if (!(botId in data.bots)) return; const bots = { ...data.bots }; delete bots[botId]; try { this.write({ ...data, bots }); } catch { /* A stray entry is never read. */ } }
  /** Routines deleted: their choices go too. */
  forget(routineIds: string[]) { let data: Extra; try { data = this.data(); } catch { return; } if (!routineIds.some((id) => id in data.routines)) return; const routines = { ...data.routines }; for (const id of routineIds) delete routines[id]; try { this.write({ ...data, routines }); } catch { /* A stray entry is never read. */ } }
  /** None while the file cannot be read. */
  quiet(): QuietHours | null { try { return this.data().quiet; } catch { return null; } }
  setQuiet(quiet: QuietHours | null) { this.write({ ...this.data(), quiet }); }
}
