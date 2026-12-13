import { describe, expect, it } from 'vitest';
import { channelName, pathTail, programPath, sessionTopic, terminalTitle } from './channel-name';

describe('channel names', () => {
  it('names a channel after its folder until the person names it', () => {
    expect(channelName({ engine: 'claude', title: 'Claude Code', cwd: '/Users/me/Coding-Hub' })).toBe('Coding-Hub');
    expect(channelName({ engine: 'codex', title: 'Codex', cwd: 'C:\\Users\\me\\ADHD-Tax\\' })).toBe('ADHD-Tax');
    expect(channelName({ engine: 'claude', title: 'Release work', cwd: '/Users/me/Coding-Hub' })).toBe('Release work');
    expect(channelName({ engine: 'shell', title: 'Terminal', cwd: null })).toBe('Terminal');
  });
  it('names a channel in the open project after its engine, and one outside it after its folder', () => {
    // Eight tiles called after the project they all share said nothing the top bar did not (1.72).
    expect(channelName({ engine: 'claude', title: 'Claude Code', cwd: '/Users/me/Coding-Hub' }, '/Users/me/Coding-Hub/')).toBe('Claude Code');
    expect(channelName({ engine: 'codex', title: 'Codex', cwd: 'C:\\Users\\me\\ADHD-Tax' }, 'c:/users/me/adhd-tax')).toBe('Codex');
    expect(channelName({ engine: 'gemini', title: 'Gemini CLI', cwd: '/p' }, '/p')).toBe('Gemini');
    expect(channelName({ engine: 'claude', title: 'Claude Code', cwd: '/Users/me/Other' }, '/Users/me/Coding-Hub')).toBe('Other');
    expect(channelName({ engine: 'claude', title: 'Release work', cwd: '/Users/me/Coding-Hub' }, '/Users/me/Coding-Hub')).toBe('Release work');
  });
  it('takes what the session is about from the CLI terminal title, and ignores titles that say nothing new', () => {
    expect(sessionTopic('✳ Fix token counts in the status bar', 'claude', 'Coding-Hub')).toBe('Fix token counts in the status bar');
    expect(sessionTopic('⠂ Fix token counts', 'claude', 'Coding-Hub')).toBe('Fix token counts');
    expect(sessionTopic('✳ Claude Code', 'claude', 'Coding-Hub')).toBeNull();
    expect(sessionTopic('C:\\Program Files\\nodejs\\node.exe', 'codex', 'Codex')).toBeNull();
    expect(sessionTopic('/usr/local/bin/node', 'claude', 'Claude Code')).toBeNull();
    expect(sessionTopic('codex.cmd', 'codex', 'Codex')).toBeNull();
    expect(sessionTopic('Fix the /review command', 'claude', 'Claude Code')).toBe('Fix the /review command');
    expect(sessionTopic('⠋ Coding-Hub', 'codex', 'Coding-Hub')).toBeNull();
    expect(sessionTopic('me@mac:~/Coding-Hub', 'shell', 'Coding-Hub')).toBeNull();
    expect(sessionTopic('', 'claude', 'x')).toBeNull();
  });
  it('keeps a topic’s own first character and never ends it in half an emoji', () => {
    for (const title of ['.env handling', '/review the PR', '~/.zshrc cleanup', '`npm test` fails on CI', '#123 fix', '$PATH broken']) expect(sessionTopic(`✳ ${title}`, 'claude', 'x')).toBe(title);
    expect(sessionTopic('· * • Fix it', 'claude', 'x')).toBe('Fix it'); expect(terminalTitle('⠋⠙ Working')).toBe('Working');
    const cut = sessionTopic('a'.repeat(79) + '😀 tail', 'claude', 'x')!; expect(cut.endsWith('😀')).toBe(true); expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
});

describe('a path cut from the left', () => {
  it('keeps the folders at the end, whole, and the full path when it fits', () => {
    expect(pathTail('C:\\Users\\k\\AppData\\Local\\Temp\\hub-scale-x\\tour-project', 30)).toBe('…\\hub-scale-x\\tour-project');
    expect(pathTail('/home/k/projects/trace', 40)).toBe('/home/k/projects/trace');
    expect(pathTail('/home/k/projects/a-very-long-folder-name-that-does-not-fit', 20)).toBe('…/a-very-long-folder-name-that-does-not-fit');
  });
});

describe('a terminal title that is only a program', () => {
  it('is an absolute path to an executable, or a launcher’s bare name', () => {
    for (const title of ['C:\\Program Files\\nodejs\\node.exe', 'C:/WINDOWS/system32/cmd.exe', 'D:\\tools\\codex.cmd', 'C:\\Users\\me\\run.ps1', '/usr/local/bin/node', '/bin/zsh', '/usr/sbin/sshd', '/opt/homebrew/bin/claude', 'codex.cmd', 'node.exe']) expect(programPath(title), title).toBe(true);
  });
  it('is not a topic that mentions a file, a site or a command', () => {
    for (const title of ['Fix scripts/build.ps1', 'example.com', 'Deploy to example.com', 'Fix the /review command', 'scripts\\build.ps1', 'Update bin/setup', 'Rename C:\\x\\a.exe and test', '/review', 'run.ps1']) expect(programPath(title), title).toBe(false);
    expect(sessionTopic('Fix scripts/build.ps1', 'claude', 'Claude Code')).toBe('Fix scripts/build.ps1');
    expect(sessionTopic('example.com', 'codex', 'Codex')).toBe('example.com');
  });
});
