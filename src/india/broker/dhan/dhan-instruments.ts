import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { Injectable } from '@nestjs/common';
import { OptionContract, OptionType, Underlying, UNDERLYINGS } from '../broker.types';
import { DailyContracts, pickAtm } from '../daily-contracts';

const MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master-detailed.csv';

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

export { pickAtm };

async function fetchDhanContracts(): Promise<OptionContract[]> {
  const response = await fetch(MASTER_URL, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const lines = createInterface({ input: Readable.fromWeb(response.body as never), crlfDelay: Infinity });
  return parseOptionContracts(lines);
}

/** Today's contracts from Dhan's file. */
@Injectable()
export class DhanInstruments extends DailyContracts {
  constructor() {
    super('Dhan', fetchDhanContracts);
  }
}
