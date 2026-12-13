import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { FusionDirection, FusionDirectionSchema } from './fusion-direction.schema';
import { FusionDirectionService } from './fusion-direction.service';

/** Global: the Fusion agent writes, auto-trade / manual / Telegram monitors read. */
@Global()
@Module({
  imports: [MongooseModule.forFeature([{ name: FusionDirection.name, schema: FusionDirectionSchema }])],
  providers: [FusionDirectionService],
  exports: [FusionDirectionService],
})
export class FusionDirectionModule {}
