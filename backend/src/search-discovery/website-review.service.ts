import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import {
  DiscoveryMethod,
  ExternalSourceCandidateStatus,
  ExternalSourceKind,
  IdentityConfidence,
} from '../../generated/prisma/client';
import {
  DIRECTORY_REJECT_REASON,
  isKnownDirectoryHost,
} from './result-classification';
import {
  computeRecommendationFromConfidence,
  WebsiteCandidateRecommendation,
  WebsiteCandidateRescoringService,
} from './website-candidate-rescoring.service';
import {
  checkWebsiteHealth,
  WebsiteHealthResult,
} from './website-health-check';
import {
  DeepRescoreResult,
  WebsiteDeepRescoreService,
} from './website-deep-rescore';
import {
  classifyCandidate,
  PendingClassification,
  PENDING_QUEUE_VISIBLE_CLASSIFICATIONS,
} from './website-review-classification';
import { isVerifiedHostedWebsite } from './verified-hosted-websites';

export interface WebsiteReviewQueueFilters {
  /** BRF-072A DEL 17: en array betyder "någon av dessa" (t.ex. "Godkända/applicerade" = APPROVED + SAME_AS_CURRENT) - samma param, bara utökad. Ignoreras om `pendingReviewOnly` är satt (se dess kommentar). */
  status?: ExternalSourceCandidateStatus | ExternalSourceCandidateStatus[];
  /**
   * BRF-072A DEL 16/18 (bugfix): "Väntar på granskning"-fliken kan INTE
   * uttryckas som ett DB-nivå `status`-filter, eftersom `classifyCandidate()`
   * klassificerar REAL_REVIEW/LEGACY_CONFLICT baserat på FLERA underliggande
   * literala statusar (t.ex. en historisk APPROVED-rad med `appliedAt: null`,
   * eller CRAWLED/CRAWL_FAILED) - inte bara `PENDING`. Ett tidigare försök att
   * uttrycka detta som `status: ['PENDING']` + ett efterhandsfilter missade
   * därför exakt de raderna (`getQueueCounts()` räknade dem korrekt, men
   * `listQueue({status:'PENDING'})` hämtade aldrig raderna från databasen
   * över huvud taget - upptäckt vid DEL 26:s browserverifiering: fliken
   * visade "(16)" men 0 rader). Denna flagga hämtar ALLA statusar (fortsatt
   * begränsat av `kind: BRF_WEBSITE` och övriga filter) och filtrerar
   * ENDAST via klassificering - exakt samma urval som `getQueueCounts()`.
   */
  pendingReviewOnly?: boolean;
  identityConfidence?: IdentityConfidence;
  municipality?: string;
  /** BRF.website null eller satt - se DEL 2. */
  websiteState?: 'NULL' | 'SET';
  /** true = visa ENDAST kataloger/aggregatorer, false = DÖLJ dem. Utelämnad = visa alla. */
  directoryOnly?: boolean;
  excludeDirectory?: boolean;
  discoveryMethod?: DiscoveryMethod;
  page?: number;
  pageSize?: number;
}

/** BRF-072A DEL 18: räknare för de fasta filterflikarna i UI:t. */
export interface WebsiteReviewQueueCounts {
  /** REAL_REVIEW + LEGACY_CONFLICT - motsvarar exakt status=PENDING efter reconciliation (DEL 16). */
  pending: number;
  /** APPROVED (med appliedAt) + SAME_AS_CURRENT. */
  approvedOrApplied: number;
  /** REJECTED (mänskligt avvisade OCH automatiskt directory-avvisade). */
  rejected: number;
  /** Globalt antal på en känd katalog-/aggregatordomän, oavsett status. */
  directory: number;
  all: number;
}

export interface WebsiteReviewQueueItem {
  candidateId: string;
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  municipality: string | null;
  currentWebsite: string | null;
  candidateUrl: string;
  candidateHostname: string;
  isDirectoryHost: boolean;
  identityConfidence: IdentityConfidence;
  discoveryMethod: DiscoveryMethod;
  status: ExternalSourceCandidateStatus;
  discoveredAt: Date;
  appliedAt: Date | null;
  recommendation: WebsiteCandidateRecommendation;
  /** BRF-072A DEL 2: den fullständiga review-kö-klassificeringen (se website-review-classification.ts). */
  classification: PendingClassification;
}

export interface WebsiteReviewQueueResult {
  items: WebsiteReviewQueueItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface WebsiteReviewDetail {
  candidateId: string;
  brf: {
    id: string;
    name: string;
    organisationNumber: string | null;
    correspondenceStreet: string | null;
    municipality: string | null;
    website: string | null;
  };
  candidate: {
    url: string;
    hostname: string;
    isDirectoryHost: boolean;
    domain: string;
    discoveryMethod: DiscoveryMethod;
    notes: string | null;
    discoveredAt: Date;
    status: ExternalSourceCandidateStatus;
    appliedAt: Date | null;
  };
  /** DEL 3: original (lagrad) confidence vs. en riktig omvärdering med dagens regler. */
  originalConfidence: IdentityConfidence;
  currentConfidence: IdentityConfidence | null;
  currentEvidenceTypes: string[];
  missingForApprove: string[];
  recommendation: WebsiteCandidateRecommendation;
  recommendationReason: string;
  /** DEL 11: live hälsokontroll - ENDAST körd här (detaljvy), aldrig i kön (DEL 24). */
  candidateHealth: WebsiteHealthResult | null;
  currentWebsiteHealth: WebsiteHealthResult | null;
}

export type ApplyOutcome =
  | { outcome: 'APPLIED'; website: string }
  | { outcome: 'ALREADY_APPLIED'; website: string };

/** BRF-070 DEL 8: tre nivåer sida vid sida - ingen skrivning, bara rapport. */
export interface WebsiteDeepRescoreReport {
  candidateId: string;
  brfId: string;
  brfName: string;
  candidateUrl: string;
  originalConfidence: IdentityConfidence;
  currentSinglePage: {
    confidence: IdentityConfidence | null;
    evidenceTypes: string[];
    recommendation: WebsiteCandidateRecommendation;
  };
  deepReview: DeepRescoreResult;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * BRF-069: det säkra sista steget mellan website discovery/candidate/
 * identity-verifiering och en mänsklig apply-beslut. Återanvänder HELT
 * `ExternalSourceCandidate` (samma tabell som redan används för alla
 * externa källkandidater, se `ExternalSourcesService`) - ingen parallell
 * website-candidate-tabell. `Brf.website` förblir den enda "sanningen" för
 * en förenings officiella webbplats; proveniensen för VARFÖR den sattes
 * bevaras via candidate-radens egna `appliedAt`/`appliedById`/`evidence`/
 * `discoveryMethod` (ingen ny join-kolumn på Brf krävs, se DEL 9).
 */
@Injectable()
export class WebsiteReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rescoringService: WebsiteCandidateRescoringService,
    private readonly safeHttp: SafeHttpClient,
    private readonly deepRescoreService: WebsiteDeepRescoreService,
  ) {}

  /**
   * DEL 2: databas-endast (INGEN nätverkstrafik - se DEL 24/`website-health-check.ts`s
   * kommentar om varför en hälsokontroll aldrig görs per rad här). Directory-
   * filtrering görs i minnet (kind=BRF_WEBSITE-populationen är i
   * hundratal, inte miljoner - en fullständig SQL-nivå-lösning för detta
   * vore överdimensionerad, se DEL 1:s "minsta möjliga förändring").
   */
  async listQueue(
    filters: WebsiteReviewQueueFilters,
  ): Promise<WebsiteReviewQueueResult> {
    const page = filters.page ?? 1;
    const pageSize = filters.pageSize ?? 25;

    const statusFilter = filters.pendingReviewOnly
      ? undefined // se `pendingReviewOnly`s kommentar - filtreras via klassificering nedan istället.
      : Array.isArray(filters.status)
        ? { in: filters.status }
        : filters.status;
    const rows = await this.prisma.externalSourceCandidate.findMany({
      where: {
        kind: ExternalSourceKind.BRF_WEBSITE,
        status: statusFilter,
        identityConfidence: filters.identityConfidence,
        discoveryMethod: filters.discoveryMethod,
        brf: {
          municipality: filters.municipality ?? undefined,
          website:
            filters.websiteState === 'NULL'
              ? null
              : filters.websiteState === 'SET'
                ? { not: null }
                : undefined,
        },
      },
      include: {
        brf: {
          select: {
            id: true,
            name: true,
            organisationNumber: true,
            municipality: true,
            website: true,
          },
        },
      },
      orderBy: [{ status: 'asc' }, { discoveredAt: 'asc' }],
    });

    let items: WebsiteReviewQueueItem[] = rows.map((c) => {
      const hostname = hostnameOf(c.url);
      const isDirectoryHost = isKnownDirectoryHost(hostname);
      const { recommendation } = isDirectoryHost
        ? { recommendation: 'REJECT' as WebsiteCandidateRecommendation }
        : computeRecommendationFromConfidence(c.identityConfidence);
      const classification = classifyCandidate(
        { status: c.status, url: c.url, appliedAt: c.appliedAt },
        { website: c.brf.website },
      );
      return {
        candidateId: c.id,
        brfId: c.brf.id,
        brfName: c.brf.name,
        organisationNumber: c.brf.organisationNumber,
        municipality: c.brf.municipality,
        currentWebsite: c.brf.website,
        candidateUrl: c.url,
        candidateHostname: hostname,
        isDirectoryHost,
        identityConfidence: c.identityConfidence,
        discoveryMethod: c.discoveryMethod,
        status: c.status,
        discoveredAt: c.discoveredAt,
        appliedAt: c.appliedAt,
        recommendation,
        classification,
      };
    });

    // BRF-072A DEL 16: "Väntar på granskning" ska visa EXAKT de rader som
    // klassificeras REAL_REVIEW/LEGACY_CONFLICT - se `pendingReviewOnly`s
    // kommentar ovan för varför detta INTE kan uttryckas som ett
    // DB-status-filter. Ett extra säkerhetsnät (utöver reconciliation, DEL
    // 9/14) bevaras även för ett eventuellt direkt `status=PENDING`-anrop
    // (t.ex. ett externt API-anrop som inte känner till `pendingReviewOnly`).
    const isLiteralPendingStatusFilter = Array.isArray(filters.status)
      ? filters.status.length === 1 &&
        filters.status[0] === ExternalSourceCandidateStatus.PENDING
      : filters.status === ExternalSourceCandidateStatus.PENDING;
    if (filters.pendingReviewOnly || isLiteralPendingStatusFilter) {
      items = items.filter((i) =>
        PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has(i.classification),
      );
    }

    if (filters.directoryOnly) {
      items = items.filter((i) => i.isDirectoryHost);
    } else if (filters.excludeDirectory) {
      items = items.filter((i) => !i.isDirectoryHost);
    }

    const total = items.length;
    const start = (page - 1) * pageSize;
    const paged = items.slice(start, start + pageSize);

    return {
      items: paged,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /**
   * BRF-072A DEL 18: räknare för de fasta filterflikarna - EN batchad
   * fråga (samtliga BRF_WEBSITE-kandidater, klassificerade i minnet, exakt
   * samma `classifyCandidate()` som `listQueue()` använder) istället för
   * flera separata COUNT-frågor, samma "en sanning"-princip som resten av
   * filen.
   */
  async getQueueCounts(): Promise<WebsiteReviewQueueCounts> {
    const rows = await this.prisma.externalSourceCandidate.findMany({
      where: { kind: ExternalSourceKind.BRF_WEBSITE },
      select: {
        status: true,
        url: true,
        appliedAt: true,
        brf: { select: { website: true } },
      },
    });
    let pending = 0;
    let approvedOrApplied = 0;
    let rejected = 0;
    let directory = 0;
    for (const c of rows) {
      const classification = classifyCandidate(
        { status: c.status, url: c.url, appliedAt: c.appliedAt },
        { website: c.brf.website },
      );
      const hostname = hostnameOf(c.url);
      if (isKnownDirectoryHost(hostname)) directory += 1;
      if (PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has(classification))
        pending += 1;
      if (classification === 'ALREADY_APPLIED') approvedOrApplied += 1;
      if (classification === 'ALREADY_REJECTED') rejected += 1;
    }
    return {
      pending,
      approvedOrApplied,
      rejected,
      directory,
      all: rows.length,
    };
  }

  /** DEL 3/11: riktig omvärdering + live hälsokontroll - ENDAST här, aldrig i listan. */
  async getDetail(candidateId: string): Promise<WebsiteReviewDetail> {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
      include: { brf: true },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }

    const hostname = hostnameOf(candidate.url);
    const isDirectoryHost = isKnownDirectoryHost(hostname);
    const rescoring =
      await this.rescoringService.reEvaluateCandidate(candidateId);

    const candidateHealth = isDirectoryHost
      ? null
      : await checkWebsiteHealth(this.safeHttp, candidate.url);
    const currentWebsiteHealth = candidate.brf.website
      ? await checkWebsiteHealth(this.safeHttp, candidate.brf.website)
      : null;

    return {
      candidateId,
      brf: {
        id: candidate.brf.id,
        name: candidate.brf.name,
        organisationNumber: candidate.brf.organisationNumber,
        correspondenceStreet: candidate.brf.correspondenceStreet,
        municipality: candidate.brf.municipality,
        website: candidate.brf.website,
      },
      candidate: {
        url: candidate.url,
        hostname,
        isDirectoryHost,
        domain: candidate.domain,
        discoveryMethod: candidate.discoveryMethod,
        notes: candidate.notes,
        discoveredAt: candidate.discoveredAt,
        status: candidate.status,
        appliedAt: candidate.appliedAt,
      },
      originalConfidence: candidate.identityConfidence,
      currentConfidence: rescoring.identityConfidence,
      currentEvidenceTypes: rescoring.evidenceTypes.map((t) => t.toString()),
      missingForApprove: rescoring.missingForApprove,
      recommendation: rescoring.recommendation,
      recommendationReason: rescoring.reason,
      candidateHealth,
      currentWebsiteHealth,
    };
  }

  /**
   * BRF-070: en explicit, mänskligt utlöst "fördjupad kontroll" för EN
   * REVIEW-kandidat i taget (DEL 4 - ALDRIG en automatisk körning över hela
   * kön). Rapporterar tre nivåer sida vid sida (DEL 8) utan att SKRIVA
   * något - varken candidate-status eller `Brf.website` ändras här:
   *
   * - ORIGINAL: den lagrade `identityConfidence` (från discovery-tillfället).
   * - CURRENT_SINGLE_PAGE: en riktig, ny kontroll av ENDAST candidate-URL:en
   *   (samma som `getDetail()`/`WebsiteCandidateRescoringService` redan gör).
   * - DEEP_REVIEW: en begränsad, upp-till-3-sidors omgranskning
   *   (`WebsiteDeepRescoreService`) som kan hitta evidens en enda sida missar.
   */
  async deepRescoreCandidate(
    candidateId: string,
  ): Promise<WebsiteDeepRescoreReport> {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
      include: { brf: true },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }

    const [singlePage, deep] = await Promise.all([
      this.rescoringService.reEvaluateCandidate(candidateId),
      this.deepRescoreService.deepRescore(candidate.url, {
        name: candidate.brf.name,
        organisationNumber: candidate.brf.organisationNumber,
        correspondenceStreet: candidate.brf.correspondenceStreet,
        municipality: candidate.brf.municipality,
      }),
    ]);

    return {
      candidateId,
      brfId: candidate.brf.id,
      brfName: candidate.brf.name,
      candidateUrl: candidate.url,
      originalConfidence: candidate.identityConfidence,
      currentSinglePage: {
        confidence: singlePage.identityConfidence,
        evidenceTypes: singlePage.evidenceTypes.map((t) => t.toString()),
        recommendation: singlePage.recommendation,
      },
      deepReview: deep,
    };
  }

  /**
   * DEL 5/6/7/9/16/17: den enda skrivvägen till `Brf.website` från en
   * granskad kandidat. Transaktionell, idempotent (ett andra anrop mot en
   * redan applicerad kandidat är ett no-op, kastar aldrig) och skyddad mot
   * en samtidig, konkurrerande apply via en atomisk `updateMany`-claim
   * (`WHERE appliedAt IS NULL` - samma "atomisk claim"-idiom som redan
   * används av andra körnings-/cache-modeller i denna kodbas, t.ex.
   * SearchExecutionCacheService).
   */
  async applyCandidate(
    candidateId: string,
    options: { userId?: string; replace?: boolean },
  ): Promise<ApplyOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.externalSourceCandidate.findUnique({
        where: { id: candidateId },
        include: { brf: true },
      });
      if (!candidate) {
        throw new NotFoundException(
          `Kandidat med id ${candidateId} hittades inte.`,
        );
      }
      if (candidate.kind !== ExternalSourceKind.BRF_WEBSITE) {
        throw new BadRequestException(
          'Endast BRF_WEBSITE-kandidater kan appliceras som Brf.website.',
        );
      }

      // DEL 16: idempotent - redan applicerad, inget nytt fel, ingen ny skrivning.
      if (candidate.appliedAt !== null) {
        return { outcome: 'ALREADY_APPLIED', website: candidate.url };
      }

      // DEL 4: directory är en ABSOLUT apply-blockerare, oavsett historisk
      // status/confidence (en kandidat kan ha blivit APPROVED/VERY_HIGH
      // INNAN denna domän lades till denylistan - se BRF-068 DEL 4).
      const hostname = hostnameOf(candidate.url);
      if (!hostname || isKnownDirectoryHost(hostname)) {
        throw new BadRequestException(
          `${hostname || candidate.url} är en känd katalog-/aggregator-/mäklardomän (eller en ogiltig URL) - kan aldrig skrivas till Brf.website.`,
        );
      }

      // DEL 5 punkt 4: en avvisad kandidat kan inte appliceras.
      if (candidate.status === ExternalSourceCandidateStatus.REJECTED) {
        throw new ConflictException(
          'Kandidaten är avvisad och kan inte appliceras - avvisa/granska på nytt om ny evidens tillkommit.',
        );
      }

      // DEL 6: CONFLICT blockerar alltid apply, oavsett mänskligt beslut.
      if (candidate.identityConfidence === IdentityConfidence.CONFLICT) {
        throw new BadRequestException(
          'Ett annat organisationsnummer hittades på sidan (CONFLICT) - apply blockerad.',
        );
      }

      // DEL 7: en redan satt Brf.website skrivs ALDRIG över tyst - kräver
      // ett explicit `replace: true` från reviewern.
      if (
        candidate.brf.website &&
        candidate.brf.website !== candidate.url &&
        !options.replace
      ) {
        throw new ConflictException(
          'Brf.website är redan satt till ett annat värde - skicka replace:true för att explicit ersätta den.',
        );
      }

      // DEL 17: atomisk claim - garanterar att endast EN av två samtidiga
      // apply-försök mot SAMMA kandidat vinner. Postgres UPDATE tar en
      // radlåsning; en andra, samtidig transaktion väntar tills den första
      // committat och omvärderar sedan WHERE-villkoret mot det nya,
      // committade värdet (appliedAt är då inte längre null) - `count`
      // blir 0 för förloraren, ingen dubbelskrivning kan ske.
      const claim = await tx.externalSourceCandidate.updateMany({
        where: { id: candidateId, appliedAt: null },
        data: {
          status: ExternalSourceCandidateStatus.APPROVED,
          appliedAt: new Date(),
          appliedById: options.userId,
          reviewedAt: candidate.reviewedAt ?? new Date(),
          reviewedById: candidate.reviewedById ?? options.userId,
        },
      });
      if (claim.count === 0) {
        // En annan, samtidig apply hann före - idempotent, inte ett fel.
        const fresh = await tx.externalSourceCandidate.findUniqueOrThrow({
          where: { id: candidateId },
        });
        return { outcome: 'ALREADY_APPLIED', website: fresh.url };
      }

      // DEL 5 punkt 7/9: atomisk skrivning av själva webbplatsfältet, i
      // SAMMA transaktion som candidate-claimen ovan - antingen sätts BÅDA
      // eller INGEN (se DEL 17:s explicita krav mot "candidate applied men
      // website ej satt").
      await tx.brf.update({
        where: { id: candidate.brfId },
        data: { website: candidate.url },
      });

      return { outcome: 'APPLIED', website: candidate.url };
    });
  }

  /** DEL 14: avvisar kandidaten - raderar ALDRIG raden, bevarar evidence. */
  async rejectCandidate(
    candidateId: string,
    options: { userId?: string; reason?: string },
  ) {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }
    const reasonNote = options.reason
      ? `Avvisad (website-review): ${options.reason}`
      : 'Avvisad (website-review) utan angiven anledning.';
    return this.prisma.externalSourceCandidate.update({
      where: { id: candidateId },
      data: {
        status: ExternalSourceCandidateStatus.REJECTED,
        reviewedAt: new Date(),
        reviewedById: options.userId,
        notes: candidate.notes
          ? `${candidate.notes} | ${reasonNote}`
          : reasonNote,
      },
    });
  }

  /**
   * DEL 15: användaren väljer uttryckligen att BEHÅLLA den nuvarande
   * `Brf.website` - kandidaten raderas ALDRIG, men markeras avvisad (med en
   * tydlig, egen anledningstext) så den inte ligger kvar som obehandlad
   * PENDING för alltid.
   */
  async keepCurrent(candidateId: string, options: { userId?: string }) {
    return this.rejectCandidate(candidateId, {
      userId: options.userId,
      reason:
        'användaren valde att behålla den nuvarande webbplatsen (KEEP CURRENT).',
    });
  }

  // -------------------------------------------------------------------
  // BRF-072A DEL 7-9/13-14: reconciliation av historiska SAME_AS_CURRENT/
  // DIRECTORY-kandidater. Read-only preflight FÖRST, en separat,
  // explicit apply-metod. Rör ALDRIG Brf.website, candidate.url,
  // identityConfidence, discoveryMethod, discoveredAt eller
  // SourceReference/evidence - endast status/notes (aldrig reviewedAt/
  // reviewedById heller, eftersom ingen människa faktiskt granskat raden -
  // se DEL 9:s förbud mot att fabricera historik).
  // -------------------------------------------------------------------

  private async loadReconciliationCandidates() {
    return this.prisma.externalSourceCandidate.findMany({
      where: { kind: ExternalSourceKind.BRF_WEBSITE, appliedAt: null },
      include: {
        // BRF-072B DEL 7/8: organisationNumber krävs som dubbelnyckel av
        // `isVerifiedHostedWebsite()` - additivt, rör ingen befintlig användning.
        brf: {
          select: {
            id: true,
            name: true,
            website: true,
            organisationNumber: true,
          },
        },
      },
      orderBy: { discoveredAt: 'asc' },
    });
  }

  /** DEL 7: global, read-only inventering - INGEN write. */
  async previewSameAsCurrentReconciliation(): Promise<ReconciliationPreflightReport> {
    const rows = await this.loadReconciliationCandidates();
    const eligible = rows.filter(
      (c) =>
        classifyCandidate(
          { status: c.status, url: c.url, appliedAt: c.appliedAt },
          { website: c.brf.website },
        ) === 'SAME_AS_CURRENT',
    );
    return buildPreflightReport(eligible);
  }

  /** DEL 13: motsvarande, read-only inventering för DIRECTORY. */
  async previewDirectoryReconciliation(): Promise<ReconciliationPreflightReport> {
    const rows = await this.loadReconciliationCandidates();
    const eligible = rows.filter(
      (c) =>
        classifyCandidate(
          { status: c.status, url: c.url, appliedAt: c.appliedAt },
          { website: c.brf.website },
        ) === 'DIRECTORY',
    );
    return buildPreflightReport(eligible);
  }

  /**
   * DEL 9: reconcilerar ENDAST kandidater som VID SKRIVTILLFÄLLET
   * omklassificeras exakt som SAME_AS_CURRENT igen (omvärderas per rad i en
   * egen transaktion - samma "omvärdera mot aktuellt tillstånd i själva
   * skrivtransaktionen"-princip som redan etableras i denna fil, se
   * `applyCandidate()`). En atomisk `updateMany({appliedAt: null, status:
   * {not: REJECTED}})`-claim skyddar mot en samtidig, konkurrerande
   * ändring av samma rad.
   */
  async reconcileSameAsCurrent(): Promise<ReconciliationApplyResult> {
    const preflight = await this.previewSameAsCurrentReconciliation();
    const reconciledIds: string[] = [];
    const skipped: string[] = [];
    for (const item of preflight.items) {
      const applied = await this.prisma.$transaction(async (tx) => {
        const fresh = await tx.externalSourceCandidate.findUnique({
          where: { id: item.candidateId },
          include: { brf: { select: { website: true } } },
        });
        if (!fresh) return false;
        const classification = classifyCandidate(
          { status: fresh.status, url: fresh.url, appliedAt: fresh.appliedAt },
          { website: fresh.brf.website },
        );
        if (classification !== 'SAME_AS_CURRENT') return false;
        const claim = await tx.externalSourceCandidate.updateMany({
          where: { id: item.candidateId, appliedAt: null },
          data: {
            status: ExternalSourceCandidateStatus.SAME_AS_CURRENT,
            notes: fresh.notes
              ? `${fresh.notes} | Automatiskt reconcilerad (website-review, BRF-072A): kandidatens URL motsvarar redan Brf.website.`
              : 'Automatiskt reconcilerad (website-review, BRF-072A): kandidatens URL motsvarar redan Brf.website.',
          },
        });
        return claim.count === 1;
      });
      if (applied) reconciledIds.push(item.candidateId);
      else skipped.push(item.candidateId);
    }
    return {
      reconciled: reconciledIds.length,
      reconciledIds,
      skipped: skipped.length,
    };
  }

  /** DEL 14: motsvarande reconciliation för DIRECTORY - reuse befintlig `rejectCandidate()`-väg, alltid samma anledningstext (DIRECTORY_REJECT_REASON). */
  async reconcileDirectory(): Promise<ReconciliationApplyResult> {
    const preflight = await this.previewDirectoryReconciliation();
    const reconciledIds: string[] = [];
    const skipped: string[] = [];
    for (const item of preflight.items) {
      const applied = await this.prisma.$transaction(async (tx) => {
        const fresh = await tx.externalSourceCandidate.findUnique({
          where: { id: item.candidateId },
          include: { brf: { select: { website: true } } },
        });
        if (!fresh) return false;
        const classification = classifyCandidate(
          { status: fresh.status, url: fresh.url, appliedAt: fresh.appliedAt },
          { website: fresh.brf.website },
        );
        if (classification !== 'DIRECTORY') return false;
        const claim = await tx.externalSourceCandidate.updateMany({
          where: {
            id: item.candidateId,
            appliedAt: null,
            status: { not: ExternalSourceCandidateStatus.REJECTED },
          },
          data: {
            status: ExternalSourceCandidateStatus.REJECTED,
            notes: fresh.notes
              ? `${fresh.notes} | ${DIRECTORY_REJECT_REASON}`
              : DIRECTORY_REJECT_REASON,
          },
        });
        return claim.count === 1;
      });
      if (applied) reconciledIds.push(item.candidateId);
      else skipped.push(item.candidateId);
    }
    return {
      reconciled: reconciledIds.length,
      reconciledIds,
      skipped: skipped.length,
    };
  }

  // -------------------------------------------------------------------
  // BRF-072B DEL 3/6-9: "OFFICIAL_HOSTED_WEBSITE" - en smal, manuellt
  // verifierad delmängd av LEGACY_CONFLICT (se `verified-hosted-websites.ts`
  // för fullständig motivering). Rör ALDRIG `isKnownDirectoryHost()` eller
  // `classifyCandidate()` - en overifierad kandidat på samma domän
  // klassificeras fortsatt LEGACY_CONFLICT som förut. Samma TOCTOU-säkra,
  // append-only-notes-mönster som `reconcileSameAsCurrent()`.
  // -------------------------------------------------------------------

  /** DEL 8: global, read-only inventering - INGEN write. */
  async previewVerifiedHostedWebsiteReconciliation(): Promise<ReconciliationPreflightReport> {
    const rows = await this.loadReconciliationCandidates();
    const eligible = rows.filter(
      (c) =>
        classifyCandidate(
          { status: c.status, url: c.url, appliedAt: c.appliedAt },
          { website: c.brf.website },
        ) === 'LEGACY_CONFLICT' &&
        isVerifiedHostedWebsite(c.url, c.brf.organisationNumber),
    );
    return buildPreflightReport(eligible);
  }

  /**
   * DEL 8: reconcilerar ENDAST kandidater som VID SKRIVTILLFÄLLET
   * omklassificeras exakt som LEGACY_CONFLICT igen OCH fortsatt matchar den
   * manuellt verifierade listan (host+path+organisationsnummer). Sätter
   * SAMMA status som `reconcileSameAsCurrent()` (SAME_AS_CURRENT) - inget
   * nytt statusvärde, ingen `Brf.website`-skrivning, ingen fabricerad
   * `appliedAt`/`appliedById`.
   */
  async reconcileVerifiedHostedWebsites(): Promise<ReconciliationApplyResult> {
    const preflight = await this.previewVerifiedHostedWebsiteReconciliation();
    const reconciledIds: string[] = [];
    const skipped: string[] = [];
    for (const item of preflight.items) {
      const applied = await this.prisma.$transaction(async (tx) => {
        const fresh = await tx.externalSourceCandidate.findUnique({
          where: { id: item.candidateId },
          include: {
            brf: { select: { website: true, organisationNumber: true } },
          },
        });
        if (!fresh) return false;
        const classification = classifyCandidate(
          { status: fresh.status, url: fresh.url, appliedAt: fresh.appliedAt },
          { website: fresh.brf.website },
        );
        if (classification !== 'LEGACY_CONFLICT') return false;
        if (!isVerifiedHostedWebsite(fresh.url, fresh.brf.organisationNumber))
          return false;
        const reason =
          'Automatiskt reconcilerad (website-review, BRF-072B): manuellt verifierad som en dedikerad, förenings-specifik sida på en delad HSB-plattform (OFFICIAL_HOSTED_WEBSITE) - se verified-hosted-websites.ts.';
        const claim = await tx.externalSourceCandidate.updateMany({
          where: { id: item.candidateId, appliedAt: null },
          data: {
            status: ExternalSourceCandidateStatus.SAME_AS_CURRENT,
            notes: fresh.notes ? `${fresh.notes} | ${reason}` : reason,
          },
        });
        return claim.count === 1;
      });
      if (applied) reconciledIds.push(item.candidateId);
      else skipped.push(item.candidateId);
    }
    return {
      reconciled: reconciledIds.length,
      reconciledIds,
      skipped: skipped.length,
    };
  }
}

export interface ReconciliationPreflightItem {
  candidateId: string;
  brfId: string;
  brfName: string;
  candidateUrl: string;
  domain: string;
  status: ExternalSourceCandidateStatus;
  discoveryMethod: DiscoveryMethod;
  identityConfidence: IdentityConfidence;
}

export interface ReconciliationPreflightReport {
  total: number;
  byStatus: Record<string, number>;
  byDiscoveryMethod: Record<string, number>;
  byConfidence: Record<string, number>;
  byDomain: Record<string, number>;
  items: ReconciliationPreflightItem[];
}

export interface ReconciliationApplyResult {
  reconciled: number;
  reconciledIds: string[];
  skipped: number;
}

function tally(
  items: ReconciliationPreflightItem[],
  key: keyof ReconciliationPreflightItem,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const value = String(item[key]);
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

function buildPreflightReport(
  rows: Array<{
    id: string;
    brfId: string;
    brf: { id: string; name: string };
    url: string;
    domain: string;
    status: ExternalSourceCandidateStatus;
    discoveryMethod: DiscoveryMethod;
    identityConfidence: IdentityConfidence;
  }>,
): ReconciliationPreflightReport {
  const items: ReconciliationPreflightItem[] = rows.map((c) => ({
    candidateId: c.id,
    brfId: c.brfId,
    brfName: c.brf.name,
    candidateUrl: c.url,
    domain: c.domain,
    status: c.status,
    discoveryMethod: c.discoveryMethod,
    identityConfidence: c.identityConfidence,
  }));
  return {
    total: items.length,
    byStatus: tally(items, 'status'),
    byDiscoveryMethod: tally(items, 'discoveryMethod'),
    byConfidence: tally(items, 'identityConfidence'),
    byDomain: tally(items, 'domain'),
    items,
  };
}
