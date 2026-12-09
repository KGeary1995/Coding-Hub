/**
 * A number setting's text, read when the field is left or Enter is pressed (never per key: a half-typed 75 is not 7):
 * the number to save, `undefined` for an empty field that may be empty, or what is wrong with it, said beside the field.
 */
export function readNumber(text: string, { min, max, whole = false, optional = false }: { min: number; max?: number; whole?: boolean; optional?: boolean }): { error: string } | { value: number | undefined } {
  if (!text.trim()) return optional ? { value: undefined } : { error: 'Type a number.' };
  const number = Number(text); if (!Number.isFinite(number)) return { error: 'Type a number.' };
  const value = whole ? Math.round(number) : number;
  if (value < min || (max !== undefined && value > max)) return { error: max === undefined ? `Type ${min.toLocaleString('en-US')} or more.` : `Type a number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.` };
  return { value };
}
