import * as crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type {
  DocumentCandidateReviewOutcome,
  DocumentFetchStatus,
  DocumentImportAttemptStatus,
  DocumentImportInputMode,
  DocumentType,
  IdentityConfidence,
  Prisma,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import {
  MAX_PDF_SIZE_BYTES,
  PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
  validatePdfUpload,
} from '../documents/pdf/pdf-validation';
import { extractPdfText } from '../documents/pdf/pdf-text-extractor';
import {
  evaluateAnnualReportImportAge,
  getMinimumAnnualReportImportFiscalYear,
} from '../documents/annual-report-import-policy';
import {
  getActiveReportYears,
  resolveCurrentReportYear,
} from '../documents/active-report-years';
import {
  buildPdfTextEvidence,
  extractExplicitFiscalYear,
} from '../document-discovery/providers/pdf-identity-inspector';
import {
  computeIdentityConfidence,
  dedupeEvidence,
  type IdentityEvidenceItem,
} from '../document-discovery/providers/identity';
import {
  containsAnnualReportKeyword,
  detectDocumentType,
} from '../document-discovery/providers/candidate-scoring';
import {
  SafeFetchError,
  SafeHttpClient,
} from '../document-discovery/safe-fetch/safe-http-client';
import { isUrlAllowedByRobots } from '../document-discovery/providers/robots-txt';
import { isBrowsableUrl } from '../external-sources/board-contact-provenance';
import {
  classifyDocumentSource,
  providerLabel,
  type DocumentSourceKind,
} from './document-source-kind';
import {
  hashPreviewId,
  PREVIEW_TTL_MS,
  PreviewStore,
  type StoredPreview,
} from './preview-store';

/**
 * BRF-113 - Dokumentinkorgen: årsredovisningsreferenser som discovery har
 * observerat men som ännu inte är permanent importerade.
 *
 * En inkorgsrad ÄR en `DocumentCandidate`. Ingen parallell modell. Flera
 * observationer av samma BRF + dokumenttyp + räkenskapsår grupperas till EN
 * granskningsuppgift i läsvägen - all proveniens bevaras rad för rad.
 *
 * Handlingar, strikt åtskilda:
 *   ÖPPNA ORIGINAL  - användarens webbläsare, aldrig servern (ingen proxy,
 *                     ingen hämtning, ingen annan user-agent).
 *   LADDA UPP PDF   - användaren väljer en LOKAL fil; servern verifierar
 *                     typ, BRF-identitet, räkenskapsår och dubblett och
 *                     visar en preview. Inget Document skapas här.
 *   IMPORTERA       - BRF-113A §9: ENDAST för fetchStatus=ALLOWED. Servern
 *                     hämtar kandidatens REDAN LAGRADE URL (aldrig en URL
 *                     från klienten), med SafeHttpClient:s SSRF-/redirect-/
 *                     content-type-/storleks-/timeout-regler, och kör
 *                     EXAKT samma verifiering som en manuell uppladdning.
 *   GODKÄNN IMPORT  - separat anrop med serverns preview-id. Först då skapas
 *                     Document via den kanoniska pipelinen.
 *   AVBRYT          - bufferten släpps, audit CANCELLED, kandidaten orörd.
 *
 * BRF-113A §3: varje preview-/importförsök persisteras som
 * `DocumentImportAttempt` (aldrig binärdata) så att utfallet kan
 * diagnostiseras även efter en backend-omstart.
 */

export type InboxTaskState =
  | 'PENDING_REVIEW'
  | 'VERIFIED_REFERENCE'
  | 'FETCH_BLOCKED'
  | 'NEEDS_MANUAL_UPLOAD'
  | 'READY_TO_IMPORT'
  | 'IMPORTED'
  | 'ALREADY_EXISTS'
  | 'LINK_UNAVAILABLE'
  | 'CONFLICT'
  | 'REJECTED';

export interface InboxObservation {
  candidateId: string;
  url: string;
  browsableUrl: string | null;
  sourcePageUrl: string | null;
  browsableSourcePageUrl: string | null;
  sourceDomain: string;
  discoveryMethod: string;
  sourceKind: DocumentSourceKind;
  provider: string | null;
  providerLabel: string | null;
  title: string | null;
  suggestedFiscalYear: number | null;
  fiscalYearBasis: string | null;
  identityConfidence: IdentityConfidence;
  fetchStatus: DocumentFetchStatus;
  fetchStatusCheckedAt: string | null;
  /** BRF-113A §9: servern får hämta denna referens (ALLOWED + http/https). */
  serverFetchAllowed: boolean;
  status: string;
  reviewOutcome: DocumentCandidateReviewOutcome | null;
  reviewNote: string | null;
  firstSeenAt: string;
  lastSeenAt: string | null;
  importedDocumentId: string | null;
  pdfInspectedAt: string | null;
}

export interface InboxTask {
  /** Stabil grupp-nyckel: brfId:documentType:fiscalYear (eller 'unknown'). */
  taskKey: string;
  brf: {
    id: string;
    name: string;
    organisationNumber: string | null;
    municipality: string | null;
  };
  documentType: DocumentType | null;
  fiscalYear: number | null;
  isActiveYear: boolean;
  state: InboxTaskState;
  /** Finns redan ett permanent Document för BRF+typ+år? */
  existingDocumentId: string | null;
  sourceKinds: DocumentSourceKind[];
  providers: string[];
  observationCount: number;
  observations: InboxObservation[];
  /** Den observation UI bör föreslå för åtgärd (bäst evidens, aktiv länk). */
  primaryCandidateId: string;
  firstSeenAt: string;
  lastSeenAt: string | null;
}

export interface InboxListQuery {
  page?: number;
  pageSize?: number;
  /** BRF-113B §5: deep-link från BRF-sidan. */
  brfId?: string;
  /** BRF-113B §4/§5: deep-link till exakt den uppgift som innehåller kandidaten (inkl. importerad). */
  candidateId?: string;
  fiscalYear?: number;
  municipality?: string;
  sourceKind?: DocumentSourceKind;
  provider?: string;
  state?: InboxTaskState;
  documentType?: DocumentType;
  onlyNotImported?: boolean;
  onlyFetchBlocked?: boolean;
  search?: string;
}

export interface InboxListResponse {
  items: InboxTask[];
  total: number;
  page: number;
  pageSize: number;
  activeYears: number[];
  currentReportYear: number;
  facets: {
    states: Record<string, number>;
    sourceKinds: Record<string, number>;
    providers: Record<string, number>;
    years: Record<string, number>;
  };
}

export type PreviewVerdict = 'READY' | 'BLOCKED';
/** BRF-113A §6: explicit verifieringsstatus för UI. */
export type PreviewStatus = 'READY' | 'WARNING' | 'CONFLICT' | 'BLOCKED';
export type PreviewBlockCode =
  | 'UNREADABLE_PDF'
  | 'WRONG_BRF'
  | 'UNVERIFIED_IDENTITY'
  | 'WRONG_DOCUMENT_TYPE'
  | 'UNCONFIRMED_DOCUMENT_TYPE'
  | 'WRONG_FISCAL_YEAR'
  | 'UNKNOWN_FISCAL_YEAR'
  | 'TOO_OLD'
  | 'ALREADY_EXISTS'
  | 'FETCH_NOT_ALLOWED'
  | 'ROBOTS_DISALLOWED'
  | 'FETCH_FAILED'
  | 'INVALID_FILE';

export interface UploadPreviewResult {
  /** Persistent auditrad (DocumentImportAttempt) - korrelations-id. */
  attemptId: string;
  previewId: string | null;
  verdict: PreviewVerdict;
  status: PreviewStatus;
  blockCode: PreviewBlockCode | null;
  blockers: string[];
  warnings: string[];
  inputMode: DocumentImportInputMode;
  brf: { id: string; name: string; organisationNumber: string | null };
  candidateId: string;
  /** Låst kontext - exakt den kandidat previewen startade från. */
  context: {
    sourceKind: DocumentSourceKind;
    provider: string | null;
    providerLabel: string | null;
    discoveryMethod: string;
    sourcePageUrl: string | null;
    documentUrl: string;
    title: string | null;
    fetchStatus: DocumentFetchStatus;
  };
  expected: {
    documentType: DocumentType | null;
    fiscalYear: number | null;
    organisationNumber: string | null;
  };
  detected: {
    organisationNumber: string | null;
    conflictingOrganisationNumbers: string[];
    brfMatch: boolean;
    documentType: DocumentType | null;
    fiscalYear: number | null;
    fiscalYearVia: 'PERIOD' | 'HEADING' | 'EXPECTED_FALLBACK' | null;
    identityConfidence: IdentityConfidence;
    evidence: IdentityEvidenceItem[];
    hasExtractableText: boolean;
    pageCount: number;
  };
  verdicts: {
    identity: string;
    year: 'MATCH' | 'MISMATCH' | 'EXPECTED_FALLBACK' | 'UNKNOWN' | 'DETECTED';
    documentType: 'CONFIRMED' | 'WRONG_TYPE' | 'UNCONFIRMED';
  };
  file: { originalFileName: string; fileSizeBytes: number; fileHash: string };
  duplicate: {
    sameBrf: { documentId: string } | null;
    otherBrfs: { documentId: string; brfName: string }[];
  };
  existingDocumentForYear: { documentId: string } | null;
  /** Vad commit KOMMER att skriva - låst i previewen. */
  willImportAs: { documentType: DocumentType; fiscalYear: number } | null;
  sourceKind: DocumentSourceKind;
  provider: string | null;
  fileHash: string;
  fileSizeBytes: number;
  expiresAt: string | null;
}

export interface ImportAttemptSummary {
  id: string;
  candidateId: string;
  brfId: string;
  inputMode: DocumentImportInputMode;
  status: DocumentImportAttemptStatus;
  startedAt: string;
  completedAt: string | null;
  originalFileName: string | null;
  fileSizeBytes: number | null;
  fileHash: string | null;
  fiscalYearExpected: number | null;
  identifiedFiscalYear: number | null;
  identifiedOrganisationNumber: string | null;
  identifiedBrfMatch: boolean | null;
  identityVerdict: string | null;
  yearVerdict: string | null;
  documentTypeVerdict: string | null;
  blockCode: string | null;
  blockers: string[];
  warnings: string[];
  duplicateStatus: string | null;
  duplicateDocumentId: string | null;
  previewExpiresAt: string | null;
  commitAttemptedAt: string | null;
  commitResult: string | null;
  commitError: string | null;
  documentId: string | null;
  errorMessage: string | null;
}

const MAX_PAGES_TO_INSPECT = 3;
const ATTEMPT_SWEEP_INTERVAL_MS = 60_000;

type CandidateForPreview = Prisma.DocumentCandidateGetPayload<{
  include: {
    brf: { select: { id: true; name: true; organisationNumber: true } };
  };
}>;

@Injectable()
export class DocumentInboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DocumentInboxService.name);
  /** Delas per process - se preview-store.ts för varför det räcker. */
  readonly previews: PreviewStore;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentsService,
    private readonly safeHttp: SafeHttpClient,
  ) {
    this.previews = new PreviewStore(
      () => new Date(),
      (expired) => void this.markAttemptExpired(expired.attemptId),
    );
  }

  onModuleInit() {
    // BRF-113A §7: READY-audit vars TTL passerat markeras EXPIRED oavsett
    // vilken process som skapade den (bufferten kan ha dött med en omstart).
    this.sweepTimer = setInterval(() => {
      void this.sweepExpiredAttempts().catch((err) =>
        this.logger.warn(
          `inbox.sweep misslyckades: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }, ATTEMPT_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  // -------------------------------------------------------------------
  // Läsning
  // -------------------------------------------------------------------

  private async activeYearContext() {
    const settings = await this.prisma.documentDiscoverySettings.findFirst({
      select: { primaryYear: true },
    });
    const { currentReportYear } = resolveCurrentReportYear({
      configuredPrimaryYear: settings?.primaryYear ?? null,
      calendarYear: new Date().getFullYear(),
    });
    return {
      currentReportYear,
      activeYears: getActiveReportYears(currentReportYear),
    };
  }

  async list(query: InboxListQuery): Promise<InboxListResponse> {
    const { currentReportYear, activeYears } = await this.activeYearContext();
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 50));

    // BRF-113B: en deep-link till en kandidat visar uppgiften oavsett status
    // (även IMPORTED/REJECTED) och scopas till kandidatens BRF.
    let brfId = query.brfId;
    let onlyNotImported = query.onlyNotImported ?? true;
    let documentType = query.documentType ?? 'ANNUAL_REPORT';
    if (query.candidateId) {
      const focus = await this.prisma.documentCandidate.findUnique({
        where: { id: query.candidateId },
        select: { brfId: true, suggestedDocumentType: true },
      });
      if (!focus) {
        throw new NotFoundException(
          `Kandidat ${query.candidateId} hittades inte.`,
        );
      }
      brfId = focus.brfId;
      onlyNotImported = false;
      documentType = focus.suggestedDocumentType ?? documentType;
    }

    const where: Prisma.DocumentCandidateWhereInput = {
      suggestedDocumentType: documentType,
      ...(brfId ? { brfId } : {}),
      ...(onlyNotImported
        ? { status: { in: ['PENDING', 'APPROVED', 'FAILED'] } }
        : {}),
      ...(query.fiscalYear ? { suggestedFiscalYear: query.fiscalYear } : {}),
      ...(query.onlyFetchBlocked ? { fetchStatus: 'BLOCKED_BY_ROBOTS' } : {}),
      ...(query.municipality || query.search
        ? {
            brf: {
              ...(query.municipality
                ? { municipality: query.municipality }
                : {}),
              ...(query.search
                ? {
                    OR: [
                      { name: { contains: query.search, mode: 'insensitive' } },
                      {
                        organisationNumber: {
                          contains: query.search.replace(/[^0-9-]/g, ''),
                        },
                      },
                    ],
                  }
                : {}),
            },
          }
        : {}),
    };

    const rows = await this.prisma.documentCandidate.findMany({
      where,
      include: {
        brf: {
          select: {
            id: true,
            name: true,
            organisationNumber: true,
            municipality: true,
          },
        },
      },
      orderBy: [{ discoveredAt: 'asc' }],
    });

    // Befintliga Document per BRF+år (ALREADY_EXISTS) - en fråga.
    const brfIds = [...new Set(rows.map((r) => r.brfId))];
    const existingDocs = brfIds.length
      ? await this.prisma.document.findMany({
          where: { brfId: { in: brfIds }, documentType },
          select: { id: true, brfId: true, fiscalYear: true },
        })
      : [];
    const existingByKey = new Map<string, string>();
    for (const d of existingDocs) {
      existingByKey.set(`${d.brfId}:${d.fiscalYear ?? 'unknown'}`, d.id);
    }

    // Gruppera till granskningsuppgifter.
    const groups = new Map<string, InboxTask>();
    for (const r of rows) {
      const cls = classifyDocumentSource({
        discoveryMethod: r.discoveryMethod,
        sourceDomain: r.sourceDomain,
        storedProvider: r.provider,
      });
      if (query.sourceKind && cls.sourceKind !== query.sourceKind) continue;
      if (query.provider && cls.provider !== query.provider) continue;

      const yearKey = r.suggestedFiscalYear ?? 'unknown';
      const taskKey = `${r.brfId}:${documentType}:${yearKey}`;
      const obs: InboxObservation = {
        candidateId: r.id,
        url: r.url,
        browsableUrl: isBrowsableUrl(r.url) ? r.url : null,
        sourcePageUrl: r.sourcePageUrl,
        browsableSourcePageUrl: isBrowsableUrl(r.sourcePageUrl)
          ? r.sourcePageUrl
          : null,
        sourceDomain: r.sourceDomain,
        discoveryMethod: r.discoveryMethod,
        sourceKind: cls.sourceKind,
        provider: cls.provider,
        providerLabel: providerLabel(cls.provider),
        title: r.title,
        suggestedFiscalYear: r.suggestedFiscalYear,
        fiscalYearBasis: r.fiscalYearBasis,
        identityConfidence: r.identityConfidence,
        fetchStatus: r.fetchStatus,
        fetchStatusCheckedAt: r.fetchStatusCheckedAt?.toISOString() ?? null,
        serverFetchAllowed: canServerFetch(r.fetchStatus, r.url),
        status: r.status,
        reviewOutcome: r.reviewOutcome,
        reviewNote: r.reviewNote,
        firstSeenAt: r.discoveredAt.toISOString(),
        lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
        importedDocumentId: r.importedDocumentId,
        pdfInspectedAt: r.pdfInspectedAt?.toISOString() ?? null,
      };

      let task = groups.get(taskKey);
      if (!task) {
        task = {
          taskKey,
          brf: r.brf,
          documentType,
          fiscalYear: r.suggestedFiscalYear,
          isActiveYear:
            r.suggestedFiscalYear !== null &&
            activeYears.includes(r.suggestedFiscalYear),
          state: 'PENDING_REVIEW',
          existingDocumentId:
            existingByKey.get(`${r.brfId}:${yearKey}`) ?? null,
          sourceKinds: [],
          providers: [],
          observationCount: 0,
          observations: [],
          primaryCandidateId: r.id,
          firstSeenAt: obs.firstSeenAt,
          lastSeenAt: obs.lastSeenAt,
        };
        groups.set(taskKey, task);
      }
      task.observations.push(obs);
      task.observationCount += 1;
      if (!task.sourceKinds.includes(cls.sourceKind))
        task.sourceKinds.push(cls.sourceKind);
      if (cls.provider && !task.providers.includes(cls.provider))
        task.providers.push(cls.provider);
      if (obs.firstSeenAt < task.firstSeenAt)
        task.firstSeenAt = obs.firstSeenAt;
      if (
        obs.lastSeenAt &&
        (!task.lastSeenAt || obs.lastSeenAt > task.lastSeenAt)
      ) {
        task.lastSeenAt = obs.lastSeenAt;
      }
    }

    for (const task of groups.values()) {
      task.state = deriveTaskState(task);
      task.primaryCandidateId = pickPrimary(task.observations);
    }

    let tasks = [...groups.values()];
    if (query.state) tasks = tasks.filter((t) => t.state === query.state);
    if (query.candidateId) {
      tasks = tasks.filter((t) =>
        t.observations.some((o) => o.candidateId === query.candidateId),
      );
    }

    tasks.sort((a, b) => compareTasks(a, b, activeYears));

    const facets = {
      states: countBy(tasks, (t) => t.state),
      sourceKinds: countBy(
        tasks.flatMap((t) => t.sourceKinds),
        (k) => k,
      ),
      providers: countBy(
        tasks.flatMap((t) => t.providers),
        (p) => p,
      ),
      years: countBy(tasks, (t) => String(t.fiscalYear ?? 'okänt')),
    };

    const start = (page - 1) * pageSize;
    return {
      items: tasks.slice(start, start + pageSize),
      total: tasks.length,
      page,
      pageSize,
      activeYears,
      currentReportYear,
      facets,
    };
  }

  async getTaskForCandidate(candidateId: string): Promise<InboxTask> {
    const c = await this.prisma.documentCandidate.findUnique({
      where: { id: candidateId },
      select: {
        brfId: true,
        suggestedDocumentType: true,
        suggestedFiscalYear: true,
      },
    });
    if (!c)
      throw new NotFoundException(`Kandidat ${candidateId} hittades inte.`);
    const res = await this.list({ candidateId, pageSize: 200 });
    const task = res.items.find((t) =>
      t.observations.some((o) => o.candidateId === candidateId),
    );
    if (!task)
      throw new NotFoundException(`Ingen inkorgsuppgift för ${candidateId}.`);
    return task;
  }

  async listAttempts(candidateId: string): Promise<ImportAttemptSummary[]> {
    const rows = await this.prisma.documentImportAttempt.findMany({
      where: { candidateId },
      orderBy: { startedAt: 'desc' },
      take: 25,
    });
    return rows.map(toAttemptSummary);
  }

  // -------------------------------------------------------------------
  // Manuell import: preview (lokal fil)
  // -------------------------------------------------------------------

  async uploadPreview(
    candidateId: string,
    file:
      { buffer: Buffer; mimetype: string; originalname: string } | undefined,
  ): Promise<UploadPreviewResult> {
    const candidate = await this.loadCandidate(candidateId);
    if (!file) throw new BadRequestException('Ingen fil bifogades.');

    const attempt = await this.startAttempt(candidate, 'MANUAL_UPLOAD', {
      originalFileName: file.originalname,
      fileSizeBytes: file.buffer.length,
      fileHash: sha256(file.buffer),
    });

    // Samma säkerhetsregler som befintlig uppladdning - filnamnet litas
    // aldrig på; MIME + magic bytes + storlek + tolkbarhet avgör.
    const validation = validatePdfUpload(file.buffer, file.mimetype);
    if (!validation.valid) {
      const messages: Record<string, string> = {
        EMPTY: 'Filen är tom.',
        TOO_LARGE: 'Filen överstiger maxstorleken på 50 MB.',
        INVALID_MIME_TYPE: 'Endast PDF-filer stöds.',
        INVALID_FILE_CONTENT: 'Filens innehåll är inte en giltig PDF.',
      };
      const msg = messages[validation.reason!] ?? 'Ogiltig fil.';
      await this.finishAttempt(attempt.id, {
        status: 'ERROR',
        blockCode: 'INVALID_FILE',
        errorMessage: msg,
        blockers: [msg],
      });
      throw new BadRequestException(msg);
    }

    return this.verifyAndPreview(candidate, attempt.id, 'MANUAL_UPLOAD', {
      buffer: file.buffer,
      mimeType: file.mimetype,
      originalFileName: file.originalname,
    });
  }

  // -------------------------------------------------------------------
  // BRF-113A §9: kontrollerad server-hämtning för ALLOWED
  // -------------------------------------------------------------------

  async fetchPreview(candidateId: string): Promise<UploadPreviewResult> {
    const candidate = await this.loadCandidate(candidateId);
    const fileName =
      candidate.discoveredFileName || fileNameFromUrl(candidate.url);
    const attempt = await this.startAttempt(candidate, 'SERVER_FETCH', {
      originalFileName: fileName,
      fileSizeBytes: null,
      fileHash: null,
    });

    // Hård gräns: ENDAST redan persisterad ALLOWED-status och en http(s)-URL.
    // BLOCKED_BY_ROBOTS/UNKNOWN/LINK_UNAVAILABLE/FETCH_FAILED hämtas aldrig.
    if (!canServerFetch(candidate.fetchStatus, candidate.url)) {
      const msg =
        candidate.fetchStatus === 'BLOCKED_BY_ROBOTS'
          ? 'Källans robots.txt tillåter inte automatisk hämtning. Öppna originalet i din webbläsare och ladda upp PDF-filen manuellt.'
          : `Automatisk hämtning är inte tillåten för denna referens (hämtningsstatus ${candidate.fetchStatus}). Ladda upp PDF-filen manuellt.`;
      await this.finishAttempt(attempt.id, {
        status: 'BLOCKED',
        blockCode: 'FETCH_NOT_ALLOWED',
        blockers: [msg],
      });
      throw new ConflictException({
        code: 'FETCH_NOT_ALLOWED',
        attemptId: attempt.id,
        message: msg,
      });
    }

    // Robots kontrolleras på nytt vid själva hämtningen - lagrad status kan
    // vara gammal. En ändrad robots.txt uppdaterar kandidaten och stoppar.
    const allowedNow = await isUrlAllowedByRobots(this.safeHttp, candidate.url);
    if (!allowedNow) {
      await this.prisma.documentCandidate.update({
        where: { id: candidate.id },
        data: {
          fetchStatus: 'BLOCKED_BY_ROBOTS',
          fetchStatusCheckedAt: new Date(),
        },
      });
      const msg =
        'Källans robots.txt tillåter inte längre automatisk hämtning av dokumentet. Referensen är omklassad; ladda upp PDF-filen manuellt.';
      return this.blockedResult(candidate, attempt.id, 'SERVER_FETCH', {
        blockCode: 'ROBOTS_DISALLOWED',
        blockers: [msg],
        fileName,
        auditStatus: 'BLOCKED',
      });
    }

    let body: Buffer;
    let contentType: string;
    try {
      const res = await this.safeHttp.fetch(candidate.url, {
        allowedContentTypePrefixes: PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
        maxBytes: MAX_PDF_SIZE_BYTES,
      });
      body = res.body;
      contentType = String(res.headers['content-type'] ?? 'application/pdf');
    } catch (err) {
      const reason =
        err instanceof SafeFetchError ? err.reason : 'NETWORK_ERROR';
      const detail = err instanceof Error ? err.message : String(err);
      const linkGone =
        err instanceof SafeFetchError &&
        err.reason === 'HTTP_ERROR' &&
        /\b(404|410)\b/.test(detail);
      await this.prisma.documentCandidate.update({
        where: { id: candidate.id },
        data: {
          fetchStatus: linkGone ? 'LINK_UNAVAILABLE' : 'FETCH_FAILED',
          fetchStatusCheckedAt: new Date(),
        },
      });
      const msg = `Hämtningen misslyckades (${reason}): ${detail}`;
      return this.blockedResult(candidate, attempt.id, 'SERVER_FETCH', {
        blockCode: 'FETCH_FAILED',
        blockers: [msg],
        fileName,
        auditStatus: 'ERROR',
        errorMessage: msg,
      });
    }

    const validation = validatePdfUpload(body, contentType);
    if (!validation.valid) {
      const msg = `Den hämtade filen är inte en giltig PDF (${validation.reason}).`;
      await this.prisma.documentImportAttempt.update({
        where: { id: attempt.id },
        data: { fileSizeBytes: body.length, fileHash: sha256(body) },
      });
      return this.blockedResult(candidate, attempt.id, 'SERVER_FETCH', {
        blockCode: 'INVALID_FILE',
        blockers: [msg],
        fileName,
        auditStatus: 'ERROR',
        errorMessage: msg,
        fileSizeBytes: body.length,
        fileHash: sha256(body),
      });
    }

    await this.prisma.documentCandidate.update({
      where: { id: candidate.id },
      data: { fetchStatus: 'ALLOWED', fetchStatusCheckedAt: new Date() },
    });
    await this.prisma.documentImportAttempt.update({
      where: { id: attempt.id },
      data: { fileSizeBytes: body.length, fileHash: sha256(body) },
    });

    return this.verifyAndPreview(candidate, attempt.id, 'SERVER_FETCH', {
      buffer: body,
      mimeType: 'application/pdf',
      originalFileName: fileName,
    });
  }

  // -------------------------------------------------------------------
  // Gemensam verifiering (manuell fil och server-hämtad fil är identiska här)
  // -------------------------------------------------------------------

  private async verifyAndPreview(
    candidate: CandidateForPreview,
    attemptId: string,
    inputMode: DocumentImportInputMode,
    file: { buffer: Buffer; mimeType: string; originalFileName: string },
  ): Promise<UploadPreviewResult> {
    const cls = classifyDocumentSource({
      discoveryMethod: candidate.discoveryMethod,
      sourceDomain: candidate.sourceDomain,
      storedProvider: candidate.provider,
    });
    const fileHash = sha256(file.buffer);
    const blockers: string[] = [];
    const warnings: string[] = [];
    let blockCode: PreviewBlockCode | null = null;
    const block = (code: PreviewBlockCode, msg: string) => {
      blockers.push(msg);
      if (!blockCode) blockCode = code;
    };

    // --- Text + identitet (samma logik som PdfIdentityInspector, utan nätverk) ---
    let text = '';
    let pageCount = 0;
    let hasExtractableText = false;
    try {
      const extraction = await extractPdfText(file.buffer);
      pageCount = extraction.pageCount;
      hasExtractableText = extraction.hasExtractableText;
      text = extraction.pages
        .slice(0, MAX_PAGES_TO_INSPECT)
        .map((p) => p.text)
        .join(' ');
    } catch (err) {
      block(
        'UNREADABLE_PDF',
        `PDF:en kunde inte läsas (${err instanceof Error ? err.message : String(err)}). Krypterad eller skadad fil importeras inte.`,
      );
    }
    if (!hasExtractableText && blockers.length === 0) {
      warnings.push(
        'PDF:en saknar textlager (skannad?). Identitet och år kunde inte verifieras ur innehållet - ingen OCR körs i inkorgen.',
      );
    }

    const evidence = dedupeEvidence(
      buildPdfTextEvidence(
        text,
        candidate.brf,
        candidate.suggestedFiscalYear ?? undefined,
      ),
    );
    const identityConfidence = computeIdentityConfidence(evidence);
    const orgInDoc = evidence.find(
      (e) => e.type === 'ORGANISATION_NUMBER_IN_DOCUMENT',
    );
    const orgConflict = evidence.find(
      (e) => e.type === 'ORGANISATION_NUMBER_CONFLICT',
    );
    const conflictingOrganisationNumbers = orgConflict?.detail
      ? orgConflict.detail.split(',').map((s) => s.trim())
      : [];
    const brfMatch =
      identityConfidence !== 'CONFLICT' &&
      identityConfidence !== 'LOW' &&
      !!(
        orgInDoc ||
        evidence.some((e) => e.type === 'EXACT_BRF_NAME_IN_DOCUMENT')
      );

    // B. BRF-identitet
    if (identityConfidence === 'CONFLICT') {
      block(
        'WRONG_BRF',
        `IMPORT STOPPAD: Dokumentet verkar tillhöra en annan bostadsrättsförening (org.nr ${conflictingOrganisationNumbers.join(', ') || 'okänt'} hittades, förväntat ${candidate.brf.organisationNumber ?? '–'}).`,
      );
    } else if (identityConfidence === 'LOW' && hasExtractableText) {
      block(
        'UNVERIFIED_IDENTITY',
        'Varken organisationsnummer eller föreningsnamn kunde bekräftas i dokumentet. Import kräver verifierad identitet.',
      );
    } else if (identityConfidence === 'MEDIUM') {
      warnings.push(
        'Identiteten är endast delvis bekräftad (namn utan organisationsnummer).',
      );
    }

    // A. Dokumenttyp
    const detectedType = detectDocumentType(
      `${file.originalFileName} ${text.slice(0, 4000)}`,
    );
    const textSaysAnnualReport = containsAnnualReportKeyword(text);
    let documentTypeDetected: DocumentType | null = null;
    let documentTypeVerdict: UploadPreviewResult['verdicts']['documentType'] =
      'UNCONFIRMED';
    if (textSaysAnnualReport) {
      documentTypeDetected = 'ANNUAL_REPORT';
      documentTypeVerdict = 'CONFIRMED';
    } else if (detectedType && detectedType !== 'ANNUAL_REPORT') {
      documentTypeDetected = detectedType;
      documentTypeVerdict = 'WRONG_TYPE';
      block(
        'WRONG_DOCUMENT_TYPE',
        `Dokumentet ser ut att vara ${detectedType}, inte en årsredovisning (REJECTED_WRONG_DOCUMENT).`,
      );
    } else if (hasExtractableText) {
      block(
        'UNCONFIRMED_DOCUMENT_TYPE',
        'Ingen årsredovisningsrubrik hittades i dokumentets text. Dokumenttypen kunde inte bekräftas.',
      );
    }

    // C. Räkenskapsår. BRF-113A §6: ett år som skiljer sig från dokumentfyndets
    // förväntade år STOPPAR importen - det får aldrig tyst importeras som
    // det förväntade året, och inte heller som ett annat år från denna rad.
    const explicit = text ? extractExplicitFiscalYear(text) : null;
    const expectedYear = candidate.suggestedFiscalYear;
    let fiscalYear: number | null = null;
    let fiscalYearVia: UploadPreviewResult['detected']['fiscalYearVia'] = null;
    let yearVerdict: UploadPreviewResult['verdicts']['year'] = 'UNKNOWN';
    if (explicit) {
      fiscalYear = explicit.year;
      fiscalYearVia = explicit.via;
      if (expectedYear !== null && expectedYear !== explicit.year) {
        yearVerdict = 'MISMATCH';
        const sibling = await this.prisma.documentCandidate.findFirst({
          where: {
            brfId: candidate.brfId,
            suggestedDocumentType: 'ANNUAL_REPORT',
            suggestedFiscalYear: explicit.year,
            status: { in: ['PENDING', 'APPROVED', 'FAILED'] },
          },
          select: { id: true },
        });
        block(
          'WRONG_FISCAL_YEAR',
          `Dokumentet identifierades som årsredovisning ${explicit.year}, medan dokumentfyndet avser ${expectedYear}. Importen stoppas. ${
            sibling
              ? `Använd i stället dokumentfyndet för ${explicit.year} (finns i inkorgen).`
              : `Det finns inget dokumentfynd för ${explicit.year} för denna förening - markera denna referens som "Fel räkenskapsår" om länken är fel.`
          }`,
        );
      } else {
        yearVerdict = expectedYear === null ? 'DETECTED' : 'MATCH';
      }
    } else if (expectedYear !== null) {
      fiscalYear = expectedYear;
      fiscalYearVia = 'EXPECTED_FALLBACK';
      yearVerdict = 'EXPECTED_FALLBACK';
      warnings.push(
        `Räkenskapsåret kunde inte läsas ur dokumentet - dokumentfyndets ${expectedYear} används. Kontrollera manuellt.`,
      );
    } else {
      block(
        'UNKNOWN_FISCAL_YEAR',
        'Räkenskapsåret kunde inte fastställas vare sig ur dokumentet eller referensen.',
      );
    }

    // BRF-097: aldrig äldre än sexårsfönstret.
    if (fiscalYear !== null) {
      const currentYear = new Date().getFullYear();
      if (
        evaluateAnnualReportImportAge({ fiscalYear, currentYear }) === 'TOO_OLD'
      ) {
        block(
          'TOO_OLD',
          `Räkenskapsår ${fiscalYear} ligger utanför importfönstret (äldsta tillåtna: ${getMinimumAnnualReportImportFiscalYear(currentYear)}).`,
        );
      }
    }

    // D. Dubblett
    const sameBrf = await this.prisma.document.findUnique({
      where: { brfId_fileHash: { brfId: candidate.brfId, fileHash } },
      select: { id: true },
    });
    let duplicateStatus = 'NONE';
    if (sameBrf) {
      duplicateStatus = 'SAME_BRF';
      block(
        'ALREADY_EXISTS',
        'Ett identiskt dokument finns redan för denna BRF (ALREADY_EXISTS). Ingen ny import.',
      );
    }
    const otherBrfs = await this.prisma.document.findMany({
      where: { fileHash, brfId: { not: candidate.brfId } },
      select: { id: true, brf: { select: { name: true } } },
    });
    if (otherBrfs.length) {
      if (duplicateStatus === 'NONE') duplicateStatus = 'OTHER_BRF';
      warnings.push(
        `Identisk fil finns redan hos en annan förening (${otherBrfs.map((d) => d.brf.name).join(', ')}) - kontrollera att rätt BRF valts.`,
      );
    }
    const existingForYear =
      fiscalYear !== null && yearVerdict !== 'MISMATCH'
        ? await this.prisma.document.findFirst({
            where: {
              brfId: candidate.brfId,
              documentType: 'ANNUAL_REPORT',
              fiscalYear,
            },
            select: { id: true },
          })
        : null;
    if (existingForYear && !sameBrf) {
      if (duplicateStatus === 'NONE') duplicateStatus = 'EXISTING_YEAR';
      warnings.push(
        `En annan årsredovisning för ${fiscalYear} finns redan för föreningen. Importera bara om detta är en annan/korrigerad version.`,
      );
    }

    const verdict: PreviewVerdict = blockers.length === 0 ? 'READY' : 'BLOCKED';
    const status: PreviewStatus =
      identityConfidence === 'CONFLICT'
        ? 'CONFLICT'
        : verdict === 'BLOCKED'
          ? 'BLOCKED'
          : warnings.length
            ? 'WARNING'
            : 'READY';

    let stored: StoredPreview | null = null;
    if (verdict === 'READY' && fiscalYear !== null) {
      stored = this.previews.put({
        attemptId,
        candidateId: candidate.id,
        brfId: candidate.brfId,
        documentType: 'ANNUAL_REPORT',
        fiscalYear,
        fileHash,
        buffer: file.buffer,
        originalFileName: file.originalFileName,
        mimeType: file.mimeType,
      });
    }

    await this.finishAttempt(attemptId, {
      status:
        status === 'CONFLICT'
          ? 'CONFLICT'
          : verdict === 'READY'
            ? 'READY'
            : 'BLOCKED',
      blockCode,
      blockers,
      warnings,
      identifiedOrganisationNumber:
        orgInDoc?.detail ?? conflictingOrganisationNumbers[0] ?? null,
      identifiedBrfMatch: brfMatch,
      identifiedDocumentType: documentTypeDetected,
      identifiedFiscalYear: fiscalYear,
      identifiedFiscalYearBasis: fiscalYearVia,
      identityVerdict: identityConfidence,
      yearVerdict,
      documentTypeVerdict,
      duplicateStatus,
      duplicateDocumentId: sameBrf?.id ?? existingForYear?.id ?? null,
      previewIdHash: stored ? hashPreviewId(stored.id) : null,
      previewExpiresAt: stored?.expiresAt ?? null,
    });

    this.logger.log(
      `inbox.preview attempt=${attemptId} candidate=${candidate.id} brf=${candidate.brfId} mode=${inputMode} status=${status}${blockCode ? ` block=${blockCode}` : ''} year=${fiscalYear ?? '-'} identity=${identityConfidence} sha256=${fileHash.slice(0, 12)}…`,
    );

    return {
      attemptId,
      previewId: stored?.id ?? null,
      verdict,
      status,
      blockCode,
      blockers,
      warnings,
      inputMode,
      brf: candidate.brf,
      candidateId: candidate.id,
      context: {
        sourceKind: cls.sourceKind,
        provider: cls.provider,
        providerLabel: providerLabel(cls.provider),
        discoveryMethod: candidate.discoveryMethod,
        sourcePageUrl: candidate.sourcePageUrl,
        documentUrl: candidate.url,
        title: candidate.title,
        fetchStatus: candidate.fetchStatus,
      },
      expected: {
        documentType: candidate.suggestedDocumentType,
        fiscalYear: expectedYear,
        organisationNumber: candidate.brf.organisationNumber,
      },
      detected: {
        organisationNumber: orgInDoc?.detail ?? null,
        conflictingOrganisationNumbers,
        brfMatch,
        documentType: documentTypeDetected,
        fiscalYear,
        fiscalYearVia,
        identityConfidence,
        evidence,
        hasExtractableText,
        pageCount,
      },
      verdicts: {
        identity: identityConfidence,
        year: yearVerdict,
        documentType: documentTypeVerdict,
      },
      file: {
        originalFileName: file.originalFileName,
        fileSizeBytes: file.buffer.length,
        fileHash,
      },
      duplicate: {
        sameBrf: sameBrf ? { documentId: sameBrf.id } : null,
        otherBrfs: otherBrfs.map((d) => ({
          documentId: d.id,
          brfName: d.brf.name,
        })),
      },
      existingDocumentForYear: existingForYear
        ? { documentId: existingForYear.id }
        : null,
      willImportAs: stored
        ? { documentType: 'ANNUAL_REPORT', fiscalYear: stored.fiscalYear }
        : null,
      sourceKind: cls.sourceKind,
      provider: cls.provider,
      fileHash,
      fileSizeBytes: file.buffer.length,
      expiresAt: stored?.expiresAt.toISOString() ?? null,
    };
  }

  // -------------------------------------------------------------------
  // Explicit godkännande
  // -------------------------------------------------------------------

  async commit(
    candidateId: string,
    previewId: string,
    reviewerUserId?: string,
  ) {
    const preview = this.previews.consume(previewId);
    if (!preview) {
      // BRF-113A §7: tydligt domänfel - och auditen speglar vad som hände.
      const attempt = await this.prisma.documentImportAttempt.findFirst({
        where: { previewIdHash: hashPreviewId(previewId) },
        select: { id: true, status: true },
      });
      let code = 'PREVIEW_EXPIRED';
      let message =
        'Förhandsgranskningen har gått ut. Ladda upp PDF-filen igen.';
      if (attempt?.status === 'CANCELLED') {
        code = 'PREVIEW_CANCELLED';
        message =
          'Förhandsgranskningen avbröts. Ladda upp PDF-filen igen om du vill importera.';
      } else if (
        attempt?.status === 'COMMITTED' ||
        attempt?.status === 'ALREADY_EXISTS'
      ) {
        code = 'PREVIEW_ALREADY_USED';
        message = 'Denna förhandsgranskning är redan importerad.';
      } else if (attempt && attempt.status === 'READY') {
        await this.prisma.documentImportAttempt.update({
          where: { id: attempt.id },
          data: {
            status: 'EXPIRED',
            completedAt: new Date(),
            commitAttemptedAt: new Date(),
            commitResult: 'EXPIRED',
          },
        });
      }
      throw new BadRequestException({
        code,
        attemptId: attempt?.id ?? null,
        message,
      });
    }
    // Commit avser EXAKT den verifierade uppladdningen. Inget i requesten
    // får styra brfId/typ/år - de ligger låsta i previewen.
    if (preview.candidateId !== candidateId) {
      this.previews.release(previewId);
      await this.prisma.documentImportAttempt.update({
        where: { id: preview.attemptId },
        data: {
          status: 'ERROR',
          completedAt: new Date(),
          commitAttemptedAt: new Date(),
          commitResult: 'ERROR',
          commitError: `Commit försöktes mot annan inkorgsrad (${candidateId}).`,
        },
      });
      throw new BadRequestException({
        code: 'PREVIEW_CANDIDATE_MISMATCH',
        message: 'Förhandsgranskningen tillhör en annan inkorgsrad.',
      });
    }

    const candidate = await this.prisma.documentCandidate.findUnique({
      where: { id: candidateId },
      select: {
        id: true,
        brfId: true,
        url: true,
        sourcePageUrl: true,
        sourceDomain: true,
        discoveryMethod: true,
        provider: true,
        status: true,
        discoveredAt: true,
        lastSeenAt: true,
      },
    });
    if (!candidate || candidate.brfId !== preview.brfId) {
      this.previews.release(previewId);
      throw new ConflictException(
        'Inkorgsraden matchar inte längre förhandsgranskningen.',
      );
    }
    if (candidate.status === 'IMPORTED') {
      this.previews.release(previewId);
      throw new ConflictException('Denna referens är redan importerad.');
    }

    const cls = classifyDocumentSource({
      discoveryMethod: candidate.discoveryMethod,
      sourceDomain: candidate.sourceDomain,
      storedProvider: candidate.provider,
    });
    const commitAttemptedAt = new Date();

    // Kanonisk pipeline (dedup, BRF-097, storage, Source, Document).
    // Textextraktion SKJUTS UPP (BRF-113 §17): dokumentet lämnas i status
    // UPLOADED och kan extraheras via befintlig reextract-väg när det är
    // uttryckligen beslutat. Proveniens: EXAKT den kandidat previewen
    // startade från (§12) - aldrig en annan kandidat med samma filnamn/år.
    let documentId: string;
    let alreadyExisted = false;
    try {
      const created = await this.documents.createDocumentFromBuffer({
        brfId: preview.brfId,
        buffer: preview.buffer,
        originalFileName: preview.originalFileName,
        mimeType: preview.mimeType,
        documentType: preview.documentType,
        title: `Årsredovisning ${preview.fiscalYear}`,
        fiscalYear: preview.fiscalYear,
        source: {
          type: 'WEBSITE',
          url: candidate.url,
          discoveryPageUrl: candidate.sourcePageUrl,
          description: `Manuell import från dokumentinkorgen · ${cls.sourceKind}${cls.provider ? ` · ${providerLabel(cls.provider)}` : ''} · referens observerad via ${candidate.discoveryMethod} · kandidat ${candidate.id} · först sedd ${candidate.discoveredAt.toISOString().slice(0, 10)}${candidate.lastSeenAt ? ` · senast sedd ${candidate.lastSeenAt.toISOString().slice(0, 10)}` : ''} · audit ${preview.attemptId}`,
        },
        deferTextExtraction: true,
      });
      documentId = created.document.id;
    } catch (err) {
      const existing =
        err instanceof ConflictException
          ? (err.getResponse() as { existingDocumentId?: string })
              ?.existingDocumentId
          : undefined;
      if (existing) {
        // §11: exakt samma fil finns redan för BRF:en - ingen dubblett, audit
        // pekar på det befintliga dokumentet.
        documentId = existing;
        alreadyExisted = true;
      } else {
        this.previews.release(previewId);
        await this.prisma.documentImportAttempt.update({
          where: { id: preview.attemptId },
          data: {
            status: 'ERROR',
            completedAt: new Date(),
            commitAttemptedAt,
            commitResult: 'ERROR',
            commitError: err instanceof Error ? err.message : String(err),
          },
        });
        throw err;
      }
    }
    this.previews.release(previewId);

    // Felsemantik: Document + Source + fil är redan skapade av den kanoniska
    // pipelinen. Om denna uppdatering skulle misslyckas syns dokumentet ändå
    // korrekt som ALREADY_EXISTS i inkorgen (härlett per BRF+år) - ingen
    // dold dubbelimport är möjlig tack vare brfId+fileHash-unikheten.
    await this.prisma.documentCandidate.update({
      where: { id: candidateId },
      data: {
        status: 'IMPORTED',
        importedDocumentId: documentId,
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
      },
    });
    await this.prisma.documentImportAttempt.update({
      where: { id: preview.attemptId },
      data: {
        status: alreadyExisted ? 'ALREADY_EXISTS' : 'COMMITTED',
        completedAt: new Date(),
        commitAttemptedAt,
        commitResult: alreadyExisted ? 'ALREADY_EXISTS' : 'COMMITTED',
        documentId,
        duplicateDocumentId: alreadyExisted ? documentId : undefined,
      },
    });

    this.logger.log(
      `inbox.commit attempt=${preview.attemptId} candidate=${candidateId} brf=${preview.brfId} year=${preview.fiscalYear} document=${documentId}${alreadyExisted ? ' (fanns redan)' : ''} sha256=${preview.fileHash.slice(0, 12)}…`,
    );
    return {
      documentId,
      candidateId,
      fiscalYear: preview.fiscalYear,
      alreadyExisted,
      attemptId: preview.attemptId,
    };
  }

  // -------------------------------------------------------------------
  // BRF-113B §13: PDF-förhandsvisning ur preview-bufferten (aldrig ny
  // hämtning, aldrig lagring). Bara giltiga, ej förbrukade previews.
  // -------------------------------------------------------------------

  getPreviewFile(
    candidateId: string,
    previewId: string,
  ): { buffer: Buffer; mimeType: string; fileName: string } {
    const p = this.previews.getValid(previewId);
    if (!p || p.candidateId !== candidateId) {
      throw new NotFoundException({
        code: 'PREVIEW_EXPIRED',
        message:
          'Förhandsgranskningen finns inte längre. Ladda upp PDF-filen igen.',
      });
    }
    return {
      buffer: p.buffer,
      mimeType: p.mimeType || 'application/pdf',
      fileName: p.originalFileName,
    };
  }

  // -------------------------------------------------------------------
  // BRF-113B §7/§15: hämtningsstatus ska vara känd INNAN en åtgärd
  // erbjuds. Denna kontroll läser ENBART källans robots.txt (ett anrop,
  // aldrig själva PDF:en) och persisterar utfallet på kandidaten.
  // -------------------------------------------------------------------

  async checkFetchStatus(candidateId: string): Promise<{
    candidateId: string;
    fetchStatus: DocumentFetchStatus;
    serverFetchAllowed: boolean;
    checkedAt: string;
  }> {
    const candidate = await this.loadCandidate(candidateId);
    if (!isBrowsableUrl(candidate.url)) {
      return {
        candidateId,
        fetchStatus: candidate.fetchStatus,
        serverFetchAllowed: false,
        checkedAt: new Date().toISOString(),
      };
    }
    const allowed = await isUrlAllowedByRobots(this.safeHttp, candidate.url);
    const fetchStatus: DocumentFetchStatus = allowed
      ? 'ALLOWED'
      : 'BLOCKED_BY_ROBOTS';
    const checkedAt = new Date();
    await this.prisma.documentCandidate.update({
      where: { id: candidateId },
      data: { fetchStatus, fetchStatusCheckedAt: checkedAt },
    });
    this.logger.log(
      `inbox.checkFetchStatus candidate=${candidateId} -> ${fetchStatus}`,
    );
    return {
      candidateId,
      fetchStatus,
      serverFetchAllowed: canServerFetch(fetchStatus, candidate.url),
      checkedAt: checkedAt.toISOString(),
    };
  }

  // -------------------------------------------------------------------
  // Avbryt (§8)
  // -------------------------------------------------------------------

  async cancel(
    candidateId: string,
    ref: { previewId?: string; attemptId?: string },
  ): Promise<ImportAttemptSummary> {
    if (!ref.previewId && !ref.attemptId) {
      throw new BadRequestException('previewId eller attemptId krävs.');
    }
    if (ref.previewId) this.previews.release(ref.previewId);
    const attempt = await this.prisma.documentImportAttempt.findFirst({
      where: ref.attemptId
        ? { id: ref.attemptId }
        : { previewIdHash: hashPreviewId(ref.previewId!) },
    });
    if (!attempt) {
      throw new NotFoundException('Ingen förhandsgranskning att avbryta.');
    }
    if (attempt.candidateId !== candidateId) {
      throw new BadRequestException(
        'Förhandsgranskningen tillhör en annan inkorgsrad.',
      );
    }
    if (attempt.status === 'COMMITTED' || attempt.status === 'ALREADY_EXISTS') {
      throw new ConflictException(
        'Importen är redan genomförd och kan inte avbrytas här.',
      );
    }
    // Kandidaten rörs ALDRIG av ett avbrott (§8) - bara auditraden.
    const updated =
      attempt.status === 'CANCELLED'
        ? attempt
        : await this.prisma.documentImportAttempt.update({
            where: { id: attempt.id },
            data: { status: 'CANCELLED', completedAt: new Date() },
          });
    this.logger.log(
      `inbox.cancel attempt=${attempt.id} candidate=${candidateId} from=${attempt.status}`,
    );
    return toAttemptSummary(updated);
  }

  // -------------------------------------------------------------------
  // Granskning: avvisa / klassa om
  // -------------------------------------------------------------------

  async reject(
    candidateId: string,
    outcome: DocumentCandidateReviewOutcome,
    note: string | undefined,
    reviewerUserId?: string,
  ) {
    const candidate = await this.prisma.documentCandidate.findUnique({
      where: { id: candidateId },
      select: { id: true, status: true },
    });
    if (!candidate)
      throw new NotFoundException(`Kandidat ${candidateId} hittades inte.`);
    if (candidate.status === 'IMPORTED') {
      throw new ConflictException('En importerad referens kan inte avvisas.');
    }
    // Historiken bevaras: raden raderas aldrig, bara märks.
    return this.prisma.documentCandidate.update({
      where: { id: candidateId },
      data: {
        status: 'REJECTED',
        reviewOutcome: outcome,
        reviewNote: note?.trim() || null,
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
        ...(outcome === 'LINK_UNAVAILABLE'
          ? {
              fetchStatus: 'LINK_UNAVAILABLE',
              fetchStatusCheckedAt: new Date(),
            }
          : {}),
      },
    });
  }

  // -------------------------------------------------------------------
  // Audit-hjälpare
  // -------------------------------------------------------------------

  /** READY-audit vars TTL passerat -> EXPIRED (fungerar över processgränser). */
  async sweepExpiredAttempts(now: Date = new Date()): Promise<number> {
    const res = await this.prisma.documentImportAttempt.updateMany({
      where: {
        status: 'READY',
        OR: [
          { previewExpiresAt: { lt: now } },
          {
            previewExpiresAt: null,
            completedAt: { lt: new Date(now.getTime() - PREVIEW_TTL_MS) },
          },
        ],
      },
      data: { status: 'EXPIRED', commitResult: 'EXPIRED' },
    });
    return res.count;
  }

  private async markAttemptExpired(attemptId: string) {
    try {
      await this.prisma.documentImportAttempt.updateMany({
        where: { id: attemptId, status: 'READY' },
        data: { status: 'EXPIRED', commitResult: 'EXPIRED' },
      });
    } catch (err) {
      this.logger.warn(
        `inbox.expire attempt=${attemptId} kunde inte markeras: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async loadCandidate(
    candidateId: string,
  ): Promise<CandidateForPreview> {
    const candidate = await this.prisma.documentCandidate.findUnique({
      where: { id: candidateId },
      include: {
        brf: { select: { id: true, name: true, organisationNumber: true } },
      },
    });
    if (!candidate)
      throw new NotFoundException(`Kandidat ${candidateId} hittades inte.`);
    return candidate;
  }

  private async startAttempt(
    candidate: CandidateForPreview,
    inputMode: DocumentImportInputMode,
    file: {
      originalFileName: string | null;
      fileSizeBytes: number | null;
      fileHash: string | null;
    },
  ) {
    const cls = classifyDocumentSource({
      discoveryMethod: candidate.discoveryMethod,
      sourceDomain: candidate.sourceDomain,
      storedProvider: candidate.provider,
    });
    return this.prisma.documentImportAttempt.create({
      data: {
        candidateId: candidate.id,
        brfId: candidate.brfId,
        organisationNumber: candidate.brf.organisationNumber,
        inputMode,
        documentTypeExpected: candidate.suggestedDocumentType,
        fiscalYearExpected: candidate.suggestedFiscalYear,
        originalFileName: file.originalFileName,
        fileSizeBytes: file.fileSizeBytes,
        fileHash: file.fileHash,
        sourceKind: cls.sourceKind,
        provider: cls.provider,
        discoveryMethod: candidate.discoveryMethod,
        sourcePageUrl: candidate.sourcePageUrl,
        documentUrl: candidate.url,
        status: 'STARTED',
      },
      select: { id: true },
    });
  }

  private async finishAttempt(
    attemptId: string,
    data: Omit<Prisma.DocumentImportAttemptUpdateInput, 'completedAt'> & {
      status: DocumentImportAttemptStatus;
    },
  ) {
    await this.prisma.documentImportAttempt.update({
      where: { id: attemptId },
      data: { ...data, completedAt: new Date() },
    });
  }

  /** Ett fetch-försök som stoppades INNAN någon verifiering kunde ske. */
  private async blockedResult(
    candidate: CandidateForPreview,
    attemptId: string,
    inputMode: DocumentImportInputMode,
    p: {
      blockCode: PreviewBlockCode;
      blockers: string[];
      fileName: string;
      auditStatus: 'BLOCKED' | 'ERROR';
      errorMessage?: string;
      fileSizeBytes?: number;
      fileHash?: string;
    },
  ): Promise<UploadPreviewResult> {
    await this.finishAttempt(attemptId, {
      status: p.auditStatus,
      blockCode: p.blockCode,
      blockers: p.blockers,
      errorMessage: p.errorMessage ?? null,
    });
    const cls = classifyDocumentSource({
      discoveryMethod: candidate.discoveryMethod,
      sourceDomain: candidate.sourceDomain,
      storedProvider: candidate.provider,
    });
    return {
      attemptId,
      previewId: null,
      verdict: 'BLOCKED',
      status: 'BLOCKED',
      blockCode: p.blockCode,
      blockers: p.blockers,
      warnings: [],
      inputMode,
      brf: candidate.brf,
      candidateId: candidate.id,
      context: {
        sourceKind: cls.sourceKind,
        provider: cls.provider,
        providerLabel: providerLabel(cls.provider),
        discoveryMethod: candidate.discoveryMethod,
        sourcePageUrl: candidate.sourcePageUrl,
        documentUrl: candidate.url,
        title: candidate.title,
        fetchStatus: candidate.fetchStatus,
      },
      expected: {
        documentType: candidate.suggestedDocumentType,
        fiscalYear: candidate.suggestedFiscalYear,
        organisationNumber: candidate.brf.organisationNumber,
      },
      detected: {
        organisationNumber: null,
        conflictingOrganisationNumbers: [],
        brfMatch: false,
        documentType: null,
        fiscalYear: null,
        fiscalYearVia: null,
        identityConfidence: 'LOW',
        evidence: [],
        hasExtractableText: false,
        pageCount: 0,
      },
      verdicts: {
        identity: 'LOW',
        year: 'UNKNOWN',
        documentType: 'UNCONFIRMED',
      },
      file: {
        originalFileName: p.fileName,
        fileSizeBytes: p.fileSizeBytes ?? 0,
        fileHash: p.fileHash ?? '',
      },
      duplicate: { sameBrf: null, otherBrfs: [] },
      existingDocumentForYear: null,
      willImportAs: null,
      sourceKind: cls.sourceKind,
      provider: cls.provider,
      fileHash: p.fileHash ?? '',
      fileSizeBytes: p.fileSizeBytes ?? 0,
      expiresAt: null,
    };
  }
}

// ---------------------------------------------------------------------------
// Rena hjälpfunktioner
// ---------------------------------------------------------------------------

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** BRF-113A §9/§10: server-hämtning kräver persisterad ALLOWED + http(s). */
export function canServerFetch(
  fetchStatus: DocumentFetchStatus,
  url: string,
): boolean {
  return fetchStatus === 'ALLOWED' && isBrowsableUrl(url);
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

function toAttemptSummary(
  a: Prisma.DocumentImportAttemptGetPayload<object>,
): ImportAttemptSummary {
  return {
    id: a.id,
    candidateId: a.candidateId,
    brfId: a.brfId,
    inputMode: a.inputMode,
    status: a.status,
    startedAt: a.startedAt.toISOString(),
    completedAt: a.completedAt?.toISOString() ?? null,
    originalFileName: a.originalFileName,
    fileSizeBytes: a.fileSizeBytes,
    fileHash: a.fileHash,
    fiscalYearExpected: a.fiscalYearExpected,
    identifiedFiscalYear: a.identifiedFiscalYear,
    identifiedOrganisationNumber: a.identifiedOrganisationNumber,
    identifiedBrfMatch: a.identifiedBrfMatch,
    identityVerdict: a.identityVerdict,
    yearVerdict: a.yearVerdict,
    documentTypeVerdict: a.documentTypeVerdict,
    blockCode: a.blockCode,
    blockers: a.blockers,
    warnings: a.warnings,
    duplicateStatus: a.duplicateStatus,
    duplicateDocumentId: a.duplicateDocumentId,
    previewExpiresAt: a.previewExpiresAt?.toISOString() ?? null,
    commitAttemptedAt: a.commitAttemptedAt?.toISOString() ?? null,
    commitResult: a.commitResult,
    commitError: a.commitError,
    documentId: a.documentId,
    errorMessage: a.errorMessage,
  };
}

// ---------------------------------------------------------------------------
// Ren härledning av uppgiftens tillstånd och ordning
// ---------------------------------------------------------------------------

export function deriveTaskState(task: InboxTask): InboxTaskState {
  const obs = task.observations;
  if (obs.some((o) => o.status === 'IMPORTED')) return 'IMPORTED';
  if (task.existingDocumentId) return 'ALREADY_EXISTS';
  const open = obs.filter((o) => o.status !== 'REJECTED');
  if (open.length === 0) return 'REJECTED';
  if (open.some((o) => o.identityConfidence === 'CONFLICT')) return 'CONFLICT';
  if (open.every((o) => o.fetchStatus === 'LINK_UNAVAILABLE'))
    return 'LINK_UNAVAILABLE';
  const strong = open.some(
    (o) =>
      o.identityConfidence === 'HIGH' || o.identityConfidence === 'VERY_HIGH',
  );
  const allBlocked = open.every((o) => o.fetchStatus === 'BLOCKED_BY_ROBOTS');
  if (allBlocked) return strong ? 'NEEDS_MANUAL_UPLOAD' : 'FETCH_BLOCKED';
  if (strong)
    return open.some((o) => o.pdfInspectedAt)
      ? 'READY_TO_IMPORT'
      : 'VERIFIED_REFERENCE';
  return 'PENDING_REVIEW';
}

const CONFIDENCE_RANK: Record<IdentityConfidence, number> = {
  VERY_HIGH: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
  CONFLICT: 0,
};

function pickPrimary(obs: InboxObservation[]): string {
  const open = obs.filter((o) => o.status !== 'REJECTED');
  const pool = open.length ? open : obs;
  return [...pool].sort((a, b) => {
    const c =
      CONFIDENCE_RANK[b.identityConfidence] -
      CONFIDENCE_RANK[a.identityConfidence];
    if (c !== 0) return c;
    const fa = a.fetchStatus === 'LINK_UNAVAILABLE' ? 1 : 0;
    const fb = b.fetchStatus === 'LINK_UNAVAILABLE' ? 1 : 0;
    if (fa !== fb) return fa - fb;
    return a.firstSeenAt.localeCompare(b.firstSeenAt);
  })[0].candidateId;
}

const STATE_RANK: Record<InboxTaskState, number> = {
  READY_TO_IMPORT: 0,
  VERIFIED_REFERENCE: 1,
  NEEDS_MANUAL_UPLOAD: 2,
  PENDING_REVIEW: 3,
  FETCH_BLOCKED: 4,
  CONFLICT: 5,
  LINK_UNAVAILABLE: 6,
  ALREADY_EXISTS: 7,
  IMPORTED: 8,
  REJECTED: 9,
};

/** Årsrank ur central policy: aktiva år i ordning, äldre därefter, okänt sist. */
function yearRank(year: number | null, activeYears: readonly number[]): number {
  if (year === null) return 10_000;
  const idx = activeYears.indexOf(year);
  if (idx >= 0) return idx;
  // Äldre år: nyare först, men efter alla aktiva.
  return 100 + (3000 - year);
}

export function compareTasks(
  a: InboxTask,
  b: InboxTask,
  activeYears: readonly number[],
): number {
  const y =
    yearRank(a.fiscalYear, activeYears) - yearRank(b.fiscalYear, activeYears);
  if (y !== 0) return y;
  const s = STATE_RANK[a.state] - STATE_RANK[b.state];
  if (s !== 0) return s;
  const best = (t: InboxTask) =>
    Math.max(
      ...t.observations.map((o) => CONFIDENCE_RANK[o.identityConfidence]),
    );
  const c = best(b) - best(a);
  if (c !== 0) return c;
  // Äldst först - risk att länken försvinner.
  return a.firstSeenAt.localeCompare(b.firstSeenAt);
}

function countBy<T>(
  items: readonly T[],
  key: (t: T) => string,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1;
  return out;
}
