import { describe, expect, it } from 'vitest';
import { findChoices, MAX_SKILL_TEXT, readSkillFile, skillChoices, skillPlace } from './bot-pickers';
import type { LocalExtension } from './types';

const skill = (name: string, preview: string, extra: Partial<LocalExtension> = {}): LocalExtension & { preview: string; enabled: boolean | null } => ({ id: `id-${name}`, engine: 'claude', name, path: `/home/me/.claude/skills/${name}/SKILL.md`, kind: 'skill', scope: 'user', preview, enabled: null, ...extra });

describe('the bot editor’s skill picker', () => {
  it('reads a SKILL.md’s name, description and instructions, quoted or folded', () => {
    expect(readSkillFile('---\nname: release-notes\ndescription: "Writes the notes"\n---\n\n# Steps\nDo it.\n')).toEqual({ name: 'release-notes', description: 'Writes the notes', body: '# Steps\nDo it.' });
    expect(readSkillFile('\uFEFF---\r\nname: x\r\ndescription: >\r\n  Two lines\r\n  folded.\r\nlicense: MIT\r\n---\r\nBody')).toEqual({ name: 'x', description: 'Two lines folded.', body: 'Body' });
    expect(readSkillFile('No front matter here.')).toEqual({ name: '', description: '', body: 'No front matter here.' });
  });

  it('copies a skill in, and says why one cannot be: too long, empty or added already', () => {
    const long = `---\nname: big\n---\n${'x'.repeat(MAX_SKILL_TEXT + 1)}`;
    const list = skillChoices([
      skill('notes', '---\nname: release-notes\ndescription: Writes the notes.\n---\nRead the log.'),
      skill('big', long), skill('empty', '---\nname: empty\n---\n'),
      skill('cut', 'y'.repeat(32_000)), skill('mine', 'Already here.'),
      { ...skill('plugin', 'x'), kind: 'plugin' },
    ], [{ name: 'Mine', description: '', instructions: 'Kept.' }]);
    expect(list.map((item) => item.name)).toEqual(['release-notes', 'mine', 'big', 'cut', 'empty']);
    expect(list[0].value).toEqual({ name: 'release-notes', description: 'Writes the notes.', instructions: 'Read the log.' });
    expect(list[1]).toMatchObject({ added: true }); expect(list[1].value).toBeUndefined();
    expect(list[2].problem).toContain('over 20,000 characters'); expect(list[3].problem).toContain('over 20,000 characters'); expect(list[4].problem).toBe('Its SKILL.md has no instructions.');
    // A name and description within the bot skill's limits (80 and 500 characters).
    const [cut] = skillChoices([skill('n', `---\nname: ${'n'.repeat(120)}\ndescription: ${'d'.repeat(900)}\n---\nBody`)], []);
    expect(cut.value!.name).toHaveLength(80); expect(cut.value!.description).toHaveLength(500);
  });

  it('says where each skill is from', () => {
    expect(skillPlace({ engine: 'claude', scope: 'user', path: '/home/me/.claude/skills/a/SKILL.md' })).toBe('Claude Code, on this computer');
    expect(skillPlace({ engine: 'codex', scope: 'project', path: 'C:\\app\\.codex\\skills\\a\\SKILL.md' })).toBe('Codex, this project');
    expect(skillPlace({ engine: 'codex', scope: 'user', path: '/home/me/.agents/skills/a/SKILL.md' })).toBe('Your .agents folder (~/.agents)');
    expect(skillPlace({ engine: 'codex', scope: 'project', path: 'C:\\app\\.agents\\skills\\a\\SKILL.md' })).toBe('This project’s .agents folder');
  });

  it('finds skills by every word typed', () => {
    const list = skillChoices([skill('notes', '---\ndescription: Writes the release notes.\n---\nBody'), skill('review', '---\ndescription: Reviews a diff.\n---\nBody')], []);
    expect(findChoices(list, 'release notes').map((item) => item.name)).toEqual(['notes']); expect(findChoices(list, '  ')).toHaveLength(2); expect(findChoices(list, 'nothing')).toEqual([]);
  });
});
