import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { BillingService } from '../billing/billing.service';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { applyAccountTradingPatch } from '../brokers/broker-account-controls';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { isVisibleStrategyId, mergeStrategyParams, STRATEGY_CATALOG } from './strategy-catalog';
import {
  defaultAssignmentExecution,
  normalizeAssignmentExecution,
  normalizeAssignmentRisk,
  normalizeSymbols,
  normalizeTimeframes,
} from './strategy-assignment.defaults';
import {
  StrategyAssignment,
  StrategyAssignmentDocument,
} from './strategy-assignment.schema';
import {
  StrategyDefinitionRecord,
  StrategyDefinitionDocument,
} from './strategy-definition.schema';
import { isStrategyId, StrategyDefinition, StrategyId } from './strategy.types';
import {
  CreateStrategyAssignmentDto,
  PublishStrategyVersionDto,
  UpdateStrategyAssignmentDto,
} from './dto/strategy-assignment.dto';

export class StrategyLibraryService implements OnModuleInit {
  private readonly logger = new Logger(StrategyLibraryService.name);

  constructor(
    @InjectModel(StrategyDefinitionRecord.name) private readonly definitions: Model<StrategyDefinitionRecord>,
    @InjectModel(StrategyAssignment.name) private readonly assignments: Model<StrategyAssignment>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly billing: BillingService,
  ) {}

  async onModuleInit() {
    try {
      await this.seedVersions(STRATEGY_CATALOG);
    } catch (error) {
      this.logger.warn(
        `Strategy library seed failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async seedVersions(entries: readonly StrategyDefinition[]) {
    for (const entry of entries) {
      if (!isStrategyId(entry.id)) continue;
      await this.definitions.updateOne(
        { strategyKey: entry.id, version: 1 },
        {
          $setOnInsert: {
            strategyKey: entry.id,
            version: 1,
            name: entry.name,
            description: entry.description,
            parameterDefaults: Object.fromEntries(
              Object.entries(entry.defaults).filter((pair): pair is [string, number] => typeof pair[1] === 'number'),
            ),
            status: 'ACTIVE',
          },
        },
        { upsert: true },
      );
    }
  }

  async listLibrary() {
    const rows = await this.definitions.find().sort({ strategyKey: 1, version: -1 }).exec();
    return rows
      .filter((row) => isVisibleStrategyId(row.strategyKey))
      .map((row) => this.toPublicDefinition(row));
  }

  async publishVersion(input: PublishStrategyVersionDto) {
    const catalog = STRATEGY_CATALOG.find((item) => item.id === input.strategyKey);
    if (!catalog) throw new BadRequestException('Unknown strategy.');
    const existing = await this.definitions.find({ strategyKey: input.strategyKey }).exec();
    const latest = existing.reduce((max, row) => Math.max(max, row.version), 0);
    const parameterDefaults = this.snapshotParameters(input.strategyKey, input.parameterDefaults);
    try {
      const created = await this.definitions.create({
        strategyKey: input.strategyKey,
        version: latest + 1,
        name: input.name?.trim() || catalog.name,
        description: input.description?.trim() || catalog.description,
        parameterDefaults,
        status: 'ACTIVE',
      });
      this.logger.log(`strategy_version strategyKey=${input.strategyKey} version=${latest + 1}`);
      return this.toPublicDefinition(created);
    } catch (error) {
      if (this.isDuplicateKey(error)) {
        throw new ConflictException('That strategy version already exists.');
      }
      throw error;
    }
  }

  async listAssignments(ownerId: string, accountId?: string) {
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) {
      if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
      await this.requireAccount(ownerId, accountId);
      query.accountId = new Types.ObjectId(accountId);
    }
    const rows = await this.assignments.find(query).sort({ createdAt: -1 }).exec();
    return rows.map((row) => this.toPublicAssignment(row));
  }

  async createAssignment(ownerId: string, input: CreateStrategyAssignmentDto) {
    await this.requireAccount(ownerId, input.accountId);
    await this.requireActiveDefinition(input.strategyKey, input.strategyVersion);
    const alreadyAssigned = await this.assignments.findOne({
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(input.accountId),
      strategyKey: input.strategyKey,
    }).exec();
    if (alreadyAssigned) {
      throw new ConflictException('This strategy is already assigned to that account.');
    }
    const trading = applyAccountTradingPatch(
      { enabled: false, tradingMode: 'PAPER_TRADING', liveTradingEnabled: false, tradingAllowed: false },
      {
        enabled: input.enabled,
        tradingMode: input.tradingMode,
        liveTradingEnabled: input.liveTradingEnabled,
      },
    );
    const risk = normalizeAssignmentRisk(input.risk);
    const execution = normalizeAssignmentExecution(
      input.execution,
      defaultAssignmentExecution(input.accountId, input.strategyKey),
    );
    if (trading.enabled) {
      await this.billing.assertCanEnableStrategy(ownerId, await this.billing.countActiveStrategySlots(ownerId));
    }
    try {
      const created = await this.assignments.create({
        ownerId: new Types.ObjectId(ownerId),
        accountId: new Types.ObjectId(input.accountId),
        strategyKey: input.strategyKey,
        strategyVersion: input.strategyVersion,
        enabled: trading.enabled,
        symbols: normalizeSymbols(input.symbols),
        timeframes: normalizeTimeframes(input.timeframes),
        tradingMode: trading.tradingMode,
        liveTradingEnabled: trading.liveTradingEnabled,
        risk,
        execution,
      });
      this.logger.log(this.assignmentLog(created));
      return this.toPublicAssignment(created);
    } catch (error) {
      if (this.isDuplicateKey(error)) {
        throw new ConflictException('This strategy is already assigned to that account.');
      }
      throw error;
    }
  }

  async updateAssignment(ownerId: string, assignmentId: string, input: UpdateStrategyAssignmentDto) {
    if (
      input.strategyVersion === undefined
      && input.enabled === undefined
      && input.symbols === undefined
      && input.timeframes === undefined
      && input.tradingMode === undefined
      && input.liveTradingEnabled === undefined
      && input.risk === undefined
      && input.execution === undefined
    ) {
      throw new BadRequestException('Provide an assignment setting to update.');
    }
    const assignment = await this.requireAssignment(ownerId, assignmentId);
    if (input.strategyVersion !== undefined) {
      await this.requireActiveDefinition(assignment.strategyKey, input.strategyVersion);
      assignment.strategyVersion = input.strategyVersion;
    }
    if (input.symbols !== undefined) assignment.symbols = normalizeSymbols(input.symbols);
    if (input.timeframes !== undefined) assignment.timeframes = normalizeTimeframes(input.timeframes);
    const trading = applyAccountTradingPatch(
      {
        enabled: assignment.enabled,
        tradingMode: assignment.tradingMode,
        liveTradingEnabled: assignment.liveTradingEnabled,
        tradingAllowed: false,
      },
      {
        enabled: input.enabled,
        tradingMode: input.tradingMode,
        liveTradingEnabled: input.liveTradingEnabled,
      },
    );
    if (trading.enabled && !assignment.enabled) {
      await this.billing.assertCanEnableStrategy(ownerId, await this.billing.countActiveStrategySlots(ownerId));
    }
    assignment.enabled = trading.enabled;
    assignment.tradingMode = trading.tradingMode;
    assignment.liveTradingEnabled = trading.liveTradingEnabled;
    if (input.risk !== undefined) assignment.risk = normalizeAssignmentRisk(input.risk, assignment.risk);
    if (input.execution !== undefined) {
      assignment.execution = normalizeAssignmentExecution(input.execution, assignment.execution);
    }
    await assignment.save();
    this.logger.log(this.assignmentLog(assignment));
    return this.toPublicAssignment(assignment);
  }

  private async requireAccount(ownerId: string, accountId: string) {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts.findOne({
      _id: accountId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    return account;
  }

  private async requireActiveDefinition(strategyKey: StrategyId, version: number) {
    const definition = await this.definitions.findOne({
      strategyKey,
      version,
      status: 'ACTIVE',
    }).exec();
    if (!definition) throw new NotFoundException('Strategy version not found.');
    return definition;
  }

  private async requireAssignment(ownerId: string, assignmentId: string) {
    if (!isValidObjectId(assignmentId)) throw new NotFoundException('Strategy assignment not found.');
    const assignment = await this.assignments.findOne({
      _id: assignmentId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!assignment) throw new NotFoundException('Strategy assignment not found.');
    return assignment;
  }

  private snapshotParameters(strategyKey: StrategyId, input: Record<string, unknown> | undefined) {
    const snapshot = mergeStrategyParams(strategyKey, undefined);
    for (const [key, value] of Object.entries(input ?? {})) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new BadRequestException(`Parameter ${key} must be a finite number.`);
      }
      snapshot[key] = value;
    }
    return snapshot;
  }

  private toPublicDefinition(definition: StrategyDefinitionDocument) {
    return {
      id: definition.id,
      strategyKey: definition.strategyKey,
      version: definition.version,
      name: definition.name,
      description: definition.description,
      parameterDefaults: { ...definition.parameterDefaults },
      status: definition.status,
    };
  }

  private toPublicAssignment(assignment: StrategyAssignmentDocument) {
    return {
      id: assignment.id,
      accountId: String(assignment.accountId),
      strategyKey: assignment.strategyKey,
      strategyVersion: assignment.strategyVersion,
      enabled: assignment.enabled,
      symbols: [...assignment.symbols],
      timeframes: [...assignment.timeframes],
      tradingMode: assignment.tradingMode,
      liveTradingEnabled: assignment.liveTradingEnabled,
      risk: { ...assignment.risk },
      execution: { ...assignment.execution },
      updatedAt: typeof assignment.get === 'function'
        ? assignment.get('updatedAt')
        : (assignment as { updatedAt?: Date }).updatedAt,
    };
  }

  private assignmentLog(assignment: StrategyAssignmentDocument): string {
    return `strategy_assignment accountId=${String(assignment.accountId)} strategyKey=${assignment.strategyKey} strategyVersion=${assignment.strategyVersion} enabled=${assignment.enabled} tradingMode=${assignment.tradingMode} liveTradingEnabled=${assignment.liveTradingEnabled}`;
  }

  private isDuplicateKey(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
  }
}
