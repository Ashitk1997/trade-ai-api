import { parseAngelContracts } from './angel/angel.adapter';
import { kiteTokenExpiry, parseKiteContracts } from './zerodha/zerodha.adapter';

describe('Zerodha instrument file', () => {
  const csv = [
    'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange',
    '15072002,58875,NIFTY26DECFUT,"NIFTY",0,2026-12-29,0,0.1,65,FUT,NFO-FUT,NFO',
    '15008258,58626,NIFTY26D2225650CE,"NIFTY",0,2026-12-22,25650,0.05,65,CE,NFO-OPT,NFO',
    '15009282,58630,NIFTY26D2225650PE,"NIFTY",0,2026-12-22,25650,0.05,65,PE,NFO-OPT,NFO',
    '1,2,FINNIFTY26DEC25000CE,"FINNIFTY",0,2026-12-29,25000,0.05,60,CE,NFO-OPT,NFO',
  ].join('\n');

  it('reads NIFTY options with the exchange id and Kite name', () => {
    const contracts = parseKiteContracts(csv, 'NFO');
    expect(contracts).toHaveLength(2);
    expect(contracts[0]).toEqual({
      segment: 'NSE_FNO', id: '58626', underlying: 'NIFTY', symbol: 'NIFTY 22 DEC 25650 CALL',
      tradingSymbol: 'NIFTY26D2225650CE', optionType: 'CE', strike: 25650, expiry: '2026-12-22', lotSize: 65,
    });
  });

  it('reads SENSEX from BFO only', () => {
    const bfo = csv.replace(/NFO-OPT,NFO/g, 'BFO-OPT,BFO').replace(/"NIFTY"/g, '"SENSEX"');
    expect(parseKiteContracts(bfo, 'BFO').map((c) => [c.underlying, c.segment])).toEqual([['SENSEX', 'BSE_FNO'], ['SENSEX', 'BSE_FNO']]);
    expect(parseKiteContracts(bfo, 'NFO')).toEqual([]);
  });

  it('token ends at 6 AM IST', () => {
    expect(kiteTokenExpiry(Date.parse('2026-12-19T10:00:00Z')).toISOString()).toBe('2026-12-20T00:30:00.000Z');
    expect(kiteTokenExpiry(Date.parse('2026-12-19T00:10:00Z')).toISOString()).toBe('2026-12-19T00:30:00.000Z');
  });
});

describe('Angel One instrument file', () => {
  const rows = [
    { token: '58626', symbol: 'NIFTY22DEC2625650CE', name: 'NIFTY', expiry: '22DEC2026', strike: '2565000.000000', lotsize: '65', instrumenttype: 'OPTIDX', exch_seg: 'NFO', tick_size: '5.000000' },
    { token: '3045', symbol: 'SBIN-EQ', name: 'SBIN', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '5.000000' },
    { token: '1103881', symbol: 'SENSEX27MAR80000PE', name: 'SENSEX', expiry: '25MAR2027', strike: '8000000.000000', lotsize: '25', instrumenttype: 'OPTIDX', exch_seg: 'BFO', tick_size: '5.000000' },
  ];

  it('reads options from a file that arrives in pieces', async () => {
    const text = JSON.stringify(rows);
    const pieces = [text.slice(0, 37), text.slice(37, 200), text.slice(200)];
    const contracts = await parseAngelContracts(pieces);
    expect(contracts).toEqual([
      {
        segment: 'NSE_FNO', id: '58626', underlying: 'NIFTY', symbol: 'NIFTY 22 DEC 25650 CALL',
        tradingSymbol: 'NIFTY22DEC2625650CE', optionType: 'CE', strike: 25650, expiry: '2026-12-22', lotSize: 65,
      },
      {
        segment: 'BSE_FNO', id: '1103881', underlying: 'SENSEX', symbol: 'SENSEX 25 MAR 80000 PUT',
        tradingSymbol: 'SENSEX27MAR80000PE', optionType: 'PE', strike: 80000, expiry: '2027-03-25', lotSize: 25,
      },
    ]);
  });
});

describe('orders at Zerodha and Angel One', () => {
  const realFetch = global.fetch;
  const contract = {
    segment: 'NSE_FNO', id: '58626', underlying: 'NIFTY' as const, symbol: 'NIFTY 22 DEC 25650 CALL',
    tradingSymbol: 'NIFTY26D2225650CE', optionType: 'CE' as const, strike: 25650, expiry: '2026-12-22', lotSize: 65,
  };
  const settings = { key: (_id: string, key: string) => ({ apiKey: 'k', apiSecret: 's' } as Record<string, string>)[key] ?? '' };
  const credentials = { clientId: 'C1', accessToken: 'tok' };
  const ref = { segment: 'NSE_FNO', id: '58626' };
  let sent: Array<{ url: string; init?: RequestInit }> = [];
  const answer = (reply: (url: string, init?: RequestInit) => unknown, status = 200) => {
    global.fetch = (async (url: string, init?: RequestInit) => {
      sent.push({ url: String(url), init });
      return Response.json(reply(String(url), init), { status });
    }) as typeof fetch;
  };
  const withContract = <T extends object>(adapter: T) => {
    (adapter as unknown as { contracts: { find: () => Promise<unknown> } }).contracts.find = async () => contract;
    return adapter;
  };
  beforeEach(() => { sent = []; });
  afterAll(() => { global.fetch = realFetch; });

  it('Zerodha: places a MIS stop order by its trading symbol and reads its state', async () => {
    const { ZerodhaAdapter } = await import('./zerodha/zerodha.adapter');
    const kite = withContract(new ZerodhaAdapter({} as never, settings as never));
    answer(() => ({ status: 'success', data: { order_id: '101' } }));
    expect(await kite.placeOrder(credentials, { ref, side: 'SELL', quantity: 65, type: 'STOP_LIMIT', price: 36, trigger: 45, tag: 'abc' })).toBe('101');
    expect(sent[0].url).toBe('https://api.kite.trade/orders/regular');
    expect(new Headers(sent[0].init!.headers).get('Authorization')).toBe('token k:tok');
    expect(Object.fromEntries(new URLSearchParams(String(sent[0].init!.body)))).toEqual({
      tradingsymbol: 'NIFTY26D2225650CE', exchange: 'NFO', transaction_type: 'SELL', order_type: 'SL', quantity: '65',
      product: 'MIS', price: '36.00', trigger_price: '45.00', validity: 'DAY', tag: 'abc',
    });
    answer(() => ({ status: 'success', data: [
      { order_id: '101', status: 'OPEN', filled_quantity: 0 },
      { order_id: '101', status: 'COMPLETE', filled_quantity: 65, average_price: 40.5 },
    ] }));
    expect(await kite.orderState(credentials, { orderId: '101', tag: 'abc' })).toEqual({ orderId: '101', status: 'FILLED', filled: 65, averagePrice: 40.5, message: '' });
    answer(() => ({ status: 'error', error_type: 'InputException', message: 'Insufficient funds' }), 400);
    await expect(kite.placeOrder(credentials, { ref, side: 'BUY', quantity: 65, type: 'LIMIT', price: 40, tag: 'x' })).rejects.toThrow('Insufficient funds');
    answer(() => ({ status: 'error', error_type: 'TokenException', message: 'expired' }), 403);
    await expect(kite.heldQuantity(credentials, ref)).rejects.toThrow(/log in again/);
  });

  it('Angel One: finds an order by tag, cancels with its variety, and sums intraday positions', async () => {
    const { AngelOneAdapter } = await import('./angel/angel.adapter');
    const angel = withContract(new AngelOneAdapter({} as never, settings as never));
    const book = [{ orderid: '7', ordertag: 'tag1', status: 'trigger pending', variety: 'STOPLOSS', filledshares: '0', averageprice: 0, text: '' }];
    answer((url) => (url.endsWith('/getOrderBook') ? { status: true, data: book } : { status: true, data: { orderid: '7' } }));
    expect(await angel.orderState(credentials, { tag: 'tag1' })).toMatchObject({ orderId: '7', status: 'OPEN', filled: 0 });
    await angel.cancelOrder(credentials, '7');
    expect(JSON.parse(String(sent[sent.length - 1].init!.body))).toEqual({ variety: 'STOPLOSS', orderid: '7' });
    answer(() => ({ status: true, data: [
      { symboltoken: '58626', exchange: 'NFO', producttype: 'INTRADAY', netqty: '65' },
      { symboltoken: '58626', exchange: 'NFO', producttype: 'CARRYFORWARD', netqty: '20' },
    ] }));
    expect(await angel.heldQuantity(credentials, ref)).toBe(65);
    answer(() => ({ status: false, message: 'Invalid Token', errorcode: 'AG8001', data: null }));
    await expect(angel.orderState(credentials, { tag: 'tag1' })).rejects.toThrow(/log in again/);
  });
});
