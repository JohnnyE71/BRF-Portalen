import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BoardRole,
  DataQuality,
  DocumentStatus,
  DocumentType,
  FindingType,
  VerificationStatus,
  type Prisma,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  getActiveReportYears,
  resolveCurrentReportYear,
} from '../documents/active-report-years';
import { createDocumentTextSource } from './provenance/document-text-source';
import { computePersonKey } from '../external-sources/board-member-identity';
import * as crypto from 'node:crypto';
import {
  BOARD_EXTRACTOR_VERSION,
  extractBoardObservations,
  verifyEvidence,
  type BoardObservation,
  type BoardObservationConfidence,
  type ExcludedPersonObservation,
} from './board-observation-extractor';
import {
  boardYearsFromPrimary,
  selectBoardSourceDocument,
  type BoardSourceDocumentInput,
  type BoardSourceSelectionState,
} from './board-year-policy';
import {
  boardFingerprint,
  compareBoardObservations,
  type BoardChangeStatus,
} from './board-comparison';

/**
 * BRF-114 - Annual Report Board Extraction & Review.
 *
 *   Document(ANNUAL_REPORT, textextraherad)
 *     -> deterministisk styrelseobservation (board-observation-extractor.ts)
 *     -> evidens verifieras mot DocumentText
 *     -> ExtractedFinding (BOARD_MEMBER_MENTION / BOARD_EXCLUDED_PERSON_MENTION)
 *     -> review (årspolicy primaryYear -> primaryYear-1, jämförelse mot
 *        befintlig styrelse)
 *     -> explicit, server-låst apply -> BoardMember(documentId) med full
 *        proveniens.
 *
 * Extraktion skriver ALDRIG BoardMember. Apply raderar ALDRIG. Äldre år än
 * fallbackåret är historisk evidens och blir aldrig "aktuellast".
 */

export interface BoardObservationRunResult {
  documentId: string;
  fiscalYear: number | null;
  textAvailable: boolean;
  pageCount: number;
  textCharacters: number;
  sectionsFound: number;
  pagesConsidered: number[];
  sectionHeadings: string[];
  candidateTextChars: number;
  boardContext: string | null;
  membersFound: number;
  excludedFound: number;
  findingsCreated: number;
  findingsSkippedDuplicate: number;
  evidenceRejected: number;
  aiCalls: 0;
  externalCalls: 0;
  durationMs: number;
  warnings: string[];
}

export interface BoardObservationRow {
  findingId: string;
  name: string;
  role: BoardRole;
  canonicalRole: string;
  sourceRoleText: string;
  pageNumber: number;
  sectionHeading: string;
  evidenceText: string;
  matchKind: string;
  confidence: BoardObservationConfidence;
  classification: 'BOARD' | 'REVIEW_REQUIRED';
  notes: string[];
  verificationStatus: VerificationStatus;
  correctedFields: {
    role?: BoardRole;
    approvedName?: string;
    startDate?: string | null;
    endDate?: string | null;
    note?: string | null;
  } | null;
  comparison: {
    status: BoardChangeStatus | 'PENDING';
    matchedExistingId: string | null;
    matchedExistingRole: BoardRole | null;
    detail: string | null;
  };
  /** Satt när denna observation redan är applicerad som BoardMember. */
  appliedBoardMemberId: string | null;
  /**
   * BRF-139A — dokumentets uttryckliga styrelseperiod/notering (BRF-120D),
   * ALDRIG en gissning. `null` = inte angivet i källan.
   */
  startDate: string | null;
  endDate: string | null;
  periodNote: string | null;
}

export interface BoardReviewResponse {
  brfId: string;
  policy: { primaryYear: number; fallbackYear: number; activeYears: number[] };
  state:
    | 'NO_DOCUMENT'
    | 'NEEDS_TEXT_EXTRACTION'
    | 'OCR_REQUIRED'
    | 'NEEDS_EXTRACTION'
    | 'PENDING_REVIEW'
    | 'APPLIED'
    | 'CONFLICT';
  /**
   * BRF-114 (hardening) §12: granskningsversion - hash över brfId,
   * documentId, dokumentets fileHash, extraktionsversion och exakt de
   * observationer (id + granskningsstatus) som ingår. Apply kräver samma
   * version; en ny extraktion, ett ändrat dokument eller en annan
   * observationsmängd ger BOARD_REVIEW_STALE.
   */
  reviewVersion: string | null;
  extractorVersion: string;
  /** §18: jämförelse mot föregående års GODKÄNDA dokumentstyrelse (om sådan finns). */
  previousYear: {
    documentId: string;
    fiscalYear: number | null;
    rows: {
      name: string;
      role: BoardRole;
      status: BoardChangeStatus | 'NO_LONGER_OBSERVED';
      detail: string | null;
    }[];
    summary: {
      newPersons: number;
      unchanged: number;
      changedRole: number;
      noLongerObserved: number;
    };
  } | null;
  selection: {
    state: BoardSourceSelectionState;
    selectedYear: number | null;
    isFallback: boolean;
    considered: { id: string; fiscalYear: number | null; reason: string }[];
    conflictingDocumentIds: string[];
    historicalOnlyDocumentIds: string[];
  };
  document: {
    id: string;
    title: string;
    fiscalYear: number | null;
    status: DocumentStatus;
    pageCount: number | null;
    originalFileName: string;
    fileHash: string;
  } | null;
  boardContext: string | null;
  observations: BoardObservationRow[];
  excluded: (ExcludedPersonObservation & { findingId: string })[];
  noLongerObserved: {
    existingId: string;
    name: string;
    role: BoardRole;
    source: 'CURRENT' | 'DOCUMENT';
  }[];
  summary: {
    total: number;
    board: number;
    reviewRequired: number;
    newPersons: number;
    unchanged: number;
    changedRole: number;
    conflicts: number;
    noLongerObserved: number;
  };
  /** "Aktuellast verifierade styrelse": applicerade rader från det valda dokumentet. */
  applied: {
    boardMemberId: string;
    name: string;
    role: BoardRole;
    roleSourceText: string | null;
    appliedAt: string | null;
    pageNumber: number | null;
    evidenceText: string | null;
    /** BRF-139A - se `BoardMember.startDate/endDate/note`. `null` = inte angivet i källan. */
    startDate: string | null;
    endDate: string | null;
    note: string | null;
  }[];
  appliedAt: string | null;
  /** Dokument för äldre år med observationer - endast historik. */
  historicalDocuments: {
    id: string;
    fiscalYear: number | null;
    observationCount: number;
  }[];
}

export interface ApplyBoardReviewInput {
  documentId: string;
  /** §16: den granskningsversion klienten såg - måste matcha serverns aktuella. */
  reviewVersion: string;
  findingIds: string[];
  overrides?: {
    findingId: string;
    role?: BoardRole;
    approvedName?: string;
    /** BRF-139A - explicit korrigering av den extraherade perioden/noteringen. `null` rensar ett felaktigt extraherat värde; utelämnat fält = använd extraktionens värde oförändrat. */
    startDate?: string | null;
    endDate?: string | null;
    note?: string | null;
  }[];
  comment?: string;
  reviewerUserId?: string;
}

export interface ApplyBoardReviewResult {
  status: 'APPLIED' | 'ALREADY_APPLIED' | 'UNCHANGED';
  documentId: string;
  fiscalYear: number | null;
  created: number;
  updated: number;
  unchanged: number;
  boardMemberIds: string[];
}

interface BoardProposedFields {
  kind: 'BOARD_MEMBER' | 'EXCLUDED_PERSON';
  name: string;
  role?: BoardRole;
  canonicalRole?: string;
  sourceRoleText: string;
  pageNumber: number;
  sectionHeading: string;
  evidenceText: string;
  matchKind?: string;
  confidence?: BoardObservationConfidence;
  classification?: 'BOARD' | 'REVIEW_REQUIRED';
  exclusionReason?: string;
  notes?: string[];
  fiscalYear: number | null;
  boardContext: string | null;
  extractionMethod: 'DETERMINISTIC';
  extractedAt: string;
  pagesMentioningName?: number;
  /** BRF-114 (hardening): regelversion + dokumentets hash vid extraktionen. */
  extractorVersion?: string;
  documentHash?: string;
  /**
   * BRF-139A — personens styrelseperiod/notering, om dokumentet uttryckligen
   * anger den (se `board-temporal-extractor.ts`/BRF-120D). `null` = inte
   * angivet i dokumentet, ALDRIG en gissning. Fanns redan beräknad av
   * extraktorn (`BoardObservation.startDate/endDate/periodNote`) men
   * persisterades tidigare aldrig hit - se BRF-139A för den fullständiga
   * rotorsaksanalysen av varför uppgiften aldrig nådde granskningsvyn.
   */
  startDate?: string | null;
  endDate?: string | null;
  periodNote?: string | null;
}

const BOARD_TYPES: FindingType[] = [
  FindingType.BOARD_MEMBER_MENTION,
  FindingType.BOARD_EXCLUDED_PERSON_MENTION,
];

@Injectable()
export class BoardObservationService {
  private readonly logger = new Logger(BoardObservationService.name);

  constructor(private readonly prisma: PrismaService) {}

  // -------------------------------------------------------------------
  // Årspolicy
  // -------------------------------------------------------------------

  private async policy() {
    const settings = await this.prisma.documentDiscoverySettings.findFirst({
      select: { primaryYear: true },
    });
    const { currentReportYear } = resolveCurrentReportYear({
      configuredPrimaryYear: settings?.primaryYear ?? null,
      calendarYear: new Date().getFullYear(),
    });
    const { primaryYear, fallbackYear } =
      boardYearsFromPrimary(currentReportYear);
    return {
      primaryYear,
      fallbackYear,
      activeYears: getActiveReportYears(currentReportYear),
    };
  }

  // -------------------------------------------------------------------
  // Extraktion -> observationer (ExtractedFinding). Skriver ALDRIG BoardMember.
  // -------------------------------------------------------------------

  async runForDocument(documentId: string): Promise<BoardObservationRunResult> {
    const started = Date.now();
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        brfId: true,
        title: true,
        documentType: true,
        fiscalYear: true,
        status: true,
        pageCount: true,
        fileHash: true,
      },
    });
    if (!document)
      throw new NotFoundException(`Document ${documentId} hittades inte.`);
    if (document.documentType !== DocumentType.ANNUAL_REPORT) {
      throw new UnprocessableEntityException(
        `Styrelseextraktion görs endast från årsredovisningar - detta dokument är av typ ${document.documentType}.`,
      );
    }
    const textAvailable =
      document.status === DocumentStatus.TEXT_EXTRACTED ||
      document.status === DocumentStatus.INDEXED;
    const pages = textAvailable
      ? await this.prisma.documentText.findMany({
          where: { documentId },
          select: { id: true, pageNumber: true, rawText: true },
          orderBy: { pageNumber: 'asc' },
        })
      : [];
    const textCharacters = pages.reduce((n, p) => n + p.rawText.length, 0);
    const base = {
      documentId,
      fiscalYear: document.fiscalYear,
      textAvailable,
      pageCount: pages.length,
      textCharacters,
      aiCalls: 0 as const,
      externalCalls: 0 as const,
    };
    if (!textAvailable || pages.length === 0) {
      return {
        ...base,
        sectionsFound: 0,
        pagesConsidered: [],
        sectionHeadings: [],
        candidateTextChars: 0,
        boardContext: null,
        membersFound: 0,
        excludedFound: 0,
        findingsCreated: 0,
        findingsSkippedDuplicate: 0,
        evidenceRejected: 0,
        durationMs: Date.now() - started,
        warnings: [
          'Dokumentet saknar extraherad text - kör textextraktion först.',
        ],
      };
    }

    const result = extractBoardObservations(
      pages.map((p) => ({ pageNumber: p.pageNumber, text: p.rawText })),
    );
    const textByPage = new Map(pages.map((p) => [p.pageNumber, p]));

    // §12: evidens som inte återfinns i DocumentText -> REVIEW_REQUIRED.
    let evidenceRejected = 0;
    const members: BoardObservation[] = result.members.map((m) => {
      if (
        !verifyEvidence(textByPage.get(m.pageNumber)?.rawText, m.evidenceText)
      ) {
        evidenceRejected += 1;
        return {
          ...m,
          classification: 'REVIEW_REQUIRED',
          confidence: 'LOW',
          notes: [
            ...m.notes,
            'Evidensen kunde inte verifieras mot dokumenttexten.',
          ],
        };
      }
      return m;
    });

    // Dedup mot redan persisterade observationer för dokumentet.
    const existing = await this.prisma.extractedFinding.findMany({
      where: {
        documentText: { documentId },
        findingType: { in: BOARD_TYPES },
      },
      select: {
        id: true,
        findingType: true,
        proposedFields: true,
        documentText: { select: { pageNumber: true } },
      },
    });
    const existingKeys = new Set(
      existing.map((f) => {
        const pf = f.proposedFields as unknown as BoardProposedFields | null;
        return `${f.findingType}|${f.documentText.pageNumber}|${(pf?.name ?? '').toLowerCase()}|${pf?.role ?? pf?.exclusionReason ?? ''}`;
      }),
    );

    let created = 0;
    let skipped = 0;
    const now = new Date().toISOString();
    const persist = async (
      findingType: FindingType,
      pageNumber: number,
      evidenceText: string,
      fields: BoardProposedFields,
      key: string,
    ) => {
      if (existingKeys.has(key)) {
        skipped += 1;
        return;
      }
      const page = textByPage.get(pageNumber);
      if (!page) return;
      await this.prisma.$transaction(async (tx) => {
        const { sourceReferenceId } = await createDocumentTextSource(tx, {
          documentId: document.id,
          documentTitle: document.title,
          pageNumber,
          excerpt: evidenceText,
        });
        await tx.extractedFinding.create({
          data: {
            documentTextId: page.id,
            brfId: document.brfId,
            findingType,
            proposedFields: fields as unknown as Prisma.InputJsonValue,
            aiConfidence: null,
            sourceReferenceId,
          },
        });
      });
      existingKeys.add(key);
      created += 1;
    };

    for (const m of members) {
      await persist(
        FindingType.BOARD_MEMBER_MENTION,
        m.pageNumber,
        m.evidenceText,
        {
          kind: 'BOARD_MEMBER',
          name: m.name,
          role: m.role,
          canonicalRole: m.canonicalRole,
          sourceRoleText: m.sourceRoleText,
          pageNumber: m.pageNumber,
          sectionHeading: m.sectionHeading,
          evidenceText: m.evidenceText,
          matchKind: m.matchKind,
          confidence: m.confidence,
          classification: m.classification,
          notes: m.notes,
          fiscalYear: document.fiscalYear,
          boardContext: result.boardContext,
          extractionMethod: 'DETERMINISTIC',
          extractedAt: now,
          pagesMentioningName: m.pagesMentioningName,
          extractorVersion: BOARD_EXTRACTOR_VERSION,
          documentHash: document.fileHash,
          startDate: m.startDate,
          endDate: m.endDate,
          periodNote: m.periodNote,
        },
        `${FindingType.BOARD_MEMBER_MENTION}|${m.pageNumber}|${m.name.toLowerCase()}|${m.role}`,
      );
    }
    for (const e of result.excluded) {
      await persist(
        FindingType.BOARD_EXCLUDED_PERSON_MENTION,
        e.pageNumber,
        e.evidenceText,
        {
          kind: 'EXCLUDED_PERSON',
          name: e.name,
          sourceRoleText: e.sourceRoleText,
          pageNumber: e.pageNumber,
          sectionHeading: e.sectionHeading,
          evidenceText: e.evidenceText,
          exclusionReason: e.reason,
          fiscalYear: document.fiscalYear,
          boardContext: result.boardContext,
          extractionMethod: 'DETERMINISTIC',
          extractedAt: now,
          extractorVersion: BOARD_EXTRACTOR_VERSION,
          documentHash: document.fileHash,
        },
        `${FindingType.BOARD_EXCLUDED_PERSON_MENTION}|${e.pageNumber}|${e.name.toLowerCase()}|${e.reason}`,
      );
    }

    const out: BoardObservationRunResult = {
      ...base,
      sectionsFound: result.sections.length,
      pagesConsidered: result.pagesConsidered,
      sectionHeadings: [
        ...new Set(result.sections.map((s) => s.matchedMarker)),
      ],
      candidateTextChars: result.candidateTextChars,
      boardContext: result.boardContext,
      membersFound: members.length,
      excludedFound: result.excluded.length,
      findingsCreated: created,
      findingsSkippedDuplicate: skipped,
      evidenceRejected,
      durationMs: Date.now() - started,
      warnings: result.warnings,
    };
    this.logger.log(
      `board.observe document=${documentId} brf=${document.brfId} year=${document.fiscalYear ?? '-'} pages=${pages.length} sections=${out.sectionsFound} members=${out.membersFound} excluded=${out.excludedFound} created=${created} skipped=${skipped} ms=${out.durationMs}`,
    );
    return out;
  }

  // -------------------------------------------------------------------
  // Review
  // -------------------------------------------------------------------

  private async loadBoardFindings(documentId: string) {
    return this.prisma.extractedFinding.findMany({
      where: { documentText: { documentId }, findingType: { in: BOARD_TYPES } },
      select: {
        id: true,
        findingType: true,
        proposedFields: true,
        correctedFields: true,
        verificationStatus: true,
        sourceReferenceId: true,
        documentText: { select: { pageNumber: true } },
      },
      orderBy: [{ documentText: { pageNumber: 'asc' } }, { createdAt: 'asc' }],
    });
  }

  async getReviewForBrf(brfId: string): Promise<BoardReviewResponse> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { id: true },
    });
    if (!brf) throw new NotFoundException(`BRF ${brfId} hittades inte.`);
    const policy = await this.policy();

    const docs = await this.prisma.document.findMany({
      where: { brfId, documentType: DocumentType.ANNUAL_REPORT },
      select: {
        id: true,
        title: true,
        fiscalYear: true,
        fileHash: true,
        status: true,
        pageCount: true,
        originalFileName: true,
        uploadedAt: true,
        _count: { select: { texts: true } },
      },
    });
    const docIds = docs.map((d) => d.id);
    const ocrStatuses: DocumentStatus[] = [
      'OCR_REQUIRED',
      'OCR_RUNNING',
      'EXTRACTION_FAILED',
    ];
    const findings = docIds.length
      ? await this.prisma.extractedFinding.findMany({
          where: {
            documentText: { documentId: { in: docIds } },
            findingType: FindingType.BOARD_MEMBER_MENTION,
          },
          select: {
            id: true,
            proposedFields: true,
            documentText: { select: { documentId: true } },
          },
        })
      : [];
    const applied = docIds.length
      ? await this.prisma.boardMember.groupBy({
          by: ['documentId'],
          where: {
            brfId,
            documentId: { in: docIds },
            appliedAt: { not: null },
          },
          _count: { _all: true },
        })
      : [];
    const appliedByDoc = new Map(
      applied.map((a) => [a.documentId as string, a._count._all]),
    );

    const inputs: BoardSourceDocumentInput[] = docs.map((d) => {
      const own = findings
        .filter((f) => f.documentText.documentId === d.id)
        .map((f) => f.proposedFields as unknown as BoardProposedFields)
        .filter((pf) => pf?.classification === 'BOARD' && pf.role);
      return {
        id: d.id,
        fiscalYear: d.fiscalYear,
        fileHash: d.fileHash,
        hasText:
          d._count.texts > 0 &&
          (d.status === DocumentStatus.TEXT_EXTRACTED ||
            d.status === DocumentStatus.INDEXED),
        boardObservationCount: own.length,
        boardFingerprint: own.length
          ? boardFingerprint(own.map((o) => ({ name: o.name, role: o.role! })))
          : null,
        appliedMemberCount: appliedByDoc.get(d.id) ?? 0,
        uploadedAt: d.uploadedAt,
      };
    });

    const selection = selectBoardSourceDocument(inputs, policy.primaryYear);
    const historicalDocuments = docs
      .filter((d) => selection.historicalOnlyDocumentIds.includes(d.id))
      .map((d) => ({
        id: d.id,
        fiscalYear: d.fiscalYear,
        observationCount: findings.filter(
          (f) => f.documentText.documentId === d.id,
        ).length,
      }));

    const empty = (
      state: BoardReviewResponse['state'],
    ): BoardReviewResponse => ({
      brfId,
      policy,
      state,
      reviewVersion: null,
      extractorVersion: BOARD_EXTRACTOR_VERSION,
      previousYear: null,
      selection: {
        state: selection.state,
        selectedYear: selection.selectedYear,
        isFallback: selection.state === 'SELECTED_FALLBACK',
        considered: selection.considered,
        conflictingDocumentIds: selection.conflictingDocumentIds,
        historicalOnlyDocumentIds: selection.historicalOnlyDocumentIds,
      },
      document: null,
      boardContext: null,
      observations: [],
      excluded: [],
      noLongerObserved: [],
      summary: {
        total: 0,
        board: 0,
        reviewRequired: 0,
        newPersons: 0,
        unchanged: 0,
        changedRole: 0,
        conflicts: 0,
        noLongerObserved: 0,
      },
      applied: [],
      appliedAt: null,
      historicalDocuments,
    });

    if (selection.state === 'CONFLICT') return empty('CONFLICT');
    if (!selection.selected) return empty('NO_DOCUMENT');
    const docInfo = docs.find((d) => d.id === selection.selected!.id)!;
    const docBlock = {
      id: docInfo.id,
      title: docInfo.title,
      fiscalYear: docInfo.fiscalYear,
      status: docInfo.status,
      pageCount: docInfo.pageCount,
      originalFileName: docInfo.originalFileName,
      fileHash: docInfo.fileHash,
    };
    if (selection.state === 'NEEDS_TEXT_EXTRACTION') {
      // §5: skannad/utan textlager -> OCR krävs (startas aldrig automatiskt här).
      return {
        ...empty(
          ocrStatuses.includes(docInfo.status)
            ? 'OCR_REQUIRED'
            : 'NEEDS_TEXT_EXTRACTION',
        ),
        document: docBlock,
      };
    }
    if (selection.state === 'NEEDS_EXTRACTION')
      return { ...empty('NEEDS_EXTRACTION'), document: docBlock };

    return this.buildReview(
      brfId,
      policy,
      selection,
      docBlock,
      historicalDocuments,
    );
  }

  /** Dokumentvyn: granskning för EXAKT detta dokument (även om det inte är policyvalt). */
  async getReviewForDocument(
    documentId: string,
  ): Promise<BoardReviewResponse & { isPolicySelected: boolean }> {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        brfId: true,
        title: true,
        fiscalYear: true,
        status: true,
        pageCount: true,
        originalFileName: true,
        documentType: true,
        fileHash: true,
      },
    });
    if (!doc)
      throw new NotFoundException(`Document ${documentId} hittades inte.`);
    if (doc.documentType !== DocumentType.ANNUAL_REPORT) {
      throw new UnprocessableEntityException(
        'Styrelsegranskning finns endast för årsredovisningar.',
      );
    }
    const brfReview = await this.getReviewForBrf(doc.brfId);
    if (brfReview.document?.id === documentId)
      return { ...brfReview, isPolicySelected: true };
    const policy = brfReview.policy;
    const built = await this.buildReview(
      doc.brfId,
      policy,
      {
        state: 'NO_DOCUMENT',
        selectedYear: doc.fiscalYear,
        considered: [],
        conflictingDocumentIds: [],
        historicalOnlyDocumentIds:
          brfReview.selection.historicalOnlyDocumentIds,
        primaryYear: policy.primaryYear,
        fallbackYear: policy.fallbackYear,
        selected: null,
      },
      {
        id: doc.id,
        title: doc.title,
        fiscalYear: doc.fiscalYear,
        status: doc.status,
        pageCount: doc.pageCount,
        originalFileName: doc.originalFileName,
        fileHash: doc.fileHash,
      },
      brfReview.historicalDocuments,
    );
    return { ...built, isPolicySelected: false };
  }

  private async buildReview(
    brfId: string,
    policy: {
      primaryYear: number;
      fallbackYear: number;
      activeYears: number[];
    },
    selection: ReturnType<typeof selectBoardSourceDocument>,
    docBlock: NonNullable<BoardReviewResponse['document']>,
    historicalDocuments: BoardReviewResponse['historicalDocuments'],
  ): Promise<BoardReviewResponse> {
    const findings = await this.loadBoardFindings(docBlock.id);
    const appliedRows = await this.prisma.boardMember.findMany({
      where: { brfId, documentId: docBlock.id },
      select: {
        id: true,
        name: true,
        role: true,
        roleSourceText: true,
        appliedAt: true,
        startDate: true,
        endDate: true,
        note: true,
        sourceReference: { select: { pageNumber: true, excerpt: true } },
      },
    });
    const currentRows = await this.prisma.boardMember.findMany({
      where: {
        brfId,
        documentId: null,
        verificationStatus: { not: VerificationStatus.REJECTED },
      },
      select: { id: true, name: true, role: true },
    });

    const observations: BoardObservationRow[] = [];
    const excluded: BoardReviewResponse['excluded'] = [];
    let boardContext: string | null = null;
    for (const f of findings) {
      const pf = f.proposedFields as unknown as BoardProposedFields;
      if (!pf) continue;
      boardContext = boardContext ?? pf.boardContext ?? null;
      if (f.findingType === FindingType.BOARD_EXCLUDED_PERSON_MENTION) {
        excluded.push({
          findingId: f.id,
          name: pf.name,
          reason: (pf.exclusionReason ??
            'OTHER') as ExcludedPersonObservation['reason'],
          sourceRoleText: pf.sourceRoleText,
          pageNumber: pf.pageNumber,
          sectionHeading: pf.sectionHeading,
          evidenceText: pf.evidenceText,
        });
        continue;
      }
      const corrected =
        (f.correctedFields as unknown as {
          role?: BoardRole;
          approvedName?: string;
          startDate?: string | null;
          endDate?: string | null;
          note?: string | null;
        } | null) ?? null;
      const effectiveRole = corrected?.role ?? pf.role!;
      const effectiveName = corrected?.approvedName ?? pf.name;
      const appliedRow = appliedRows.find(
        (r) =>
          r.appliedAt &&
          r.role === effectiveRole &&
          r.name.toLowerCase() === effectiveName.toLowerCase(),
      );
      observations.push({
        findingId: f.id,
        name: pf.name,
        role: pf.role!,
        canonicalRole: pf.canonicalRole ?? 'OTHER_BOARD_ROLE',
        sourceRoleText: pf.sourceRoleText,
        pageNumber: pf.pageNumber,
        sectionHeading: pf.sectionHeading,
        evidenceText: pf.evidenceText,
        matchKind: pf.matchKind ?? 'SEGMENT',
        confidence: pf.confidence ?? 'LOW',
        classification: pf.classification ?? 'REVIEW_REQUIRED',
        notes: pf.notes ?? [],
        verificationStatus: f.verificationStatus,
        correctedFields: corrected,
        comparison: {
          status: 'PENDING',
          matchedExistingId: null,
          matchedExistingRole: null,
          detail: null,
        },
        appliedBoardMemberId: appliedRow?.id ?? null,
        startDate: pf.startDate ?? null,
        endDate: pf.endDate ?? null,
        periodNote: pf.periodNote ?? null,
      });
    }

    // Jämförelse mot befintlig styrelse: aktuella (webb/manuella) rader +
    // redan applicerade dokumentrader för detta dokument.
    const existing = [
      ...currentRows.map((r) => ({
        id: r.id,
        name: r.name,
        role: r.role,
        source: 'CURRENT' as const,
        reportingYear: null,
      })),
      ...appliedRows
        .filter((r) => r.appliedAt)
        .map((r) => ({
          id: r.id,
          name: r.name,
          role: r.role,
          source: 'DOCUMENT' as const,
          reportingYear: docBlock.fiscalYear,
        })),
    ];
    const comparable = observations.filter((o) => o.classification === 'BOARD');
    const cmp = compareBoardObservations(
      comparable.map((o) => ({
        key: o.findingId,
        name: o.correctedFields?.approvedName ?? o.name,
        role: o.correctedFields?.role ?? o.role,
      })),
      existing,
    );
    for (const row of cmp.rows) {
      const o = observations.find((x) => x.findingId === row.key);
      if (o)
        o.comparison = {
          status: row.status,
          matchedExistingId: row.matchedExistingId,
          matchedExistingRole: row.matchedExistingRole,
          detail: row.detail,
        };
    }
    const noLongerObserved = cmp.noLongerObserved.map((n) => ({
      ...n,
      source:
        existing.find((e) => e.id === n.existingId)?.source ??
        ('CURRENT' as const),
    }));

    const appliedList = appliedRows
      .filter((r) => r.appliedAt)
      .map((r) => ({
        boardMemberId: r.id,
        name: r.name,
        role: r.role,
        roleSourceText: r.roleSourceText,
        appliedAt: r.appliedAt?.toISOString() ?? null,
        pageNumber: r.sourceReference?.pageNumber ?? null,
        evidenceText: r.sourceReference?.excerpt ?? null,
        // BRF-139A - samma YYYY-MM-DD-strängformat som extraktorn
        // (`parseFlexibleDate()`) redan använder för `startDate`/`endDate`.
        startDate: r.startDate ? r.startDate.toISOString().slice(0, 10) : null,
        endDate: r.endDate ? r.endDate.toISOString().slice(0, 10) : null,
        note: r.note ?? null,
      }));
    const appliedAt =
      appliedList
        .map((a) => a.appliedAt)
        .filter((x): x is string => !!x)
        .sort()
        .at(-1) ?? null;

    // §12: granskningsversion låser exakt observationsmängd + dokument + regelversion.
    const reviewVersion = observations.length
      ? computeReviewVersion({
          brfId,
          documentId: docBlock.id,
          fileHash: docBlock.fileHash,
          extractorVersion: BOARD_EXTRACTOR_VERSION,
          findings: findings.map((f) => f.id),
        })
      : null;

    // §18: jämförelse mot föregående års GODKÄNDA dokumentstyrelse.
    const previousYear = await this.previousYearComparison(
      brfId,
      docBlock,
      comparable,
    );

    const boardCount = comparable.length;
    const state: BoardReviewResponse['state'] =
      selection.state === 'CONFLICT'
        ? 'CONFLICT'
        : appliedList.length > 0 &&
            comparable.every((o) => o.appliedBoardMemberId)
          ? 'APPLIED'
          : observations.length > 0
            ? 'PENDING_REVIEW'
            : 'NEEDS_EXTRACTION';

    return {
      brfId,
      policy,
      state,
      reviewVersion,
      extractorVersion: BOARD_EXTRACTOR_VERSION,
      previousYear,
      selection: {
        state: selection.state,
        selectedYear: selection.selectedYear,
        isFallback: selection.state === 'SELECTED_FALLBACK',
        considered: selection.considered,
        conflictingDocumentIds: selection.conflictingDocumentIds,
        historicalOnlyDocumentIds: selection.historicalOnlyDocumentIds,
      },
      document: docBlock,
      boardContext,
      observations,
      excluded,
      noLongerObserved,
      summary: {
        total: observations.length,
        board: boardCount,
        reviewRequired: observations.length - boardCount,
        ...cmp.summary,
      },
      applied: appliedList,
      appliedAt,
      historicalDocuments,
    };
  }

  /**
   * §17/§18: historiken per dokument bevaras alltid; här jämförs den
   * FÖRESLAGNA/GODKÄNDA styrelsen i det valda dokumentet mot närmast
   * föregående års GODKÄNDA dokumentstyrelse. "Ej observerad" betyder
   * bara "finns inte i den nyare rapporten" - aldrig "har lämnat".
   */
  private async previousYearComparison(
    brfId: string,
    doc: { id: string; fiscalYear: number | null },
    observations: BoardObservationRow[],
  ): Promise<BoardReviewResponse['previousYear']> {
    if (doc.fiscalYear === null) return null;
    const prevRows = await this.prisma.boardMember.findMany({
      where: {
        brfId,
        documentId: { not: doc.id },
        appliedAt: { not: null },
        reportingYear: { lt: doc.fiscalYear },
        document: { documentType: DocumentType.ANNUAL_REPORT },
      },
      select: {
        id: true,
        name: true,
        role: true,
        reportingYear: true,
        documentId: true,
      },
      orderBy: { reportingYear: 'desc' },
    });
    if (prevRows.length === 0) return null;
    const latestYear = prevRows[0].reportingYear;
    const prevDocId = prevRows[0].documentId!;
    const prev = prevRows.filter(
      (r) => r.reportingYear === latestYear && r.documentId === prevDocId,
    );
    const cmp = compareBoardObservations(
      observations.map((o) => ({
        key: o.findingId,
        name: o.correctedFields?.approvedName ?? o.name,
        role: o.correctedFields?.role ?? o.role,
      })),
      prev.map((r) => ({
        id: r.id,
        name: r.name,
        role: r.role,
        source: 'DOCUMENT' as const,
        reportingYear: r.reportingYear,
      })),
    );
    const rows: NonNullable<BoardReviewResponse['previousYear']>['rows'] =
      cmp.rows.map((r) => {
        const o = observations.find((x) => x.findingId === r.key)!;
        return {
          name: o.correctedFields?.approvedName ?? o.name,
          role: o.correctedFields?.role ?? o.role,
          status: r.status,
          detail: r.detail,
        };
      });
    for (const n of cmp.noLongerObserved) {
      rows.push({
        name: n.name,
        role: n.role,
        status: 'NO_LONGER_OBSERVED',
        detail: `Ej observerad i årsredovisning ${doc.fiscalYear}.`,
      });
    }
    return {
      documentId: prevDocId,
      fiscalYear: latestYear,
      rows,
      summary: {
        newPersons: cmp.summary.newPersons,
        unchanged: cmp.summary.unchanged,
        changedRole: cmp.summary.changedRole,
        noLongerObserved: cmp.summary.noLongerObserved,
      },
    };
  }

  // -------------------------------------------------------------------
  // Explicit, server-låst apply (§21-§23)
  // -------------------------------------------------------------------

  async apply(
    brfId: string,
    input: ApplyBoardReviewInput,
  ): Promise<ApplyBoardReviewResult> {
    const review = await this.getReviewForBrf(brfId);
    if (!review.document || review.state === 'CONFLICT') {
      throw new ConflictException({
        code: 'BOARD_REVIEW_CONTEXT_UNAVAILABLE',
        message:
          review.state === 'CONFLICT'
            ? 'Flera årsredovisningar för samma år ger olika styrelser - lös konflikten innan godkännande.'
            : 'Det finns ingen granskningsbar årsredovisning för föreningen enligt årspolicyn.',
      });
    }
    // Servern äger kontexten: endast det policyvalda dokumentet kan godkännas.
    if (input.documentId !== review.document.id) {
      throw new ConflictException({
        code: 'BOARD_REVIEW_CONTEXT_MISMATCH',
        message: `Godkännande gäller endast det dokument granskningen avser (${review.document.title}, ${review.document.fiscalYear ?? 'år okänt'}).`,
        expectedDocumentId: review.document.id,
      });
    }
    // §12/§16: granskningsversionen måste matcha serverns aktuella - annars
    // har dokumentet, extraktionen eller observationsmängden ändrats.
    if (!input.reviewVersion || input.reviewVersion !== review.reviewVersion) {
      throw new ConflictException({
        code: 'BOARD_REVIEW_STALE',
        message:
          'Granskningen är inaktuell - observationerna eller dokumentet har ändrats sedan du öppnade den. Ladda om granskningen och kontrollera igen.',
        currentReviewVersion: review.reviewVersion,
      });
    }
    // Källprecedens: ett fallbackår får aldrig skriva över en verifierad primärårsstyrelse.
    if (review.selection.isFallback) {
      const primaryApplied = await this.prisma.boardMember.count({
        where: {
          brfId,
          appliedAt: { not: null },
          document: {
            fiscalYear: review.policy.primaryYear,
            documentType: DocumentType.ANNUAL_REPORT,
          },
        },
      });
      if (primaryApplied > 0) {
        throw new ConflictException({
          code: 'BOARD_SOURCE_PRECEDENCE',
          message: `En verifierad styrelse från årsredovisning ${review.policy.primaryYear} finns redan - ${review.policy.fallbackYear} får inte skriva över den.`,
        });
      }
    }
    if (!input.findingIds?.length) {
      throw new BadRequestException('Minst en observation måste väljas.');
    }
    const byId = new Map(review.observations.map((o) => [o.findingId, o]));
    for (const id of input.findingIds) {
      const o = byId.get(id);
      if (!o) {
        throw new BadRequestException({
          code: 'BOARD_REVIEW_FINDING_OUT_OF_CONTEXT',
          message: `Observationen ${id} tillhör inte den granskade årsredovisningen.`,
        });
      }
    }
    const overrides = new Map(
      (input.overrides ?? []).map((o) => [o.findingId, o]),
    );
    for (const [id, o] of overrides) {
      if (!input.findingIds.includes(id))
        throw new BadRequestException(
          `Justering för ${id} avser en observation som inte är vald.`,
        );
      if (
        o.role &&
        (o.role === BoardRole.REVISOR || o.role === BoardRole.VALBEREDNING)
      ) {
        throw new BadRequestException(
          'Revisor/valberedning kan inte godkännas som styrelseroll.',
        );
      }
    }

    const documentId = review.document.id;
    const fiscalYear = review.document.fiscalYear;
    const reviewer = input.reviewerUserId;
    const now = new Date();
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    const boardMemberIds: string[] = [];

    await this.prisma.$transaction(async (tx) => {
      for (const id of input.findingIds) {
        const o = byId.get(id)!;
        const ov = overrides.get(id);
        const role = ov?.role ?? o.correctedFields?.role ?? o.role;
        const name = (
          ov?.approvedName ??
          o.correctedFields?.approvedName ??
          o.name
        )
          .replace(/\s+/g, ' ')
          .trim();
        if (!name) throw new BadRequestException('Namn får inte vara tomt.');

        // BRF-139A - en override-nyckel som EXPLICIT skickats med (även med
        // värdet `null`, för att rensa ett felaktigt extraherat datum) vinner
        // alltid över extraktionens värde. En UTELÄMNAD override-nyckel
        // betyder "rör inte detta fält" - då används extraktionens
        // (eventuellt redan människo-korrigerade) värde oförändrat. `in`
        // (inte `??`) är nödvändigt just för att kunna skilja "skicka null"
        // (rensa) från "skicka inget" (behåll) - `??` kan inte göra detta.
        const effectiveStartDate =
          ov && 'startDate' in ov
            ? ov.startDate
            : (o.correctedFields?.startDate ?? o.startDate);
        const effectiveEndDate =
          ov && 'endDate' in ov
            ? ov.endDate
            : (o.correctedFields?.endDate ?? o.endDate);
        const effectiveNote =
          ov && 'note' in ov
            ? ov.note
            : (o.correctedFields?.note ?? o.periodNote);
        const startDate = effectiveStartDate
          ? new Date(`${effectiveStartDate}T00:00:00.000Z`)
          : null;
        const endDate = effectiveEndDate
          ? new Date(`${effectiveEndDate}T00:00:00.000Z`)
          : null;

        const finding = await tx.extractedFinding.findUniqueOrThrow({
          where: { id },
          select: {
            id: true,
            sourceReferenceId: true,
            verificationStatus: true,
            correctedFields: true,
          },
        });

        const existing = await tx.boardMember.findFirst({
          where: {
            brfId,
            documentId,
            role,
            reportingYear: fiscalYear,
            name: { equals: name, mode: 'insensitive' },
          },
          select: { id: true, appliedAt: true },
        });
        let boardMemberId: string;
        if (existing) {
          boardMemberId = existing.id;
          if (existing.appliedAt) {
            unchanged += 1;
          } else {
            await tx.boardMember.update({
              where: { id: existing.id },
              data: {
                roleSourceText: o.sourceRoleText,
                dataQuality: DataQuality.VERIFIED,
                verificationStatus: VerificationStatus.VERIFIED,
                appliedAt: now,
                appliedById: reviewer,
                lastObservedAt: now,
                sourceReferenceId: finding.sourceReferenceId,
                startDate,
                endDate,
                note: effectiveNote ?? null,
              },
            });
            updated += 1;
          }
        } else {
          const row = await tx.boardMember.create({
            data: {
              brfId,
              documentId,
              name,
              role,
              // BRF-144: satt EN gång vid skapande, samma konvention som
              // BoardContactService/board-extraction.service.ts.
              personKey: computePersonKey(name),
              roleSourceText: o.sourceRoleText,
              reportingYear: fiscalYear,
              dataQuality: DataQuality.VERIFIED,
              verificationStatus: VerificationStatus.VERIFIED,
              appliedAt: now,
              appliedById: reviewer,
              sourceReferenceId: finding.sourceReferenceId,
              startDate,
              endDate,
              note: effectiveNote ?? null,
            },
            select: { id: true },
          });
          boardMemberId = row.id;
          created += 1;
        }
        boardMemberIds.push(boardMemberId);

        const correction =
          ov && (ov.role || ov.approvedName)
            ? {
                ...(ov.role ? { role: ov.role } : {}),
                ...(ov.approvedName ? { approvedName: ov.approvedName } : {}),
              }
            : null;
        if (
          finding.verificationStatus !== VerificationStatus.VERIFIED ||
          correction
        ) {
          await tx.extractedFinding.update({
            where: { id },
            data: {
              verificationStatus: VerificationStatus.VERIFIED,
              verifiedAt: now,
              verifiedById: reviewer,
              ...(correction
                ? {
                    correctedFields: correction,
                  }
                : {}),
              ...(input.comment ? { reviewComment: input.comment } : {}),
            },
          });
          await tx.extractedFindingReview.create({
            data: {
              findingId: id,
              statusBefore: finding.verificationStatus,
              statusAfter: VerificationStatus.VERIFIED,
              correctedFields: correction
                ? (correction as unknown as Prisma.InputJsonValue)
                : undefined,
              comment:
                input.comment ??
                `BRF-114: godkänd styrelse från årsredovisning ${fiscalYear ?? ''}`.trim(),
              reviewedById: reviewer,
            },
          });
        }
      }
    });

    const status: ApplyBoardReviewResult['status'] =
      created + updated > 0
        ? 'APPLIED'
        : unchanged > 0
          ? 'ALREADY_APPLIED'
          : 'UNCHANGED';
    this.logger.log(
      `board.apply brf=${brfId} document=${documentId} year=${fiscalYear ?? '-'} selected=${input.findingIds.length} created=${created} updated=${updated} unchanged=${unchanged} -> ${status}`,
    );
    return {
      status,
      documentId,
      fiscalYear,
      created,
      updated,
      unchanged,
      boardMemberIds,
    };
  }
}

/** §12: deterministisk granskningsversion - samma indata ger samma version. */
export function computeReviewVersion(input: {
  brfId: string;
  documentId: string;
  fileHash: string;
  extractorVersion: string;
  findings: string[];
}): string {
  const h = crypto.createHash('sha256');
  h.update(
    [
      input.brfId,
      input.documentId,
      input.fileHash,
      input.extractorVersion,
      ...[...input.findings].sort(),
    ].join('|'),
  );
  return h.digest('hex').slice(0, 24);
}
