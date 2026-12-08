import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { DOWNLOADS_URL } from '../../../shared/updates';
import { HubError } from '../cli/engine-adapter';

/** Whether `candidate` (x.y.z) is newer than `current`: a Mac ahead of the feed (a test build) is never taken back. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parts = (version: string) => version.split(/[.+-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parts(candidate), parts(current)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
/**
 * A Mac release in the feed: its version, and the sha512 (base64, as electron-builder lists it) of each chip's disk
 * image. Every release publishes the disk images; update zips only some (1.21.0 and older made them only when signed).
 */
export interface MacRelease { version: string; sha512: { arm64?: string; x64?: string } }
/** Reads latest-mac.yml: the version and each disk image's sha512. */
export function parseMacFeed(text: string): MacRelease | null {
  const version = /^version:\s*['"]?(\d+\.\d+\.\d+)['"]?\s*$/m.exec(text)?.[1]; if (!version) return null;
  const sha512: MacRelease['sha512'] = {}; let url = '';
  for (const line of text.split(/\r?\n/)) {
    const named = /^\s*-?\s*url:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(line); if (named) { url = named[1]; continue; }
    // A line that is not indented ends the `files:` list (the top-level path/sha512 is the default file, not a chip's).
    if (/^\S/.test(line)) { url = ''; continue; }
    const sum = /^\s+sha512:\s*['"]?([A-Za-z0-9+/=]{80,100})['"]?\s*$/.exec(line);
    const arch = /-macOS-(arm64|x64)\.dmg$/.exec(url)?.[1] as 'arm64' | 'x64' | undefined;
    if (sum && arch && url === `Trace-${version}-macOS-${arch}.dmg`) sha512[arch] = sum[1];
  }
  return { version, sha512 };
}
/** The newest Mac release in the public feed's latest-mac.yml, or null when it cannot be read. */
export async function latestMacRelease(fetcher: typeof fetch = fetch): Promise<MacRelease | null> {
  try {
    const response = await fetcher(`${DOWNLOADS_URL}/download/latest-mac.yml`, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    return response.ok ? parseMacFeed(await response.text()) : null;
  } catch { return null; }
}
/** The newest version in the public feed's latest-mac.yml, or null when it cannot be read. */
export async function latestMacVersion(fetcher: typeof fetch = fetch): Promise<string | null> { return (await latestMacRelease(fetcher))?.version ?? null; }

/** An absolute .app path the script can quote: no quotes, backslashes, `$`, backticks or line breaks. */
const SAFE_APP = /^\/[^'"\\$`\r\n]*\.app$/;
/**
 * Installs Trace `version` on a Mac that cannot update itself (a copy not signed with Trace's Developer ID). Everything
 * is downloaded and checked before Trace is touched: the release's disk image for this Mac's chip, whose sha512 must
 * match the feed's (`sha512`), so a damaged or replaced download is never installed. After the swap it waits until the
 * new Trace answers on its own port (`port`, which linked computers and phones reach it through); if it does not within
 * two minutes, the old app is put back and opened. It writes what it did to /tmp/trace-update.log. `app`: the running
 * Trace.app, which is the one replaced and reopened (a copy outside /Applications was quit and never opened again).
 * `pid`: Trace's own process, the one waited for. The background runner and agents' MCP servers run as Trace's program
 * too (named Trace, with a script: `<program> <file>.js`), so a wait for every process named Trace would give up while
 * the runner keeps channels running, and they are never stopped: the runner keeps its channels through the update.
 */
export function macUpdateScript(version: string, port: number, sha512: MacRelease['sha512'], app = '/Applications/Trace.app', pid = 0): string {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !Number.isInteger(port) || !Number.isInteger(pid) || pid < 0) throw new Error('Invalid version, port or process.');
  if (!SAFE_APP.test(app)) throw new Error('Invalid application path.');
  const sum = (value: string | undefined) => value && /^[A-Za-z0-9+/=]{80,100}$/.test(value) ? value : '';
  return `#!/bin/bash
set -u
exec >>/tmp/trace-update.log 2>&1; echo "== $(date) updating to ${version}"
V=${version}; ARCH=x64; SHA='${sum(sha512.x64)}'; [ "$(uname -m)" = arm64 ] && { ARCH=arm64; SHA='${sum(sha512.arm64)}'; }
[ -n "$SHA" ] || { echo "the feed lists no checksum for this Mac's download; Trace left as it was"; exit 1; }
WORK=$(mktemp -d /tmp/trace-update.XXXXXX) || { echo "no work folder; Trace left as it was"; exit 1; }
DMG="$WORK/Trace-$V.dmg"; STAGE="$WORK/stage"; APP='${app}'; OLD="$WORK/Trace-previous.app"
# The download and staged copy go whatever happens; the previous app (OLD) stays if a failure leaves it there.
trap 'rm -rf "$DMG" "$STAGE"' EXIT
answers() { for i in $(seq 1 120); do code=$(curl -s -o /dev/null -m 2 -w '%{http_code}' http://127.0.0.1:${port}/api/hello); [ "$code" != "000" ] && return 0; sleep 1; done; return 1; }
# Trace's app processes: named Trace, less those running a script (the background runner, MCP servers), which keep going.
apps() { for p in $(pgrep -x Trace); do ps -o command= -p "$p" | grep -Eq '\\.js( |$)' || echo "$p"; done; }
# Trace has quit: its own process (PID) is gone; with none given, no app process is left.
PID=${pid}; quit() { if [ "$PID" -gt 1 ]; then ! kill -0 "$PID" 2>/dev/null; else [ -z "$(apps)" ]; fi; }
restore() { echo "$1; restoring the previous version"; for p in $(apps); do kill "$p"; done; sleep 2; rm -rf "$APP"; mv "$OLD" "$APP"; open -a "$APP"; exit 1; }
curl -fsSL --max-time 780 -o "$DMG" "${DOWNLOADS_URL.replace('/latest', '')}/download/v$V/Trace-$V-macOS-$ARCH.dmg" || { echo "download failed; Trace left as it was"; exit 1; }
[ "$(openssl dgst -sha512 -binary "$DMG" | base64)" = "$SHA" ] || { echo "download does not match the feed's checksum; Trace left as it was"; exit 1; }
MNT=$(hdiutil attach -nobrowse -noautoopen -readonly "$DMG" | awk -F'\\t' '/\\/Volumes\\//{print $NF}')
[ -d "$MNT/Trace.app" ] || { echo "disk image did not mount; Trace left as it was"; exit 1; }
mkdir -p "$STAGE" || { hdiutil detach "$MNT" -quiet; echo "no staging folder; Trace left as it was"; exit 1; }
if ! ditto "$MNT/Trace.app" "$STAGE/Trace.app"; then hdiutil detach "$MNT" -quiet; echo "could not copy Trace.app from the disk image; Trace left as it was"; exit 1; fi
hdiutil detach "$MNT" -quiet
[ -x "$STAGE/Trace.app/Contents/MacOS/Trace" ] || { echo "the staged app is incomplete; Trace left as it was"; exit 1; }
[ "$(defaults read "$STAGE/Trace.app/Contents/Info.plist" CFBundleShortVersionString)" = "$V" ] || { echo "staged app is not $V; Trace left as it was"; exit 1; }
osascript -e 'quit app "Trace"'
for i in $(seq 1 90); do quit && break; sleep 1; done
if ! quit; then echo "Trace did not quit (a dialog may be open); left as it was"; exit 1; fi
mv "$APP" "$OLD" || { echo "could not move the old app"; open -a "$APP"; exit 1; }
if ! mv "$STAGE/Trace.app" "$APP"; then echo "swap failed"; mv "$OLD" "$APP"; open -a "$APP"; exit 1; fi
xattr -dr com.apple.quarantine "$APP" 2>/dev/null
open -a "$APP" || restore "the new app did not open"
answers || restore "the new app did not answer on port ${port} within two minutes"
rm -rf "$WORK"; echo "updated to $V"
`;
}

/** The app bundle a Mac runs Trace from (…/Trace.app/Contents/MacOS/Trace); /Applications/Trace.app when it cannot tell. */
export function runningApp(executable: string) { const bundle = /^(\/.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(executable)?.[1]; return bundle && SAFE_APP.test(bundle) ? bundle : '/Applications/Trace.app'; }

/**
 * Starts the script on its own, so it carries on when it quits Trace: written to Trace's storage folder and run
 * detached from Trace's process. Returns the script's process, so a script that gives up early stops blocking new jobs.
 */
export function startMacUpdate(storage: string, version: string, port: number, sha512: MacRelease['sha512'], executable = process.execPath, pid = process.pid): ChildProcess {
  if (process.platform !== 'darwin') throw new HubError('UPDATES_DISABLED', 'Only a Mac installs updates this way.');
  const file = path.join(storage, 'trace-update.sh'); fs.writeFileSync(file, macUpdateScript(version, port, sha512, runningApp(executable), pid), { mode: 0o700 });
  const child = spawn('/bin/bash', [file], { detached: true, stdio: 'ignore' }); child.unref(); return child;
}
