import { describe, expect, it } from 'vitest';
import { formatArgs, jsonFromRows, parseArgs, rowsFromJson, rowsFromSteps, stepsFromRows } from './verification-steps';

describe('verification commands as rows (audit F12)', () => {
  it('splits the words after the program, keeping quoted words whole', () => {
    expect(parseArgs('run test')).toEqual(['run', 'test']);
    expect(parseArgs('  -m pytest "tests/a b.py" \'-k\'  ')).toEqual(['-m', 'pytest', 'tests/a b.py', '-k']);
    expect(parseArgs('run ""')).toEqual(['run', '']);
    expect(parseArgs('   ')).toEqual([]);
  });
  it('writes words back so they read the same', () => {
    for (const args of [['run', 'test'], ['-m', 'pytest', 'tests/a b.py'], ['say', 'it\'s'], ['run', '']]) expect(parseArgs(formatArgs(args))).toEqual(args);
  });
  it('writes back words with both quote kinds, backslashes, dollars and line breaks, on one line', () => {
    for (const args of [['say "it\'s"'], ['C:\\new folder\\'], ['a\nb', 'c\r\nd'], ["$'x'", '$HOME'], ['\\', "'", '"', ''], ['\'"\n\\']]) { const text = formatArgs(args); expect(text).not.toMatch(/[\r\n]/); expect(parseArgs(text)).toEqual(args); }
    // Typed text reads as before: plain quotes are literal, so a Windows path keeps its backslashes.
    expect(parseArgs('"C:\\new\\dir" \'a\\nb\'')).toEqual(['C:\\new\\dir', 'a\\nb']); expect(parseArgs("$'a\\nb\\'c'")).toEqual(["a\nb'c"]);
  });
  it('round-trips any list of words (property: 3000 seeded random lists)', () => {
    let seed = 20261213; const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    const pool = ['a', 'Z', '0', '-', '=', ' ', '  ', '\t', '"', "'", '\\', '\n', '\r', '$', 'n', 'r', 'é', '😀', '\u00a0', '\u2028', '/', '*'];
    for (let run = 0; run < 3000; run++) {
      const args = Array.from({ length: Math.floor(random() * 5) }, () => Array.from({ length: Math.floor(random() * 7) }, () => pool[Math.floor(random() * pool.length)]).join(''));
      const text = formatArgs(args); expect(text).not.toMatch(/[\r\n]/); expect(parseArgs(text), JSON.stringify(args)).toEqual(args);
    }
  });
  it('shows rows that cannot be saved yet as JSON with their words split as typed, not at the letter s (audit C1)', () => {
    const rows = [{ label: '', tool: 'npm' as const, args: 'run "my tests" --silent' }];
    expect(JSON.parse(jsonFromRows(rows))).toEqual([{ label: '', tool: 'npm', args: ['run', 'my tests', '--silent'] }]);
    expect(JSON.parse(jsonFromRows([{ label: 'Tests', tool: 'npm', args: 'run test' }]))).toEqual([{ label: 'Tests', tool: 'npm', args: ['run', 'test'] }]);
  });
  it('turns rows into the steps the host takes, and says what to put right', () => {
    expect(stepsFromRows([{ label: ' Tests ', tool: 'npm', args: 'run test' }])).toEqual({ steps: [{ label: 'Tests', tool: 'npm', args: ['run', 'test'] }] });
    expect(stepsFromRows([{ label: 'Tests', tool: 'npm', args: 'run test' }, { label: '', tool: 'npm', args: 'run build' }])).toEqual({ error: 'Command 2 needs a label, such as Tests.' });
    expect(stepsFromRows([{ label: 'Build', tool: 'cargo', args: ' ' }])).toEqual({ error: 'Command 1 needs what to run after cargo, such as run test.' });
    expect(stepsFromRows([])).toEqual({ error: 'Add at least one command.' });
    expect('error' in stepsFromRows(Array.from({ length: 9 }, () => ({ label: 'a', tool: 'npm' as const, args: 'x' })))).toBe(true);
  });
  it('keeps JSON as the advanced way in, and reads it back into rows', () => {
    const steps = [{ label: 'Tests', tool: 'npm' as const, args: ['run', 'test'] }];
    expect(rowsFromJson(JSON.stringify(steps))).toEqual({ rows: rowsFromSteps(steps) });
    expect(rowsFromJson('[{')).toEqual({ error: 'The commands are not valid JSON.' });
    expect(rowsFromJson('{}')).toEqual({ error: 'The commands must be a JSON list.' });
    expect(rowsFromJson('[{"label":"x","tool":"bash","args":["-c"]}]')).toEqual({ error: 'Command 1: choose one of npm, pnpm, yarn, python, cargo, go, dotnet.' });
  });
});
