import { Injectable, Logger, NotFoundException } from '@nestjs/common';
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
import { parsePageContent, PageLink } from './page-content-parser';
import { extractGenericFields } from './generic-field-extractor';
import {
  ExtractedBoardMember,
  extractBoardMembers,
  findBoardContactLinks,
} from './board-contact-extractor';
import { createWebCrawlSource } from './provenance/external-source-source';
import { computeBoardMemberConflicts } from './board-conflict';
import {
  BoardRole,
  DiscoveryMethod,
  ExternalSourceCandidate,
  Prisma,
  VerificationStatus,
} from '../../generated/prisma/client';

const REVIEW_INCLUDE = {
  brf: { select: { name: true } },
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
): BoardContactReviewItem {
  return {
    id: m.id,
    type: 'BOARD_MEMBER',
    brfId: m.brfId,
    brfName: m.brf.name,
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
  };
}

function toContactReviewItem(c: BrfContactForReview): BoardContactReviewItem {
  return {
    id: c.id,
    type: 'BRF_CONTACT',
    brfId: c.brfId,
    brfName: c.brf.name,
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
      select: { id: true, name: true, organisationNumber: true },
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

      for (const candidate of verifiedCandidates) {
        try {
          const result = await this.searchCandidate(brf, candidate);
          boardMembersFound += result.boardMembersFound;
          contactsFound += result.contactsFound;
        } catch (err) {
          // En källas fel ska inte stoppa sökningen i övriga källor.
          this.logger.warn(
            `Styrelse-/kontaktsökning misslyckades för källa ${candidate.url}: ${(err as Error).message}`,
          );
        }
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

  async listForBrf(brfId: string) {
    const [boardMembers, contacts] = await Promise.all([
      this.prisma.boardMember.findMany({
        where: { brfId },
        orderBy: [{ role: 'asc' }, { lastObservedAt: 'desc' }],
      }),
      this.prisma.brfContact.findMany({
        where: { brfId },
        orderBy: { lastObservedAt: 'desc' },
      }),
    ]);
    const conflictedIds = computeBoardMemberConflicts(boardMembers);
    return {
      boardMembers: boardMembers.map((m) => ({
        ...m,
        hasConflict: conflictedIds.has(m.id),
      })),
      contacts,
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
    const boardWhere: Prisma.BoardMemberWhereInput = {
      ...(filters.brfId ? { brfId: filters.brfId } : {}),
      ...(filters.role ? { role: filters.role } : {}),
    };
    const contactWhere: Prisma.BrfContactWhereInput = {
      ...(filters.brfId ? { brfId: filters.brfId } : {}),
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

    const conflictedIds = computeBoardMemberConflicts(allBoardMembers);

    let items: BoardContactReviewItem[] = [
      ...allBoardMembers.map((m) =>
        toBoardMemberReviewItem(m, conflictedIds.has(m.id)),
      ),
      ...allContacts.map((c) => toContactReviewItem(c)),
    ];

    if (filters.status)
      items = items.filter((i) => i.verificationStatus === filters.status);
    if (filters.conflictOnly) items = items.filter((i) => i.hasConflict);
    if (filters.sourceDomain)
      items = items.filter((i) => i.sourceDomain === filters.sourceDomain);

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
        email: input.email ?? null,
        phone: input.phone ?? null,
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
    return this.prisma.boardMember.update({ where: { id }, data: input });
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

  async addManualContact(
    brfId: string,
    input: { email?: string; phone?: string; contactUrl?: string },
  ) {
    const brf = await this.prisma.brf.findUnique({ where: { id: brfId } });
    if (!brf) throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);

    return this.prisma.brfContact.create({
      data: {
        brfId,
        email: input.email ?? null,
        phone: input.phone ?? null,
        contactUrl: input.contactUrl ?? null,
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
  ): Promise<{ boardMembersFound: number; contactsFound: number }> {
    const seed = await this.fetchPage(candidate.url);
    if (!seed) return { boardMembersFound: 0, contactsFound: 0 };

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

    for (const page of pages) {
      const content = parsePageContent(page.html, page.url);
      const members = extractBoardMembers(content.blocks);
      const genericFields = extractGenericFields(content);
      const email =
        genericFields.find((f) => f.fieldName === 'EMAIL')?.rawValue ?? null;
      const phone =
        genericFields.find((f) => f.fieldName === 'PHONE')?.rawValue ?? null;

      if (members.length > 0 || email || phone) {
        const { sourceReferenceId } = await createWebCrawlSource(this.prisma, {
          url: page.url,
          fetchedAt: new Date(),
          excerpt: content.title ?? page.url,
          reliability,
        });

        for (const member of members) {
          const isNew = await this.upsertBoardMember(
            brf.id,
            candidate.id,
            sourceReferenceId,
            member,
          );
          if (isNew) boardMembersFound += 1;
        }
        if (email || phone) {
          const isNew = await this.upsertContact(
            brf.id,
            candidate.id,
            sourceReferenceId,
            {
              email,
              phone,
              contactUrl: page.url,
            },
          );
          if (isNew) contactsFound += 1;
        }
      }

      await this.registerAnnualReportCandidates(brf, content.links, page.url);
    }

    return { boardMembersFound, contactsFound };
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
  ): Promise<boolean> {
    const existing = await this.prisma.boardMember.findFirst({
      where: {
        brfId,
        role: member.role,
        name: { equals: member.name, mode: 'insensitive' },
      },
    });
    if (existing) {
      // Samma person/uppdrag observerat igen - uppdatera INTE namnet (det
      // gör en ny rad, se filkommentaren i schema.prisma), bara att den
      // fortfarande är aktuell.
      await this.prisma.boardMember.update({
        where: { id: existing.id },
        data: {
          lastObservedAt: new Date(),
          sourceReferenceId,
          externalSourceCandidateId: candidateId,
          roleSourceText: member.roleSourceText,
        },
      });
      return false;
    }

    await this.prisma.boardMember.create({
      data: {
        brfId,
        name: member.name,
        role: member.role,
        roleSourceText: member.roleSourceText,
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId,
        externalSourceCandidateId: candidateId,
      },
    });
    return true;
  }

  private async upsertContact(
    brfId: string,
    candidateId: string,
    sourceReferenceId: string,
    contact: { email: string | null; phone: string | null; contactUrl: string },
  ): Promise<boolean> {
    const existing = await this.prisma.brfContact.findFirst({
      where: { brfId, email: contact.email, phone: contact.phone },
    });
    if (existing) {
      await this.prisma.brfContact.update({
        where: { id: existing.id },
        data: {
          lastObservedAt: new Date(),
          sourceReferenceId,
          externalSourceCandidateId: candidateId,
          contactUrl: contact.contactUrl,
        },
      });
      return false;
    }

    await this.prisma.brfContact.create({
      data: {
        brfId,
        email: contact.email,
        phone: contact.phone,
        contactUrl: contact.contactUrl,
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId,
        externalSourceCandidateId: candidateId,
      },
    });
    return true;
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

      const candidate = await this.prisma.documentCandidate.upsert({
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

      await this.prisma.documentCandidateEvidence.deleteMany({
        where: { candidateId: candidate.id },
      });
      if (evidence.length > 0) {
        await this.prisma.documentCandidateEvidence.createMany({
          data: evidence.map((e) => ({
            candidateId: candidate.id,
            type: e.type,
            detail: e.detail,
          })),
        });
      }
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
