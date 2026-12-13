import { formatCandlestickAlert } from '../candlestick-strategies/candlestick-telegram.util';
import { IndiaCandlestickSignalRecord } from './schemas/india-candlestick-signal.schema';
import { formatItmOptionsAlertBlock } from './india-itm-options.util';

export type IndiaTelegramFormatOptions = {
  optionsItmAlerts?: boolean;
  optionStrikeStep?: number;
};

export function formatIndiaCandlestickTelegram(
  signal: IndiaCandlestickSignalRecord,
  event: Parameters<typeof formatCandlestickAlert>[1],
  opts?: IndiaTelegramFormatOptions,
): string {
  const base = formatCandlestickAlert(signal, event)
    .replace(/ Pips/g, ' pts')
    .replace(/Pips/g, 'pts');

  const indexLine = `🇮🇳 INDIA · ${signal.symbol} (${signal.instrumentKey})`;
  const parts = [indexLine, base];

  const itmOn = opts?.optionsItmAlerts !== false;
  if (itmOn && (event === 'CONFIRMED' || event === 'ENTRY' || event === 'SIGNAL')) {
    const spot =
      event === 'ENTRY' && signal.entryPrice
        ? signal.entryPrice
        : signal.entryPrice;
    parts.push(
      formatItmOptionsAlertBlock(
        signal.symbol,
        spot,
        signal.signalType,
        opts?.optionStrikeStep,
      ),
    );
  }

  if (itmOn && (event === 'TP' || event === 'SL')) {
    parts.push(
      event === 'TP'
        ? '📋 ITM options: book profit / trail on your CE/PE position.'
        : '📋 ITM options: exit CE/PE per your risk — index SL hit.',
    );
  }

  return parts.join('\n');
}