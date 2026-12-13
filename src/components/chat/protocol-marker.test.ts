import { describe, expect, it } from 'vitest';
import { protocolMarker } from './protocol-marker';

describe('a Round Table step word, as the person sees it', () => {
  it('takes each closing step word off the last line and names its chip', () => {
    expect(protocolMarker('1. Add the footer.\n2. Check it.\nPLAN READY')).toEqual({ text: '1. Add the footer.\n2. Check it.', marker: 'Plan ready' });
    expect(protocolMarker('NO CHALLENGES')).toEqual({ text: '', marker: 'No challenges' });
    expect(protocolMarker('Looked at it all.\n\nNO FINDINGS.')).toEqual({ text: 'Looked at it all.', marker: 'No findings' });
    expect(protocolMarker('Good work.\nAPPROVED\n')).toEqual({ text: 'Good work.', marker: 'Approved' });
    expect(protocolMarker('AGREE')).toEqual({ text: '', marker: 'Agree' });
  });
  it('reads the last line as the host does: emphasis and quote marks around the words do not count', () => {
    expect(protocolMarker('Plan.\n**PLAN READY**').marker).toBe('Plan ready');
    expect(protocolMarker('> `APPROVED`').marker).toBe('Approved');
  });
  it('leaves a reply alone when its last line is not only a step word', () => {
    for (const text of ['AGREE. The empty-name branch is right.', 'CHANGES NEEDED: add a test', 'I approved it yesterday', 'PLAN READY\nmore text']) expect(protocolMarker(text)).toEqual({ text, marker: null });
  });
  it('says Agree only when the whole reply is AGREE, as the host counts agreement', () => {
    expect(protocolMarker('  **AGREE**!  ').marker).toBe('Agree');
    for (const text of ['Fine by me.\nAGREE', 'The plan holds.\n\nAGREE.']) expect(protocolMarker(text)).toEqual({ text, marker: null });
  });
  it('takes only an exact capitals protocol line, not the agent’s own words in a list or a sentence’s case', () => {
    for (const text of ['Checked the tests.\n- Approved', 'Looks good.\nApproved', 'Steps done.\nPlan ready.', 'agree', 'Looked.\n- APPROVED']) expect(protocolMarker(text)).toEqual({ text, marker: null });
  });
});
