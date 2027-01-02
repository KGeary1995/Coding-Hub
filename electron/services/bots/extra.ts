import { z } from 'zod';
import { MAX_BOTS, MAX_ROUTINES } from '../../../shared/bots';
import { CLOCK_TIME, DEFAULT_NOTIFY, NOTIFY_POLICIES, type NotifyPolicy, type QuietHours } from '../../../shared/bot-notify';
import { validZone } from '../../../shared/cron';
import { MAX_HANDOFF_INSTRUCTION, type HandoffSettings } from '../../../shared/bot-handoff';
import { MAX_WEBHOOK_URL, SEND_POLICIES, type SendPolicy, type WebhookDestination } from '../../../shared/bot-webhook';
import { APPROVAL_MAX, APPROVAL_MIN, APPROVAL_MINUTES, type DiscordBotSettings } from '../../../shared/bot-discord';
import { load, save } from '../workbench/local-store';
import { HubError } from '../cli/engine-adapter';

/**
 * Bots' settings that came after bots.json (docs/bots.md, sections 14 to 17): each routine's "Tell me" choice, the quiet
 * hours, each bot's "Use my Claude.ai connectors and plugins too" switch (`outside`), Claude account profile
 * (`profile`), hand-off opt-in (`handoff`), messages from channels (`channels`) and Post to Discord (`discord`), and the web addresses results also go to (`webhooks`), in `bots-extra.json`. Apart from bots.json, whose schema is strict, so a Trace before this one still reads its bots;
 * written as it is (local-store.ts: a temp file renamed, links refused). A routine with no entry is told `important`; a bot
 * with none uses only its own skills and apps, signed in as Claude Code's default login.
 */
const FILE = 'bots-extra.json';
export const notifyPolicySchema = z.enum(NOTIFY_POLICIES as [NotifyPolicy, ...NotifyPolicy[]]);
const clock = z.string().regex(CLOCK_TIME, 'Use a time such as 22:00.');
export const quietHoursSchema = z.object({ from: clock, to: clock, timezone: z.string().max(64).refine(validZone, 'Choose a time zone such as Europe/London.') }).strict();
/** A receiver's hand-off opt-in (docs/bots.md, section 16); keys a later Trace adds are dropped, not a reason to refuse the file. */
export const handoffSchema = z.object({ acceptsFrom: z.array(z.uuid()).max(MAX_BOTS), instruction: z.string().max(MAX_HANDOFF_INSTRUCTION), target: z.enum(['chat', 'fresh']), paused: z.boolean(), acceptsOutside: z.boolean().optional() }).strip();
/**
 * Post to Discord (docs/bots.md, section 18): the entry means on; keys a later Trace adds are dropped. Talking from Discord
 * (section 19): `talk` false turns it off, `level` is Ask or Allow edits (never Full access: not a value it may take), `minutes`
 * how long an approval waits there, `live` false shows no reply there before it is whole.
 */
export const discordSchema = z.object({ full: z.boolean().optional(), handoffs: z.boolean().optional(), talk: z.boolean().optional(), level: z.enum(['ask', 'edits']).optional(), minutes: z.number().int().min(APPROVAL_MIN).max(APPROVAL_MAX).optional(), live: z.boolean().optional() }).strip();
const MAX_ENTRIES = MAX_BOTS * MAX_ROUTINES;
/** Where a routine's (or a bot's) results also go (docs/bots.md, section 17); its secret is kept apart, encrypted (send.ts). */
export const webhookInputSchema = z.object({ url: z.string().trim().min(1).max(MAX_WEBHOOK_URL).optional(), send: z.enum(SEND_POLICIES as [SendPolicy, ...SendPolicy[]]), local: z.boolean() }).strict();
/** The address itself is in the secrets file, encrypted; `url` only on an entry an earlier Trace saved, until it is moved there (BotService.moveAddresses). */
const destinationSchema = z.object({ id: z.uuid(), shown: z.string().max(MAX_WEBHOOK_URL).default('•••'), url: z.string().max(MAX_WEBHOOK_URL).optional(), send: z.enum(SEND_POLICIES as [SendPolicy, ...SendPolicy[]]), local: z.boolean() }).strip();
/** A routine's destination, or a bot's for all its routines that have none of their own. */
export type WebhookOwner = { kind: 'routine' | 'bot'; id: string };
/**
 * Known keys strictly; a top-level key this Trace does not know (a later Trace's) is dropped on read rather than making
 * the whole file unreadable.
 */
const extraSchema = z.object({
  routines: z.record(z.uuid(), z.object({ notify: notifyPolicySchema }).strict()).refine((value) => Object.keys(value).length <= MAX_ENTRIES, 'Too many routines.'),
  quiet: quietHoursSchema.nullable(),
  // An entry's keys this Trace does not know (a later Trace's) are dropped, not a reason to refuse the file.
  bots: z.record(z.uuid(), z.object({ outside: z.boolean().optional(), profile: z.uuid().optional(), handoff: handoffSchema.optional(), channels: z.boolean().optional(), channelEdits: z.boolean().optional(), discord: discordSchema.optional() }).strip()).refine((value) => Object.keys(value).length <= MAX_BOTS, 'Too many bots.').default({}),
  webhooks: z.object({ routines: z.record(z.uuid(), destinationSchema).refine((value) => Object.keys(value).length <= MAX_ENTRIES, 'Too many web addresses.'), bots: z.record(z.uuid(), destinationSchema).refine((value) => Object.keys(value).length <= MAX_BOTS, 'Too many web addresses.') }).strip().default({ routines: {}, bots: {} }),
}).strip();
type Extra = z.infer<typeof extraSchema>;
/** Only what differs from the default is kept: whole answers, hand-offs, Talk off, Allow edits, another wait than 15 minutes, replies not shown while they are written. */
const discordEntry = (value: DiscordBotSettings): DiscordBotSettings => ({ ...(value.full ? { full: true } : {}), ...(value.handoffs ? { handoffs: true } : {}), ...(value.talk === false ? { talk: false } : {}), ...(value.level === 'edits' ? { level: 'edits' as const } : {}), ...(value.minutes !== undefined && value.minutes !== APPROVAL_MINUTES ? { minutes: value.minutes } : {}), ...(value.live === false ? { live: false } : {}) });
const EMPTY = (): Extra => ({ routines: {}, quiet: null, bots: {}, webhooks: { routines: {}, bots: {} } });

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
  /** Which bots may hand this one work, and how it takes it; null (accepts from no one) when it has none, or the file cannot be read. */
  handoff(botId: string): HandoffSettings | null { try { return this.data().bots[botId]?.handoff ?? null; } catch { return null; } }
  /** Whether agents in its project's channels may message it (docs/bots.md, section 26): off when it has no entry, or the file cannot be read. */
  channels(botId: string): boolean { try { return this.data().bots[botId]?.channels === true; } catch { return false; } }
  /** Whether it may change files for them, in its own copy of the project: off when it has no entry, or the file cannot be read. */
  channelEdits(botId: string): boolean { try { const entry = this.data().bots[botId]; return entry?.channels === true && entry.channelEdits === true; } catch { return false; } }
  /** A bot's Post to Discord choices, or null: off (also while the file cannot be read). */
  discord(botId: string): DiscordBotSettings | null { try { return this.data().bots[botId]?.discord ?? null; } catch { return null; } }
  /**
   * A bot's switch, profile, hand-off opt-in, messages from channels and Post to Discord, each left as it was when not given. Only what differs from
   * the default is kept (switch on, a named profile, a hand-off that names a bot or says something, Discord on): a bot with
   * none has no entry.
   */
  setBot(botId: string, change: { outside?: boolean; profile?: string | null; handoff?: HandoffSettings | null; channels?: boolean; channelEdits?: boolean; discord?: DiscordBotSettings | null }) {
    const data = this.data(); const bots = { ...data.bots }; const was = bots[botId] ?? {}; delete bots[botId];
    const outside = change.outside ?? was.outside === true; const profile = change.profile === undefined ? was.profile : change.profile ?? undefined;
    const given = change.handoff === undefined ? was.handoff : change.handoff ?? undefined; const handoff = given && (given.acceptsFrom.length || given.instruction.trim() || given.paused) ? given : undefined;
    const discord = change.discord === undefined ? was.discord : change.discord ?? undefined;
    const channels = change.channels ?? was.channels === true; const channelEdits = channels && (change.channelEdits ?? was.channelEdits === true);
    const entry = { ...(outside ? { outside: true as const } : {}), ...(profile ? { profile } : {}), ...(handoff ? { handoff } : {}), ...(channels ? { channels: true as const } : {}), ...(channelEdits ? { channelEdits: true as const } : {}), ...(discord ? { discord: discordEntry(discord) } : {}) };
    this.write({ ...data, bots: Object.keys(entry).length ? { ...bots, [botId]: entry } : bots });
  }
  /** A deleted bot's entry goes with it, and so does its place in other bots' hand-off lists. */
  forgetBot(botId: string) {
    let data: Extra; try { data = this.data(); } catch { return; }
    const listed = Object.values(data.bots).some((entry) => entry.handoff?.acceptsFrom.includes(botId)); if (!(botId in data.bots) && !listed && !(botId in data.webhooks.bots)) return;
    const hooks = { ...data.webhooks.bots }; delete hooks[botId];
    const bots = Object.fromEntries(Object.entries(data.bots).filter(([id]) => id !== botId).map(([id, entry]) => [id, entry.handoff ? { ...entry, handoff: { ...entry.handoff, acceptsFrom: entry.handoff.acceptsFrom.filter((from) => from !== botId) } } : entry]));
    try { this.write({ ...data, bots, webhooks: { ...data.webhooks, bots: hooks } }); } catch { /* A stray entry is never read. */ }
  }
  /** Routines deleted: their choices and web addresses go too. */
  forget(routineIds: string[]) {
    let data: Extra; try { data = this.data(); } catch { return; } if (!routineIds.some((id) => id in data.routines || id in data.webhooks.routines)) return;
    const routines = { ...data.routines }; const hooks = { ...data.webhooks.routines }; for (const id of routineIds) { delete routines[id]; delete hooks[id]; }
    try { this.write({ ...data, routines, webhooks: { ...data.webhooks, routines: hooks } }); } catch { /* A stray entry is never read. */ }
  }
  /** A routine's or a bot's own web address, or null (none, or the file cannot be read). */
  webhook(owner: WebhookOwner): WebhookDestination | null { try { const hooks = this.data().webhooks; return (owner.kind === 'routine' ? hooks.routines : hooks.bots)[owner.id] ?? null; } catch { return null; } }
  /** Where a run's results also go: its routine's own address, else its bot's. */
  webhookFor(routineId: string, botId: string): WebhookDestination | null { return this.webhook({ kind: 'routine', id: routineId }) ?? this.webhook({ kind: 'bot', id: botId }); }
  /** Every destination with its owner, for moving saved addresses into the secrets file. */
  webhooks(): { owner: WebhookOwner; destination: WebhookDestination }[] { try { const hooks = this.data().webhooks; return [...Object.entries(hooks.routines).map(([id, destination]) => ({ owner: { kind: 'routine' as const, id }, destination })), ...Object.entries(hooks.bots).map(([id, destination]) => ({ owner: { kind: 'bot' as const, id }, destination }))]; } catch { return []; } }
  setWebhook(owner: WebhookOwner, destination: WebhookDestination | null) {
    const data = this.data(); const key = owner.kind === 'routine' ? 'routines' : 'bots'; const list = { ...data.webhooks[key] }; delete list[owner.id];
    this.write({ ...data, webhooks: { ...data.webhooks, [key]: destination ? { ...list, [owner.id]: destination } : list } });
  }
  /** None while the file cannot be read. */
  quiet(): QuietHours | null { try { return this.data().quiet; } catch { return null; } }
  setQuiet(quiet: QuietHours | null) { this.write({ ...this.data(), quiet }); }
}
