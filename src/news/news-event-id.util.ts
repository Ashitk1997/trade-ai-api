import { createHash } from 'node:crypto';

/** Stable ID for upsert — provider-agnostic. */
export function buildEconomicEventId(parts: {
  source: string;
  country: string;
  event: string;
  dateUtcIso: string;
}): string {
  const raw = `${parts.source}|${parts.country}|${parts.event}|${parts.dateUtcIso}`;
  return createHash('sha256').update(raw).digest('hex').slice(0, 32);
}