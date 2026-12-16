jest.mock('../symbols/symbol-access.service', () => ({ SymbolAccessService: class {} }));
jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  Logger: class { log = jest.fn(); debug = jest.fn(); },
  Optional: () => () => undefined,
}));
jest.mock('@nestjs/mongoose', () => ({ InjectModel: () => () => undefined }));
jest.mock('./schemas/telegram-ingested-signal.schema', () => ({ TelegramIngestedSignal: class {} }));
jest.mock('./telegram-group-signal-execution.service', () => ({ TelegramGroupSignalExecutionService: class {} }));
jest.mock('../notifications/push-notification.service', () => ({ PushNotificationService: class {} }));
jest.mock('./telegram-parser-template.service', () => ({ TelegramParserTemplateService: class {} }));

import { Types } from 'mongoose';
import { TelegramGroupSignalIngestService } from './telegram-group-signal-ingest.service';

describe('Smart Order signal ingestion', () => {
  it('passes a live entry-only signal to execution when Smart Order is active', async () => {
    const saved = { _id: new Types.ObjectId(), status: '', payload: {}, save: jest.fn() };
    const records = {
      findOne: jest.fn(() => ({ exec: async () => null })),
      create: jest.fn(async () => saved),
      findById: jest.fn(() => ({ select: () => ({ lean: async () => ({ tradeExecutions: [] }) }) })),
    };
    const execution = { isSmartOrderActive: jest.fn(async () => true), maybeExecuteLive: jest.fn() };
    const push = { notifyOwner: jest.fn() };
    const service = new TelegramGroupSignalIngestService(records as never, execution as never, push as never);
    await service.ingest({
      ownerId: new Types.ObjectId().toString(),
      groupId: '-1001',
      groupName: 'Signals',
      messageId: 1,
      senderId: '1',
      messageTimestamp: 1,
      text: 'XAUUSD BUY 4000',
      ingestKind: 'live',
    });
    expect(execution.maybeExecuteLive).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ entry: expect.objectContaining({ price: 4000 }), stopLoss: null }),
      { groupId: '-1001', messageId: 1 },
    );
  });
});
