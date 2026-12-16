/**
 * MQL5 ENUM_TIMEFRAMES values accepted by MetaRPC /PriceHistory (M1–M30 are plain minutes).
 * Hour codes are 0x4000 + hours, so D1 is 0x4000 + 24 = 16408. 16390 is H6, not D1.
 */
export const MT5_TF = {
  H1: 16385,
  H2: 16386,
  H3: 16387,
  H4: 16388,
  H6: 16390,
  H8: 16392,
  H12: 16396,
  D1: 16408,
  W1: 32769,
  MN1: 49153,
} as const;

/** Bar length in seconds per MT5 enum (MN1 is nominal: 30 days). */
export const MT5_TF_SECONDS: Readonly<Record<number, number>> = {
  [MT5_TF.H1]: 3_600,
  [MT5_TF.H2]: 7_200,
  [MT5_TF.H3]: 10_800,
  [MT5_TF.H4]: 14_400,
  [MT5_TF.H6]: 21_600,
  [MT5_TF.H8]: 28_800,
  [MT5_TF.H12]: 43_200,
  [MT5_TF.D1]: 86_400,
  [MT5_TF.W1]: 604_800,
  [MT5_TF.MN1]: 2_592_000,
};

const LABELS: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(MT5_TF).map(([label, code]) => [code, label]),
);

export function mt5TimeframeLabel(timeframe: number): string | undefined {
  return LABELS[timeframe];
}
