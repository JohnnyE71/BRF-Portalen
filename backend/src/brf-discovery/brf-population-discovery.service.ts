import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SvenskBrfPopulationProvider } from './providers/svenskbrf-population.provider';
import type { PopulationFetchResult } from './providers/population-provider.interface';
import {
  matchAgainstExistingBrf,
  ExistingBrfLookup,
} from './matcher/existing-brf-matcher';
import { BrfCandidateService } from './brf-candidate.service';
import {
  BolagsverketCandidateVerificationService,
  BolagsverketVerificationResult,
} from './verification/bolagsverket-candidate-verification.service';
import {
  createPopulationRunSource,
  createPopulationRecordReference,
} from './provenance/population-source';
import { createBolagsverketSource } from '../bolagsverket/provenance/bolagsverket-source';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { classifyScope } from './scope-classification';
import type { DiscoveryScopeStatus } from './discovery-scope-authorization.service';
import {
  BrfPopulationDiscoveryRun,
  BrfPopulationRunMode,
  BrfPopulationRunStatus,
  BrfPopulationSource,
  Prisma,
} from '../../generated/prisma/client';

// BRF-019I DEL 5: den hårdkodade PRODUCTION_ALLOWED_MUNICIPALITIES-
// konstanten (BRF-019B/F) är BORTTAGEN - ersatt av den persistenta
// DiscoveryScopeAuthorization-modellen (se discovery-scope-authorization.
// service.ts). Partille och Mölndal, som redan var explicit godkända, är
// backfyllda dit (se migrationen 20260820070001 samt DOKUMENTATION.md).

// BRF-019J DEL 8: preview är fortfarande READ-ONLY och skriver ALDRIG en
// BrfCandidate/Brf (verkställt av databastriggern från migrationen
// 20260820090000) - detta begränsar bara hur många MATCH-samplerader som
// PERSISTERAS för UI:t (en stor kommun kan ha tusentals nya poster;
// `newCandidates`-räknaren på själva körningen är alltid det FULLSTÄNDIGA,
// okapade antalet).
const PREVIEW_DETAIL_LIMIT = 50;

export interface PreviewRunSummary {
  id: string;
  provider: BrfPopulationSource;
  scopeType: string;
  scopeValue: string;
  municipalityCode: string | null;
  municipalityName: string | null;
  status: BrfPopulationRunStatus;
  startedAt: Date;
  completedAt: Date | null;
  cancelRequestedAt: Date | null;
  errorMessage: string | null;
  populationCount: number;
  existingMatchCount: number;
  newCandidateCount: number;
  conflictCount: number;
  quality: {
    catalogPagesFetched: number;
    catalogEntriesFound: number;
    detailPagesAttempted: number;
    detailPagesSucceeded: number;
    detailPagesFailed: number;
    timeouts: number;
    http404: number;
    redirectFailures: number;
    otherHttpErrors: number;
    parseErrors: number;
    duplicatesRemoved: number;
    hubLinksExcluded: number;
  };
  // BRF-019J DEL 7: TEKNISK täckning av crawlen (detailPagesSucceeded /
  // detailPagesAttempted) - INTE BRF-populationstäckning. `null` innan
  // några detaljsidor ens försökts (undviker en missvisande 0%/100%).
  technicalCoveragePercent: number | null;
  // BRF-019J DEL 8: metadata för den persisterade sample-listan, se
  // getPreviewItems() - `sampleCount`/`totalCount`/`sampleTruncated`.
  sampleCount: number;
  sampleTruncated: boolean;
  // BRF-019I DEL 3/4/12: klassificering + aktiveringsstatus för sökområdet -
  // preview kräver ALDRIG en authorization (§DEL 12/18), men VISAR alltid
  // status så UI:t vet detta INNAN användaren försöker starta något.
  scope: DiscoveryScopeStatus;
}

export interface PreviewItemsResponse {
  runId: string;
  matches: Array<{
    name: string | null;
    organisationNumber: string | null;
    sourceUrl: string | null;
    matchResult: string | null;
  }>;
  sampleCount: number;
  totalCount: number;
  sampleTruncated: boolean;
  errorSamplesByCategory: Record<
    string,
    Array<{ sourceUrl: string | null; errorMessage: string | null }>
  >;
}

function technicalCoveragePercent(
  attempted: number,
  succeeded: number,
): number | null {
  if (attempted === 0) return null;
  return Math.round((succeeded / attempted) * 1000) / 10;
}

/**
 * Buggfix (2026-08-20, Arvika-fyndet): innan detta skrevs en körning vars
 * ALLRA FÖRSTA katalogsida misslyckades (t.ex. ett enskilt transient
 * TIMEOUT som överlevde providerns omförsök, se
 * svenskbrf-population.provider.ts) tyst som COMPLETED med
 * `totalBrfRecords: 0` - OSKILJBART från en kommun som genuint saknar
 * föreningar i källan. `catalogPagesFetched === 0` (INGEN katalogsida
 * någonsin lyckades hämtas) TILLSAMMANS MED minst ett felprov är ett
 * deterministiskt tecken på att crawlen aldrig kunde avgöra populationen
 * - till skillnad från `catalogPagesFetched >= 1` med noll poster, som
 * betyder att källan FAKTISKT tillfrågades och genuint saknade träffar.
 */
function describeCatalogFailure(
  fetchResult: PopulationFetchResult,
): string | null {
  if (fetchResult.quality.catalogPagesFetched > 0) return null;
  const firstError = fetchResult.errorSamples[0];
  if (!firstError) return null;
  return `Kunde inte hämta någon katalogsida för sökområdet - crawlen avbröts innan populationen kunde avgöras (${firstError.category}: ${firstError.message}, ${firstError.url}). Ingen population/kandidat kunde härledas - prova igen.`;
}

// BRF-019I DEL 16: samma svarsform som BRF-019H (bakåtkompatibel), men
// `productionAllowedMunicipalities` läses nu från DiscoveryScopeAuthorization
// istället för en hårdkodad konstant.
export interface BrfDiscoveryConfig {
  previewEnabled: true;
  productionAllowedMunicipalities: string[];
}

/** Kort, icke-känslig sammanfattning för Bolagsverket-verifieringens provenance (§8 - undviker att duplicera hela råsvaret). */
function describeVerificationExcerpt(
  verification: BolagsverketVerificationResult,
): string {
  const parts = [`Verifieringsutfall: ${verification.outcome}`];
  if (verification.bolagsverketName) {
    parts.push(`Bolagsverket namn: ${verification.bolagsverketName}`);
  }
  if (verification.bolagsverketOrganisationForm) {
    parts.push(
      `Organisationsform: ${verification.bolagsverketOrganisationForm}`,
    );
  }
  if (verification.bolagsverketOrganisationFormKod) {
    parts.push(`Formkod: ${verification.bolagsverketOrganisationFormKod}`);
  }
  if (verification.nameComparison) {
    parts.push(`Namnjämförelse: ${verification.nameComparison}`);
  }
  if (verification.errorMessage) {
    parts.push(`Fel: ${verification.errorMessage}`);
  }
  return parts.join(' | ');
}

@Injectable()
export class BrfPopulationDiscoveryService implements OnModuleInit {
  private readonly logger = new Logger(BrfPopulationDiscoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: SvenskBrfPopulationProvider,
    private readonly candidates: BrfCandidateService,
    private readonly verificationService: BolagsverketCandidateVerificationService,
    private readonly scopeAuthorization: DiscoveryScopeAuthorizationService,
  ) {}

  /**
   * BRF-019C: samma orphan-återhämtningsprincip som BulkDiscoveryService
   * (BRF-017) - en process som dör mitt i en körning lämnar raden som
   * RUNNING för alltid, eftersom bakgrundsloopens state bara finns i
   * minnet. Vid en NY processuppstart är varje RUNNING-rad per definition
   * övergiven. Till skillnad från BulkDiscoveryRun finns här inga
   * per-post-rader att återställa till PENDING - körningen markeras
   * direkt FAILED. Ingen automatisk återstart: Population Discovery är
   * verifierat idempotent per kommun (BRF-019B:s återkörningstester, samt
   * BRF-019E:s LOOKUP_ERROR-retry), så en människa kan tryggt starta om via
   * samma /runs-endpoint - detta kan ALDRIG orsaka en dubblettkandidat
   * (BrfCandidate.organisationNumber är unikt, och findExistingForRecord
   * kontrolleras alltid innan en ny rad skapas).
   */
  async onModuleInit(): Promise<void> {
    const orphaned = await this.prisma.brfPopulationDiscoveryRun.updateMany({
      where: { status: BrfPopulationRunStatus.RUNNING },
      data: {
        status: BrfPopulationRunStatus.FAILED,
        completedAt: new Date(),
        errorMessage:
          'Avbruten av en serveromstart (upptäckt vid uppstart). Population Discovery är idempotent per kommun - starta om via POST /brf-discovery/runs.',
      },
    });
    if (orphaned.count > 0) {
      this.logger.warn(
        `${orphaned.count} BrfPopulationDiscoveryRun-rad(er) var RUNNING vid uppstart - markerade FAILED.`,
      );
    }
  }

  private async loadExistingByOrgNumber(): Promise<
    Map<string, ExistingBrfLookup>
  > {
    const brfs = await this.prisma.brf.findMany({
      where: { organisationNumber: { not: null } },
      select: {
        id: true,
        name: true,
        municipality: true,
        organisationNumber: true,
      },
    });
    const map = new Map<string, ExistingBrfLookup>();
    for (const brf of brfs) {
      if (!brf.organisationNumber) continue;
      const normalized = normalizeOrgNumberDigits(brf.organisationNumber);
      if (normalized.length === 10) {
        map.set(normalized, {
          id: brf.id,
          name: brf.name,
          municipality: brf.municipality,
        });
      }
    }
    return map;
  }

  /**
   * BRF-019J DEL 4/10: en preview-run är ett riktigt, persistent jobb -
   * samma run-modell/status-maskin/orphan recovery som DISCOVERY
   * (mode=PREVIEW, se schemakommentaren). Returnerar OMEDELBART (PENDING);
   * själva crawlen sker i bakgrunden (`void this.runPreviewInBackground`).
   * Kräver ALDRIG en DiscoveryScopeAuthorization (§DEL 18: preview är och
   * förblir lättare än skarp discovery) - och gör MEDVETET inga
   * Bolagsverket-anrop (§DEL 18), till skillnad från execute() nedan.
   *
   * §DEL 20: två samtidiga previews för SAMMA scope är inte tillåtet (samma
   * policy som DISCOVERY, se start()) - en pågående PREVIEW blockerar
   * ALDRIG en DISCOVERY-körning för samma scope eller vice versa, de är
   * oberoende jobbköer trots att de delar tabell.
   */
  async startPreview(
    municipality: string,
  ): Promise<{ id: string; status: BrfPopulationRunStatus }> {
    const active = await this.prisma.brfPopulationDiscoveryRun.findFirst({
      where: {
        mode: BrfPopulationRunMode.PREVIEW,
        scopeValue: municipality,
        status: {
          in: [BrfPopulationRunStatus.PENDING, BrfPopulationRunStatus.RUNNING],
        },
      },
    });
    if (active) {
      throw new ConflictException(
        `En förhandsgranskning för "${municipality}" pågår redan (run ${active.id}).`,
      );
    }

    const { scopeType, municipalityCode, municipalityName } =
      await classifyScope(this.prisma, municipality);
    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: this.provider.source,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType,
        scopeValue: municipality,
        municipalityCode,
        municipalityName,
      },
    });

    // Medvetet INTE `await` - se klasskommentaren. Fel fångas i sin helhet
    // av runPreviewInBackground() (markerar körningen FAILED).
    void this.runPreviewInBackground(run.id, municipality, municipalityName);

    return { id: run.id, status: run.status };
  }

  private async runPreviewInBackground(
    runId: string,
    municipality: string,
    municipalityName: string | null,
  ): Promise<void> {
    try {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });
      await this.executePreview(runId, municipality, municipalityName);
    } catch (err) {
      this.logger.error(
        `Preview-run ${runId} misslyckades: ${(err as Error).message}`,
        (err as Error).stack,
      );
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          errorMessage: (err as Error).message,
        },
      });
    }
  }

  /**
   * BRF-019J DEL 5/6/8/13: kärnan i den nya preview-arkitekturen. Läser
   * VERKLIGA tal från källan (samma provider/matcher som DISCOVERY, se
   * execute() nedan) och PERSISTERAR resultatet - men skriver ALDRIG en
   * BrfCandidate eller rör en Brf (§DEL 22, verkställt även på
   * databasnivå av migrationens trigger). Detta är den ENDA metod i denna
   * klass som får sätta mode=PREVIEW-relaterade fält - upsertFromMatch()/
   * verificationService.verify() anropas MEDVETET aldrig härifrån.
   */
  private async executePreview(
    runId: string,
    municipality: string,
    municipalityName: string | null,
  ): Promise<void> {
    const existingByOrgNumber = await this.loadExistingByOrgNumber();
    // Buggfix (2026-08-20, BRF-019J2): matchAgainstExistingBrf() ska
    // jämföra KOMMUN mot KOMMUN, inte POSTORT/scope mot kommun - se
    // kommentaren vid motsvarande rad i execute() nedan för den fulla
    // förklaringen.
    const matchMunicipality = municipalityName ?? municipality;

    const fetchResult = await this.provider.fetchMunicipality(municipality, {
      isCancelled: async () => {
        const fresh = await this.prisma.brfPopulationDiscoveryRun.findUnique({
          where: { id: runId },
          select: { cancelRequestedAt: true },
        });
        return fresh?.cancelRequestedAt != null;
      },
      onProgress: async (partial) => {
        // §DEL 5/11: löpande, LÄSBAR status under en lång crawl - får aldrig
        // stoppa körningen om en enstaka DB-skrivning misslyckas.
        await this.prisma.brfPopulationDiscoveryRun
          .update({ where: { id: runId }, data: { ...partial } })
          .catch((err: Error) =>
            this.logger.warn(
              `Preview-run ${runId}: kunde inte skriva löpande progress: ${err.message}`,
            ),
          );
      },
    });

    let existingMatchCount = 0;
    let newCandidateCount = 0;
    let conflictCount = 0;
    const sampleRows: Prisma.BrfPopulationRunSampleCreateManyInput[] = [];
    for (const record of fetchResult.records) {
      const match = matchAgainstExistingBrf(
        record,
        existingByOrgNumber,
        matchMunicipality,
      );
      if (match.kind === 'EXACT_MATCH') {
        existingMatchCount += 1;
      } else if (match.kind === 'NEW') {
        newCandidateCount += 1;
        if (sampleRows.length < PREVIEW_DETAIL_LIMIT) {
          sampleRows.push({
            runId,
            kind: 'MATCH',
            matchResult: 'NEW',
            name: record.name,
            organisationNumber: record.organisationNumber,
            sourceUrl: record.sourceRecordIdentity,
          });
        }
      } else {
        conflictCount += 1;
      }
    }

    if (sampleRows.length > 0) {
      await this.prisma.brfPopulationRunSample.createMany({
        data: sampleRows,
      });
    }
    if (fetchResult.errorSamples.length > 0) {
      await this.prisma.brfPopulationRunSample.createMany({
        data: fetchResult.errorSamples.map((e) => ({
          runId,
          kind: 'ERROR' as const,
          errorCategory: e.category,
          sourceUrl: e.url,
          errorMessage: e.message,
        })),
      });
    }

    // Buggfix (2026-08-20, Arvika-fyndet): se describeCatalogFailure().
    const catalogFailure = fetchResult.cancelled
      ? null
      : describeCatalogFailure(fetchResult);

    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: {
        status: fetchResult.cancelled
          ? BrfPopulationRunStatus.CANCELLED
          : catalogFailure
            ? BrfPopulationRunStatus.FAILED
            : BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
        errorMessage: catalogFailure,
        totalSourceRecords: fetchResult.records.length,
        totalBrfRecords: fetchResult.records.length,
        exactMatches: existingMatchCount,
        newCandidates: newCandidateCount,
        conflicts: conflictCount,
        errors: fetchResult.quality.detailPagesFailed,
        ...fetchResult.quality,
      },
    });
  }

  private async getPreviewRunRowOrThrow(id: string) {
    const run = await this.prisma.brfPopulationDiscoveryRun.findUnique({
      where: { id },
    });
    if (!run || run.mode !== BrfPopulationRunMode.PREVIEW) {
      throw new BadRequestException(
        `Ingen förhandsgranskning med id ${id} hittades.`,
      );
    }
    return run;
  }

  private async toPreviewRunSummary(
    run: BrfPopulationDiscoveryRun,
  ): Promise<PreviewRunSummary> {
    const scope = await this.scopeAuthorization.describe(
      run.source,
      run.scopeValue,
    );
    const sampleCount = Math.min(run.newCandidates, PREVIEW_DETAIL_LIMIT);
    return {
      id: run.id,
      provider: run.source,
      scopeType: run.scopeType,
      scopeValue: run.scopeValue,
      municipalityCode: run.municipalityCode,
      municipalityName: run.municipalityName,
      status: run.status,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      cancelRequestedAt: run.cancelRequestedAt,
      errorMessage: run.errorMessage,
      populationCount: run.totalBrfRecords,
      existingMatchCount: run.exactMatches,
      newCandidateCount: run.newCandidates,
      conflictCount: run.conflicts,
      quality: {
        catalogPagesFetched: run.catalogPagesFetched,
        catalogEntriesFound: run.catalogEntriesFound,
        detailPagesAttempted: run.detailPagesAttempted,
        detailPagesSucceeded: run.detailPagesSucceeded,
        detailPagesFailed: run.detailPagesFailed,
        timeouts: run.timeouts,
        http404: run.http404,
        redirectFailures: run.redirectFailures,
        otherHttpErrors: run.otherHttpErrors,
        parseErrors: run.parseErrors,
        duplicatesRemoved: run.duplicatesRemoved,
        hubLinksExcluded: run.hubLinksExcluded,
      },
      technicalCoveragePercent: technicalCoveragePercent(
        run.detailPagesAttempted,
        run.detailPagesSucceeded,
      ),
      sampleCount,
      sampleTruncated: run.newCandidates > sampleCount,
      scope,
    };
  }

  async getPreviewRun(id: string): Promise<PreviewRunSummary> {
    const run = await this.getPreviewRunRowOrThrow(id);
    return this.toPreviewRunSummary(run);
  }

  /** §DEL 14/16: historik för ETT scope (eller samtliga, om scopeValue utelämnas) - samma paginering som listRuns(). */
  async listPreviewRuns(query: {
    page?: number;
    pageSize?: number;
    scopeValue?: string;
  }) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.BrfPopulationDiscoveryRunWhereInput = {
      mode: BrfPopulationRunMode.PREVIEW,
      ...(query.scopeValue ? { scopeValue: query.scopeValue } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.brfPopulationDiscoveryRun.findMany({
        where,
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.brfPopulationDiscoveryRun.count({ where }),
    ]);
    const items = await Promise.all(
      rows.map((r) => this.toPreviewRunSummary(r)),
    );
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /** §DEL 8/9: den persisterade, begränsade sample-listan för UI - se PREVIEW_DETAIL_LIMIT/MAX_ERROR_SAMPLES_PER_CATEGORY. */
  async getPreviewItems(id: string): Promise<PreviewItemsResponse> {
    const run = await this.getPreviewRunRowOrThrow(id);
    const [matches, errorSamples] = await Promise.all([
      this.prisma.brfPopulationRunSample.findMany({
        where: { runId: id, kind: 'MATCH' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.brfPopulationRunSample.findMany({
        where: { runId: id, kind: 'ERROR' },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const errorSamplesByCategory: PreviewItemsResponse['errorSamplesByCategory'] =
      {};
    for (const sample of errorSamples) {
      const category = sample.errorCategory ?? 'OTHER_HTTP_ERROR';
      (errorSamplesByCategory[category] ??= []).push({
        sourceUrl: sample.sourceUrl,
        errorMessage: sample.errorMessage,
      });
    }

    return {
      runId: id,
      matches: matches.map((m) => ({
        name: m.name,
        organisationNumber: m.organisationNumber,
        sourceUrl: m.sourceUrl,
        matchResult: m.matchResult,
      })),
      sampleCount: matches.length,
      totalCount: run.newCandidates,
      sampleTruncated: run.newCandidates > matches.length,
      errorSamplesByCategory,
    };
  }

  /**
   * §DEL 13: kooperativ avbrytning - endast en redan PENDING/RUNNING
   * förhandsgranskning kan avbrytas. Jobbet pollar `cancelRequestedAt`
   * självt (se executePreview() -> provider.fetchMunicipality:
   * isCancelled) och avslutar sig självt med status CANCELLED; denna
   * metod sätter ENDAST flaggan, den avbryter inget synkront.
   */
  async cancelPreview(id: string): Promise<PreviewRunSummary> {
    const run = await this.getPreviewRunRowOrThrow(id);
    if (
      run.status !== BrfPopulationRunStatus.PENDING &&
      run.status !== BrfPopulationRunStatus.RUNNING
    ) {
      throw new ConflictException(
        'Endast en pågående förhandsgranskning kan avbrytas.',
      );
    }
    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id },
      data: { cancelRequestedAt: new Date() },
    });
    return this.getPreviewRun(id);
  }

  /**
   * BRF-019H DEL 13/BRF-019I DEL 16: litet, read-only konfigurationsendpoint
   * - frontend ska ALDRIG hårdkoda produktionsspärren själv (den skulle
   * kunna bli inaktuell, exakt det BRF-019H upptäckte). Läser nu från
   * DiscoveryScopeAuthorization istället för en hårdkodad konstant (§DEL 5).
   */
  async getConfig(): Promise<BrfDiscoveryConfig> {
    const authorizations = await this.scopeAuthorization.list();
    return {
      previewEnabled: true,
      productionAllowedMunicipalities: authorizations
        .filter(
          (a) => a.provider === this.provider.source && a.productionEnabled,
        )
        .map((a) => a.scopeValue),
    };
  }

  /**
   * Skarp körning (§10/§42/§48) - MÅSTE ha en aktiv
   * DiscoveryScopeAuthorization (§BRF-019I DEL 5/7). Backend är alltid
   * source of truth - detta gäller även ett direkt API-anrop som kringgår
   * frontend helt.
   *
   * BRF-019C: körs nu ASYNKRONT (fire-and-forget), samma etablerade
   * mönster som BulkDiscoveryService (BRF-017)/BolagsverketBulkCheckService
   * (BRF-005C) - `start()` skapar körningsraden (status default PENDING)
   * och returnerar OMEDELBART; själva hämtningen sker i bakgrunden
   * (`void this.runInBackground(...)`). BRF-019E: körningen anropar nu
   * ÄVEN Bolagsverket per NY kandidat (se execute()) - ytterligare ett skäl
   * att aldrig göra detta synkront inom ett HTTP-anrop.
   */
  async start(municipality: string): Promise<{ runId: string }> {
    const enabled = await this.scopeAuthorization.isProductionEnabled(
      this.provider.source,
      municipality,
    );
    if (!enabled) {
      throw new BadRequestException(
        `Skarp Population Discovery-körning är inte aktiverad för "${municipality}". Aktivera sökområdet via /brf-discovery/authorizations (se BRF-019I) innan en skarp körning kan startas.`,
      );
    }

    const active = await this.prisma.brfPopulationDiscoveryRun.findFirst({
      where: {
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeValue: municipality,
        status: {
          in: [BrfPopulationRunStatus.PENDING, BrfPopulationRunStatus.RUNNING],
        },
      },
    });
    if (active) {
      throw new ConflictException(
        `En Population Discovery-körning för "${municipality}" pågår redan (run ${active.id}).`,
      );
    }

    const { scopeType, municipalityCode, municipalityName } =
      await classifyScope(this.prisma, municipality);
    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeType,
        scopeValue: municipality,
        municipalityCode,
        municipalityName,
      },
    });

    // Medvetet INTE `await` - se klasskommentaren ovan `start()`. Fel i
    // bakgrundsloopen fångas i sin helhet av runInBackground() (markerar
    // körningen FAILED med ett läsbart felmeddelande).
    void this.runInBackground(run.id, municipality, municipalityName);

    return { runId: run.id };
  }

  private async runInBackground(
    runId: string,
    municipality: string,
    municipalityName: string | null,
  ): Promise<void> {
    try {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });
      await this.execute(runId, municipality, municipalityName);
    } catch (err) {
      this.logger.error(
        `BrfPopulationDiscoveryRun ${runId} misslyckades: ${(err as Error).message}`,
        (err as Error).stack,
      );
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          errorMessage: (err as Error).message,
        },
      });
    }
  }

  private async execute(
    runId: string,
    municipality: string,
    municipalityName: string | null,
  ): Promise<void> {
    const existingByOrgNumber = await this.loadExistingByOrgNumber();
    const fetchResult = await this.provider.fetchMunicipality(municipality);

    const { sourceId } = await createPopulationRunSource(this.prisma, {
      url: `https://www.svenskbrf.se/forening/${municipality.toLowerCase()}/`,
      description: `svenskbrf.se — förening-katalog för ${municipality} (BRF-019B Population Discovery)`,
      capturedAt: new Date(),
    });

    // Buggfix (2026-08-20, BRF-019J2): `matchAgainstExistingBrf()`s tredje
    // argument MÅSTE vara en riktig KOMMUN att jämföra mot `Brf.municipality`
    // (som lagrar kommun, inte postort) - `municipality` här är RÅ
    // scope/postort (BRF-019I: svenskbrf.se katalogiserar efter postort,
    // t.ex. "Mölnlycke", inte kommun "Härryda"). Att jämföra postort direkt
    // mot en lagrad kommun (eller mot en avvikande diakritisk/versal-
    // variant av SAMMA kommun) fick tidigare ett REDAN korrekt org.nr-
    // baserat EXACT_MATCH att felaktigt nedgraderas till IDENTITY_CONFLICT
    // - upptäckt när en tidigare Mölndal-liverun av misstag använde scope
    // "Molndal" (utan diakritiskt tecken) och 22 äkta matchningar blev 22
    // falska konflikter. `classifyScope()` (via `start()`/`startPreview()`
    // ovan) har REDAN slagit upp den officiella kommunen - `municipality`
    // (RÅ scope/postort) används fortsatt OFÖRÄNDRAT för allt annat
    // (providerns crawl, `BrfCandidate.municipality`, `findExistingForRecord`,
    // sample-rader) - ENDAST identitetskonflikt-jämförelsen ändras.
    const matchMunicipality = municipalityName ?? municipality;

    // BRF-019E §7: ett initialt, i-minnet estimat (ingen DB-/nätverksåtkomst)
    // av hur många Bolagsverket-anrop körningen MAX kommer göra - en
    // poller kan se detta direkt, innan loopen nedan ens börjat bearbeta
    // poster. Ett par av dessa kan visa sig redan vara verifierade
    // (re-observation) och då bara räknas ned utan ett faktiskt anrop.
    let initialVerificationPending = 0;
    for (const record of fetchResult.records) {
      const match = matchAgainstExistingBrf(
        record,
        existingByOrgNumber,
        matchMunicipality,
      );
      if (match.kind !== 'NEW' || !record.organisationNumber) continue;
      if (normalizeOrgNumberDigits(record.organisationNumber).length === 10) {
        initialVerificationPending += 1;
      }
    }
    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: {
        totalSourceRecords: fetchResult.records.length,
        totalBrfRecords: fetchResult.records.length,
        verificationPending: initialVerificationPending,
      },
    });

    let exactMatches = 0;
    let newCandidates = 0;
    let conflicts = 0;
    let errors = 0;
    let verificationPending = initialVerificationPending;
    let verifiedBrf = 0;
    let notBrf = 0;
    let notFound = 0;
    let notVerifiable = 0;
    let lookupErrors = 0;
    let nameConflicts = 0;
    let candidatesCreated = 0;

    for (const record of fetchResult.records) {
      try {
        const match = matchAgainstExistingBrf(
          record,
          existingByOrgNumber,
          matchMunicipality,
        );
        if (match.kind === 'EXACT_MATCH') {
          exactMatches += 1;
          continue;
        }

        // BRF-019E: pre-fetchad EN gång, återanvänd både för
        // verifieringsbeslutet nedan och själva upsertet - undviker en
        // andra, potentiellt inkonsistent lookup.
        const existing = await this.candidates.findExistingForRecord(
          record,
          municipality,
        );

        let verification: BolagsverketVerificationResult | undefined;
        let verificationSourceReferenceId: string | null = null;

        if (match.kind === 'NEW') {
          // §4: en tidigare LOOKUP_ERROR är det ENDA settled-utfallet som
          // ska försöka verifieras igen - alla andra (VERIFIED_BRF/NOT_BRF/
          // NOT_FOUND/NOT_VERIFIABLE/IDENTITY_CONFLICT) är redan bevarade
          // slutsatser och förbrukar inget nytt Bolagsverket-anrop.
          const needsVerification =
            !existing || existing.verificationOutcome === 'LOOKUP_ERROR';
          if (needsVerification) {
            verification = await this.verificationService.verify(record);
            switch (verification.outcome) {
              case 'VERIFIED_BRF':
                verifiedBrf += 1;
                break;
              case 'NOT_BRF':
                notBrf += 1;
                break;
              case 'NOT_FOUND':
                notFound += 1;
                break;
              case 'LOOKUP_ERROR':
                lookupErrors += 1;
                break;
              case 'NOT_VERIFIABLE':
                notVerifiable += 1;
                break;
              case 'IDENTITY_CONFLICT':
                break;
            }
            if (verification.nameConflict) nameConflicts += 1;

            // NOT_VERIFIABLE gjorde inget nätverksanrop - inget att
            // attribuera en Source till, och räknades aldrig in i
            // initialVerificationPending ovan.
            if (verification.outcome !== 'NOT_VERIFIABLE') {
              verificationPending = Math.max(0, verificationPending - 1);
              if (
                verification.requestUrl &&
                verification.organisationNumberRequested
              ) {
                const provenance = await createBolagsverketSource(this.prisma, {
                  organisationNumber: verification.organisationNumberRequested,
                  requestUrl: verification.requestUrl,
                  fetchedAt: verification.verifiedAt,
                  excerpt: describeVerificationExcerpt(verification),
                });
                verificationSourceReferenceId = provenance.sourceReferenceId;
              }
            }

            await this.prisma.brfPopulationDiscoveryRun.update({
              where: { id: runId },
              data: {
                verificationPending,
                verifiedBrf,
                notBrf,
                notFound,
                notVerifiable,
                lookupErrors,
                nameConflicts,
              },
            });
          }
        }

        const { sourceReferenceId } = await createPopulationRecordReference(
          this.prisma,
          sourceId,
          record.sourceRecordIdentity ?? record.name,
        );
        const result = await this.candidates.upsertFromMatch({
          record,
          match,
          scopeMunicipality: municipality,
          runId,
          sourceReferenceId,
          existing,
          verification,
          verificationSourceReferenceId,
        });
        if (match.kind === 'NEW') {
          newCandidates += 1;
          if (result.created) candidatesCreated += 1;
        } else {
          conflicts += 1;
        }
      } catch (err) {
        // Ett enskilt fels isolering (analogt §14 i BRF-017) - en trasig
        // post stoppar aldrig resten av körningen.
        errors += 1;
        this.logger.warn(
          `Kunde inte bearbeta population-post "${record.name}": ${(err as Error).message}`,
        );
      }
    }

    // Buggfix (2026-08-20, Arvika-fyndet): samma skydd som executePreview()
    // - en körning vars katalogsida ALDRIG kunde hämtas ska aldrig tyst
    // rapporteras som COMPLETED med 0 kandidater (oskiljbart från en
    // kommun som genuint saknar föreningar).
    const catalogFailure = describeCatalogFailure(fetchResult);

    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: {
        status: catalogFailure
          ? BrfPopulationRunStatus.FAILED
          : BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
        errorMessage: catalogFailure,
        totalSourceRecords: fetchResult.records.length,
        totalBrfRecords: fetchResult.records.length,
        exactMatches,
        newCandidates,
        conflicts,
        errors,
        verificationPending: 0,
        verifiedBrf,
        notBrf,
        notFound,
        notVerifiable,
        lookupErrors,
        nameConflicts,
        candidatesCreated,
      },
    });
  }

  /** BRF-019J DEL 17: filtrerar bort mode=PREVIEW - denna endpoint är uteslutande DISCOVERY-historik, se getPreviewRun() för preview-motsvarigheten. */
  async getRun(id: string) {
    const run = await this.prisma.brfPopulationDiscoveryRun.findUnique({
      where: { id },
    });
    if (!run || run.mode !== BrfPopulationRunMode.DISCOVERY) {
      throw new BadRequestException(
        `BrfPopulationDiscoveryRun med id ${id} hittades inte.`,
      );
    }
    return run;
  }

  async listRuns(query: {
    page?: number;
    pageSize?: number;
    municipality?: string;
  }) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    // BRF-019H DEL 11: `scopeValue` ÄR redan kommunen för
    // BrfPopulationScopeType.MUNICIPALITY-körningar (den enda scope-typ som
    // finns idag) - ingen ny historikmodell behövs.
    const where: Prisma.BrfPopulationDiscoveryRunWhereInput = {
      mode: BrfPopulationRunMode.DISCOVERY,
      ...(query.municipality ? { scopeValue: query.municipality } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.brfPopulationDiscoveryRun.findMany({
        where,
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.brfPopulationDiscoveryRun.count({ where }),
    ]);
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }
}
