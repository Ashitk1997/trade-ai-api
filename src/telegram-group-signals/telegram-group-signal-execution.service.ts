import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { MetaRpcUnknownOutcomeError } from '../brokers/metarpc.types';
import { ConfigService } from '@nestjs/config';
import { BillingService } from '../billing/billing.service';
import { parseEnvBool } from '../config/parse-env-bool';
import { isMarketExecutionType } from '../brokers/mt5-order-types';
import {
  TelegramIngestedSignal,
  TelegramSignalTradeExecution,
} from './schemas/telegram-ingested-signal.schema';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import {
  planMt5Order,
  resolveBrokerTakeProfit,
  resolveSignalEntryPrice,
} from './telegram-signal-order.util';
import { buildExitPrices } from '../auto-trade/auto-trade-risk.util';
import { telegramChatIdAliases } from './telegram-chat-id.util';
import { StandardizedTelegramSignal } from './telegram-group-signal.types';
import {
  resolveTelegramAutoTradeTargets,
  type TelegramAutoTradeTarget,
} from './telegram-auto-trade-targets.util';
import { resolveSmartOrderExecutionTargets } from './telegram-smart-order-targets.util';
import { PushNotificationService } from '../notifications/push-notification.service';
import { formatTgOrderPlacedNotification } from './telegram-tg-lifecycle-notify.util';
import { TelegramGroupSignalNotifierService } from './telegram-group-signal-notifier.service';
import { TelegramOrderIntentService } from './telegram-order-intent.service';
import {
  telegramSignalPayloadForDb,
  trimTelegramRawMessageForDb,
} from './telegram-signal-db.util';

const INVALID_PRICE_RETRIES = 2;
/** A clear refusal by the broker (retcode 10015). An order with an unknown outcome is never sent again. */
const isInvalidPriceError = (error: unknown) => error instanceof Error
  && !(error instanceof MetaRpcUnknownOutcomeError) && /TRADE_RETCODE_INVALID_PRICE|\b10015\b/.test(error.message);

@Injectable()
export class TelegramGroupSignalExecutionService {
  private readonly logger = new Logger(TelegramGroupSignalExecutionService.name);
  /** Wait before reading broker state after an unknown order outcome (overridable in tests). */
  recoveryDelayMs = 2_500;

  constructor(
    private readonly brokers: BrokerAccountService,
    private readonly pushNotify: PushNotificationService,
    private readonly tgNotifier: TelegramGroupSignalNotifierService,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
    @InjectModel(TelegramIngestedSignal.name)
    private readonly records: Model<TelegramIngestedSignal>,
    @Optional() private readonly billing?: BillingService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly orderIntents?: TelegramOrderIntentService,
  ) {}

  /**
   * SUBSCRIPTION_GATE_AUTOMATION=true pauses NEW automated entries for expired subscriptions.
   * Existing positions keep their SL/TP management, trailing and closes.
   * A billing lookup failure does not block trading (fail-open), and is logged.
   */
  /**
   * PLAN_FEATURE_ACCESS=true also pauses NEW entries when the plan (or an active add-on) lacks the feature:
   * telegram_auto_trade for group signals, fusion_agent for Fusion alerts. Same rules: never closes anything.
   */
  private async automationBlockedReason(ownerId: string, feature: 'telegram_auto_trade' | 'fusion_agent'): Promise<string | undefined> {
    if (!this.billing) return undefined;
    try {
      if (!(await this.billing.hasFeature(ownerId, feature))) {
        return feature === 'fusion_agent'
          ? 'Your plan does not include Fusion AI auto-trade; new automated entries are paused.'
          : 'Your plan does not include Telegram auto-trade (or the add-on has ended); new automated entries are paused.';
      }
      if (!parseEnvBool(this.config?.get<string>('SUBSCRIPTION_GATE_AUTOMATION'), false)) return undefined;
      const entitlement = await this.billing.automationEntitlement(ownerId);
      return entitlement.allowed ? undefined : entitlement.reason;
    } catch (error) {
      this.logger.warn(
        `Subscription check failed for ${ownerId}; allowing entry: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  async isSmartOrderActive(ownerId: string): Promise<boolean> {
    const link = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
    return Boolean(link?.autoTradeEnabled && link.smartOrderEnabled);
  }

  async maybeExecuteLive(
    ownerId: string,
    signal: StandardizedTelegramSignal,
    trace: { groupId: string; messageId: number },
  ): Promise<void> {
    const link = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
    const targets = link ? resolveTelegramAutoTradeTargets(link) : [];
    if (!link?.autoTradeEnabled) return;
    if (targets.length === 0) return;
    const tolerancePoints = link.autoTradeEntryTolerancePoints ?? 3;
    const trailOn = Boolean(link.autoTradeTrailSlEnabled);
    const omitTp = trailOn && (link.autoTradeOmitTakeProfit ?? true);

    let smartTargets: TelegramAutoTradeTarget[] = [];
    if (link.smartOrderEnabled) {
      const resolved = resolveSmartOrderExecutionTargets(link, targets);
      if ('error' in resolved) {
        this.logger.warn(`${resolved.error} Owner ${ownerId}.`);
        await this.records
          .findOneAndUpdate(
            { ownerId: new Types.ObjectId(ownerId), groupId: trace.groupId, messageId: trace.messageId },
            { tradeExecutionError: resolved.error },
          )
          .exec();
        void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
          symbol: signal.symbol,
          direction: signal.direction,
          error: resolved.error,
          groupId: trace.groupId,
          messageId: trace.messageId,
        });
        return;
      }
      smartTargets = resolved;
    }
    if (smartTargets.length === 0 && targets.length === 0) return;

    if (smartTargets.length > 0) {
      await this.executeWithTargets(ownerId, signal, smartTargets, {
        ...trace,
        smartOrder: true,
        tolerancePoints,
        updateLinkOnError: false,
      });
    }
    const runSignalOrders = !link.smartOrderEnabled || targets.length > 0;
    if (runSignalOrders) {
      await this.executeWithTargets(ownerId, signal, targets, {
        ...trace,
        smartOrder: false,
        omitTakeProfit: omitTp,
        tolerancePoints,
        updateLinkOnError: smartTargets.length === 0,
        appendExecutions: smartTargets.length > 0,
      });
    }
  }

  /** Shared MT5 placement (Telegram group + Fusion alerts). */
  async executeWithTargets(
    ownerId: string,
    signal: StandardizedTelegramSignal,
    targets: TelegramAutoTradeTarget[],
    trace: {
      groupId: string;
      messageId: number;
      omitTakeProfit?: boolean;
      tolerancePoints?: number;
      updateLinkOnError?: boolean;
      /** The broker refused the price (the market moved): plan the order again on a fresh quote. Such an order was not placed. */
      retryInvalidPrice?: boolean;
      smartOrder?: boolean;
      /** When true, append to tradeExecutions left by an earlier pass (e.g. Smart + signal on same account). */
      appendExecutions?: boolean;
    },
  ): Promise<{ executions: TelegramSignalTradeExecution[]; error?: string }> {
    if (!targets.length) return { executions: [] };

    const entitlementError = await this.automationBlockedReason(
      ownerId,
      trace.groupId === 'fusion-agent' ? 'fusion_agent' : 'telegram_auto_trade',
    );
    if (entitlementError) {
      this.logger.warn(`Automated entry skipped for owner ${ownerId}: ${entitlementError}`);
      void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
        symbol: signal.symbol,
        direction: signal.direction,
        error: entitlementError,
        groupId: trace.groupId,
        messageId: trace.messageId,
      });
      return { executions: [], error: entitlementError };
    }

    const omitTp = trace.omitTakeProfit ?? true;
    const takeProfit = omitTp ? undefined : resolveBrokerTakeProfit(signal);
    if (!trace.smartOrder && !(signal.stopLoss && signal.stopLoss > 0)) {
      const err = 'missing SL';
      this.logger.warn(`MT5 auto-trade skipped: missing SL for ${signal.symbol}`);
      void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
        symbol: signal.symbol,
        direction: signal.direction,
        error: err,
        groupId: trace.groupId,
        messageId: trace.messageId,
      });
      return { executions: [], error: err };
    }
    if (!trace.smartOrder && !omitTp && !(takeProfit && takeProfit > 0)) {
      const err = 'missing TP';
      this.logger.warn(`MT5 auto-trade skipped: missing SL or TP for ${signal.symbol}`);
      void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
        symbol: signal.symbol,
        direction: signal.direction,
        error: err,
        groupId: trace.groupId,
        messageId: trace.messageId,
      });
      return { executions: [], error: err };
    }

    const tolerancePoints = trace.tolerancePoints ?? 3;
    const executions: TelegramSignalTradeExecution[] = [];
    let lastTradeError: string | undefined;
    const intentsOn = Boolean(this.orderIntents?.enabled());
    const leg: 'signal' | 'smart' = trace.smartOrder ? 'smart' : 'signal';
    // Stable per-target occurrence (same account listed twice gets 1, 2), independent of skips below.
    const seen = new Map<string, number>();
    const occurrences = targets.map((t) => {
      const n = (seen.get(t.accountId) ?? 0) + 1;
      seen.set(t.accountId, n);
      return n;
    });

    for (const [targetIndex, target] of targets.entries()) {
      // Broker-specific name (e.g. XAUUSD → XAUUSDm); identity unless the account configures a mapping.
      const brokerSymbol = await this.brokers.resolveBrokerSymbol(ownerId, target.accountId, signal.symbol);
      let stopLoss = signal.stopLoss ?? undefined;
      let smartTakeProfit: number | undefined;
      if (trace.smartOrder) {
        const entry = resolveSignalEntryPrice(signal);
        if (!entry || !target.smartOrder) {
          lastTradeError = 'Smart Order requires a signal entry and configured SL/TP points.';
          this.logger.warn(lastTradeError);
          continue;
        }
        const levels = buildExitPrices({
          symbol: signal.symbol,
          side: signal.direction,
          entryPrice: entry,
          stopLossPoints: target.smartOrder.stopLossPoints,
          takeProfitPoints: target.smartOrder.takeProfitPoints,
        });
        stopLoss = levels.stopLoss;
        smartTakeProfit = levels.takeProfit;
        if (!stopLoss || !smartTakeProfit || !Number.isFinite(stopLoss) || !Number.isFinite(smartTakeProfit)
          || stopLoss <= 0 || smartTakeProfit <= 0
          || (signal.direction === 'BUY' && !(stopLoss < entry && entry < smartTakeProfit))
          || (signal.direction === 'SELL' && !(smartTakeProfit < entry && entry < stopLoss))) {
          lastTradeError = 'Smart Order SL or TP is invalid for the signal entry.';
          this.logger.warn(lastTradeError);
          continue;
        }
      }
      try {
        if (trace.smartOrder) await this.brokers.requireHedgingAccount(ownerId, target.accountId);
        const restored = await this.brokers.reconcileSession(ownerId, target.accountId);
        if (restored.connectionStatus !== 'CONNECTED' || !restored.terminalId) {
          lastTradeError = `Broker ${target.accountId.slice(-6)} is ${restored.connectionStatus} (no terminal). Open Brokers → Connect.`;
          this.logger.warn(`TG auto-trade: ${lastTradeError}`);
          continue;
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        lastTradeError = msg.slice(0, 200);
        this.logger.warn(`TG auto-trade: could not restore broker session for ${target.accountId}: ${msg.slice(0, 120)}`);
        continue;
      }

      let plan = planMt5Order({
        signal,
        bid: 0,
        ask: 0,
        tolerancePoints,
      });

      let marketPrice: number | undefined;
      let quoted = false;
      for (let attempt = 0; attempt < 3 && !quoted; attempt += 1) {
        try {
          const quote = await this.brokers.symbolQuote(ownerId, target.accountId, brokerSymbol);
          if (!(quote.bid > 0) || !(quote.ask > 0) || quote.ask < quote.bid
            || !Number.isFinite(quote.bid) || !Number.isFinite(quote.ask)) {
            throw new Error('Invalid bid or ask.');
          }
          plan = planMt5Order({
            signal,
            bid: quote.bid,
            ask: quote.ask,
            tolerancePoints,
          });
          marketPrice = signal.direction === 'BUY' ? quote.ask : quote.bid;
          quoted = true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (trace.smartOrder) {
            lastTradeError = `Quote unavailable for Smart Order: ${msg.slice(0, 160)}`;
            this.logger.warn(lastTradeError);
            break;
          }
          if (attempt >= 2) {
            this.logger.warn(
              `TG auto-trade quote failed for ${target.accountId}, using entry plan: ${msg.slice(0, 100)}`,
            );
          } else {
            await new Promise((resolve) => {
              setTimeout(resolve, 250);
            });
          }
        }
      }
      if (trace.smartOrder && !quoted) {
        continue;
      }

      const brokerTp =
        trace.smartOrder
          ? smartTakeProfit
          : target.profitProtect?.enabled && target.profitProtect.untilTpOnly
          ? resolveBrokerTakeProfit(signal)
          : takeProfit;

      if (stopLoss === undefined) {
        lastTradeError = 'Missing stop loss.';
        this.logger.warn(lastTradeError);
        continue;
      }
      if (trace.smartOrder && !plan.pending && smartTakeProfit !== undefined) {
        if (marketPrice === undefined || !(marketPrice > 0) || !Number.isFinite(marketPrice)
          || (signal.direction === 'BUY' && !(stopLoss < marketPrice && marketPrice < smartTakeProfit))
          || (signal.direction === 'SELL' && !(smartTakeProfit < marketPrice && marketPrice < stopLoss))) {
          lastTradeError = 'Smart Order skipped: current price is outside configured SL/TP.';
          this.logger.warn(lastTradeError);
          continue;
        }
      }
      try {
        const comment = `TG-${trace.messageId}`;
        let ticket: number | undefined;
        let recoveredPending: boolean | undefined;
        let intentId: string | undefined;
        if (intentsOn && this.orderIntents) {
          // Durable record BEFORE /OrderSend; its unique key blocks a second send for this target.
          const begun = await this.orderIntents.begin({
            ownerId,
            accountId: target.accountId,
            groupId: trace.groupId,
            messageId: trace.messageId,
            leg,
            occurrence: occurrences[targetIndex]!,
            comment,
            symbol: brokerSymbol,
            side: signal.direction,
            volume: target.volume,
            orderType: String(plan.orderType),
          });
          if (begun.status === 'duplicate') {
            lastTradeError = `Order for ${brokerSymbol} on account …${target.accountId.slice(-6)} was already attempted for this signal; not sent again.`;
            this.logger.warn(`TG auto-trade: ${lastTradeError}`);
            continue;
          }
          if (begun.status === 'error') {
            lastTradeError = 'Could not record the order before sending, so it was not sent.';
            this.logger.error(`TG auto-trade: ${lastTradeError} acct ${target.accountId.slice(-6)} msg ${trace.messageId}`);
            continue;
          }
          intentId = begun.id;
        }
        try {
          for (let retries = 0; ; retries += 1) {
            try {
              const placed = await this.brokers.placeOrder(ownerId, target.accountId, {
                symbol: brokerSymbol,
                orderType: plan.orderType,
                side: signal.direction,
                volume: target.volume,
                price: plan.price,
                stopLoss,
                takeProfit: brokerTp,
                comment,
              });
              ticket = placed.execution.order ?? undefined;
              break;
            } catch (error) {
              if (!trace.retryInvalidPrice || retries >= INVALID_PRICE_RETRIES || !isInvalidPriceError(error)) throw error;
              const quote = await this.brokers.symbolQuote(ownerId, target.accountId, brokerSymbol).catch(() => undefined);
              if (!quote || !(quote.bid > 0) || !(quote.ask >= quote.bid)) throw error;
              const refused = plan.orderType;
              plan = planMt5Order({ signal, bid: quote.bid, ask: quote.ask, tolerancePoints });
              this.logger.warn(
                `TG auto-trade: ${refused} price refused, trying ${plan.orderType} at bid ${quote.bid} ask ${quote.ask} · msg ${trace.messageId}`,
              );
            }
          }
        } catch (error) {
          if (!(error instanceof MetaRpcUnknownOutcomeError)) {
            if (intentId) {
              await this.orderIntents!.settle(intentId, {
                state: 'failed',
                error: error instanceof Error ? error.message : String(error),
              });
            }
            throw error;
          }
          // Never resend: look for the order the broker may have created, after a short settle delay.
          await new Promise((resolve) => setTimeout(resolve, this.recoveryDelayMs));
          const recovered = await this.brokers.recoverOrderByComment(ownerId, target.accountId, {
            comment,
            symbol: brokerSymbol,
            side: signal.direction,
            volume: target.volume,
            excludeTickets: executions
              .filter((row) => String(row.accountId) === target.accountId)
              .map((row) => row.tradeTicket),
          });
          if (!recovered) {
            if (intentId) {
              await this.orderIntents!.settle(intentId, { state: 'unknown', error: 'Broker did not confirm; no matching order found yet.' });
            }
            throw new Error(
              `Order outcome unknown for ${brokerSymbol} ${signal.direction} ${target.volume} (broker did not confirm; `
              + 'no matching order found; NOT resent). Check MT5 before acting.',
            );
          }
          this.logger.warn(
            `TG order recovered after unknown outcome: acct ${target.accountId.slice(-6)} ticket ${recovered.ticket} msg ${trace.messageId}`,
          );
          ticket = recovered.ticket;
          recoveredPending = recovered.pending;
          if (intentId) {
            await this.orderIntents!.settle(intentId, { state: 'recovered', ticket, pending: recovered.pending });
            intentId = undefined;
          }
        }
        if (ticket == null || (trace.smartOrder && ticket <= 0)) {
          if (intentId) {
            await this.orderIntents!.settle(intentId, { state: 'unknown', error: 'Broker returned no order ticket.' });
          }
          if (trace.smartOrder) lastTradeError = 'Broker did not return an order ticket.';
          continue;
        }
        const pending = recoveredPending ?? (plan.pending || !isMarketExecutionType(plan.orderType));
        if (intentId) await this.orderIntents!.settle(intentId, { state: 'placed', ticket, pending });
        let entryPrice: number | undefined;
        let brokerSl = stopLoss;
        if (!pending) {
          try {
            const snap = await this.brokers.listOpenPositions(ownerId, target.accountId, {
              includeAccountSummary: false,
            });
            const pos = snap.positions.find((p) => p.ticket === ticket);
            if (pos) {
              entryPrice = pos.priceOpen;
              if (pos.stopLoss && pos.stopLoss > 0) brokerSl = pos.stopLoss;
            }
          } catch {
            /* filled on next trail tick */
          }
        }
        const execRow: TelegramSignalTradeExecution = {
          accountId: new Types.ObjectId(target.accountId),
          tradeTicket: ticket,
          tradePending: pending,
          entryPrice,
          currentStopLoss: brokerSl,
          ...(trace.smartOrder ? { smartStopLoss: stopLoss, smartTakeProfit, smartVolume: target.volume } : {}),
          maxFavorablePrice: entryPrice,
          trailStepsApplied: 0,
        };
        if (target.profitProtect?.enabled) {
          execRow.profitProtectPhase = 'ACTIVE';
          execRow.profitProtectCycles = 0;
        }
        executions.push(execRow);
        const placeNote = formatTgOrderPlacedNotification({
          symbol: signal.symbol,
          direction: signal.direction,
          ticket,
          pending,
          volume: target.volume,
        });
        this.pushNotify.notifyOwner(ownerId, {
          title: placeNote.title,
          body: placeNote.body,
          kind: 'success',
          source: 'telegram-signal',
          href: '/telegram-group-signals',
          dedupKey: `tg:place:${trace.groupId}:${trace.messageId}:${ticket}`,
          voiceSpeech: placeNote.voiceSpeech,
        });
        if (!pending && entryPrice !== undefined && entryPrice > 0) {
          executions[executions.length - 1].tradeActiveNotifiedAt = new Date();
        }
        this.logger.log(
          `TG auto-trade ${plan.orderType} ${signal.symbol} ${signal.direction} · acct ${target.accountId.slice(-6)} · vol ${target.volume} · ticket ${ticket} · msg ${trace.messageId}`,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        lastTradeError = msg.slice(0, 240);
        this.logger.error(`TG auto-trade failed for ${target.accountId}: ${msg.slice(0, 200)}`);
      }
    }

    if (executions.length === 0) {
      const errNote = lastTradeError ?? 'No MT5 order sent (check broker Connect).';
      if (trace.appendExecutions) {
        const existing = await this.records
          .findOne({
            ownerId: new Types.ObjectId(ownerId),
            groupId: trace.groupId,
            messageId: trace.messageId,
          })
          .select('tradeExecutions')
          .lean()
          .exec();
        if ((existing?.tradeExecutions?.length ?? 0) > 0) {
          await this.records
            .findOneAndUpdate(
              {
                ownerId: new Types.ObjectId(ownerId),
                groupId: trace.groupId,
                messageId: trace.messageId,
              },
              { tradeExecutionError: errNote },
            )
            .exec();
          if (lastTradeError && trace.updateLinkOnError) {
            await this.links
              .updateOne({ ownerId: new Types.ObjectId(ownerId) }, { lastError: `Auto-trade: ${lastTradeError}` })
              .exec();
          }
          void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
            symbol: signal.symbol,
            direction: signal.direction,
            error: errNote,
            groupId: trace.groupId,
            messageId: trace.messageId,
            accountHint: lastTradeError ? targets[targets.length - 1]?.accountId : undefined,
          });
          return { executions: [], error: errNote };
        }
      }
      await this.records
        .findOneAndUpdate(
          {
            ownerId: new Types.ObjectId(ownerId),
            groupId: trace.groupId,
            messageId: trace.messageId,
          },
          { tradeExecutionError: errNote },
          { upsert: true, setDefaultsOnInsert: true },
        )
        .exec();
      if (lastTradeError && trace.updateLinkOnError) {
        await this.links
          .updateOne({ ownerId: new Types.ObjectId(ownerId) }, { lastError: `Auto-trade: ${lastTradeError}` })
          .exec();
      }
      void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
        symbol: signal.symbol,
        direction: signal.direction,
        error: errNote,
        groupId: trace.groupId,
        messageId: trace.messageId,
        accountHint: lastTradeError ? targets[targets.length - 1]?.accountId : undefined,
      });
      return { executions: [], error: errNote };
    }

    if (trace.updateLinkOnError && (!trace.smartOrder || !lastTradeError)) {
      await this.links
        .updateOne({ ownerId: new Types.ObjectId(ownerId) }, { $unset: { lastError: 1 } })
        .exec();
    }

    let mergedExecutions = executions;
    if (trace.appendExecutions) {
      const existing = await this.records
        .findOne({
          ownerId: new Types.ObjectId(ownerId),
          groupId: trace.groupId,
          messageId: trace.messageId,
        })
        .select('tradeExecutions')
        .lean()
        .exec();
      mergedExecutions = [...(existing?.tradeExecutions ?? []), ...executions];
    }
    const primary = mergedExecutions[0] ?? executions[0];
    await this.records
      .findOneAndUpdate(
        {
          ownerId: new Types.ObjectId(ownerId),
          groupId: trace.groupId,
          messageId: trace.messageId,
        },
        {
          ownerId: new Types.ObjectId(ownerId),
          groupId: trace.groupId,
          messageId: trace.messageId,
          ingestKind: signal.ingestKind ?? 'live',
          payload: { ...telegramSignalPayloadForDb(signal), status: 'NOTIFIED' },
          status: 'NOTIFIED',
          tradeExecutions: mergedExecutions,
          tradeTicket: primary.tradeTicket,
          tradePending: primary.tradePending,
          tradeAccountId: primary.accountId,
          rawMessage: trimTelegramRawMessageForDb(signal.rawMessage ?? ''),
          ...(trace.smartOrder && lastTradeError
            ? { tradeExecutionError: `Some Smart Orders failed: ${lastTradeError}` }
            : { $unset: { tradeExecutionError: 1 } }),
        },
        { upsert: true, setDefaultsOnInsert: true },
      )
      .exec();
    if (lastTradeError) {
      const partialErr = trace.smartOrder
        ? `Some Smart Orders failed: ${lastTradeError}`
        : lastTradeError;
      void this.tgNotifier.maybeNotifyAutoTradeFailed(ownerId, {
        symbol: signal.symbol,
        direction: signal.direction,
        error: partialErr,
        groupId: trace.groupId,
        messageId: trace.messageId,
        accountHint: targets[targets.length - 1]?.accountId,
      });
    }
    return { executions, error: trace.smartOrder ? lastTradeError : undefined };
  }

  async onSignalMessageDeleted(ownerId: string, groupId: string, messageId: number): Promise<void> {
    const link = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
    if (!link?.autoTradeEnabled) return;

    let recordId: Types.ObjectId | undefined;
    let tradeExecutions: TelegramIngestedSignal['tradeExecutions'] = [];
    let tradeTicket: number | undefined;
    let tradePending = false;
    let payload: TelegramIngestedSignal['payload'] | undefined;
    let tradeAccountId: Types.ObjectId | undefined;

    for (const gid of telegramChatIdAliases(groupId)) {
      const row = await this.records
        .findOne({
          ownerId: new Types.ObjectId(ownerId),
          groupId: gid,
          messageId,
        })
        .exec();
      if (!row?.tradeTicket && !(row?.tradeExecutions?.length)) continue;
      recordId = row._id as Types.ObjectId;
      tradeExecutions = row.tradeExecutions ?? [];
      tradeTicket = row.tradeTicket;
      tradePending = Boolean(row.tradePending);
      payload = row.payload;
      tradeAccountId = row.tradeAccountId;
      break;
    }
    if (!recordId) return;

    const closable =
      tradeExecutions.length > 0
        ? tradeExecutions.filter((row) => row.tradeTicket > 0)
        : tradeTicket
          ? [
              {
                accountId: tradeAccountId ?? link.autoTradeAccountId!,
                tradeTicket,
                tradePending,
              },
            ]
          : [];

    if (closable.length === 0) return;

    let closedAny = false;
    for (const row of closable) {
      const accountId = String(row.accountId ?? '');
      if (!accountId) continue;
      try {
        await this.brokers.cancelOrCloseByTicket(ownerId, accountId, row.tradeTicket);
        closedAny = true;
        this.logger.log(
          `TG delete: closed/cancelled ticket ${row.tradeTicket} on ${accountId.slice(-6)} for msg ${groupId}/${messageId}`,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `TG delete action failed ${groupId}/${messageId} ticket ${row.tradeTicket}: ${msg.slice(0, 160)}`,
        );
      }
    }

    if (!closedAny) return;

    await this.records.findByIdAndUpdate(recordId, {
      status: 'CANCELLED',
      payload: payload ? { ...payload, status: 'CANCELLED' } : undefined,
    });
  }
}