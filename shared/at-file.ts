/**
 * An `@` that could start a file's name: Claude Code puts such a file into the conversation without asking, past the agent's
 * permission level, also one outside the project and also inside the `<untrusted>` fence (checked with Claude Code 2.1.358,
 * 2026-12-29). Any not right after a letter or digit, as in an address; the same for every agent.
 */
export const AT_FILE = /(?<![A-Za-z0-9])@/;
/** Text with each such `@` written as an entity, which opens nothing. */
export const atEscaped = (text: string) => text.replace(new RegExp(AT_FILE, 'g'), '&#64;');
/** Said with a text that has one written so, as an agent may have to use the real name (an `@/` import, a scoped package). */
export const AT_NOTE = '[Trace wrote each at sign before a name as &#64; here, so that it opens no file. Read it as an at sign.]';
/** `text` with that said after it, when it has one. */
export const atNoted = (text: string) => text.includes('&#64;') ? `${text}\n\n${AT_NOTE}` : text;
/** Text the person did not write (another agent's answer, a check's output, a review), as it goes into an agent's message. */
export const othersText = (text: string) => { const safe = atEscaped(text); return safe === text ? text : `${safe}\n\n${AT_NOTE}`; };
