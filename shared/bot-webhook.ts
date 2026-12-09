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
/** A destination as bots-extra.json keeps it: `id` names its signing secret (kept apart, encrypted); `local` lets in a local network address. */
export interface WebhookDestination { id: string; url: string; send: SendPolicy; local: boolean }
/** A destination as the window sets it, and sees it (never its secret). */
export type WebhookInput = Omit<WebhookDestination, 'id'>;
/** The rule an address must keep, as the editor says it and the host enforces it (send.ts `checkUrl`, `resolveAddress`). */
export const WEBHOOK_RULE = 'https only. http only to this computer (localhost, 127.0.0.1) or a Tailscale address (100.64.0.0/10). A local network address (10.x, 172.16–31.x, 192.168.x) needs Allow a local network address, and https.';
/** What a request carries (JSON). `text` has keys masked, and outside text labelled with its links taken out; nothing in it points into Trace. */
export interface WebhookPayload { type: 'run' | 'test'; bot: { id: string; name: string }; routine: { id: string; name: string }; runId: string | null; result: string; at: string; text: string; untrusted: boolean }
