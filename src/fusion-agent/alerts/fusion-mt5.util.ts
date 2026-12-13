import { Types } from 'mongoose';
import type { AlertSettingsDoc } from '../settings/schemas/alert-settings.schema';
import type { SymbolFusionResult } from '../sentiment/fusion.service';
import type { StandardizedTelegramSignal } from '../../telegram-group-signals/telegram-group-signal.types';
import type { TelegramAutoTradeTarget } from '../../telegram-group-signals/telegram-auto-trade-targets.util';
import { fusionAiProfitProtect } from '../common/fusion-ai-profit-protect';
import type { TelegramIngestedSignalDocument } from '../../telegram-group-signals/schemas/telegram-ingested-signal.schema';

export function fusionMessageId(alertId: string): number {
  const slice = alertId.replace(/[^\da-f]/gi, '').slice(-8) || '1';
  const n = parseInt(slice, 16);
  return Number.isFinite(n) && n > 0 ? n % 2_000_000_000 : 1;
}

export function fusionResultToSignal(
  result: SymbolFusionResult,
  alertId: string,
): StandardizedTelegramSignal | null {
  if (result.decision !== 'BUY' && result.decision !== 'SELL') return null;
  const entry = result.entry;
  const sl = result.sl;
  if (entry == null || sl == null || !(sl > 0)) return null;
  const tps = [result.tp1, result.tp2, result.tp3]
    .filter((p): p is number => p != null && p > 0)
    .map((price, i) => ({ target: i + 1, price }));
  const now = Date.now();
  return {
    symbol: result.symbol,
    direction: result.decision,
    entry: { type: 'FIXED', price: entry, low: null, high: null },
    targets: tps,
    stopLoss: sl,
    source: {
      type: 'TELEGRAM',
      groupId: 'fusion-agent',
      groupName: 'Fusion AI Agent',
      messageId: fusionMessageId(alertId),
      senderId: 'fusion',
      messageTimestamp: now,
    },
    status: 'NOTIFIED',
    rawMessage: result.pulseSummary ?? '',
    ingestKind: 'live',
  };
}

export function resolveFusionMt5Targets(settings: AlertSettingsDoc): TelegramAutoTradeTarget[] {
  const rows = settings.mt5AutoTradeAccounts ?? [];
  const seen = new Set<string>();
  const targets: TelegramAutoTradeTarget[] = [];
  for (const row of rows) {
    if (!row?.accountId) continue;
    const accountId = String(row.accountId);
    if (seen.has(accountId)) continue;
    seen.add(accountId);
    const vol = Math.min(100, Math.max(0.01, row.volume ?? 0.01));
    targets.push({
      accountId,
      volume: vol,
      profitProtect: fusionAiProfitProtect(row.profitProtect),
    });
  }
  return targets;
}

export function fusionPseudoTelegramLink(settings: AlertSettingsDoc) {
  const omitTp = settings.mt5AutoTradeOmitTakeProfit !== false;
  return {
    ownerId: new Types.ObjectId(settings.ownerId),
    autoTradeEnabled: Boolean(settings.mt5AutoTradeEnabled),
    /** Align profit-protect monitor with broker orders that omit TP (ladder / peak book). */
    autoTradeTrailSlEnabled: omitTp,
    autoTradeAccounts: (settings.mt5AutoTradeAccounts ?? []).map(r => ({
      accountId: r.accountId,
      volume: r.volume,
      profitProtect: fusionAiProfitProtect(r.profitProtect),
    })),
    autoTradeOmitTakeProfit: omitTp,
    autoTradeEntryTolerancePoints: settings.mt5AutoTradeEntryTolerancePoints ?? 3,
  };
}

/** Payload for TG profit-protect runner from a stored Fusion alert. */
export function fusionAlertToProfitPayload(doc: {
  symbol?: string;
  decision?: string;
  sl?: number;
  signalSl?: number;
  entry?: number;
  signalEntry?: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
  signalTp1?: number;
  signalTp2?: number;
  signalTp3?: number;
}): NonNullable<TelegramIngestedSignalDocument['payload']> | null {
  const direction = doc.decision;
  if (direction !== 'BUY' && direction !== 'SELL') return null;
  const symbol = doc.symbol?.trim();
  if (!symbol) return null;
  const sl = doc.sl ?? doc.signalSl;
  if (!(sl != null && sl > 0)) return null;
  const entryPx = doc.entry ?? doc.signalEntry;
  const tps = [doc.tp1 ?? doc.signalTp1, doc.tp2 ?? doc.signalTp2, doc.tp3 ?? doc.signalTp3]
    .map((price, i) => (price != null && price > 0 ? { target: i + 1, price } : null))
    .filter((row): row is { target: number; price: number } => row !== null);
  return {
    symbol,
    direction,
    stopLoss: sl,
    entry:
      entryPx != null && entryPx > 0
        ? { type: 'FIXED', price: entryPx, low: null, high: null }
        : { type: 'FIXED', price: null, low: null, high: null },
    targets: tps,
    status: 'NOTIFIED',
  } as NonNullable<TelegramIngestedSignalDocument['payload']>;
}