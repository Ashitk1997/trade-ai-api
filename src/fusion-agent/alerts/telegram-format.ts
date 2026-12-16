import { formatPriceString } from '../../candlestick-strategies/core/pip-calculation.util';
import { fusionRiskPips } from '../common/fusion-levels.util';
import { SymbolFusionResult } from '../sentiment/fusion.service';
import type { MarketBiasSummary } from '../sentiment/market-bias.util';
import { fusionStrategyDisplayName, fusionStrategySourceCaption } from '../common/strategy-display.util';

const BAR = '━━━━━━━━━━━━━━━━━━━━';

const DISCLAIMER = [
  '⚠️  DISCLAIMER',
  'Not SEBI registered. Educational only — not investment advice.',
  'Trading involves risk. No guaranteed profits. Trade at your own risk.',
  'We are not responsible for losses. No refund policy.',
].join('\n');

function formatPrice(symbol: string, value?: number): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return formatPriceString(symbol, value);
}

/** Alert title = that strategy’s name (journal / AI / fusion), not generic product labels. */
function strategyAlertTitle(result: SymbolFusionResult): string {
  const name = fusionStrategyDisplayName(result);
  if (name) {
    const label = result.signalStrategySource === 'journal' ? 'STRATEGY: ' : '';
    return `📊  ${label}${name.toUpperCase()}`;
  }
  return `📊  ${result.symbol}  ·  ${result.timeframe}`;
}

export function formatMarketBiasTelegram(bias: MarketBiasSummary): string {
  const emoji = bias.bias === 'BULLISH' ? '🟢' : bias.bias === 'BEARISH' ? '🔴' : '⚪';
  const lean =
    bias.buyCount === 0 && bias.sellCount === 0 && bias.scoreLean !== 'NEUTRAL'
      ? ` · lean ${bias.scoreLean}`
      : '';
  const closestMr = bias.closestToSignal
    ? `पुढे लक्ष: ${bias.closestToSignal.symbol} ${bias.closestToSignal.timeframe} → ${bias.closestToSignal.neededSide} (score ${bias.closestToSignal.finalScore.toFixed(1)}, अजून ${bias.closestToSignal.pointsAway} अंक)`
    : '';
  const topWaits =
    bias.waitRows?.length && bias.buyCount === 0 && bias.sellCount === 0
      ? bias.waitRows
          .slice(0, 4)
          .map((r) => `${r.symbol} ${r.timeframe}: ${r.finalScore.toFixed(1)}`)
          .join(' · ')
      : '';

  const activeLine = (side: 'BUY' | 'SELL') => {
    const rows = (bias.activeSignals ?? []).filter((r) => r.side === side);
    return rows.length
      ? `${side === 'BUY' ? '🟢' : '🔴'} ${side} चालू: ${rows.map((r) => `${r.symbol} ${r.timeframe} (${r.finalScore.toFixed(1)})`).join(', ')}`
      : '';
  };

  return [
    `${emoji}  FUSION MARKET GUIDE${lean}`,
    BAR,
    `BUY ${bias.buyCount} · SELL ${bias.sellCount} · WAIT ${bias.waitCount} (alert needs ±${bias.minScoreForAlert})`,
    activeLine('BUY'),
    activeLine('SELL'),
    bias.label_mr,
    '',
    `📌 काय करावे: ${bias.action_mr}`,
    closestMr,
    topWaits ? `Scores: ${topWaits}` : '',
    BAR,
    istTimeLabel(),
  ]
    .filter(Boolean)
    .join('\n');
}

function marketBiasHeader(bias?: MarketBiasSummary): string[] {
  if (!bias) return [];
  const emoji = bias.bias === 'BULLISH' ? '🟢' : bias.bias === 'BEARISH' ? '🔴' : '⚪';
  const watch = bias.closestToSignal
    ? ` · watch ${bias.closestToSignal.symbol} ${bias.closestToSignal.timeframe}→${bias.closestToSignal.neededSide}`
    : '';
  return [`💡 ${bias.action_mr}`, `🌍 ${emoji} BUY ${bias.buyCount} / SELL ${bias.sellCount}${watch}`, ''];
}

function istTimeLabel(): string {
  const t = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  return `🕐  ${t}  ·  IST`;
}

export function formatScalpTradeMessage(
  result: SymbolFusionResult,
  marketPulse?: string,
  marketBias?: MarketBiasSummary,
): string {
  const side = result.decision ?? 'WAIT';
  const sideEmoji = side === 'BUY' ? '🟢' : side === 'SELL' ? '🔴' : '⚪';
  const entry = formatPrice(result.symbol, result.entry);
  const sl = formatPrice(result.symbol, result.sl);
  const tp1 = formatPrice(result.symbol, result.tp1);
  const tp2 = formatPrice(result.symbol, result.tp2);
  const tp3 = formatPrice(result.symbol, result.tp3);
  const riskPips = fusionRiskPips(result.symbol, result.entry, result.sl);

  const blocks: string[] = [
    ...marketBiasHeader(marketBias),
    strategyAlertTitle(result),
    BAR,
    '',
    `#${result.symbol}  ${sideEmoji}  ${side}  ${entry}`,
    `Timeframe: ${result.timeframe}`,
    ...(fusionStrategySourceCaption(result)
      ? [`${fusionStrategySourceCaption(result)}`]
      : []),
    '',
    `Stop Loss       ${sl}  ❌`,
    ...(riskPips != null ? [`Risk (pips)     ${riskPips}`] : []),
    '',
    BAR,
    '🎯  TARGETS',
    BAR,
    '',
    `TP①  ${tp1}`,
    '',
    `TP②  ${tp2}`,
    '',
    `TP③  ${tp3}`,
    '',
    BAR,
    `Scores T/N/S: ${result.technicalScore.toFixed(1)} / ${result.newsScore.toFixed(1)} / ${result.socialScore.toFixed(1)}`,
  ];

  if (result.socialDetail) blocks.push(`Social: ${result.socialDetail}`);
  if (marketPulse) blocks.push(`Market: ${marketPulse}`);
  if (result.pulseSummary) blocks.push(result.pulseSummary);

  blocks.push(BAR, istTimeLabel(), BAR, '', DISCLAIMER);

  return blocks.filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== '')).join('\n').slice(0, 4000);
}