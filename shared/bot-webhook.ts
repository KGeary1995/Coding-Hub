/**
 * Outgoing webhooks (docs/bots.md, section 17): a routine, or a bot for all its routines, also sends its results to a web
 * address the person sets, signed with a secret Trace makes for that address. Pure: the host's side is
 * electron/services/bots/send.ts.
 */
/** What goes there: Tell me's choices less Never (no address is the same as Never). */
export type SendPolicy = 'important' | 'always';
export const SEND_POLICIES: readonly SendPolicy[] = ['important', 'always'];
export const SEND_WORDS: Record<SendPolicy, string> = { important: 'Important things', always: 'Every run' };
export const MAX_WEBHOOK_URL = 2000;
/**
 * A destination as bots-extra.json keeps it: `id` names its signing secret and its address, both kept apart, encrypted
 * (an address can itself be a secret: Slack's and Discord's are); `shown` is the address masked (maskedUrl); `local` lets in
 * a local network address. `url` is only on an entry saved before 1.68.0, until it is moved into the secrets file.
 */
export interface WebhookDestination { id: string; shown: string; send: SendPolicy; local: boolean; url?: string }
/** A destination as the window sets it: `url` a new address; absent, the saved one is kept (only its choices change). */
export interface WebhookInput { url?: string; send: SendPolicy; local: boolean }
/** A destination as the window sees it: the masked address, never the address itself or its secret. */
export interface WebhookView { shown: string; send: SendPolicy; local: boolean }
/**
 * An address as Trace shows it: its origin, and `/…/•••` when it has a path or a query (where Slack's, Discord's and
 * others' keys are). Shown in the editor, the secret's card, run notes and alerts; the address itself never leaves the host.
 */
export function maskedUrl(value: string): string {
  let url: URL; try { url = new URL(value.trim()); } catch { return '•••'; }
  return `${url.origin}${url.pathname.replace(/\/+$/, '') || url.search ? '/…/•••' : ''}`;
}
/** The rule an address must keep, as the editor says it and the host enforces it (send.ts `checkUrl`, `resolveAddress`). */
export const WEBHOOK_RULE = 'https only. http only to this computer (localhost, 127.0.0.1) or a device in this computer’s tailnet (100.64.0.0/10). A local network address (10.x, 172.16–31.x, 192.168.x) needs Allow a local network address, and https.';
/**
 * Which shape an address takes (sendWebhook): Slack's incoming webhooks (hooks.slack.com) take `{ text }` and Discord's
 * (discord.com/api/webhooks) `{ content }`; any other address Trace's own JSON. Read from the origin and path, so the
 * window can say it from the masked address too. Neither service can check Trace's signature.
 */
export type WebhookShape = 'trace' | 'slack' | 'discord';
export const DISCORD_HOST = /^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/;
/** A path as written, a bad percent-escape (`%E0%A4%A`) read as nothing rather than throwing. */
const decoded = (path: string) => { try { return decodeURIComponent(path); } catch { return ''; } };
/** Why a Discord address is not one Trace can send to (only its webhooks take messages), or null. */
export function discordProblem(url: URL): string | null { return url.protocol === 'https:' && DISCORD_HOST.test(url.hostname.toLowerCase()) && !url.pathname.startsWith('/api/webhooks/') ? 'That Discord address isn’t a webhook address. Copy the webhook’s address from the channel’s Integrations settings.' : null; }
export function webhookShape(value: string): WebhookShape {
  let url: URL; try { url = new URL(value.trim()); } catch { return 'trace'; } const host = url.hostname.toLowerCase();
  if (url.protocol === 'https:' && host === 'hooks.slack.com') return 'slack';
  if (url.protocol === 'https:' && DISCORD_HOST.test(host) && (url.pathname.startsWith('/api/webhooks/') || decoded(url.pathname) === '/…/•••')) return 'discord';
  return 'trace';
}
export const SHAPE_WORDS: Record<Exclude<WebhookShape, 'trace'>, string> = { slack: 'Slack', discord: 'Discord' };
/** What a request carries (JSON). `text` has keys masked, and outside text labelled with its links taken out; nothing in it points into Trace. */
export interface WebhookPayload { type: 'run' | 'test'; bot: { id: string; name: string }; routine: { id: string; name: string }; runId: string | null; result: string; at: string; text: string; untrusted: boolean }
