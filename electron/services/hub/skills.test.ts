import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeSkillRules, SKILL_FILES, skillFolder, skillNote, watchedFolder } from './skills';
import { installGeminiPlugin } from './gemini-plugin';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const temp = () => { const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-skills-'))); roots.push(root); return root; };

describe('the skill Trace gives every agent', () => {
  it('is found with all its files, and the note says when to open it and where it is', () => {
    const folder = skillFolder()!; expect(path.basename(folder)).toBe('watch-and-listen'); expect(skillFolder(temp())).toBeNull();
    expect(fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8')).toMatch(/^---\nname: watch-and-listen\n/);
    const note = skillNote(folder); expect(note).toContain(`"${path.join(folder, 'SKILL.md')}"`); expect(note).toMatch(/video or a sound recording/); expect(note.length).toBeLessThan(600 + folder.length);
  });
  it('lets Claude Code read the skill and its pictures only, and run nothing', () => {
    expect(claudeSkillRules('C:\\Programs\\Trace\\skills\\watch', 'C:\\Temp')[0]).toBe('Read(//c/Programs/Trace/skills/watch/**)');
    const root = temp(); const rules = claudeSkillRules('/app/skills/watch', root); const uid = process.getuid?.() ?? 0;
    expect(rules[0]).toBe('Read(//app/skills/watch/**)'); expect(rules).toHaveLength(2); expect(rules[1]).toMatch(new RegExp(`/watched-${uid}/\\*\\*\\)$`)); expect(rules.every((rule) => rule.startsWith('Read(//'))).toBe(true);
    // The script makes its folder under the same name.
    expect(fs.readFileSync(path.join(skillFolder()!, 'scripts', 'watch.py'), 'utf8')).toContain("f\"watched-{getattr(os, 'getuid', lambda: 0)()}\""); expect(watchedFolder('/t', 501)).toBe(path.join('/t', 'watched-501'));
  });
  it('is copied into Trace’s Gemini plugin, kept current, and taken out when switched off', () => {
    const root = temp(); const programs = { executable: '/app/Trace', memoryServer: '/app/m.js', channelServer: '/app/c.js' }; const folder = path.join(root, 'plugins', 'trace', 'skills', 'watch-and-listen');
    expect(installGeminiPlugin(programs, root, skillFolder())).toBe(true); for (const name of SKILL_FILES) expect(fs.readFileSync(path.join(folder, name), 'utf8')).toBe(fs.readFileSync(path.join(skillFolder()!, name), 'utf8'));
    expect(installGeminiPlugin(programs, root, skillFolder())).toBe(false); fs.writeFileSync(path.join(folder, 'SKILL.md'), 'old'); expect(installGeminiPlugin(programs, root, skillFolder())).toBe(true); expect(fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8')).not.toBe('old');
    expect(installGeminiPlugin(programs, root, null)).toBe(true); for (const name of SKILL_FILES) expect(fs.existsSync(path.join(folder, name))).toBe(false); expect(installGeminiPlugin(programs, root, null)).toBe(false);
  });
});
