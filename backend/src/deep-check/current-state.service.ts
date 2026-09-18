import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * BRF-100 DEL 4/10: CURRENT_STATE - vad portalen redan vet om en BRF, läst
 * INNAN några externa anrop görs.
 *
 * Detta är referenstillståndet som varje ny observation jämförs mot (DEL 30).
 * Att läsa det först är inte en optimering utan en förutsättning: utan en
 * fryst "före"-bild går det inte att avgöra om ett fynd är nytt, oförändrat
 * eller motsägande.
 *
 * REN LÄSNING - denna tjänst skriver aldrig något.
 */

export interface CurrentStateSource {
  id: string;
  type: string;
  url: string | null;
  discoveryPageUrl: string | null;
  capturedAt: Date | null;
}

export interface CurrentStateDocument {
  id: string;
  documentType: string;
  fiscalYear: number | null;
  originalFilename: string | null;
  fileHash: string | null;
  status: string;
  sourceUrl: string | null;
}

export interface CurrentStateTelecom {
  agreementId: string;
  status: string;
  startDate: Date | null;
  endDate: Date | null;
  services: {
    id: string;
    serviceType: string;
    supplierName: string | null;
    speedDown: number | null;
    speedUp: number | null;
    groupAgreement: boolean | null;
    validFrom: Date | null;
    validTo: Date | null;
  }[];
}

export interface DeepCheckCurrentState {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  website: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCity: string | null;

  sources: CurrentStateSource[];
  sourceReferenceCount: number;
  fieldEvidenceCount: number;
  externalSourceCandidates: {
    id: string;
    kind: string;
    status: string;
    url: string;
    lastCrawledAt: Date | null;
  }[];
  documentCandidates: {
    id: string;
    url: string;
    status: string;
    suggestedFiscalYear: number | null;
  }[];
  documents: CurrentStateDocument[];
  documentTextPageCount: number;
  extractedFindingCount: number;
  boardMembers: {
    id: string;
    name: string;
    role: string;
    documentId: string | null;
    verificationStatus: string;
  }[];
  contacts: {
    id: string;
    category: string;
    value: string;
    documentId: string | null;
    verificationStatus: string;
  }[];
  telecom: CurrentStateTelecom[];
  priceRecordCount: number;

  /** DEL 17: senaste kända räkenskapsår bland importerade årsredovisningar. */
  latestAnnualReportFiscalYear: number | null;
  knownAnnualReportFiscalYears: number[];
  /** DEL 33: föregående slutförda Deep Check för samma BRF, om någon. */
  previousDeepCheckAt: Date | null;
  previousDeepCheckRunId: string | null;

  capturedAt: Date;
}

@Injectable()
export class DeepCheckCurrentStateService {
  constructor(private readonly prisma: PrismaService) {}

  async capture(brfId: string): Promise<DeepCheckCurrentState | null> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
        website: true,
        correspondenceStreet: true,
        correspondencePostalCity: true,
      },
    });
    if (!brf) return null;

    const [
      sourceReferences,
      fieldEvidenceCount,
      externalSourceCandidates,
      documentCandidates,
      documents,
      documentTextPageCount,
      extractedFindingCount,
      boardMembers,
      contacts,
      agreements,
      priceRecordCount,
      previousRun,
    ] = await Promise.all([
      this.prisma.sourceReference.findMany({
        where: { brfFieldEvidences: { some: { brfId } } },
        select: {
          id: true,
          source: {
            select: {
              id: true,
              type: true,
              url: true,
              discoveryPageUrl: true,
              capturedAt: true,
            },
          },
        },
        take: 200,
      }),
      this.prisma.brfFieldEvidence.count({ where: { brfId } }),
      this.prisma.externalSourceCandidate.findMany({
        where: { brfId },
        select: {
          id: true,
          kind: true,
          status: true,
          url: true,
          lastCrawledAt: true,
        },
      }),
      this.prisma.documentCandidate.findMany({
        where: { brfId },
        select: {
          id: true,
          url: true,
          status: true,
          suggestedFiscalYear: true,
        },
      }),
      this.prisma.document.findMany({
        where: { brfId },
        select: {
          id: true,
          documentType: true,
          fiscalYear: true,
          originalFileName: true,
          fileHash: true,
          status: true,
          sourceId: true,
          source: { select: { url: true } },
        },
      }),
      this.prisma.documentText.count({ where: { document: { brfId } } }),
      this.prisma.extractedFinding.count({ where: { brfId } }),
      this.prisma.boardMember.findMany({
        where: { brfId },
        select: {
          id: true,
          name: true,
          role: true,
          documentId: true,
          verificationStatus: true,
        },
      }),
      this.prisma.brfContact.findMany({
        where: { brfId },
        select: {
          id: true,
          category: true,
          label: true,
          email: true,
          phone: true,
          contactUrl: true,
          documentId: true,
          verificationStatus: true,
        },
      }),
      this.prisma.agreement.findMany({
        where: { brfId },
        select: {
          id: true,
          status: true,
          startDate: true,
          endDate: true,
          services: {
            select: {
              id: true,
              serviceType: true,
              speedDownMbps: true,
              speedUpMbps: true,
              groupAgreement: true,
              validFrom: true,
              validTo: true,
              supplier: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.priceRecord.count({
        where: {
          OR: [
            { agreement: { brfId } },
            { agreementService: { agreement: { brfId } } },
          ],
        },
      }),
      this.prisma.brfDeepCheckRun.findFirst({
        where: { brfId, status: { in: ['COMPLETED', 'PARTIAL'] } },
        orderBy: { completedAt: 'desc' },
        select: { id: true, completedAt: true },
      }),
    ]);

    const sourceById = new Map<string, CurrentStateSource>();
    for (const ref of sourceReferences) {
      if (ref.source) sourceById.set(ref.source.id, ref.source);
    }

    const annualReportYears = documents
      .filter(
        (d) => d.documentType === 'ANNUAL_REPORT' && d.fiscalYear !== null,
      )
      .map((d) => d.fiscalYear as number);

    return {
      brfId: brf.id,
      name: brf.name,
      organisationNumber: brf.organisationNumber,
      municipality: brf.municipality,
      website: brf.website,
      correspondenceStreet: brf.correspondenceStreet,
      correspondencePostalCity: brf.correspondencePostalCity,

      sources: [...sourceById.values()],
      sourceReferenceCount: sourceReferences.length,
      fieldEvidenceCount,
      externalSourceCandidates,
      documentCandidates,
      documents: documents.map((d) => ({
        id: d.id,
        documentType: d.documentType,
        fiscalYear: d.fiscalYear,
        originalFilename: d.originalFileName,
        fileHash: d.fileHash,
        status: d.status,
        sourceUrl: d.source?.url ?? null,
      })),
      documentTextPageCount,
      extractedFindingCount,
      boardMembers,
      contacts: contacts.map((c) => ({
        id: c.id,
        category: c.category,
        // BrfContact bär värdet i ett av flera typade fält - Deep Check visar
        // det första som faktiskt är satt, aldrig en gissad sammanslagning.
        value: c.email ?? c.phone ?? c.contactUrl ?? c.label ?? '',
        documentId: c.documentId,
        verificationStatus: c.verificationStatus,
      })),
      telecom: agreements.map((a) => ({
        agreementId: a.id,
        status: a.status,
        startDate: a.startDate,
        endDate: a.endDate,
        services: a.services.map((s) => ({
          id: s.id,
          serviceType: s.serviceType,
          supplierName: s.supplier?.name ?? null,
          speedDown: s.speedDownMbps,
          speedUp: s.speedUpMbps,
          groupAgreement: s.groupAgreement,
          validFrom: s.validFrom,
          validTo: s.validTo,
        })),
      })),
      priceRecordCount,

      latestAnnualReportFiscalYear:
        annualReportYears.length > 0 ? Math.max(...annualReportYears) : null,
      knownAnnualReportFiscalYears: [...new Set(annualReportYears)].sort(
        (a, b) => b - a,
      ),
      previousDeepCheckAt: previousRun?.completedAt ?? null,
      previousDeepCheckRunId: previousRun?.id ?? null,

      capturedAt: new Date(),
    };
  }
}
