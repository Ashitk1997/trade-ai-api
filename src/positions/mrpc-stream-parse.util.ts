import { normalizeUnixSeconds } from '../brokers/metarpc-adapter';
import { executionSideFromType } from '../brokers/mt5-order-kind.util';
import { PositionSide } from './position.types';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readRecord(root: unknown, ...keys: string[]): Record<string, unknown> | undefined {
  if (!isRecord(root)) return undefined;
  for (const key of keys) {
    const direct = root[key];
    if (isRecord(direct)) return direct;
    const pascal = key.charAt(0).toUpperCase() + key.slice(1);
    const alt = root[pascal];
    if (isRecord(alt)) return alt;
  }
  return undefined;
}

export function readArray(root: unknown, ...keys: string[]): Record<string, unknown>[] {
  if (!isRecord(root)) return [];
  for (const key of keys) {
    const direct = root[key];
    if (Array.isArray(direct)) return direct.filter(isRecord);
    const pascal = key.charAt(0).toUpperCase() + key.slice(1);
    const alt = root[pascal];
    if (Array.isArray(alt)) return alt.filter(isRecord);
  }
  return [];
}

function ticketIdsFromList(list: unknown[]): number[] {
  return list
    .map((row) => (isRecord(row) ? readNumber(row, 'ticket', 'Ticket') : Number(row)))
    .filter((ticket): ticket is number => ticket !== undefined && Number.isFinite(ticket) && ticket > 0);
}

/** MRPC ticket lists may be raw numbers or { ticket } objects. */
export function readTicketIdArray(root: unknown, ...keys: string[]): number[] {
  if (!isRecord(root)) return [];
  for (const key of keys) {
    const direct = root[key];
    if (Array.isArray(direct)) return ticketIdsFromList(direct);
    const pascal = key.charAt(0).toUpperCase() + key.slice(1);
    const alt = root[pascal];
    if (Array.isArray(alt)) return ticketIdsFromList(alt);
  }
  return [];
}

/** MT5 / MetaRPC floating P/L field names vary by stream (OnTrade vs OnPositionProfit). */
/** Rows from MetaRPC OnPositionProfit (shape varies by bridge version). */
export function collectPositionProfitRows(data: Record<string, unknown>): Record<string, unknown>[] {
  const root =
    readRecord(data, 'onPositionProfit', 'onPositionProfitData', 'positionProfit', 'OnPositionProfit') ?? data;
  const out: Record<string, unknown>[] = [];
  if (Array.isArray(root)) {
    for (const item of root) if (isRecord(item)) out.push(item);
    return out;
  }
  for (const key of [
    'newPositions',
    'new_positions',
    'updatedPositions',
    'updated_positions',
    'positions',
    'Positions',
    'openPositions',
    'OpenPositions',
  ]) {
    out.push(...readArray(root, key));
  }
  return out;
}

export function readFloatingProfit(row: Record<string, unknown>): number | undefined {
  return readNumber(
    row,
    'profit',
    'Profit',
    'floatingProfit',
    'FloatingProfit',
    'unrealizedProfit',
    'UnrealizedProfit',
    'positionProfit',
    'PositionProfit',
    'accountProfit',
    'AccountProfit',
    'pnl',
    'Pnl',
    'PL',
  );
}

export function readNumber(row: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = row[key] ?? row[key.charAt(0).toUpperCase() + key.slice(1)];
    if (value === undefined || value === null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function readString(row: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = row[key] ?? row[key.charAt(0).toUpperCase() + key.slice(1)];
    if (value === undefined || value === null) continue;
    const s = String(value).trim();
    if (s) return s;
  }
  return undefined;
}

export function readSide(row: Record<string, unknown>): PositionSide {
  const typeRaw = row.type ?? row.Type ?? row.positionType ?? row.PositionType;
  return executionSideFromType(typeRaw);
}

export function readUnixTime(row: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = row[key] ?? row[key.charAt(0).toUpperCase() + key.slice(1)];
    if (value === undefined || value === null) continue;
    if (isRecord(value)) {
      const nested = readNumber(value, 'seconds', 'Seconds');
      if (nested !== undefined) return normalizeUnixSeconds(nested);
    }
    if (typeof value === 'string') {
      const millis = Date.parse(value);
      if (Number.isFinite(millis)) return normalizeUnixSeconds(millis);
    }
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return normalizeUnixSeconds(n);
  }
  return undefined;
}

export function parseMrpcEnvelope(raw: unknown): { data?: Record<string, unknown>; error?: unknown } {
  if (!isRecord(raw)) return {};
  if (isRecord(raw.data)) return { data: raw.data };
  if (raw.error) return { error: raw.error };
  return { data: raw };
}

export function connectStateIndicatesReady(state: unknown): boolean {
  if (state === undefined || state === null) return false;
  const text = String(state).trim().toLowerCase();
  return text.includes('connected') && !text.includes('disconnect') && !text.includes('syncing');
}

export function readConnectState(payload: Record<string, unknown>): string | undefined {
  return (
    readString(payload, 'connectState', 'connectionState', 'state', 'terminalConnectState')
    ?? (payload.connectState !== undefined ? String(payload.connectState) : undefined)
  );
}