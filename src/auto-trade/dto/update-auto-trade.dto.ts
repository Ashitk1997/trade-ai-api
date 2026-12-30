import { IsBoolean, IsIn, IsInt, IsMongoId, IsNumber, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { SHARED_EXIT_MODES, type SharedExitMode } from '../../strategies/shared-exit';
import { STRATEGY_IDS } from '../../strategies/strategy.types';

export class UpdateAutoTradeDto {
  @IsMongoId()
  accountId!: string;

  @IsBoolean()
  enabled!: boolean;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  volume!: number;

  @IsIn(STRATEGY_IDS)
  strategyId!: (typeof STRATEGY_IDS)[number];

  @IsOptional()
  @IsObject()
  params?: Record<string, number>;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200_000)
  timeframe?: number;

  /** @deprecated kept for older clients; merged into params */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01)
  @Max(5)
  movePercent?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(5000)
  stopLossPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(5000)
  takeProfitPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(5000)
  takeProfit2Points?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(5000)
  takeProfit3Points?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(500)
  trailBufferPoints?: number;

  @IsOptional()
  @IsBoolean()
  enableTargetTrailing?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(1)
  @Max(99)
  trailPeakLockPct?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(500)
  trailStepTriggerPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(500)
  trailStepSlPoints?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(500)
  trailMinProfitLockPoints?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(500)
  trailMinProfitLockPeakPoints?: number;

  @IsOptional()
  @IsBoolean()
  enablePyramidLayers?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(10)
  pyramidMaxLayers?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(500)
  pyramidStepPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  takeProfitMoney?: number;

  /** How a trade ends, as in the backtest. */
  @IsOptional()
  @IsIn(SHARED_EXIT_MODES)
  exitMode?: SharedExitMode;

  /** No longer used (there is no daily profit limit); accepted because older apps still send it. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(5000)
  dailyProfitPointsTarget?: number;

  @IsOptional()
  @IsBoolean()
  enableProfitProtect?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(500)
  profitProtectMinPoints?: number;

  /** Min MFE as % of opening SL risk (1R) before profit-protect books (default 50). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(1)
  @Max(99)
  profitProtectMinRiskPct?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(1)
  @Max(99)
  profitProtectRetracePct?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(1)
  @Max(99)
  profitProtectBookPct?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(0)
  @Max(99)
  profitProtectFullCloseRetracePct?: number;

  @IsOptional()
  @IsBoolean()
  profitProtectReEntryEnabled?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.1)
  @Max(500)
  profitProtectReEntrySlPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(0)
  @Max(99)
  profitProtectMaxCycles?: number;

  /** Loss guard (early exit before the SL + re-entry). */
  @IsOptional()
  @IsBoolean()
  lossGuardEnabled?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(1)
  @Max(100000)
  lossGuardBufferPips?: number;

  @IsOptional()
  @IsIn(['pips', 'usd'])
  lossGuardBufferMode?: 'pips' | 'usd';

  /** Loss guard dollar mode: loss per 0.01 lot before closing. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000)
  lossGuardBufferUsd?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(3)
  @Max(600)
  lossGuardReEntryDelaySec?: number;

  /** Loss guard AI re-entry (Fusion direction). */
  @IsOptional()
  @IsBoolean()
  lossGuardAiReentry?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.1)
  @Max(5000)
  lossGuardAiSlPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(1)
  @Max(10)
  lossGuardAiMinScore?: number;

  @IsOptional()
  @IsBoolean()
  closeOnOppositeSignal?: boolean;

  @IsOptional()
  @IsBoolean()
  enableCapitalGrowthMode?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(10_000)
  capitalGrowthMinProfitUsd?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  capitalGrowthMaxOpen?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  capitalGrowthBaseLot?: number;

  @IsOptional()
  @IsBoolean()
  capitalGrowthEquityLotTiers?: boolean;

  @IsOptional()
  @IsBoolean()
  capitalGrowthContinuousEntry?: boolean;

  @IsOptional()
  @IsBoolean()
  capitalGrowthAutoFlip?: boolean;

  @IsOptional()
  @IsBoolean()
  telegramAlertsEnabled?: boolean;

  @IsOptional()
  @IsIn(STRATEGY_IDS)
  telegramStrategyId?: (typeof STRATEGY_IDS)[number];

  /** Save form without changing enabled / telegram flags from the dashboard run-mode dropdown. */
  @IsOptional()
  @IsBoolean()
  preserveRuntime?: boolean;

  /** Turn on Telegram for `telegramStrategyId` (or form strategy) without stopping MT5. */
  @IsOptional()
  @IsBoolean()
  activateTelegramOnly?: boolean;

  /** Remove an add-on Telegram watch (MT5 primary is unchanged). */
  @IsOptional()
  @IsIn(STRATEGY_IDS)
  removeTelegramStrategyId?: (typeof STRATEGY_IDS)[number];

  /** Enable or disable Telegram alerts for an add-on watch. */
  @IsOptional()
  @IsIn(STRATEGY_IDS)
  telegramWatchStrategyId?: (typeof STRATEGY_IDS)[number];

  @IsOptional()
  @IsBoolean()
  telegramWatchAlertsEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  telegramChatId?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(500)
  closeSlippage?: number;

  /** Challenge day 1 (IST). Used when strategy is SMC_GOLD_CHALLENGE. */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  challengeStartDateIst?: string;

  @IsOptional()
  @IsIn(['100_1000', '500_5000', '1000_10000'])
  challengeTier?: '100_1000' | '500_5000' | '1000_10000';
}
