import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PLAN_ID_PATTERN } from '../plan-features';
import { PlanId } from '../subscription.schema';

export class SubmitManualPaymentDto {
  /** Any active plan or add-on (checked against the catalog). */
  @IsString()
  @Matches(PLAN_ID_PATTERN, { message: 'Invalid planId.' })
  planId!: PlanId;

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  payerName!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9]+$/, { message: 'UTR must be alphanumeric.' })
  utr!: string;

  @IsString()
  @MinLength(32)
  @MaxLength(2_800_000)
  @Matches(/^data:image\/(png|jpeg|jpg|webp);base64,/, {
    message: 'Screenshot must be a PNG or JPEG data URL.',
  })
  screenshotDataUrl!: string;

  /** GST place of supply (state code); required only while GST is on. */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{2}$/, { message: 'Invalid state.' })
  buyerStateCode?: string;

  /** Optional business GSTIN for a B2B tax invoice. */
  @IsOptional()
  @IsString()
  @MaxLength(15)
  buyerGstin?: string;
}