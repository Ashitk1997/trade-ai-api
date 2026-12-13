import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { JournalService, JournalRowDto } from './journal.service';

@Controller('fusion-agent/journal')
@UseGuards(AuthGuard)
export class FusionAgentJournalController {
  constructor(private readonly journal: JournalService) {}

  @Get('strategies/learned')
  learnedStrategies(@Req() request: AuthenticatedRequest) {
    return this.journal.listStrategies(request.user.id);
  }

  @Post('strategies/rebuild-learned')
  rebuildLearned(@Req() request: AuthenticatedRequest) {
    return this.journal.rebuildLearnedFromStudies(request.user.id);
  }

  @Patch('strategies/learned/:name')
  setLearnedEnabled(
    @Req() request: AuthenticatedRequest,
    @Param('name') name: string,
    @Body() body: { enabled?: boolean },
  ) {
    if (body.enabled == null) throw new BadRequestException('Body must include { "enabled": true|false }');
    return this.journal.setStrategyEnabled(request.user.id, name, Boolean(body.enabled));
  }

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    return this.journal.list(request.user.id);
  }

  @Post('import')
  async importRows(@Req() request: AuthenticatedRequest, @Body() body: { rows: JournalRowDto[] }) {
    const result = await this.journal.importRows(request.user.id, body.rows);
    return { imported: result.inserted, skipped: result.skipped };
  }

  @Post('import/csv')
  importCsv(@Req() request: AuthenticatedRequest, @Body() body: { csv: string }) {
    const rows = this.journal.parseCsv(body.csv);
    return this.journal.importRows(request.user.id, rows);
  }

  @Post('import/excel')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }))
  async importExcel(
    @Req() request: AuthenticatedRequest,
    @UploadedFile() file?: { buffer: Buffer; originalname?: string },
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Upload a file in the "file" field');
    }
    const name = file.originalname?.toLowerCase() ?? '';
    if (!name.endsWith('.xlsx') && !name.endsWith('.xls')) {
      throw new BadRequestException('Only .xlsx or .xls files are supported');
    }
    const rows = this.journal.parseExcel(file.buffer);
    if (!rows.length) {
      throw new BadRequestException('No valid rows found; check headers (callAt, symbol, side, entry, sl)');
    }
    const result = await this.journal.importRows(request.user.id, rows);
    return { imported: result.inserted, skipped: result.skipped, rows: rows.length };
  }

  @Post('cleanup-duplicates')
  cleanupDuplicates() {
    return this.journal.cleanupDuplicates().then((removed) => ({ removed }));
  }

  @Post('cleanup-bad-studies')
  cleanupBadStudies() {
    return this.journal.purgeBadStudies().then((removed) => ({ removed }));
  }

  @Post(':id/analyze')
  analyze(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Query('force') force?: string) {
    return this.journal.analyze(request.user.id, id, force === 'true' || force === '1');
  }

  @Get(':id/study')
  async studyView(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    const result = await this.journal.getStudyResult(request.user.id, id);
    if (!result) throw new NotFoundException('Study not run yet for this call');
    return result;
  }

  @Get(':id/analysis')
  analysis(@Param('id') id: string) {
    return this.journal.getAnalysis(id);
  }
}