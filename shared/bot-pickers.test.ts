import { describe, expect, it } from 'vitest';
import { publicURL } from '../electron/services/hub/config';
import { appChoices, findChoices, MAX_SKILL_TEXT, readSkillFile, skillChoices, skillPlace } from './bot-pickers';
import type { LocalExtension, MCPConfig } from './types';

const skill = (name: string, preview: string, extra: Partial<LocalExtension> = {}): LocalExtension & { preview: string; enabled: boolean | null } => ({ id: `id-${name}`, engine: 'claude', name, path: `/home/me/.claude/skills/${name}/SKILL.md`, kind: 'skill', scope: 'user', preview, enabled: null, ...extra });
const server = (name: string, transport: MCPConfig['transport'], extra: Partial<MCPConfig> = {}): MCPConfig => ({ id: `id-${name}`, name, engine: 'claude', enabled: true, transport, source: { path: '/home/me/.claude.json', scope: 'user', format: 'json' }, status: 'unknown', ...extra });
const http = (url: string, headerSecretNames: string[] = []) => ({ type: 'http' as const, url, headerSecretNames });

describe('the bot editor’s skill picker', () => {
  it('reads a SKILL.md’s name, description and instructions, quoted or folded', () => {
    expect(readSkillFile('---\nname: release-notes\ndescription: "Writes the notes"\n---\n\n# Steps\nDo it.\n')).toEqual({ name: 'release-notes', description: 'Writes the notes', body: '# Steps\nDo it.' });
    expect(readSkillFile('\uFEFF---\r\nname: x\r\ndescription: >\r\n  Two lines\r\n  folded.\r\nlicense: MIT\r\n---\r\nBody')).toEqual({ name: 'x', description: 'Two lines folded.', body: 'Body' });
    expect(readSkillFile('No front matter here.')).toEqual({ name: '', description: '', body: 'No front matter here.' });
  });

  it('keeps each skill’s and app’s group, and says which plugin a skill came with or that it was copied from Claude.ai', () => {
    const plugin = skill('codesign', '{"name":"codesign"}', { kind: 'plugin', origin: 'claude-account' });
    const list = skillChoices([plugin, skill('animate', '---\nname: animate\n---\nBody', { parent: plugin.id, origin: 'claude-account' }), skill('morning', '---\nname: morning\n---\nBody', { engine: 'codex', path: '/home/me/.agents/skills/synced/a/morning/SKILL.md', origin: 'codex-computer', note: 'Copied from your Claude.ai account' })], []);
    expect(list.map((choice) => [choice.name, choice.origin, choice.where])).toEqual([['animate', 'claude-account', 'Claude Code, plugin codesign'], ['morning', 'codex-computer', 'Your .agents folder (~/.agents) · Copied from your Claude.ai account']]);
    expect(appChoices([server('memory', http('https://m.example/mcp'), { origin: 'trace' })], [])[0].origin).toBe('trace');
    // ~/.agents/skills is listed for Codex and for Gemini CLI: one file, offered once.
    const shared = { path: '/home/me/.agents/skills/deploy/SKILL.md' }; const text = '---\nname: deploy\n---\nBody';
    expect(skillChoices([skill('deploy', text, { ...shared, engine: 'codex' }), skill('deploy', text, { ...shared, engine: 'gemini' })], []).map((choice) => choice.where)).toEqual(['Your .agents folder (~/.agents)']);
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
    expect(skillChoices([skill('watch-and-listen', '---\nname: watch-and-listen\n---\nBody', { setting: 'watchVideos' })], [])).toEqual([]); // Every bot has it already.
    const list = skillChoices([skill('notes', '---\ndescription: Writes the release notes.\n---\nBody'), skill('review', '---\ndescription: Reviews a diff.\n---\nBody')], []);
    expect(findChoices(list, 'release notes').map((item) => item.name)).toEqual(['notes']); expect(findChoices(list, '  ')).toHaveLength(2); expect(findChoices(list, 'nothing')).toEqual([]);
  });
});

describe('the bot editor’s app picker', () => {
  it('offers remote https servers, once each, and says why the others cannot be a bot’s app', () => {
    const list = appChoices([
      server('docs', http('https://mcp.example.com/mcp')),
      server('docs-again', http('https://mcp.example.com/mcp'), { engine: 'codex' }),
      server('files', { type: 'stdio', command: 'npx', args: ['files-server'], envVariableNames: ['TOKEN'] }),
      server('local', http('http://127.0.0.1:3000/mcp')),
      server('old', { type: 'sse', url: 'https://sse.example.com/sse', headerSecretNames: [] }),
      server('keyed', http(publicURL('https://keyed.example.com/mcp?key=sk-live-123'))),
      server('versioned', http(publicURL('https://v.example.com/mcp?v=2'))),
      server('signed', http('https://signed.example.com/mcp', ['Authorization'])),
      server('have', http('https://have.example.com/mcp')),
    ], [{ name: 'Have', url: 'https://have.example.com/mcp' }]);
    expect(publicURL('https://keyed.example.com/mcp?key=sk-live-123')).toBe('https://keyed.example.com/mcp?key=%5Bredacted%5D');
    expect(list.map((item) => item.name)).toEqual(['docs', 'have', 'files', 'keyed', 'local', 'old', 'signed', 'versioned']);
    expect(list[0].value).toEqual({ name: 'docs', url: 'https://mcp.example.com/mcp' });
    expect(list[1]).toMatchObject({ added: true });
    const why = Object.fromEntries(list.slice(2).map((item) => [item.name, item.problem]));
    expect(why.files).toContain('runs a program on this computer'); expect(why.local).toContain('not https'); expect(why.old).toContain('SSE');
    expect(why.keyed).toContain('has a query'); expect(why.versioned).toContain('has a query'); expect(JSON.stringify(list)).not.toContain('sk-live'); expect(why.signed).toContain('(Authorization)');
    // Nothing that cannot be added carries a value to add.
    expect(list.slice(1).every((item) => item.value === undefined)).toBe(true);
  });

  it('finds choices by every word typed', () => {
    const list = appChoices([server('Linear', http('https://mcp.linear.app/mcp')), server('Sentry', http('https://mcp.sentry.dev/mcp'))], []);
    expect(findChoices(list, 'linear app').map((item) => item.name)).toEqual(['Linear']); expect(findChoices(list, '  ')).toHaveLength(2); expect(findChoices(list, 'nothing')).toEqual([]);
  });
});
