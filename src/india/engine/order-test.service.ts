import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import {
  BrokerAdapter, BrokerCredentials, canTradeLive, OptionContract, OrderRejectedError, OrderState, priceKey, Underlying,
} from '../broker/broker.types';
import { decrypt, indiaEncryptionKey } from '../common/encryption';
import { IndiaAccessService } from '../common/india-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock, isSessionOpen } from '../market/session';
import { TestOrderDto } from './dto';
import { intoRange, priceRange, toTick } from './live-orders.service';
import { BrokerAccount } from './schemas';

/** The test buy is this far below the last price, so it waits at the exchange and is not filled. */
const BELOW_PRICE = 0.15;
/** Never closer to the price than this, or it could be filled. */
const LEAST_BELOW = 0.05;
/** Brokers accept an order first and may refuse it a moment later (funds, limits), so it is looked at again. */
const LOOK_AFTER_MS = 1_000;
const LOOKS = 3;
const CANCEL_LOOKS = 5;
const DONE = new Set(['FILLED', 'CANCELLED', 'REJECTED']);

export interface OrderTestStep { name: string; ok: boolean; detail: string }
export interface OrderTestResult {
  /** The broker took the order, and it was cancelled again without a fill. */
  ok: boolean;
  /** Something may still be open at the broker: the user has to look there. */
  attention: boolean;
  steps: OrderTestStep[];
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

/**
 * Checks live trading step by step with one real order: buys one lot of the at-the-money option with a limit price far
 * below the market and cancels it. It is no trade of a strategy, so it is not saved as one.
 */
@Injectable()
export class OrderTestService {
  private readonly logger = new Logger(OrderTestService.name);
  private readonly running = new Set<string>();

  constructor(
    @InjectModel(BrokerAccount.name, INDIA_CONNECTION) private readonly accounts: Model<BrokerAccount>,
    private readonly brokers: BrokerRegistry,
    private readonly access: IndiaAccessService,
    private readonly config: ConfigService,
  ) {}

  async run(ownerId: string, input: TestOrderDto, now = Date.now() / 1000): Promise<OrderTestResult> {
    if (input.confirm !== true) throw new BadRequestException('Confirm that this sends a real order to your broker.');
    if (this.running.has(ownerId)) throw new ConflictException('A test order is already running.');
    this.running.add(ownerId);
    try {
      return await this.test(ownerId, input, now);
    } finally {
      this.running.delete(ownerId);
    }
  }

  private async test(ownerId: string, input: TestOrderDto, now: number): Promise<OrderTestResult> {
    const steps: OrderTestStep[] = [];
    const pass = (name: string, detail: string) => { steps.push({ name, ok: true, detail }); };
    const fail = (name: string, detail: string, attention = false): OrderTestResult => {
      steps.push({ name, ok: false, detail });
      return { ok: false, attention, steps };
    };

    if (!(await this.access.liveAllowed(ownerId))) {
      return fail('Live trading allowed', this.access.liveMode() === 'off'
        ? 'Live trading is switched off on this server (INDIA_LIVE).'
        : 'Live trading is not open for this account: it needs a paid India plan or add-on, and live trading open to customers (INDIA_LIVE).');
    }
    pass('Live trading allowed', 'Open for this account.');

    const account = await this.accounts.findOne({ ownerId }).lean().exec();
    if (!account) return fail('Broker login', 'No broker account is connected.');
    const broker = this.brokers.get(account.brokerId);
    if (!canTradeLive(broker)) return fail('Broker login', `${broker.name} cannot place live orders here.`);
    if (account.tokenExpiresAt.getTime() <= Date.now()) return fail('Broker login', `The ${broker.name} login has ended: log in again.`);
    pass('Broker login', `${broker.name}, valid.`);

    if (!isSessionOpen(now)) return fail('Market open', 'The market is closed. Test on a trading day from 9:15 to 3:30.');
    pass('Market open', 'Yes.');

    const credentials: BrokerCredentials = {
      clientId: account.clientId, accessToken: decrypt(account.tokenCipher, indiaEncryptionKey(this.config)),
    };
    const underlying = input.underlying as Underlying;
    let option: OptionContract;
    let last: number;
    try {
      const index = broker.indexRef(underlying);
      const spot = (await broker.prices(credentials, [index])).get(priceKey(index));
      if (spot === undefined) return fail('Option price', `No ${underlying} price now.`);
      option = await broker.atmOption(underlying, spot, input.optionType, istClock(now).day);
      const price = (await broker.prices(credentials, [option])).get(priceKey(option));
      if (price === undefined) return fail('Option price', `No price of ${option.symbol} now.`);
      last = price;
    } catch (error) {
      return fail('Option price', textOf(error));
    }
    pass('Option price', `${option.symbol}: ₹${last}.`);

    // Letters and digits, at most 20 characters, as for strategy orders.
    let tag = `test${randomBytes(7).toString('hex')}`;
    let price = toTick(last * (1 - BELOW_PRICE), 'down');
    const sent = () => `Buy ${option.lotSize} × ${option.symbol} at ₹${price}`;
    const place = () => broker.placeOrder!(credentials, {
      ref: option, side: 'BUY', quantity: option.lotSize, type: 'LIMIT', price, tag,
    });
    let orderId: string | undefined;
    try {
      orderId = await place().catch((error: unknown) => {
        // The broker names the prices it takes: once more at the lowest, if that is still well below the market.
        const range = error instanceof OrderRejectedError ? priceRange(error.message) : undefined;
        const lowest = intoRange(price, range);
        if (!range || lowest === price || lowest > last * (1 - LEAST_BELOW)) throw error;
        price = lowest;
        tag = `test${randomBytes(7).toString('hex')}`;
        return place();
      });
    } catch (error) {
      if (error instanceof OrderRejectedError) return fail('Order sent', `${sent()}. Refused: ${textOf(error)}`);
      // No clear answer: it may be at the broker all the same.
      await wait(LOOK_AFTER_MS);
      const found = await this.look(broker, credentials, { tag });
      if (found === undefined) {
        return fail('Order sent', `${sent()}. ${textOf(error)} It is not known whether the order was placed: check it in ${broker.name}.`, true);
      }
      if (found === null) return fail('Order sent', `${sent()}. ${textOf(error)}`);
      orderId = found.orderId;
    }

    let state: OrderState | null | undefined;
    for (let i = 0; i < LOOKS && !(state && DONE.has(state.status)); i += 1) {
      await wait(LOOK_AFTER_MS);
      state = await this.look(broker, credentials, { orderId, tag });
    }
    if (state?.status === 'REJECTED') return fail('Order sent', `${sent()}. Refused: ${state.message || 'the broker gave no reason'}`);
    pass('Order sent', `${sent()}. ${broker.name} accepted it, order ${orderId}.`);

    let problem = '';
    if (!state || !DONE.has(state.status)) {
      try {
        await broker.cancelOrder!(credentials, orderId);
      } catch (error) {
        problem = textOf(error);
      }
      for (let i = 0; i < CANCEL_LOOKS && !(state && DONE.has(state.status)); i += 1) {
        await wait(i ? LOOK_AFTER_MS : 300);
        state = await this.look(broker, credentials, { orderId, tag }) ?? state;
      }
    }
    if (state && state.filled > 0) {
      this.logger.warn(`Test order ${orderId} was filled.`);
      return fail('Order cancelled', `The order was filled: ${state.filled} bought at ₹${state.averagePrice}. This app does not manage it. Sell it in ${broker.name} now.`, true);
    }
    if (state?.status === 'CANCELLED') {
      pass('Order cancelled', 'Cancelled, nothing was bought.');
      return { ok: true, attention: false, steps };
    }
    if (state?.status === 'REJECTED') return fail('Order cancelled', `The broker refused the order after accepting it: ${state.message || 'no reason given'}`);
    return fail('Order cancelled', `The order could not be confirmed as cancelled. Check and cancel it in ${broker.name}. ${problem}`.trim(), true);
  }

  /** The order at the broker; null = the broker has no such order, undefined = the broker could not be asked. */
  private async look(
    broker: BrokerAdapter, credentials: BrokerCredentials, find: { orderId?: string; tag: string },
  ): Promise<OrderState | null | undefined> {
    try {
      return await broker.orderState!(credentials, find);
    } catch {
      return undefined;
    }
  }
}
