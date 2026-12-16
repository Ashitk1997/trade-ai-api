import { enforceReentryStop, placeReentryOrder, planReentryStop } from './reentry-stop.util';
import { MetaRpcUnknownOutcomeError } from './metarpc.types';

type Pos = { ticket: number; priceOpen: number; stopLoss?: number; takeProfit?: number; volume: number };

/** A broker that fills with slippage and can ignore the SL of the order or refuse modifies. */
function broker(o: { bid: number; ask: number; slip?: number; dropSl?: boolean; refuseModify?: boolean; refuseClose?: boolean }) {
  let positions: Pos[] = [];
  const api = {
    symbolQuote: jest.fn(async () => ({ bid: o.bid, ask: o.ask })),
    placeOrder: jest.fn(async (_o: string, _a: string, i: any) => {
      const priceOpen = (i.side === 'BUY' ? o.ask : o.bid) + (o.slip ?? 0);
      positions.push({ ticket: 7, priceOpen, stopLoss: o.dropSl ? 0 : i.stopLoss, takeProfit: i.takeProfit, volume: i.volume });
      return { execution: { order: 7 } };
    }),
    listOpenPositions: jest.fn(async () => ({ positions: positions.map((p) => ({ ...p })) })),
    modifyOrder: jest.fn(async (_o: string, _a: string, i: any) => {
      if (o.refuseModify) throw new Error('Invalid stops');
      const p = positions.find((row) => row.ticket === i.ticket)!;
      p.stopLoss = i.stopLoss;
      p.takeProfit = i.takeProfit ?? 0;
    }),
    closePosition: jest.fn(async () => {
      if (o.refuseClose) throw new Error('no');
      positions = [];
    }),
    recoverOrderByComment: jest.fn(async () => undefined as { ticket: number; pending: boolean } | undefined),
  };
  return { api, live: () => positions[0] };
}
const place = (b: ReturnType<typeof broker>, side: 'BUY' | 'SELL', stop: any, symbol = 'XAUUSD', takeProfit?: number) =>
  placeReentryOrder(b.api as never, 'o', 'a', { symbol, side, volume: 0.01, stop, takeProfit, comment: 'TG-re1' });

describe('re-entry stop loss', () => {
  it.each([
    ['BUY', 0.4, 3734.9, 3729.9],
    ['SELL', -0.4, 3734.1, 3739.1],
  ] as const)('%s: the broker SL is exactly 5 points from the real fill, and the TP survives', async (side, slip, entry, sl) => {
    const b = broker({ bid: 3734.5, ask: 3734.5, slip });
    const tp = side === 'BUY' ? 3760 : 3700;
    const r = await place(b, side, { points: 5 }, 'XAUUSD', tp);
    expect(r).toMatchObject({ status: 'placed', stopLoss: sl, stop: { status: 'ok' } });
    expect((r as { entryPrice: number }).entryPrice).toBeCloseTo(entry, 5);
    expect(b.live()).toMatchObject({ stopLoss: sl, takeProfit: tp });
  });

  it('measures a BUY from the ask, not the bid', () => {
    expect(planReentryStop('XAUUSD', 'BUY', { bid: 3734, ask: 3734.5 }, { points: 5 })).toEqual({ entryPrice: 3734.5, stopLoss: 3729.5 });
    expect(planReentryStop('XAUUSD', 'SELL', { bid: 3734, ask: 3734.5 }, { points: 5 })).toEqual({ entryPrice: 3734, stopLoss: 3739 });
  });

  it('sends no order when the spread makes the SL impossible (BTCUSD, 5 points, spread 16)', async () => {
    const b = broker({ bid: 46407.8, ask: 46423.8 });
    const r = await place(b, 'SELL', { points: 5 }, 'BTCUSD');
    expect(r).toMatchObject({ status: 'blocked' });
    expect(b.api.placeOrder).not.toHaveBeenCalled();
  });

  it('sets the original SL when the broker dropped it from the order', async () => {
    const b = broker({ bid: 3998, ask: 3998.3, dropSl: true });
    expect(await place(b, 'BUY', { price: 3990 })).toMatchObject({ stopLoss: 3990, stop: { status: 'ok' } });
    expect(b.live().stopLoss).toBe(3990);
  });

  it('closes a trade that cannot get any SL, and says so when even that fails', async () => {
    const input = { ticket: 7, symbol: 'XAUUSD', side: 'BUY' as const, stop: { points: 5 } };
    for (const refuseClose of [false, true]) {
      const b = broker({ bid: 3998, ask: 3998.3, dropSl: true, refuseModify: true, refuseClose });
      await b.api.placeOrder('o', 'a', { side: 'BUY', volume: 0.01 });
      const r = await enforceReentryStop(b.api as never, 'o', 'a', input, [0, 1, 1]);
      expect(r.status).toBe(refuseClose ? 'unprotected' : 'closed');
      expect(b.api.closePosition).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the SL sent with the order when the broker refuses the correction', async () => {
    const b = broker({ bid: 3734, ask: 3734.2, slip: 0.4, refuseModify: true });
    await b.api.placeOrder('o', 'a', { side: 'BUY', volume: 0.01, stopLoss: 3729.2 });
    const r = await enforceReentryStop(b.api as never, 'o', 'a', { ticket: 7, symbol: 'XAUUSD', side: 'BUY', stop: { points: 5 } }, [0, 1]);
    expect(r).toMatchObject({ status: 'kept', stopLoss: 3729.2 });
    expect(b.api.closePosition).not.toHaveBeenCalled();
  });

  it('never resends an unconfirmed order', async () => {
    const b = broker({ bid: 3998, ask: 3998.3 });
    b.api.placeOrder.mockRejectedValue(new MetaRpcUnknownOutcomeError('/OrderSend'));
    await expect(place(b, 'BUY', { points: 5 })).rejects.toBeInstanceOf(MetaRpcUnknownOutcomeError);
    expect(b.api.placeOrder).toHaveBeenCalledTimes(1);
  });
});
