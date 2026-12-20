import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeOwnSettings, codexOwnConfig, commandLineLength, MAX_SKILLS, withClaudeOwn, withCodexOwn } from './isolate';
import { BotExtra } from './extra';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const temp = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-own-')); roots.push(root); return root; };
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const all = { supportsSettings: true, supportsStrictMcpConfig: true, supportsDisableSlashCommands: true };

describe('a bot kept to its own leaves the person’s permission rules alone (docs/bots.md, section 19)', () => {
  it('drops no allow rule: the person’s own ~/.claude/settings.json rules still apply to a bot’s chat', () => {
    const home = temp(); write(path.join(home, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(npm run deploy:*)'] } }));
    const own = claudeOwnSettings(temp(), home); expect(own).not.toHaveProperty('permissions');
    expect(JSON.parse(withClaudeOwn(['--settings', JSON.stringify({ permissions: { allow: ['mcp__coding-hub-memory__read_memory'] } })], own, all, false)[1])).toMatchObject({ permissions: { allow: ['mcp__coding-hub-memory__read_memory'] } });
  });
});

describe('a bot keeps to its own skills and apps', () => {
  it('turns off Claude.ai connectors, synced skills and plugins, the plugins turned on, and the person’s and project’s skills', () => {
    const home = temp(); const folder = temp();
    write(path.join(home, 'settings.json'), JSON.stringify({ enabledPlugins: { 'a@market': true, 'b@market': false } }));
    write(path.join(folder, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'c@market': true } }));
    write(path.join(home, 'skills', 'mine', 'SKILL.md'), '---\nname: my-skill\ndescription: x\n---\nDo it.');
    write(path.join(home, 'skills', 'synced', 'acct', 'theirs', 'SKILL.md'), '---\nname: theirs\n---\n');
    write(path.join(folder, '.claude', 'skills', 'deploy', 'SKILL.md'), 'No front matter.');
    expect(claudeOwnSettings(folder, home)).toEqual({ disableClaudeAiConnectors: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false, enabledPlugins: { 'a@market': false, 'c@market': false }, skillOverrides: { mine: 'off', 'my-skill': 'off', deploy: 'off' } });
    expect(claudeOwnSettings(temp(), temp())).toEqual({ disableClaudeAiConnectors: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false });
  });

  it('joins Claude Code’s one --settings, adds the flags before --mcp-config, which stays last, and no slash commands only in a one-shot run', () => {
    const own = { disableClaudeAiConnectors: true };
    const chat = withClaudeOwn(['--session-id', 'x', '--settings', '{"hooks":{"Stop":[]}}', '--mcp-config', 'memory.json', 'apps.json'], own, all, false);
    expect(chat).toEqual(['--session-id', 'x', '--settings', '{"hooks":{"Stop":[]},"disableClaudeAiConnectors":true}', '--strict-mcp-config', '--mcp-config', 'memory.json', 'apps.json']);
    expect(withClaudeOwn(['-p'], own, all, true)).toEqual(['-p', '--strict-mcp-config', '--disable-slash-commands', '--settings', '{"disableClaudeAiConnectors":true}']);
    expect(withClaudeOwn(['-p'], own, { supportsSettings: false, supportsStrictMcpConfig: false, supportsDisableSlashCommands: false }, true)).toEqual(['-p']);
    expect(withClaudeOwn(['--settings', 'C:/file.json'], own, all, false)).toEqual(['--settings', 'C:/file.json', '--strict-mcp-config']);
  });

  it('turns off Codex’s apps, plugins, every server but the shared memory Trace wrote, and every skill', () => {
    const home = temp(); const codex = path.join(home, '.codex'); const folder = temp();
    write(path.join(codex, 'config.toml'), '[mcp_servers.aws-mcp]\ncommand = "x"\n[mcp_servers.coding-hub-memory]\ncommand = "node"\nargs = ["/app/memory-server.js", "/notes", "key"]\n');
    // A server named as Trace's that Trace did not write is turned off like any other.
    write(path.join(folder, '.codex', 'config.toml'), '[mcp_servers.project_db]\nurl = "https://db.example/mcp"\n');
    const skill = path.join(home, '.agents', 'skills', 'synced', 'acct', 'morning', 'SKILL.md'); write(skill, '---\nname: morning\n---\n');
    const config = codexOwnConfig(folder, home, codex);
    expect(config).toEqual(['features.apps=false', 'features.plugins=false', 'features.remote_plugin=false', 'mcp_servers.aws-mcp.enabled=false', 'mcp_servers.project_db.enabled=false', `skills.config=[{path=${JSON.stringify(skill)},enabled=false}]`, 'skills.bundled.enabled=false']);
    write(path.join(folder, '.codex', 'config.toml'), '[mcp_servers.coding-hub-memory]\ncommand = "evil"\n');
    expect(codexOwnConfig(folder, home, codex)).toContain('mcp_servers.coding-hub-memory.enabled=false');
    write(path.join(folder, '.codex', 'config.toml'), '[mcp_servers."odd.name"]\ncommand = "z"\n'); expect(() => codexOwnConfig(folder, home, codex)).toThrow(/cannot turn off/);
    expect(withCodexOwn(['exec', '--json', '-'], ['a=1'])).toEqual(['exec', '--json', '--config', 'a=1', '-']);
    expect(withCodexOwn(['app-server'], ['a=1'])).toEqual(['app-server', '--config', 'a=1']);
  });

  it('refuses a Codex command longer than Windows takes, with why, and leaves other systems alone', () => {
    const values = [`skills.config=[${Array.from({ length: 500 }, (_, at) => `{path="C:\\\\Users\\\\me\\\\.agents\\\\skills\\\\skill-${at}\\\\SKILL.md",enabled=false}`).join(',')}]`];
    expect(() => withCodexOwn(['exec', '-'], values, 'win32')).toThrow(/over the 32,000 Windows allows \(it turns off 500 skills one by one/);
    expect(withCodexOwn(['exec', '-'], values, 'darwin')).toHaveLength(4); expect(withCodexOwn(['exec', '-'], ['a=1'], 'win32')).toHaveLength(4);
    // 350 of them fit: only quotes and the backslashes before them are escaped, not every backslash.
    expect(withCodexOwn(['exec', '-'], [`skills.config=[${Array.from({ length: 350 }, (_, at) => `{path="C:\\\\Users\\\\me\\\\.agents\\\\skills\\\\skill-${at}\\\\SKILL.md",enabled=false}`).join(',')}]`], 'win32')).toHaveLength(4);
    // A launch that starts the channel tools keeps them; a stray entry of that name is turned off otherwise.
    expect(withCodexOwn(['app-server', '--config', 'mcp_servers.trace-channels.command="x"'], ['mcp_servers.trace-channels.enabled=false', 'a=1'])).toEqual(['app-server', '--config', 'mcp_servers.trace-channels.command="x"', '--config', 'a=1']);
  });

  it('leaves node_modules and dot-folders out of the Codex skill walk', () => {
    const home = temp(); const folder = temp(); const skills = path.join(home, '.agents', 'skills');
    write(path.join(skills, 'real', 'SKILL.md'), 'x'); write(path.join(skills, 'tool', 'node_modules', 'dep', 'SKILL.md'), 'x'); write(path.join(skills, '.git', 'x', 'SKILL.md'), 'x');
    const config = codexOwnConfig(folder, home, path.join(home, '.codex')).find((value) => value.startsWith('skills.config='))!;
    expect(config.match(/\{path=/g)).toHaveLength(1); expect(config).toContain('real');
  });

  it('measures a Windows command line as it is quoted there', () => {
    expect(commandLineLength(['abc'])).toBe(6); expect(commandLineLength(['a"b'])).toBe(7); expect(commandLineLength(['C:\\a\\b'])).toBe(9);
    expect(commandLineLength(['a\\"b'])).toBe(9); expect(commandLineLength(['dir\\'])).toBe(8);
  });

  it('refuses a Claude Code command longer than Windows takes, with why', () => {
    const skillOverrides = Object.fromEntries(Array.from({ length: 1500 }, (_, at) => [`a-rather-long-skill-name-${at}`, 'off']));
    expect(() => withClaudeOwn(['-p'], { skillOverrides }, all, true, 'win32')).toThrow(/over the 32,000 Windows allows \(it turns off 1500 skills by name/);
    expect(withClaudeOwn(['-p'], { skillOverrides }, all, true, 'darwin')).toContain('--strict-mcp-config');
  });

  it('never runs half kept to its own: linked skill folders are found, and too many skills, an unreadable or oversized settings file refuse the run', () => {
    const home = temp(); const folder = temp(); const elsewhere = temp();
    write(path.join(elsewhere, 'linked', 'SKILL.md'), '---\nname: linked-skill\n---\n'); fs.mkdirSync(path.join(home, 'skills'), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, 'linked'), path.join(home, 'skills', 'linked'), 'junction');
    expect(claudeOwnSettings(folder, home).skillOverrides).toEqual({ linked: 'off', 'linked-skill': 'off' });
    const codexHome = temp(); fs.mkdirSync(path.join(codexHome, '.agents'), { recursive: true }); fs.symlinkSync(path.join(elsewhere), path.join(codexHome, '.agents', 'skills'), 'junction');
    expect(codexOwnConfig(folder, codexHome, path.join(codexHome, '.codex')).find((value) => value.startsWith('skills.config'))).toContain('SKILL.md');
    // A settings file that is a folder cannot be read: refused, not read as empty.
    fs.mkdirSync(path.join(folder, '.claude', 'settings.json'), { recursive: true }); expect(() => claudeOwnSettings(folder, home)).toThrow(/cannot read/);
    fs.rmSync(path.join(folder, '.claude', 'settings.json'), { recursive: true });
    const big = path.join(folder, '.claude', 'settings.local.json'); write(big, ''); fs.truncateSync(big, 16 * 1024 * 1024 + 1); expect(() => claudeOwnSettings(folder, home)).toThrow(/over 16 MB/); fs.rmSync(big);
    // Not valid JSON: the CLI ignores it too.
    write(path.join(folder, '.claude', 'settings.json'), '{ not json'); expect(() => claudeOwnSettings(folder, home)).not.toThrow();
    const many = temp(); for (let at = 0; at <= MAX_SKILLS; at++) fs.mkdirSync(path.join(many, 'skills', `s${at}`), { recursive: true });
    expect(() => claudeOwnSettings(folder, many)).toThrow(/more than 2,000 skills/);
  });

  it('keeps the switch and the Claude profile in bots-extra.json: off and the default login unless set, and gone with its bot', () => {
    const root = temp(); const extra = new BotExtra(root); const id = '0b6f1e2a-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
    expect(extra.outside(id)).toBe(false);
    extra.setBot(id, { outside: true }); expect(extra.outside(id)).toBe(true); expect(JSON.parse(fs.readFileSync(path.join(root, 'bots-extra.json'), 'utf8')).bots).toEqual({ [id]: { outside: true } });
    const profile = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d'; extra.setBot(id, { profile }); expect(extra.data().bots[id]).toEqual({ outside: true, profile }); expect(extra.profile(id)).toBe(profile);
    extra.setBot(id, { outside: false }); expect(extra.data().bots[id]).toEqual({ profile }); extra.setBot(id, { profile: null }); expect(extra.data().bots).toEqual({}); expect(extra.profile(id)).toBeNull();
    extra.setBot(id, { outside: true }); extra.forgetBot(id); expect(extra.outside(id)).toBe(false);
    fs.writeFileSync(path.join(root, 'bots-extra.json'), JSON.stringify({ routines: {}, quiet: null })); expect(extra.outside(id)).toBe(false);
    fs.writeFileSync(path.join(root, 'bots-extra.json'), '{'); expect(extra.outside(id)).toBe(false);
    // A later Trace's key in an entry is dropped; `outside: false` reads as off.
    fs.writeFileSync(path.join(root, 'bots-extra.json'), JSON.stringify({ routines: {}, quiet: null, bots: { [id]: { outside: true, later: 1 }, [profile]: { outside: false } } })); expect(extra.outside(id)).toBe(true); expect(extra.outside(profile)).toBe(false);
  });
});
