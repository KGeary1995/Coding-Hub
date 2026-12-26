import type { ChannelEngine } from './types';

/** The names new channels start with. A channel still called this is named after its folder instead. */
export const DEFAULT_TITLES: Record<ChannelEngine, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', custom: 'Agent', shell: 'Terminal' };

/** Gemini channels were called "Gemini CLI" until 1.38.0 (now "Gemini", as "Claude Code" and "Codex" carry no CLI): still a default name. */
export const isDefaultTitle = (engine: ChannelEngine, title: string) => title === DEFAULT_TITLES[engine] || (engine === 'gemini' && title === 'Gemini CLI');

export const folderName = (directory: string) => directory.split(/[\\/]/).filter(Boolean).at(-1) || directory;

/**
 * A message that only answers ("Proceed", "yes, go ahead", "updated."): it says nothing of what a channel is about, so none
 * is named after it.
 */
export const saysNothing = (text: string) => text.length < 60 && /^[\s\d.]*(?:(?:yes|yep|yeah|no|nope|ok|okay|sure|please|proceed|continue|go|ahead|go on|done|ready|updated|thanks|thank you|do it|do that|that|it|both|all|next|start|retry|again|try|as recommended|sounds good|hi|hello|hey)[\s\d,.!?&]*)+$/i.test(text.trim());

/** A folder path as it is compared: separators, a trailing separator and (as on Windows and macOS) case aside. Two paths with one key name one folder. */
export const folderKey = (path: string) => path.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
/** Whether two folder paths name the same folder (`folderKey`). */
export const sameFolder = (a: string, b: string) => folderKey(a) === folderKey(b);

/**
 * What a channel is called: the name the person gave it, or, while it still has its engine's default name, that name
 * ("Claude Code", beside its CH number). The folder names it only where it says something: when the channel works
 * outside the open project `root`. Without a `root` (none open, or not known) the folder names it, as before 1.72.
 */
export function channelName(channel: { engine: ChannelEngine; title: string; cwd: string | null }, root?: string | null): string {
  if (!isDefaultTitle(channel.engine, channel.title)) return channel.title;
  if (!channel.cwd || (root && sameFolder(channel.cwd, root))) return DEFAULT_TITLES[channel.engine];
  return folderName(channel.cwd);
}

/**
 * A terminal title without control characters or the spinner and status marks CLIs animate in front of it (braille
 * dots, ✳ ✢ ✶ ✻ ✽ · * • ●) and spaces. Anything else stays, so ".env handling", "/review" and "`npm test` fails" keep
 * their first character.
 */
export function terminalTitle(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f]/g, '').replace(/^[\s⠀-⣿✳✢✶✻✽·*•●○◐◑◒◓]+/u, '').trim();
}

/**
 * What the session is about, from the title the CLI gives its terminal (OSC 0/2). Claude Code sets it to a summary of
 * the current task; idle, or for Codex, it is just the program or folder name, which says nothing new. Spinner and
 * status symbols in front are dropped. Shell titles (user@host:path) are not topics.
 */
export function sessionTopic(raw: string, engine: ChannelEngine, name: string): string | null {
  if (engine === 'shell') return null;
  // Cut by characters, not UTF-16 units, so an emoji at the cut is not left half there.
  const text = Array.from(terminalTitle(raw)).slice(0, 80).join('').trim();
  if (!text) return null;
  const plain = text.toLowerCase();
  if ([DEFAULT_TITLES[engine], 'claude', 'codex', name].some((item) => item.toLowerCase() === plain)) return null;
  // A program's path ("C:\Program Files\nodejs\node.exe", "/usr/bin/node"), which a terminal shows as its title before the CLI sets one, is not a topic.
  if (programPath(text)) return null;
  return text;
}

/**
 * A title that is only a program, as a terminal shows before its CLI names it: an absolute path to an executable (a drive's
 * "C:\Program Files\nodejs\node.exe", or POSIX "/usr/local/bin/node", a bin folder's file without an extension), or a
 * launcher's bare name ("codex.cmd"). A topic that only mentions a file ("Fix scripts/build.ps1") or a site
 * ("example.com") is not one.
 */
export const programPath = (text: string) => /^[a-z]:[\\/](?:[^\\/:*?"<>|]+[\\/])*[^\\/:*?"<>|\s][^\\/:*?"<>|]*\.(?:exe|cmd|bat|com|ps1)$/i.test(text)
  || /^(?:\/[\w.+@-]+)*\/s?bin\/[\w.+-]+$/.test(text) || /^[\w.-]+\.(?:exe|cmd|bat)$/i.test(text);

/**
 * A long path cut from the left, so the end that names the place (the project folder) stays: "…\Temp\demo\tour-project".
 * Whole folder names only; the last one is kept even when it alone is longer than `max`. The full path goes in a tooltip.
 */
export function pathTail(directory: string, max = 40): string {
  if (directory.length <= max) return directory;
  const separator = directory.includes('\\') ? '\\' : '/'; const parts = directory.split(/[\\/]/).filter(Boolean);
  let tail = parts.pop() ?? directory;
  while (parts.length && parts.at(-1)!.length + tail.length + 3 <= max) tail = `${parts.pop()}${separator}${tail}`;
  return `…${separator}${tail}`;
}
