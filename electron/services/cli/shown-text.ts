/**
 * Words an agent or an assistant wrote that the person reads before a yes, or that go to another agent: what is shown is
 * exactly what is sent (the connector's requests; Send as me and messages to bots, docs/bots.md, section 26).
 */
/** As it can be seen: no terminal codes or key presses, no end of a paste, and nothing Unicode says is drawn as nothing. */
export const seen = (text: string) => text.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?)/g, '').replace(/\t/g, '    ').replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]|[^\P{Cc}\n]/gu, '').trim();
/** What the person has to read before a yes, without long gaps that would leave its end out of sight. */
export const seenClose = (text: string) => seen(text).replace(/\n(?:[^\S\n]*\n){2,}/g, '\n\n').replace(/[^\S\n]{40,}/g, ' '.repeat(8));
/**
 * An `@` that could start a file's name: Claude Code puts such a file into the conversation without asking, past the agent's
 * permission level. Any not right after a letter or digit, as in an address; the same for every agent.
 */
export const AT_FILE = /(?<![A-Za-z0-9])@/;
export const AT_FILE_REFUSED = 'Leave out every @ that is not inside an address such as name@example.com: an agent would open the file it names without asking the person. Write a file’s or package’s name without it.';
