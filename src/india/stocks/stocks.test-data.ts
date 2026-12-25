import type { Bar } from '../strategy/strategy.types';

// Test data only.
export const ist = (time: string, day = '2026-12-16') => Date.parse(`${day}T${time}+05:30`) / 1000; // a Wednesday

/** Prices that wander with trends, always the same for a seed. */
export function walk(count: number, seed: number, time: (i: number) => number): Bar[] {
  let state = seed;
  const random = () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648 - 0.5; };
  let close = 1_000;
  let drift = 0;
  return Array.from({ length: count }, (_, i) => {
    if (i % 40 === 0) drift = random() * 6;
    const open = close;
    close = Math.max(50, open + drift + random() * 12);
    return { time: time(i), open, high: Math.max(open, close) + 3, low: Math.min(open, close) - 3, close };
  });
}
