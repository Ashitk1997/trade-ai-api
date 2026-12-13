import { computeGst, isValidGstin, type GstConfig } from './gst.util';

const config: GstConfig = { enabled: true, gstin: '27ABCDE1234F1Z5', stateCode: '27', ratePercent: 18, sacCode: '998314' };

describe('computeGst', () => {
  it('splits CGST + SGST for a buyer in the seller state', () => {
    const tax = computeGst(8400, config, { stateCode: '27' });
    expect(tax).toMatchObject({ intraState: true, cgstInr: 756, sgstInr: 756, igstInr: 0, totalTaxInr: 1512, totalInr: 9912 });
  });

  it('charges IGST for a buyer in another state', () => {
    const tax = computeGst(8400, config, { stateCode: '29' });
    expect(tax).toMatchObject({ intraState: false, cgstInr: 0, sgstInr: 0, igstInr: 1512, totalInr: 9912, placeOfSupply: '29' });
  });

  it('keeps CGST + SGST adding up to the total when the tax has odd paise', () => {
    const tax = computeGst(4201, config, { stateCode: '27' });
    expect(tax.totalTaxInr).toBe(756.18);
    expect(Math.round((tax.cgstInr + tax.sgstInr) * 100)).toBe(75618);
  });

  it('records the buyer GSTIN in upper case', () => {
    expect(computeGst(100, config, { stateCode: '27', gstin: '27abcde1234f1z5' }).buyerGstin).toBe('27ABCDE1234F1Z5');
  });
});

describe('isValidGstin', () => {
  it('accepts a well-formed GSTIN and rejects others', () => {
    expect(isValidGstin('27ABCDE1234F1Z5')).toBe(true);
    expect(isValidGstin('99ABCDE1234F1Z5')).toBe(false);
    expect(isValidGstin('27ABCDE1234F1X5')).toBe(false);
    expect(isValidGstin('')).toBe(false);
  });
});
