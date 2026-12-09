import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeOwnSettings, codexOwnConfig, withClaudeOwn, withCodexOwn } from './isolate';
import { BotExtra } from './extra';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const temp = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-own-')); roots.push(root); return root; };
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const all = { supportsSettings: true, supportsStrictMcpConfig: true, supportsDisableSlashCommands: true };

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

  it('turns off Codex’s apps, plugins, every server but Trace’s, and every skill', () => {
    const home = temp(); const codex = path.join(home, '.codex'); const folder = temp();
    write(path.join(codex, 'config.toml'), '[mcp_servers.aws-mcp]\ncommand = "x"\n[mcp_servers.coding-hub-memory]\ncommand = "y"\n[mcp_servers."odd.name"]\ncommand = "z"\n');
    write(path.join(folder, '.codex', 'config.toml'), '[mcp_servers.project_db]\nurl = "https://db.example/mcp"\n');
    const skill = path.join(home, '.agents', 'skills', 'synced', 'acct', 'morning', 'SKILL.md'); write(skill, '---\nname: morning\n---\n');
    const config = codexOwnConfig(folder, home, codex);
    expect(config).toEqual(['features.apps=false', 'features.plugins=false', 'features.remote_plugin=false', 'mcp_servers.aws-mcp.enabled=false', 'mcp_servers.project_db.enabled=false', `skills.config=[{path=${JSON.stringify(skill)},enabled=false}]`, 'skills.bundled.enabled=false']);
    expect(withCodexOwn(['exec', '--json', '-'], ['a=1'])).toEqual(['exec', '--json', '--config', 'a=1', '-']);
    expect(withCodexOwn(['app-server'], ['a=1'])).toEqual(['app-server', '--config', 'a=1']);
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
  });
});
