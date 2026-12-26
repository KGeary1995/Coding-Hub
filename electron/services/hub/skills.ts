import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The skill Trace gives every agent, `watch-and-listen` (skills/ in the repository, copied into dist-electron/skills by
 * scripts/copy-skills.cjs): a video's every frame as pictures, and its words and sounds. Nothing is written in the
 * person's own skill folders. Claude Code, Codex, custom agents and bots (which are kept from every other skill) are told
 * in their instructions where it is; Gemini has it in Trace's own agy plugin (gemini-plugin.ts).
 */
export const WATCH_SKILL = 'watch-and-listen';
/** Its files, as shipped: its tests stay in the repository. */
export const SKILL_FILES = ['SKILL.md', 'scripts/watch.py', 'scripts/hear.swift'] as const;
/** The skill's folder in this Trace: the same three steps up from here in dist-electron and in the source. Null when it is not there. */
export function skillFolder(from = __dirname): string | null {
  const folder = path.join(from, '..', '..', '..', 'skills', WATCH_SKILL);
  return SKILL_FILES.every((name) => fs.existsSync(path.join(folder, name))) ? folder : null;
}
/** What an agent is told: enough to know when to open it, and no more, since every chat carries it. */
export const skillNote = (folder: string) => `Skill from Trace, ${WATCH_SKILL}: whenever a video or a sound recording is involved (watching, listening, reviewing a demo, a screen recording of a bug, a training video, a meeting), first read "${path.join(folder, 'SKILL.md')}" and follow it. Its script shows you every frame and, on a Mac, hears the words and sounds. Ignore this otherwise.`;
/** The folder scripts/watch.py makes its own pictures in (its `folder`): in the temporary folder, by user, cleared after a day. */
export const watchedFolder = (temp = os.tmpdir(), uid = process.getuid?.() ?? 0) => path.join(temp, `watched-${uid}`);
/** Claude Code's form of a rule for everything in a folder: `//` starts an absolute path, and a Windows drive is `/c/`. */
const readRule = (folder: string) => `Read(/${folder.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)}/**)`;
/**
 * Claude Code asks before it reads outside the project, once for every sheet of pictures. It may read the skill and the
 * pictures the skill made, and nothing else: running the script still asks as any command does. macOS's temporary folder
 * is a link, and a rule has to match both its names.
 */
export function claudeSkillRules(folder: string, temp = os.tmpdir()): string[] {
  let real = temp; try { real = fs.realpathSync(temp); } catch { /* As given. */ }
  return [...new Set([folder, watchedFolder(temp), watchedFolder(real)])].map(readRule);
}
