/** MetaRPC: volume 0 closes the entire position. */
export function normalizeCloseVolume(requested: number | undefined, openLots: number): number {
  if (requested === undefined || requested <= 0) return 0;
  if (openLots <= 0) return 0;
  if (requested >= openLots - 0.000_5) return 0;
  const rounded = Math.round(requested * 100) / 100;
  if (rounded < 0.01) {
    throw new Error('Partial close must be at least 0.01 lots.');
  }
  if (rounded > openLots + 0.000_5) {
    throw new Error(`Close volume cannot exceed open size (${openLots} lots).`);
  }
  return rounded;
}