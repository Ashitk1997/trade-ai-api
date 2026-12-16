import { CANDLESTICK_STRATEGIES } from './candlestick';
import { Strategy } from './strategy.types';

/** Add new strategies to this list. */
export const STRATEGIES: Strategy[] = [...CANDLESTICK_STRATEGIES];

export const findStrategy = (id: string) => STRATEGIES.find((strategy) => strategy.id === id);
