import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  CreateParserTemplateDto,
  ParserTemplatePreviewDto,
  UpdateParserTemplateDto,
} from './dto/telegram-parser-template.dto';
import { TelegramParserTemplate } from './schemas/telegram-parser-template.schema';
import { parseTelegramGroupSignal } from './parse-telegram-group-signal.util';
import type { StandardizedTelegramSignal } from './telegram-group-signal.types';
import { telegramChatIdsMatch } from './telegram-chat-id.util';
import {
  applyParserTemplate,
  learnParserTemplate,
  PARSER_TEMPLATE_LIMITS,
  ParsedTemplateSignal,
  ParserLineRole,
  ParserRule,
  TemplateParseResult,
} from './telegram-parser-template.util';

type CachedTemplate = {
  id: string;
  name: string;
  groupIds: string[];
  defaultSymbol?: string;
  rules: ParserRule[];
};

export type TemplateMatch =
  | { kind: 'none' }
  | { kind: 'ok'; templateId: string; templateName: string; signal: ParsedTemplateSignal }
  | { kind: 'failed'; templateName: string; reason: string };

/** How long the listener process keeps an owner's templates (saves happen in the API process). */
const CACHE_MS = 15_000;

function cleanRoles(roles?: Array<string | null | undefined>): Array<ParserLineRole | null> {
  return (roles ?? []).map((r) => (r ? (r as ParserLineRole) : null));
}

@Injectable()
export class TelegramParserTemplateService {
  private readonly cache = new Map<string, { expires: number; rows: CachedTemplate[] }>();

  constructor(
    @InjectModel(TelegramParserTemplate.name)
    private readonly templates: Model<TelegramParserTemplate>,
  ) {}

  async list(ownerId: string) {
    const rows = await this.templates
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .sort({ createdAt: 1 })
      .lean()
      .exec();
    return rows.map((r) => this.serialize(r));
  }

  preview(dto: ParserTemplatePreviewDto) {
    const learned = learnParserTemplate({
      sampleMessage: dto.sampleMessage,
      selectedText: dto.selectedText,
      roles: cleanRoles(dto.roles),
    });
    const template = { rules: learned.rules, defaultSymbol: dto.defaultSymbol };
    return {
      ...learned,
      sampleResult: applyParserTemplate(template, dto.sampleMessage),
      testResult: dto.testMessage?.trim() ? applyParserTemplate(template, dto.testMessage) : undefined,
    };
  }

  async create(ownerId: string, dto: CreateParserTemplateDto) {
    const ownerOid = new Types.ObjectId(ownerId);
    const count = await this.templates.countDocuments({ ownerId: ownerOid }).exec();
    if (count >= PARSER_TEMPLATE_LIMITS.maxTemplatesPerOwner) {
      throw new BadRequestException(`At most ${PARSER_TEMPLATE_LIMITS.maxTemplatesPerOwner} templates.`);
    }
    const learned = this.learnOrThrow(dto.sampleMessage, dto.selectedText, dto.roles, dto.defaultSymbol);
    const row = await this.templates.create({
      ownerId: ownerOid,
      name: dto.name.trim(),
      enabled: dto.enabled ?? true,
      groupIds: this.cleanGroupIds(dto.groupIds),
      defaultSymbol: dto.defaultSymbol?.trim() || undefined,
      sampleMessage: dto.sampleMessage,
      selectedText: dto.selectedText,
      lineRoles: cleanRoles(dto.roles).map((r) => r ?? ''),
      rules: learned.rules,
    });
    this.cache.delete(ownerId);
    return this.serialize(row.toObject());
  }

  async update(ownerId: string, id: string, dto: UpdateParserTemplateDto) {
    const row = await this.findOwned(ownerId, id);
    const sample = dto.sampleMessage ?? row.sampleMessage;
    const selected = dto.selectedText ?? row.selectedText;
    const roles = dto.roles ?? row.lineRoles;
    const defaultSymbol = dto.defaultSymbol !== undefined ? dto.defaultSymbol : row.defaultSymbol;
    const learned = this.learnOrThrow(sample, selected, roles, defaultSymbol);
    row.set({
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      ...(dto.groupIds !== undefined ? { groupIds: this.cleanGroupIds(dto.groupIds) } : {}),
      defaultSymbol: defaultSymbol?.trim() || undefined,
      sampleMessage: sample,
      selectedText: selected,
      lineRoles: cleanRoles(roles).map((r) => r ?? ''),
      rules: learned.rules,
    });
    await row.save();
    this.cache.delete(ownerId);
    return this.serialize(row.toObject());
  }

  async remove(ownerId: string, id: string) {
    const row = await this.findOwned(ownerId, id);
    await row.deleteOne();
    this.cache.delete(ownerId);
    return { deleted: true };
  }

  /**
   * Read a message with the owner's enabled templates for this group.
   * Group-specific templates are tried before "all groups" ones; the first success wins.
   */
  async parseForGroup(ownerId: string, groupId: string, text: string): Promise<TemplateMatch> {
    const rows = (await this.enabledTemplates(ownerId)).filter(
      (t) => t.groupIds.length === 0 || t.groupIds.some((g) => telegramChatIdsMatch(g, groupId)),
    );
    if (rows.length === 0) return { kind: 'none' };
    rows.sort((a, b) => Number(b.groupIds.length > 0) - Number(a.groupIds.length > 0));
    let firstFail: { templateName: string; reason: string } | undefined;
    for (const t of rows) {
      const res: TemplateParseResult = applyParserTemplate(t, text);
      if (res.ok) return { kind: 'ok', templateId: t.id, templateName: t.name, signal: res.signal };
      firstFail ??= { templateName: t.name, reason: res.reason };
    }
    return { kind: 'failed', ...firstFail! };
  }

  /**
   * Templates first, then the built-in parser. Same result shape as `parseTelegramGroupSignal`.
   * When both fail and a template was tried, the template's reason is reported (it is the user's format).
   */
  async parseSignal(
    ownerId: string,
    input: Parameters<typeof parseTelegramGroupSignal>[0],
  ): Promise<StandardizedTelegramSignal | { rejected: true; reason: string; rawMessage: string }> {
    const match = await this.parseForGroup(ownerId, input.groupId, input.text);
    if (match.kind === 'ok') {
      return {
        ...match.signal,
        source: {
          type: 'TELEGRAM',
          groupId: input.groupId,
          groupName: input.groupName,
          messageId: input.messageId,
          senderId: input.senderId,
          messageTimestamp: input.messageTimestamp,
        },
        status: 'RECEIVED',
        rawMessage: input.text,
        ingestKind: input.ingestKind,
      };
    }
    const builtIn = parseTelegramGroupSignal(input);
    if ('rejected' in builtIn && match.kind === 'failed') {
      return { ...builtIn, reason: `Template "${match.templateName}": ${match.reason}` };
    }
    return builtIn;
  }

  /**
   * Why a message must not be auto-traded because of a template that is switched off, or null when it may be.
   * In a group that has an OFF template, only messages read by an ON template are traded: the built-in parser
   * would otherwise trade the very format the user switched off. An OFF template for "all groups" blocks only
   * the messages it can read itself, so it never stops unrelated groups.
   * Read from the database each time, so a switch works on the next message.
   */
  async autoTradeBlockReason(ownerId: string, groupId: string, text: string): Promise<string | null> {
    const docs = await this.templates
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select('name enabled groupIds defaultSymbol rules')
      .lean()
      .exec();
    const covering = docs.filter(
      (t) => !t.groupIds?.length || t.groupIds.some((g) => telegramChatIdsMatch(g, groupId)),
    );
    const reads = (t: (typeof docs)[number]) =>
      applyParserTemplate(
        { defaultSymbol: t.defaultSymbol, rules: (t.rules ?? []).map((r) => ({ role: r.role, label: r.label ?? [] })) },
        text,
      ).ok;
    const off = covering.filter((t) => !t.enabled);
    if (off.length === 0 || covering.some((t) => t.enabled && reads(t))) return null;
    const blocking = off.find(reads) ?? off.find((t) => t.groupIds?.length);
    return blocking ? `Auto-trade skipped: template "${blocking.name}" is OFF.` : null;
  }

  private async enabledTemplates(ownerId: string): Promise<CachedTemplate[]> {
    const hit = this.cache.get(ownerId);
    if (hit && hit.expires > Date.now()) return [...hit.rows];
    const docs = await this.templates
      .find({ ownerId: new Types.ObjectId(ownerId), enabled: true })
      .sort({ createdAt: 1 })
      .select('name groupIds defaultSymbol rules')
      .lean()
      .exec();
    const rows: CachedTemplate[] = docs.map((d) => ({
      id: String(d._id),
      name: d.name,
      groupIds: d.groupIds ?? [],
      defaultSymbol: d.defaultSymbol,
      rules: (d.rules ?? []).map((r) => ({ role: r.role, label: r.label ?? [] })),
    }));
    this.cache.set(ownerId, { expires: Date.now() + CACHE_MS, rows });
    return [...rows];
  }

  private learnOrThrow(
    sample: string,
    selected: string,
    roles: Array<string | null | undefined> | undefined,
    defaultSymbol: string | undefined,
  ) {
    const learned = learnParserTemplate({ sampleMessage: sample, selectedText: selected, roles: cleanRoles(roles) });
    const res = applyParserTemplate({ rules: learned.rules, defaultSymbol }, sample);
    if (!res.ok) {
      throw new BadRequestException(`The sample message cannot be read with these lines: ${res.reason}`);
    }
    return learned;
  }

  private cleanGroupIds(ids?: string[]): string[] {
    return [...new Set((ids ?? []).map((g) => g.trim()).filter(Boolean))];
  }

  private async findOwned(ownerId: string, id: string) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Template not found.');
    const row = await this.templates
      .findOne({ _id: new Types.ObjectId(id), ownerId: new Types.ObjectId(ownerId) })
      .exec();
    if (!row) throw new NotFoundException('Template not found.');
    return row;
  }

  private serialize(r: {
    _id: unknown;
    name: string;
    enabled: boolean;
    groupIds?: string[];
    defaultSymbol?: string;
    sampleMessage: string;
    selectedText: string;
    lineRoles?: Array<string | null>;
    rules?: ParserRule[];
    createdAt?: Date;
    updatedAt?: Date;
  }) {
    return {
      id: String(r._id),
      name: r.name,
      enabled: r.enabled,
      groupIds: r.groupIds ?? [],
      defaultSymbol: r.defaultSymbol ?? '',
      sampleMessage: r.sampleMessage,
      selectedText: r.selectedText,
      lineRoles: (r.lineRoles ?? []).map((x) => x || null),
      rules: (r.rules ?? []).map((x) => ({ role: x.role, label: x.label ?? [] })),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}
