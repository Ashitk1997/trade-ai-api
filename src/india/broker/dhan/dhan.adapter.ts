import { Injectable } from '@nestjs/common';
import { UpstoxIndex } from '../../backtest/upstox-index';
import { istClock } from '../../market/session';
import { Bar, Timeframe } from '../../strategy/strategy.types';
import {
  BrokerAdapter, BrokerAuthError, BrokerCredentials, BrokerLoginMode, BrokerSettingField, LoginReturn, InstrumentRef, LOOKBACK_DAYS, OptionBar, OptionType,
  OrderRejectedError, OrderRequest, OrderState, OrderStatus, priceKey, Underlying,
} from '../broker.types';
import { BrokerSettingsService } from '../broker-settings';
import { DhanInstruments } from './dhan-instruments';

const BASE = 'https://api.dhan.co/v2';
const AUTH = 'https://auth.dhan.co';
/** What to do about Dhan's login error codes. */
const HINTS: Record<string, string> = {
  806: 'The Dhan Data API plan is not active. Turn it on in Dhan Web: Profile, Trading & Data APIs.',
  807: 'The access token has expired. Create a new one in Dhan Web.',
  808: 'Client ID and access token do not match. Use the 24-hour access token from web.dhan.co (Profile, Trading & Data APIs). An API key or a Dhan Cloud sandbox token does not work here.',
  809: 'The access token is not valid. Create a new one in Dhan Web and copy all of it.',
  810: 'The client ID is not valid. It is shown in Dhan Web under Profile.',
};
const INDEX_ID: Record<Underlying, string> = { NIFTY: '13', BANKNIFTY: '25', SENSEX: '51' };
/** Dhan's option ids are the exchange's own, and so are Upstox's. Only the names of the segments differ. */
const UPSTOX_SEGMENT: Record<string, string> = { NSE_FNO: 'NSE_FO', BSE_FNO: 'BSE_FO' };
/**
 * Dhan allows 1 quote request and 5 data requests per second for each login. A backtest is another process on
 * the same login, so live data gets 4 of the 5 and 'history' gets 1.
 */
const GAP_MS = { quote: 1_050, data: 250, history: 1_000, order: 120 };
const TIMEOUT_MS = { quote: 10_000, data: 10_000, history: 30_000, order: 10_000 };
/** Dhan's order states in our words. Anything not listed is still working at the exchange. */
const ORDER_STATUS: Record<string, OrderStatus> = {
  TRADED: 'FILLED', PART_TRADED: 'PARTIAL', CANCELLED: 'CANCELLED', EXPIRED: 'CANCELLED', CLOSED: 'CANCELLED', REJECTED: 'REJECTED',
};
/** Dhan's answers to a bad order (input or order error): the order was not placed. */
const ORDER_REFUSED = new Set(['DH-905', 'DH-906']);

const IP_HINT = 'Add the static IP address of this server in Dhan Web (Profile, Trading & Data APIs), then create a new access token.';

type Lane = keyof typeof GAP_MS;

class NoDataError extends Error {}
class NotFoundError extends Error {}
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Dhan sells its live and old prices as a separate plan (Data API). With UPSTOX_ANALYTICS_TOKEN set, live prices and
 * candles come from Upstox instead and a free Dhan account is enough. Without it the customer needs that plan.
 */
@Injectable()
export class DhanAdapter implements BrokerAdapter {
  readonly id = 'dhan';
  readonly name = 'Dhan';
  readonly enabledByDefault = true;
  readonly settingsFields: BrokerSettingField[] = [
    { key: 'apiKey', label: 'API key', secret: false, optional: true, hint: 'Personal key: logs in only the Dhan account that created it.' },
    { key: 'apiSecret', label: 'API secret', secret: true, optional: true },
    { key: 'partnerId', label: 'Partner ID', secret: false, optional: true, hint: 'Partner keys log in every customer. Used instead of the personal key.' },
    { key: 'partnerSecret', label: 'Partner secret', secret: true, optional: true },
  ];
  readonly setupSteps = [
    'Personal key: web.dhan.co, Profile, Trading & Data APIs, create an API key. Partner keys: ask Dhan for a partner account.',
    'Redirect URL to enter at Dhan: <web address>/india-auto-trade',
    'Without keys customers paste a 24-hour access token instead.',
    'Live orders: the customer adds the server\'s static IP in Dhan (Profile, Trading & Data APIs).',
  ];
  private readonly nextSlot = new Map<string, number>();

  constructor(
    private readonly instruments: DhanInstruments,
    private readonly upstox: UpstoxIndex,
    private readonly settings: BrokerSettingsService,
  ) {}

  get tokenSteps(): string[] {
    return [
      `Log in at web.dhan.co and open Profile, then Trading & Data APIs.${this.needsLogin() ? ' The paid Data API plan must be active.' : ' The paid Data API plan is not needed.'}`,
      'Create an access token and copy it. It is valid for 24 hours.',
      'Enter your Dhan client ID (digits only, shown in your Dhan profile) and paste the token here.',
      'Do not create another token later the same day: Dhan then ends this one.',
    ];
  }

  needsLogin(): boolean {
    return !this.upstox.configured();
  }

  /** Partner keys log in any Dhan customer. A personal API key logs in only the account that created it. */
  private loginApp() {
    // Keys from the owner console; DHAN_* in .env still work when none are saved there.
    const read = (key: string, env: string) => this.settings.key(this.id, key, env);
    const partner = { partner_id: read('partnerId', 'DHAN_PARTNER_ID'), partner_secret: read('partnerSecret', 'DHAN_PARTNER_SECRET') };
    if (partner.partner_id && partner.partner_secret) return { mode: 'direct' as const, headers: partner };
    const personal = { app_id: read('apiKey', 'DHAN_API_KEY'), app_secret: read('apiSecret', 'DHAN_API_SECRET') };
    if (personal.app_id && personal.app_secret) return { mode: 'client' as const, headers: personal };
    return null;
  }

  loginMode(): BrokerLoginMode | null {
    return this.loginApp()?.mode ?? null;
  }

  async startLogin(clientId: string): Promise<string> {
    const direct = this.loginMode() === 'direct';
    const body = await this.auth<{ consentId?: string; consentAppId?: string }>(
      direct ? '/partner/generate-consent' : `/app/generate-consent?client_id=${encodeURIComponent(clientId)}`,
    );
    const id = direct ? body.consentId : body.consentAppId;
    if (!id) throw new Error('Dhan did not start the login. Try again.');
    return direct
      ? `${AUTH}/consent-login?consentId=${encodeURIComponent(id)}`
      : `${AUTH}/login/consentApp-login?consentAppId=${encodeURIComponent(id)}`;
  }

  async finishLogin({ tokenId }: LoginReturn): Promise<BrokerCredentials> {
    if (!tokenId) throw new Error('Dhan did not send the login back. Log in again.');
    const path = this.loginMode() === 'direct' ? '/partner/consume-consent' : '/app/consumeApp-consent';
    const body = await this.auth<{ dhanClientId?: string; accessToken?: string }>(
      `${path}?tokenId=${encodeURIComponent(tokenId)}`,
    );
    if (!body.dhanClientId || !body.accessToken) throw new Error('Dhan did not return an access token. Log in again.');
    return { clientId: String(body.dhanClientId), accessToken: body.accessToken };
  }

  private async auth<T>(path: string): Promise<T> {
    const app = this.loginApp();
    if (!app) throw new Error('Login with Dhan is not set up on this server.');
    const response = await fetch(`${AUTH}${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', ...app.headers },
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok && payload && payload.status !== 'error' && payload.status !== 'failed') return payload as T;
    const detail = String(payload?.errorMessage ?? payload?.remarks ?? payload?.message ?? '').slice(0, 200);
    throw new Error(`Dhan login failed (HTTP ${response.status}) ${detail}`.trim());
  }

  async verify(credentials: BrokerCredentials): Promise<{ optionHistory: boolean }> {
    if (!/^\d+$/.test(credentials.clientId)) {
      throw new BrokerAuthError('The Dhan client ID has only digits. It is shown in Dhan Web under Profile. It is not an email or a mobile number.');
    }
    if (this.needsLogin()) {
      // A live quote proves the token, the client id and the Data API plan in one call.
      if (!(await this.sendsPrices(credentials))) {
        throw new BrokerAuthError('Dhan accepted the login but sent no NIFTY price. Check that the Data API plan is active.');
      }
      return { optionHistory: true };
    }
    const { dhanClientId } = await this.request<{ dhanClientId?: string }>(credentials, 'data', '/profile');
    if (dhanClientId && String(dhanClientId) !== credentials.clientId) throw new BrokerAuthError(`${HINTS[808]} (Dhan error 808)`);
    return { optionHistory: await this.sendsPrices(credentials).catch(() => false) };
  }

  private async sendsPrices(credentials: BrokerCredentials): Promise<boolean> {
    const ref = this.indexRef('NIFTY');
    return (await this.dhanPrices(credentials, [ref])).has(priceKey(ref));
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

  candles(
    credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, now: number, days = LOOKBACK_DAYS,
  ): Promise<Bar[]> {
    if (!this.needsLogin()) return this.upstox.liveCandles(underlying, timeframe, now, days);
    return this.indexBars(
      credentials, 'data', underlying, timeframe, istClock(now - days * 86_400).day, istClock(now).day,
    );
  }

  async indexHistory(credentials: BrokerCredentials, underlying: Underlying, timeframe: Timeframe, from: string, to: string) {
    // Asks one day more, because Dhan may leave out the end date, then drops what was not asked for.
    const bars = await this.emptyWhenNoData(
      this.indexBars(credentials, 'history', underlying, timeframe, from, nextDay(to)),
    );
    return bars.filter((bar) => istClock(bar.time).day >= from && istClock(bar.time).day <= to);
  }

  async optionHistory(
    credentials: BrokerCredentials, underlying: Underlying, optionType: OptionType, offset: number, day: string,
  ): Promise<OptionBar[]> {
    type Columns = Record<'timestamp' | 'open' | 'high' | 'low' | 'close' | 'strike', number[]>;
    // BANKNIFTY has had only monthly contracts since its last weekly expiry on 2024-11-13.
    const monthly = underlying === 'BANKNIFTY' && day > '2024-11-13';
    const request = this.request<{ data?: { ce?: Columns | null; pe?: Columns | null } }>(
      credentials, 'history', '/charts/rollingoption',
      {
        exchangeSegment: underlying === 'SENSEX' ? 'BSE_FNO' : 'NSE_FNO',
        interval: '1',
        securityId: INDEX_ID[underlying],
        instrument: 'OPTIDX',
        expiryFlag: monthly ? 'MONTH' : 'WEEK',
        expiryCode: '1',
        strike: offset === 0 ? 'ATM' : `ATM${offset > 0 ? '+' : ''}${offset}`,
        drvOptionType: optionType === 'CE' ? 'CALL' : 'PUT',
        requiredData: ['open', 'high', 'low', 'close', 'strike'],
        fromDate: day,
        toDate: nextDay(day),
      },
    );
    return this.emptyWhenNoData(request.then(({ data }) => {
      const row = optionType === 'CE' ? data?.ce : data?.pe;
      if (!row) return [];
      return (row.timestamp ?? [])
        .map((time, i) => ({
          time, open: row.open[i], high: row.high[i], low: row.low[i], close: row.close[i], strike: row.strike[i],
        }))
        .filter((bar) => Object.values(bar).every((value) => value > 0) && istClock(bar.time).day === day);
    }));
  }

  private async emptyWhenNoData<T>(work: Promise<T[]>): Promise<T[]> {
    try {
      return await work;
    } catch (error) {
      if (error instanceof NoDataError) return [];
      throw error;
    }
  }

  private async indexBars(
    credentials: BrokerCredentials, lane: Lane, underlying: Underlying, timeframe: Timeframe, fromDate: string, toDate: string,
  ): Promise<Bar[]> {
    const body = await this.request<Record<'timestamp' | 'open' | 'high' | 'low' | 'close', number[]>>(
      credentials, lane, '/charts/intraday',
      {
        securityId: INDEX_ID[underlying],
        exchangeSegment: 'IDX_I',
        instrument: 'INDEX',
        interval: String(timeframe),
        oi: 'false',
        fromDate,
        toDate,
      },
    );
    return (body.timestamp ?? [])
      .map((time, i) => ({ time, open: body.open[i], high: body.high[i], low: body.low[i], close: body.close[i] }))
      .filter((bar) => Object.values(bar).every(Number.isFinite))
      .sort((a, b) => a.time - b.time);
  }

  async prices(credentials: BrokerCredentials, refs: InstrumentRef[]): Promise<Map<string, number>> {
    if (this.needsLogin()) return this.dhanPrices(credentials, refs);
    if (!refs.length) return new Map();
    const keys = new Map(refs.map((ref) => [priceKey(ref), this.upstoxKey(ref)]));
    const prices = await this.upstox.prices([...new Set(keys.values())]);
    return new Map([...keys].flatMap(([key, upstoxKey]) => {
      const price = prices.get(upstoxKey);
      return price === undefined ? [] : [[key, price] as const];
    }));
  }

  private upstoxKey({ segment, id }: InstrumentRef): string {
    const index = (Object.keys(INDEX_ID) as Underlying[]).find((one) => segment === 'IDX_I' && INDEX_ID[one] === id);
    return index ? this.upstox.indexKey(index) : `${UPSTOX_SEGMENT[segment]}|${id}`;
  }

  private async dhanPrices(credentials: BrokerCredentials, refs: InstrumentRef[]): Promise<Map<string, number>> {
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

  /**
   * Live: intraday order on the option. Orders go out only from the server's static IP, which the customer must add in
   * Dhan (Profile, Trading & Data APIs); Dhan refuses them from anywhere else.
   */
  async placeOrder(credentials: BrokerCredentials, order: OrderRequest): Promise<string> {
    const body = await this.request<{ orderId?: string | number }>(credentials, 'order', '/orders', {
      dhanClientId: credentials.clientId,
      correlationId: order.tag,
      transactionType: order.side,
      exchangeSegment: order.ref.segment,
      productType: 'INTRADAY',
      orderType: order.type === 'LIMIT' ? 'LIMIT' : 'STOP_LOSS',
      validity: 'DAY',
      securityId: order.ref.id,
      quantity: order.quantity,
      disclosedQuantity: 0,
      price: order.price,
      triggerPrice: order.trigger ?? 0,
      afterMarketOrder: false,
    });
    if (body.orderId === undefined || body.orderId === null || body.orderId === '') {
      throw new Error('Dhan did not return an order id.');
    }
    return String(body.orderId);
  }

  async orderState(credentials: BrokerCredentials, find: { orderId?: string; tag: string }): Promise<OrderState | null> {
    const path = find.orderId ? `/orders/${encodeURIComponent(find.orderId)}` : `/orders/external/${encodeURIComponent(find.tag)}`;
    let body: unknown;
    try {
      body = await this.request<unknown>(credentials, 'order', path);
    } catch (error) {
      // Dhan may answer an unknown order with an input error instead of 404.
      if (error instanceof NotFoundError || error instanceof OrderRejectedError) return null;
      throw error;
    }
    const row = (Array.isArray(body) ? body[0] : body) as Record<string, unknown> | undefined;
    if (!row || row.orderId === undefined) return null;
    const num = (...keys: string[]) => {
      for (const key of keys) if (row[key] !== undefined && row[key] !== null && Number.isFinite(Number(row[key]))) return Number(row[key]);
      return undefined;
    };
    // The field names differ between Dhan's documents, so the known spellings are all read.
    const quantity = num('quantity', 'Quantity') ?? 0;
    const remaining = num('remainingQuantity', 'RemainingQuantity');
    const filled = num('filledQty', 'tradedQty', 'TradedQty', 'filledQuantity')
      ?? (remaining === undefined ? 0 : Math.max(0, quantity - remaining));
    const raw = String(row.orderStatus ?? row.Status ?? '').toUpperCase();
    return {
      orderId: String(row.orderId),
      status: ORDER_STATUS[raw] ?? 'OPEN',
      filled,
      averagePrice: num('averageTradedPrice', 'avgTradedPrice', 'AvgTradedPrice') ?? 0,
      message: String(row.omsErrorDescription ?? row.ReasonDescription ?? '').slice(0, 300),
    };
  }

  async cancelOrder(credentials: BrokerCredentials, orderId: string): Promise<void> {
    await this.request(credentials, 'order', `/orders/${encodeURIComponent(orderId)}`, undefined, 'DELETE');
  }

  async heldQuantity(credentials: BrokerCredentials, ref: InstrumentRef): Promise<number> {
    const body = await this.request<unknown>(credentials, 'order', '/positions');
    const rows = (Array.isArray(body) ? body : ((body as { data?: unknown })?.data ?? [])) as Array<Record<string, unknown>>;
    return rows
      .filter((row) => String(row.securityId) === ref.id && String(row.productType ?? 'INTRADAY') === 'INTRADAY')
      .reduce((sum, row) => sum + (Number(row.netQty) || 0), 0);
  }

  private async request<T>(
    credentials: BrokerCredentials, lane: Lane, path: string, body?: unknown, method?: 'DELETE',
  ): Promise<T> {
    await this.waitTurn(`${credentials.clientId}:${lane}`, GAP_MS[lane]);
    const response = await fetch(`${BASE}${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        Accept: 'application/json',
        'access-token': credentials.accessToken,
        'client-id': credentials.clientId,
        dhanClientId: credentials.clientId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS[lane]),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok && method === 'DELETE') return (payload ?? {}) as T;
    if (response.ok && payload && payload.status !== 'failed') return payload as T;
    const detail = String(payload?.errorMessage ?? payload?.remarks ?? JSON.stringify(payload?.data ?? '')).slice(0, 200);
    const dataCode = Object.keys((payload?.data as object | undefined) ?? {}).find((key) => HINTS[key]);
    const message = dataCode
      ? `${HINTS[dataCode]} (Dhan error ${dataCode})`
      : `Dhan ${path} failed (HTTP ${response.status}) ${detail}`.trim();
    const code = String(payload?.errorCode ?? '');
    // Before the login check: Dhan's answer to an order from an unknown IP address is no login problem.
    if (lane === 'order' && response.status !== 404 && (ORDER_REFUSED.has(code) || (response.status === 400 && /price out of range/i.test(detail)))) {
      throw new OrderRejectedError(/invalid ip/i.test(detail) ? `${message}. ${IP_HINT}` : message);
    }
    if (response.status === 401 || response.status === 403 || code === 'DH-901' || code === 'DH-902') {
      throw new BrokerAuthError(message);
    }
    if (lane === 'order' && response.status === 404) throw new NotFoundError(message);
    throw code === 'DH-907' ? new NoDataError(message) : new Error(message);
  }

  private async waitTurn(key: string, gap: number): Promise<void> {
    const slot = Math.max(Date.now(), this.nextSlot.get(key) ?? 0);
    this.nextSlot.set(key, slot + gap);
    const wait = slot - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
