import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { forexAlertStrategies } from '../forex-alerts/forex-alert-strategies';
import { ENGINE_STRATEGY_IDS } from '../strategy-performance/forex-engine-performance';
import { User, UserSchema } from '../users/user.schema';
import { AccessController, OwnerAccessController } from './access.controller';
import { StrategyAccessSettings, StrategyAccessSettingsSchema } from './strategy-access.schema';
import { StrategyAccessService } from './strategy-access.service';
import { listedStrategies } from './strategy-list';

describe('Owner switches: strategies and Telegram settings', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let users: Model<User>;
  let service: StrategyAccessService;
  let owner: OwnerAccessController;
  let mine: AccessController;
  const ids = { owner: String(new Types.ObjectId()), admin: String(new Types.ObjectId()), a: String(new Types.ObjectId()), b: String(new Types.ObjectId()) };
  const as = (id: string) => ({ user: { id } }) as never;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    users = connection.model(User.name, UserSchema) as unknown as Model<User>;
    const settings = connection.model(StrategyAccessSettings.name, StrategyAccessSettingsSchema) as unknown as Model<StrategyAccessSettings>;
    await users.collection.insertMany(Object.entries(ids).map(([name, id]) => ({
      _id: new Types.ObjectId(id), email: `${name}@example.com`, role: name === 'owner' ? 'super_admin' : name === 'admin' ? 'admin' : 'user',
    })) as never);
    service = new StrategyAccessService(settings, users);
    owner = new OwnerAccessController(service);
    mine = new AccessController(service);
  });

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  it('starts with every strategy on and Telegram settings closed, except for the owner', async () => {
    expect(await mine.mine(as(ids.a))).toEqual({ owner: false, telegramSettings: false, hiddenStrategies: [] });
    expect(await mine.mine(as(ids.admin))).toMatchObject({ owner: false, telegramSettings: false });
    expect(await mine.mine(as(ids.owner))).toEqual({ owner: true, telegramSettings: true, hiddenStrategies: [] });
    await expect(service.assertTelegram(ids.a)).rejects.toBeInstanceOf(ForbiddenException);
    // Rows of the server itself, without a user.
    expect((await service.of('strategy-performance')).telegram).toBe(true);
  });

  it('a strategy off for everybody is off at once, in its own market only, and never for the owner', async () => {
    await owner.setStrategies(as(ids.owner), { disabled: ['FOREX:HAMMER'] });
    expect((await mine.mine(as(ids.a))).hiddenStrategies).toEqual(['FOREX:HAMMER']);
    expect(await service.allows(ids.a, 'FOREX', 'HAMMER')).toBe(false);
    expect(await service.allows(ids.a, 'INDIA', 'HAMMER')).toBe(true);
    expect(await service.allows(ids.owner, 'FOREX', 'HAMMER')).toBe(true);
    await expect(service.assertStrategy(ids.a, 'FOREX', 'HAMMER')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('one customer can have a strategy that is off for all, or miss one that is on', async () => {
    const seen = await owner.setCustomer(as(ids.owner), ids.b, {
      telegramSettings: true, overrides: [{ key: 'FOREX:HAMMER', enabled: true }, { key: 'INDIA:FUSION_AI', enabled: false }],
    });
    expect(seen).toMatchObject({ telegramSettings: true, overrides: [{ key: 'FOREX:HAMMER', enabled: true }, { key: 'INDIA:FUSION_AI', enabled: false }] });
    expect(await mine.mine(as(ids.b))).toEqual({ owner: false, telegramSettings: true, hiddenStrategies: ['INDIA:FUSION_AI'] });
    expect((await mine.mine(as(ids.a))).hiddenStrategies).toEqual(['FOREX:HAMMER']);
    // Only what is sent changes.
    await owner.setCustomer(as(ids.owner), ids.b, { telegramSettings: false });
    expect(await mine.mine(as(ids.b))).toEqual({ owner: false, telegramSettings: false, hiddenStrategies: ['INDIA:FUSION_AI'] });
  });

  it('keeping or clearing a group is allowed without Telegram settings, another group is not', async () => {
    await service.assertChat(ids.a, '-1001', '-1001');
    await service.assertChat(ids.a, '', '-1001');
    await service.assertChat(ids.a, undefined, '-1001');
    await expect(service.assertChat(ids.a, '-1002', '-1001')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses unknown strategies, and switches for the owner account', async () => {
    await expect(owner.setStrategies(as(ids.owner), { disabled: ['FOREX:NOPE'] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(owner.setCustomer(as(ids.owner), ids.owner, { telegramSettings: false })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('the list has every strategy that alerts and the results use, each once', () => {
    const keys = listedStrategies().map(({ key }) => key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const id of [...forexAlertStrategies().map((one) => one.id), ...ENGINE_STRATEGY_IDS]) expect(keys).toContain(`FOREX:${id}`);
  });
});
