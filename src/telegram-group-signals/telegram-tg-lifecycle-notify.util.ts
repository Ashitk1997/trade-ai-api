import {
  buildTgManualCloseVoice,
  buildTgOrderPlacedVoice,
  buildTgProfitBookVoice,
  buildTgReEntryVoice,
  buildTgSlHitVoice,
  buildTgTargetCompleteVoice,
  buildTgTrailSlVoiceSimple,
  voiceSymbolLabel,
} from '../notifications/push-voice-alert.script';

export function formatTgOrderPlacedNotification(input: {
  symbol: string;
  direction: 'BUY' | 'SELL';
  ticket: number;
  pending: boolean;
  volume: number;
}): { title: string; body: string; voiceSpeech: string } {
  const sym = voiceSymbolLabel(input.symbol);
  const title = `TG · order placed`;
  const body = `Telegram order place zali ahe · ${sym} ${input.direction} · ticket ${input.ticket}`;
  return {
    title,
    body,
    voiceSpeech: buildTgOrderPlacedVoice(
      input.symbol,
      input.direction,
      input.ticket,
      input.pending,
      input.volume,
    ),
  };
}

export function formatTgTrailSlNotification(input: {
  symbol: string;
  slPrice: number;
}): { title: string; body: string; voiceSpeech: string } {
  const sym = voiceSymbolLabel(input.symbol);
  const title = `${sym} · SL trail`;
  const body = `Stop Loss ${input.slPrice} la trail zala ahe`;
  return {
    title,
    body,
    voiceSpeech: buildTgTrailSlVoiceSimple(input.symbol, input.slPrice),
  };
}

export function formatTgTargetLadderNotification(input: {
  symbol: string;
  targetNum: 1 | 2;
  targetPrice: number;
  lotsClosed: number;
  lotsOpen?: number;
}): { title: string; body: string; voiceSpeech: string } {
  const sym = voiceSymbolLabel(input.symbol);
  const title = `${sym} · Target ${input.targetNum} partial`;
  const tail =
    input.lotsOpen !== undefined && input.lotsOpen > 0.009
      ? ` · ${input.lotsClosed} lots closed · ${input.lotsOpen} open`
      : ` · ${input.lotsClosed} lots closed`;
  const body = `Target ${input.targetNum} ${input.targetPrice}${tail}`;
  return {
    title,
    body,
    voiceSpeech: `${sym} Target ${input.targetNum} partial close. ${input.lotsClosed} lots.`,
  };
}

/** SL trail at TP1: what happened to the lot and where the SL is. */
export function formatTgSlTrailNotification(input: { symbol: string; step: number; entry: number; lotsClosed: number; failed?: boolean }): {
  title: string; body: string; voiceSpeech: string;
} {
  const sym = voiceSymbolLabel(input.symbol);
  const did = input.failed
    ? 'half could not be closed'
    : input.lotsClosed > 0 ? `${input.lotsClosed} lots closed` : 'the lot cannot be halved, so all of it is held';
  return {
    title: `${sym} · TP1 reached`,
    body: `TP1 ${input.step} · ${did} · SL moves to the entry ${input.entry}`,
    voiceSpeech: `${sym} TP 1 reached. Stop loss moves to entry.`,
  };
}

export function formatTgTargetCompleteNotification(input: {
  symbol: string;
  targetNum: 1 | 2 | 3;
  targetPrice: number;
}): { title: string; body: string; voiceSpeech: string } {
  const sym = voiceSymbolLabel(input.symbol);
  const title = `${sym} · Target ${input.targetNum}`;
  const body = `Target ${input.targetNum} ${input.targetPrice} la complete zale ahe`;
  return {
    title,
    body,
    voiceSpeech: buildTgTargetCompleteVoice(sym, input.targetNum, input.targetPrice),
  };
}

export function formatTgSlHitNotification(input: {
  symbol: string;
  slPrice: number;
}): { title: string; body: string; voiceSpeech: string } {
  const sym = voiceSymbolLabel(input.symbol);
  const title = `${sym} · SL hit`;
  const body = `Stop Loss ${input.slPrice} la hit zala ahe`;
  return {
    title,
    body,
    voiceSpeech: buildTgSlHitVoice(sym, input.slPrice),
  };
}

export function formatTgProfitBookNotification(input: {
  symbol: string;
  direction: 'BUY' | 'SELL';
  bookPct: number;
  bookVolumePct?: number;
  fullCloseRetracePct?: number;
  peakPrice: number;
  partial?: boolean;
  lotsClosed?: number;
  lotsOpen?: number;
}): { title: string; body: string; voiceSpeech: string } {
  const sym = voiceSymbolLabel(input.symbol);
  const volPct = input.bookVolumePct ?? 100;
  const deep = input.fullCloseRetracePct;
  const title = deep
    ? `${sym} · full close (retrace)`
    : input.partial
      ? `${sym} · partial profit book`
      : `${sym} · profit book`;
  const body = deep
    ? `Peak varun ${deep}% retrace · urlele lots full close · ${input.direction} · high ${input.peakPrice}`
    : input.partial
      ? `${volPct}% position closed on retrace · ${input.direction} · peak ${input.peakPrice} · ${input.lotsOpen ?? '?'} lots still open`
      : `${input.bookPct}% peak profit book · ${input.direction} · high ${input.peakPrice}`;
  return {
    title,
    body,
    voiceSpeech: buildTgProfitBookVoice(input.symbol, input.bookPct, {
      bookVolumePct: volPct,
      partial: input.partial,
      fullCloseRetracePct: deep,
    }),
  };
}

export function formatTgReEntryNotification(input: {
  symbol: string;
  direction: 'BUY' | 'SELL';
  ticket: number;
  volume: number;
  slPoints: number;
}): { title: string; body: string; voiceSpeech: string } {
  const sym = voiceSymbolLabel(input.symbol);
  const title = `${sym} · re-entry`;
  const body = `Profit protect re-entry · ${input.direction} · ticket ${input.ticket} · SL ${input.slPoints} pts`;
  return {
    title,
    body,
    voiceSpeech: buildTgReEntryVoice(input.symbol, input.direction, input.slPoints),
  };
}

/** Plain text for the bot log chat when MT5 placement fails (TG signals or Fusion). */
export function formatTgAutoTradeFailedTelegramMessage(input: {
  symbol: string;
  direction?: 'BUY' | 'SELL';
  error: string;
  accountHint?: string;
  sourceLabel?: string;
}): string {
  const sym = input.symbol.trim().toUpperCase() || '—';
  const dir = input.direction ? ` · ${input.direction}` : '';
  const src = (input.sourceLabel ?? 'TG').trim() || 'TG';
  const acct = input.accountHint?.trim()
    ? `\nAccount: …${input.accountHint.trim().slice(-6)}`
    : '';
  const err = input.error.replace(/\s+/g, ' ').trim().slice(0, 900);
  return `❌ ${src} auto-trade failed\n${sym}${dir}${acct}\n\n${err}`;
}

export function formatTgManualCloseNotification(accountName: string): {
  title: string;
  body: string;
  voiceSpeech: string;
} {
  const name = accountName.trim() || 'Broker account';
  const title = 'TG · position close';
  const body = `${name} chi position close zali`;
  return {
    title,
    body,
    voiceSpeech: buildTgManualCloseVoice(name),
  };
}