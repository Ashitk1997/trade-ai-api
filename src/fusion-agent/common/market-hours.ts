/** FX / gold (XAUUSD) typically quiet or closed Sat–Sun in retail sessions. */
export function isWeekendForMetalForex(
  at = new Date(),
  timezone = process.env.WEEKEND_TZ || 'Asia/Kolkata',
): boolean {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short' }).format(at);
  return weekday === 'Sat' || weekday === 'Sun';
}

export function shouldSkipSymbolAlerts(symbol: string, at = new Date()): boolean {
  const skipMetalWeekend = process.env.XAUUSD_WEEKEND_SKIP !== 'false';
  if (!skipMetalWeekend) return false;
  const s = symbol.toUpperCase();
  if (s === 'XAUUSD' || s === 'XAGUSD') {
    return isWeekendForMetalForex(at);
  }
  return false;
}