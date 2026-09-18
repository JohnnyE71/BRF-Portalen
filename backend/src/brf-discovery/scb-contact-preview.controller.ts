import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ScbContactImportService } from './scb-contact-import.service';
import type { ScbContactImportField } from './scb-contact-import.service';
import { ScbContactPreviewService } from './scb-contact-preview.service';

export class CreateScbContactPreviewDto {
  @IsString()
  @MinLength(4)
  municipalityCode!: string;
}

export class ListScbContactPreviewRunsDto {
  @IsOptional()
  @IsString()
  municipalityCode?: string;
}

/**
 * DEL19/Bolagsverket-mönstret (apply-bolagsverket-fields.dto.ts): frontend
 * skickar ENDAST en väljare (preview-item-id + fält) - ALDRIG själva
 * värdet. Servern hämtar alltid ett FÄRSKT värde direkt från SCB innan
 * import (`ScbContactImportService`, oförändrad, DEL 2).
 */
export class ScbContactImportSelectionDto {
  @IsString()
  itemId!: string;

  @IsIn(['PHONE', 'EMAIL'])
  field!: ScbContactImportField;
}

// DEL36 STOPPREGEL: max 20 kontaktvärden per Partille-pilot - detta taket
// är medvetet högre (en generell administrativ gräns "litet och
// kontrollerat", samma princip som CreateWorkItemsBatchDto) för att inte
// koda in pilotens exakta gräns i den generella importmekanismen.
const MAX_IMPORT_BATCH_SIZE = 100;

export class ImportScbContactsFromRunDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IMPORT_BATCH_SIZE)
  @ValidateNested({ each: true })
  @Type(() => ScbContactImportSelectionDto)
  items!: ScbContactImportSelectionDto[];
}

/**
 * BRF-023E DEL 6: `/scb-discovery/contact-previews` blev ett asynkront,
 * persistent run-mönster (skalar BRF-023D:s synkrona Askersund-lagom
 * variant) - se `ScbContactPreviewService`s klasskommentar. `POST()`
 * svarar omedelbart med ett run-id (DEL 6); `GET :runId` pollas för
 * status/progress; `GET :runId/items` läser den persisterade
 * resultatlistan (filter/sök sker client-side, DEL 15).
 */
@Controller('scb-discovery/contact-previews')
export class ScbContactPreviewController {
  constructor(
    private readonly preview: ScbContactPreviewService,
    private readonly importer: ScbContactImportService,
  ) {}

  @Post()
  startPreview(@Body() dto: CreateScbContactPreviewDto) {
    return this.preview.startPreview(dto.municipalityCode);
  }

  /** DEL 24: historik över tidigare körningar, ev. filtrerat per kommun. */
  @Get()
  listRuns(@Query() query: ListScbContactPreviewRunsDto) {
    return this.preview.listRuns(query.municipalityCode);
  }

  // DEL 30: MÅSTE registreras FÖRE `:runId` - annars fångas "global"
  // felaktigt som ett run-id (samma lärdom som ScbCoverageController).
  @Get('global')
  getGlobalSummary() {
    return this.preview.getGlobalContactSummary();
  }

  @Get(':runId')
  getRun(@Param('runId') runId: string) {
    return this.preview.getRun(runId);
  }

  @Get(':runId/items')
  getItems(@Param('runId') runId: string) {
    return this.preview.getItems(runId);
  }

  /** DEL 11: kooperativ avbrytning - kräver att körningen faktiskt pågår. */
  @Post(':runId/cancel')
  cancel(@Param('runId') runId: string) {
    return this.preview.cancelPreview(runId);
  }

  /**
   * DEL 16/19/20: explicit, run-skopad import. Om körningen är STALE
   * (DEL 23) görs INGET SCB-anrop - samtliga valda poster returneras som
   * SKIPPED_STALE, admin måste köra en ny förhandsgranskning först.
   * Annars delegeras oförändrat till `ScbContactImportService.
   * importSelected()` (DEL 2/17) - staleness är ett preview-run-begrepp
   * som importtjänsten själv inte behöver eller ska känna till.
   */
  @Post(':runId/import')
  async importFromRun(
    @Param('runId') runId: string,
    @Body() dto: ImportScbContactsFromRunDto,
  ) {
    const resolution = await this.preview.resolveItemsForImport(
      runId,
      dto.items,
    );
    if (resolution.stale) {
      return {
        items: dto.items.map((selection) => ({
          organisationNumber: null,
          itemId: selection.itemId,
          field: selection.field,
          outcome: 'SKIPPED_STALE' as const,
          brfId: null,
          value: null,
          message:
            'Förhandsgranskningen är inaktuell (äldre än frescheshetsgränsen) - kör en ny förhandsgranskning innan import.',
        })),
        summary: {
          CREATED: 0,
          ALREADY_EXISTS: 0,
          SKIPPED_INVALID: 0,
          SKIPPED_NO_BRF: 0,
          SKIPPED_MUNICIPALITY_CONFLICT: 0,
          SKIPPED_DUPLICATE_ORG_NUMBER: 0,
          SKIPPED_STALE: dto.items.length,
          FAILED: 0,
        },
      };
    }
    const result = await this.importer.importSelected(
      resolution.resolved,
      resolution.municipalityName,
    );
    return {
      items: result.items.map((item, index) => ({
        ...item,
        itemId: resolution.itemIds[index],
      })),
      summary: { ...result.summary, SKIPPED_STALE: 0 },
    };
  }
}
