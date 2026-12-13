import { StrategyId } from './strategy.types';
import type { XauusdMrpcScalpBarSet } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';

export const XAUUSD_MRPC_SCALP_ID = 'XAUUSD_MRPC_SCALP' as const;
export const XAUUSD_MRPC_SWING_ID = 'XAUUSD_MRPC_SWING' as const;
export const XAUUSD_MRPC_SWING_H4_ID = 'XAUUSD_MRPC_SWING_H4' as const;

export type XauusdMrpcSwingStrategyId = typeof XAUUSD_MRPC_SWING_ID | typeof XAUUSD_MRPC_SWING_H4_ID;

export type MrpcSwingEntryTf = 'H1' | 'H4';

export function mrpcSwingEntryTf(strategyId?: string | StrategyId): MrpcSwingEntryTf | null {
  if (strategyId === XAUUSD_MRPC_SWING_ID) return 'H1';
  if (strategyId === XAUUSD_MRPC_SWING_H4_ID) return 'H4';
  return null;
}

export function isXauusdMrpcSwingStrategyId(id?: string | StrategyId): id is XauusdMrpcSwingStrategyId {
  return id === XAUUSD_MRPC_SWING_ID || id === XAUUSD_MRPC_SWING_H4_ID;
}

export function isXauusdMrpcStrategyId(id?: string | StrategyId): boolean {
  return id === XAUUSD_MRPC_SCALP_ID || isXauusdMrpcSwingStrategyId(id);
}

export function mrpcSwingDisplayBars(bars: XauusdMrpcScalpBarSet, strategyId: string) {
  return strategyId === XAUUSD_MRPC_SWING_H4_ID ? bars.h4 : bars.h1;
}

export function mrpcSwingChartTimeframe(strategyId: string): number {
  return strategyId === XAUUSD_MRPC_SWING_H4_ID ? 16388 : 16385;
}