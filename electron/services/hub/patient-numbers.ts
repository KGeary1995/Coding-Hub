/**
 * Patient record numbers in a note, blanked before it is saved: a session summary copies an agent's last message, and
 * every note may go to Google Drive, other computers and later sessions. It knows a number by the word before it ("MRN 123456",
 * "chart #123456", "patients 123456 and 234567", `patient_id: 123456`), and then blanks that number wherever else the
 * note has it. A number with no such word is not found, so this is a net, not a promise.
 */
const BETWEEN = String.raw`[\s"'\`*_:#=()\[\]-]{0,8}(?:is\s+)?#?`;
const MORE = (digits: string) => String.raw`(?:\s*(?:,|&|/|and|or)+\s*#?${digits})*`;
const labelled = (words: string, digits: string) => new RegExp(String.raw`(?<![A-Za-z0-9])(?:${words})(?:[ _-]?(?:numbers?|nos?\.?|ids?))?(?![A-Za-z])${BETWEEN}(${digits}${MORE(digits)})`, 'gi');
// An MRN is always a record; "chart" and "patient" also come before years and counts, so those need five digits.
const LABELS = [labelled('MRNs?|medical record', String.raw`(?<!\d)\d{4,12}(?![\w%])`), labelled('charts?|patients?|pts?', String.raw`(?<!\d)\d{5,12}(?![\w%])`)];

export function patientNumbers(text: string): string[] {
  const found = new Set<string>(); for (const label of LABELS) for (const [, list] of text.matchAll(label)) for (const [number] of list.matchAll(/\d{4,12}/g)) found.add(number);
  return [...found];
}
const blanked = (number: string) => '#'.repeat(number.length);
/**
 * Each text with every number that any of them labels as a patient's written as "#", one for each digit. A labelled number
 * goes as it was found, even joined to its word ("MRN123456", "chart_123456.pdf"); elsewhere only when it stands alone.
 */
export function blankPatientNumbers(...texts: string[]): string[] {
  const numbers = patientNumbers(texts.join('\n\n')); if (!numbers.length) return texts;
  const any = new RegExp(String.raw`(?<![\w.])(?:${numbers.join('|')})(?!\w)`, 'g');
  return texts.map((text) => LABELS.reduce((out, label) => out.replace(label, (match: string, list: string) => match.slice(0, match.length - list.length) + list.replace(/\d{4,12}/g, blanked)), text).replace(any, blanked));
}
