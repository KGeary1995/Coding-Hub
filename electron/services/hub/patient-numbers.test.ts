import { describe, expect, it } from 'vitest';
import { blankPatientNumbers } from './patient-numbers';

const blank = (text: string) => blankPatientNumbers(text)[0];
// Every number here is made up.
describe('patient numbers in a note', () => {
  it('blanks a number by the word before it, however it is written', () => {
    for (const [text, out] of [['Verified for MRN 123456: OD 43.1', 'Verified for MRN ######: OD 43.1'], ['MRN: #1234', 'MRN: #####'], ['the MRN is 123456.', 'the MRN is ######.'], ['mrn=123456', 'mrn=######'], ['{"mrn": "123456"}', '{"mrn": "######"}'], ['**MRN** `123456`', '**MRN** `######`'],
      ['filing (chart 123456, file type)', 'filing (chart ######, file type)'], ['Chart number 123456', 'Chart number ######'], ['patient_id: 1234567', 'patient_id: #######'], ['patientId 123456', 'patientId ######'], ['medical record no. 123456', 'medical record no. ######']]) expect(blank(text), text).toBe(out);
  });
  it('blanks a number joined to its word, and the same number elsewhere', () => {
    for (const [text, out] of [['MRN123456', 'MRN######'], ['MRN_123456', 'MRN_######'], ['saved chart_123456.pdf', 'saved chart_######.pdf'], ['patient-123456/scan.png', 'patient-######/scan.png'], ['MRN123456, then 123456 again', 'MRN######, then ###### again']]) expect(blank(text), text).toBe(out);
    expect(blankPatientNumbers('Filed MRN', '123456 done')).toEqual(['Filed MRN', '###### done']);
  });
  it('blanks each number of a list, and the same number elsewhere in the note, its title too', () => {
    expect(blank('charts 123456 and 234567 are off; patients 345678, 456789')).toBe('charts ###### and ###### are off; patients ######, ######');
    expect(blankPatientNumbers('Rerun 123456', 'chart 123456 filed. 123456 again, not 1234567 or v1.123456')).toEqual(['Rerun ######', 'chart ###### filed. ###### again, not 1234567 or v1.123456']);
  });
  it('leaves other numbers alone', () => {
    for (const text of ['PID 123456 ended', 'chart 2026', 'the chart shows 12345 rows', 'charts.js 123456', 'commit 1234567', 'PR #312, port 47835', 'chart 12345px wide', 'patients: 20 today', 'uncharted 123456', 'pt 12', 'MRN missing']) expect(blank(text)).toBe(text);
  });
});
