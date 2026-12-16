import { Injectable } from '@nestjs/common';
import { istClock } from '../../market/session';
import { Bar, Timeframe } from '../../strategy/strategy.types';
import {
  BrokerAdapter, BrokerAuthError, BrokerCredentials, InstrumentRef, OptionType, priceKey, Underlying,
} from '../broker.types';
import { DhanInstruments } from './dhan-instruments';

const BASE = 'https://api.dhan.co/v2';
const INDEX_ID: Record<Underlying, string> = { NIFTY: '13', BANKNIFTY: '25', SENSEX: '51' };
/** Dhan allows 1 quote request per second and 5 data requests per second for each login. */
const GAP_MS = { quote: 1_050, data: 250 };
const LOOKBACK_DAYS = 10;

type Lane = keyof typeof GAP_MS;

@Injectable()
export class DhanAdapter implements BrokerAdapter {
  readonly id = 'dhan';
  readonly name = 'Dhan';
  private readonly nextSlot = new Map<string, number>();

  constructor(private readonly instruments: DhanInstruments) {}

  /** A live quote proves the token, the client id and the Data API plan in one call. */
  async verify(credentials: BrokerCredentials): Promise<void> {
    const ref = this.indexRef('NIFTY');
    const prices = await this.prices(credentials, [ref]);
    if (!prices.has(priceKey(ref))) {
      throw new BrokerAuthError('Dhan accepted the login but sent no NIFTY price. Check that the Data API plan is active.');
    }
  }

  async renewToken(credentials: BrokerCredentials): Promise<string> {
    const body = await this.request<{ accessToken?: string; token?: string }>(credentials, 'data', '/RenewToken');
    const token = body.accessToken ?? body.token;
    if (!token) throw new Error('Dhan did not return a new token.');
    return token;
  }

  indexRef(underlying: Underlying): InstrumentRef {
    return { segment: 'IDX_I', id: INDEX_ID[underlying] };
  }

  async candles(credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, now: number): Promise<Bar[]> {
    const body = await this.request<Record<'timestamp' | 'open' | 'high' | 'low' | 'close', number[]>>(
      credentials, 'data', '/charts/intraday',
      {
        securityId: INDEX_ID[underlying],
        exchangeSegment: 'IDX_I',
        instrument: 'INDEX',
        interval: String(timeframe),
        oi: 'false',
        fromDate: istClock(now - LOOKBACK_DAYS * 86_400).day,
        toDate: istClock(now).day,
      },
    );
    return (body.timestamp ?? [])
      .map((time, i) => ({ time, open: body.open[i], high: body.high[i], low: body.low[i], close: body.close[i] }))
      .filter((bar) => Object.values(bar).every(Number.isFinite))
      .sort((a, b) => a.time - b.time);
  }

  async prices(credentials: BrokerCredentials, refs: InstrumentRef[]): Promise<Map<string, number>> {
    const bySegment: Record<string, number[]> = {};
    for (const ref of refs) {
      const ids = (bySegment[ref.segment] ??= []);
      if (!ids.includes(Number(ref.id))) ids.push(Number(ref.id));
    }
    const out = new Map<string, number>();
    if (!refs.length) return out;
    const body = await this.request<{ data?: Record<string, Record<string, { last_price?: number }>> }>(
      credentials, 'quote', '/marketfeed/ltp', bySegment,
    );
    for (const [segment, rows] of Object.entries(body.data ?? {})) {
      for (const [id, row] of Object.entries(rows ?? {})) {
        if (Number(row?.last_price) > 0) out.set(priceKey({ segment, id }), Number(row.last_price));
      }
    }
    return out;
  }

  atmOption(underlying: Underlying, spot: number, optionType: OptionType, day: string) {
    return this.instruments.atm(underlying, spot, optionType, day);
  }

  private async request<T>(credentials: BrokerCredentials, lane: Lane, path: string, body?: unknown): Promise<T> {
    await this.waitTurn(`${credentials.clientId}:${lane}`, GAP_MS[lane]);
    const response = await fetch(`${BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/json',
        'access-token': credentials.accessToken,
        'client-id': credentials.clientId,
        dhanClientId: credentials.clientId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok && payload && payload.status !== 'failed') return payload as T;
    const detail = String(payload?.errorMessage ?? payload?.remarks ?? JSON.stringify(payload?.data ?? '')).slice(0, 200);
    const message = `Dhan ${path} failed (HTTP ${response.status}) ${detail}`.trim();
    const code = String(payload?.errorCode ?? '');
    if (response.status === 401 || response.status === 403 || code === 'DH-901' || code === 'DH-902') {
      throw new BrokerAuthError(message);
    }
    throw new Error(message);
  }

  private async waitTurn(key: string, gap: number): Promise<void> {
    const slot = Math.max(Date.now(), this.nextSlot.get(key) ?? 0);
    this.nextSlot.set(key, slot + gap);
    const wait = slot - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
