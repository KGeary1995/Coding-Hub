import type { VerificationStep, VerificationTool } from '../../shared/workbench';

/** The programs a verification command may start (the host's list in electron/services/workbench/verification.ts). */
export const VERIFICATION_TOOLS: readonly VerificationTool[] = ['npm', 'pnpm', 'yarn', 'python', 'cargo', 'go', 'dotnet'];
/** The most commands one profile holds (the host's limit). */
export const MAX_VERIFICATION_STEPS = 8;
/** One command as the editor shows it: its words as typed, not a JSON list (audit F12). */
export interface StepRow { label: string; tool: VerificationTool; args: string }

/** The words after the program, as typed: split at spaces, with "double" or 'single' quotes keeping a word with spaces whole. */
export function parseArgs(text: string): string[] {
  const words: string[] = []; let word = ''; let quote: string | null = null; let started = false;
  for (const char of text) {
    if (quote) { if (char === quote) quote = null; else word += char; continue; }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (/\s/.test(char)) { if (started) words.push(word); word = ''; started = false; continue; }
    word += char; started = true;
  }
  if (started) words.push(word);
  return words;
}
/** The words written back for the field: a word with a space, a quote or nothing in it is quoted. */
export const formatArgs = (args: readonly string[]) => args.map((arg) => !arg || /[\s"']/.test(arg) ? (arg.includes('"') ? `'${arg}'` : `"${arg}"`) : arg).join(' ');

export const rowsFromSteps = (steps: readonly VerificationStep[]): StepRow[] => steps.map((step) => ({ label: step.label, tool: step.tool, args: formatArgs(step.args) }));
/** The commands to save, or the first thing to put right, said as the editor names it ("Command 2 needs a label"). */
export function stepsFromRows(rows: readonly StepRow[]): { steps: VerificationStep[] } | { error: string } {
  if (!rows.length) return { error: 'Add at least one command.' };
  if (rows.length > MAX_VERIFICATION_STEPS) return { error: `A profile holds at most ${MAX_VERIFICATION_STEPS} commands.` };
  const steps: VerificationStep[] = [];
  for (const [index, row] of rows.entries()) {
    const name = `Command ${index + 1}`; const args = parseArgs(row.args);
    if (!row.label.trim()) return { error: `${name} needs a label, such as Tests.` };
    if (!VERIFICATION_TOOLS.includes(row.tool)) return { error: `${name}: choose one of ${VERIFICATION_TOOLS.join(', ')}.` };
    if (!args.length) return { error: `${name} needs what to run after ${row.tool}, such as run test.` };
    steps.push({ label: row.label.trim(), tool: row.tool, args });
  }
  return { steps };
}
/** The advanced field's JSON read back into rows, or why it cannot be. */
export function rowsFromJson(text: string): { rows: StepRow[] } | { error: string } {
  let value: unknown; try { value = JSON.parse(text); } catch { return { error: 'The commands are not valid JSON.' }; }
  if (!Array.isArray(value)) return { error: 'The commands must be a JSON list.' };
  const rows: StepRow[] = [];
  for (const [index, item] of value.entries()) {
    const step = item as Partial<VerificationStep> | null;
    if (!step || typeof step.label !== 'string' || typeof step.tool !== 'string' || !Array.isArray(step.args) || !step.args.every((arg) => typeof arg === 'string')) return { error: `Command ${index + 1} needs a label, a tool and an args list of words.` };
    if (!VERIFICATION_TOOLS.includes(step.tool as VerificationTool)) return { error: `Command ${index + 1}: choose one of ${VERIFICATION_TOOLS.join(', ')}.` };
    rows.push({ label: step.label, tool: step.tool as VerificationTool, args: formatArgs(step.args) });
  }
  return { rows };
}
