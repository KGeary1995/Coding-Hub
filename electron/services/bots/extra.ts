import { z } from 'zod';
import { MAX_BOTS, MAX_ROUTINES } from '../../../shared/bots';
import { CLOCK_TIME, DEFAULT_NOTIFY, NOTIFY_POLICIES, type NotifyPolicy, type QuietHours } from '../../../shared/bot-notify';
import { validZone } from '../../../shared/cron';
import { load, save } from '../workbench/local-store';

/**
 * Bots' settings that came after bots.json (docs/bots.md, section 14): each routine's "Tell me" choice and the quiet hours,
 * in `bots-extra.json`. Apart from bots.json, whose schema is strict, so a Trace before this one still reads its bots;
 * written as it is (local-store.ts: a temp file renamed, links refused). A routine with no entry is told `important`.
 */
const FILE = 'bots-extra.json';
export const notifyPolicySchema = z.enum(NOTIFY_POLICIES as [NotifyPolicy, ...NotifyPolicy[]]);
const clock = z.string().regex(CLOCK_TIME, 'Use a time such as 22:00.');
export const quietHoursSchema = z.object({ from: clock, to: clock, timezone: z.string().max(64).refine(validZone, 'Choose a time zone such as Europe/London.') }).strict();
const extraSchema = z.object({
  routines: z.record(z.uuid(), z.object({ notify: notifyPolicySchema }).strict()).refine((value) => Object.keys(value).length <= MAX_BOTS * MAX_ROUTINES, 'Too many routines.'),
  quiet: quietHoursSchema.nullable(),
}).strict();
type Extra = z.infer<typeof extraSchema>;
const EMPTY = (): Extra => ({ routines: {}, quiet: null });

export class BotExtra {
  constructor(private root: string) {}
  /** Throws (LOCAL_DATA) when the file cannot be read; it is then left as it is. */
  data(): Extra { return load(this.root, FILE, extraSchema, EMPTY()); }
  private write(data: Extra) { save(this.root, FILE, extraSchema.parse(data)); }
  /** A routine's choice; `important` when it has none, or the file cannot be read (failures still reach the person). */
  notify(routineId: string): NotifyPolicy { try { return this.data().routines[routineId]?.notify ?? DEFAULT_NOTIFY; } catch { return DEFAULT_NOTIFY; } }
  setNotify(routineId: string, notify: NotifyPolicy) { const data = this.data(); this.write({ ...data, routines: { ...data.routines, [routineId]: { notify } } }); }
  /** Routines deleted: their choices go too. */
  forget(routineIds: string[]) { let data: Extra; try { data = this.data(); } catch { return; } if (!routineIds.some((id) => id in data.routines)) return; const routines = { ...data.routines }; for (const id of routineIds) delete routines[id]; try { this.write({ ...data, routines }); } catch { /* A stray entry is never read. */ } }
  /** None while the file cannot be read. */
  quiet(): QuietHours | null { try { return this.data().quiet; } catch { return null; } }
  setQuiet(quiet: QuietHours | null) { this.write({ ...this.data(), quiet }); }
}
