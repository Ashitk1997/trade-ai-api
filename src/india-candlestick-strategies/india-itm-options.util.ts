/** NSE/BSE index option strike spacing (weekly contracts). */
export function indexOptionStrikeStep(symbol: string, override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return override;
  }
  const s = symbol.trim().toUpperCase();
  if (s.includes('SENSEX')) return 100;
  if (s.includes('BANK')) return 100;
  return 50;
}

export type ItmOptionSuggestion = {
  optionType: 'CE' | 'PE';
  strike: number;
  actionLabel: string;
  underlying: string;
  spotRef: number;
};

/**
 * Pattern BUY → ITM call (strike below spot). Pattern SELL → ITM put (strike above spot).
 */
export function suggestItmOption(
  symbol: string,
  spot: number,
  signalType: 'BUY' | 'SELL',
  strikeStepOverride?: number,
): ItmOptionSuggestion {
  const step = indexOptionStrikeStep(symbol, strikeStepOverride);
  const spotRef = Math.round(spot);
  const atm = Math.round(spotRef / step) * step;
  const underlying = symbol.trim().toUpperCase() || 'INDEX';

  if (signalType === 'BUY') {
    const strike = Math.max(step, atm - step);
    return {
      underlying,
      spotRef,
      optionType: 'CE',
      strike,
      actionLabel: `Buy ITM CE ${strike}`,
    };
  }
  const strike = atm + step;
  return {
    underlying,
    spotRef,
    optionType: 'PE',
    strike,
    actionLabel: `Buy ITM PE ${strike}`,
  };
}

export function formatItmOptionsAlertBlock(
  symbol: string,
  spot: number,
  signalType: 'BUY' | 'SELL',
  strikeStepOverride?: number,
): string {
  const itm = suggestItmOption(symbol, spot, signalType, strikeStepOverride);
  const expiryHint =
    itm.underlying.includes('SENSEX')
      ? 'BSE Sensex weekly (liquid expiry)'
      : 'NSE index weekly (liquid expiry)';

  return [
    '──────────────',
    '📋 ITM OPTIONS (manual trade intent)',
    `Underlying: ${itm.underlying} · Spot ref: ${itm.spotRef}`,
    `Trade idea: ${itm.actionLabel}`,
    `Contract: ${itm.underlying} ${itm.strike} ${itm.optionType}`,
    `Expiry: ${expiryHint}`,
    'Exit: use index SL/TP above as guide for option premium',
    'Note: Alerts are for ITM options only — no auto execution.',
  ].join('\n');
}