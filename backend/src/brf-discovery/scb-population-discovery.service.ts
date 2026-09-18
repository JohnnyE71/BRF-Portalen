import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScbBusinessRegistryPopulationProvider } from '../scb-business-registry/population/scb-business-registry-population.provider';
import { SCB_MAX_FETCH_ROWS } from '../scb-business-registry/population/scb-business-registry-population.provider';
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
import { createPopulationRecordReference } from './provenance/population-source';
import { createScbBusinessRegistrySource } from '../scb-business-registry/provenance/scb-business-registry-source';
import { createBolagsverketSource } from '../bolagsverket/provenance/bolagsverket-source';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { classifyScope } from './scope-classification';
import type { DiscoveryScopeStatus } from './discovery-scope-authorization.service';
import { SvenskBrfPopulationProvider } from './providers/svenskbrf-population.provider';
import { createPopulationRunSource } from './provenance/population-source';
import {
  BrfPopulationDiscoveryRun,
  BrfPopulationRunMode,
  BrfPopulationRunSample,
  BrfPopulationRunStatus,
  BrfPopulationSource,
  Prisma,
} from '../../generated/prisma/client';

/**
 * BRF-023B: SEPARAT orkestreringstjänst för SCB Företagsregister, medvetet
 * INTE en generalisering av `BrfPopulationDiscoveryService` (som är
 * hårdkodad mot `SvenskBrfPopulationProvider`/`SVENSKBRF_DIRECTORY` - se
 * dess `execute()`). Sprintuppdragets egen stoppregel ("Ingen ändring av
 * SvenskBRF-provider om inte gemensamt kontrakt kräver additiv anpassning")
 * tolkas här på det striktaste, minst riskfyllda sättet: NOLL ändringar av
 * den befintliga, redan liveverifierade SvenskBRF-koden - denna klass är en
 * helt egen fil som ENDAST återanvänder de delade, redan
 * providerneutrala byggstenarna:
 *
 *  - `BrfPopulationDiscoveryRun`/`BrfPopulationRunSample` (samma modell,
 *    `source`-fältet skiljer raderna åt)
 *  - `matchAgainstExistingBrf` (matcher)
 *  - `BrfCandidateService.findExistingForRecord`/`upsertFromMatch`
 *  - `BolagsverketCandidateVerificationService.verify`
 *  - `DiscoveryScopeAuthorizationService` (redan helt provider-generisk)
 *  - `classifyScope`/`createPopulationRecordReference` (källoberoende)
 *
 * SCB-specifikt jämfört med SvenskBRF-flödet (BRF-023A/B):
 *  - DEL 5/9: `countMunicipality()` MÅSTE anropas och godkännas INNAN
 *    `fetchMunicipality()` - `tooLarge`/mismatch stoppar körningen (aldrig
 *    gissning/partiell hämtning).
 *  - DEL 7: en post utan giltigt organisationsnummer skapar ALDRIG en
 *    kandidat här (`invalidOrgNumbers` är en synlig, men medvetet
 *    exkluderande, kvalitetsräknare) - striktare än SvenskBRF-flödet, ett
 *    medvetet policyval för just denna källa (se `runScbDiscovery` nedan).
 *  - DEL 10: `EXISTING_CANDIDATE` är en egen, synlig klassificering (inte
 *    bara "NEW") - preview och skarp körning använder EXAKT samma
 *    ömsesidigt uteslutande kategorier, så en människa kan lita på att
 *    preview beskriver vad en efterföljande körning faktiskt kommer göra.
 */

// BRF-023B DEL 8/9: ursprungligen 50 (samma UI-försiktighet som
// SvenskBRF-flödets EGEN separata konstant). BRF-023C DEL 4/7: höjd till
// `SCB_MAX_FETCH_ROWS` (2000) - SCB:s egen dokumenterade gräns PER ANROP -
// eftersom populationsöversikten (coverage) behöver KOMPLETT per-org.nr-
// klassificering för att kunna räkna en korrekt täckningsgrad, inte bara
// ett UI-sample. Detta bygger INTE "en fullständig kopia av SCB
// Företagsregister lokalt" (DEL 4 i BRF-023C) - det behåller bara HELA
// resultatet av EN redan auktoriserad, kommun-scopad, redan gjord
// hämtning (aldrig fler kommuner, aldrig ett nytt anrop bara för detta).
const PREVIEW_DETAIL_LIMIT = SCB_MAX_FETCH_ROWS;

export interface ScbPreviewRunSummary {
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
  /** DEL 9/27: SCB:s eget count-svar - den "officiella nämnaren" för scopet. */
  populationTotal: number;
  existingBrfCount: number;
  existingCandidateCount: number;
  newCandidatePotentialCount: number;
  identityConflictCount: number;
  invalidOrgNumberCount: number;
  technicalErrors: number;
  /** DEL 5: count > SCB_MAX_FETCH_ROWS - körningen stoppades INNAN fetch. */
  blockedTooLarge: boolean;
  sampleCount: number;
  sampleTruncated: boolean;
  scope: DiscoveryScopeStatus;
}

export interface ScbPreviewItemsResponse {
  runId: string;
  matches: Array<{
    name: string | null;
    organisationNumber: string | null;
    sourceUrl: string | null;
    /** 'EXISTING_BRF' | 'EXISTING_CANDIDATE' | 'NEW_CANDIDATE_POTENTIAL' | 'IDENTITY_CONFLICT' | 'INVALID_ORG_NUMBER' */
    matchResult: string | null;
  }>;
  sampleCount: number;
  totalCount: number;
  sampleTruncated: boolean;
}

export interface ScbDiscoveryConfig {
  /** false om ScbBusinessRegistryClient inte är konfigurerad (certifikat/lösenord saknas). */
  previewEnabled: boolean;
  productionAllowedMunicipalities: string[];
}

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

/** BRF-024A DEL 1: räknarna delade av `processCandidateRecords()` - samma fält som redan skrevs till `BrfPopulationDiscoveryRun`, bara samlade i ETT muterbart objekt istället för tolv separata `let`-variabler. */
interface CandidateGenerationCounters {
  exactMatches: number;
  newCandidates: number;
  conflicts: number;
  existingCandidates: number;
  invalidOrgNumbers: number;
  errors: number;
  verifiedBrf: number;
  notBrf: number;
  notFound: number;
  notVerifiable: number;
  lookupErrors: number;
  nameConflicts: number;
  candidatesCreated: number;
}

function emptyCandidateGenerationCounters(): CandidateGenerationCounters {
  return {
    exactMatches: 0,
    newCandidates: 0,
    conflicts: 0,
    existingCandidates: 0,
    invalidOrgNumbers: 0,
    errors: 0,
    verifiedBrf: 0,
    notBrf: 0,
    notFound: 0,
    notVerifiable: 0,
    lookupErrors: 0,
    nameConflicts: 0,
    candidatesCreated: 0,
  };
}

/**
 * BRF-024A DEL 9/22: återskapar ett `PopulationRecordInput` från en redan
 * persisterad, anrikad sample-rad (`classifyAndPersistSamples()` sparar nu
 * dessa fält, DEL 8/17) - INGEN ny SCB-hämtning krävs för att skapa
 * kandidater från ett tidigare urval.
 */
function sampleToPopulationRecordInput(sample: {
  organisationNumber: string | null;
  name: string | null;
  organisationForm: string | null;
  municipalityAtSource: string | null;
  municipalityCodeAtSource: string | null;
  county: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  registrationDate: Date | null;
  sourceStatus: string | null;
  sourceUrl: string | null;
}): PopulationFetchResult['records'][number] {
  return {
    organisationNumber: sample.organisationNumber,
    name: sample.name ?? '(namn saknas)',
    organisationForm: sample.organisationForm,
    municipality: sample.municipalityAtSource,
    municipalityCode: sample.municipalityCodeAtSource,
    county: sample.county,
    address: sample.address,
    postalCode: sample.postalCode,
    city: sample.city,
    registrationDate: sample.registrationDate,
    sourceStatus: sample.sourceStatus,
    sourceRecordIdentity: sample.sourceUrl,
  };
}

type ScbClassification =
  | { kind: 'EXISTING_BRF' }
  | { kind: 'EXISTING_CANDIDATE' }
  | { kind: 'NEW_CANDIDATE_POTENTIAL' }
  | { kind: 'IDENTITY_CONFLICT' }
  | { kind: 'INVALID_ORG_NUMBER' };

@Injectable()
export class ScbPopulationDiscoveryService implements OnModuleInit {
  private readonly logger = new Logger(ScbPopulationDiscoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    // Nest reflekterar `Object` för en unions-typ (`X | null`) i design:paramtypes
    // - samma kända begränsning som redan hanteras explicit i
    // BolagsverketCandidateVerificationService. Utan @Inject() här kastar Nest
    // UnknownDependenciesException vid uppstart (upptäckt via en riktig
    // `nest start`, INTE via jest-testerna - de instansierar klassen direkt
    // och kringgår DI-containern helt).
    @Inject(ScbBusinessRegistryPopulationProvider)
    private readonly provider: ScbBusinessRegistryPopulationProvider | null,
    private readonly candidates: BrfCandidateService,
    private readonly verificationService: BolagsverketCandidateVerificationService,
    private readonly scopeAuthorization: DiscoveryScopeAuthorizationService,
    // BRF-052 DEL 2/3: den kombinerade SCB+SvenskBrf-discoveryn injicerar
    // den REDAN BEFINTLIGA `SvenskBrfPopulationProvider` rakt av (0 ändringar
    // i den klassen, se klasskommentaren ovan) - bara för att anropa dess
    // publika `fetchMunicipality()` som ett kompletterande andra pass.
    private readonly svenskBrfProvider: SvenskBrfPopulationProvider,
  ) {}

  /**
   * BRF-023B: samma orphan-återhämtningsprincip som
   * `BrfPopulationDiscoveryService.onModuleInit` (BRF-019C) - men EXPLICIT
   * avgränsad till `source: SCB_BUSINESS_REGISTRY` (den andra tjänstens
   * `updateMany` filtrerar inte på källa, så den fångar redan SCB-rader
   * också - denna avgränsning är ett medvetet, defensivt extra lager,
   * oberoende av att den andra tjänstens ordning/existens ändras).
   */
  async onModuleInit(): Promise<void> {
    const orphaned = await this.prisma.brfPopulationDiscoveryRun.updateMany({
      where: {
        status: BrfPopulationRunStatus.RUNNING,
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
      },
      data: {
        status: BrfPopulationRunStatus.FAILED,
        completedAt: new Date(),
        errorMessage:
          'Avbruten av en serveromstart (upptäckt vid uppstart). SCB Population Discovery är idempotent per kommun - starta om via POST /scb-discovery/runs eller /scb-discovery/previews.',
      },
    });
    if (orphaned.count > 0) {
      this.logger.warn(
        `${orphaned.count} SCB BrfPopulationDiscoveryRun-rad(er) var RUNNING vid uppstart - markerade FAILED.`,
      );
    }
  }

  /** Duplicerad (avsiktligt, se klasskommentaren) från BrfPopulationDiscoveryService - ren läsning, ingen delad mutabel state. */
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

  private async persistErrorSamples(
    runId: string,
    errorSamples: PopulationFetchResult['errorSamples'],
  ): Promise<void> {
    if (errorSamples.length === 0) return;
    await this.prisma.brfPopulationRunSample.createMany({
      data: errorSamples.map((e) => ({
        runId,
        kind: 'ERROR' as const,
        errorCategory: e.category,
        sourceUrl: e.url,
        errorMessage: e.message,
      })),
    });
  }

  private ensureProvider(): ScbBusinessRegistryPopulationProvider {
    if (!this.provider) {
      throw new Error(
        'SCB Företagsregister är inte konfigurerat (certifikat/lösenord saknas i miljön) - se SCB_FORETAGSREGISTER_CERT_PATH/_CERT_PASSWORD i backend/.env.',
      );
    }
    return this.provider;
  }

  // ---------------------------------------------------------------------
  // PREVIEW (read-only - skriver ALDRIG en BrfCandidate/Brf, DEL 11/12)
  // ---------------------------------------------------------------------

  async startScbPreview(
    municipality: string,
  ): Promise<{ id: string; status: BrfPopulationRunStatus }> {
    const active = await this.prisma.brfPopulationDiscoveryRun.findFirst({
      where: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeValue: municipality,
        status: {
          in: [BrfPopulationRunStatus.PENDING, BrfPopulationRunStatus.RUNNING],
        },
      },
    });
    if (active) {
      throw new ConflictException(
        `En SCB-förhandsgranskning för "${municipality}" pågår redan (run ${active.id}).`,
      );
    }

    const { scopeType, municipalityCode, municipalityName } =
      await classifyScope(this.prisma, municipality);
    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType,
        scopeValue: municipality,
        municipalityCode,
        municipalityName,
      },
    });

    void this.runScbPreviewInBackground(
      run.id,
      municipality,
      municipalityCode,
      municipalityName,
    );

    return { id: run.id, status: run.status };
  }

  private async runScbPreviewInBackground(
    runId: string,
    municipality: string,
    municipalityCode: string | null,
    municipalityName: string | null,
  ): Promise<void> {
    try {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });
      if (!municipalityCode) {
        throw new Error(
          `Kommunen "${municipality}" kunde inte identifieras mot det officiella Municipality-registret (SCB:s 4-siffriga kommunkod saknas) - SCB Företagsregister kräver en känd kommunkod (DEL 3).`,
        );
      }
      await this.executeScbPreview(
        runId,
        municipality,
        municipalityCode,
        municipalityName,
      );
    } catch (err) {
      this.logger.error(
        `SCB Preview-run ${runId} misslyckades: ${(err as Error).message}`,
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
   * DEL 9/10/11: count -> fetch (om godkänt) -> klassificera. Skriver
   * ALDRIG en BrfCandidate/Brf - `upsertFromMatch`/`verify` anropas
   * MEDVETET aldrig härifrån.
   */
  private async executeScbPreview(
    runId: string,
    municipality: string,
    municipalityCode: string,
    municipalityName: string | null,
  ): Promise<void> {
    const provider = this.ensureProvider();
    const matchMunicipality = municipalityName ?? municipality;

    const countResult = await provider.countMunicipality(municipalityCode);

    if (countResult.tooLarge) {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          blockedTooLarge: true,
          totalSourceRecords: countResult.count,
          totalBrfRecords: countResult.count,
          errorMessage: `TOO_LARGE: SCB rapporterar ${countResult.count} företag för kommunkod ${municipalityCode} - överskrider gränsen på ${SCB_MAX_FETCH_ROWS} rader per anrop (DEL 5/11). Ingen hämtning gjordes. Kommunen kräver en separat, ej implementerad partitioneringsstrategi.`,
        },
      });
      return;
    }

    const fetchResult = await provider.fetchMunicipality(municipalityCode, {
      isCancelled: async () => {
        const fresh = await this.prisma.brfPopulationDiscoveryRun.findUnique({
          where: { id: runId },
          select: { cancelRequestedAt: true },
        });
        return fresh?.cancelRequestedAt != null;
      },
    });

    if (fetchResult.cancelled) {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.CANCELLED,
          completedAt: new Date(),
          totalSourceRecords: countResult.count,
        },
      });
      return;
    }

    if (fetchResult.errorSamples.length > 0) {
      await this.persistErrorSamples(runId, fetchResult.errorSamples);
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          totalSourceRecords: countResult.count,
          errorMessage: fetchResult.errorSamples[0].message,
          ...fetchResult.quality,
        },
      });
      return;
    }

    // DEL 30: count/fetch-mismatch - jämförs mot RÅA antalet poster SCB
    // faktiskt returnerade (catalogEntriesFound, satt FÖRE providerns egen
    // dedupe-säkerhetsnät) - inte mot records.length, som skulle kunna
    // avvika ofarligt vid en (osannolik) dublett i SCB:s eget svar.
    if (fetchResult.quality.catalogEntriesFound !== countResult.count) {
      await this.persistErrorSamples(runId, fetchResult.errorSamples);
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          totalSourceRecords: countResult.count,
          totalBrfRecords: fetchResult.records.length,
          errorMessage: `COUNT_FETCH_MISMATCH: SCB:s count-anrop gav ${countResult.count} men hamtaforetag returnerade ${fetchResult.quality.catalogEntriesFound} poster - resultatet kan inte betraktas som fullständigt/tillförlitligt. Ingen matchning utfördes. Prova igen.`,
          ...fetchResult.quality,
        },
      });
      return;
    }

    const {
      existingBrfCount,
      existingCandidateCount,
      newCandidatePotentialCount,
      identityConflictCount,
      invalidOrgNumberCount,
    } = await this.classifyAndPersistSamples(
      runId,
      fetchResult.records,
      matchMunicipality,
    );

    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: {
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
        totalSourceRecords: countResult.count,
        totalBrfRecords: fetchResult.records.length,
        exactMatches: existingBrfCount,
        newCandidates: newCandidatePotentialCount,
        conflicts: identityConflictCount,
        existingCandidates: existingCandidateCount,
        invalidOrgNumbers: invalidOrgNumberCount,
        errors: 0,
        ...fetchResult.quality,
      },
    });
  }

  /**
   * DEL 9/10: ömsesidigt uteslutande klassificering, delad av preview OCH
   * skarp körning (executeScbDiscovery) - samma kategorier, samma ordning,
   * så preview alltid beskriver exakt vad en efterföljande körning gör.
   * Persisterar sample-rader (kapade vid PREVIEW_DETAIL_LIMIT, se BRF-023C
   * DEL 4/7 - i praktiken ALLA klassificerade poster, eftersom gränsen nu
   * är satt till SCB:s egen per-anrop-gräns) men skapar
   * ALDRIG en BrfCandidate - se executeScbDiscovery för motsvarigheten som
   * faktiskt skriver.
   */
  private async classifyAndPersistSamples(
    runId: string,
    records: PopulationFetchResult['records'],
    matchMunicipality: string,
  ): Promise<{
    existingBrfCount: number;
    existingCandidateCount: number;
    newCandidatePotentialCount: number;
    identityConflictCount: number;
    invalidOrgNumberCount: number;
  }> {
    const existingByOrgNumber = await this.loadExistingByOrgNumber();
    let existingBrfCount = 0;
    let existingCandidateCount = 0;
    let newCandidatePotentialCount = 0;
    let identityConflictCount = 0;
    let invalidOrgNumberCount = 0;
    const sampleRows: Prisma.BrfPopulationRunSampleCreateManyInput[] = [];

    for (const record of records) {
      const classification = await this.classifyRecord(
        record,
        existingByOrgNumber,
        matchMunicipality,
      );
      switch (classification.kind) {
        case 'INVALID_ORG_NUMBER':
          invalidOrgNumberCount += 1;
          break;
        case 'EXISTING_BRF':
          existingBrfCount += 1;
          // BRF-023C DEL 1/7: till skillnad från BRF-023B (som medvetet
          // uteslöt EXISTING_BRF ur sample-listan, samma princip som
          // SvenskBRF-flödets exactMatches) sparas dessa nu OCKSÅ som
          // sample-rader - täckningsöversiktens REGISTERED_BRF-kategori
          // (DEL 7) måste kunna visa VILKET org.nr som faktiskt matchade,
          // inte bara ett aggregerat antal.
          break;
        case 'EXISTING_CANDIDATE':
          existingCandidateCount += 1;
          break;
        case 'NEW_CANDIDATE_POTENTIAL':
          newCandidatePotentialCount += 1;
          break;
        case 'IDENTITY_CONFLICT':
          identityConflictCount += 1;
          break;
      }
      if (sampleRows.length < PREVIEW_DETAIL_LIMIT) {
        sampleRows.push({
          runId,
          kind: 'MATCH',
          matchResult: classification.kind,
          name: record.name,
          organisationNumber: record.organisationNumber,
          sourceUrl: record.sourceRecordIdentity,
          // BRF-024A DEL 8/17: samma rådata som redan lästes in för
          // klassificeringen ovan - sparas nu OCKSÅ, så en senare
          // "saknas helt"-vy eller kommun-diskrepanskontroll kan visas
          // UTAN en ny SCB-hämtning (DEL 6/9: återanvänd redan hämtad
          // preview-data).
          address: record.address,
          postalCode: record.postalCode,
          city: record.city,
          county: record.county,
          organisationForm: record.organisationForm,
          registrationDate: record.registrationDate,
          sourceStatus: record.sourceStatus,
          municipalityAtSource: record.municipality,
          municipalityCodeAtSource: record.municipalityCode,
        });
      }
    }

    if (sampleRows.length > 0) {
      await this.prisma.brfPopulationRunSample.createMany({
        data: sampleRows,
      });
    }

    return {
      existingBrfCount,
      existingCandidateCount,
      newCandidatePotentialCount,
      identityConflictCount,
      invalidOrgNumberCount,
    };
  }

  private async classifyRecord(
    record: PopulationFetchResult['records'][number],
    existingByOrgNumber: ReadonlyMap<string, ExistingBrfLookup>,
    matchMunicipality: string,
  ): Promise<ScbClassification> {
    // DEL 7: ett organisationsnummer som inte klarade normalizeScbOrgNumber
    // (mapScbRow gav null) klassificeras separat och deltar ALDRIG i
    // matchning/kandidatgenerering (se executeScbDiscovery) - ingen gissning.
    if (!record.organisationNumber) {
      return { kind: 'INVALID_ORG_NUMBER' };
    }
    const match = matchAgainstExistingBrf(
      record,
      existingByOrgNumber,
      matchMunicipality,
    );
    if (match.kind === 'EXACT_MATCH') return { kind: 'EXISTING_BRF' };
    if (match.kind === 'IDENTITY_CONFLICT') {
      return { kind: 'IDENTITY_CONFLICT' };
    }
    // match.kind === 'NEW' - DEL 10: särskilj "redan en BrfCandidate" från
    // "genuint ny potentiell kandidat".
    const existingCandidate = await this.candidates.findExistingForRecord(
      record,
      matchMunicipality,
    );
    return existingCandidate
      ? { kind: 'EXISTING_CANDIDATE' }
      : { kind: 'NEW_CANDIDATE_POTENTIAL' };
  }

  private async getScbPreviewRunRowOrThrow(id: string) {
    const run = await this.prisma.brfPopulationDiscoveryRun.findUnique({
      where: { id },
    });
    if (
      !run ||
      run.mode !== BrfPopulationRunMode.PREVIEW ||
      run.source !== BrfPopulationSource.SCB_BUSINESS_REGISTRY
    ) {
      throw new BadRequestException(
        `Ingen SCB-förhandsgranskning med id ${id} hittades.`,
      );
    }
    return run;
  }

  private async toScbPreviewRunSummary(
    run: BrfPopulationDiscoveryRun,
  ): Promise<ScbPreviewRunSummary> {
    const scope = await this.scopeAuthorization.describe(
      run.source,
      run.scopeValue,
    );
    const classifiedTotal =
      run.exactMatches +
      run.existingCandidates +
      run.newCandidates +
      run.conflicts +
      run.invalidOrgNumbers;
    const sampleCount = Math.min(classifiedTotal, PREVIEW_DETAIL_LIMIT);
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
      populationTotal: run.totalSourceRecords,
      existingBrfCount: run.exactMatches,
      existingCandidateCount: run.existingCandidates,
      newCandidatePotentialCount: run.newCandidates,
      identityConflictCount: run.conflicts,
      invalidOrgNumberCount: run.invalidOrgNumbers,
      technicalErrors: run.errors,
      blockedTooLarge: run.blockedTooLarge,
      sampleCount,
      sampleTruncated: classifiedTotal > sampleCount,
      scope,
    };
  }

  async getScbPreviewRun(id: string): Promise<ScbPreviewRunSummary> {
    const run = await this.getScbPreviewRunRowOrThrow(id);
    return this.toScbPreviewRunSummary(run);
  }

  async listScbPreviewRuns(query: {
    page?: number;
    pageSize?: number;
    scopeValue?: string;
  }) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.BrfPopulationDiscoveryRunWhereInput = {
      source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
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
      rows.map((r) => this.toScbPreviewRunSummary(r)),
    );
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async getScbPreviewItems(id: string): Promise<ScbPreviewItemsResponse> {
    const run = await this.getScbPreviewRunRowOrThrow(id);
    const matches = await this.prisma.brfPopulationRunSample.findMany({
      where: { runId: id, kind: 'MATCH' },
      orderBy: { createdAt: 'asc' },
    });
    const classifiedTotal =
      run.exactMatches +
      run.existingCandidates +
      run.newCandidates +
      run.conflicts +
      run.invalidOrgNumbers;
    return {
      runId: id,
      matches: matches.map((m) => ({
        name: m.name,
        organisationNumber: m.organisationNumber,
        sourceUrl: m.sourceUrl,
        matchResult: m.matchResult,
      })),
      sampleCount: matches.length,
      totalCount: classifiedTotal,
      sampleTruncated: classifiedTotal > matches.length,
    };
  }

  async cancelScbPreview(id: string): Promise<ScbPreviewRunSummary> {
    const run = await this.getScbPreviewRunRowOrThrow(id);
    if (
      run.status !== BrfPopulationRunStatus.PENDING &&
      run.status !== BrfPopulationRunStatus.RUNNING
    ) {
      throw new ConflictException(
        'Endast en pågående SCB-förhandsgranskning kan avbrytas.',
      );
    }
    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id },
      data: { cancelRequestedAt: new Date() },
    });
    return this.getScbPreviewRun(id);
  }

  async getScbConfig(): Promise<ScbDiscoveryConfig> {
    const authorizations = await this.scopeAuthorization.list();
    return {
      previewEnabled: this.provider !== null,
      productionAllowedMunicipalities: authorizations
        .filter(
          (a) =>
            a.provider === BrfPopulationSource.SCB_BUSINESS_REGISTRY &&
            a.productionEnabled,
        )
        .map((a) => a.scopeValue),
    };
  }

  // ---------------------------------------------------------------------
  // DISCOVERY / kandidatgenerering (DEL 18-21: explicit, aldrig automatisk)
  // ---------------------------------------------------------------------

  /**
   * DEL 18/24: "Skapa kandidater från SCB" - kräver en aktiv
   * DiscoveryScopeAuthorization för (SCB_BUSINESS_REGISTRY, kommun), precis
   * som SvenskBRF-flödets `start()`. En tidigare preview krävs INTE av
   * backend (samma princip som SvenskBRF: preview är alltid lättare än
   * skarp körning) - men UI:t (DEL 13/25) ska aldrig erbjuda knappen förrän
   * en preview granskats, se frontend-arbetet i en senare deluppgift.
   */
  async startScbDiscovery(municipality: string): Promise<{ runId: string }> {
    const enabled = await this.scopeAuthorization.isProductionEnabled(
      BrfPopulationSource.SCB_BUSINESS_REGISTRY,
      municipality,
    );
    if (!enabled) {
      throw new BadRequestException(
        `Skarp SCB-kandidatgenerering är inte aktiverad för "${municipality}". Aktivera sökområdet via /brf-discovery/authorizations (provider=SCB_BUSINESS_REGISTRY) innan en skarp körning kan startas.`,
      );
    }

    const active = await this.prisma.brfPopulationDiscoveryRun.findFirst({
      where: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeValue: municipality,
        status: {
          in: [BrfPopulationRunStatus.PENDING, BrfPopulationRunStatus.RUNNING],
        },
      },
    });
    if (active) {
      throw new ConflictException(
        `En SCB-kandidatgenerering för "${municipality}" pågår redan (run ${active.id}).`,
      );
    }

    const { scopeType, municipalityCode, municipalityName } =
      await classifyScope(this.prisma, municipality);
    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeType,
        scopeValue: municipality,
        municipalityCode,
        municipalityName,
      },
    });

    void this.runScbDiscoveryInBackground(
      run.id,
      municipality,
      municipalityCode,
      municipalityName,
    );

    return { runId: run.id };
  }

  private async runScbDiscoveryInBackground(
    runId: string,
    municipality: string,
    municipalityCode: string | null,
    municipalityName: string | null,
  ): Promise<void> {
    try {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });
      if (!municipalityCode) {
        throw new Error(
          `Kommunen "${municipality}" kunde inte identifieras mot det officiella Municipality-registret (SCB:s 4-siffriga kommunkod saknas).`,
        );
      }
      await this.executeScbDiscovery(
        runId,
        municipality,
        municipalityCode,
        municipalityName,
      );
    } catch (err) {
      this.logger.error(
        `SCB BrfPopulationDiscoveryRun ${runId} misslyckades: ${(err as Error).message}`,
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

  private async executeScbDiscovery(
    runId: string,
    municipality: string,
    municipalityCode: string,
    municipalityName: string | null,
  ): Promise<void> {
    const provider = this.ensureProvider();
    const matchMunicipality = municipalityName ?? municipality;

    const countResult = await provider.countMunicipality(municipalityCode);
    if (countResult.tooLarge) {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          blockedTooLarge: true,
          totalSourceRecords: countResult.count,
          totalBrfRecords: countResult.count,
          errorMessage: `TOO_LARGE: SCB rapporterar ${countResult.count} företag för kommunkod ${municipalityCode} - överskrider gränsen på ${SCB_MAX_FETCH_ROWS} rader per anrop. Ingen hämtning/kandidatgenerering gjordes.`,
        },
      });
      return;
    }

    const fetchResult = await provider.fetchMunicipality(municipalityCode);

    if (fetchResult.errorSamples.length > 0) {
      await this.persistErrorSamples(runId, fetchResult.errorSamples);
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          totalSourceRecords: countResult.count,
          errorMessage: fetchResult.errorSamples[0].message,
          ...fetchResult.quality,
        },
      });
      return;
    }

    if (fetchResult.quality.catalogEntriesFound !== countResult.count) {
      await this.persistErrorSamples(runId, fetchResult.errorSamples);
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.FAILED,
          completedAt: new Date(),
          totalSourceRecords: countResult.count,
          totalBrfRecords: fetchResult.records.length,
          errorMessage: `COUNT_FETCH_MISMATCH: SCB:s count-anrop gav ${countResult.count} men hamtaforetag returnerade ${fetchResult.quality.catalogEntriesFound} poster - resultatet kan inte betraktas som fullständigt/tillförlitligt. Ingen kandidatgenerering utfördes. Prova igen.`,
          ...fetchResult.quality,
        },
      });
      return;
    }

    const existingByOrgNumber = await this.loadExistingByOrgNumber();
    const { sourceId } = await createScbBusinessRegistrySource(this.prisma, {
      municipalityCode,
      municipalityName,
      requestUrl: `scb://je/hamtaforetag?SätesKommun=${municipalityCode}`,
      capturedAt: new Date(),
    });

    const counters = emptyCandidateGenerationCounters();
    await this.processCandidateRecords(
      runId,
      fetchResult.records,
      municipality,
      matchMunicipality,
      existingByOrgNumber,
      sourceId,
      counters,
    );

    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: {
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
        totalSourceRecords: countResult.count,
        totalBrfRecords: fetchResult.records.length,
        verificationPending: 0,
        ...counters,
      },
    });
  }

  // BRF-052 DEL 7: 5 verkliga steg, härledda direkt ur den faktiska koden
  // nedan (INTE det påhittade 8-stegsexemplet i sprintuppdraget) - SCB-
  // hämtningen och SvenskBrf-kompletteringen är vardera EN sammanhängande
  // kodfas i den befintliga implementationen, inte flera separata pass.
  private static readonly COMBINED_TOTAL_STEPS = 5;

  private async updateRunStep(
    runId: string,
    step: number,
    stepName: string,
    historyEntry?: { label: string; detail?: string },
  ): Promise<void> {
    const run = await this.prisma.brfPopulationDiscoveryRun.findUnique({
      where: { id: runId },
      select: { stepHistory: true },
    });
    const history = Array.isArray(run?.stepHistory) ? run.stepHistory : [];
    if (historyEntry) {
      history.push({
        step,
        label: historyEntry.label,
        detail: historyEntry.detail ?? null,
        status: 'DONE',
        completedAt: new Date().toISOString(),
      });
    }
    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: {
        currentStep: step,
        totalSteps: ScbPopulationDiscoveryService.COMBINED_TOTAL_STEPS,
        stepName,
        stepHistory: history,
      },
    });
  }

  /**
   * BRF-052 DEL 2: "Hitta nya BRF-kandidater" med SCB som PRIMÄR
   * populationskälla. Samma DiscoveryScopeAuthorization-spärr och samma
   * concurrency-spärr som den rena SCB-körningen (`startScbDiscovery`) -
   * SCB_AND_SVENSKBRF är en EGEN källetikett på run-raden (DEL 3), men
   * omfattas av SAMMA SCB_BUSINESS_REGISTRY-produktionsgodkännande (DEL 4:
   * "Bolagsverket-verifiering ska fortsätta fungera enligt befintliga
   * regler" - SvenskBrf-passet skapar ALDRIG kandidater på egen hand här,
   * det kompletterar bara redan Bolagsverket-gated SCB-kandidater eller
   * skapar nya genom EXAKT samma `processCandidateRecords`-väg).
   */
  async startCombinedDiscovery(
    municipality: string,
  ): Promise<{ runId: string }> {
    const enabled = await this.scopeAuthorization.isProductionEnabled(
      BrfPopulationSource.SCB_BUSINESS_REGISTRY,
      municipality,
    );
    if (!enabled) {
      throw new BadRequestException(
        `Skarp kandidatgenerering är inte aktiverad för "${municipality}". Aktivera sökområdet (provider=SCB_BUSINESS_REGISTRY) innan en skarp körning kan startas.`,
      );
    }

    // DEL 15: samma spärrmönster som startScbDiscovery - en identisk,
    // redan pågående kombinerad körning för samma kommun startas aldrig
    // två gånger (skyddar mot dubbelklick/dubbelskrivning).
    const active = await this.prisma.brfPopulationDiscoveryRun.findFirst({
      where: {
        source: BrfPopulationSource.SCB_AND_SVENSKBRF,
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeValue: municipality,
        status: {
          in: [BrfPopulationRunStatus.PENDING, BrfPopulationRunStatus.RUNNING],
        },
      },
    });
    if (active) {
      throw new ConflictException(
        `En kombinerad kandidatgenerering för "${municipality}" pågår redan (run ${active.id}).`,
      );
    }

    const { scopeType, municipalityCode, municipalityName } =
      await classifyScope(this.prisma, municipality);
    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_AND_SVENSKBRF,
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeType,
        scopeValue: municipality,
        municipalityCode,
        municipalityName,
        totalSteps: ScbPopulationDiscoveryService.COMBINED_TOTAL_STEPS,
      },
    });

    void this.runCombinedDiscoveryInBackground(
      run.id,
      municipality,
      municipalityCode,
      municipalityName,
    );

    return { runId: run.id };
  }

  private async runCombinedDiscoveryInBackground(
    runId: string,
    municipality: string,
    municipalityCode: string | null,
    municipalityName: string | null,
  ): Promise<void> {
    try {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });
      await this.updateRunStep(runId, 1, 'Förbereder körning');
      if (!municipalityCode) {
        throw new Error(
          `Kommunen "${municipality}" kunde inte identifieras mot det officiella Municipality-registret (SCB:s 4-siffriga kommunkod saknas).`,
        );
      }
      const provider = this.ensureProvider();
      const matchMunicipality = municipalityName ?? municipality;

      // --- Steg 2: SCB-population (primär källa, DEL 2) ---
      await this.updateRunStep(runId, 2, 'Hämtar BRF:er från SCB');
      const countResult = await provider.countMunicipality(municipalityCode);
      if (countResult.tooLarge) {
        await this.prisma.brfPopulationDiscoveryRun.update({
          where: { id: runId },
          data: {
            status: BrfPopulationRunStatus.FAILED,
            completedAt: new Date(),
            blockedTooLarge: true,
            totalSourceRecords: countResult.count,
            totalBrfRecords: countResult.count,
            errorMessage: `TOO_LARGE: SCB rapporterar ${countResult.count} företag för kommunkod ${municipalityCode} - överskrider gränsen på ${SCB_MAX_FETCH_ROWS} rader per anrop. Ingen hämtning/kandidatgenerering gjordes.`,
          },
        });
        return;
      }
      const scbFetch = await provider.fetchMunicipality(municipalityCode);
      if (scbFetch.errorSamples.length > 0) {
        await this.persistErrorSamples(runId, scbFetch.errorSamples);
        await this.prisma.brfPopulationDiscoveryRun.update({
          where: { id: runId },
          data: {
            status: BrfPopulationRunStatus.FAILED,
            completedAt: new Date(),
            totalSourceRecords: countResult.count,
            errorMessage: scbFetch.errorSamples[0].message,
            ...scbFetch.quality,
          },
        });
        return;
      }
      if (scbFetch.quality.catalogEntriesFound !== countResult.count) {
        await this.persistErrorSamples(runId, scbFetch.errorSamples);
        await this.prisma.brfPopulationDiscoveryRun.update({
          where: { id: runId },
          data: {
            status: BrfPopulationRunStatus.FAILED,
            completedAt: new Date(),
            totalSourceRecords: countResult.count,
            totalBrfRecords: scbFetch.records.length,
            errorMessage: `COUNT_FETCH_MISMATCH: SCB:s count-anrop gav ${countResult.count} men hamtaforetag returnerade ${scbFetch.quality.catalogEntriesFound} poster - resultatet kan inte betraktas som fullständigt/tillförlitligt. Ingen kandidatgenerering utfördes. Prova igen.`,
            ...scbFetch.quality,
          },
        });
        return;
      }
      await this.updateRunStep(runId, 2, 'Hämtar BRF:er från SCB', {
        label: 'SCB',
        detail: `${scbFetch.records.length} BRF hittade`,
      });

      // --- Steg 3: matchning/dedup/Bolagsverket-verifiering av SCB-posterna ---
      await this.updateRunStep(
        runId,
        3,
        'Jämför mot register och kandidater, verifierar mot Bolagsverket',
      );
      const existingByOrgNumber = await this.loadExistingByOrgNumber();
      const { sourceId: scbSourceId } = await createScbBusinessRegistrySource(
        this.prisma,
        {
          municipalityCode,
          municipalityName,
          requestUrl: `scb://je/hamtaforetag?SätesKommun=${municipalityCode}`,
          capturedAt: new Date(),
        },
      );
      const scbCounters = emptyCandidateGenerationCounters();
      await this.processCandidateRecords(
        runId,
        scbFetch.records,
        municipality,
        matchMunicipality,
        existingByOrgNumber,
        scbSourceId,
        scbCounters,
        'SCB',
      );
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          totalSourceRecords: countResult.count,
          totalBrfRecords: scbFetch.records.length,
          verificationPending: 0,
          ...scbCounters,
        },
      });
      await this.updateRunStep(
        runId,
        3,
        'Jämför mot register och kandidater, verifierar mot Bolagsverket',
        {
          label: 'Register/kandidater/Bolagsverket',
          detail: `${scbCounters.exactMatches} redan registrerade, ${scbCounters.existingCandidates} redan kandidater, ${scbCounters.newCandidates} nya`,
        },
      );

      // --- Steg 4: SvenskBrf som KOMPLETTERANDE källa (DEL 3) ---
      // DEL 4: en SvenskBrf-only-post får INTE automatiskt betraktas som
      // fel - den går vidare genom EXAKT samma processCandidateRecords-väg
      // (samma matchning/dedup/Bolagsverket-gate) som SCB-posterna precis
      // gjorde, bara med observedVia='SVENSKBRF' och SvenskBrfs egen källa.
      // Cross-provider-dedupe är REDAN strukturellt garanterad av
      // `findExistingForRecord()` (org.nr-slagning, källoberoende, se
      // BRF-024A DEL 16) - en post SCB redan skapade blir här en
      // "existing"-uppdatering (stämplar svenskBrfObservedAt) istället för
      // en ny, duplicerad kandidat.
      await this.updateRunStep(runId, 4, 'Kompletterar mot SvenskBrf');
      let svenskBrfFound = 0;
      let svenskBrfOnlyNew = 0;
      let svenskBrfCorroborated = 0;
      try {
        const svenskBrfFetch =
          await this.svenskBrfProvider.fetchMunicipality(municipality);
        svenskBrfFound = svenskBrfFetch.records.length;
        const { sourceId: svenskBrfSourceId } = await createPopulationRunSource(
          this.prisma,
          {
            url: `https://www.svenskbrf.se/forening/`,
            description: `SvenskBRF - kompletterande katalogsökning för ${municipality} (BRF-052, kombinerad discovery)`,
            capturedAt: new Date(),
          },
        );
        // Uppdatera existing-lookupen med det som SCB-passet just skrev,
        // annars skulle SvenskBrf-passet inte känna igen kandidater SCB
        // precis skapade (bara Brf-registret, inte de nya kandidaterna).
        const svenskBrfCounters = emptyCandidateGenerationCounters();
        await this.processCandidateRecords(
          runId,
          svenskBrfFetch.records,
          municipality,
          matchMunicipality,
          existingByOrgNumber,
          svenskBrfSourceId,
          svenskBrfCounters,
          'SVENSKBRF',
        );
        svenskBrfOnlyNew = svenskBrfCounters.candidatesCreated;
        svenskBrfCorroborated = svenskBrfCounters.existingCandidates;
        // BRF-052 DEL 12: SvenskBrf-passets EGNA bidrag adderas till
        // run-radens redan sparade SCB-totaler (Prisma `increment`, aldrig
        // ett absolut värde som skulle skriva över steg 3:s summering) - en
        // kandidat som redan är en registrerad Brf (t.ex. en SvenskBrf-
        // observation av en förening SCB missade helt) ska räknas i
        // "Redan i portalen" precis som en SCB-egen exact match, se
        // resultatpanelen (DEL 12).
        await this.prisma.brfPopulationDiscoveryRun.update({
          where: { id: runId },
          data: {
            exactMatches: { increment: svenskBrfCounters.exactMatches },
            conflicts: { increment: svenskBrfCounters.conflicts },
            invalidOrgNumbers: {
              increment: svenskBrfCounters.invalidOrgNumbers,
            },
            errors: { increment: svenskBrfCounters.errors },
            newCandidates: { increment: svenskBrfCounters.newCandidates },
            existingCandidates: {
              increment: svenskBrfCounters.existingCandidates,
            },
            candidatesCreated: {
              increment: svenskBrfCounters.candidatesCreated,
            },
          },
        });
        await this.updateRunStep(runId, 4, 'Kompletterar mot SvenskBrf', {
          label: 'SvenskBrf',
          detail: `${svenskBrfFound} poster, ${svenskBrfOnlyNew} nya kompletterande kandidater, ${svenskBrfCorroborated} bekräftade redan kända`,
        });
      } catch (err) {
        // DEL 4/13: SvenskBrf-steget är KOMPLETTERANDE - om det misslyckas
        // ska SCB-delen (redan slutförd och sparad ovan) INTE gå förlorad.
        // Körningen markeras ändå COMPLETED (inte FAILED) eftersom SCB -
        // den primära källan - lyckades fullt ut; felet redovisas i
        // steghistoriken istället för att kasta bort ett redan giltigt
        // resultat.
        this.logger.warn(
          `SvenskBrf-kompletteringen misslyckades för kombinerad körning ${runId}: ${(err as Error).message}`,
        );
        await this.updateRunStep(runId, 4, 'Kompletterar mot SvenskBrf', {
          label: 'SvenskBrf (misslyckades)',
          detail: (err as Error).message,
        });
      }

      // --- Steg 5: slutför ---
      await this.updateRunStep(runId, 5, 'Slutför', {
        label: 'Slutför',
        detail: `SCB ${scbFetch.records.length} · SvenskBrf ${svenskBrfFound} · nya kandidater totalt ${scbCounters.candidatesCreated + svenskBrfOnlyNew}`,
      });
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.COMPLETED,
          completedAt: new Date(),
        },
      });
    } catch (err) {
      this.logger.error(
        `Kombinerad BrfPopulationDiscoveryRun ${runId} misslyckades: ${(err as Error).message}`,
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
   * BRF-024A DEL 1: den DELADE per-post-kandidatgenereringsloopen - används
   * OFÖRÄNDRAT av både den befintliga "hela populationen"-skarpa körningen
   * (`executeScbDiscovery`, BRF-023B) och den nya, urvalsbaserade
   * `createCandidatesFromMissing()` nedan (BRF-024A DEL 9/22). Ingen
   * tredje, parallell implementation av matchning/verifiering/
   * kandidatskapande - bara TVÅ anropssätt in i SAMMA logik.
   */
  private async processCandidateRecords(
    runId: string,
    records: PopulationFetchResult['records'],
    municipality: string,
    matchMunicipality: string,
    existingByOrgNumber: ReadonlyMap<string, ExistingBrfLookup>,
    sourceId: string,
    counters: CandidateGenerationCounters,
    // BRF-052 DEL 2/3: källoberoende sedan denna sprint - anropas nu från
    // BÅDA den rena SCB-körningen (observedVia='SCB') OCH den kombinerade
    // SCB+SvenskBrf-körningen (se runCombinedDiscoveryInBackground, som
    // återanvänder denna loop OFÖRÄNDRAD för SvenskBrf-passet, bara med
    // observedVia='SVENSKBRF' och en annan sourceId). Default 'SCB' håller
    // samtliga BEFINTLIGA anrop (den rena SCB-körningen) oförändrade.
    observedVia: 'SCB' | 'SVENSKBRF' = 'SCB',
  ): Promise<void> {
    // BRF-057 DEL 4: nollställs/sätts VID VARJE ANROP (per pass - SCB
    // respektive SvenskBrf, se anropsställena) - INTE increment över hela
    // körningen, till skillnad från counters-fälten (§ se schema.prisma).
    await this.prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: { totalItems: records.length, processedItems: 0 },
    });
    let processedItems = 0;

    for (const record of records) {
      try {
        // DEL 7/18: ett organisationsnummer som inte klarade Luhn/normalisering
        // deltar ALDRIG i kandidatgenerering - kan varken Bolagsverket-
        // verifieras eller identitetsmatchas säkert. Ett medvetet, striktare
        // policyval för just SCB-källan (se klasskommentaren).
        if (!record.organisationNumber) {
          counters.invalidOrgNumbers += 1;
          continue;
        }

        const match = matchAgainstExistingBrf(
          record,
          existingByOrgNumber,
          matchMunicipality,
        );
        if (match.kind === 'EXACT_MATCH') {
          counters.exactMatches += 1;
          continue;
        }

        // BRF-024A DEL 16: `findExistingForRecord` slår upp `BrfCandidate`
        // GLOBALT på organisationsnummer, oavsett vilken källa som skapade
        // den ursprungligen - cross-provider-dedupe (SvenskBRF vs SCB) är
        // alltså strukturellt garanterad HÄR, ingen ny kod krävs.
        const existing = await this.candidates.findExistingForRecord(
          record,
          municipality,
        );
        if (match.kind === 'NEW' && existing) {
          counters.existingCandidates += 1;
        }

        let verification: BolagsverketVerificationResult | undefined;
        let verificationSourceReferenceId: string | null = null;

        if (match.kind === 'NEW') {
          const needsVerification =
            !existing || existing.verificationOutcome === 'LOOKUP_ERROR';
          if (needsVerification) {
            verification = await this.verificationService.verify(record);
            // BRF-052 DEL 2/3: `counters` HÄR är EN av (potentiellt) FLERA
            // separata räknarobjekt som skriver till SAMMA run-rad (SCB-
            // passet och SvenskBrf-kompletteringspasset har VARSITT
            // counters-objekt, se runCombinedDiscoveryInBackground). Att
            // skriva `counters.X` som ett ABSOLUT värde här skulle låta det
            // SENARE passets (nästan tomma) counters skriva över det
            // TIDIGARE passets redan slutförda totaler. Prisma `increment`
            // på ETT fält i taget är däremot alltid additivt oavsett hur
            // många counters-objekt/pass som delar samma run-rad.
            const liveIncrement: Prisma.BrfPopulationDiscoveryRunUpdateInput =
              {};
            switch (verification.outcome) {
              case 'VERIFIED_BRF':
                counters.verifiedBrf += 1;
                liveIncrement.verifiedBrf = { increment: 1 };
                break;
              case 'NOT_BRF':
                counters.notBrf += 1;
                liveIncrement.notBrf = { increment: 1 };
                break;
              case 'NOT_FOUND':
                counters.notFound += 1;
                liveIncrement.notFound = { increment: 1 };
                break;
              case 'LOOKUP_ERROR':
                counters.lookupErrors += 1;
                liveIncrement.lookupErrors = { increment: 1 };
                break;
              case 'NOT_VERIFIABLE':
                counters.notVerifiable += 1;
                liveIncrement.notVerifiable = { increment: 1 };
                break;
              case 'IDENTITY_CONFLICT':
                break;
            }
            if (verification.nameConflict) {
              counters.nameConflicts += 1;
              liveIncrement.nameConflicts = { increment: 1 };
            }

            if (
              verification.outcome !== 'NOT_VERIFIABLE' &&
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

            if (Object.keys(liveIncrement).length > 0) {
              await this.prisma.brfPopulationDiscoveryRun.update({
                where: { id: runId },
                data: liveIncrement,
              });
            }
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
          observedVia,
        });
        if (match.kind === 'NEW') {
          counters.newCandidates += 1;
          if (result.created) counters.candidatesCreated += 1;
        } else {
          counters.conflicts += 1;
        }
      } catch (err) {
        counters.errors += 1;
        this.logger.warn(
          `Kunde inte bearbeta SCB-population-post "${record.name}": ${(err as Error).message}`,
        );
      } finally {
        // BRF-057 DEL 4: körs för VARJE post oavsett vilken gren ovan som
        // träffades (continue/normal slut/catch) - garanterar att
        // processedItems når totalItems när loopen är klar, utan att
        // duplicera skrivningen i varje enskild gren.
        processedItems += 1;
        await this.prisma.brfPopulationDiscoveryRun.update({
          where: { id: runId },
          data: { processedItems, currentItemLabel: record.name },
        });
      }
    }
  }

  /**
   * BRF-024A DEL 7-11/22: skapar `BrfCandidate` ENDAST för ett explicit
   * urval av redan klassificerade NEW_CANDIDATE_POTENTIAL-poster från en
   * TIDIGARE COMPLETED förhandsgranskning - ALDRIG en ny SCB-hämtning
   * (DEL 6/9). Återanvänder `processCandidateRecords()` OFÖRÄNDRAT (DEL 1)
   * - samma matchning/dedupe/Bolagsverket-gate/proveniens som den
   * fullständiga skarpa körningen.
   */
  async createCandidatesFromMissing(
    previewRunId: string,
    organisationNumbers: string[],
  ): Promise<{ runId: string }> {
    const previewRun = await this.getScbPreviewRunRowOrThrow(previewRunId);
    if (previewRun.status !== BrfPopulationRunStatus.COMPLETED) {
      throw new BadRequestException(
        'Förhandsgranskningen är inte klar (COMPLETED) - kan inte skapa kandidater från den ännu.',
      );
    }
    // BRF-024A: samma DiscoveryScopeAuthorization-spärr som den befintliga
    // "hela populationen"-skarpa körningen (startScbDiscovery(), BRF-023B
    // DEL 18/24) - ett urvalsbaserat anrop är fortfarande "skarp
    // kandidatgenerering" (skapar riktiga BrfCandidate-rader) och ska inte
    // kunna kringgå samma administrativa godkännande-gate.
    const enabled = await this.scopeAuthorization.isProductionEnabled(
      BrfPopulationSource.SCB_BUSINESS_REGISTRY,
      previewRun.scopeValue,
    );
    if (!enabled) {
      throw new BadRequestException(
        `Skarp SCB-kandidatgenerering är inte aktiverad för "${previewRun.scopeValue}". Aktivera sökområdet via /brf-discovery/authorizations (provider=SCB_BUSINESS_REGISTRY) innan kandidater kan skapas.`,
      );
    }
    if (organisationNumbers.length === 0) {
      throw new BadRequestException('Inget urval - välj minst en saknad BRF.');
    }
    // BRF-024A "litet och kontrollerat"-princip (samma som
    // CreateWorkItemsBatchDto/ImportScbContactsFromRunDto) - INTE
    // Partille-pilotens egen, striktare 10-gräns (DEL 22), som är ett
    // medvetet val FÖR piloten, inte en systemgräns.
    const MAX_BATCH_SIZE = 50;
    if (organisationNumbers.length > MAX_BATCH_SIZE) {
      throw new BadRequestException(
        `Max ${MAX_BATCH_SIZE} organisationsnummer per kandidatgenerering.`,
      );
    }
    if (!previewRun.municipalityCode) {
      throw new BadRequestException(
        'Förhandsgranskningen saknar en identifierad kommunkod.',
      );
    }

    const normalizedSelection = organisationNumbers.map((o) =>
      normalizeOrgNumberDigits(o),
    );
    const samples = await this.prisma.brfPopulationRunSample.findMany({
      where: {
        runId: previewRunId,
        kind: 'MATCH',
        matchResult: 'NEW_CANDIDATE_POTENTIAL',
        organisationNumber: { in: normalizedSelection },
      },
    });
    if (samples.length === 0) {
      throw new BadRequestException(
        'Inget av de valda organisationsnumren är en giltig, saknad SCB-post (NEW_CANDIDATE_POTENTIAL) i denna förhandsgranskning.',
      );
    }

    const municipality = previewRun.scopeValue;
    const municipalityCode = previewRun.municipalityCode;
    const municipalityName = previewRun.municipalityName;

    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.DISCOVERY,
        scopeType: previewRun.scopeType,
        scopeValue: municipality,
        municipalityCode,
        municipalityName,
      },
    });

    void this.runSelectedCandidateCreationInBackground(
      run.id,
      previewRunId,
      samples,
      municipality,
      municipalityCode,
      municipalityName,
    );

    return { runId: run.id };
  }

  private async runSelectedCandidateCreationInBackground(
    runId: string,
    previewRunId: string,
    samples: BrfPopulationRunSample[],
    municipality: string,
    municipalityCode: string,
    municipalityName: string | null,
  ): Promise<void> {
    try {
      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: { status: BrfPopulationRunStatus.RUNNING },
      });

      const matchMunicipality = municipalityName ?? municipality;
      const existingByOrgNumber = await this.loadExistingByOrgNumber();
      const { sourceId } = await createScbBusinessRegistrySource(this.prisma, {
        municipalityCode,
        municipalityName,
        requestUrl: `scb://je/hamtaforetag?SätesKommun=${municipalityCode}&urval=preview:${previewRunId}`,
        capturedAt: new Date(),
      });

      const records = samples.map(sampleToPopulationRecordInput);
      const counters = emptyCandidateGenerationCounters();
      await this.processCandidateRecords(
        runId,
        records,
        municipality,
        matchMunicipality,
        existingByOrgNumber,
        sourceId,
        counters,
      );

      await this.prisma.brfPopulationDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: BrfPopulationRunStatus.COMPLETED,
          completedAt: new Date(),
          totalSourceRecords: records.length,
          totalBrfRecords: records.length,
          verificationPending: 0,
          ...counters,
        },
      });
    } catch (err) {
      this.logger.error(
        `SCB-kandidatgenerering (urval) ${runId} misslyckades: ${(err as Error).message}`,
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

  async getScbRun(id: string) {
    const run = await this.prisma.brfPopulationDiscoveryRun.findUnique({
      where: { id },
    });
    if (
      !run ||
      run.mode !== BrfPopulationRunMode.DISCOVERY ||
      run.source !== BrfPopulationSource.SCB_BUSINESS_REGISTRY
    ) {
      throw new BadRequestException(
        `SCB BrfPopulationDiscoveryRun med id ${id} hittades inte.`,
      );
    }
    return run;
  }

  async listScbRuns(query: {
    page?: number;
    pageSize?: number;
    municipality?: string;
  }) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.BrfPopulationDiscoveryRunWhereInput = {
      source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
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

  // BRF-052 DEL 14: identiska GET-vägar som getScbRun/listScbRuns, bara
  // filtrerade på source=SCB_AND_SVENSKBRF - läses av frontend-pollingen
  // OBEROENDE av lokalt React-state (refresh/navigation/frontend-omstart
  // återfår alltid aktuell status härifrån, se sprintrapporten DEL 14).
  async getCombinedRun(id: string) {
    const run = await this.prisma.brfPopulationDiscoveryRun.findUnique({
      where: { id },
    });
    if (
      !run ||
      run.mode !== BrfPopulationRunMode.DISCOVERY ||
      run.source !== BrfPopulationSource.SCB_AND_SVENSKBRF
    ) {
      throw new BadRequestException(
        `Kombinerad BrfPopulationDiscoveryRun med id ${id} hittades inte.`,
      );
    }
    return run;
  }

  async listCombinedRuns(query: {
    page?: number;
    pageSize?: number;
    municipality?: string;
  }) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const where: Prisma.BrfPopulationDiscoveryRunWhereInput = {
      source: BrfPopulationSource.SCB_AND_SVENSKBRF,
      mode: BrfPopulationRunMode.DISCOVERY,
      ...(query.municipality ? { scopeValue: query.municipality } : {}),
    };
    const [combinedItems, combinedTotal] = await Promise.all([
      this.prisma.brfPopulationDiscoveryRun.findMany({
        where,
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.brfPopulationDiscoveryRun.count({ where }),
    ]);
    return {
      items: combinedItems,
      total: combinedTotal,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(combinedTotal / pageSize)),
    };
  }

  /**
   * BRF-023C DEL 18/19: registrerar ETT read-only `countMunicipality()`-
   * anrop (ALDRIG `fetchMunicipality()`) som en COMPLETED PREVIEW-run med
   * `totalBrfRecords: 0` - detta ÄR den kompletta, avsiktliga signalen för
   * `ScbCoverageService`s härledda `COUNT_ONLY`-status (se den filens
   * klasskommentar för hur `COUNT_ONLY` skiljs från en genuint analyserad
   * körning, helt utan ett nytt schemafält). Används för kommuner där en
   * fullständig hämtning/klassificering MEDVETET inte ska göras denna
   * sprint (Göteborg/Mölndal/Partille, DEL 18/26/32) - exponeras INTE via
   * någon controller/route (DEL 24: ingen automatisk discovery nåbar från
   * coverage-sidan) - avsedd att anropas en gång, manuellt, av en
   * utvecklare/ett skript, inte av UI:t.
   */
  async recordScbCountOnlySnapshot(
    municipality: string,
  ): Promise<{ runId: string; municipalityCode: string; count: number }> {
    const provider = this.ensureProvider();
    const { scopeType, municipalityCode, municipalityName } =
      await classifyScope(this.prisma, municipality);
    if (!municipalityCode) {
      throw new Error(
        `Kommunen "${municipality}" kunde inte identifieras mot det officiella Municipality-registret.`,
      );
    }
    const countResult = await provider.countMunicipality(municipalityCode);
    const run = await this.prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType,
        scopeValue: municipality,
        municipalityCode,
        municipalityName,
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
        totalSourceRecords: countResult.count,
        totalBrfRecords: 0,
        blockedTooLarge: countResult.tooLarge,
      },
    });
    return { runId: run.id, municipalityCode, count: countResult.count };
  }
}
