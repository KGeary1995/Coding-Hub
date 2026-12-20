import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_LABEL, agentPlist, bundleOf, bundleVersion, MacStartAgent, macServiceScript, openTraceArgs, type AgentFiles } from './mac-start-agent';

const PROGRAM = '/Applications/Trace.app/Contents/MacOS/Trace';
const SCRIPT = '/Applications/Trace.app/Contents/Resources/app.asar/dist-electron/electron/mac-start-service.js';
const ARGS = [SCRIPT, '--storage=/Users/k/.coding-hub', '--name=Kieran’s MacBook <Air> & "Pro"'];
/** A file system in memory and launchctl stood in for: what it was asked, and whether the service answers. */
function agent(options: { answers?: boolean; kickstart?: number; bootstrap?: { code: number; output: string } } = {}) {
  const files = new Map<string, string>(); const calls: string[][] = [];
  const fake: AgentFiles = { read: (file) => files.get(file) ?? null, write: (file, text) => { files.set(file, text); }, remove: (file) => { files.delete(file); } };
  const run = async (file: string, args: string[]) => { calls.push([file, ...args]); return args[0] === 'kickstart' ? { code: options.kickstart ?? 0, output: '' } : args[0] === 'bootstrap' ? options.bootstrap ?? { code: 0, output: '' } : { code: 0, output: '' }; };
  const start = new MacStartAgent('/Users/k', 501, async () => options.answers ?? false, run, fake);
  return { start, files, calls };
}

describe('the Mac LaunchAgent that lets other computers start Trace', () => {
  it('runs Trace at login through a fixed guard line, restarting it only after a failing exit, with every value escaped', () => {
    const plist = agentPlist(PROGRAM, ARGS);
    expect(plist).toContain(`<key>Label</key>\n\t<string>${AGENT_LABEL}</string>`);
    expect(plist).toContain('<key>AssociatedBundleIdentifiers</key>\n\t<string>com.codinghub.desktop</string>');
    expect(plist).toContain('<key>RunAtLoad</key>\n\t<true/>');
    expect(plist).toContain('<key>KeepAlive</key>\n\t<dict>\n\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>');
    // The program and its arguments are the shell's $0 and $@, never part of its line.
    const strings = [.../<key>ProgramArguments<\/key>\n\t<array>\n([\s\S]*?)\t<\/array>/.exec(plist)![1].matchAll(/\t\t<string>(.*)<\/string>/g)].map((match) => match[1]);
    expect(strings).toEqual(['/bin/sh', '-c', '[ -x &quot;$0&quot; ] || exit 0; exec &quot;$0&quot; &quot;$@&quot;', PROGRAM, SCRIPT, '--storage=/Users/k/.coding-hub', '--name=Kieran’s MacBook &lt;Air&gt; &amp; &quot;Pro&quot;']);
    // Trace's program as plain Node (as the background runner runs), so macOS never counts Trace.app as open for it.
    expect(plist).toContain('<key>EnvironmentVariables</key>\n\t<dict>\n\t\t<key>ELECTRON_RUN_AS_NODE</key>\n\t\t<string>1</string>\n\t</dict>');
    expect(macServiceScript('/Applications/Trace.app/Contents/Resources/app.asar')).toBe(path.join('/Applications/Trace.app/Contents/Resources/app.asar', 'dist-electron', 'electron', 'mac-start-service.js'));
    expect(plist).not.toMatch(/<string>[^<]*[<>][^<]*<\/string>/);
  });
  it('drops control characters, which a property list cannot hold', () => {
    const plist = agentPlist(PROGRAM, ['--name=Mac\u0000Book\u0007\u001B[31m\u007F Air']);
    expect(plist).toContain('<string>--name=MacBook[31m Air</string>'); expect(plist).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/);
  });
  it.skipIf(process.platform !== 'darwin')('is a property list macOS accepts', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-')), 'agent.plist'); fs.writeFileSync(file, agentPlist(PROGRAM, ARGS));
    expect(execFileSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' })).toMatch(/OK/);
  });
  it.skipIf(process.platform === 'win32')('the guard line exits 0 without running anything once the app is gone, and runs it while it is there', () => {
    const guard = /<string>(\[ -x .*)<\/string>/.exec(agentPlist(PROGRAM, []))![1].replace(/&quot;/g, '"');
    expect(execFileSync('/bin/sh', ['-c', guard, '/nonexistent/Trace.app/Contents/MacOS/Trace', '--flag'], { encoding: 'utf8' })).toBe('');
    expect(execFileSync('/bin/sh', ['-c', guard, '/bin/echo', 'it ran'], { encoding: 'utf8' }).trim()).toBe('it ran');
  });
  it('installs it in ~/Library/LaunchAgents and loads it for this user', async () => {
    const { start, files, calls } = agent();
    expect(await start.apply(true, PROGRAM, ARGS)).toBe('installed');
    expect(start.file).toBe(path.join('/Users/k', 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`)); expect(files.get(start.file)).toBe(agentPlist(PROGRAM, ARGS));
    expect(calls).toEqual([['/bin/launchctl', 'bootout', `gui/501/${AGENT_LABEL}`], ['/bin/launchctl', 'bootstrap', 'gui/501', start.file]]);
  });
  it('leaves it alone while it runs, starts it again when stopped, and loads it when launchd has not', async () => {
    const running = agent({ answers: true }); running.files.set(running.start.file, agentPlist(PROGRAM, ARGS));
    expect(await running.start.apply(true, PROGRAM, ARGS)).toBe('unchanged'); expect(running.calls).toEqual([]);
    const stopped = agent(); stopped.files.set(stopped.start.file, agentPlist(PROGRAM, ARGS));
    expect(await stopped.start.apply(true, PROGRAM, ARGS)).toBe('started'); expect(stopped.calls).toEqual([['/bin/launchctl', 'kickstart', `gui/501/${AGENT_LABEL}`]]);
    const unloaded = agent({ kickstart: 113 }); unloaded.files.set(unloaded.start.file, agentPlist(PROGRAM, ARGS));
    expect(await unloaded.start.apply(true, PROGRAM, ARGS)).toBe('installed'); expect(unloaded.calls.at(-1)).toEqual(['/bin/launchctl', 'bootstrap', 'gui/501', unloaded.start.file]);
  });
  it('replaces one that names another place or name, unloading it first', async () => {
    const { start, files, calls } = agent({ answers: true }); files.set(start.file, agentPlist('/Users/k/Downloads/Trace.app/Contents/MacOS/Trace', ARGS));
    expect(await start.apply(true, PROGRAM, ARGS)).toBe('installed'); expect(files.get(start.file)).toBe(agentPlist(PROGRAM, ARGS));
    expect(calls.map((call) => call[1])).toEqual(['bootout', 'bootstrap']);
  });
  it('removes it, unloading it first, when not wanted; and does nothing when there is none', async () => {
    const { start, files, calls } = agent(); files.set(start.file, agentPlist(PROGRAM, ARGS));
    expect(await start.apply(false, PROGRAM, ARGS)).toBe('removed'); expect(files.has(start.file)).toBe(false); expect(calls).toEqual([['/bin/launchctl', 'bootout', `gui/501/${AGENT_LABEL}`]]);
    expect(await start.apply(false, PROGRAM, ARGS)).toBe('none'); expect(calls).toHaveLength(1);
  });
  it('says what to do when macOS refuses to load it', async () => {
    const { start } = agent({ bootstrap: { code: 5, output: 'Bootstrap failed: 5: Input/output error\nmore' } });
    await expect(start.apply(true, PROGRAM, ARGS)).rejects.toMatchObject({ code: 'START_AGENT', message: expect.stringMatching(/launchctl 5: Bootstrap failed: 5: Input\/output error\).*Login Items/) });
  });
  it('finds the bundle and its version, and opens Trace hidden through Launch Services', () => {
    expect(bundleOf(PROGRAM)).toBe('/Applications/Trace.app'); expect(bundleOf('/usr/local/bin/electron')).toBeNull();
    expect(bundleVersion('<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>1.61.0</string>\n</dict>')).toBe('1.61.0'); expect(bundleVersion('<dict/>')).toBeNull();
    expect(openTraceArgs('/Applications/Trace.app')).toEqual(['-g', '-a', '/Applications/Trace.app', '--args', '--hidden']);
  });
});
