export const INVOICE_PREFIX = 'TNA';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Indian financial year (April–March) of a moment, in IST: 2026-04-01 → "2026-27", 2027-03-31 → "2026-27". */
export function financialYearOf(at: Date): string {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function formatInvoiceNo(financialYear: string, seq: number, prefix = INVOICE_PREFIX): string {
  return `${prefix}/${financialYear}/${String(seq).padStart(4, '0')}`;
}

/** Calendar month key in IST, e.g. "2026-12". */
export function istMonthKey(at: Date): string {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
