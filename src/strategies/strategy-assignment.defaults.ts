import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { AssignmentExecutionConfig, AssignmentRiskConfig } from './strategy-assignment.schema';

export function defaultAssignmentRisk(): AssignmentRiskConfig {
  return {
    riskPercent: 1,
    maxOpenPositions: 3,
    maxDailyTrades: 10,
    maxDailyLoss: 100,
    maxSymbolExposureLots: 1,
    maxSpreadPoints: 30,
    requireStopLoss: true,
    requireTakeProfit: true,
  };
}

export function defaultMagicNumber(accountId: string, strategyKey: string): number {
  const digest = createHash('sha256').update(`${accountId}:${strategyKey}`).digest();
  return 100_000_000 + (digest.readUInt32BE(0) % 800_000_000);
}

export function defaultAssignmentExecution(accountId: string, strategyKey: string): AssignmentExecutionConfig {
  return {
    magicNumber: defaultMagicNumber(accountId, strategyKey),
    slippagePoints: 30,
    comment: 'TradeAIPro',
  };
}

export function normalizeSymbols(input: string[]): string[] {
  if (!Array.isArray(input)) throw new BadRequestException('Provide 1 to 12 symbols.');
  const symbols = [...new Set(input.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))];
  if (symbols.length < 1 || symbols.length > 12) {
    throw new BadRequestException('Provide 1 to 12 symbols.');
  }
  if (symbols.some((symbol) => !/^[A-Z0-9.]{2,32}$/.test(symbol))) {
    throw new BadRequestException('Symbols must be broker symbols.');
  }
  return symbols;
}

export function normalizeTimeframes(input: number[]): number[] {
  if (!Array.isArray(input)) throw new BadRequestException('Provide 1 to 6 timeframes.');
  const frames = [...new Set(input.map((frame) => Number(frame)))];
  if (frames.length < 1 || frames.length > 6 || frames.some((frame) => !Number.isInteger(frame) || frame < 1 || frame > 1440)) {
    throw new BadRequestException('Timeframes must be whole minutes from 1 to 1440.');
  }
  return frames;
}

export function normalizeAssignmentRisk(input: unknown, base: AssignmentRiskConfig = defaultAssignmentRisk()): AssignmentRiskConfig {
  const source = plainObject(input);
  return {
    riskPercent: readNumber(source.riskPercent, base.riskPercent, 0.01, 5, 'Risk percent'),
    maxOpenPositions: readInteger(source.maxOpenPositions, base.maxOpenPositions, 1, 100, 'Maximum open positions'),
    maxDailyTrades: readInteger(source.maxDailyTrades, base.maxDailyTrades, 1, 500, 'Maximum daily trades'),
    maxDailyLoss: readNumber(source.maxDailyLoss, base.maxDailyLoss, 0, 1_000_000, 'Maximum daily loss'),
    maxSymbolExposureLots: readNumber(source.maxSymbolExposureLots, base.maxSymbolExposureLots, 0.01, 100, 'Maximum symbol exposure'),
    maxSpreadPoints: readNumber(source.maxSpreadPoints, base.maxSpreadPoints, 0, 500, 'Maximum spread'),
    requireStopLoss: readBoolean(source.requireStopLoss, base.requireStopLoss),
    requireTakeProfit: readBoolean(source.requireTakeProfit, base.requireTakeProfit),
  };
}

export function normalizeAssignmentExecution(
  input: unknown,
  base: AssignmentExecutionConfig,
): AssignmentExecutionConfig {
  const source = plainObject(input);
  return {
    magicNumber: readInteger(source.magicNumber, base.magicNumber, 1, 2_147_483_646, 'Magic number'),
    slippagePoints: readInteger(source.slippagePoints, base.slippagePoints, 0, 500, 'Slippage'),
    comment: readComment(source.comment, base.comment),
  };
}

function plainObject(input: unknown): Record<string, unknown> {
  if (input === undefined) return {};
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException('Configuration must be an object.');
  }
  return input as Record<string, unknown>;
}

function readNumber(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new BadRequestException(`${label} must be between ${min} and ${max}.`);
  }
  return value;
}

function readInteger(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestException(`${label} must be a whole number between ${min} and ${max}.`);
  }
  return value;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new BadRequestException('Enabled flags must be true or false.');
  return value;
}

function readComment(value: unknown, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 31) {
    throw new BadRequestException('Execution comment must be 1 to 31 characters.');
  }
  return value.trim();
}
