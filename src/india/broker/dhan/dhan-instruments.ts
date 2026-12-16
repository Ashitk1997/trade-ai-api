import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { Injectable, Logger } from '@nestjs/common';
import { istClock } from '../../market/session';
import { OptionContract, OptionType, Underlying, UNDERLYINGS } from '../broker.types';

const MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master-detailed.csv';
const RETRY_MS = 60_000;

/** Reads index option contracts from Dhan's instrument file (one row per instrument, ~40 MB). */
export async function parseOptionContracts(lines: AsyncIterable<string> | Iterable<string>): Promise<OptionContract[]> {
  let column: Record<string, number> | undefined;
  const out: OptionContract[] = [];
  for await (const line of lines) {
    if (!column) {
      column = Object.fromEntries(line.split(',').map((name, index) => [name.trim(), index]));
      for (const name of ['EXCH_ID', 'SECURITY_ID', 'INSTRUMENT', 'UNDERLYING_SYMBOL', 'DISPLAY_NAME', 'LOT_SIZE',
        'SM_EXPIRY_DATE', 'STRIKE_PRICE', 'OPTION_TYPE']) {
        if (column[name] === undefined) throw new Error(`Dhan instrument file has no ${name} column.`);
      }
      continue;
    }
    if (!line.includes('OPTIDX')) continue;
    const cell = line.split(',');
    const get = (name: string) => (cell[column![name]] ?? '').trim();
    const underlying = get('UNDERLYING_SYMBOL') as Underlying;
    const optionType = get('OPTION_TYPE') as OptionType;
    if (get('INSTRUMENT') !== 'OPTIDX' || !UNDERLYINGS.includes(underlying)) continue;
    if (optionType !== 'CE' && optionType !== 'PE') continue;
    const strike = Number(get('STRIKE_PRICE'));
    const lotSize = Number(get('LOT_SIZE'));
    const expiry = get('SM_EXPIRY_DATE').slice(0, 10);
    if (!(strike > 0) || !(lotSize > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) continue;
    out.push({
      segment: get('EXCH_ID') === 'BSE' ? 'BSE_FNO' : 'NSE_FNO',
      id: get('SECURITY_ID'),
      underlying,
      symbol: get('DISPLAY_NAME'),
      optionType,
      strike,
      expiry,
      lotSize,
    });
  }
  return out;
}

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

/** Keeps today's contracts in memory. Lot sizes, strikes and expiries always come from this file. */
@Injectable()
export class DhanInstruments {
  private readonly logger = new Logger(DhanInstruments.name);
  private contracts: OptionContract[] = [];
  private loadedDay = '';
  private failedAt = 0;
  private loading?: Promise<void>;

  async atm(underlying: Underlying, spot: number, optionType: OptionType, day: string): Promise<OptionContract> {
    await this.ensure(day);
    const found = pickAtm(this.contracts, underlying, spot, optionType, day);
    if (!found) throw new Error(`No ${underlying} ${optionType} contract found for ${day}.`);
    return found;
  }

  /** Loads once per day. If the daily refresh fails, yesterday's list stays in use. */
  async ensure(day = istClock(Date.now() / 1000).day): Promise<void> {
    if (this.loadedDay === day) return;
    if (this.contracts.length && Date.now() - this.failedAt < RETRY_MS) return;
    this.loading ??= this.load(day).finally(() => { this.loading = undefined; });
    await this.loading;
  }

  private async load(day: string): Promise<void> {
    try {
      const response = await fetch(MASTER_URL, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const lines = createInterface({ input: Readable.fromWeb(response.body as never), crlfDelay: Infinity });
      const contracts = await parseOptionContracts(lines);
      if (!contracts.length) throw new Error('file has no index options');
      this.contracts = contracts;
      this.loadedDay = day;
      this.logger.log(`Loaded ${contracts.length} index option contracts for ${day}.`);
    } catch (error) {
      this.failedAt = Date.now();
      this.logger.error(`Dhan instrument file failed: ${String(error)}`);
      if (!this.contracts.length) throw new Error('Dhan instrument list is not available right now.');
    }
  }
}
