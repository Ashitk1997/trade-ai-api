import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { UpstoxIndex } from '../../backtest/upstox-index';
import { BrokerSettingsService } from '../broker-settings';
import {
  BrokerAdapter, BrokerAuthError, BrokerCredentials, BrokerLoginMode, BrokerSettingField, InstrumentRef, LoginReturn,
  OptionContract, OptionType, OrderRejectedError, OrderRequest, OrderState, OrderStatus, Underlying, UNDERLYINGS,
} from '../broker.types';
import { DailyContracts } from '../daily-contracts';
import { exchangeOf, money, numberField, optionDisplayName, optionSegment, Pacer, UpstoxPriced } from '../upstox-priced';

const BASE = 'https://api.kite.trade';
const LOGIN = 'https://kite.zerodha.com/connect/login';
/** Kite allows 10 order calls a second for each login. */
const GAP_MS = { order: 120, read: 120 };
const TIMEOUT_MS = 10_000;
/** Kite's order states in our words. Anything not listed is still working at the exchange. */
const ORDER_STATUS: Record<string, OrderStatus> = { COMPLETE: 'FILLED', CANCELLED: 'CANCELLED', REJECTED: 'REJECTED' };
/** Kite's answers to an order it did not place. */
const ORDER_REFUSED = new Set(['InputException', 'OrderException', 'MarginException']);

type Lane = keyof typeof GAP_MS;
class NotFoundError extends Error {}

/** Index options from Kite's instrument file (CSV, public): NFO for NIFTY and BANKNIFTY, BFO for SENSEX. */
export function parseKiteContracts(csv: string, exchange: 'NFO' | 'BFO'): OptionContract[] {
  const lines = csv.split(/\r?\n/);
  const column = Object.fromEntries((lines.shift() ?? '').split(',').map((name, index) => [name.trim(), index]));
  for (const name of ['exchange_token', 'tradingsymbol', 'name', 'expiry', 'strike', 'lot_size', 'instrument_type', 'segment']) {
    if (column[name] === undefined) throw new Error(`Kite instrument file has no ${name} column.`);
  }
  const out: OptionContract[] = [];
  for (const line of lines) {
    if (!line.includes('-OPT,')) continue;
    const cell = line.split(',');
    const get = (name: string) => (cell[column[name]] ?? '').replace(/"/g, '').trim();
    const underlying = get('name') as Underlying;
    const optionType = get('instrument_type') as OptionType;
    if (get('segment') !== `${exchange}-OPT` || !UNDERLYINGS.includes(underlying)) continue;
    if (optionType !== 'CE' && optionType !== 'PE') continue;
    const strike = Number(get('strike'));
    const lotSize = Number(get('lot_size'));
    const expiry = get('expiry');
    if (!(strike > 0) || !(lotSize > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) continue;
    out.push({
      segment: optionSegment(exchange),
      id: get('exchange_token'),
      underlying,
      symbol: optionDisplayName(underlying, expiry, strike, optionType),
      tradingSymbol: get('tradingsymbol'),
      optionType,
      strike,
      expiry,
      lotSize,
    });
  }
  return out;
}

async function fetchKiteContracts(): Promise<OptionContract[]> {
  const files = await Promise.all((['NFO', 'BFO'] as const).map(async (exchange) => {
    const response = await fetch(`${BASE}/instruments/${exchange}`, {
      headers: { 'X-Kite-Version': '3' }, signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${exchange}`);
    return parseKiteContracts(await response.text(), exchange);
  }));
  return files.flat();
}

/** Kite tokens end at 6 AM IST the next morning (00:30 UTC). */
export function kiteTokenExpiry(now = Date.now()): Date {
  const today = new Date(now);
  const sixToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 0, 30);
  return new Date(now < sixToday ? sixToday : sixToday + 86_400_000);
}

/**
 * Zerodha (Kite Connect). The owner's Kite Connect app logs in every customer on Zerodha's page; the token ends every
 * morning, so the customer logs in once a day. Prices come from the server's Upstox token.
 * Orders go out only from the static IP set in the Kite Connect app.
 */
@Injectable()
export class ZerodhaAdapter extends UpstoxPriced implements BrokerAdapter {
  readonly id = 'zerodha';
  readonly name = 'Zerodha';
  readonly settingsFields: BrokerSettingField[] = [
    { key: 'apiKey', label: 'API key', secret: false },
    { key: 'apiSecret', label: 'API secret', secret: true },
  ];
  readonly setupSteps = [
    'Create a Kite Connect app at developers.kite.trade (paid by Zerodha\'s pricing).',
    'Redirect URL of the app: <web address>/india-auto-trade',
    'Add the server\'s static IP in the app, for live orders.',
    'Copy the API key and API secret here. Customers then log in on Zerodha\'s page once a day.',
  ];
  private readonly contracts = new DailyContracts('Zerodha', fetchKiteContracts);
  private readonly pacer = new Pacer();

  constructor(upstox: UpstoxIndex, private readonly settings: BrokerSettingsService) {
    super(upstox);
  }

  private keys() {
    return { apiKey: this.settings.key(this.id, 'apiKey'), apiSecret: this.settings.key(this.id, 'apiSecret') };
  }

  loginMode(): BrokerLoginMode | null {
    const { apiKey, apiSecret } = this.keys();
    return apiKey && apiSecret ? 'direct' : null;
  }

  async startLogin(): Promise<string> {
    const { apiKey } = this.keys();
    if (!apiKey) throw new Error('Login with Zerodha is not set up on this server.');
    return `${LOGIN}?v=3&api_key=${encodeURIComponent(apiKey)}`;
  }

  async finishLogin({ request_token: requestToken }: LoginReturn): Promise<BrokerCredentials> {
    if (!requestToken) throw new Error('Zerodha did not send the login back. Log in again.');
    const { apiKey, apiSecret } = this.keys();
    if (!apiKey || !apiSecret) throw new Error('Login with Zerodha is not set up on this server.');
    const checksum = createHash('sha256').update(apiKey + requestToken + apiSecret).digest('hex');
    const response = await fetch(`${BASE}/session/token`, {
      method: 'POST',
      headers: { 'X-Kite-Version': '3', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => null)) as { status?: string; message?: string; data?: Record<string, unknown> } | null;
    const data = payload?.data;
    if (!response.ok || payload?.status !== 'success' || !data?.access_token || !data.user_id) {
      throw new Error(`Zerodha login failed (HTTP ${response.status}) ${String(payload?.message ?? '').slice(0, 200)}`.trim());
    }
    return { clientId: String(data.user_id), accessToken: String(data.access_token) };
  }

  tokenExpiresAt(): Date {
    return kiteTokenExpiry();
  }

  async verify(credentials: BrokerCredentials): Promise<{ optionHistory: boolean }> {
    this.assertPrices();
    const profile = await this.request<{ user_id?: string }>(credentials, 'read', 'GET', '/user/profile');
    if (profile.user_id && String(profile.user_id) !== credentials.clientId) {
      throw new BrokerAuthError('This Zerodha token belongs to another client ID.');
    }
    return { optionHistory: false };
  }

  atmOption(underlying: Underlying, spot: number, optionType: OptionType, day: string) {
    return this.contracts.atm(underlying, spot, optionType, day);
  }

  async placeOrder(credentials: BrokerCredentials, order: OrderRequest): Promise<string> {
    const contract = await this.contracts.find(order.ref.segment, order.ref.id);
    const form: Record<string, string> = {
      tradingsymbol: contract.tradingSymbol ?? contract.symbol,
      exchange: exchangeOf(order.ref.segment),
      transaction_type: order.side,
      order_type: order.type === 'LIMIT' ? 'LIMIT' : 'SL',
      quantity: String(order.quantity),
      product: 'MIS',
      price: money(order.price),
      validity: 'DAY',
      tag: order.tag,
    };
    if (order.type !== 'LIMIT') form.trigger_price = money(order.trigger ?? 0);
    const data = await this.request<{ order_id?: string | number }>(credentials, 'order', 'POST', '/orders/regular', form);
    if (data.order_id === undefined || data.order_id === null || data.order_id === '') throw new Error('Zerodha did not return an order id.');
    return String(data.order_id);
  }

  async orderState(credentials: BrokerCredentials, find: { orderId?: string; tag: string }): Promise<OrderState | null> {
    let rows: Array<Record<string, unknown>>;
    try {
      rows = find.orderId
        // The order's history, oldest first: the last row is its state now.
        ? await this.request(credentials, 'read', 'GET', `/orders/${encodeURIComponent(find.orderId)}`)
        : (await this.request<Array<Record<string, unknown>>>(credentials, 'read', 'GET', '/orders'))
          .filter((row) => row.tag === find.tag || (Array.isArray(row.tags) && row.tags.includes(find.tag)));
    } catch (error) {
      if (error instanceof NotFoundError || error instanceof OrderRejectedError) return null;
      throw error;
    }
    const row = Array.isArray(rows) ? rows[rows.length - 1] : undefined;
    if (!row?.order_id) return null;
    const filled = numberField(row, 'filled_quantity') ?? 0;
    const raw = String(row.status ?? '').toUpperCase();
    return {
      orderId: String(row.order_id),
      status: ORDER_STATUS[raw] ?? (filled > 0 ? 'PARTIAL' : 'OPEN'),
      filled,
      averagePrice: numberField(row, 'average_price') ?? 0,
      message: String(row.status_message ?? '').slice(0, 300),
    };
  }

  async cancelOrder(credentials: BrokerCredentials, orderId: string): Promise<void> {
    await this.request(credentials, 'order', 'DELETE', `/orders/regular/${encodeURIComponent(orderId)}`);
  }

  async heldQuantity(credentials: BrokerCredentials, ref: InstrumentRef): Promise<number> {
    const contract = await this.contracts.find(ref.segment, ref.id);
    const symbol = contract.tradingSymbol ?? contract.symbol;
    const { net = [] } = await this.request<{ net?: Array<Record<string, unknown>> }>(credentials, 'read', 'GET', '/portfolio/positions');
    return net
      .filter((row) => row.tradingsymbol === symbol && row.exchange === exchangeOf(ref.segment) && row.product === 'MIS')
      .reduce((sum, row) => sum + (Number(row.quantity) || 0), 0);
  }

  private async request<T>(
    credentials: BrokerCredentials, lane: Lane, method: 'GET' | 'POST' | 'DELETE', path: string, form?: Record<string, string>,
  ): Promise<T> {
    const { apiKey } = this.keys();
    if (!apiKey) throw new BrokerAuthError('Zerodha is not set up on this server (API key missing).');
    await this.pacer.wait(`${credentials.clientId}:${lane}`, GAP_MS[lane]);
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        'X-Kite-Version': '3',
        Authorization: `token ${apiKey}:${credentials.accessToken}`,
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const payload = (await response.json().catch(() => null)) as { status?: string; message?: string; error_type?: string; data?: T } | null;
    if (response.ok && payload?.status === 'success') return payload.data as T;
    const type = String(payload?.error_type ?? '');
    const message = `Zerodha ${path} failed (HTTP ${response.status}) ${String(payload?.message ?? '').slice(0, 200)}`.trim();
    if (response.status === 403 || type === 'TokenException') {
      throw new BrokerAuthError(`The Zerodha login has ended: log in again. (${String(payload?.message ?? 'TokenException').slice(0, 120)})`);
    }
    if (response.status === 404) throw new NotFoundError(message);
    if (lane === 'order' && method === 'POST' && ORDER_REFUSED.has(type)) throw new OrderRejectedError(message);
    if (lane === 'read' && type === 'InputException') throw new NotFoundError(message);
    throw new Error(message);
  }
}
