import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ReviewPaymentRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}