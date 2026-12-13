import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CandlePatternTradeRecord, CandlePatternTradeSchema } from './schemas/candle-pattern-trade.schema';
import { CandlePatternService } from './candle-pattern.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CandlePatternTradeRecord.name, schema: CandlePatternTradeSchema },
    ]),
  ],
  providers: [CandlePatternService],
  exports: [CandlePatternService],
})
export class CandlePatternModule {}