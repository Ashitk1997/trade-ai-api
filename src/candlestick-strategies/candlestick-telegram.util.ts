import { CandlestickSignalRecord } from './schemas/candlestick-signal.schema';

export function formatCandlestickAlert(signal: Pick<
CandlestickSignalRecord,
| 'strategyId'
| 'strategyName'
| 'symbol'
| 'timeframe'
| 'signalType'
| 'entryPrice'
| 'patternHigh'
| 'patternLow'
| 'stopLoss'
| 'slBufferPips'
| 'rrTarget'
| 'swingTarget'
| 'finalTakeProfit'
| 'selectedTpType'
| 'actualRiskReward'
| 'status'
| 'signalTime'
>, event: 'SIGNAL' | 'PATTERN' | 'CONFIRMED' | 'ENTRY' | 'TP' | 'SL' | 'EXPIRED' | 'INVALIDATED'): string {
  const ist = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(signal.signalTime * 1000));

  const swingLabel = signal.signalType === 'BUY' ? 'Previous Swing High' : 'Previous Swing Low';
  const header = event === 'SIGNAL' || event === 'CONFIRMED' || event === 'ENTRY'
    ? `${signal.strategyName.toUpperCase()}`
    : `${signal.strategyName.toUpperCase()} · ${event}`;

  const lines = [
    header,
    `Strategy ID: ${signal.strategyId}`,
    `Symbol: ${signal.symbol}`,
    `Timeframe: ${signal.timeframe}`,
    `Signal: ${signal.signalType}`,
    `Entry: ${signal.entryPrice}`,
  ];

  if (signal.signalType === 'BUY') {
    lines.push(`Pattern Low: ${signal.patternLow}`);
  } else {
    lines.push(`Pattern High: ${signal.patternHigh}`);
  }

  lines.push(
    `Stop Loss: ${signal.stopLoss}`,
    `SL Buffer: ${signal.slBufferPips} Pips`,
    `RR Target: ${signal.rrTarget}`,
    `${swingLabel}: ${signal.swingTarget ?? 'N/A'}`,
    `Final TP: ${signal.finalTakeProfit}`,
    `Selected TP Type: ${signal.selectedTpType}`,
    `Actual RR: ${signal.actualRiskReward ?? 'N/A'}`,
    `Status: ${signal.status.replace(/_/g, ' ')}`,
    `Date & Time (IST): ${ist}`,
  );

  return lines.join('\n');
}