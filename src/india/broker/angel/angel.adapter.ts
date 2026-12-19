import { Injectable } from '@nestjs/common';
import { UpstoxIndex } from '../../backtest/upstox-index';
import { BrokerSettingsService } from '../broker-settings';
import {
  BrokerAdapter, BrokerAuthError, BrokerCredentials, BrokerLoginMode, BrokerSettingField, InstrumentRef, LoginReturn,
  OptionContract, OptionType, OrderRejectedError, OrderRequest, OrderState, OrderStatus, Underlying, UNDERLYINGS,
} from '../broker.types';
import { DailyContracts } from '../daily-contracts';
import { exchangeOf, money, numberField, optionDisplayName, optionSegment, Pacer, UpstoxPriced } from '../upstox-priced';

const BASE = 'https://apiconnect.angelone.in';
const LOGIN = 'https://smartapi.angelone.in/publisher-login';
const MASTER_URL = 'https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json';
const ORDER = '/rest/secure/angelbroking/order/v1';
/** Angel One allows about 1 order-book or position call a second and many more order calls. */
const GAP_MS = { order: 120, book: 1_100, read: 1_100 };
const TIMEOUT_MS = 10_000;
/** Angel One's order states (lower case) in our words. Anything not listed is still working at the exchange. */
const ORDER_STATUS: Record<string, OrderStatus> = { complete: 'FILLED', cancelled: 'CANCELLED', rejected: 'REJECTED' };
/** Angel One's codes for a login that is wrong or has ended. */
const AUTH_CODES = new Set(['AG8001', 'AG8002', 'AG8003', 'AB1010', 'AB8050', 'AB8051']);
const MONTHS: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};

type Lane = keyof typeof GAP_MS;
type Row = Record<string, unknown>;

/** "22DEC2026" → "2026-12-22". */
function angelDate(value: string): string {
  const match = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(value);
  return match && MONTHS[match[2]] ? `${match[3]}-${MONTHS[match[2]]}-${match[1]}` : '';
}

/** One row of Angel One's instrument file, if it is a NIFTY, BANKNIFTY or SENSEX option. Strikes there are × 100. */
export function angelContract(row: Row): OptionContract | null {
  const underlying = String(row.name ?? '') as Underlying;
  const exchange = String(row.exch_seg ?? '');
  const symbol = String(row.symbol ?? '');
  if (row.instrumenttype !== 'OPTIDX' || !UNDERLYINGS.includes(underlying) || (exchange !== 'NFO' && exchange !== 'BFO')) return null;
  const optionType = symbol.slice(-2) as OptionType;
  if (optionType !== 'CE' && optionType !== 'PE') return null;
  const strike = Number(row.strike) / 100;
  const lotSize = Number(row.lotsize);
  const expiry = angelDate(String(row.expiry ?? ''));
  if (!(strike > 0) || !(lotSize > 0) || !expiry || !row.token) return null;
  return {
    segment: optionSegment(exchange),
    id: String(row.token),
    underlying,
    symbol: optionDisplayName(underlying, expiry, strike, optionType),
    tradingSymbol: symbol,
    optionType,
    strike,
    expiry,
    lotSize,
  };
}

/**
 * The file is one JSON array of flat objects (~40 MB). It is read as it arrives and only option rows are parsed,
 * so the whole file is never held in memory.
 */
export async function parseAngelContracts(chunks: AsyncIterable<string> | Iterable<string>): Promise<OptionContract[]> {
  const out: OptionContract[] = [];
  let rest = '';
  for await (const chunk of chunks) {
    rest += chunk;
    let end = 0;
    for (const match of rest.matchAll(/\{[^{}]*\}/g)) {
      end = match.index + match[0].length;
      if (!match[0].includes('OPTIDX')) continue;
      const contract = angelContract(JSON.parse(match[0]) as Row);
      if (contract) out.push(contract);
    }
    rest = rest.slice(end);
  }
  return out;
}

async function fetchAngelContracts(): Promise<OptionContract[]> {
  const response = await fetch(MASTER_URL, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  return parseAngelContracts(response.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>);
}

/**
 * Angel One (SmartAPI). The owner's SmartAPI app logs in every customer on Angel One's page, which sends the token
 * straight back; the customer logs in once a day. Prices come from the server's Upstox token.
 */
@Injectable()
export class AngelOneAdapter extends UpstoxPriced implements BrokerAdapter {
  readonly id = 'angelone';
  readonly name = 'Angel One';
  readonly settingsFields: BrokerSettingField[] = [
    { key: 'apiKey', label: 'API key', secret: true },
    {
      key: 'serverIp', label: 'Server static IP', secret: false, optional: true,
      hint: 'Sent with every call. The same IP must be registered in the SmartAPI app for live orders.',
    },
  ];
  readonly setupSteps = [
    'Create a "Trading API" app at smartapi.angelone.in (free).',
    'Redirect URL of the app: <web address>/india-auto-trade',
    'Add the server\'s static IP in the app, for live orders.',
    'Copy the API key here. Customers then log in on Angel One\'s page once a day.',
  ];
  private readonly contracts = new DailyContracts('Angel One', fetchAngelContracts);
  private readonly pacer = new Pacer();

  constructor(upstox: UpstoxIndex, private readonly settings: BrokerSettingsService) {
    super(upstox);
  }

  private apiKey() {
    return this.settings.key(this.id, 'apiKey');
  }

  loginMode(): BrokerLoginMode | null {
    return this.apiKey() ? 'direct' : null;
  }

  async startLogin(): Promise<string> {
    const apiKey = this.apiKey();
    if (!apiKey) throw new Error('Login with Angel One is not set up on this server.');
    return `${LOGIN}?api_key=${encodeURIComponent(apiKey)}`;
  }

  async finishLogin({ auth_token: token }: LoginReturn): Promise<BrokerCredentials> {
    if (!token) throw new Error('Angel One did not send the login back. Log in again.');
    const accessToken = token.replace(/^Bearer\s+/i, '');
    const profile = await this.request<{ clientcode?: string }>({ clientId: 'login', accessToken }, 'read', 'GET', '/rest/secure/angelbroking/user/v1/getProfile');
    if (!profile?.clientcode) throw new Error('Angel One did not return the client code. Log in again.');
    return { clientId: String(profile.clientcode), accessToken };
  }

  async verify(credentials: BrokerCredentials): Promise<{ optionHistory: boolean }> {
    this.assertPrices();
    const profile = await this.request<{ clientcode?: string }>(credentials, 'read', 'GET', '/rest/secure/angelbroking/user/v1/getProfile');
    if (profile?.clientcode && String(profile.clientcode).toUpperCase() !== credentials.clientId.toUpperCase()) {
      throw new BrokerAuthError('This Angel One token belongs to another client code.');
    }
    return { optionHistory: false };
  }

  atmOption(underlying: Underlying, spot: number, optionType: OptionType, day: string) {
    return this.contracts.atm(underlying, spot, optionType, day);
  }

  async placeOrder(credentials: BrokerCredentials, order: OrderRequest): Promise<string> {
    const contract = await this.contracts.find(order.ref.segment, order.ref.id);
    const stop = order.type !== 'LIMIT';
    const data = await this.request<{ orderid?: string } | null>(credentials, 'order', 'POST', `${ORDER}/placeOrder`, {
      variety: stop ? 'STOPLOSS' : 'NORMAL',
      tradingsymbol: contract.tradingSymbol ?? contract.symbol,
      symboltoken: order.ref.id,
      transactiontype: order.side,
      exchange: exchangeOf(order.ref.segment),
      ordertype: stop ? 'STOPLOSS_LIMIT' : 'LIMIT',
      producttype: 'INTRADAY',
      duration: 'DAY',
      price: money(order.price),
      triggerprice: stop ? money(order.trigger ?? 0) : '0',
      squareoff: '0',
      stoploss: '0',
      quantity: String(order.quantity),
      ordertag: order.tag,
    });
    if (!data?.orderid) throw new Error('Angel One did not return an order id.');
    return String(data.orderid);
  }

  private async findOrder(credentials: BrokerCredentials, find: { orderId?: string; tag: string }): Promise<Row | undefined> {
    const rows = (await this.request<Row[] | null>(credentials, 'book', 'GET', `${ORDER}/getOrderBook`)) ?? [];
    const matches = rows.filter((row) => (find.orderId ? String(row.orderid) === find.orderId : row.ordertag === find.tag));
    return matches[matches.length - 1];
  }

  async orderState(credentials: BrokerCredentials, find: { orderId?: string; tag: string }): Promise<OrderState | null> {
    const row = await this.findOrder(credentials, find);
    if (!row?.orderid) return null;
    const filled = numberField(row, 'filledshares') ?? 0;
    const raw = String(row.status ?? row.orderstatus ?? '').toLowerCase();
    return {
      orderId: String(row.orderid),
      status: ORDER_STATUS[raw] ?? (filled > 0 ? 'PARTIAL' : 'OPEN'),
      filled,
      averagePrice: numberField(row, 'averageprice') ?? 0,
      message: String(row.text ?? '').slice(0, 300),
    };
  }

  async cancelOrder(credentials: BrokerCredentials, orderId: string): Promise<void> {
    // Cancelling needs the order's variety, which only the order book has.
    const row = await this.findOrder(credentials, { orderId, tag: '' });
    await this.request(credentials, 'order', 'POST', `${ORDER}/cancelOrder`, { variety: String(row?.variety ?? 'NORMAL'), orderid: orderId });
  }

  async heldQuantity(credentials: BrokerCredentials, ref: InstrumentRef): Promise<number> {
    const rows = (await this.request<Row[] | null>(credentials, 'book', 'GET', `${ORDER}/getPosition`)) ?? [];
    return rows
      .filter((row) => String(row.symboltoken) === ref.id && row.exchange === exchangeOf(ref.segment)
        && String(row.producttype ?? 'INTRADAY') === 'INTRADAY')
      .reduce((sum, row) => sum + (numberField(row, 'netqty') ?? 0), 0);
  }

  private async request<T>(credentials: BrokerCredentials, lane: Lane, method: 'GET' | 'POST', path: string, body?: Row): Promise<T> {
    const apiKey = this.apiKey();
    if (!apiKey) throw new BrokerAuthError('Angel One is not set up on this server (API key missing).');
    await this.pacer.wait(`${credentials.clientId}:${lane}`, GAP_MS[lane]);
    const ip = this.settings.key(this.id, 'serverIp') || '127.0.0.1';
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': ip,
        'X-ClientPublicIP': ip,
        'X-MACAddress': '02:00:00:00:00:01',
        'X-PrivateKey': apiKey,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const payload = (await response.json().catch(() => null)) as { status?: boolean; message?: string; errorcode?: string; data?: T } | null;
    if (response.ok && payload?.status === true) return payload.data as T;
    const code = String(payload?.errorcode ?? '');
    const message = `Angel One ${path.split('/').pop()} failed (HTTP ${response.status}) ${String(payload?.message ?? '').slice(0, 200)} ${code}`.trim();
    if (response.status === 401 || response.status === 403 || AUTH_CODES.has(code)) {
      throw new BrokerAuthError(`The Angel One login has ended: log in again. (${code || response.status})`);
    }
    // An answered order call that failed placed nothing.
    if (lane === 'order' && path.endsWith('/placeOrder') && payload) throw new OrderRejectedError(message);
    throw new Error(message);
  }
}
