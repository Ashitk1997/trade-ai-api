import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AutoTradeSession } from './auto-trade.schema';

/** Pauses auto-trade when MT5 disconnects; keeps a single active session per owner/account. */
@Injectable()
export class AutoTradeBrokerSyncService {
  private readonly logger = new Logger(AutoTradeBrokerSyncService.name);

  constructor(@InjectModel(AutoTradeSession.name) private readonly sessions: Model<AutoTradeSession>) {}

  async clearResumeIntent(_ownerId: string, _accountId: string): Promise<void> {}

  async stopOtherSessionsForOwner(ownerId: string, accountId: string): Promise<void> {
    await this.sessions
      .updateMany(
        {
          ownerId: new Types.ObjectId(ownerId),
          accountId: { $ne: new Types.ObjectId(accountId) },
          enabled: true,
        },
        { $set: { enabled: false, lastError: 'Stopped — another account session is active.' } },
      )
      .exec();
  }

  async pauseForBrokerDisconnect(ownerId: string, accountId: string): Promise<void> {
    const session = await this.sessions
      .findOne({ ownerId: new Types.ObjectId(ownerId), accountId: new Types.ObjectId(accountId) })
      .exec();
    if (!session || !session.enabled) return;
    session.enabled = false;
    session.brokerPausePending = true;
    session.lastError = 'Broker disconnected — auto-trade paused until MT5 reconnects.';
    await session.save();
    this.logger.warn(`Paused auto-trade for account ${accountId} (broker disconnect).`);
  }
}
