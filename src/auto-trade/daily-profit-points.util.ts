/** IST day: stop new entries when closed journal points reach the target (0 = off). */
export function dailyProfitPointsBlocked(
  realizedPointsToday: number,
  target: number | undefined,
): { blocked: boolean; reason?: string } {
  const cap = target ?? 0;
  if (cap <= 0 || !Number.isFinite(realizedPointsToday)) {
    return { blocked: false };
  }
  if (realizedPointsToday < cap) {
    return { blocked: false };
  }
  return {
    blocked: true,
    reason: `Daily ${cap} pt target reached (${round2(realizedPointsToday)} pts closed today IST). No new entries.`,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}