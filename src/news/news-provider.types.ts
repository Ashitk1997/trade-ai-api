export type NewsImportance = 'HIGH' | 'MEDIUM' | 'LOW';

export type EconomicEventStatus = 'UPCOMING' | 'RELEASED' | 'REVISED';

export type ProviderCalendarRow = {
  eventId: string;
  event: string;
  country: string;
  currency: string;
  dateUtc: Date;
  importance: NewsImportance;
  actual: number | string | null;
  forecast: number | string | null;
  previous: number | string | null;
  revisedPrevious: number | string | null;
  status: EconomicEventStatus;
  source: string;
};

export interface NewsCalendarProvider {
  readonly id: string;
  fetchRange(from: Date, to: Date): Promise<ProviderCalendarRow[]>;
}