import { describe, expect, it } from 'vitest';
import { formatArgs, parseArgs, rowsFromJson, rowsFromSteps, stepsFromRows } from './verification-steps';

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
