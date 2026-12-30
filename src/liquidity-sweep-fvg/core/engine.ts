import { priceDigits } from '../../strategies/chart-trade-levels.util';
import { slTrailReached, slTrailStep, slTrailStepBar } from '../../strategies/sl-trail';
import { detectFvgAt, isPdhBreakout, isPdhSweep, isPdlBreakout, isPdlSweep } from './detectors';
import { buildTradingDays, resolvePreviousDayLevels, sortUniqueBars } from './previous-day-levels';
import {
  LsfDayLevels,
  LsfEngineInput,
  LsfEngineResult,
  LsfEvent,
  LsfEventType,
  LsfFvg,
  LsfSide,
  LsfSignal,
  LsfSkippedSetup,
  LsfSkipReason,
  LsfSweep,
  LsfSweepDirection,
  PriceBar,
} from './types';

export const LSF_SIGNAL_PERIOD_SEC = 900;

interface DayState {
  /** Filled trades per side (an order that never filled does not use the daily limit). */
  buyTrades: number;
  sellTrades: number;
  pdh?: LsfSweep;
  pdl?: LsfSweep;
  /** Day high / low over the closed candles processed so far. */
  high?: number;
  low?: number;
}

interface FvgRuntime {
  fvg: LsfFvg;
  side: LsfSide;
  dayIndex: number;
  sequence: number;
  lastExit?: 'TP' | 'SL';
  lastExitBarIndex: number;
  reentryExhausted: boolean;
}

/**
 * PDH/PDL + FVG state machine (settings.setupMode: fade a sweep, or follow a breakout close). Processes completed candles strictly in order; every
 * decision at candle i uses only candles 0..i, so the result never repaints. Deterministic ids make a
 * replay of the same candles produce the same sweeps, zones and signals (idempotent persistence).
 *
 * Per candle (intrabar events first, then close-confirmed events):
 *   0. trading-day reset (cancel pending, expire the previous day's zones)
 *   1. open trades: SL / TP
 *   2. pending limits: fill, invalidation, expiry
 *   3. zones without an active order: invalidation, mitigation, re-entry after TP
 *   4. sweep detection on the closed candle
 *   5. FVG detection on the closed candle, paired with an earlier sweep of the same day → signal
 */
export function runLsfEngine(input: LsfEngineInput): LsfEngineResult {
  const { symbol, settings } = input;
  const options = input.options ?? {};
  const periodSec = options.periodSec ?? LSF_SIGNAL_PERIOD_SEC;
  const spread = Math.max(0, options.spreadPoints ?? 0);
  const slippage = Math.max(0, options.slippagePoints ?? 0);
  const breakout = settings.setupMode === 'BREAKOUT';
  const typedMax = options.maxStopLossPoints && options.maxStopLossPoints > 0 ? options.maxStopLossPoints : Number.POSITIVE_INFINITY;
  const maxStop = Math.min(settings.maxStopLossPoints, typedMax);
  const fixedStop = breakout ? Math.min(settings.fixedStopPoints, maxStop) : 0;
  const factor = 10 ** priceDigits(symbol);
  const round = (value: number) => Math.round(value * factor) / factor;

  const bars = sortUniqueBars(input.bars);
  const { days, dayIndexByBar } = buildTradingDays(bars, input.d1 ?? [], settings, periodSec, options.nowSec);
  const levels: Array<LsfDayLevels | null> = days.map((_, index) => resolvePreviousDayLevels(days, index));

  const sweeps: LsfSweep[] = [];
  const fvgs: LsfFvg[] = [];
  const signals: LsfSignal[] = [];
  const skipped: LsfSkippedSetup[] = [];
  const events: LsfEvent[] = [];
  const dayStates = new Map<number, DayState>();
  const zones = new Map<string, FvgRuntime>();
  const activeByFvg = new Map<string, LsfSignal>();

  const log = (time: number, type: LsfEventType, message: string, refId?: string) => {
    events.push({ time, type, message, refId });
  };
  const dayState = (dayIndex: number): DayState => {
    let state = dayStates.get(dayIndex);
    if (!state) {
      state = { buyTrades: 0, sellTrades: 0 };
      dayStates.set(dayIndex, state);
    }
    return state;
  };
  /** One active order or open trade per side. */
  const sideBusy = (side: LsfSide) => [...activeByFvg.values()].some((signal) => signal.side === side);

  const setFvgStatus = (zone: FvgRuntime, status: LsfFvg['status'], time: number, reason: string) => {
    const { fvg } = zone;
    fvg.status = status;
    fvg.statusReason = reason;
    if (status === 'MITIGATED') fvg.mitigatedAt ??= time;
    if (status === 'INVALIDATED') fvg.invalidatedAt ??= time;
    if (status === 'EXPIRED') fvg.expiredAt ??= time;
    if (status === 'TRADED') fvg.tradedAt ??= time;
    const type: LsfEventType | null = status === 'MITIGATED'
      ? 'FVG_MITIGATED'
      : status === 'INVALIDATED'
        ? 'FVG_INVALIDATED'
        : status === 'EXPIRED'
          ? 'FVG_EXPIRED'
          : null;
    if (type) log(time, type, `${fvg.direction} FVG ${fvg.low}–${fvg.high}: ${reason}`, fvg.fvgId);
  };

  const zoneEntered = (zone: FvgRuntime, bar: PriceBar) =>
    zone.side === 'BUY' ? bar.low <= zone.fvg.high : bar.high >= zone.fvg.low;
  const closedBeyond = (zone: FvgRuntime, bar: PriceBar) =>
    zone.side === 'BUY' ? bar.close < zone.fvg.low : bar.close > zone.fvg.high;

  const limitFilled = (signal: LsfSignal, bar: PriceBar) =>
    signal.side === 'BUY' ? bar.low + spread <= signal.entry : bar.high >= signal.entry;
  const stopHit = (signal: LsfSignal, bar: PriceBar) =>
    signal.side === 'BUY' ? bar.low <= signal.stopLoss : bar.high + spread >= signal.stopLoss;
  const targetHit = (signal: LsfSignal, bar: PriceBar) =>
    signal.side === 'BUY' ? bar.high >= signal.takeProfit : bar.low + spread <= signal.takeProfit;

  const stopExitPrice = (signal: LsfSignal, bar: PriceBar) =>
    round(signal.side === 'BUY'
      ? Math.min(signal.stopLoss, bar.open) - slippage
      : Math.max(signal.stopLoss, bar.open + spread) + slippage);
  const targetExitPrice = (signal: LsfSignal, bar: PriceBar, fillBar: boolean) => {
    if (fillBar) return signal.takeProfit;
    return round(signal.side === 'BUY'
      ? Math.max(signal.takeProfit, bar.open)
      : Math.min(signal.takeProfit, bar.open + spread));
  };

  /** Records the best price reached while the trade is open (prices known to precede the exit only). */
  const trackExcursion = (signal: LsfSignal, price: number) => {
    const trade = signal.trade;
    if (!trade) return;
    const fill = signal.order.fillPrice ?? signal.entry;
    const better = signal.side === 'BUY' ? price > (trade.maxFavorablePrice ?? fill) : price < (trade.maxFavorablePrice ?? fill);
    if (trade.maxFavorablePrice === undefined || better) trade.maxFavorablePrice = round(better ? price : fill);
    trade.maxFavorablePoints = round(Math.max(0, signal.side === 'BUY' ? trade.maxFavorablePrice - fill : fill - trade.maxFavorablePrice));
    const best = trade.maxFavorablePrice;
    trade.targetsHit = signal.takeProfits.map((target) => (signal.side === 'BUY' ? best >= target : best <= target));
  };

  const closeTrade = (
    signal: LsfSignal,
    exit: 'TP' | 'SL',
    price: number,
    bar: PriceBar,
    barIndex: number,
    ambiguity: { ambiguous: boolean; resolution?: 'LTF' | 'CONSERVATIVE' },
  ) => {
    const fill = signal.order.fillPrice ?? signal.entry;
    const gain = (at: number) => round(signal.side === 'BUY' ? at - fill : fill - at);
    const parts = signal.stepAt === undefined ? undefined : { step: gain(signal.stepTarget!), rest: gain(price) };
    const points = parts ? round((parts.step + parts.rest) / 2) : gain(price);
    const breakEven = exit === 'SL' && signal.breakEvenAt !== undefined;
    trackExcursion(signal, exit === 'TP' ? signal.takeProfit : signal.order.fillPrice ?? signal.entry);
    const excursion = {
      maxFavorablePrice: signal.trade?.maxFavorablePrice,
      maxFavorablePoints: signal.trade?.maxFavorablePoints,
      targetsHit: signal.trade?.targetsHit,
    };
    signal.trade = { exit, exitTime: bar.time, exitPrice: price, points, ...ambiguity, ...(breakEven ? { breakEven } : {}), ...(parts ? { parts } : {}), ...excursion };
    activeByFvg.delete(signal.fvgId);
    log(bar.time, 'EXIT', `${signal.side} ${breakEven ? 'break-even SL' : exit} @ ${price} (${points >= 0 ? '+' : ''}${points} pts)`, signal.signalId);
    const zone = zones.get(signal.fvgId);
    if (!zone) return;
    zone.lastExit = exit;
    zone.lastExitBarIndex = barIndex;
    if (exit === 'SL' && !breakEven) {
      setFvgStatus(zone, 'INVALIDATED', bar.time, 'stop loss hit');
    } else if (dayIndexByBar[barIndex] !== zone.dayIndex) {
      setFvgStatus(zone, 'EXPIRED', bar.time, 'trading day ended');
    }
  };

  const resolveBothTouched = (
    signal: LsfSignal,
    bar: PriceBar,
    fillOnThisBar: boolean,
  ): { outcome: 'SL' | 'TP' | 'NONE'; resolution: 'LTF' | 'CONSERVATIVE' } => {
    const answer = options.ltfResolver?.({
      barTime: bar.time,
      periodSec,
      side: signal.side,
      entry: signal.entry,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      fillOnThisBar,
      spreadPoints: spread,
    }) ?? null;
    if (answer) return { outcome: answer, resolution: 'LTF' };
    return { outcome: 'SL', resolution: 'CONSERVATIVE' };
  };

  /** SL trail: the step was reached at `price`, half is closed and the stop moves to the entry. */
  const takeStep = (signal: LsfSignal, bar: PriceBar, price: number) => {
    if (signal.stepTarget === undefined || signal.stepAt !== undefined || !slTrailReached(signal.side, price, signal.stepTarget)) return;
    signal.stepAt = bar.time;
    signal.stopLoss = signal.entry;
    signal.breakEvenAt = bar.time + periodSec;
    log(signal.breakEvenAt, 'BREAK_EVEN', `${signal.side} SL trail: ${signal.stepTarget} reached, SL moved to entry ${signal.entry}`, signal.signalId);
  };

  const manageOpenTrade = (signal: LsfSignal, bar: PriceBar, barIndex: number) => {
    const sl = stopHit(signal, bar);
    const tp = targetHit(signal, bar);
    // Only the open is known to come before a stop inside this candle; otherwise the whole candle counts.
    trackExcursion(signal, sl ? bar.open : tp ? signal.takeProfit : signal.side === 'BUY' ? bar.high : bar.low);
    if (!sl) takeStep(signal, bar, signal.side === 'BUY' ? bar.high : bar.low + spread);
    if (!tp && signal.stepAt === bar.time && slTrailStepBar(signal.side, bar, signal.entry) === 'ENTRY') {
      closeTrade(signal, 'SL', signal.entry, bar, barIndex, { ambiguous: false });
      return;
    }
    if (!sl && !tp) return;
    if (sl && tp) {
      const { outcome, resolution } = resolveBothTouched(signal, bar, false);
      const exit = outcome === 'TP' ? 'TP' : 'SL';
      const price = exit === 'TP' ? targetExitPrice(signal, bar, false) : stopExitPrice(signal, bar);
      closeTrade(signal, exit, price, bar, barIndex, { ambiguous: true, resolution });
      return;
    }
    if (sl) closeTrade(signal, 'SL', stopExitPrice(signal, bar), bar, barIndex, { ambiguous: false });
    else closeTrade(signal, 'TP', targetExitPrice(signal, bar, false), bar, barIndex, { ambiguous: false });
  };

  /** Moves the stop to entry once a candle closes `breakEvenAtR` × risk in profit (decided at the close). */
  const applyBreakEven = (signal: LsfSignal, bar: PriceBar) => {
    if (settings.slTrail || !(settings.breakEvenAtR > 0) || signal.breakEvenAt !== undefined || signal.trade?.exit !== 'OPEN') return;
    const move = signal.side === 'BUY' ? bar.close - signal.entry : signal.entry - bar.close;
    if (move + 1e-9 < settings.breakEvenAtR * signal.riskPoints) return;
    signal.stopLoss = signal.entry;
    signal.breakEvenAt = bar.time + periodSec;
    log(signal.breakEvenAt, 'BREAK_EVEN', `${signal.side} SL moved to entry ${signal.entry} (+${settings.breakEvenAtR}R reached)`, signal.signalId);
  };

  /** After a fill inside this candle: SL below a BUY entry is always touched after the fill; a TP touch may predate it. */
  const manageFillBar = (signal: LsfSignal, bar: PriceBar, barIndex: number) => {
    const sl = stopHit(signal, bar);
    const tp = targetHit(signal, bar);
    // The fill candle's extreme may come before the fill: only its close is known to follow it.
    if (!sl) trackExcursion(signal, bar.close);
    if (!sl && !tp) {
      takeStep(signal, bar, signal.side === 'BUY' ? bar.close : bar.close + spread);
      return;
    }
    if (sl && !tp) {
      closeTrade(signal, 'SL', stopExitPrice(signal, bar), bar, barIndex, { ambiguous: false });
      return;
    }
    const answer = options.ltfResolver?.({
      barTime: bar.time,
      periodSec,
      side: signal.side,
      entry: signal.entry,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      fillOnThisBar: true,
      spreadPoints: spread,
    }) ?? null;
    if (answer === 'TP') {
      closeTrade(signal, 'TP', targetExitPrice(signal, bar, true), bar, barIndex, { ambiguous: true, resolution: 'LTF' });
    } else if (answer === 'SL' || (answer === 'NONE' && sl)) {
      closeTrade(signal, 'SL', stopExitPrice(signal, bar), bar, barIndex, { ambiguous: sl && tp, resolution: 'LTF' });
    } else if (answer === null && sl) {
      closeTrade(signal, 'SL', stopExitPrice(signal, bar), bar, barIndex, { ambiguous: true, resolution: 'CONSERVATIVE' });
    } else if (answer === null && signal.trade) {
      // TP touched on the fill candle but its order versus the fill is unknown: keep the trade open.
      signal.trade.ambiguous = true;
      signal.trade.resolution = 'CONSERVATIVE';
      takeStep(signal, bar, signal.side === 'BUY' ? bar.close : bar.close + spread);
    }
  };

  const managePending = (signal: LsfSignal, bar: PriceBar, barIndex: number) => {
    const zone = zones.get(signal.fvgId);
    signal.order.candlesElapsed = barIndex - signal.createdBarIndex;
    if (limitFilled(signal, bar)) {
      const fillPrice = round(signal.side === 'BUY'
        ? Math.min(signal.entry, bar.open + spread)
        : Math.max(signal.entry, bar.open));
      signal.order.status = 'FILLED';
      signal.order.filledAt = bar.time;
      signal.order.fillPrice = fillPrice;
      if (fixedStop) {
        // A gap can fill better than the limit: keep the distance exact from the real fill.
        signal.stopLoss = round(signal.side === 'BUY' ? fillPrice - fixedStop : fillPrice + fixedStop);
        signal.initialStopLoss = signal.stopLoss;
      }
      signal.filledBarIndex = barIndex;
      signal.trade = { exit: 'OPEN', ambiguous: false };
      const fillDay = dayState(zone?.dayIndex ?? dayIndexByBar[barIndex]);
      if (signal.side === 'BUY') fillDay.buyTrades += 1;
      else fillDay.sellTrades += 1;
      log(bar.time, 'FILL', `${signal.side} limit filled @ ${fillPrice}`, signal.signalId);
      if (zone) setFvgStatus(zone, 'TRADED', bar.time, 'limit order filled');
      manageFillBar(signal, bar, barIndex);
      applyBreakEven(signal, bar);
      return;
    }
    if (zone && zone.fvg.status === 'ACTIVE' && zoneEntered(zone, bar)) {
      setFvgStatus(zone, 'MITIGATED', bar.time, 'price entered the zone');
    }
    if (zone && closedBeyond(zone, bar)) {
      cancelOrder(signal, bar.time, 'CANCELLED', 'FVG invalidated before entry');
      setFvgStatus(zone, 'INVALIDATED', bar.time, 'candle closed beyond the zone before entry');
      return;
    }
    if (signal.order.candlesElapsed >= settings.pendingExpiryCandles) {
      cancelOrder(signal, bar.time, 'EXPIRED', `no fill within ${settings.pendingExpiryCandles} candles`);
      if (zone) setFvgStatus(zone, 'EXPIRED', bar.time, 'pending order expired');
    }
  };

  const cancelOrder = (signal: LsfSignal, time: number, status: 'CANCELLED' | 'EXPIRED', reason: string) => {
    signal.order.status = status;
    signal.order.closedAt = time;
    signal.order.reason = reason;
    activeByFvg.delete(signal.fvgId);
    log(time, status === 'EXPIRED' ? 'ORDER_EXPIRED' : 'ORDER_CANCELLED', `${signal.side} limit ${status.toLowerCase()}: ${reason}`, signal.signalId);
  };

  const onDayReset = (time: number, dayIndex: number) => {
    log(time, 'DAY_RESET', `Trading day ${days[dayIndex].key} started`);
    for (const signal of [...activeByFvg.values()]) {
      if (signal.order.status === 'PENDING' && settings.cancelPendingAtDayReset) {
        cancelOrder(signal, time, 'CANCELLED', 'trading day reset');
      }
    }
    for (const zone of zones.values()) {
      if (zone.dayIndex === dayIndex) continue;
      if (zone.fvg.status === 'INVALIDATED' || zone.fvg.status === 'EXPIRED') continue;
      if (activeByFvg.has(zone.fvg.fvgId)) continue;
      setFvgStatus(zone, 'EXPIRED', time, 'trading day ended');
    }
  };

  const skip = (time: number, side: LsfSide, reason: LsfSkipReason, detail: string, fvgId?: string) => {
    skipped.push({ time, side, fvgId, reason, detail });
    log(time, 'SKIP', `${side} setup skipped (${reason}): ${detail}`, fvgId);
  };

  /** Validates the setup and creates a signal with a pending limit order at the close of `barIndex`. */
  const trySignal = (zone: FvgRuntime, barIndex: number, level: LsfDayLevels, reentry: boolean): LsfSignal | LsfSkipReason => {
    const bar = bars[barIndex];
    const closeTime = bar.time + periodSec;
    const { fvg, side } = zone;
    const state = dayState(zone.dayIndex);
    const entry = round(side === 'BUY' ? fvg.high : fvg.low);
    let stopLoss = fixedStop
      ? round(side === 'BUY' ? entry - fixedStop : entry + fixedStop)
      : round(side === 'BUY' ? fvg.low : fvg.high);
    const pdTarget = round(side === 'BUY' ? level.pdh : level.pdl);

    // A breakout trades away from PDH/PDL, so those levels are not its target.
    if (!breakout && (side === 'BUY' ? !(pdTarget > entry) : !(pdTarget < entry))) {
      return 'TP_NOT_BEYOND_ENTRY';
    }
    const limit = side === 'BUY' ? settings.maxBuySetupsPerDay : settings.maxSellSetupsPerDay;
    const used = side === 'BUY' ? state.buyTrades : state.sellTrades;
    if (used >= limit) return 'DAILY_LIMIT';
    if (sideBusy(side)) return 'SIDE_BUSY';
    let stopClamped = false;
    if (!fixedStop && Math.abs(entry - stopLoss) > maxStop + 1e-9) {
      if (settings.oversizedStopAction === 'SKIP') return 'STOP_TOO_WIDE';
      stopLoss = round(side === 'BUY' ? entry - maxStop : entry + maxStop);
      stopClamped = true;
    }
    const riskPoints = round(Math.abs(entry - stopLoss));
    if (!(riskPoints > 0)) return 'STOP_TOO_WIDE';
    // Fib 100%: the day's high (BUY) / low (SELL) so far, else PDH/PDL when that is not beyond the entry.
    const dayExtreme = side === 'BUY' ? state.high : state.low;
    const anchor = settings.fibAnchor === 'DAY' && dayExtreme !== undefined
      && (side === 'BUY' ? dayExtreme > entry : dayExtreme < entry)
      && (side === 'BUY' ? dayExtreme < pdTarget : dayExtreme > pdTarget)
      ? round(dayExtreme)
      : pdTarget;
    // TP1–TP4: Fib retracement of the leg anchor (0) ↔ FVG entry (1), optionally capped at entry ± N×risk.
    const multiple = settings.takeProfitRewardMultiple;
    const rTarget = multiple > 0 ? round(side === 'BUY' ? entry + multiple * riskPoints : entry - multiple * riskPoints) : null;
    let capped = false;
    const takeProfits = breakout ? settings.targetPoints.map(
      (points) => round(side === 'BUY' ? entry + points : entry - points),
    ) : settings.fibTargets.map((ratio) => {
      const fib = round(anchor + ratio * (entry - anchor));
      if (rTarget !== null && (side === 'BUY' ? rTarget < fib : rTarget > fib)) {
        capped = true;
        return rTarget;
      }
      return fib;
    });
    const takeProfit = takeProfits[Math.min(settings.exitTarget, takeProfits.length) - 1];
    const useR = capped && takeProfit === rTarget;
    if (side === 'BUY' ? !(takeProfit > entry) : !(takeProfit < entry)) return 'TP_NOT_BEYOND_ENTRY';
    const rewardPoints = round(Math.abs(takeProfit - entry));
    const rewardRisk = Math.round((rewardPoints / riskPoints) * 100) / 100;
    if (settings.minRewardRisk > 0 && rewardRisk < settings.minRewardRisk) return 'RR_TOO_LOW';

    const sequence = reentry ? zone.sequence + 1 : 0;
    const signal: LsfSignal = {
      signalId: `${fvg.fvgId}:${sequence}`,
      fvgId: fvg.fvgId,
      sweepId: fvg.sweepId,
      side,
      dayKey: fvg.dayKey,
      sequence,
      entry,
      stopLoss,
      takeProfit,
      riskPoints,
      rewardPoints,
      rewardRisk,
      stopClamped,
      takeProfits,
      takeProfitSource: breakout ? 'POINTS' : useR ? 'R_MULTIPLE' : 'FIB',
      initialStopLoss: stopLoss,
      ...(settings.slTrail ? { stepTarget: slTrailStep(symbol, entry, takeProfits[0], takeProfit) } : {}),
      createdAt: closeTime,
      createdBarIndex: barIndex,
      order: { status: 'PENDING', createdAt: closeTime, candlesElapsed: 0 },
    };
    zone.sequence = sequence;
    signals.push(signal);
    activeByFvg.set(fvg.fvgId, signal);
    log(
      closeTime,
      'SIGNAL',
      `${side} limit ${entry} SL ${stopLoss}${stopClamped ? ' (clamped)' : ''} TP${settings.exitTarget} ${takeProfit}${useR ? ` (${multiple}R)` : ''} [${takeProfits.map((price, k) => `TP${k + 1} ${price}`).join(' · ')}] (R:R ${rewardRisk})${reentry ? ' re-entry' : ''}`,
      signal.signalId,
    );
    return signal;
  };

  const skipDetail = (reason: LsfSkipReason, zone: FvgRuntime, level: LsfDayLevels): string => {
    switch (reason) {
      case 'TP_NOT_BEYOND_ENTRY':
        return zone.side === 'BUY' ? `PDH ${level.pdh} is not above entry ${zone.fvg.high}` : `PDL ${level.pdl} is not below entry ${zone.fvg.low}`;
      case 'DAILY_LIMIT':
        return `daily ${zone.side} trade limit reached`;
      case 'SIDE_BUSY':
        return `another ${zone.side} order or trade is active`;
      case 'STOP_TOO_WIDE':
        return `stop ${Math.abs(zone.fvg.high - zone.fvg.low).toFixed(2)} pts exceeds max ${maxStop}`;
      case 'RR_TOO_LOW':
        return `reward/risk below ${settings.minRewardRisk}`;
      case 'MIN_FVG_SIZE':
        return `gap smaller than ${settings.minFvgPoints} pts`;
    }
  };

  let previousDay = -1;
  for (let i = 0; i < bars.length; i += 1) {
    const dayIndex = dayIndexByBar[i];
    if (dayIndex < 0) continue;
    const bar = bars[i];
    const closeTime = bar.time + periodSec;
    if (dayIndex !== previousDay) {
      if (previousDay >= 0) onDayReset(bar.time, dayIndex);
      previousDay = dayIndex;
    }
    const level = levels[dayIndex];

    // 1. Open trades filled on earlier candles.
    for (const signal of [...activeByFvg.values()]) {
      if (signal.order.status === 'FILLED' && signal.trade?.exit === 'OPEN' && (signal.filledBarIndex ?? i) < i) {
        manageOpenTrade(signal, bar, i);
        applyBreakEven(signal, bar);
      }
    }
    // 2. Pending limits created on earlier candles (never filled on the candle that created them).
    for (const signal of [...activeByFvg.values()]) {
      if (signal.order.status === 'PENDING' && signal.createdBarIndex < i) managePending(signal, bar, i);
    }
    // 3. Zones without an active order.
    for (const zone of zones.values()) {
      const { fvg } = zone;
      if (fvg.barIndex >= i || activeByFvg.has(fvg.fvgId)) continue;
      if (fvg.status !== 'ACTIVE' && fvg.status !== 'MITIGATED' && fvg.status !== 'TRADED') continue;
      if (closedBeyond(zone, bar)) {
        setFvgStatus(zone, 'INVALIDATED', bar.time, 'candle closed beyond the zone');
        continue;
      }
      if (fvg.status === 'ACTIVE' && zoneEntered(zone, bar)) {
        setFvgStatus(zone, 'MITIGATED', bar.time, 'price entered the zone');
      }
      const canReenter = fvg.status === 'TRADED'
        && settings.allowReentryAfterTp
        && zone.lastExit === 'TP'
        && !zone.reentryExhausted
        && i > zone.lastExitBarIndex
        && zone.dayIndex === dayIndex
        && level !== null
        && (zone.side === 'BUY' ? bar.close > fvg.high : bar.close < fvg.low);
      if (canReenter && level) {
        const result = trySignal(zone, i, level, true);
        if (typeof result === 'string' && result !== 'SIDE_BUSY') {
          zone.reentryExhausted = true;
          skip(closeTime, zone.side, result, `re-entry: ${skipDetail(result, zone, level)}`, fvg.fvgId);
        }
      }
    }

    if (!level) continue;
    const state = dayState(dayIndex);
    state.high = state.high === undefined ? bar.high : Math.max(state.high, bar.high);
    state.low = state.low === undefined ? bar.low : Math.min(state.low, bar.low);

    // 4. Sweeps (first per direction per day), confirmed at candle close.
    const recordSweep = (direction: LsfSweepDirection) => {
      const levelPrice = direction === 'PDH' ? level.pdh : level.pdl;
      const extreme = direction === 'PDH' ? bar.high : bar.low;
      const sweep: LsfSweep = {
        sweepId: `${breakout ? 'BRK' : 'SWP'}:${symbol}:${direction}:${bar.time}`,
        ...(breakout ? { kind: 'BREAKOUT' as const } : {}),
        direction,
        dayKey: level.dayKey,
        level: levelPrice,
        wickExtreme: extreme,
        sweepPrice: extreme,
        penetration: round(Math.abs(extreme - levelPrice)),
        candleTime: bar.time,
        confirmedAt: closeTime,
        barIndex: i,
      };
      sweeps.push(sweep);
      if (direction === 'PDH') state.pdh = sweep;
      else state.pdl = sweep;
      log(closeTime, 'SWEEP', breakout ? `${direction} ${levelPrice} broken, close ${bar.close}` : `${direction} ${levelPrice} swept, wick ${extreme}`, sweep.sweepId);
    };
    const pdhTaken = breakout ? isPdhBreakout(bar, level.pdh) : isPdhSweep(bar, level.pdh);
    const pdlTaken = breakout ? isPdlBreakout(bar, level.pdl) : isPdlSweep(bar, level.pdl);
    if (!state.pdh && pdhTaken) recordSweep('PDH');
    if (!state.pdl && pdlTaken) recordSweep('PDL');

    // 5. FVG confirmed by this candle; all three candles must be at or after the sweep candle.
    const gap = detectFvgAt(bars, i);
    if (!gap) continue;
    const side: LsfSide = gap.direction === 'BULLISH' ? 'BUY' : 'SELL';
    // Sweep: PDL → BUY, PDH → SELL. Breakout: PDH → BUY, PDL → SELL.
    const sweep = (side === 'BUY') === breakout ? state.pdh : state.pdl;
    if (!sweep || i - 2 < sweep.barIndex || dayIndexByBar[i - 2] !== dayIndex) continue;
    // Own id prefix, so the two strategies never share order records for the same gap.
    const fvgId = `${breakout ? 'BRKFVG' : 'FVG'}:${symbol}:${gap.direction}:${bar.time}`;
    if (gap.high - gap.low < settings.minFvgPoints) {
      skip(closeTime, side, 'MIN_FVG_SIZE', `gap ${(gap.high - gap.low).toFixed(2)} pts`, fvgId);
      continue;
    }
    const fvg: LsfFvg = {
      fvgId,
      direction: gap.direction,
      sweepId: sweep.sweepId,
      dayKey: level.dayKey,
      high: round(gap.high),
      low: round(gap.low),
      firstCandleTime: bars[i - 2].time,
      createdTime: bar.time,
      confirmedAt: closeTime,
      barIndex: i,
      status: 'ACTIVE',
    };
    const zone: FvgRuntime = { fvg, side, dayIndex, sequence: 0, lastExitBarIndex: -1, reentryExhausted: false };
    fvgs.push(fvg);
    zones.set(fvgId, zone);
    log(closeTime, 'FVG', `${gap.direction} FVG ${fvg.low}–${fvg.high} after ${sweep.direction} ${breakout ? 'breakout' : 'sweep'}`, fvgId);
    const result = trySignal(zone, i, level, false);
    if (typeof result === 'string') {
      fvg.blockedReason = result;
      skip(closeTime, side, result, skipDetail(result, zone, level), fvgId);
    }
  }

  return { symbol, periodSec, days, levels, sweeps, fvgs, signals, skipped, events };
}
