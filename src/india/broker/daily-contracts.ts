import { Logger } from '@nestjs/common';
import { istClock } from '../market/session';
import { OptionContract, OptionType, Underlying } from './broker.types';

const RETRY_MS = 60_000;

export function pickAtm(
  contracts: OptionContract[],
  underlying: Underlying,
  spot: number,
  optionType: OptionType,
  day: string,
): OptionContract | null {
  const live = contracts.filter((c) => c.underlying === underlying && c.optionType === optionType && c.expiry >= day);
  if (!live.length) return null;
  const expiry = live.reduce((min, c) => (c.expiry < min ? c.expiry : min), live[0].expiry);
  return live
    .filter((c) => c.expiry === expiry)
    .reduce((best, c) => (Math.abs(c.strike - spot) < Math.abs(best.strike - spot) ? c : best));
}

/**
 * A broker's index option contracts, kept in memory and loaded once a day from its instrument file.
 * Lot sizes, strikes and expiries always come from this file. If the daily refresh fails, yesterday's list stays in use.
 */
export class DailyContracts {
  private readonly logger: Logger;
  private contracts: OptionContract[] = [];
  private byId = new Map<string, OptionContract>();
  private loadedDay = '';
  private failedAt = 0;
  private loading?: Promise<void>;

  constructor(private readonly brokerName: string, private readonly fetchContracts: () => Promise<OptionContract[]>) {
    this.logger = new Logger(`${brokerName}Instruments`);
  }

  async atm(underlying: Underlying, spot: number, optionType: OptionType, day: string): Promise<OptionContract> {
    await this.ensure(day);
    const found = pickAtm(this.contracts, underlying, spot, optionType, day);
    if (!found) throw new Error(`No ${underlying} ${optionType} contract found for ${day}.`);
    return found;
  }

  /** The contract with this exchange id (and segment), from today's list. */
  async find(segment: string, id: string): Promise<OptionContract> {
    await this.ensure();
    const found = this.byId.get(`${segment}:${id}`);
    if (!found) throw new Error(`Option ${id} is not in today's ${this.brokerName} instrument list.`);
    return found;
  }

  async ensure(day = istClock(Date.now() / 1000).day): Promise<void> {
    if (this.loadedDay === day) return;
    if (this.contracts.length && Date.now() - this.failedAt < RETRY_MS) return;
    this.loading ??= this.load(day).finally(() => { this.loading = undefined; });
    await this.loading;
  }

  private async load(day: string): Promise<void> {
    try {
      const contracts = await this.fetchContracts();
      if (!contracts.length) throw new Error('file has no index options');
      this.contracts = contracts;
      this.byId = new Map(contracts.map((c) => [`${c.segment}:${c.id}`, c]));
      this.loadedDay = day;
      this.logger.log(`Loaded ${contracts.length} index option contracts for ${day}.`);
    } catch (error) {
      this.failedAt = Date.now();
      this.logger.error(`${this.brokerName} instrument file failed: ${String(error)}`);
      if (!this.contracts.length) throw new Error(`${this.brokerName} instrument list is not available right now.`);
    }
  }
}
