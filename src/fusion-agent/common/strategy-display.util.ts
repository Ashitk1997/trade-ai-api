import type { SymbolFusionResult } from '../sentiment/fusion.service';

export function fusionStrategyDisplayName(
  result: Pick<SymbolFusionResult, 'signalStrategy' | 'learnedStrategy'>,
): string | null {
  const raw = result.signalStrategy?.trim() || result.learnedStrategy?.trim();
  if (!raw) return null;
  if (raw === 'FUSION_BULLISH') return 'Fusion Bullish (T+N+S)';
  if (raw === 'FUSION_BEARISH') return 'Fusion Bearish (T+N+S)';
  return raw.replace(/_/g, ' ');
}

export function fusionStrategySourceCaption(
  result: Pick<
    SymbolFusionResult,
    'signalStrategySource' | 'learnedStrategyCount' | 'learnedStrategyNote'
  >,
): string | null {
  if (result.signalStrategySource === 'journal') {
    const n = result.learnedStrategyCount ?? 1;
    return `Journal study · ${n}×${result.learnedStrategyNote ? ` · ${result.learnedStrategyNote}` : ''}`;
  }
  if (result.signalStrategySource === 'ai') return 'AI chart pattern';
  if (result.signalStrategySource === 'fusion') return 'Fusion technical + news + social';
  return result.learnedStrategyNote ?? null;
}