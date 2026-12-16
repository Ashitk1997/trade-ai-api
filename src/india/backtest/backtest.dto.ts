import { Matches } from 'class-validator';
import { CreateDeploymentDto } from '../engine/dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The settings of a live strategy, plus the dates (both included). */
export class CreateBacktestDto extends CreateDeploymentDto {
  @Matches(DAY, { message: 'Enter the start date as YYYY-MM-DD.' }) from!: string;
  @Matches(DAY, { message: 'Enter the end date as YYYY-MM-DD.' }) to!: string;
}
