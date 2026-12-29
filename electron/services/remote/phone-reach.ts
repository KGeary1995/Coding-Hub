import { z } from 'zod';
import type { RemoteDevice, TailscaleState } from '../../../shared/remote';
import type { PhoneUnreachable } from '../../../shared/phone-reach';
import { load, save } from '../workbench/local-store';
import { tailnetOf } from './linked-computers';

/** The network the paired devices use; its own file, since an older Trace refuses a remote.json with more in it. */
const FILE = 'remote-tailnet.json'; const schema = z.object({ tailnet: z.string().max(253).nullable() }).strict();
/** Told only after this many checks in a row, counted no closer than this: a restart, a wake from sleep or a switch there and back is not worth a word. */
const CHECKS = 3; const APART_MS = 30_000;

/**
 * Watches whether paired devices can reach this computer (main.ts looks each time it reads Tailscale). Tailscale keeps
 * what it publishes per account, so signing in to another one took Trace's address away without a word: the owner's Mac
 * was out of the phone's reach for a day (2026-12-27).
 */
export class PhoneReach {
  problem: PhoneUnreachable | null = null; private checks = 0; private counted = 0;
  constructor(private root: string, private changed: (problem: PhoneUnreachable | null) => void) {}
  /** That network: where a phone last came from (a linked computer, with no phone paired), or, until one has, where Trace's address first worked. */
  private network: string | null | undefined;
  private get known() { if (this.network === undefined) try { this.network = load(this.root, FILE, schema, { tailnet: null }).tailnet; } catch { this.network = null; } return this.network; }
  private keep(tailnet: string) { this.network = tailnet; try { save(this.root, FILE, { tailnet }); } catch { /* Known until Trace restarts. */ } }
  /**
   * A paired device's request, by the host it asked for: it reaches this computer there, also after both moved to another
   * network. A linked computer's says nothing for a phone: it follows to another network by itself (linked-computers.ts).
   */
  heard(host: string | undefined, from: { kind?: RemoteDevice['kind'] }, devices: { kind?: RemoteDevice['kind'] }[]) {
    if (from.kind === 'computer' && devices.some((device) => device.kind !== 'computer')) return;
    let tailnet: string | null; try { tailnet = tailnetOf(`https://${host}`); } catch { return; }
    if (!tailnet) return; if (tailnet !== this.known) this.keep(tailnet); this.checks = 0; this.tell(null);
  }
  look(state: TailscaleState, enabled: boolean, devices: Pick<RemoteDevice, 'kind' | 'lastSeen'>[], now = Date.now()) {
    // Tailscale did not answer in time (a busy computer): nothing is known, so nothing changes.
    if (enabled && state.unsure) return;
    const here = state.host ? tailnetOf(`https://${state.host}`) : null; if (enabled && state.serving && here && this.known === null) this.keep(here);
    // Another account may pass Trace's address on as well: that says nothing for devices on the first one (Codex's review).
    const known = this.known; const elsewhere = Boolean(known && here && here !== known);
    // Only what worked before can be lost: while phone access is still being set up, Settings has the steps. Reached before
    // this was kept (an earlier Trace): a paired device was here, and Tailscale is installed.
    const lost = enabled && (!state.serving || elsewhere) && devices.length > 0 && (known !== null || state.installed && devices.some((device) => device.lastSeen));
    if (!lost) { this.checks = 0; this.tell(null); return; }
    if (!this.checks || now - this.counted >= APART_MS) { this.checks += 1; this.counted = now; }
    if (this.checks < CHECKS) return;
    this.tell({ kind: !state.running ? 'off' : elsewhere ? 'network' : 'address', phones: devices.some((device) => device.kind === 'phone') });
  }
  private tell(next: PhoneUnreachable | null) {
    if (next?.kind === this.problem?.kind && next?.phones === this.problem?.phones) return;
    this.problem = next; this.changed(next);
  }
}
