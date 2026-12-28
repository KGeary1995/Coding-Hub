/**
 * Why this computer's phones (and the computers linked to it) cannot reach Trace, though phone access is on. `network`:
 * Tailscale is signed in to another network than the one they use. `off`: Tailscale is off, signed out or gone.
 * `address`: the right network, but Tailscale no longer passes Trace's address on.
 */
export interface PhoneUnreachable { kind: 'network' | 'off' | 'address'; /** A phone is paired; otherwise only computers are. */ phones: boolean }
/** The words of the window's notice and of Settings. */
export function unreachableWords({ kind, phones }: PhoneUnreachable): { title: string; text: string } {
  const who = phones ? 'Your phone' : 'Your other computers';
  return { title: `${who} can’t reach this computer`, text: kind === 'network'
    ? `Tailscale here is signed in to a different network than the one ${phones ? 'your phone uses' : 'they use'}. Switch back to that account in Tailscale, and Trace can be reached again within a few minutes.`
    : kind === 'off' ? 'Tailscale is off or signed out here. Open Tailscale and connect.'
      : 'Tailscale no longer passes on Trace’s address. Check which account Tailscale is signed in to, then set up HTTPS again in Settings.' };
}
