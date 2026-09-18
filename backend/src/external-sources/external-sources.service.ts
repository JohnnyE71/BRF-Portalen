import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  SafeFetchError,
  SafeHttpClient,
} from '../document-discovery/safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../document-discovery/safe-fetch/url-guard';
import { fetchRobotsRules } from '../document-discovery/providers/robots-txt';
import { IdentityEvidenceItem } from '../document-discovery/providers/identity';
import {
  buildExternalSourcePageEvidence,
  computeExternalSourceIdentityConfidence,
} from './external-source-identity';
import { extractGenericFields } from './generic-field-extractor';
import { parsePageContent } from './page-content-parser';
import { createWebCrawlSource } from './provenance/external-source-source';
import { findConnectorForUrl } from './connectors/connector-registry';
import {
  DIRECTORY_REJECT_REASON,
  isKnownDirectoryHost,
} from '../search-discovery/result-classification';
import { isSameWebsite } from '../search-discovery/website-url-identity';
import {
  DiscoveryMethod,
  ExternalSourceCandidateStatus,
  ExternalSourceKind,
  IdentityConfidence,
  Prisma,
} from '../../generated/prisma/client';
import { ListExternalSourceCandidatesDto } from './dto/list-external-source-candidates.dto';

const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;

const CANDIDATE_INCLUDE = {
  evidence: { orderBy: { createdAt: 'asc' } },
  findings: {
    orderBy: { createdAt: 'desc' },
    include: { sourceReference: { include: { source: true } } },
  },
} satisfies Prisma.ExternalSourceCandidateInclude;

type CandidateWithDetails = Prisma.ExternalSourceCandidateGetPayload<{
  include: typeof CANDIDATE_INCLUDE;
}>;

function toCandidateResponse(candidate: CandidateWithDetails) {
  return {
    id: candidate.id,
    brfId: candidate.brfId,
    url: candidate.url,
    domain: candidate.domain,
    kind: candidate.kind,
    title: candidate.title,
    notes: candidate.notes,
    discoveredAt: candidate.discoveredAt,
    discoveryMethod: candidate.discoveryMethod,
    status: candidate.status,
    identityConfidence: candidate.identityConfidence,
    evidence: candidate.evidence.map((e) => ({
      type: e.type,
      detail: e.detail,
    })),
    reviewedAt: candidate.reviewedAt,
    reviewedById: candidate.reviewedById,
    lastCrawledAt: candidate.lastCrawledAt,
    crawlError: candidate.crawlError,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    findings: candidate.findings.map((f) => ({
      id: f.id,
      fieldName: f.fieldName,
      rawValue: f.rawValue,
      dataQuality: f.dataQuality,
      verificationStatus: f.verificationStatus,
      createdAt: f.createdAt,
      sourceUrl: f.sourceReference.source.url,
    })),
  };
}

export type ExternalSourceCandidateResponse = ReturnType<
  typeof toCandidateResponse
>;

// BRF-018: samma kandidatform som CANDIDATE_INCLUDE ovan, men utan
// `findings` (kan vara flera per kandidat och behövs inte i en rad i den
// centrala kön - hämtas via GET /external-source-candidates/:id, samma
// befintliga endpoint som redan används för förhandsgranskningen) och MED
// den BRF den tillhör, eftersom listan spänner över alla BRF:er.
const GLOBAL_CANDIDATE_INCLUDE = {
  evidence: { orderBy: { createdAt: 'asc' } },
  brf: {
    select: {
      id: true,
      name: true,
      organisationNumber: true,
      municipality: true,
    },
  },
} satisfies Prisma.ExternalSourceCandidateInclude;

type GlobalCandidateWithDetails = Prisma.ExternalSourceCandidateGetPayload<{
  include: typeof GLOBAL_CANDIDATE_INCLUDE;
}>;

function toGlobalCandidateResponse(candidate: GlobalCandidateWithDetails) {
  return {
    id: candidate.id,
    brf: candidate.brf,
    url: candidate.url,
    domain: candidate.domain,
    kind: candidate.kind,
    title: candidate.title,
    discoveredAt: candidate.discoveredAt,
    discoveryMethod: candidate.discoveryMethod,
    status: candidate.status,
    identityConfidence: candidate.identityConfidence,
    evidence: candidate.evidence.map((e) => ({
      type: e.type,
      detail: e.detail,
    })),
    reviewedAt: candidate.reviewedAt,
    reviewedById: candidate.reviewedById,
    lastCrawledAt: candidate.lastCrawledAt,
    crawlError: candidate.crawlError,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}

export type ExternalSourceCandidateGlobalResponse = ReturnType<
  typeof toGlobalCandidateResponse
>;

const ALL_CANDIDATE_STATUSES: ExternalSourceCandidateStatus[] = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CRAWLED',
  'CRAWL_FAILED',
];

interface BrfForExternalSources {
  id: string;
  name: string;
  organisationNumber: string | null;
  website: string | null;
  municipality: string | null;
  correspondenceStreet: string | null;
}

const BRF_SELECT = {
  id: true,
  name: true,
  organisationNumber: true,
  website: true,
  municipality: true,
  correspondenceStreet: true,
} satisfies Prisma.BrfSelect;

interface IdentityCheckResult {
  title: string | null;
  evidence: IdentityEvidenceItem[];
  identityConfidence: IdentityConfidence;
}

interface CrawlResult {
  status: 'CRAWLED' | 'CRAWL_FAILED';
  error?: string;
}

function hostnamesMatch(a: string, b: string): boolean {
  try {
    return (
      new URL(a).hostname.toLowerCase() === new URL(b).hostname.toLowerCase()
    );
  } catch {
    return false;
  }
}

/**
 * Orkestrerar upptäckt + crawl av externa källor (BRF:ens egen webbplats,
 * förvaltar-/mäklarsidor) för en BRF. Samma grundprincip som Bolagsverket-
 * integrationen: allt landar som kandidat/fynd, ALDRIG en direkt skrivning
 * till Brf. Speglar document-discovery.service.ts strukturellt, men för
 * allmänna sidor istället för PDF-länkar.
 *
 * Ingen sökmotorintegration byggs här (CLAUDE.md §2) - automatisk upptäckt
 * är begränsad till BRF:ens redan kända, manuellt registrerade webbplats
 * (samma förtroendemodell som BrfWebsiteProvider). Förvaltar-/mäklarsidor
 * läggs till manuellt (addManualCandidate) och identitetskontrolleras på
 * exakt samma sätt.
 */
@Injectable()
export class ExternalSourcesService {
  private readonly logger = new Logger(ExternalSourcesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly safeHttp: SafeHttpClient,
  ) {}

  async runDiscovery(brfId: string) {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: BRF_SELECT,
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const run = await this.prisma.externalSourceDiscoveryRun.create({
      data: { brfId, status: 'RUNNING' },
    });

    let candidatesFound = 0;
    try {
      if (brf.website) {
        try {
          await this.upsertCandidateWithIdentityCheck(
            brf,
            brf.website,
            ExternalSourceKind.BRF_WEBSITE,
            DiscoveryMethod.BRF_WEBSITE,
          );
          candidatesFound += 1;
        } catch (err) {
          // En kandidats identitetskontroll ska inte stoppa hela körningen.
          this.logger.warn(
            `Kunde inte kontrollera BRF:ens webbplats (${brf.website}) för BRF ${brfId}: ${(err as Error).message}`,
          );
        }
      }

      return await this.prisma.externalSourceDiscoveryRun.update({
        where: { id: run.id },
        data: { status: 'COMPLETED', completedAt: new Date(), candidatesFound },
      });
    } catch (err) {
      await this.prisma.externalSourceDiscoveryRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          candidatesFound,
          errorMessage: (err as Error).message,
        },
      });
      throw err;
    }
  }

  async getLatestRunForBrf(brfId: string) {
    return this.prisma.externalSourceDiscoveryRun.findFirst({
      where: { brfId },
      orderBy: { startedAt: 'desc' },
    });
  }

  async addManualCandidate(
    brfId: string,
    input: {
      url: string;
      kind: ExternalSourceKind;
      title?: string;
      /**
       * BRF-024D: SearchDiscoveryService återanvänder denna metod för
       * sökbaserad kandidatgenerering istället för en parallell
       * skrivväg - `discoveryMethod: SEARCH` och `notes` (frågeprovenance)
       * är de enda extra parametrarna som krävs. Default MANUAL/undefined
       * bevarar exakt tidigare beteende för alla befintliga anropare.
       */
      discoveryMethod?: DiscoveryMethod;
      notes?: string;
    },
  ): Promise<ExternalSourceCandidateResponse> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: BRF_SELECT,
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const candidate = await this.upsertCandidateWithIdentityCheck(
      brf,
      input.url,
      input.kind,
      input.discoveryMethod ?? DiscoveryMethod.MANUAL,
      input.title,
      input.notes,
    );
    return this.findOne(candidate.id);
  }

  async listCandidatesForBrf(
    brfId: string,
  ): Promise<ExternalSourceCandidateResponse[]> {
    const candidates = await this.prisma.externalSourceCandidate.findMany({
      where: { brfId },
      include: CANDIDATE_INCLUDE,
      orderBy: [{ identityConfidence: 'asc' }, { discoveredAt: 'desc' }],
    });
    return candidates.map(toCandidateResponse);
  }

  /**
   * BRF-018: central, sidoöverskridande, databas-paginerad/filtrerad/sorterad
   * lista - motsvarar DocumentDiscoveryService.listCandidates(). Utan
   * uttryckligt `sortBy` används den förvalda arbetsordningen "väntande
   * först, därefter äldst upptäckt först": `status: 'asc'` fungerar för
   * detta eftersom Postgres nativa enum-ordning följer deklarationsordningen
   * i schema.prisma (PENDING är deklarerad först), samma princip som redan
   * används för identityConfidence-sortering i document-discovery.
   */
  async listCandidatesGlobal(query: ListExternalSourceCandidatesDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const sortOrder = query.sortOrder ?? 'asc';

    const where: Prisma.ExternalSourceCandidateWhereInput = {
      AND: [
        query.status ? { status: query.status } : {},
        query.identityConfidence
          ? { identityConfidence: query.identityConfidence }
          : {},
        query.discoveryMethod ? { discoveryMethod: query.discoveryMethod } : {},
        query.domain ? { domain: query.domain } : {},
        query.brfId ? { brfId: query.brfId } : {},
        query.brfSearch
          ? {
              brf: {
                OR: [
                  { name: { contains: query.brfSearch, mode: 'insensitive' } },
                  { organisationNumber: { contains: query.brfSearch } },
                ],
              },
            }
          : {},
      ],
    };

    const orderBy: Prisma.ExternalSourceCandidateOrderByWithRelationInput[] =
      query.sortBy
        ? [
            query.sortBy === 'brf'
              ? { brf: { name: sortOrder } }
              : { [query.sortBy]: sortOrder },
          ]
        : [{ status: 'asc' }, { discoveredAt: 'asc' }];

    const [items, total] = await Promise.all([
      this.prisma.externalSourceCandidate.findMany({
        where,
        include: GLOBAL_CANDIDATE_INCLUDE,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.externalSourceCandidate.count({ where }),
    ]);

    return {
      items: items.map(toGlobalCandidateResponse),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /** Statusräknare + filterunderlag (domäner/discovery-metoder) för granskningssidans sammanfattning och filterrad. */
  async getCandidatesSummary() {
    const [byStatus, domainRows, methodRows] = await Promise.all([
      this.prisma.externalSourceCandidate.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.externalSourceCandidate.findMany({
        distinct: ['domain'],
        select: { domain: true },
        orderBy: { domain: 'asc' },
      }),
      this.prisma.externalSourceCandidate.findMany({
        distinct: ['discoveryMethod'],
        select: { discoveryMethod: true },
      }),
    ]);

    const byStatusMap = Object.fromEntries(
      ALL_CANDIDATE_STATUSES.map((s) => [
        s,
        byStatus.find((r) => r.status === s)?._count._all ?? 0,
      ]),
    ) as Record<ExternalSourceCandidateStatus, number>;

    return {
      total: byStatus.reduce((sum, r) => sum + r._count._all, 0),
      byStatus: byStatusMap,
      domains: domainRows.map((r) => r.domain),
      discoveryMethods: methodRows.map((r) => r.discoveryMethod),
    };
  }

  async findOne(candidateId: string): Promise<ExternalSourceCandidateResponse> {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
      include: CANDIDATE_INCLUDE,
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }
    return toCandidateResponse(candidate);
  }

  async reject(
    candidateId: string,
    reviewerUserId?: string,
    reason?: string,
  ): Promise<ExternalSourceCandidateResponse> {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }

    await this.prisma.$transaction([
      this.prisma.externalSourceFinding.deleteMany({ where: { candidateId } }),
      this.prisma.externalSourceCandidate.update({
        where: { id: candidateId },
        data: {
          status: 'REJECTED',
          reviewedAt: new Date(),
          reviewedById: reviewerUserId,
          crawlError: reason ?? candidate.crawlError,
        },
      }),
    ]);
    return this.findOne(candidateId);
  }

  /** Godkänn + hämta/extrahera i ETT steg (matchar "Godkänn och hämta" i UI:t). */
  async approveAndCrawl(
    candidateId: string,
    reviewerUserId?: string,
  ): Promise<ExternalSourceCandidateResponse> {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }
    if (candidate.status === 'REJECTED') {
      throw new ConflictException(
        'Kandidaten är redan avvisad och kan inte godkännas.',
      );
    }

    await this.prisma.externalSourceCandidate.update({
      where: { id: candidateId },
      data: {
        status: 'APPROVED',
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
      },
    });
    await this.crawlOne(candidate);
    return this.findOne(candidateId);
  }

  /** Kör om hämtning/extraktion för en redan godkänd (eller tidigare crawlad) källa. */
  async recrawl(candidateId: string): Promise<ExternalSourceCandidateResponse> {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }
    if (candidate.status === 'PENDING' || candidate.status === 'REJECTED') {
      throw new BadRequestException(
        'Kandidaten måste vara godkänd innan den kan hämtas på nytt.',
      );
    }

    await this.crawlOne(candidate);
    return this.findOne(candidateId);
  }

  // -------------------------------------------------------------------
  // Interna hjälpmetoder
  // -------------------------------------------------------------------

  private async fetchAndCheckIdentity(
    brf: BrfForExternalSources,
    url: string,
    kind: ExternalSourceKind,
  ): Promise<IdentityCheckResult> {
    try {
      const parsed = parseAllowedUrl(url);
      const robots = await fetchRobotsRules(
        this.safeHttp,
        new URL(parsed.origin),
      );
      if (!robots.isAllowed(parsed.pathname)) {
        return {
          title: null,
          evidence: [],
          identityConfidence: IdentityConfidence.LOW,
        };
      }

      const res = await this.safeHttp.fetch(url, {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      const html = res.body.toString('utf-8');

      // BRF-015 DEL B: en dedikerad connector (om en matchar domänen) ersätter
      // HELT den generiska identitetstolkningen för denna URL - den generiska
      // vägen nedan är fallback för alla andra domäner.
      const connector = findConnectorForUrl(res.finalUrl);
      if (connector) {
        return connector.identify(html, res.finalUrl, brf);
      }

      const { title, pageText } = parsePageContent(html, res.finalUrl);

      const isOwnBrfDomain =
        kind === ExternalSourceKind.BRF_WEBSITE &&
        !!brf.website &&
        hostnamesMatch(url, brf.website);

      const evidence = buildExternalSourcePageEvidence({
        brfName: brf.name,
        organisationNumber: brf.organisationNumber,
        correspondenceStreet: brf.correspondenceStreet,
        municipality: brf.municipality,
        pageText,
        isOwnBrfDomain,
      });
      const identityConfidence =
        computeExternalSourceIdentityConfidence(evidence);
      return { title, evidence, identityConfidence };
    } catch (err) {
      this.logger.warn(
        `Kunde inte hämta ${url} för identitetskontroll: ${(err as Error).message}`,
      );
      return {
        title: null,
        evidence: [],
        identityConfidence: IdentityConfidence.LOW,
      };
    }
  }

  private async upsertCandidateWithIdentityCheck(
    brf: BrfForExternalSources,
    url: string,
    kind: ExternalSourceKind,
    discoveryMethod: DiscoveryMethod,
    title?: string,
    notes?: string,
  ) {
    let domain: string;
    try {
      domain = new URL(url).hostname;
    } catch {
      throw new BadRequestException(`"${url}" är inte en giltig URL.`);
    }

    const check = await this.fetchAndCheckIdentity(brf, url, kind);
    const resolvedTitle = title ?? check.title;

    // BRF-072A DEL 15: en NY BRF_WEBSITE-kandidat ska ALDRIG landa som ett
    // vanligt "väntar på granskning"-ärende när den redan strukturellt inte
    // kan/behöver ett mänskligt beslut - annars återskapas exakt det
    // problem denna sprint städar bort (DEL 3/10) vid nästa körning. Gäller
    // UTESLUTANDE `create`-grenen (en redan existerande, kanske redan
    // mänskligt hanterad rad rörs ALDRIG om här - se kommentaren nedan om
    // att status normalt ägs av granskning/crawl).
    let initialStatus: ExternalSourceCandidateStatus | undefined;
    let initialNotes = notes;
    if (kind === ExternalSourceKind.BRF_WEBSITE) {
      let hostname: string | null = null;
      try {
        hostname = new URL(url).hostname.toLowerCase();
      } catch {
        hostname = null;
      }
      const directory = !!hostname && isKnownDirectoryHost(hostname);
      const sameAsCurrent = !directory && isSameWebsite(url, brf.website);
      if (directory) {
        initialStatus = ExternalSourceCandidateStatus.REJECTED;
        initialNotes = notes
          ? `${notes} | ${DIRECTORY_REJECT_REASON}`
          : DIRECTORY_REJECT_REASON;
      } else if (sameAsCurrent) {
        initialStatus = ExternalSourceCandidateStatus.SAME_AS_CURRENT;
        const reason =
          'Automatiskt klassificerad (website-review, BRF-072A): kandidatens URL motsvarar redan Brf.website.';
        initialNotes = notes ? `${notes} | ${reason}` : reason;
      }
    }

    // Idempotent per (brfId, url) - samma mönster som DocumentCandidate:
    // discovery-ägda fält (title/domain/identityConfidence/notes) uppdateras
    // varje körning, men status/reviewedAt/reviewedById/lastCrawledAt/
    // crawlError ägs annars uteslutande av granskning/crawl och rörs ALDRIG
    // här - `initialStatus` ovan är det EXPLICITA, avsiktliga undantaget,
    // och gäller ENDAST vid en genuint NY rad (`create`), aldrig `update`.
    const candidate = await this.prisma.externalSourceCandidate.upsert({
      where: { brfId_url: { brfId: brf.id, url } },
      create: {
        brfId: brf.id,
        url,
        domain,
        kind,
        title: resolvedTitle,
        discoveryMethod,
        notes: initialNotes,
        identityConfidence: check.identityConfidence,
        ...(initialStatus ? { status: initialStatus } : {}),
      },
      update: {
        discoveredAt: new Date(),
        domain,
        title: resolvedTitle ?? null,
        ...(notes !== undefined ? { notes } : {}),
        identityConfidence: check.identityConfidence,
      },
    });

    await this.prisma.externalSourceCandidateEvidence.deleteMany({
      where: { candidateId: candidate.id },
    });
    if (check.evidence.length > 0) {
      await this.prisma.externalSourceCandidateEvidence.createMany({
        data: check.evidence.map((e) => ({
          candidateId: candidate.id,
          type: e.type,
          detail: e.detail,
        })),
      });
    }

    return candidate;
  }

  private async crawlOne(candidate: {
    id: string;
    brfId: string;
    url: string;
    kind: ExternalSourceKind;
  }): Promise<CrawlResult> {
    try {
      const parsed = parseAllowedUrl(candidate.url);
      const robots = await fetchRobotsRules(
        this.safeHttp,
        new URL(parsed.origin),
      );
      if (!robots.isAllowed(parsed.pathname)) {
        throw new Error('robots.txt förbjuder hämtning av denna sida.');
      }

      const res = await this.safeHttp.fetch(candidate.url, {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      const html = res.body.toString('utf-8');
      const parsedContent = parsePageContent(html, res.finalUrl);
      const title = parsedContent.title || candidate.url;

      // BRF-015 DEL B: en matchande connector ersätter den generiska
      // extraktionen helt för denna URL - samma fallback-princip som i
      // fetchAndCheckIdentity ovan.
      const connector = findConnectorForUrl(res.finalUrl);
      const fields = connector
        ? connector.extractFields(html, res.finalUrl).fields
        : extractGenericFields(parsedContent);
      const reliability =
        candidate.kind === ExternalSourceKind.BRF_WEBSITE ? 'HIGH' : 'MEDIUM';

      await this.prisma.$transaction(async (tx) => {
        const { sourceReferenceId } = await createWebCrawlSource(tx, {
          url: candidate.url,
          fetchedAt: new Date(),
          excerpt: title,
          reliability,
        });

        // Ett fynd är "vad källan säger JUST NU" - en omcrawl ersätter
        // föregående fynd för samma kandidat istället för att stapla
        // dubbletter (sprintkrav: "samma källa crawlad igen uppdateras...
        // utan dubblettproblem"). Full spårbarhet till varje enskild
        // hämtning bevaras ändå via Source/SourceReference (aldrig raderad).
        await tx.externalSourceFinding.deleteMany({
          where: { candidateId: candidate.id },
        });
        if (fields.length > 0) {
          await tx.externalSourceFinding.createMany({
            data: fields.map((f) => ({
              brfId: candidate.brfId,
              candidateId: candidate.id,
              fieldName: f.fieldName,
              rawValue: f.rawValue,
              dataQuality: 'INFERRED',
              sourceReferenceId,
              verificationStatus: 'UNVERIFIED',
            })),
          });
        }

        await tx.externalSourceCandidate.update({
          where: { id: candidate.id },
          data: {
            status: 'CRAWLED',
            lastCrawledAt: new Date(),
            crawlError: null,
          },
        });
      });

      return { status: 'CRAWLED' };
    } catch (err) {
      const message =
        err instanceof SafeFetchError
          ? `${err.reason}: ${err.message}`
          : (err as Error).message;
      await this.prisma.externalSourceCandidate.update({
        where: { id: candidate.id },
        data: {
          status: 'CRAWL_FAILED',
          lastCrawledAt: new Date(),
          crawlError: message,
        },
      });
      return { status: 'CRAWL_FAILED', error: message };
    }
  }
}
