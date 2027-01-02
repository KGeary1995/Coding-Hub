import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineInfo } from '../../../shared/ipc';
import { readCloudLink, titleLine } from '../../../shared/cloud-sessions';
import type { ChatProcess } from '../chat/chat-process';
import { CloudSessionService, LIST_EVENTS, MAX_CLOUD, type CloudDependencies, type CloudStart } from './service';

const SESSION = 'session_01ExampleExample23456789'; const TASK = 'task_e_68a1b2c3d4';
const PAGE = '[message to Claude 2026-12-28 00:41 UTC]\n  Look\n[Claude 2026-12-28 00:41 UTC]\n  Looked.\n[turn ended 2026-12-28 00:41 UTC]\n[no more pages · first aaaa-1 · last bbbb-2]';
/** A CLI that runs once: what it was given, and what it answers when its input ends. */
class Run {
  input = ''; stopped = false; private data: ((text: string) => void)[] = []; private errors: ((text: string) => void)[] = []; private exits: ((exit: { exitCode: number }) => void)[] = []; pid = 1;
  constructor(readonly file: string, readonly args: string[], readonly options: { cwd?: string; env?: unknown }, private answer: (run: Run) => void) {}
  onData(listener: (text: string) => void) { this.data.push(listener); return { dispose() {} }; } onStderr(listener: (text: string) => void) { this.errors.push(listener); } onExit(listener: (exit: { exitCode: number }) => void) { this.exits.push(listener); return { dispose() {} }; }
  write(text: string) { this.input += text; } end() { queueMicrotask(() => this.answer(this)); }
  out(text: string) { this.data.forEach((listener) => listener(text)); } err(text: string) { this.errors.forEach((listener) => listener(text)); } exit(exitCode = 0) { this.exits.forEach((listener) => listener({ exitCode })); }
}
const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const asked = (run: Run) => JSON.parse(run.input.slice(run.input.indexOf('{'))) as { session_id: string; after_id?: string; before_id?: string };
/** Claude Code calling the tool as it was told to, with this result. */
const reads = (text: string, failed = false) => (run: Run) => {
  run.out(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: LIST_EVENTS, input: asked(run) }] } }));
  run.out(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: text, is_error: failed }] } }));
};
const sends = (run: Run) => { run.out(line({ ok: true, session_id: SESSION })); run.exit(); };

let root: string; let answers: ((run: Run) => void)[]; let runs: Run[]; let shown: string; let terminals: { file: string; args: string[]; options: { cwd?: string } }[]; let opened: string[]; let stops: number; let confirmed: CloudStart[]; let agrees: boolean;
const info = (engine: 'claude' | 'codex', more: Partial<EngineInfo> = {}): EngineInfo => ({ engine, available: true, executable: '/cli', version: '1', supportsModel: true, supportsConfig: true, supportsNoDaemon: false, supportsCloud: true, supportsCloudTasks: true, error: null, ...more });
function service(more: Partial<CloudDependencies> = {}, cli: Partial<EngineInfo> = {}) {
  return new CloudSessionService({ root, open: async (url) => { opened.push(url); }, stop: (async () => { stops++; }) as never, timeoutMs: 1000, now: () => new Date('2026-12-28T00:40:00.000Z'),
    engine: async (engine) => ({ found: { info: info(engine, cli), executable: { file: engine, prefixArgs: [], extraEnv: {}, displayPath: engine } }, env: {} }),
    confirm: async (start) => { confirmed.push(start); return agrees; },
    spawn: ((file: string, args: string[], options: object) => { const answer = answers.shift(); if (!answer) throw new Error(`Unexpected run: ${args.join(' ')}`); const run = new Run(file, args, options, answer); runs.push(run); return run as unknown as ChatProcess; }) as never,
    account: () => 'Default account', terminal: ((file: string, args: string[], options: object) => { terminals.push({ file, args, options }); const run = new Run(file, args, options, () => {}); setImmediate(() => { run.out(shown); run.exit(); }); return run; }) as never, ...more });
}
const start = { action: 'cloud-start', engine: 'claude', task: '- look at the tests\nand say what fails', level: 'edits', model: 'sonnet', effort: 'high' } as const;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-')); answers = []; runs = []; terminals = []; opened = []; stops = 0; confirmed = []; agrees = true; shown = `\x1b[1mCreated cloud session: Failing tests\x1b[0m\r\nView: https://claude.ai/code/${SESSION}\r\nResume with: claude --teleport ${SESSION}\r\n`; });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('a Claude Code cloud session', () => {
  it('starts in a terminal of its own with the model, effort and access chosen, and is kept', async () => {
    const answer = await service().request({ ...start, directory: root });
    expect(terminals[0].args).toEqual(['--model', 'sonnet', '--effort', 'high', '--permission-mode', 'acceptEdits', `--cloud=${start.task}`]);
    expect(answer.cloud[0]).toMatchObject({ id: answer.id, remote: SESSION, url: `https://claude.ai/code/${SESSION}`, title: 'Failing tests', state: 'working', model: 'sonnet', effort: 'high', level: 'edits', unread: false });
    expect((await service().request({ action: 'cloud-list' })).cloud).toEqual(answer.cloud);
  });
  it('is kept when Claude Code says it with cursor moves between the words, in pieces too', async () => {
    const drawn = `\x1b[1mCreated\x1b[9Gcloud\x1b[15Gsession:\x1b[24GFailing\x1b[32Gtests\x1b[0m\r\nView:\x1b[7Ghttps://claude.ai/code/${SESSION}\r\nResume\x1b[8Gwith:\x1b[14Gclaude\x1b[21G--teleport\x1b[32G${SESSION}\r\n`;
    for (const pieces of [[drawn], [drawn.slice(0, 14), drawn.slice(14, 60), drawn.slice(60)]]) {
      const cloud = service({ terminal: ((file: string, args: string[], options: object) => { const run = new Run(file, args, options, () => {}); setImmediate(() => { for (const piece of pieces) run.out(piece); run.exit(); }); return run; }) as never }); const { id } = await cloud.request({ ...start, directory: root });
      expect((await service().request({ action: 'cloud-list' })).cloud.find((one) => one.id === id)).toMatchObject({ remote: SESSION, title: 'Failing tests', state: 'working' });
    }
  });
  it('starts, also a Codex task, only once the person agreed to it in the system’s own window', async () => {
    agrees = false; await expect(service().request({ ...start, directory: root })).rejects.toMatchObject({ code: 'START_CANCELLED' }); await expect(service().request({ action: 'cloud-start-codex', task: 'Tidy the page', environment: 'website', directory: root })).rejects.toMatchObject({ code: 'START_CANCELLED' });
    expect(terminals).toEqual([]); expect(runs).toEqual([]); expect((await service().request({ action: 'cloud-list' })).cloud).toEqual([]); const cwd = fs.realpathSync(root);
    expect(confirmed).toEqual([{ engine: 'claude', task: start.task, directory: cwd }, { engine: 'codex', task: 'Tidy the page', environment: 'website', directory: cwd }]);
    // Nothing is asked for what cannot start anyway, and Trace closed while the question stood starts nothing.
    confirmed = []; await expect(service().request({ ...start, task: SESSION, directory: root })).rejects.toMatchObject({ code: 'CLOUD_LINK' }); expect(confirmed).toEqual([]);
    const closing: CloudSessionService = service({ confirm: async () => { closing.dispose(); return true; } }); await expect(closing.request({ ...start, directory: root })).rejects.toMatchObject({ code: 'HOST_CLOSING' }); expect(terminals).toEqual([]);
  });
  it('says why it did not start, and leaves a question of trust to the person', async () => {
    shown = 'Error: You must be signed in with claude.ai\r\n'; await expect(service().request({ ...start, directory: root })).rejects.toThrow(/must be signed in/);
    shown = 'Do you trust the files in this folder?'; await expect(service().request({ ...start, directory: root })).rejects.toMatchObject({ code: 'CLOUD_TRUST' });
    // As Claude Code 2.1.358 draws it (seen 2027-01-01): it moves to each word's column and writes no spaces.
    shown = '\x1b[1mTrust\x1b[7Gthis\x1b[12Gfolder?\x1b[0m\r\n\r\n/tmp/project\r\n\r\nFiles\x1b[7Ghere\x1b[12Gcan\x1b[16Grun\x1b[20Gcode\x1b[25Gwithout\x1b[33Gasking.\r\n❯\x1b[3GNo,\x1b[7Gexit\r\n\x1b[3GYes,\x1b[8GI\x1b[10Gtrust\x1b[16Gthis\x1b[21Gfolder\r\n\r\nenter\x1b[7Gto\x1b[10Gconfirm · esc\x1b[24Gto\x1b[27Gcancel'; await expect(service().request({ ...start, directory: root })).rejects.toMatchObject({ code: 'CLOUD_TRUST' });
    // Any other question ends the start too: nobody sees it there.
    for (const asked of ['Use this account?\r\n❯ Yes\r\n  No\r\nEnter to confirm · Esc to cancel', 'Use\x1b[5Gthis?\r\nenter\x1b[7Gto\x1b[10Gconfirm']) { shown = asked; await expect(service().request({ ...start, directory: root })).rejects.toMatchObject({ code: 'CLOUD_ASKS' }); }
    expect((await service().request({ action: 'cloud-list' })).cloud).toEqual([]);
    // It is named, with its spaces, also when it comes in pieces that part a cursor move.
    const chrome = ['\x1b[38;2;1;2;3m', '\u2500'.repeat(40), '\x1b[39m\r\n\x1b[3G\x1b[1mClaude\x1b[10Gin\x1b[1', '3GChrome\x1b[20Gextension\x1b[30Gdetected\x1b[22m\r\n\r\n\x1b[3GClaude\x1b[10Gwill\r\n\u276f\x1b[3GNo\r\nenter\x1b[7Gto\x1b[10Gconfirm'];
    await expect(service({ terminal: ((file: string, args: string[], options: object) => { const run = new Run(file, args, options, () => {}); setImmediate(() => { for (const piece of chrome) run.out(piece); run.exit(); }); return run; }) as never }).request({ ...start, directory: root })).rejects.toThrow(/first: \u201cClaude in Chrome extension detected\u201d/);
    // Claude Code keeps trust for each account apart, so the one to answer with is named.
    shown = 'Trust this folder?'; for (const [profileId, name] of [['2f6b8a52-5f0e-4f0f-9d59-0d8f4f8f1a11', 'Work'], [undefined, 'Default account']] as const) await expect(service({ account: (id) => id ? 'Work' : 'Default account' }).request({ ...start, directory: root, ...(profileId ? { profileId } : {}) })).rejects.toThrow(`with the same account (${name})`);
    // Not once the session is made, whose title may hold such words.
    shown = `Created cloud session: Trust this folder, press enter to confirm\r\nView: https://claude.ai/code/${SESSION}\r\n`; await expect(service().request({ ...start, directory: root })).resolves.toBeDefined();
  });
  it('takes no session’s address for a task: Claude Code would open that session', async () => {
    await expect(service().request({ ...start, task: SESSION, directory: root })).rejects.toMatchObject({ code: 'CLOUD_LINK' }); expect(terminals).toEqual([]);
  });
  const added = async (cloud: CloudSessionService) => (await cloud.request({ action: 'cloud-add', link: `https://claude.ai/code/${SESSION}?x=1`, directory: root })).id!;
  it('is read with only the reading tool allowed, and the run ends once the result is here', async () => {
    const cloud = service(); const id = await added(cloud); answers = [reads(PAGE)];
    const [session] = (await cloud.request({ action: 'cloud-check', id })).cloud;
    expect(session).toMatchObject({ state: 'done', first: 'aaaa-1', last: 'bbbb-2', earlier: false, unread: false, checkedAt: '2026-12-28T00:40:00.000Z' }); expect(session.items.map((item) => item.kind)).toEqual(['user', 'assistant']);
    const { args } = runs[0]; expect(args[args.indexOf('--allowedTools') + 1]).toBe(LIST_EVENTS); expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk'); expect(stops).toBe(1);
    // The next read asks only for what came after, and a new reply is unread until it is seen.
    answers = [(run) => { expect(asked(run).after_id).toBe('bbbb-2'); reads('[Claude 2026-12-28 00:50 UTC]\n  More.\n[turn ended 2026-12-28 00:50 UTC]\n[no more pages · first cccc-3 · last dddd-4]')(run); }];
    expect((await cloud.request({ action: 'cloud-check', id })).cloud[0]).toMatchObject({ unread: true, first: 'aaaa-1', last: 'dddd-4' });
    expect((await cloud.request({ action: 'cloud-seen', id })).cloud[0].unread).toBe(false);
  });
  it('a first reply to a session started here is unread', async () => {
    const cloud = service(); const { id } = await cloud.request({ ...start, directory: root }); answers = [reads(PAGE)];
    expect((await cloud.request({ action: 'cloud-check', id: id! })).cloud[0]).toMatchObject({ unread: true, state: 'done' });
  });
  it('takes nothing the model only says it read, or read of another session', async () => {
    const cloud = service(); const id = await added(cloud);
    answers = [(run) => { run.out(line({ type: 'assistant', message: { content: [{ type: 'text', text: `${LIST_EVENTS}\n${PAGE}` }] } })); run.exit(); }];
    await expect(cloud.request({ action: 'cloud-check', id })).rejects.toMatchObject({ code: 'CLOUD_READ' });
    answers = [(run) => { run.out(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: LIST_EVENTS, input: { session_id: 'session_another00' } }] } })); run.out(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: PAGE }] } })); run.exit(); }];
    await expect(cloud.request({ action: 'cloud-check', id })).rejects.toMatchObject({ code: 'CLOUD_READ' });
    answers = [reads('Could not read the cloud session: the requested resource was not found', true)];
    await expect(cloud.request({ action: 'cloud-check', id })).rejects.toThrow(/no such session on this account/);
    answers = [reads('A form nobody knows')]; await expect(cloud.request({ action: 'cloud-check', id })).rejects.toThrow(/cannot read/);
  });
  it('goes back to earlier messages', async () => {
    const cloud = service(); const id = await added(cloud); answers = [reads(PAGE.replace('no more pages', 'more pages'))]; expect((await cloud.request({ action: 'cloud-check', id })).cloud[0].earlier).toBe(true);
    answers = [(run) => { expect(asked(run).before_id).toBe('aaaa-1'); reads('[message to Claude 2026-12-28 00:30 UTC]\n  First\n[no more pages · first 0000-0 · last 0001-1]')(run); }];
    expect((await cloud.request({ action: 'cloud-earlier', id })).cloud[0]).toMatchObject({ first: '0000-0', last: 'bbbb-2', earlier: false, items: [{ text: 'First' }, { text: 'Look' }, { text: 'Looked.' }] });
  });
  const AT = '2027-01-01 22:22 UTC'; const texts = (items: { kind: string; text?: string }[]) => items.map((item) => item.text ?? item.kind);
  it('keeps the task it was started with when its first page, with nothing earlier, does not hold it, and never shows it twice', async () => {
    const cloud = service(); const begun = async (task: string = start.task) => (await cloud.request({ ...start, task, directory: root })).id!; const check = async (id: string, page: string) => { answers = [reads(page)]; return texts((await cloud.request({ action: 'cloud-check', id })).cloud.find((one) => one.id === id)!.items); };
    const answer = `[Claude ${AT}]\n  On it.\n`; const end = '[no more pages · first a-1 · last b-1]';
    const gone = await begun(); expect(await check(gone, answer + end)).toEqual([start.task, 'On it.']); expect(await check(gone, `[Claude ${AT}]\n  Done.\n[no more pages · first a-2 · last b-2]`)).toEqual([start.task, 'On it.', 'Done.']);
    // Nothing there yet, then all of it.
    const early = await begun(); expect(await check(early, '[no messages on this page]')).toEqual([start.task]); expect(await check(early, `[message to Claude ${AT}]\n  ${start.task.replace('\n', '\n  ')}\n${answer}${end}`)).toEqual([start.task, 'On it.']);
    // Long, only its start is given; asked again later, it is another message.
    const long = `First line\n\n${'word '.repeat(900)}`; const cut = await begun(long); const shown = await check(cut, `[tool output or message to Claude ${AT}, start only]\n  First line\n\n  ${'word '.repeat(300).trim()}…\n${answer}${end}`); expect(shown).toHaveLength(2); expect(shown[0]).toContain('The rest is on claude.ai.');
    const again = await begun('Go on'); expect(await check(again, `${answer}[message to Claude ${AT}]\n  Go on\n${end}`)).toEqual(['Go on', 'On it.', 'Go on']);
    // One added by its link has no task Trace knows.
    const link = (await cloud.request({ action: 'cloud-add', link: 'session_anotherone1234', directory: root })).id!; expect(await check(link, answer + end)).toEqual(['On it.']);
  });
  it('keeps the task also when the first page has earlier ones, until they are read', async () => {
    for (const held of [true, false]) {
      const cloud = service(); const id = (await cloud.request({ ...start, directory: root })).id!; const now = async (action: 'cloud-check' | 'cloud-earlier', page: string) => { answers = [reads(page)]; return (await service().request({ action, id })).cloud.find((one) => one.id === id)!; };
      expect(texts((await now('cloud-check', `[Claude ${AT}]\n  Third.\n[more pages · first c-1 · last c-2]`)).items)).toEqual(['Third.']); expect(texts((await now('cloud-earlier', `[Claude ${AT}]\n  Second.\n[more pages · first b-1 · last b-2]`)).items)).toEqual(['Second.', 'Third.']);
      const read = await now('cloud-earlier', `${held ? `[message to Claude ${AT}]\n  ${start.task.replace('\n', '\n  ')}\n` : ''}[Claude ${AT}]\n  First.\n[no more pages · first a-1 · last a-2]`); expect(texts(read.items)).toEqual([start.task, 'First.', 'Second.', 'Third.']); expect(read.task).toBeUndefined();
    }
  });
  it('gives each result to its own call over several reads, also after Trace started again', async () => {
    const id = await added(service()); const check = async (page: string, at: number) => { answers = [reads(`${page}\n[no more pages · first a-${at} · last b-${at}]`)]; return (await service().request({ action: 'cloud-check', id })).cloud[0]; }; const calls = (...names: string[]) => names.map((name) => `[Claude calls ${name} ${AT}]\n  {}`).join('\n');
    await check(calls('A', 'B'), 1); await check(`${calls('C')}\n[tool output ${AT}]\n  a`, 2); const { items } = await check(`[tool output or message to Claude ${AT}, start only]\n  b\n[message to Claude ${AT}]\n  [Request interrupted by user for tool use]`, 3);
    expect(items).toMatchObject([{ name: 'A', output: 'a' }, { name: 'B', output: expect.stringMatching(/^b\n/) }, { name: 'C', ended: true }, { kind: 'note' }]);
    expect((await check(`${calls('D')}\n[tool output ${AT}]\n  d\n[turn ended ${AT}]`, 4)).items.slice(2)).toMatchObject([{ name: 'C', ended: true }, { kind: 'note' }, { name: 'D', output: 'd' }]);
    // A file of 1.129.3 or before, with a call left open though its turn ended.
    const file = path.join(root, 'cloud-sessions.json'); const old = JSON.parse(fs.readFileSync(file, 'utf8')) as { sessions: { items: Record<string, unknown>[] }[] }; delete old.sessions[0].items[2].ended; fs.writeFileSync(file, JSON.stringify(old));
    const after = (await check(`${calls('E')}\n[tool output ${AT}]\n  e`, 5)).items; expect(after[2]).not.toHaveProperty('output'); expect(after.at(-1)).toMatchObject({ name: 'E', output: 'e' });
  });
  it('ends a call of an earlier page when the page after it began with the end of its turn, also while the session works again and after Trace started again', async () => {
    const calls = (name: string) => `[Claude calls ${name} ${AT}]\n  {}`; const on = `[message to Claude ${AT}]\n  Go on\n${calls('B')}\n[tool output ${AT}]\n  b\n${calls('C')}`;
    for (const end of ['turn ended', 'turn stopped or failed']) for (const [name, pages] of [['on the page after', [`[${end} ${AT}]\n${on}`, calls('A')]], ['on a page with nothing else', [on, `[${end} ${AT}]`, calls('A')]], ['after its own words', [`[message to Claude ${AT}]\n  Wait\n[${end} ${AT}]\n${on}`, calls('A')]], ['with nothing after it yet', [`[${end} ${AT}]`, calls('A')]]] as [string, string[]][]) {
      const cloud = service(); const id = await added(cloud); let items: unknown[] = [];
      for (const [at, page] of pages.entries()) { answers = [reads(`${page}\n[${at < pages.length - 1 ? '' : 'no '}more pages · first f-${at} · last l-${at}]`)]; items = (await service().request({ action: at ? 'cloud-earlier' : 'cloud-check', id })).cloud[0].items; }
      if (name === 'with nothing after it yet') { answers = [reads(`${on}\n[no more pages · first g-1 · last g-2]`)]; items = (await service().request({ action: 'cloud-check', id })).cloud[0].items; }
      expect(items[0], `${end}, ${name}`).toMatchObject({ name: 'A', ended: true }); expect(items.slice(-2), `${end}, ${name}`).toMatchObject([{ name: 'B', output: 'b' }, { name: 'C' }]); expect(items.at(-1)).not.toHaveProperty('ended');
      await cloud.request({ action: 'cloud-remove', id }); await service().request({ action: 'cloud-remove', id }).catch(() => {});
    }
  });
  it('keeps the end of a turn that a read found before anything else, for the pages read back later', async () => {
    const id = await added(service()); const now = async (action: 'cloud-check' | 'cloud-earlier', page: string) => { answers = [reads(page)]; return (await service().request({ action, id })).cloud[0].items; };
    await now('cloud-check', `[turn stopped or failed ${AT}]\n[more pages · first b-1 · last b-1]`); await now('cloud-check', `[message to Claude ${AT}]\n  Go on\n[Claude calls B ${AT}]\n  {}\n[tool output ${AT}]\n  b\n[no more pages · first c-1 · last c-3]`);
    expect(await now('cloud-earlier', `[Claude calls A ${AT}]\n  {}\n[no more pages · first a-1 · last a-1]`)).toMatchObject([{ name: 'A', ended: true }, { text: 'Go on' }, { name: 'B', output: 'b' }]);
  });
  it('keeps, after Trace started again, that a note is word of something in the background, and of what', async () => {
    const id = await added(service()); answers = [reads(`[Claude calls Bash ${AT}]\n  {"run_in_background":true}\n[tool output ${AT}]\n  Command running in background with ID: b1.\n[message to Claude ${AT}]\n  <task-notification>\n  <task-id>b1</task-id>\n  <summary>It finished</summary>\n[Claude ${AT}]\n  Done.\n[turn ended ${AT}]\n[no more pages · first a-1 · last b-1]`)];
    await service().request({ action: 'cloud-check', id }); const [session] = (await service().request({ action: 'cloud-list' })).cloud; expect(session.items[1]).toEqual({ kind: 'note', text: 'It finished', at: '2027-01-01T22:22:00.000Z', told: true, task: 'b1' }); expect(session.items[0]).toMatchObject({ output: 'Command running in background with ID: b1.' });
  });
  it('is sent a message by standard input, and says when it did not arrive', async () => {
    const cloud = service(); const id = await added(cloud); answers = [sends];
    expect((await cloud.request({ action: 'cloud-send', id, text: '--now go on' })).cloud[0].state).toBe('working'); expect(runs[0].input).toBe('--now go on'); expect(runs[0].args.join(' ')).not.toContain('go on');
    answers = [(run) => { run.err('Error: session is archived\n'); run.exit(1); }]; await expect(cloud.request({ action: 'cloud-send', id, text: 'Hello' })).rejects.toThrow(/did not reach the session\. session is archived/);
  });
  it('changes its model and effort, which count once Claude Code says so', async () => {
    const cloud = service(); const id = await added(cloud); answers = [sends, sends];
    expect((await cloud.request({ action: 'cloud-model', id, model: 'opus', effort: 'low' })).cloud[0]).toMatchObject({ asked: { model: 'opus', effort: 'low' } }); expect(runs.map((run) => run.input)).toEqual(['/model opus', '/effort low']);
    answers = [reads("[message to Claude 2026-12-28 00:50 UTC]\n  /model opus\n[Claude 2026-12-28 00:50 UTC]\n  Set model to `Opus 5.6` for this session only\n[turn ended 2026-12-28 00:50 UTC]\n[no more pages · first a-1 · last b-1]")];
    expect((await cloud.request({ action: 'cloud-check', id })).cloud[0]).toMatchObject({ model: 'opus', asked: { effort: 'low' } });
    answers = [reads("[message to Claude 2026-12-28 00:51 UTC]\n  /effort low\n[Claude 2026-12-28 00:51 UTC]\n  Set effort level to low (this session only): Quick\n[turn ended 2026-12-28 00:51 UTC]\n[no more pages · first a-2 · last b-2]")];
    const [session] = (await cloud.request({ action: 'cloud-check', id })).cloud; expect(session.effort).toBe('low'); expect(session.asked).toBeUndefined();
  });
  it('never takes the answer to an earlier change for the last one, which Claude Code refused', async () => {
    const cloud = service(); const id = await added(cloud); answers = [sends, sends]; await cloud.request({ action: 'cloud-model', id, model: 'opus' }); await cloud.request({ action: 'cloud-model', id, model: 'no-such' });
    answers = [reads("[message to Claude 2026-12-28 00:50 UTC]\n  /model opus\n[Claude 2026-12-28 00:50 UTC]\n  Set model to `Opus 5.6` for this session only\n[turn ended 2026-12-28 00:50 UTC]\n[message to Claude 2026-12-28 00:51 UTC]\n  /model no-such\n[no more pages · first a-1 · last b-1]")];
    expect((await cloud.request({ action: 'cloud-check', id })).cloud[0]).toMatchObject({ model: 'opus', asked: { model: 'no-such' }, waiting: ['/model no-such'] });
    answers = [reads("[Claude 2026-12-28 00:51 UTC]\n  Model 'no-such' not found\n[turn ended 2026-12-28 00:51 UTC]\n[no more pages · first a-2 · last b-2]")];
    const [session] = (await cloud.request({ action: 'cloud-check', id })).cloud; expect(session.model).toBe('opus'); expect(session.asked).toBeUndefined(); expect(session.waiting).toBeUndefined();
  });
  it('a reply read before its turn ended is unread once it has', async () => {
    const cloud = service(); const { id } = await cloud.request({ ...start, directory: root }); answers = [reads('[message to Claude 2026-12-28 00:41 UTC]\n  Look\n[Claude 2026-12-28 00:41 UTC]\n  Looked.\n[no more pages · first a-1 · last b-1]')];
    expect((await cloud.request({ action: 'cloud-check', id: id! })).cloud[0]).toMatchObject({ unread: false, state: 'working' }); answers = [reads('[turn ended 2026-12-28 00:42 UTC]\n[no more pages · first a-2 · last b-2]')];
    const [session] = (await service().request({ action: 'cloud-check', id: id! })).cloud; expect(session).toMatchObject({ unread: true, state: 'done' }); expect(session.replied).toBeUndefined();
  });
  it('holds off a restart while it sends or applies, not while it reads', async () => {
    const cloud = service(); const id = await added(cloud); let go!: () => void; const slow = (run: Run) => { go = () => sends(run); }; answers = [slow]; const sending = cloud.request({ action: 'cloud-send', id, text: 'Go on' }); await vi.waitFor(() => expect(go).toBeTypeOf('function')); expect(cloud.changing).toBe(true); go(); await sending; expect(cloud.changing).toBe(false);
    let read!: () => void; answers = [(run) => { read = () => reads(PAGE)(run); }]; const reading = cloud.request({ action: 'cloud-check', id }); await vi.waitFor(() => expect(read).toBeTypeOf('function')); expect(cloud.changing).toBe(false); read(); await reading;
    const task = (await cloud.request({ action: 'cloud-add', link: TASK, directory: root })).id!; let apply!: () => void; answers = [(run) => { apply = () => { run.out('Applied task locally\n'); run.exit(); }; }]; const applying = cloud.request({ action: 'cloud-apply', id: task }); await vi.waitFor(() => expect(apply).toBeTypeOf('function')); expect(cloud.changing).toBe(true); apply(); await applying; expect(cloud.changing).toBe(false);
  });
  it('does one thing at a time, and gives up on a CLI that never answers', async () => {
    const cloud = service({ timeoutMs: 30 }); const id = await added(cloud); answers = [() => {}]; const first = cloud.request({ action: 'cloud-check', id });
    await expect(cloud.request({ action: 'cloud-check', id })).rejects.toMatchObject({ code: 'CLOUD_BUSY' }); await expect(first).rejects.toMatchObject({ code: 'CLOUD_SLOW' });
  });
});

describe('a Codex cloud task', () => {
  it('starts in its environment, with the task by standard input', async () => {
    answers = [(run) => { run.out(`https://chatgpt.com/codex/tasks/${TASK}\n`); run.exit(); }];
    const answer = await service().request({ action: 'cloud-start-codex', task: 'Tidy the page', environment: 'website', directory: root });
    expect(runs[0].args).toEqual(['cloud', 'exec', '--env', 'website', '-']); expect(runs[0].input).toBe('Tidy the page'); expect(answer.cloud[0]).toMatchObject({ engine: 'codex', remote: TASK, title: 'Tidy the page', environment: 'website', state: 'working' });
  });
  it('is read with its changes once it is ready, which can be applied here', async () => {
    const cloud = service(); const { id } = await cloud.request({ action: 'cloud-add', link: `https://chatgpt.com/codex/tasks/${TASK}`, directory: root });
    answers = [(run) => { run.out(JSON.stringify({ tasks: [{ id: TASK, title: 'Tidy', status: 'ready', environment_label: 'website' }] })); run.exit(); }, (run) => { run.out('diff --git a/x b/x\n'); run.exit(); }];
    expect((await cloud.request({ action: 'cloud-check', id: id! })).cloud[0]).toMatchObject({ state: 'done', title: 'Tidy', environment: 'website', diff: 'diff --git a/x b/x\n', diffCut: false });
    answers = [(run) => { run.out('Applied task locally\n'); run.exit(); }]; expect((await cloud.request({ action: 'cloud-apply', id: id! })).said).toBe('Applied task locally'); expect(runs[2].options.cwd).toBe(fs.realpathSync(root));
  });
  it('says when its changes could not be read, keeps those it has, and knows a task without any', async () => {
    const cloud = service(); const { id } = await cloud.request({ action: 'cloud-add', link: TASK, directory: root }); const ready = (run: Run) => { run.out(JSON.stringify({ tasks: [{ id: TASK, title: 'Tidy', status: 'ready' }] })); run.exit(); }; const check = () => cloud.request({ action: 'cloud-check', id: id! }); const kept = async () => (await cloud.request({ action: 'cloud-list' })).cloud[0];
    const offline = (run: Run) => { run.err('Error: error sending request\n'); run.exit(1); };
    // Not read yet: it does not count as finished, so it is read again.
    answers = [ready, offline]; await expect(check()).rejects.toMatchObject({ code: 'CLOUD_READ', message: expect.stringContaining('error sending request') }); expect(await kept()).toMatchObject({ state: 'unknown', checkedAt: null });
    answers = [ready, (run) => { run.out('diff --git a/x b/x\n'); run.exit(); }]; await check(); answers = [ready, offline]; await expect(check()).rejects.toMatchObject({ code: 'CLOUD_READ' }); expect(await kept()).toMatchObject({ state: 'done', diff: 'diff --git a/x b/x\n' });
    answers = [ready, (run) => { run.err(`Error: No diff available for task ${TASK}; it may still be running.\n`); run.exit(1); }]; await check(); expect(await kept()).toMatchObject({ state: 'done' }); expect((await kept()).diff).toBeUndefined();
  });
  it('an older task says its status itself, and takes no further message', async () => {
    const cloud = service(); const { id } = await cloud.request({ action: 'cloud-add', link: TASK, directory: root });
    answers = [(run) => { run.out('{"tasks":[]}'); run.exit(); }, (run) => { run.out('[PENDING] Tidy\n'); run.exit(1); }]; expect((await cloud.request({ action: 'cloud-check', id: id! })).cloud[0].state).toBe('working');
    await expect(cloud.request({ action: 'cloud-send', id: id!, text: 'More' })).rejects.toMatchObject({ code: 'CLOUD_CODEX' });
  });
});

describe('the list of cloud sessions', () => {
  it('names one by its link once, opens its own address, renames and removes it', async () => {
    const cloud = service(); const { id } = await cloud.request({ action: 'cloud-add', link: SESSION, directory: root }); expect((await cloud.request({ action: 'cloud-add', link: `https://claude.ai/code/${SESSION}`, directory: root })).id).toBe(id);
    await cloud.request({ action: 'cloud-open', id: id! }); expect(opened).toEqual([`https://claude.ai/code/${SESSION}`]);
    expect((await cloud.request({ action: 'cloud-rename', id: id!, title: 'Mine' })).cloud[0].title).toBe('Mine'); expect((await cloud.request({ action: 'cloud-remove', id: id! })).cloud).toEqual([]);
    await expect(cloud.request({ action: 'cloud-check', id: id! })).rejects.toMatchObject({ code: 'CLOUD_GONE' });
  });
  it('refuses another site’s link, a CLI without cloud sessions and more than it lists', async () => {
    for (const link of ['https://evil.example/code/session_01ExampleEx', 'http://claude.ai/code/session_01ExampleEx', 'https://claude.ai/chat/session_01ExampleEx', '--help']) expect(readCloudLink(link)).toBeNull();
    await expect(service().request({ action: 'cloud-add', link: 'https://example.com', directory: root })).rejects.toMatchObject({ code: 'CLOUD_LINK' });
    await expect(service({}, { supportsCloud: false }).request({ ...start, directory: root })).rejects.toMatchObject({ code: 'CLOUD_UNAVAILABLE' });
    const cloud = service(); for (let index = 0; index < MAX_CLOUD; index++) await cloud.request({ action: 'cloud-add', link: `session_${String(index).padStart(10, '0')}`, directory: root });
    await expect(cloud.request({ action: 'cloud-add', link: 'session_onemoreonemore', directory: root })).rejects.toMatchObject({ code: 'CLOUD_LIMIT' });
  });
  it('keeps a long conversation within its file, the oldest of it dropped first', async () => {
    const cloud = service(); const { id } = await cloud.request({ action: 'cloud-add', link: SESSION, directory: root }); const long = Array.from({ length: 450 }, (_, index) => `[Claude 2026-12-28 00:41 UTC]\n  ${index} ${'x'.repeat(15_000)}`).join('\n');
    answers = [reads(`${long}\n[turn ended 2026-12-28 00:41 UTC]\n[no more pages · first a-1 · last b-1]`)]; const [session] = (await cloud.request({ action: 'cloud-check', id: id! })).cloud;
    expect(session.earlier).toBe(true); await expect(cloud.request({ action: 'cloud-earlier', id: id! })).rejects.toMatchObject({ code: 'CLOUD_LONG' }); expect(session.items.at(-1)).toMatchObject({ text: expect.stringMatching(/^449 /) }); expect(fs.statSync(path.join(root, 'cloud-sessions.json')).size).toBeLessThan(4_000_000);
  });
  it('measures its file as it is written, so many short messages are still kept within it', async () => {
    const cloud = service(); const many = Array.from({ length: 400 }, () => `[message to Claude 2026-12-28 00:41 UTC]\n  ${'x'.repeat(155)}`).join('\n');
    for (let index = 0; index < 40; index++) { const { id } = await cloud.request({ action: 'cloud-add', link: `session_${String(index).padStart(12, 'a')}`, directory: root }); answers = [reads(`${many}\n[turn ended 2026-12-28 00:41 UTC]\n[no more pages · first a-1 · last b-1]`)]; await cloud.request({ action: 'cloud-check', id: id! }); }
    expect(fs.statSync(path.join(root, 'cloud-sessions.json')).size).toBeLessThan(4 * 1024 * 1024); expect((await service().request({ action: 'cloud-list' })).cloud).toHaveLength(40);
  });
  it('stops what runs when Trace closes', async () => {
    const cloud = service(); const { id } = await cloud.request({ action: 'cloud-add', link: SESSION, directory: root }); answers = [() => {}]; const run = cloud.request({ action: 'cloud-check', id: id! }).catch(() => {}); await vi.waitFor(() => expect(runs).toHaveLength(1));
    cloud.dispose(); expect(stops).toBe(1); runs[0].exit(1); await run; await expect(cloud.request({ action: 'cloud-check', id: id! })).rejects.toMatchObject({ code: 'HOST_CLOSING' });
  });
  it('a task’s first line is its name until it has one', () => { expect(titleLine('\n Fix it \nmore')).toBe('Fix it'); expect(titleLine('x'.repeat(80))).toHaveLength(59); });
});
