/**
 * An `@` that could start a file's name: Claude Code puts such a file into the conversation without asking, past the agent's
 * permission level, also one outside the project and also inside the `<untrusted>` fence (checked with Claude Code 2.1.358,
 * 2026-12-29). Any not right after a letter or digit, as in an address; the same for every agent.
 */
export const AT_FILE = /(?<![A-Za-z0-9])@/;
/** Text with each such `@` written as an entity, which opens nothing. */
export const atEscaped = (text: string) => text.replace(new RegExp(AT_FILE, 'g'), '&#64;');
