import fs from 'node:fs';
import { execFile } from 'node:child_process';
import type { ServeProblem, TailscaleState } from '../../../shared/remote';

export type RunTailscale = (args: string[]) => Promise<string>;
const CANDIDATES = process.platform === 'win32'
  ? [process.env.ProgramFiles && `${process.env.ProgramFiles}\\Tailscale\\tailscale.exe`, 'tailscale.exe']
  : process.platform === 'darwin' ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', 'tailscale'] : ['/usr/bin/tailscale', '/usr/local/bin/tailscale', 'tailscale'];

/**
 * The CLI to run, looked up on every call so Tailscale installed while Trace is open is found without a restart.
 * `CODING_HUB_TAILSCALE`, when set, is the only one: a test copy of Trace gets a path that does not exist, or its fake
 * (scripts/lib/no-drive.cjs). Without it, the Mac's /Applications/Tailscale.app came before a fake on PATH, and the
 * phone smoke pointed the person's own Tailscale Serve at the test's port, cutting their computers off (2026-12-12).
 */
export const tailscaleExecutable = (exists: (file: string) => boolean = fs.existsSync, candidates: (string | undefined)[] = CANDIDATES, only = process.env.CODING_HUB_TAILSCALE) =>
  only ? only : candidates.find((candidate): candidate is string => Boolean(candidate) && (!candidate!.includes('/') && !candidate!.includes('\\') || exists(candidate!))) ?? 'tailscale';

/** A failed CLI call: Tailscale's own words (it often writes them to stdout), and whether it was stopped for taking too long. */
export interface TailscaleError extends Error { code?: string; output?: string; timedOut?: boolean }

/**
 * The Mac App Store Tailscale binary acts as the CLI only when it sees a terminal (TERM or SHLVL); without one it tries
 * to start the GUI and prints "The Tailscale GUI failed to start" instead of JSON. Trace opened from the Dock has neither.
 */
export const tailscaleEnvironment = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({ ...env, TERM: env.TERM || 'dumb' });

/** Runs the tailscale CLI by fixed arguments only; nothing a phone or page sends reaches its command line. */
export function tailscaleRunner(): RunTailscale {
  return (args) => new Promise((resolve, reject) => execFile(tailscaleExecutable(), args, { timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: tailscaleEnvironment() }, (error, stdout, stderr) => {
    if (!error) { resolve(stdout); return; }
    const output = `${stderr}\n${stdout}`.trim().slice(0, 4000);
    const line = output.split('\n').map((text) => text.trim()).find(Boolean) ?? error.message.split('\n')[0];
    reject(Object.assign(new Error(line.slice(0, 300)), { code: (error as NodeJS.ErrnoException).code, output, timedOut: Boolean(error.killed) }));
  }));
}

/** The admin console page with the MagicDNS and HTTPS Certificates switches. */
export const TAILSCALE_DNS_SETTINGS = 'https://login.tailscale.com/admin/dns';

/**
 * Explains a failed `tailscale serve`, with the Tailscale page that fixes it. When Serve is not yet allowed for the
 * tailnet, Tailscale prints a link to approve it and waits; only a login.tailscale.com link is accepted. When HTTPS
 * certificates (or MagicDNS, which they need) are off, the fix is a switch on the admin console's DNS page.
 */
export function serveFailure(error: TailscaleError): ServeProblem & { url: string | null } {
  const output = `${error.output ?? ''}\n${error.message}`;
  const url = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/.exec(error.output ?? '')?.[0] ?? null;
  if (url) return { kind: 'approve', link: true, url, message: 'Tailscale needs you to allow HTTPS (Serve) for your tailnet. Approve it on the Tailscale page, then come back here.' };
  if (/certificate|magicdns/i.test(output) || error.timedOut) return { kind: 'certificates', link: true, url: TAILSCALE_DNS_SETTINGS, message: 'Tailscale needs HTTPS certificates turned on for your tailnet. It is a one-time switch in the Tailscale admin console.' };
  if (/access (is )?denied|permission denied|not permitted/i.test(error.message)) return { kind: 'permission', link: false, url: null, message: `Tailscale refused: ${error.message}. On Windows, run Trace once as administrator to set up HTTPS, or make your user the Tailscale operator.` };
  return { kind: 'other', link: false, url: null, message: `Tailscale could not set up HTTPS: ${error.message}` };
}

interface TailscaleNode { DNSName?: string; UserID?: number; Online?: boolean; OS?: string; Tags?: string[]; TailscaleIPs?: string[] }
interface TailscaleStatus { BackendState?: string; Self?: TailscaleNode; Peer?: Record<string, TailscaleNode>; User?: Record<string, { LoginName?: string }> }

/** The login this computer is signed in with; a tagged computer belongs to no person, so it has none. */
const ownerLogin = (status: TailscaleStatus) => status.Self && !status.Self.Tags?.length && status.Self.UserID !== undefined ? status.User?.[String(status.Self.UserID)]?.LoginName?.toLowerCase() || null : null;

/**
 * The HTTPS addresses of the other computers signed in to this one's Tailscale login and online now: where Trace may be
 * running. Phones run the phone page, not Trace, and tagged or shared devices are someone else's, so they are left out.
 */
export async function tailscalePeers(run: RunTailscale): Promise<string[]> {
  const status = JSON.parse(await run(['status', '--json'])) as TailscaleStatus;
  if (status.BackendState !== 'Running' || !ownerLogin(status)) return [];
  return Object.values(status.Peer ?? {}).filter((peer) => peer.Online && peer.UserID === status.Self!.UserID && !peer.Tags?.length && !/^(android|ios)$/i.test(peer.OS ?? '') && peer.DNSName)
    .map((peer) => `https://${peer.DNSName!.replace(/\.$/, '').toLowerCase()}/`);
}

/**
 * The Tailscale addresses of this computer and of every device in its tailnet, as `tailscale status` lists them (lower
 * case); none while Tailscale is not running. A bot's results go over http only to one of these (docs/bots.md, 17.2).
 */
export async function tailnetAddresses(run: RunTailscale): Promise<string[]> {
  const status = JSON.parse(await run(['status', '--json'])) as TailscaleStatus; if (status.BackendState !== 'Running') return [];
  return [status.Self, ...Object.values(status.Peer ?? {})].flatMap((node) => node?.TailscaleIPs ?? []).filter((address) => typeof address === 'string').map((address) => address.toLowerCase());
}

const proxies = (value: unknown, port: number) => typeof value === 'string' && new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${port}/?$`).test(value);

/** Reads whether Tailscale is connected, this computer's tailnet name, and whether HTTPS on the tailnet reaches the remote. */
export async function tailscaleState(run: RunTailscale, port: number): Promise<TailscaleState> {
  const state: TailscaleState = { installed: false, running: false, host: null, serving: false, funnel: false, error: null };
  let status: TailscaleStatus;
  try { status = JSON.parse(await run(['status', '--json'])); state.installed = true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return state;
    // The CLI exits with an error when Tailscale is installed but stopped or signed out.
    return { ...state, installed: true, ...((error as TailscaleError).timedOut ? { unsure: true as const } : {}), error: (error as Error).message || 'Tailscale is not running.' };
  }
  state.running = status.BackendState === 'Running';
  state.host = status.Self?.DNSName?.replace(/\.$/, '') || null;
  state.login = ownerLogin(status);
  if (!state.running) return { ...state, error: `Tailscale is ${status.BackendState?.toLowerCase() ?? 'not connected'}. Open Tailscale and sign in.` };
  try {
    const serve = JSON.parse((await run(['serve', 'status', '--json'])).trim() || '{}') as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>; AllowFunnel?: Record<string, boolean> };
    // Only HTTPS on this computer's tailnet name at port 443 counts: that is the address the pairing link names.
    for (const [hostPort, web] of Object.entries(serve.Web ?? {})) {
      if (hostPort.toLowerCase() !== `${state.host?.toLowerCase()}:443` || !proxies(web.Handlers?.['/']?.Proxy, port)) continue;
      state.serving = true; if (serve.AllowFunnel?.[hostPort]) state.funnel = true;
    }
  } catch (error) { state.unsure = true; state.error = (error as Error).message; }
  return state;
}

/** Points HTTPS on the tailnet (port 443 of this computer's tailnet name) at the remote. It stays set across restarts. */
export async function serveRemote(run: RunTailscale, port: number) { await run(['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`]); }
/**
 * Turning phone access off also takes Trace's address off the tailnet: `serve` stays set across restarts, and would
 * otherwise go on publishing whatever listens on the port next. Only the `/` handler, and only when it points at Trace's
 * port, is removed: without `--set-path` Tailscale removes every path on 443, the screen service's /api/screen included.
 */
export async function stopServing(run: RunTailscale, port: number) { if ((await tailscaleState(run, port)).serving) await run(['serve', '--https=443', '--set-path=/', 'off']); }
