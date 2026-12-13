import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { RangeTradingModule } from '../range-trading/range-trading.module';
import { ZoneBasketConfigRecord, ZoneBasketConfigSchema } from './schemas/zone-basket-config.schema';
import { ZoneBasketTradeRecord, ZoneBasketTradeSchema } from './schemas/zone-basket-trade.schema';
import { ZoneBasketController } from './zone-basket.controller';
import { ZoneBasketService } from './zone-basket.service';

@Module({
  imports: [
    AuthModule,
    RangeTradingModule,
    MongooseModule.forFeature([
      { name: ZoneBasketTradeRecord.name, schema: ZoneBasketTradeSchema },
      { name: ZoneBasketConfigRecord.name, schema: ZoneBasketConfigSchema },
    ]),
  ],
  controllers: [ZoneBasketController],
  providers: [ZoneBasketService],
  exports: [ZoneBasketService],
})
export class ZoneBasketModule {}