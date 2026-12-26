/**
 * Files attached to a message, other than pictures (which go to the agent as pictures). They are the message's last lines,
 * each as the CLIs' own @"path": Claude Code reads a text file named so without asking (a plain path asks; checked with
 * 2.1.358), Codex 0.172 and agy 1.6.4 open the path themselves. Kept in the text, they go wherever a message goes: a
 * draft, one that waits, a Round Table, a bot, the transcript. The threads and message boxes show them as names.
 */
export const FILES_HEAD = 'Attached files:'; export const MAX_FILES = 10;
/** The largest file a phone or linked computer sends to the computer that runs the chat; one on that computer has no limit. */
export const FILE_LIMIT = 30 * 1024 * 1024;
const BLOCK = /(?:^|\n\n)Attached files:((?:\n@"[^"\r\n]+")+)$/;

/** What the person wrote, exactly, and the paths of the files after it. */
export function splitFiles(text: string): { body: string; files: string[] } {
  const found = BLOCK.exec(text); if (!found) return { body: text, files: [] };
  return { body: text.slice(0, found.index), files: found[1].trim().split('\n').map((line) => line.slice(2, -1)) };
}
export const joinFiles = (body: string, files: readonly string[]) => files.length ? `${body}${body ? '\n\n' : ''}${FILES_HEAD}\n${files.map((path) => `@"${path}"`).join('\n')}` : body;
/** Two messages as one: their words in order, then every file once. */
export function joinMessages(first: string | undefined, second: string | undefined): string {
  const [a, b] = [splitFiles(first ?? ''), splitFiles(second ?? '')];
  return joinFiles([a.body, b.body].filter(Boolean).join('\n\n'), [...new Set([...a.files, ...b.files])]);
}
/** A quote or a line break in a path cannot be written in @"path". */
export const nameable = (path: string) => Boolean(path) && !/["\r\n]/.test(path);
export const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
