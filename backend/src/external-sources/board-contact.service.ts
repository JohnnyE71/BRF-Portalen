import {
  BadRequestException,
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
import {
  buildPageEvidence,
  computeIdentityConfidence,
  dedupeEvidence,
} from '../document-discovery/providers/identity';
import {
  containsAnnualReportKeyword,
  scoreCandidate,
} from '../document-discovery/providers/candidate-scoring';
import {
  ContentBlock,
  looksLikeContactFormPage,
  parsePageContent,
  PageLink,
} from './page-content-parser';
import { extractAllEmails, extractAllPhones } from './generic-field-extractor';
import {
  ExtractedBoardMember,
  extractBoardMembers,
  findBoardContactLinks,
  looksLikeName,
} from './board-contact-extractor';
import { createWebCrawlSource } from './provenance/external-source-source';
import { resolveContactProvenanceForRecords } from './board-contact-provenance';
import { computeBoardMemberConflicts } from './board-conflict';
import { classifyRecencyLevel } from './recency-signal-extractor';
import { compareBoardComposition } from './board-composition-comparison';
import {
  evaluateBoardMemberApplyState,
  evaluateContactApplyState,
  BoardMemberApplySibling,
  BoardMemberApplyState,
  ContactApplyState,
  ExistingVerifiedContact,
} from './board-apply-eligibility';
import {
  classifyEmailAddress,
  classifyPhoneByNearbyText,
} from './contact-classification';
import {
  reclassifyContactReach,
  ContactReachCategory,
} from './board-contactability';
import {
  normalizeEmailForComparison,
  normalizePhoneForComparison,
  normalizeSwedishPhoneForComparison,
} from './contact-normalize';
import { computePersonKey } from './board-member-identity';
import { buildPersonBoardViews } from './board-member-person-contact';
import { normalizeUrlForCrawl } from '../document-discovery/providers/normalize-url';
import {
  BoardRole,
  BrfContactCategory,
  DiscoveryMethod,
  ExternalSourceCandidate,
  ManagingAgentContactType,
  Prisma,
  RecencyLevel,
  VerificationStatus,
} from '../../generated/prisma/client';

const REVIEW_INCLUDE = {
  brf: { select: { name: true, municipality: true } },
  sourceReference: { include: { source: true } },
} satisfies Prisma.BoardMemberInclude & Prisma.BrfContactInclude;

type BoardMemberForReview = Prisma.BoardMemberGetPayload<{
  include: typeof REVIEW_INCLUDE;
}>;
type BrfContactForReview = Prisma.BrfContactGetPayload<{
  include: typeof REVIEW_INCLUDE;
}>;

export type BoardContactReviewType = 'BOARD_MEMBER' | 'BRF_CONTACT';

export interface BoardContactReviewItem {
  id: string;
  type: BoardContactReviewType;
  brfId: string;
  brfName: string;
  brfMunicipality: string | null;
  name: string | null;
  role: BoardRole | null;
  roleSourceText: string | null;
  email: string | null;
  phone: string | null;
  contactUrl: string | null;
  termYear: string | null;
  firstObservedAt: Date;
  lastObservedAt: Date;
  dataQuality: string;
  verificationStatus: VerificationStatus;
  rejectionReason: string | null;
  sourceUrl: string | null;
  sourceDomain: string | null;
  isManual: boolean;
  hasConflict: boolean;
  reviewedAt: Date | null;
  // BRF-021C DEL 2: satt ENDAST för type=BRF_CONTACT - skiljer föreningens
  // allmänna kanal från en rollbaserad brevlåda och en förvaltarkontakt
  // (null för type=BOARD_MEMBER, som alltid är en namngiven person).
  contactCategory: BrfContactCategory | null;
  label: string | null;
  // BRF-051 DEL 2/4/8/12: tidigare helt frånvarande från granskningskön,
  // trots att fälten funnits på modellen sedan BRF-049 - se sprintrapporten
  // DEL 1 (den faktiska luckan var att kön varken exponerade eller
  // filtrerade på dessa, INTE att de saknades i databasen).
  documentId: string | null;
  recencyLevel: RecencyLevel | null;
  appliedAt: Date | null;
  appliedById: string | null;
  sourceExcerpt: string | null;
  sourcePageTitle: string | null;
  sourceCapturedAt: Date | null;
  // BRF-051 DEL 9: återanvänder BRF-047:s reclassifyContactReach - endast
  // satt för type=BRF_CONTACT (BOARD_MEMBER är alltid personbunden per
  // definition, se board-contactability.ts).
  contactReachCategory: ContactReachCategory | null;
  // BRF-051 DEL 12: samma mönster som listForBrf() redan använder
  // (evaluateBoardMemberApplyState/evaluateContactApplyState mot VERIFIED
  // syskon) - beräknad HÄR istället för att kräva ett separat GET-anrop per
  // rad från frontend. Alltid satt (aldrig undefined) för konsekvens.
  applyState: BoardMemberApplyState | ContactApplyState;
}

// BRF-021C DEL 18: se compareToAnnualReport().
export type BoardContactComparisonOutcome =
  'SAME_PERSON_FOUND_CURRENT' | 'NOT_FOUND_CURRENT' | 'AMBIGUOUS';

export interface BoardContactComparisonEntry {
  historicalMemberId: string;
  name: string;
  historicalRole: BoardRole;
  outcome: BoardContactComparisonOutcome;
  currentMatches: { id: string; role: BoardRole }[];
}

export interface BoardContactReviewFilters {
  status?: VerificationStatus;
  type?: BoardContactReviewType;
  brfId?: string;
  role?: BoardRole;
  conflictOnly?: boolean;
  sourceDomain?: string;
  sortBy?: 'lastObservedAt' | 'firstObservedAt' | 'brfName' | 'status';
  sortOrder?: 'asc' | 'desc';
  // BRF-051 DEL 2: filtrerar på aktualitet - t.ex. ['CURRENT_STRONG',
  // 'CURRENT_PLAUSIBLE'] för standardkön. Utelämnad = inget aktualitetsfilter.
  recencyLevel?: RecencyLevel[];
  // BRF-051 DEL 2: historiska årsredovisningsobservationer (documentId !=
  // null) blandades TIDIGARE ALLTID in i denna kö (se sprintrapporten DEL 1
  // - en bekräftad, redan existerande brist, inte en ny regression).
  // Standard = false (uteslut historik) - satt till true för att uttryckligen
  // se dem, aldrig som en bieffekt av ett annat filter.
  includeHistorical?: boolean;
  // BRF-051 DEL 9/10: enhetlig "kontaktklass" över BÅDA typer - PERSON
  // matchar alla BOARD_MEMBER (per definition alltid personbunden), medan
  // BOARD_ROLE/BRF_GENERAL matchar BRF_CONTACT via reclassifyContactReach().
  contactClass?: 'PERSON' | 'BOARD_ROLE' | 'BRF_GENERAL';
  municipality?: string;
}

// BRF-051 DEL 3: en BRF-grupperad vy av samma BoardContactReviewItem[] -
// ingen ny lagringsmodell, bara en annan gruppering av samma data.
export interface BoardContactReviewGroup {
  brfId: string;
  brfName: string;
  brfMunicipality: string | null;
  boardMembers: BoardContactReviewItem[];
  contacts: BoardContactReviewItem[];
}

// BRF-051 DEL 11: backend-beräknade sammanfattningssiffror - får ALDRIG
// räknas fram client-side av en redan renderad/filtrerad lista.
export interface BoardContactReviewFunnelSection {
  current: number;
  approved: number;
  remaining: number;
  applyEligible: number;
  applied: number;
}

export interface BoardContactReviewFunnel {
  boardMembers: BoardContactReviewFunnelSection;
  contacts: BoardContactReviewFunnelSection;
}

// BRF-051 DEL 7: resultatet av en gruppåtgärd - transparent per rad, ALDRIG
// en enda "allt eller inget"-status.
export interface BulkReviewActionResult {
  succeeded: number;
  failed: number;
  results: {
    id: string;
    type: BoardContactReviewType;
    success: boolean;
    error?: string;
  }[];
}

// BRF-021C: gemensam form för ett klassificerat kontaktfynd INNAN det
// skrivs till databasen - se classifyPageContacts()/upsertContact().
interface ContactUpsertInput {
  email: string | null;
  phone: string | null;
  contactUrl: string | null;
  category: BrfContactCategory;
  role: BoardRole | null;
  label: string | null;
  agentType: ManagingAgentContactType | null;
  contactPersonName: string | null;
}

/** normalizeUrlForCrawl kräver ett giltigt URL-objekt - denna wrapper faller tillbaka till originalvärdet vid en trasig URL istället för att kasta. */
function normalizeUrl(url: string): string {
  try {
    return normalizeUrlForCrawl(new URL(url));
  } catch {
    return url;
  }
}

// BRF-021C DEL 12: förvaltningstyp - ENDAST satt när källtexten SJÄLV
// uttryckligen namnger typen, aldrig gissad utifrån organisationens namn.
const MANAGING_AGENT_TYPE_PATTERNS: {
  pattern: RegExp;
  type: ManagingAgentContactType;
}[] = [
  { pattern: /ekonomisk förvalt/i, type: ManagingAgentContactType.ECONOMIC },
  { pattern: /teknisk förvalt/i, type: ManagingAgentContactType.TECHNICAL },
  {
    pattern: /administrativ förvalt/i,
    type: ManagingAgentContactType.ADMINISTRATIVE,
  },
  {
    pattern: /fastighetsskötare|fastighetsskötsel/i,
    type: ManagingAgentContactType.PROPERTY_CARETAKER,
  },
];

function detectManagingAgentType(
  pageText: string,
): ManagingAgentContactType | null {
  for (const { pattern, type } of MANAGING_AGENT_TYPE_PATTERNS) {
    if (pattern.test(pageText)) return type;
  }
  return null;
}

const CONTACT_PERSON_LABEL_PATTERN = /kontaktperson|din kontakt/i;

/**
 * BRF-021C DEL 12: en förvaltarsidas "kontaktperson" - ENDAST via en
 * explicit label/value-struktur (samma säkraste signal som
 * board-contact-extractor.ts §1) och ENDAST om värdet faktiskt validerar
 * som ett namn (looksLikeName, samma regel som styrelsenamn) - gissar
 * aldrig ett namn ur fri text.
 */
function detectManagingAgentContactPerson(
  blocks: ContentBlock[],
): string | null {
  const labelled = blocks.find(
    (b) => b.label && CONTACT_PERSON_LABEL_PATTERN.test(b.label),
  );
  if (labelled && looksLikeName(labelled.text.trim())) {
    return labelled.text.trim();
  }
  return null;
}

function domainFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function isManuallyRegistered(row: {
  externalSourceCandidateId: string | null;
  documentId: string | null;
}): boolean {
  return !row.externalSourceCandidateId && !row.documentId;
}

function toBoardMemberReviewItem(
  m: BoardMemberForReview,
  hasConflict: boolean,
  applyState: BoardMemberApplyState,
): BoardContactReviewItem {
  return {
    id: m.id,
    type: 'BOARD_MEMBER',
    brfId: m.brfId,
    brfName: m.brf.name,
    brfMunicipality: m.brf.municipality,
    name: m.name,
    role: m.role,
    roleSourceText: m.roleSourceText,
    email: m.email,
    phone: m.phone,
    contactUrl: null,
    termYear: m.termYear,
    firstObservedAt: m.firstObservedAt,
    lastObservedAt: m.lastObservedAt,
    dataQuality: m.dataQuality,
    verificationStatus: m.verificationStatus,
    rejectionReason: m.rejectionReason,
    sourceUrl: m.sourceReference.source.url,
    sourceDomain: domainFromUrl(m.sourceReference.source.url),
    isManual: isManuallyRegistered(m),
    hasConflict,
    reviewedAt: m.reviewedAt,
    contactCategory: null,
    label: null,
    documentId: m.documentId,
    recencyLevel: m.recencyLevel,
    appliedAt: m.appliedAt,
    appliedById: m.appliedById,
    sourceExcerpt: m.sourceReference.excerpt,
    sourcePageTitle: m.sourceReference.source.description,
    sourceCapturedAt: m.sourceReference.source.capturedAt,
    // BOARD_MEMBER är per definition alltid en namngiven person - kontaktväg
    // klassificeras bara för BRF_CONTACT (se toContactReviewItem).
    contactReachCategory: null,
    applyState,
  };
}

function toContactReviewItem(
  c: BrfContactForReview,
  applyState: ContactApplyState,
): BoardContactReviewItem {
  return {
    id: c.id,
    type: 'BRF_CONTACT',
    brfId: c.brfId,
    brfName: c.brf.name,
    brfMunicipality: c.brf.municipality,
    name: null,
    role: null,
    roleSourceText: null,
    email: c.email,
    phone: c.phone,
    contactUrl: c.contactUrl,
    termYear: null,
    firstObservedAt: c.firstObservedAt,
    lastObservedAt: c.lastObservedAt,
    dataQuality: c.dataQuality,
    verificationStatus: c.verificationStatus,
    rejectionReason: c.rejectionReason,
    sourceUrl: c.sourceReference.source.url,
    sourceDomain: domainFromUrl(c.sourceReference.source.url),
    isManual: isManuallyRegistered(c),
    // Konfliktmodellen (BRF-016 §13-14) är definierad för STYRELSEROLLER -
    // en BRF-gemensam kontaktuppgift har ingen "roll" att gruppera på, så
    // den flaggas aldrig som konflikt (två olika e-postadresser är helt
    // normalt - båda kan vara giltiga, se sprintens grundprincip).
    hasConflict: false,
    reviewedAt: c.reviewedAt,
    contactCategory: c.category,
    label: c.label,
    documentId: c.documentId,
    recencyLevel: c.recencyLevel,
    appliedAt: c.appliedAt,
    appliedById: c.appliedById,
    sourceExcerpt: c.sourceReference.excerpt,
    sourcePageTitle: c.sourceReference.source.description,
    sourceCapturedAt: c.sourceReference.source.capturedAt,
    contactReachCategory: reclassifyContactReach(c),
    applyState,
  };
}

const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;
// Utöver den godkända källans egen sida - litet och artigt, samma
// försiktighetsprincip som BrfWebsiteProvider (MAX_PAGES_TOTAL).
const MAX_PAGES_TO_FOLLOW = 3;

interface BrfForBoardContactSearch {
  id: string;
  name: string;
  organisationNumber: string | null;
  // BRF-021C DEL 12: redan känd, normaliserad förvaltarorganisation för
  // denna BRF (om någon) - återanvänds som FK på en MANAGING_AGENT-kontakt
  // istället för att GISSA vilken ManagingAgent-rad en förvaltarsida hör
  // till.
  managingAgentId: string | null;
}

interface FetchedPage {
  url: string;
  html: string;
}

/**
 * "Sök styrelse & kontakt" (BRF-015 DEL C) - SKILT från "Sök efter nya
 * källor" (ExternalSourcesService.runDiscovery): söker INTE efter nya
 * kandidat-URL:er, bara djupare i BRF:ens REDAN APPROVED/CRAWLED källor
 * efter styrelse-/kontaktsidor (Styrelse, Styrelsen, Kontakt, Kontakta oss,
 * Organisation, Om föreningen). Ingen extern personsökning - endast text som
 * redan finns publicerad på en källa BRF-Portalen redan litar på.
 */
@Injectable()
export class BoardContactService {
  private readonly logger = new Logger(BoardContactService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly safeHttp: SafeHttpClient,
  ) {}

  async runSearch(brfId: string) {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        managingAgentId: true,
      },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const run = await this.prisma.boardContactSearchRun.create({
      data: { brfId, status: 'RUNNING' },
    });

    let boardMembersFound = 0;
    let contactsFound = 0;
    try {
      const verifiedCandidates =
        await this.prisma.externalSourceCandidate.findMany({
          where: { brfId, status: { in: ['APPROVED', 'CRAWLED'] } },
        });

      // BRF-021C DEL 16: id:n på rader som FAKTISKT bekräftades igen (nya
      // eller redan kända) under DENNA körning, och vilka kandidater som
      // verkligen gick att hämta - används EFTER loopen för att markera
      // tidigare fynd från just DESSA kandidater som OUTDATED om de inte
      // längre återfanns. En kandidat vars hämtning MISSLYCKADES (nätverk/
      // robots) räknas INTE som "sökt" här - ett tillfälligt fel ska aldrig
      // tolkas som att uppgiften försvunnit.
      const touchedBoardMemberIds = new Set<string>();
      const touchedContactIds = new Set<string>();
      const successfullySearchedCandidateIds = new Set<string>();

      for (const candidate of verifiedCandidates) {
        try {
          const result = await this.searchCandidate(
            brf,
            candidate,
            touchedBoardMemberIds,
            touchedContactIds,
          );
          boardMembersFound += result.boardMembersFound;
          contactsFound += result.contactsFound;
          // BRF-021C DEL 16: `fetchPage()` returnerar `null` (kastar aldrig)
          // vid t.ex. robots.txt-förbud eller ett nätverksfel - en sådan
          // MISSLYCKAD hämtning ska INTE räknas som "sökt" (se
          // markStaleRecords), annars hade ett tillfälligt fel kunnat
          // stale-markera all tidigare känd data för kandidaten.
          if (!result.seedFetchFailed) {
            successfullySearchedCandidateIds.add(candidate.id);
          }
        } catch (err) {
          // En källas fel ska inte stoppa sökningen i övriga källor.
          this.logger.warn(
            `Styrelse-/kontaktsökning misslyckades för källa ${candidate.url}: ${(err as Error).message}`,
          );
        }
      }

      if (successfullySearchedCandidateIds.size > 0) {
        await this.markStaleRecords(
          [...successfullySearchedCandidateIds],
          touchedBoardMemberIds,
          touchedContactIds,
        );
      }

      return await this.prisma.boardContactSearchRun.update({
        where: { id: run.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          boardMembersFound,
          contactsFound,
        },
      });
    } catch (err) {
      await this.prisma.boardContactSearchRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          boardMembersFound,
          contactsFound,
          errorMessage: (err as Error).message,
        },
      });
      throw err;
    }
  }

  async getLatestRunForBrf(brfId: string) {
    return this.prisma.boardContactSearchRun.findFirst({
      where: { brfId },
      orderBy: { startedAt: 'desc' },
    });
  }

  /**
   * BRF-021C DEL 16: efter en lyckad omcrawl av en kandidat - rader som
   * TIDIGARE kom från just DENNA kandidat men INTE bekräftades igen nu
   * markeras OUTDATED (aldrig raderade, aldrig destruktivt skrivna över).
   * Rör ALDRIG en rad som redan är REJECTED (avvisningen var en mänsklig
   * bedömning om att fyndet var FELAKTIGT, inte att det blivit inaktuellt)
   * eller redan OUTDATED (idempotent - ingen ny "avvisad igen"-historik).
   * Manuellt registrerade rader (externalSourceCandidateId=null) berörs
   * aldrig av detta, eftersom de per definition inte kommer från någon av
   * de sökta kandidaterna.
   */
  private async markStaleRecords(
    searchedCandidateIds: string[],
    touchedBoardMemberIds: Set<string>,
    touchedContactIds: Set<string>,
  ): Promise<void> {
    await this.prisma.boardMember.updateMany({
      where: {
        externalSourceCandidateId: { in: searchedCandidateIds },
        id: { notIn: [...touchedBoardMemberIds] },
        verificationStatus: { in: ['UNVERIFIED', 'VERIFIED'] },
      },
      data: { verificationStatus: 'OUTDATED' },
    });
    await this.prisma.brfContact.updateMany({
      where: {
        externalSourceCandidateId: { in: searchedCandidateIds },
        id: { notIn: [...touchedContactIds] },
        verificationStatus: { in: ['UNVERIFIED', 'VERIFIED'] },
      },
      data: { verificationStatus: 'OUTDATED' },
    });
  }

  /**
   * BRF-021C DEL 18: read-only jämförelse av HISTORISKA (documentId != null,
   * en given `reportingYear`) styrelsemedlemmar mot NUVARANDE (documentId
   * null, webbcrawl/manuellt) fynd. Skriver ALDRIG till någon rad - detta är
   * bara en beräknad rapport. Namnmatchning är EXAKT (trim + lowercase),
   * ALDRIG fuzzy - se klassificeringskommentaren nedan för varför.
   */
  async compareToAnnualReport(
    brfId: string,
    reportingYear?: number,
  ): Promise<{
    reportingYear: number | null;
    comparisons: BoardContactComparisonEntry[];
  }> {
    const brf = await this.prisma.brf.findUnique({ where: { id: brfId } });
    if (!brf) throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);

    const resolvedYear =
      reportingYear ??
      (
        await this.prisma.boardMember.findFirst({
          where: {
            brfId,
            documentId: { not: null },
            reportingYear: { not: null },
          },
          orderBy: { reportingYear: 'desc' },
          select: { reportingYear: true },
        })
      )?.reportingYear ??
      null;

    if (resolvedYear === null) {
      return { reportingYear: null, comparisons: [] };
    }

    const [historical, current] = await Promise.all([
      this.prisma.boardMember.findMany({
        where: {
          brfId,
          documentId: { not: null },
          reportingYear: resolvedYear,
        },
      }),
      this.prisma.boardMember.findMany({
        where: {
          brfId,
          documentId: null,
          verificationStatus: { not: 'REJECTED' },
        },
      }),
    ]);

    const currentByName = new Map<string, typeof current>();
    for (const m of current) {
      const key = m.name.trim().toLowerCase();
      const list = currentByName.get(key) ?? [];
      list.push(m);
      currentByName.set(key, list);
    }

    const comparisons: BoardContactComparisonEntry[] = historical.map((h) => {
      const matches = currentByName.get(h.name.trim().toLowerCase()) ?? [];
      // BRF-021C DEL 18: "inte hittad" betyder ALDRIG "har lämnat styrelsen"
      // - vi vet bara att namnet inte förekommer bland de KÄNDA nuvarande
      // fynden (som i sig kan vara ofullständiga, se DEL 6). AMBIGUOUS satt
      // om SAMMA normaliserade namn förekommer i flera nuvarande poster med
      // OLIKA roller - ingen gissning om vilken som är "rätt".
      const distinctRoles = new Set(matches.map((m) => m.role));
      const outcome: BoardContactComparisonOutcome =
        matches.length === 0
          ? 'NOT_FOUND_CURRENT'
          : distinctRoles.size > 1
            ? 'AMBIGUOUS'
            : 'SAME_PERSON_FOUND_CURRENT';
      return {
        historicalMemberId: h.id,
        name: h.name,
        historicalRole: h.role,
        outcome,
        currentMatches: matches.map((m) => ({ id: m.id, role: m.role })),
      };
    });

    return { reportingYear: resolvedYear, comparisons };
  }

  /**
   * BRF-049 DEL 7: samma årsupplösning som compareToAnnualReport() ovan, men
   * svarar på den GROVARE BRF-nivå-frågan från board-composition-
   * comparison.ts (BRF-048 DEL 10) istället för per-person-utfall - "har
   * ordföranden bytts?"/"hur stor del av styrelsen känns igen?". Read-only,
   * skriver ingenting, avgör INTE vilken källa som är "rätt" (se
   * BoardCompositionComparison-kommentaren).
   */
  async compareCompositionToAnnualReport(
    brfId: string,
    reportingYear?: number,
  ): Promise<{
    reportingYear: number | null;
    comparison: ReturnType<typeof compareBoardComposition> | null;
  }> {
    const brf = await this.prisma.brf.findUnique({ where: { id: brfId } });
    if (!brf) throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);

    const resolvedYear =
      reportingYear ??
      (
        await this.prisma.boardMember.findFirst({
          where: {
            brfId,
            documentId: { not: null },
            reportingYear: { not: null },
          },
          orderBy: { reportingYear: 'desc' },
          select: { reportingYear: true },
        })
      )?.reportingYear ??
      null;

    if (resolvedYear === null) {
      return { reportingYear: null, comparison: null };
    }

    const [historical, current] = await Promise.all([
      this.prisma.boardMember.findMany({
        where: {
          brfId,
          documentId: { not: null },
          reportingYear: resolvedYear,
        },
        select: { name: true, role: true },
      }),
      this.prisma.boardMember.findMany({
        where: {
          brfId,
          documentId: null,
          verificationStatus: { not: 'REJECTED' },
        },
        select: { name: true, role: true },
      }),
    ]);

    return {
      reportingYear: resolvedYear,
      comparison: compareBoardComposition(historical, current),
    };
  }

  async listForBrf(brfId: string) {
    const [boardMembers, contacts] = await Promise.all([
      this.prisma.boardMember.findMany({
        where: { brfId },
        // BRF-021B: dokumentbaserade fynd behöver sidnummer (för
        // "Källa: Årsredovisning ÅR [sida X]" i UI:t) - redan befintlig
        // relation, bara en include-utökning, ingen ny fråga. BRF-049 DEL 6:
        // source.url tillagt - UI:t behöver en KLICKBAR proveniens, inte
        // bara sidnumret. BRF-093: type/capturedAt tillagda - samma urval
        // som BrfContact redan hade, behövs av
        // resolveContactProvenanceForRecords().
        include: {
          sourceReference: {
            select: {
              pageNumber: true,
              source: { select: { type: true, url: true, capturedAt: true } },
            },
          },
        },
        orderBy: [{ role: 'asc' }, { lastObservedAt: 'desc' }],
      }),
      this.prisma.brfContact.findMany({
        where: { brfId },
        // BRF-023D: samma include-mönster som ovan för BoardMember - en
        // SCB-importerad BRF_GENERAL-kontakt saknar både
        // externalSourceCandidateId OCH documentId (precis som en manuellt
        // registrerad kontakt), så UI:t behöver källans typ/beskrivning för
        // att kunna skilja "Källa: SCB Företagsregister" från "Manuellt
        // registrerad" (DEL 14/25) - annars är källan omöjlig att avgöra.
        // BRF-049 DEL 6: url tillagt, se motsvarande kommentar ovan.
        include: {
          sourceReference: {
            include: {
              source: {
                select: {
                  type: true,
                  description: true,
                  capturedAt: true,
                  url: true,
                },
              },
            },
          },
        },
        orderBy: { lastObservedAt: 'desc' },
      }),
    ]);
    const conflictedIds = computeBoardMemberConflicts(boardMembers);

    // BRF-093 DEL 6-8: canonical proveniens för BÅDA modellerna, EN batchad
    // resolver (0 N+1 - se board-contact-provenance.ts) - körs över hela
    // BRF:ens redan hämtade rader tillsammans, inte per rad.
    const provenanceByRecordId = await resolveContactProvenanceForRecords(
      this.prisma,
      [...boardMembers, ...contacts],
    );

    // BRF-049 DEL 3/4/6: apply-eligibilitet beräknad EN gång här för HELA
    // BRF:ens redan hämtade rader (ingen extra DB-fråga per rad) - samma
    // read-only fråga som evaluateBoardMemberApply/evaluateContactApply
    // svarar, bara i bulk. UI:t (BoardContactCard) visar "Applicera"-knappen
    // ENDAST när `applyState.eligible` är sant - se DEL 6.
    const verifiedMemberSiblings: BoardMemberApplySibling[] = boardMembers
      .filter(
        (m) => m.verificationStatus === 'VERIFIED' && m.documentId === null,
      )
      .map((m) => ({ id: m.id, name: m.name, role: m.role }));
    const verifiedContactSiblings: ExistingVerifiedContact[] = contacts
      .filter(
        (c) => c.verificationStatus === 'VERIFIED' && c.documentId === null,
      )
      .map((c) => ({
        id: c.id,
        category: c.category,
        role: c.role,
        managingAgentId: c.managingAgentId,
        email: c.email,
        phone: c.phone,
      }));

    const decoratedBoardMembers = boardMembers.map((m) => ({
      ...m,
      hasConflict: conflictedIds.has(m.id),
      applyState: evaluateBoardMemberApplyState(
        m,
        verifiedMemberSiblings.filter((s) => s.id !== m.id),
      ),
      provenance: provenanceByRecordId.get(m.id) ?? null,
    }));

    return {
      boardMembers: decoratedBoardMembers,
      contacts: contacts.map((c) => ({
        ...c,
        applyState: evaluateContactApplyState(
          c,
          verifiedContactSiblings.filter((s) => s.id !== c.id),
        ),
        provenance: provenanceByRecordId.get(c.id) ?? null,
      })),
      // BRF-143 STEG 2-6: personbaserad, HÄRLEDD gruppering av HELA BRF:ens
      // styrelserader (web/manuellt/dokument tillsammans) - ren funktion,
      // ingen extra DB-fråga (återanvänder redan hämtad `decoratedBoardMembers`,
      // inkl. dess redan beräknade `provenance`). Se board-member-person-contact.ts.
      personContacts: buildPersonBoardViews(decoratedBoardMembers),
    };
  }

  /**
   * Central granskningskö (BRF-016 §7-9): fynd från SAMTLIGA BRF:er, en
   * enhetlig lista av styrelsepersoner + BRF-kontakter. Konflikt beräknas
   * ALLTID över HELA (brfId-scopade) datasetet FÖRE status-/konflikt-filter
   * tillämpas - annars kunde ett statusfilter dölja den ena parten i en
   * konflikt och göra flaggan missvisande på den kvarvarande raden.
   */
  async listAllForReview(
    filters: BoardContactReviewFilters = {},
  ): Promise<BoardContactReviewItem[]> {
    // BRF-051 DEL 2: standard = uteslut historiska årsredovisningsrader
    // (documentId != null) - se sprintrapporten DEL 1 för den bekräftade
    // bugg där dessa TIDIGARE alltid blandades in i denna kö. Satt till
    // true ENDAST när en anropare uttryckligen vill bläddra historik.
    const includeHistorical = filters.includeHistorical === true;

    const boardWhere: Prisma.BoardMemberWhereInput = {
      ...(filters.brfId ? { brfId: filters.brfId } : {}),
      ...(filters.role ? { role: filters.role } : {}),
      ...(includeHistorical ? {} : { documentId: null }),
      ...(filters.recencyLevel?.length
        ? { recencyLevel: { in: filters.recencyLevel } }
        : {}),
      ...(filters.municipality
        ? { brf: { municipality: filters.municipality } }
        : {}),
    };
    const contactWhere: Prisma.BrfContactWhereInput = {
      ...(filters.brfId ? { brfId: filters.brfId } : {}),
      ...(includeHistorical ? {} : { documentId: null }),
      ...(filters.recencyLevel?.length
        ? { recencyLevel: { in: filters.recencyLevel } }
        : {}),
      ...(filters.municipality
        ? { brf: { municipality: filters.municipality } }
        : {}),
    };

    const [allBoardMembers, allContacts] = await Promise.all([
      filters.type === 'BRF_CONTACT'
        ? Promise.resolve<BoardMemberForReview[]>([])
        : this.prisma.boardMember.findMany({
            where: boardWhere,
            include: REVIEW_INCLUDE,
          }),
      filters.type === 'BOARD_MEMBER' || filters.role
        ? Promise.resolve<BrfContactForReview[]>([])
        : this.prisma.brfContact.findMany({
            where: contactWhere,
            include: REVIEW_INCLUDE,
          }),
    ]);

    // BRF-051 DEL 2 (biverkan, verifierad korrekt): konflikt beräknas ALLTID
    // ENDAST över aktuella (documentId=null) rader - en historisk 2014-
    // ordförande och en aktuell 2026-ordförande beskriver aldrig samma
    // tidpunkt och ska aldrig kunna flaggas som varandras "⚠ Konflikt", även
    // när includeHistorical=true uttryckligen inkluderar historiken i listan.
    const conflictedIds = computeBoardMemberConflicts(
      allBoardMembers.filter((m) => m.documentId === null),
    );

    // BRF-051 DEL 12: samma mönster som listForBrf() - VERIFIED syskon
    // hämtas i EN batchad fråga (per brfId förekommande i resultatet),
    // istället för ett separat GET-anrop per rad från frontend.
    const brfIds = Array.from(
      new Set([
        ...allBoardMembers.map((m) => m.brfId),
        ...allContacts.map((c) => c.brfId),
      ]),
    );
    const [verifiedBoardMembersByBrf, verifiedContactsByBrf] =
      brfIds.length === 0
        ? [[], []]
        : await Promise.all([
            this.prisma.boardMember.findMany({
              where: {
                brfId: { in: brfIds },
                documentId: null,
                verificationStatus: 'VERIFIED',
              },
              select: { id: true, brfId: true, name: true, role: true },
            }),
            this.prisma.brfContact.findMany({
              where: {
                brfId: { in: brfIds },
                documentId: null,
                verificationStatus: 'VERIFIED',
              },
              select: {
                id: true,
                brfId: true,
                category: true,
                role: true,
                managingAgentId: true,
                email: true,
                phone: true,
              },
            }),
          ]);

    let items: BoardContactReviewItem[] = [
      ...allBoardMembers.map((m) =>
        toBoardMemberReviewItem(
          m,
          conflictedIds.has(m.id),
          evaluateBoardMemberApplyState(
            m,
            verifiedBoardMembersByBrf.filter(
              (s) => s.brfId === m.brfId && s.id !== m.id,
            ),
          ),
        ),
      ),
      ...allContacts.map((c) =>
        toContactReviewItem(
          c,
          evaluateContactApplyState(
            c,
            verifiedContactsByBrf.filter(
              (s) => s.brfId === c.brfId && s.id !== c.id,
            ),
          ),
        ),
      ),
    ];

    if (filters.status)
      items = items.filter((i) => i.verificationStatus === filters.status);
    if (filters.conflictOnly) items = items.filter((i) => i.hasConflict);
    if (filters.sourceDomain)
      items = items.filter((i) => i.sourceDomain === filters.sourceDomain);
    if (filters.contactClass) {
      items = items.filter((i) => {
        if (filters.contactClass === 'PERSON') return i.type === 'BOARD_MEMBER';
        return (
          i.type === 'BRF_CONTACT' &&
          i.contactReachCategory === filters.contactClass
        );
      });
    }

    const sortBy = filters.sortBy ?? 'lastObservedAt';
    const sortOrder = filters.sortOrder ?? 'desc';
    const dir = sortOrder === 'asc' ? 1 : -1;
    items.sort((a, b) => {
      if (sortBy === 'brfName')
        return dir * a.brfName.localeCompare(b.brfName, 'sv');
      if (sortBy === 'status')
        return dir * a.verificationStatus.localeCompare(b.verificationStatus);
      if (sortBy === 'firstObservedAt') {
        return (
          dir * (a.firstObservedAt.getTime() - b.firstObservedAt.getTime())
        );
      }
      return dir * (a.lastObservedAt.getTime() - b.lastObservedAt.getTime());
    });

    return items;
  }

  /**
   * BRF-051 DEL 3: samma underliggande fråga som listAllForReview(), bara
   * grupperad per BRF istället för en platt lista - "visa inte 110
   * observationer som 110 helt frikopplade rader" (sprintuppdraget DEL 3).
   * Återanvänder listAllForReview() rakt av, inga nya databasfrågor.
   */
  async listGroupedForReview(
    filters: BoardContactReviewFilters = {},
  ): Promise<BoardContactReviewGroup[]> {
    const items = await this.listAllForReview(filters);
    const groups = new Map<string, BoardContactReviewGroup>();
    for (const item of items) {
      let group = groups.get(item.brfId);
      if (!group) {
        group = {
          brfId: item.brfId,
          brfName: item.brfName,
          brfMunicipality: item.brfMunicipality,
          boardMembers: [],
          contacts: [],
        };
        groups.set(item.brfId, group);
      }
      if (item.type === 'BOARD_MEMBER') group.boardMembers.push(item);
      else group.contacts.push(item);
    }
    return Array.from(groups.values()).sort((a, b) =>
      a.brfName.localeCompare(b.brfName, 'sv'),
    );
  }

  /**
   * BRF-051 DEL 11: räknas ALLTID server-/databassidan, aldrig av frontend
   * utifrån en redan (ev. paginerad/filtrerad) renderad lista - sprintens
   * uttryckliga krav. "Aktuella observationer" = samma scope som
   * standardkön (documentId=null, recency CURRENT_STRONG/PLAUSIBLE).
   * Apply-eligible återanvänder BRF-049:s redan etablerade
   * evaluate*ApplyState() rakt av - ingen duplicerad regel.
   */
  async getReviewFunnel(
    filters: Pick<BoardContactReviewFilters, 'brfId' | 'municipality'> = {},
  ): Promise<BoardContactReviewFunnel> {
    const currentRecencyLevels: RecencyLevel[] = [
      RecencyLevel.CURRENT_STRONG,
      RecencyLevel.CURRENT_PLAUSIBLE,
    ];
    const brfScope = {
      ...(filters.brfId ? { brfId: filters.brfId } : {}),
      ...(filters.municipality
        ? { brf: { municipality: filters.municipality } }
        : {}),
    };

    const [
      boardMembers,
      allVerifiedBoardMembers,
      contacts,
      allVerifiedContacts,
    ] = await Promise.all([
      this.prisma.boardMember.findMany({
        where: {
          ...brfScope,
          documentId: null,
          recencyLevel: { in: currentRecencyLevels },
        },
        select: {
          id: true,
          brfId: true,
          name: true,
          role: true,
          documentId: true,
          verificationStatus: true,
          recencyLevel: true,
          appliedAt: true,
        },
      }),
      this.prisma.boardMember.findMany({
        where: {
          ...brfScope,
          documentId: null,
          verificationStatus: 'VERIFIED',
        },
        select: { id: true, brfId: true, name: true, role: true },
      }),
      this.prisma.brfContact.findMany({
        where: {
          ...brfScope,
          documentId: null,
          recencyLevel: { in: currentRecencyLevels },
        },
        select: {
          id: true,
          brfId: true,
          category: true,
          role: true,
          managingAgentId: true,
          email: true,
          phone: true,
          documentId: true,
          verificationStatus: true,
          recencyLevel: true,
          appliedAt: true,
        },
      }),
      this.prisma.brfContact.findMany({
        where: {
          ...brfScope,
          documentId: null,
          verificationStatus: 'VERIFIED',
        },
        select: {
          id: true,
          brfId: true,
          category: true,
          role: true,
          managingAgentId: true,
          email: true,
          phone: true,
        },
      }),
    ]);

    function countBoardMemberEligible(): number {
      let eligible = 0;
      for (const m of boardMembers) {
        if (m.verificationStatus !== 'VERIFIED') continue;
        const siblings = allVerifiedBoardMembers.filter(
          (s) => s.brfId === m.brfId && s.id !== m.id,
        );
        if (evaluateBoardMemberApplyState(m, siblings).eligible) eligible += 1;
      }
      return eligible;
    }
    function countContactEligible(): number {
      let eligible = 0;
      for (const c of contacts) {
        if (c.verificationStatus !== 'VERIFIED') continue;
        const siblings = allVerifiedContacts.filter(
          (s) => s.brfId === c.brfId && s.id !== c.id,
        );
        if (evaluateContactApplyState(c, siblings).eligible) eligible += 1;
      }
      return eligible;
    }

    function summarize(
      rows: {
        verificationStatus: VerificationStatus;
        appliedAt: Date | null;
      }[],
      eligibleCount: number,
    ): BoardContactReviewFunnelSection {
      return {
        current: rows.length,
        approved: rows.filter((r) => r.verificationStatus === 'VERIFIED')
          .length,
        remaining: rows.filter((r) => r.verificationStatus === 'UNVERIFIED')
          .length,
        applyEligible: eligibleCount,
        applied: rows.filter((r) => r.appliedAt !== null).length,
      };
    }

    return {
      boardMembers: summarize(boardMembers, countBoardMemberEligible()),
      contacts: summarize(contacts, countContactEligible()),
    };
  }

  /**
   * BRF-051 DEL 7: gruppåtgärd ("Godkänn alla synliga"/"Avvisa alla
   * synliga") - STOPPREGELN kräver att varje rad går genom EXAKT samma
   * servervalidering som en individuell granskning. Uppfylls här genom att
   * helt enkelt anropa SAMMA per-rad-metod (setBoardMemberVerificationStatus/
   * setContactVerificationStatus) i en loop - ingen separat, "snabbare"
   * bulk-SQL-väg. Varje rad rapporteras individuellt (succeeded/failed) så
   * ett enskilt fel (t.ex. redan borttagen rad) aldrig tystar de andra.
   */
  async bulkSetVerificationStatus(
    itemsInput: { id: string; type: BoardContactReviewType }[],
    status: 'VERIFIED' | 'REJECTED',
    reason?: string,
  ): Promise<BulkReviewActionResult> {
    const results: BulkReviewActionResult['results'] = [];
    for (const item of itemsInput) {
      try {
        if (item.type === 'BOARD_MEMBER') {
          await this.setBoardMemberVerificationStatus(
            item.id,
            status,
            undefined,
            reason,
          );
        } else {
          await this.setContactVerificationStatus(
            item.id,
            status,
            undefined,
            reason,
          );
        }
        results.push({ id: item.id, type: item.type, success: true });
      } catch (err) {
        results.push({
          id: item.id,
          type: item.type,
          success: false,
          error: err instanceof Error ? err.message : 'Okänt fel',
        });
      }
    }
    return {
      succeeded: results.filter((r) => r.success).length,
      failed: results.filter((r) => !r.success).length,
      results,
    };
  }

  // -------------------------------------------------------------------
  // Manuella funktioner - "Källa: Manuellt registrerad" (ingen Source/
  // SourceReference behövs här; dataQuality=VERIFIED eftersom en människa
  // själv skrivit in uppgiften, samma konvention som BrfFieldEvidence).
  // -------------------------------------------------------------------

  async addManualBoardMember(
    brfId: string,
    input: {
      name: string;
      role: BoardRole;
      email?: string;
      phone?: string;
      termYear?: string;
    },
  ) {
    const brf = await this.prisma.brf.findUnique({ where: { id: brfId } });
    if (!brf) throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);

    return this.prisma.boardMember.create({
      data: {
        brfId,
        name: input.name,
        role: input.role,
        personKey: computePersonKey(input.name),
        email: input.email ?? null,
        phone: input.phone ?? null,
        // BRF-142 STEG 4/18: en vanlig manuell "+ Lägg till styrelseperson" -
        // satt ENDAST om ett kontaktvärde faktiskt angavs (se motsvarande
        // kommentar i upsertBoardMember).
        contactMethod: input.email || input.phone ? 'MANUAL_ENTRY' : null,
        contactRegisteredAt: input.email || input.phone ? new Date() : null,
        termYear: input.termYear ?? null,
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: await this.getOrCreateManualSourceReference(),
      },
    });
  }

  async updateBoardMember(
    id: string,
    input: {
      name?: string;
      role?: BoardRole;
      email?: string | null;
      phone?: string | null;
      termYear?: string | null;
    },
  ) {
    const existing = await this.prisma.boardMember.findUnique({
      where: { id },
    });
    if (!existing)
      throw new NotFoundException(`Styrelseperson med id ${id} hittades inte.`);
    // BRF-142 STEG 4/18: en operatör som redigerar telefon/e-post direkt
    // (den befintliga "Redigera"-inline-formen) HAR själv granskat värdet -
    // markera detta som MANUAL_ENTRY (skild från STEG 12:s dedikerade
    // MANUAL_EXTERNAL_LOOKUP-flöde, se setBoardMemberManualContact()). Rör
    // ALDRIG contactMethod om varken email eller phone faktiskt ingår i
    // denna uppdatering (t.ex. en ren rolländring).
    const touchesContact =
      input.email !== undefined || input.phone !== undefined;
    return this.prisma.boardMember.update({
      where: { id },
      data: {
        ...input,
        ...(input.name !== undefined
          ? { personKey: computePersonKey(input.name) }
          : {}),
        ...(touchesContact
          ? {
              contactMethod: 'MANUAL_ENTRY' as const,
              contactRegisteredAt: new Date(),
              // Ett generiskt "Redigera"-fält har ingen egen käll-URL/
              // kommentar att spara - eventuellt tidigare satta STEG 12-fält
              // (från setBoardMemberManualContact) blir därför tydligt
              // inaktuella och rensas, hellre än att visa en missvisande
              // gammal källa för ett nytt värde.
              contactSourceLabel: null,
              contactSourceUrl: null,
              contactComment: null,
            }
          : {}),
      },
    });
  }

  /**
   * BRF-142 STEG 12 — "Lägg till kontaktuppgift" efter en manuell extern
   * personsökning (Hitta.se/Mrkoll.se e.d.). Skiljer sig från
   * updateBoardMember() genom att spara VARFÖR/VARIFRÅN uppgiften kommer
   * (källa/käll-URL/kommentar/vem) - se STEG 4/18. Skriver ALDRIG till en
   * annan persons rad; id:t pekar alltid på en redan existerande, specifik
   * styrelsepost (operatören klickar från EN redan synlig rad i Styrelse-
   * fliken, se STEG 16 - detta skapar aldrig en ny person).
   */
  async setBoardMemberManualContact(
    id: string,
    input: {
      type: 'PHONE' | 'EMAIL';
      value: string;
      sourceLabel?: string;
      sourceUrl?: string;
      comment?: string;
    },
    registeredById?: string,
  ) {
    const existing = await this.prisma.boardMember.findUnique({
      where: { id },
    });
    if (!existing)
      throw new NotFoundException(`Styrelseperson med id ${id} hittades inte.`);

    const value = input.value.trim();
    if (!value) {
      throw new BadRequestException('Kontaktvärdet får inte vara tomt.');
    }

    // BRF-142 STEG 14: deduplicera - om DETTA exakta, normaliserade värde
    // redan är precis vad raden har, gör ingen "ny" registrering (ingen
    // databaskolumn ändras alls) - historik/provenance i denna rad
    // förblir orörd. En genuint ÄNDRAD kontaktuppgift skriver normalt.
    const isDuplicate =
      input.type === 'PHONE'
        ? existing.phone !== null &&
          normalizeSwedishPhoneForComparison(existing.phone) ===
            normalizeSwedishPhoneForComparison(value)
        : existing.email !== null &&
          normalizeEmailForComparison(existing.email) ===
            normalizeEmailForComparison(value);
    if (isDuplicate) {
      return existing;
    }

    return this.prisma.boardMember.update({
      where: { id },
      data: {
        ...(input.type === 'PHONE' ? { phone: value } : { email: value }),
        contactMethod: 'MANUAL_EXTERNAL_LOOKUP',
        contactSourceLabel: input.sourceLabel?.trim() || null,
        contactSourceUrl: input.sourceUrl?.trim() || null,
        contactComment: input.comment?.trim() || null,
        contactRegisteredAt: new Date(),
        contactRegisteredById: registeredById ?? null,
        // En manuellt, mänskligt verifierad uppgift räknas som granskad -
        // samma konvention som addManualBoardMember/addManualContact.
        verificationStatus: 'VERIFIED',
        reviewedAt: new Date(),
        reviewedById: registeredById ?? null,
      },
    });
  }

  async setBoardMemberVerificationStatus(
    id: string,
    status: 'VERIFIED' | 'REJECTED' | 'OUTDATED',
    reviewerUserId?: string,
    reason?: string,
  ) {
    const existing = await this.prisma.boardMember.findUnique({
      where: { id },
    });
    if (!existing)
      throw new NotFoundException(`Styrelseperson med id ${id} hittades inte.`);
    return this.prisma.boardMember.update({
      where: { id },
      data: {
        verificationStatus: status,
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
        // Motiveringen sätts BARA vid avvisning och rörs aldrig av andra
        // statusändringar - se BRF-016 §11 ("en mänsklig avvisnings-
        // motivering får aldrig skrivas över av en senare crawl").
        ...(status === 'REJECTED' && reason ? { rejectionReason: reason } : {}),
      },
    });
  }

  /**
   * BRF-049 DEL 3: VERIFIED-rader (och ENDAST VERIFIED, se
   * SINGLE_OCCUPANCY_ROLES-undantaget i board-apply-eligibility.ts) för
   * SAMMA brfId, kandidatens EGNA id uteslutet - den lista
   * `evaluateBoardMemberApplyState` behöver för att avgöra konflikt/
   * identisk/no-op.
   */
  private async fetchVerifiedBoardMemberSiblings(
    brfId: string,
    excludeId: string,
  ): Promise<BoardMemberApplySibling[]> {
    return this.prisma.boardMember.findMany({
      where: {
        brfId,
        id: { not: excludeId },
        documentId: null,
        verificationStatus: 'VERIFIED',
      },
      select: { id: true, name: true, role: true },
    });
  }

  /** Read-only - UI:t frågar detta för att veta OM "Applicera"-knappen ska visas, se DEL 6. */
  async evaluateBoardMemberApply(id: string) {
    const candidate = await this.prisma.boardMember.findUnique({
      where: { id },
    });
    if (!candidate)
      throw new NotFoundException(`Styrelseperson med id ${id} hittades inte.`);
    const siblings = await this.fetchVerifiedBoardMemberSiblings(
      candidate.brfId,
      id,
    );
    return evaluateBoardMemberApplyState(candidate, siblings);
  }

  /**
   * BRF-049 DEL 3: DEN faktiska apply-skrivningen. Transaktionell (läs +
   * omvärdera + skriv i EN transaktion - eligibiliteten kontrolleras ALLTID
   * om server-side här, oavsett vad frontend skickade, se DEL 3:s krav
   * "frontend skickar aldrig vilket namn/roll som ska skrivas") och
   * idempotent (ett andra anrop mot en redan applicerad rad är ett no-op,
   * kastar aldrig). `reviewerUserId` är `undefined` tills en riktig
   * autentisering finns (samma "ingen fejkad identitet"-princip som övriga
   * reviewedById/appliedById i systemet).
   */
  async applyBoardMember(id: string, reviewerUserId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.boardMember.findUnique({ where: { id } });
      if (!candidate) {
        throw new NotFoundException(
          `Styrelseperson med id ${id} hittades inte.`,
        );
      }
      if (candidate.appliedAt !== null) {
        // Idempotent - redan applicerad, ingen ny skrivning, inget fel.
        return { alreadyApplied: true, boardMember: candidate };
      }

      const siblings = await tx.boardMember.findMany({
        where: {
          brfId: candidate.brfId,
          id: { not: id },
          documentId: null,
          verificationStatus: 'VERIFIED',
        },
        select: { id: true, name: true, role: true },
      });
      const state = evaluateBoardMemberApplyState(candidate, siblings);
      if (!state.eligible) {
        throw new BadRequestException(
          `Kan inte appliceras (${state.category}) - se board-apply-eligibility.ts för villkoren.`,
        );
      }

      const updated = await tx.boardMember.update({
        where: { id },
        data: {
          appliedAt: new Date(),
          appliedById: reviewerUserId,
        },
      });
      return { alreadyApplied: false, boardMember: updated };
    });
  }

  async addManualContact(
    brfId: string,
    input: {
      email?: string;
      phone?: string;
      contactUrl?: string;
      // BRF-021C DEL 2/21: en administratör kan registrera vilken som helst
      // av de tre icke-personbundna kategorierna manuellt (personbunden
      // kontakt registreras via addManualBoardMember - se dess email/phone).
      category?: BrfContactCategory;
      role?: BoardRole;
      label?: string;
      managingAgentId?: string;
      agentType?: ManagingAgentContactType;
      contactPersonName?: string;
    },
  ) {
    const brf = await this.prisma.brf.findUnique({ where: { id: brfId } });
    if (!brf) throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);

    return this.prisma.brfContact.create({
      data: {
        brfId,
        email: input.email ?? null,
        phone: input.phone ?? null,
        contactUrl: input.contactUrl ?? null,
        category: input.category ?? BrfContactCategory.BRF_GENERAL,
        role: input.category === 'BOARD_ROLE' ? (input.role ?? null) : null,
        label: input.label ?? null,
        managingAgentId:
          input.category === 'MANAGING_AGENT'
            ? (input.managingAgentId ?? null)
            : null,
        agentType:
          input.category === 'MANAGING_AGENT'
            ? (input.agentType ?? null)
            : null,
        contactPersonName:
          input.category === 'MANAGING_AGENT'
            ? (input.contactPersonName ?? null)
            : null,
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: await this.getOrCreateManualSourceReference(),
      },
    });
  }

  async updateContact(
    id: string,
    input: {
      email?: string | null;
      phone?: string | null;
      contactUrl?: string | null;
      label?: string | null;
      contactPersonName?: string | null;
      agentType?: ManagingAgentContactType | null;
    },
  ) {
    const existing = await this.prisma.brfContact.findUnique({ where: { id } });
    if (!existing)
      throw new NotFoundException(`Kontaktuppgift med id ${id} hittades inte.`);
    return this.prisma.brfContact.update({ where: { id }, data: input });
  }

  async setContactVerificationStatus(
    id: string,
    status: 'VERIFIED' | 'REJECTED' | 'OUTDATED',
    reviewerUserId?: string,
    reason?: string,
  ) {
    const existing = await this.prisma.brfContact.findUnique({ where: { id } });
    if (!existing)
      throw new NotFoundException(`Kontaktuppgift med id ${id} hittades inte.`);
    return this.prisma.brfContact.update({
      where: { id },
      data: {
        verificationStatus: status,
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
        ...(status === 'REJECTED' && reason ? { rejectionReason: reason } : {}),
      },
    });
  }

  /** BRF-049 DEL 4: se motsvarande kommentar på fetchVerifiedBoardMemberSiblings. */
  private async fetchVerifiedContactSiblings(
    brfId: string,
    excludeId: string,
  ): Promise<ExistingVerifiedContact[]> {
    return this.prisma.brfContact.findMany({
      where: {
        brfId,
        id: { not: excludeId },
        documentId: null,
        verificationStatus: 'VERIFIED',
      },
      select: {
        id: true,
        category: true,
        role: true,
        managingAgentId: true,
        email: true,
        phone: true,
      },
    });
  }

  /** Read-only - UI:t frågar detta för att veta OM "Applicera"-knappen ska visas, se DEL 6. */
  async evaluateContactApply(id: string) {
    const candidate = await this.prisma.brfContact.findUnique({
      where: { id },
    });
    if (!candidate)
      throw new NotFoundException(`Kontaktuppgift med id ${id} hittades inte.`);
    const siblings = await this.fetchVerifiedContactSiblings(
      candidate.brfId,
      id,
    );
    return evaluateContactApplyState(candidate, siblings);
  }

  /** BRF-049 DEL 4: se motsvarande kommentar på applyBoardMember - samma transaktionella/idempotenta/server-omvärderande princip. */
  async applyContact(id: string, reviewerUserId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.brfContact.findUnique({ where: { id } });
      if (!candidate) {
        throw new NotFoundException(
          `Kontaktuppgift med id ${id} hittades inte.`,
        );
      }
      if (candidate.appliedAt !== null) {
        return { alreadyApplied: true, contact: candidate };
      }

      const siblings = await tx.brfContact.findMany({
        where: {
          brfId: candidate.brfId,
          id: { not: id },
          documentId: null,
          verificationStatus: 'VERIFIED',
        },
        select: {
          id: true,
          category: true,
          role: true,
          managingAgentId: true,
          email: true,
          phone: true,
        },
      });
      const state = evaluateContactApplyState(candidate, siblings);
      if (!state.eligible) {
        throw new BadRequestException(
          `Kan inte appliceras (${state.category}) - se board-apply-eligibility.ts för villkoren.`,
        );
      }

      const updated = await tx.brfContact.update({
        where: { id },
        data: {
          appliedAt: new Date(),
          appliedById: reviewerUserId,
        },
      });
      return { alreadyApplied: false, contact: updated };
    });
  }

  /**
   * En enda delad Source (type=MANUAL_ENTRY) återanvänds för alla manuella
   * poster istället för att skapa en ny rad per manuellt tillägg - det finns
   * inget nytt "fynd" att spåra proveniens för, bara "en människa skrev in
   * detta". Skapas lazy, en gång.
   */
  private async getOrCreateManualSourceReference(): Promise<string> {
    const MANUAL_SOURCE_DESCRIPTION =
      'Manuellt registrerad styrelse-/kontaktuppgift';
    const existing = await this.prisma.source.findFirst({
      where: { type: 'MANUAL_ENTRY', description: MANUAL_SOURCE_DESCRIPTION },
      include: { references: { take: 1 } },
    });
    if (existing?.references[0]) return existing.references[0].id;

    const source = await this.prisma.source.create({
      data: {
        type: 'MANUAL_ENTRY',
        description: MANUAL_SOURCE_DESCRIPTION,
        capturedAt: new Date(),
        reliability: 'HIGH',
      },
    });
    const reference = await this.prisma.sourceReference.create({
      data: { sourceId: source.id },
    });
    return reference.id;
  }

  // -------------------------------------------------------------------
  // Automatisk sökning i redan verifierade källor
  // -------------------------------------------------------------------

  private async searchCandidate(
    brf: BrfForBoardContactSearch,
    candidate: ExternalSourceCandidate,
    touchedBoardMemberIds: Set<string>,
    touchedContactIds: Set<string>,
  ): Promise<{
    boardMembersFound: number;
    contactsFound: number;
    seedFetchFailed: boolean;
  }> {
    const seed = await this.fetchPage(candidate.url);
    if (!seed) {
      return { boardMembersFound: 0, contactsFound: 0, seedFetchFailed: true };
    }

    const pages: FetchedPage[] = [seed];
    const seedContent = parsePageContent(seed.html, seed.url);
    let siteHostname = candidate.domain;
    try {
      siteHostname = new URL(seed.url).hostname;
    } catch {
      // behåll candidate.domain
    }
    const followLinks = findBoardContactLinks(
      seedContent.links,
      siteHostname,
    ).slice(0, MAX_PAGES_TO_FOLLOW);
    for (const link of followLinks) {
      const fetched = await this.fetchPage(link.href);
      if (fetched) pages.push(fetched);
    }

    let boardMembersFound = 0;
    let contactsFound = 0;
    const reliability = candidate.kind === 'BRF_WEBSITE' ? 'HIGH' : 'MEDIUM';
    // BRF-021C DEL 12/28: en MANAGER_PAGE-källa beskriver FÖRVALTAREN, inte
    // styrelsen - ingen styrelseextraktion körs alls här, och SAMTLIGA
    // kontaktfynd taggas ovillkorligt MANAGING_AGENT nedan (aldrig
    // BRF_GENERAL/BOARD_ROLE), oavsett vad lokaldelen annars antyder.
    const isManagerPage = candidate.kind === 'MANAGER_PAGE';

    for (const page of pages) {
      const content = parsePageContent(page.html, page.url);
      const members = isManagerPage ? [] : extractBoardMembers(content.blocks);
      // BRF-049 DEL 2: klassificerad från SAMMA sidtext som fyndet, en gång
      // per sida - permanent fix på BRF-047/048:s dokumenterade begränsning
      // (preflight-rapportens `hasRecencySignal` byggde på en SEPARAT, färsk
      // ombhämtning av startsidan, inte nödvändigtvis samma sida som fyndet).
      const recencyLevel = classifyRecencyLevel(content.pageText);

      // DEL 8: e-post/telefon som redan kopplats till EN person ska inte
      // ÄVEN läggas till som en separat, oklassificerad BRF-kontakt.
      const personEmails = new Set(
        members
          .map((m) => (m.email ? normalizeEmailForComparison(m.email) : null))
          .filter((v): v is string => v !== null),
      );
      const personPhones = new Set(
        members
          .map((m) => (m.phone ? normalizePhoneForComparison(m.phone) : null))
          .filter((v): v is string => v !== null),
      );

      const contactCandidates = this.classifyPageContacts(
        content,
        page,
        isManagerPage,
        personEmails,
        personPhones,
      );

      if (members.length === 0 && contactCandidates.length === 0) {
        if (!isManagerPage) {
          await this.registerAnnualReportCandidates(
            brf,
            content.links,
            page.url,
          );
        }
        continue;
      }

      const { sourceReferenceId } = await createWebCrawlSource(this.prisma, {
        url: page.url,
        fetchedAt: new Date(),
        excerpt: content.title ?? page.url,
        reliability,
      });

      // BRF-047 DEL 4: REVISOR/VALBEREDNING är ALDRIG en giltig roll för en
      // BoardMember ("styrelsemedlem") - en revisor eller en
      // valberedningsledamot sitter uttryckligen INTE i styrelsen. Samma
      // uteslutning fanns redan, uttryckligen kommenterad och
      // regressionstestad, i annual-report-board-extractor.ts
      // (`withoutRevisor`) - men saknades här, vilket precisionsrevisionen
      // hittade som två verkliga, bekräftade rader (Faxefjäll/Backgård,
      // Grimberget/Forsström). `personEmails`/`personPhones` ovan byggs
      // MEDVETET på den OFILTRERADE `members`-listan (deras kontaktuppgift
      // ska ändå inte hamna som en separat, oklassificerad BRF-kontakt).
      const boardMembersToStore = members.filter(
        (m) =>
          m.role !== BoardRole.REVISOR && m.role !== BoardRole.VALBEREDNING,
      );
      for (const member of boardMembersToStore) {
        const { id, isNew } = await this.upsertBoardMember(
          brf.id,
          candidate.id,
          sourceReferenceId,
          member,
          recencyLevel,
        );
        touchedBoardMemberIds.add(id);
        if (isNew) boardMembersFound += 1;
      }

      for (const contact of contactCandidates) {
        const { id, isNew } = await this.upsertContact(
          brf.id,
          candidate.id,
          sourceReferenceId,
          {
            ...contact,
            managingAgentId: isManagerPage ? brf.managingAgentId : null,
          },
          recencyLevel,
        );
        touchedContactIds.add(id);
        if (isNew) contactsFound += 1;
      }

      if (!isManagerPage) {
        await this.registerAnnualReportCandidates(brf, content.links, page.url);
      }
    }

    return { boardMembersFound, contactsFound, seedFetchFailed: false };
  }

  /**
   * BRF-021C DEL 8/9/10/12: klassificerar ALLA distinkta e-postadresser/
   * telefonnummer/ev. kontaktformulär på EN redan hämtad sida till rätt
   * BrfContactCategory. `isManagerPage` tvingar ALLTID MANAGING_AGENT
   * (DEL 28 - en förvaltarsida beskriver aldrig styrelsen).
   */
  private classifyPageContacts(
    content: ReturnType<typeof parsePageContent>,
    page: FetchedPage,
    isManagerPage: boolean,
    personEmails: Set<string>,
    personPhones: Set<string>,
  ): ContactUpsertInput[] {
    const results: ContactUpsertInput[] = [];
    const agentType = isManagerPage
      ? detectManagingAgentType(content.pageText)
      : null;
    const contactPersonName = isManagerPage
      ? detectManagingAgentContactPerson(content.blocks)
      : null;

    for (const candidate of extractAllEmails(content)) {
      if (personEmails.has(normalizeEmailForComparison(candidate.value))) {
        continue;
      }
      const classification = isManagerPage
        ? null
        : classifyEmailAddress(candidate.value);
      results.push({
        email: candidate.value,
        phone: null,
        contactUrl: page.url,
        category: isManagerPage
          ? BrfContactCategory.MANAGING_AGENT
          : classification?.category === 'ROLE'
            ? BrfContactCategory.BOARD_ROLE
            : BrfContactCategory.BRF_GENERAL,
        role:
          !isManagerPage && classification?.category === 'ROLE'
            ? classification.role
            : null,
        label: null,
        agentType,
        contactPersonName,
      });
    }

    for (const candidate of extractAllPhones(content)) {
      if (personPhones.has(normalizePhoneForComparison(candidate.value))) {
        continue;
      }
      const classification = isManagerPage
        ? null
        : classifyPhoneByNearbyText(candidate.nearbyText ?? '');
      results.push({
        email: null,
        phone: candidate.value,
        contactUrl: page.url,
        category: isManagerPage
          ? BrfContactCategory.MANAGING_AGENT
          : classification?.category === 'ROLE'
            ? BrfContactCategory.BOARD_ROLE
            : BrfContactCategory.BRF_GENERAL,
        role:
          !isManagerPage && classification?.category === 'ROLE'
            ? classification.role
            : null,
        label: null,
        agentType,
        contactPersonName,
      });
    }

    if (looksLikeContactFormPage(page.html, page.url, content.title)) {
      results.push({
        email: null,
        phone: null,
        contactUrl: page.url,
        category: isManagerPage
          ? BrfContactCategory.MANAGING_AGENT
          : BrfContactCategory.BRF_GENERAL,
        role: null,
        label: 'Kontaktformulär',
        agentType,
        contactPersonName,
      });
    }

    return results;
  }

  private async fetchPage(url: string): Promise<FetchedPage | null> {
    try {
      const parsed = parseAllowedUrl(url);
      const robots = await fetchRobotsRules(
        this.safeHttp,
        new URL(parsed.origin),
      );
      if (!robots.isAllowed(parsed.pathname)) return null;

      const res = await this.safeHttp.fetch(url, {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      return { url: res.finalUrl, html: res.body.toString('utf-8') };
    } catch (err) {
      const message =
        err instanceof SafeFetchError
          ? `${err.reason}: ${err.message}`
          : (err as Error).message;
      this.logger.warn(`Kunde inte hämta ${url}: ${message}`);
      return null;
    }
  }

  private async upsertBoardMember(
    brfId: string,
    candidateId: string,
    sourceReferenceId: string,
    member: ExtractedBoardMember,
    recencyLevel: RecencyLevel,
  ): Promise<{ id: string; isNew: boolean }> {
    // BRF-048 DEL 12: ALLVARLIG, verklig, bekräftad bugg hittad under
    // precisionsaudit - denna matchning saknade `documentId: null`, vilket
    // gjorde att en webbcrawl-uppdatering kunde träffa och SKRIVA ÖVER en
    // HISTORISK (årsredovisnings-sourcad, documentId !== null) rad om namn+
    // roll råkade sammanfalla (t.ex. samma ordförande nämnd både i en
    // årsredovisning och på webben). Detta bröt mot CLAUDE.md §11:s
    // spårbarhetskrav (raden fick webbens `sourceReferenceId`/
    // `externalSourceCandidateId` - dess ANNUAL_REPORT-proveniens gick
    // förlorad) och §20:s "historik ska bevaras". 43 verkliga rader
    // bekräftat drabbade, återställda via en ren omkörning av den redan
    // korrekta `BoardExtractionService.runForDocument()` (se sprintrapporten
    // BRF-048 DEL 12) - dess EGEN matchningsnyckel inkluderar redan
    // `documentId` korrekt och skrev tillbaka rätt proveniens.
    const existing = await this.prisma.boardMember.findFirst({
      where: {
        brfId,
        documentId: null,
        role: member.role,
        name: { equals: member.name, mode: 'insensitive' },
      },
    });
    if (existing) {
      // Samma person/uppdrag observerat igen - uppdatera INTE namnet (det
      // gör en ny rad, se filkommentaren i schema.prisma), bara att den
      // fortfarande är aktuell. E-post/telefon uppdateras ENDAST om denna
      // körning faktiskt hittade ett nytt, samlokaliserat värde (DEL 8) -
      // en körning som inte hittar något raderar ALDRIG ett tidigare känt
      // värde (DEL 16 - ingen destruktiv "senaste vinner"-radering).
      const updated = await this.prisma.boardMember.update({
        where: { id: existing.id },
        data: {
          lastObservedAt: new Date(),
          sourceReferenceId,
          externalSourceCandidateId: candidateId,
          roleSourceText: member.roleSourceText,
          email: member.email ?? existing.email,
          phone: member.phone ?? existing.phone,
          // BRF-142 STEG 4/18: sätt ENDAST metoden om den ännu är okänd (null)
          // OCH crawlen faktiskt hittade ett kontaktvärde - skriver ALDRIG
          // över en redan satt metod (t.ex. en tidigare MANUAL_EXTERNAL_LOOKUP
          // via "Lägg till kontakt", STEG 12) bara för att en efterföljande
          // automatisk crawl råkar köras igen.
          contactMethod:
            existing.contactMethod === null && (member.email || member.phone)
              ? 'AUTOMATIC_PUBLIC_ROLE_SOURCE'
              : existing.contactMethod,
          // BRF-049 DEL 2: alltid uppdaterad, precis som lastObservedAt -
          // reflekterar "vad SENASTE crawlen faktiskt såg", oavsett status.
          // Rör ALDRIG appliedAt/appliedById (apply är ett separat, en gång
          // fattat mänskligt beslut - se board-apply-eligibility.ts).
          recencyLevel,
          // Ett tidigare inaktuellt/avvisat fynd som observeras igen är per
          // definition åter bekräftat närvarande - men rör ALDRIG en redan
          // mänskligt VERIFIED-granskad rad (den kräver ingen ombekräftelse).
          verificationStatus:
            existing.verificationStatus === 'OUTDATED'
              ? 'UNVERIFIED'
              : existing.verificationStatus,
        },
      });
      return { id: updated.id, isNew: false };
    }

    const created = await this.prisma.boardMember.create({
      data: {
        brfId,
        name: member.name,
        role: member.role,
        // BRF-142 STEG 2: beräknad EN gång vid skapande - namnet ändras
        // aldrig på en befintlig rad (se kommentaren ovan), så personKey
        // behöver aldrig räknas om.
        personKey: computePersonKey(member.name),
        roleSourceText: member.roleSourceText,
        email: member.email ?? null,
        phone: member.phone ?? null,
        // BRF-142 STEG 4/18: satt ENDAST när ett faktiskt kontaktvärde
        // hittades - en ren namn+roll-rad utan telefon/e-post har ingen
        // meningsfull kontaktmetod att visa.
        contactMethod:
          member.email || member.phone ? 'AUTOMATIC_PUBLIC_ROLE_SOURCE' : null,
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        recencyLevel,
        sourceReferenceId,
        externalSourceCandidateId: candidateId,
      },
    });
    return { id: created.id, isNew: true };
  }

  /**
   * BRF-021C DEL 15: dedupliceringen jämförs på NORMALISERADE värden
   * (e-post lowercase, telefon siffror-only) - originalvärdet i `contact`
   * skrivs ALLTID oförändrat till raden. Poster utan e-post/telefon (rena
   * kontaktformulär/URL-fynd, DEL 10) deduplicerar istället på normaliserad
   * URL. `category` (+ `role`/`managingAgentId` där relevanta) avgränsar
   * ALLTID sökningen FÖRST - en rollbaserad kontakt och en allmän kontakt
   * med samma e-post ska aldrig kunna slås ihop till en rad.
   */
  private async upsertContact(
    brfId: string,
    candidateId: string,
    sourceReferenceId: string,
    contact: ContactUpsertInput & { managingAgentId: string | null },
    recencyLevel: RecencyLevel,
  ): Promise<{ id: string; isNew: boolean }> {
    // BRF-048 DEL 12: samma `documentId: null`-fix som upsertBoardMember
    // ovan - samma risk fanns här (0 verkligt drabbade rader hittades vid
    // revisionen, men koden hade samma latenta fel).
    const sameCategoryContacts = await this.prisma.brfContact.findMany({
      where: { brfId, documentId: null, category: contact.category },
    });

    const normEmail = contact.email
      ? normalizeEmailForComparison(contact.email)
      : null;
    const normPhone = contact.phone
      ? normalizePhoneForComparison(contact.phone)
      : null;
    const normUrl = contact.contactUrl
      ? normalizeUrl(contact.contactUrl)
      : null;

    const existing = sameCategoryContacts.find((c) => {
      if (contact.category === 'BOARD_ROLE' && c.role !== contact.role) {
        return false;
      }
      if (
        contact.category === 'MANAGING_AGENT' &&
        c.managingAgentId !== contact.managingAgentId
      ) {
        return false;
      }
      if (normEmail !== null || normPhone !== null) {
        const cEmail = c.email ? normalizeEmailForComparison(c.email) : null;
        const cPhone = c.phone ? normalizePhoneForComparison(c.phone) : null;
        return cEmail === normEmail && cPhone === normPhone;
      }
      // Inget e-post/telefon (kontaktformulär) - dedupa på URL istället.
      const cUrl = c.contactUrl ? normalizeUrl(c.contactUrl) : null;
      return normUrl !== null && cUrl === normUrl;
    });

    if (existing) {
      const updated = await this.prisma.brfContact.update({
        where: { id: existing.id },
        data: {
          lastObservedAt: new Date(),
          sourceReferenceId,
          externalSourceCandidateId: candidateId,
          contactUrl: contact.contactUrl ?? existing.contactUrl,
          label: contact.label ?? existing.label,
          agentType: contact.agentType ?? existing.agentType,
          contactPersonName:
            contact.contactPersonName ?? existing.contactPersonName,
          // BRF-049 DEL 2: se motsvarande kommentar i upsertBoardMember.
          recencyLevel,
          verificationStatus:
            existing.verificationStatus === 'OUTDATED'
              ? 'UNVERIFIED'
              : existing.verificationStatus,
        },
      });
      return { id: updated.id, isNew: false };
    }

    const created = await this.prisma.brfContact.create({
      data: {
        brfId,
        email: contact.email,
        phone: contact.phone,
        contactUrl: contact.contactUrl,
        category: contact.category,
        role: contact.role,
        label: contact.label,
        managingAgentId: contact.managingAgentId,
        agentType: contact.agentType,
        contactPersonName: contact.contactPersonName,
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        recencyLevel,
        sourceReferenceId,
        externalSourceCandidateId: candidateId,
      },
    });
    return { id: created.id, isNew: true };
  }

  /**
   * Årsredovisningar: registrerar dokumentkandidaten i det BEFINTLIGA
   * DocumentCandidate-flödet (samma tabell/poängsättning/evidens som
   * document-discovery), utan att duplicera Document/DocumentText/OCR-
   * arkitekturen. Ingen automatisk import - en människa godkänner precis
   * som för alla andra dokumentkandidater (BRF-004).
   */
  private async registerAnnualReportCandidates(
    brf: BrfForBoardContactSearch,
    links: PageLink[],
    pageUrl: string,
  ): Promise<void> {
    for (const link of links) {
      if (!link.href.toLowerCase().endsWith('.pdf')) continue;
      const fileName = fileNameFromUrl(link.href);
      if (!containsAnnualReportKeyword(`${link.text} ${fileName}`)) continue;

      const scoring = scoreCandidate({
        brfName: brf.name,
        organisationNumber: brf.organisationNumber,
        linkText: link.text,
        fileName,
        pageTitle: '',
        pageTextSnippet: '',
        isOwnBrfDomain: false,
      });
      const evidence = dedupeEvidence(
        buildPageEvidence({
          hasOrgNumberOnPage: scoring.hasOrgNumberOnPage,
          hasBrfNameOnPage: scoring.hasBrfNameOnPage,
          isOwnBrfDomain: false,
          suggestedDocumentType: scoring.suggestedDocumentType,
          suggestedFiscalYear: scoring.suggestedFiscalYear,
        }),
      );
      const identityConfidence = computeIdentityConfidence(evidence);

      let domain = '';
      try {
        domain = new URL(link.href).hostname;
      } catch {
        continue;
      }

      // BRF-031 DEL 2: samma atomicitetsgaranti som
      // DocumentDiscoveryService.upsertCandidate()/addManualCandidate() -
      // kandidat-upsert och evidensskrivning fick tidigare aldrig avbrytas
      // ihop, vilket kunde lämna en HIGH/VERY_HIGH-klassad rad utan
      // evidens.
      await this.prisma.$transaction(async (tx) => {
        const candidate = await tx.documentCandidate.upsert({
          where: { brfId_url: { brfId: brf.id, url: link.href } },
          create: {
            brfId: brf.id,
            url: link.href,
            sourcePageUrl: pageUrl,
            sourceDomain: domain,
            discoveredFileName: fileName,
            suggestedDocumentType: scoring.suggestedDocumentType,
            suggestedFiscalYear: scoring.suggestedFiscalYear,
            title: link.text || fileName,
            discoveryMethod: DiscoveryMethod.OTHER,
            relevanceScore: scoring.score,
            notes: `Hittad via "Sök styrelse & kontakt". ${scoring.reasons.join(' ')}`,
            identityConfidence,
          },
          update: {
            discoveredAt: new Date(),
            sourcePageUrl: pageUrl,
            suggestedDocumentType: scoring.suggestedDocumentType ?? null,
            suggestedFiscalYear: scoring.suggestedFiscalYear ?? null,
            relevanceScore: scoring.score,
            identityConfidence,
          },
        });

        await tx.documentCandidateEvidence.deleteMany({
          where: { candidateId: candidate.id },
        });
        if (evidence.length > 0) {
          await tx.documentCandidateEvidence.createMany({
            data: evidence.map((e) => ({
              candidateId: candidate.id,
              type: e.type,
              detail: e.detail,
            })),
          });
        }
      });
    }
  }
}

function fileNameFromUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const segments = url.pathname.split('/').filter(Boolean);
    return segments.length > 0
      ? decodeURIComponent(segments[segments.length - 1])
      : 'dokument.pdf';
  } catch {
    return 'dokument.pdf';
  }
}
