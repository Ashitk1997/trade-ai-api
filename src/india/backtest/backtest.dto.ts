import { PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsIn, IsObject, IsOptional, Matches, ValidateNested } from 'class-validator';
import { UNDERLYINGS } from '../broker/broker.types';
import { CreateDeploymentDto } from '../engine/dto';
import { STRATEGIES } from '../strategy/strategy.registry';
import { FILE_FORMATS, type FileFormat } from './backtest-file';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** India Fusion AI has its own backtest (india/fusion/backtests), so only the other strategies are here. */
export class BacktestStrategyDto extends PickType(CreateDeploymentDto, ['strategyId', 'timeframe', 'slBufferPoints', 'trailStartR', 'trailDistanceR', 'trailRemoveTarget', 'rangeFilter', 'strictLagging', 'tradeSide', 'maxStopPercent', 'maxTradesPerDay', 'enablePullback', 'enableBreakaway', 'enableIfvg', 'targetR', 'slTrail'] as const) {
  @IsIn(STRATEGIES.map((strategy) => strategy.id), { message: 'India Fusion AI has its own backtest on the Fusion AI page.' })
  override strategyId!: string;
}

/** Every strategy runs on every index, with the same lots and dates (both included). */
export class CreateBacktestDto extends PickType(CreateDeploymentDto, ['lots'] as const) {
  @IsArray() @ArrayNotEmpty({ message: 'Choose at least one strategy.' })
  @ArrayUnique((one: BacktestStrategyDto) => one?.strategyId, { message: 'Choose each strategy once.' })
  @ValidateNested({ each: true }) @Type(() => BacktestStrategyDto)
  strategies!: BacktestStrategyDto[];

  @IsArray() @ArrayNotEmpty({ message: 'Choose at least one index.' })
  @ArrayUnique({ message: 'Choose each index once.' }) @IsIn([...UNDERLYINGS], { each: true })
  underlyings!: string[];

  /** SL in index points for each index, for every strategy; missing or 0 = the strategy's own. Checked in the service. */
  @IsOptional() @IsObject() stopPoints?: Record<string, number>;

  @Matches(DAY, { message: 'Enter the start date as YYYY-MM-DD.' }) from!: string;
  @Matches(DAY, { message: 'Enter the end date as YYYY-MM-DD.' }) to!: string;
}

/** A finished backtest as a file to download: a PDF, a PNG of the summary or a CSV of every trade. */
export class BacktestExportDto {
  @IsIn(FILE_FORMATS) format!: FileFormat;
}
