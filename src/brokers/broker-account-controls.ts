import { BadRequestException } from '@nestjs/common';

export type TradingMode = 'PAPER_TRADING' | 'LIVE';

export interface AccountTradingState {
  enabled: boolean;
  tradingMode: TradingMode;
  liveTradingEnabled: boolean;
  tradingAllowed: boolean;
}

export interface AccountTradingPatch {
  enabled?: boolean;
  tradingMode?: TradingMode;
  liveTradingEnabled?: boolean;
  tradingAllowed?: boolean;
}

export const DEFAULT_ACCOUNT_TRADING_STATE: AccountTradingState = {
  enabled: true,
  tradingMode: 'PAPER_TRADING',
  liveTradingEnabled: false,
  tradingAllowed: false,
};

/**
 * Paper accounts stay paper unless this write explicitly sets tradingMode to LIVE.
 * Enabling the account or allowing trading never turns on live execution.
 * Returning to paper mode clears the live flag.
 */
export function applyAccountTradingPatch(
  current: AccountTradingState,
  patch: AccountTradingPatch,
): AccountTradingState {
  const tradingMode = patch.tradingMode ?? current.tradingMode;
  const requestedLive = patch.liveTradingEnabled ?? (tradingMode === 'LIVE' ? current.liveTradingEnabled : false);
  const requestsLive = patch.liveTradingEnabled === true;
  const explicitLiveMode = patch.tradingMode === 'LIVE';

  if (requestsLive && !explicitLiveMode && current.tradingMode !== 'LIVE') {
    throw new BadRequestException(
      'A paper account cannot enable live trading in the same request that turns trading on. Set trading mode to LIVE explicitly.',
    );
  }
  if (requestedLive && tradingMode !== 'LIVE') {
    throw new BadRequestException(
      'Live trading stays off while the account is in paper mode. Set trading mode to LIVE before enabling live trading.',
    );
  }

  return {
    enabled: patch.enabled ?? current.enabled,
    tradingAllowed: patch.tradingAllowed ?? current.tradingAllowed,
    tradingMode,
    liveTradingEnabled: tradingMode === 'LIVE' ? requestedLive : false,
  };
}
