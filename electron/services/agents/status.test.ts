import { afterEach, describe, expect, it } from 'vitest';
import { CustomStatusReader, type CustomStatusChange } from './status';

const readers: CustomStatusReader[] = [];
afterEach(() => { for (const reader of readers.splice(0)) reader.dispose(); });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function reader(status: ConstructorParameters<typeof CustomStatusReader>[0], quietMs?: number) {
  const changes: CustomStatusChange[] = [];
  const made = new CustomStatusReader(status, 80, 24, (change) => changes.push(change), { checkMs: 20, ...(quietMs ? { quietMs } : {}) }); readers.push(made);
  return { changes, made };
}
/** The person sends a request, and the agent answers after the echo. */
async function turn(made: CustomStatusReader, output: string) { made.input('do it\r'); made.push('do it\r\n'); await sleep(300); made.push(output); await sleep(120); }

describe('custom agent status', () => {
  it('a waiting pattern on the screen is Needs you, with its line as the message; its going away is answered', async () => {
    const { changes, made } = reader({ waiting: ['\\(Y\\)es/\\(N\\)o'] });
    made.push('Working…\r\nEdit main.py? (Y)es/(N)o '); await sleep(120);
    expect(changes).toEqual([{ kind: 'waiting', message: 'Edit main.py? (Y)es/(N)o' }]);
    made.push('\x1b[2J\x1b[HDone editing\r\n'); await sleep(120);
    expect(changes.at(-1)).toEqual({ kind: 'resolved' });
  });
  it('the turn-end pattern on the prompt line ends a turn, but not the start screen before any request', async () => {
    const { changes, made } = reader({ turnEnd: ['^> $'] });
    made.push('Welcome to the agent\r\n> '); await sleep(120); expect(changes).toEqual([]);
    await turn(made, 'Fixed the test.\r\n> '); expect(changes).toEqual([{ kind: 'turn-ended' }]);
    // The prompt still there, with nothing new asked: no second end.
    made.push(''); await sleep(120); expect(changes).toHaveLength(1);
  });
  it('quiet time after output ends a turn; while it waits for the person it does not', async () => {
    const { changes, made } = reader({ quietSeconds: 2, waiting: ['Allow\\?'] }, 200);
    await turn(made, 'thinking…'); await sleep(350); expect(changes).toEqual([{ kind: 'turn-ended' }]);
    await turn(made, 'Allow?'); await sleep(350); expect(changes.slice(1)).toEqual([{ kind: 'waiting', message: 'Allow?' }]);
  });
  it('OSC notifications end a turn, or mean waiting when their text matches a waiting pattern', async () => {
    const { changes, made } = reader({ osc: true, waiting: ['approve'] });
    made.push('\x1b]9;Please approve the edit\x07'); expect(changes).toEqual([{ kind: 'waiting', message: 'Please approve the edit' }]);
    made.input('y\r'); made.push('\x1b]777;notify;Agent;Turn complete\x07'); expect(changes.at(-1)).toEqual({ kind: 'turn-ended' });
    made.input('next\r'); made.push('\x1b]99;i=1;Finished\x1b\\'); expect(changes.at(-1)).toEqual({ kind: 'turn-ended' });
    // A progress bar (OSC 9;4) is not a notification.
    made.input('more\r'); made.push('\x1b]9;4;1;50\x07'); expect(changes).toHaveLength(3);
  });
  it('a question only a notification announced stays Needs you until the person types, though the screen never shows it', async () => {
    const { changes, made } = reader({ osc: true, waiting: ['approve', 'Proceed\\?'] });
    made.push('\x1b]9;Please approve the edit\x07Allow edit? [y/n] '); await sleep(120);
    expect(changes).toEqual([{ kind: 'waiting', message: 'Please approve the edit' }]);
    // More output with the question still open changes nothing; a single key (no Enter) answers it.
    made.push('.'); await sleep(120); expect(changes).toHaveLength(1);
    // What the terminal sends by itself (focus, a mouse report, a cursor position reply) and keys that only move the choice answer nothing.
    for (const sent of ['\x1b[I', '\x1b[O', '\x1b[<0;10;5M', '\x1b[12;40R', '\x1b[B', '\x1bOA', '\t', '\x1b[Z']) { made.input(sent); made.push('.'); await sleep(60); }
    expect(changes).toHaveLength(1);
    made.input('y'); made.push('y\r\nEditing…\r\n'); await sleep(120); expect(changes.at(-1)).toEqual({ kind: 'resolved' });
    // A question on the screen still goes away by itself, as before.
    made.push('Proceed? '); await sleep(120); expect(changes.at(-1)).toEqual({ kind: 'waiting', message: 'Proceed?' });
    made.push('\x1b[2J\x1b[HDone\r\n'); await sleep(120); expect(changes.at(-1)).toEqual({ kind: 'resolved' }); expect(changes).toHaveLength(4);
  });
  it('OSC 7501 program status: done ends a turn, blocked is Needs you until another state, the start screen’s idle is nothing', async () => {
    const { changes, made } = reader({ osc: true });
    const status = (body: string) => made.push(`\x1b]7501;${body}\x1b\\`);
    // As Hermes Agent 0.23.6 sent them in a PTY (2026-12-06): idle at start, then working and done around a turn.
    status('state=idle:app=hermes'); await sleep(60); expect(changes).toEqual([]);
    made.input('do it\r'); status('state=working:app=hermes'); made.push('Writing hello.txt'); status('state=done:app=hermes');
    expect(changes).toEqual([{ kind: 'turn-ended' }]);
    // An approval: its message (base64) is the question, held though the screen shows no waiting pattern.
    made.input('next\r'); status('state=working:app=hermes'); status(`state=blocked:app=hermes:kind=permission:msg=${Buffer.from('rm -rf build').toString('base64')}`);
    made.push('…'); await sleep(80); expect(changes.slice(1)).toEqual([{ kind: 'waiting', message: 'rm -rf build' }]);
    status('state=working:app=hermes'); expect(changes.at(-1)).toEqual({ kind: 'resolved' });
    status('state=blocked:app=hermes:kind=question'); expect(changes.at(-1)).toEqual({ kind: 'waiting', message: 'Waiting for your answer' });
    status('state=done:app=hermes'); expect(changes.slice(-2)).toEqual([{ kind: 'resolved' }, { kind: 'turn-ended' }]);
    // A sequence cut between chunks is still read; working with no turn open opens one.
    made.push('\x1b]7501;state=work'); made.push('ing:app=hermes\x1b\\'); expect(made.turnOpen).toBe(true);
    status('state=error:app=hermes'); expect(changes.at(-1)).toEqual({ kind: 'turn-ended' });
  });
  it('a run started with its first request as arguments has a turn under way without an Enter', async () => {
    const { changes, made } = reader({ turnEnd: ['^> $'] });
    made.begin(); await sleep(300); made.push('Working on it…\r\nDone.\r\n> '); await sleep(120);
    expect(changes).toEqual([{ kind: 'turn-ended' }]);
  });
  it('an Enter counts as an open turn only once the agent printed after it, so an empty Enter leaves none open', async () => {
    const { made } = reader({ turnEnd: ['^> $'] });
    made.input('\r'); made.push('\r\n> '); await sleep(300); expect(made.turnOpen).toBe(false);
    made.input('do it\r'); made.push('do it\r\n'); expect(made.turnOpen).toBe(false);
    await sleep(300); made.push('Working on it…'); expect(made.turnOpen).toBe(true);
    made.begin(); expect(made.turnOpen).toBe(true);
  });
  it('without any signal named it reports nothing', async () => {
    const { changes, made } = reader(undefined);
    await turn(made, 'answer\r\n> '); await sleep(100); expect(changes).toEqual([]);
  });
});
