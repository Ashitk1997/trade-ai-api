import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

export const INDIA_CONNECTION = 'india';

/** Own database on the existing connection, so India data never mixes with forex collections. */
@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(INDIA_CONNECTION),
      inject: [getConnectionToken(), ConfigService],
      useFactory: (main: Connection, config: ConfigService) =>
        main.useDb(config.get<string>('INDIA_DB_NAME')?.trim() || 'trade_ai_india', { useCache: true }),
    },
  ],
  exports: [getConnectionToken(INDIA_CONNECTION)],
})
export class IndiaDatabaseModule {}
