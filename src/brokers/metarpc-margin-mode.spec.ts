import { MT5Adapter } from './metarpc-adapter';

describe('MetaRPC account margin mode', () => {
  it.each([
    [2, 'HEDGING'],
    ['MRPC_ACCOUNT_MARGIN_MODE_RETAIL_HEDGING', 'HEDGING'],
    [0, 'NETTING'],
    [1, 'NETTING'],
    [undefined, undefined],
    ['unexpected', undefined],
  ] as const)('maps %s without assuming an unknown mode is hedging', async (mode, expected) => {
    const http = { get: jest.fn().mockResolvedValue({ accountMarginMode: mode }) };
    const adapter = new MT5Adapter(http as never);
    await expect(adapter.accountSummary('terminal')).resolves.toMatchObject({ marginMode: expected });
  });
});
