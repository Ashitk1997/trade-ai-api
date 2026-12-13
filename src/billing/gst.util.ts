/**
 * GST on plan / add-on sales (India). Prices in the catalog are before GST; when GST is on, the
 * customer pays price + GST. Same state as the seller → CGST + SGST (half each); else IGST.
 * GST stays off until the owner turns it on with a GSTIN (an unregistered seller may not collect GST).
 */

/** GST state codes (first two digits of a GSTIN), as used for place of supply. */
export const GST_STATES: ReadonlyArray<{ code: string; name: string }> = [
  { code: '01', name: 'Jammu and Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman and Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
];

/** 15 chars: 2-digit state, 10-char PAN, entity no., 'Z', check char. */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const SAC_PATTERN = /^[0-9]{4,8}$/;

export function isGstStateCode(code: unknown): code is string {
  return typeof code === 'string' && GST_STATES.some((s) => s.code === code);
}

export function gstStateName(code?: string): string {
  return GST_STATES.find((s) => s.code === code)?.name ?? '';
}

export function normalizeGstin(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/** A GSTIN is valid when it matches the format and starts with a known state code. */
export function isValidGstin(value: unknown): boolean {
  const gstin = normalizeGstin(value);
  return GSTIN_PATTERN.test(gstin) && isGstStateCode(gstin.slice(0, 2));
}

export type GstConfig = {
  enabled: boolean;
  gstin: string;
  stateCode: string;
  ratePercent: number;
  sacCode: string;
};

/** Tax breakdown stored on orders, payment requests and invoices. Amounts in ₹, 2 decimals. */
export type GstBreakdown = {
  ratePercent: number;
  taxableInr: number;
  cgstInr: number;
  sgstInr: number;
  igstInr: number;
  totalTaxInr: number;
  totalInr: number;
  intraState: boolean;
  sellerGstin: string;
  sellerStateCode: string;
  placeOfSupply: string;
  buyerGstin?: string;
  sacCode: string;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * GST on top of `taxableInr`. Intra-state splits the tax in two halves (rounded so they add up);
 * inter-state charges it all as IGST.
 */
export function computeGst(
  taxableInr: number,
  config: GstConfig,
  buyer: { stateCode: string; gstin?: string },
): GstBreakdown {
  const taxable = round2(taxableInr);
  const totalTax = round2((taxable * config.ratePercent) / 100);
  const intraState = buyer.stateCode === config.stateCode;
  const cgst = intraState ? round2(totalTax / 2) : 0;
  const sgst = intraState ? round2(totalTax - cgst) : 0;
  const igst = intraState ? 0 : totalTax;
  const buyerGstin = normalizeGstin(buyer.gstin);
  return {
    ratePercent: config.ratePercent,
    taxableInr: taxable,
    cgstInr: cgst,
    sgstInr: sgst,
    igstInr: igst,
    totalTaxInr: totalTax,
    totalInr: round2(taxable + totalTax),
    intraState,
    sellerGstin: config.gstin,
    sellerStateCode: config.stateCode,
    placeOfSupply: buyer.stateCode,
    ...(buyerGstin ? { buyerGstin } : {}),
    sacCode: config.sacCode,
  };
}
