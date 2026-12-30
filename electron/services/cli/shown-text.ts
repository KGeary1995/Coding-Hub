import { AT_FILE } from '../../../shared/at-file';
import { HubError } from './engine-adapter';

/**
 * Words an agent or an assistant wrote that the person reads before a yes, or that go to another agent: what is shown is
 * exactly what is sent (the connector's requests; Send as me and messages to bots, docs/bots.md, section 26).
 */
/** As it can be seen: no terminal codes or key presses, no end of a paste, and nothing Unicode says is drawn as nothing. */
export const seen = (text: string) => text.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?)/g, '').replace(/\t/g, '    ').replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]|[^\P{Cc}\n]/gu, '').trim();
/** What the person has to read before a yes, without long gaps that would leave its end out of sight. */
export const seenClose = (text: string) => seen(text).replace(/\n(?:[^\S\n]*\n){2,}/g, '\n\n').replace(/[^\S\n]{40,}/g, ' '.repeat(8));
/** What an agent is told when it, or another, may not name a file so (AT_FILE, shared/at-file.ts). */
export const AT_FILE_REFUSED = 'Leave out every @ that is not inside an address such as name@example.com: an agent would open the file it names without asking the person. Write a file’s or package’s name without it.';
/**
 * A text from an agent or a plugin, on its way to a channel or the Tasks board, as it can be seen, at most `most` long;
 * refused (codes start with `code`) when nothing of it can be, or when it names a file with @. Cleaned first: a terminal
 * code may end in a letter, which before an @ would pass as an address.
 */
export function plainText(text: string, most: number, code: string): string {
  const plain = seen(text); if (!plain) throw new HubError(`${code}_TEXT`, 'Nothing in that text can be seen.');
  if (plain.length > most) throw new HubError(`${code}_TEXT`, `That text is too long: it holds ${most.toLocaleString('en')} characters, with each tab counted as four.`);
  if (AT_FILE.test(plain)) throw new HubError(`${code}_AT_SIGN`, AT_FILE_REFUSED); return plain;
}
