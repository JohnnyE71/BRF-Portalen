import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SvenskBrfPopulationProvider } from './providers/svenskbrf-population.provider';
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
  BrfPopulationRunStatus,
  BrfPopulationSource,
  Prisma,
} from '../../generated/prisma/client';

// BRF-019I DEL 5: den hårdkodade PRODUCTION_ALLOWED_MUNICIPALITIES-
// konstanten (BRF-019B/F) är BORTTAGEN - ersatt av den persistenta
// DiscoveryScopeAuthorization-modellen (se discovery-scope-authorization.
// service.ts). Partille och Mölndal, som redan var explicit godkända, är
// backfyllda dit (se migrationen 20260820070001 samt DOKUMENTATION.md).

// BRF-019H DEL 4: preview är fortfarande READ-ONLY och skriver ingenting -
// detta begränsar bara hur många enskilda kandidatrader som skickas TILLBAKA
// i HTTP-svaret (en stor kommun kan ha tusentals nya poster; summeringen
// ovan, `newCandidateCount`, är alltid det FULLSTÄNDIGA, okapade antalet).
const PREVIEW_DETAIL_LIMIT = 50;

export interface PopulationPreviewCandidate {
  name: string;
  organisationNumber: string | null;
  source: BrfPopulationSource;
  matchResult: 'NEW' | 'EXACT_MATCH' | 'IDENTITY_CONFLICT';
}

export interface PopulationPreviewResult {
  municipality: string;
  // BRF-019I DEL 3/4/12: klassificering + aktiveringsstatus för sökområdet -
  // preview kräver ALDRIG en authorization (§DEL 12), men VISAR alltid
  // status så UI:t vet detta INNAN användaren försöker starta något.
  scope: DiscoveryScopeStatus;
  populationCount: number;
  brfRecordCount: number;
  existingMatchCount: number;
  newCandidateCount: number;
  conflictCount: number;
  // BRF-019H DEL 4: read-only detalj, ALDRIG persisterad - kapad till
  // PREVIEW_DETAIL_LIMIT, se `newCandidateCount` för det fullständiga antalet.
  newCandidates: PopulationPreviewCandidate[];
  newCandidatesTruncated: boolean;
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
   * Read-only (§9/§26/§36) - hämtar VERKLIGA tal från källan men skriver
   * ABSOLUT INGET till databasen (varken Run- eller Candidate-rader).
   *
   * BRF-019E: gör MEDVETET inga Bolagsverket-anrop (arkitekturbeslut - se
   * slutrapporten). En multi-minuters Bolagsverket-verifiering hör hemma i
   * den asynkrona /runs-körningen (execute()), inte i ett HTTP-request/
   * response-anrop som riskerar att time:a ut. Den läsning-only-pilot §10
   * efterfrågar körs istället via ett fristående CLI-skript
   * (bolagsverket-verification/molndal-bolagsverket-verification.cli.ts)
   * som återanvänder SAMMA BolagsverketCandidateVerificationService.
   */
  async preview(municipality: string): Promise<PopulationPreviewResult> {
    const existingByOrgNumber = await this.loadExistingByOrgNumber();
    const fetchResult = await this.provider.fetchMunicipality(municipality);

    let existingMatchCount = 0;
    let newCandidateCount = 0;
    let conflictCount = 0;
    const newCandidates: PopulationPreviewCandidate[] = [];
    for (const record of fetchResult.records) {
      const match = matchAgainstExistingBrf(
        record,
        existingByOrgNumber,
        municipality,
      );
      if (match.kind === 'EXACT_MATCH') {
        existingMatchCount += 1;
      } else if (match.kind === 'NEW') {
        newCandidateCount += 1;
        if (newCandidates.length < PREVIEW_DETAIL_LIMIT) {
          newCandidates.push({
            name: record.name,
            organisationNumber: record.organisationNumber,
            source: this.provider.source,
            matchResult: 'NEW',
          });
        }
      } else {
        conflictCount += 1;
      }
    }

    const scope = await this.scopeAuthorization.describe(
      this.provider.source,
      municipality,
    );

    return {
      municipality,
      scope,
      populationCount: fetchResult.records.length,
      brfRecordCount: fetchResult.records.length,
      existingMatchCount,
      newCandidateCount,
      conflictCount,
      newCandidates,
      newCandidatesTruncated: newCandidateCount > newCandidates.length,
    };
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

    const { scopeType } = await classifyScope(this.prisma, municipality);
    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType,
        scopeValue: municipality,
      },
    });

    // Medvetet INTE `await` - se klasskommentaren ovan `start()`. Fel i
    // bakgrundsloopen fångas i sin helhet av runInBackground() (markerar
    // körningen FAILED med ett läsbart felmeddelande).
    void this.runInBackground(run.id, municipality);

    return { runId: run.id };
  }

  private async runInBackground(
    runId: string,
    municipality: string,
  ): Promise<void> {
    try {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });
      await this.execute(runId, municipality);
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

  private async execute(runId: string, municipality: string): Promise<void> {
    const existingByOrgNumber = await this.loadExistingByOrgNumber();
    const fetchResult = await this.provider.fetchMunicipality(municipality);

    const { sourceId } = await createPopulationRunSource(this.prisma, {
      url: `https://www.svenskbrf.se/forening/${municipality.toLowerCase()}/`,
      description: `svenskbrf.se — förening-katalog för ${municipality} (BRF-019B Population Discovery)`,
      capturedAt: new Date(),
    });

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
        municipality,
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
          municipality,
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

    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: {
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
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

  async getRun(id: string) {
    const run = await this.prisma.brfPopulationDiscoveryRun.findUnique({
      where: { id },
    });
    if (!run) {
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
    const where: Prisma.BrfPopulationDiscoveryRunWhereInput = query.municipality
      ? { scopeValue: query.municipality }
      : {};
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
