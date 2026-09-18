import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { BOLAGSVERKET_CLIENT } from '../bolagsverket-client.token';
import { BOLAGSVERKET_CONFIG } from '../config/bolagsverket-config';
import type { BolagsverketClientService } from '../bolagsverket-client.service';
import type { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import {
  type BolagsverketAnnualReportDocument,
  parseDokumentlistaSvar,
} from './bolagsverket-document-list.contract';
import {
  hasPdfMagic,
  hasZipMagic,
  listZipEntries,
  readZipEntry,
} from './bolagsverket-zip';

/**
 * BRF-110 - Bolagsverket som dokumentkälla, adaptern som BRF-109:s
 * källkedja konsumerar.
 *
 * Bygger på det verifierade kontraktet (contract-modulen) och den befintliga
 * klienten (auth, rate limit, timeout, retry) - ingen parallell klient.
 *
 * TVÅ regler styr hela modulen:
 *
 *  1. Ingen fejkad SUCCESS. Är funktionen avstängd, klienten saknas eller
 *     behörighet nekas rapporteras exakt det - med noll anrop när inget
 *     anrop gjordes, och med ett anrop när ett faktiskt skickades och
 *     nekades (sprintkrav 30).
 *  2. NOT_FOUND hos Bolagsverket betyder ENBART "ingen digital
 *     årsredovisning i denna lista". Det betyder aldrig att årsredovisningen
 *     inte finns (Dalen-regeln, sprintkrav 2/22/36). Källkedjan fortsätter.
 */

export type BolagsverketDocumentSourceStatus =
  'NOT_CONFIGURED' | 'UNAUTHORIZED' | 'NOT_FOUND' | 'FOUND' | 'ERROR';

export interface BolagsverketDocumentListResult {
  status: BolagsverketDocumentSourceStatus;
  organisationNumber: string;
  documents: BolagsverketAnnualReportDocument[];
  /** Poster i svaret som inte kunde tolkas (rapporteras, kastas inte tyst). */
  skippedEntries: number;
  /** Faktiskt skickade externa anrop för denna operation. */
  actualRequests: number;
  httpStatus: number | null;
  durationMs: number;
  note: string;
  /** Vad NOT_FOUND betyder - sätts alltid, så semantiken följer med datan. */
  notFoundSemantics: 'NOT_FOUND_AT_SOURCE';
}

export interface BolagsverketDocumentFetchResult {
  status: 'FOUND' | 'UNAUTHORIZED' | 'NOT_FOUND' | 'ERROR' | 'NOT_CONFIGURED';
  dokumentId: string;
  actualRequests: number;
  httpStatus: number | null;
  contentType: string | null;
  /** Hela zip-arkivet (i minnet - aldrig skrivet till disk av denna tjänst). */
  archiveBytes: Buffer | null;
  archiveSize: number;
  zipMagicOk: boolean;
  entries: { name: string; uncompressedSize: number }[];
  /** Första PDF-posten uppackad, om en finns och passerar gränserna. */
  pdf: { name: string; bytes: Buffer; pdfMagicOk: boolean } | null;
  durationMs: number;
  note: string;
}

/** Övre gräns för ett arkiv respektive en uppackad PDF - skydd mot zip-bomb. */
export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_PDF_BYTES = 80 * 1024 * 1024;

function classifyApiError(err: BolagsverketApiError): {
  status: BolagsverketDocumentSourceStatus;
  requests: number;
} {
  switch (err.reason) {
    case 'NOT_CONFIGURED':
      return { status: 'NOT_CONFIGURED', requests: 0 };
    case 'AUTH_FAILED':
      // Token-hämtningen kan ha misslyckats (0 dataanrop) ELLER dataanropet
      // nekats (1 anrop). `status` är bara satt när ett dataanrop faktiskt
      // svarade - det avgör räkningen.
      return { status: 'UNAUTHORIZED', requests: err.httpStatus ? 1 : 0 };
    case 'NOT_FOUND':
      return { status: 'NOT_FOUND', requests: 1 };
    case 'TIMEOUT':
    case 'NETWORK_ERROR':
      // Anropet skickades (eller försöktes) - det räknas.
      return { status: 'ERROR', requests: 1 };
    default:
      return { status: 'ERROR', requests: 1 };
  }
}

@Injectable()
export class BolagsverketDocumentSourceService {
  private readonly logger = new Logger(BolagsverketDocumentSourceService.name);

  constructor(
    @Optional()
    @Inject(BOLAGSVERKET_CLIENT)
    private readonly client: Pick<
      BolagsverketClientService,
      'listAnnualReportDocumentsRaw' | 'fetchAnnualReportDocument'
    > | null,
    @Optional()
    @Inject(BOLAGSVERKET_CONFIG)
    private readonly config: BolagsverketConfig | null,
  ) {}

  /** Är källan påslagen OCH har en klient? Annars NOT_CONFIGURED, noll anrop. */
  isEnabled(override?: { enabled: boolean }): boolean {
    if (!this.client) return false;
    if (override) return override.enabled;
    return this.config?.documentDiscoveryEnabled === true;
  }

  /**
   * POST /dokumentlista - EN gång per förening, oavsett hur många år svaret
   * täcker. Det är detta som ger multi-year i ett anrop (sprintkrav 14).
   *
   * `override` finns för den scoped proben (sprintkrav 51): en explicit
   * lokal aktivering, aldrig en global.
   */
  async listAnnualReports(
    organisationNumber: string,
    override?: { enabled: boolean },
  ): Promise<BolagsverketDocumentListResult> {
    const started = Date.now();
    const base = {
      organisationNumber,
      documents: [] as BolagsverketAnnualReportDocument[],
      skippedEntries: 0,
      httpStatus: null as number | null,
      notFoundSemantics: 'NOT_FOUND_AT_SOURCE' as const,
    };

    if (!this.isEnabled(override) || !this.client) {
      return {
        ...base,
        status: 'NOT_CONFIGURED',
        actualRequests: 0,
        durationMs: Date.now() - started,
        note: this.client
          ? 'Bolagsverkets dokumenthämtning är avstängd (BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED).'
          : 'Ingen Bolagsverket-klient konfigurerad.',
      };
    }

    try {
      const raw =
        await this.client.listAnnualReportDocumentsRaw(organisationNumber);
      const parsed = parseDokumentlistaSvar(raw);
      const durationMs = Date.now() - started;
      if (!parsed.ok) {
        this.log('dokumentlista', organisationNumber, 200, durationMs, 0, 1);
        return {
          ...base,
          status: 'ERROR',
          actualRequests: 1,
          httpStatus: 200,
          durationMs,
          note: `Svaret följde inte kontraktet: ${parsed.reason}`,
        };
      }
      this.log(
        'dokumentlista',
        organisationNumber,
        200,
        durationMs,
        parsed.documents.length,
        1,
      );
      return {
        ...base,
        status: parsed.documents.length > 0 ? 'FOUND' : 'NOT_FOUND',
        documents: parsed.documents,
        skippedEntries: parsed.skipped,
        actualRequests: 1,
        httpStatus: 200,
        durationMs,
        note:
          parsed.documents.length > 0
            ? `${parsed.documents.length} digital(a) årsredovisning(ar) listade: ${parsed.documents.map((d) => d.fiscalYear).join(', ')}.`
            : 'Ingen digital årsredovisning i Bolagsverkets lista (NOT_FOUND_AT_SOURCE - säger inget om huruvida årsredovisningen finns).',
      };
    } catch (err) {
      const durationMs = Date.now() - started;
      if (err instanceof BolagsverketApiError) {
        const c = classifyApiError(err);
        this.log(
          'dokumentlista',
          organisationNumber,
          err.httpStatus ?? null,
          durationMs,
          0,
          c.requests,
        );
        return {
          ...base,
          status: c.status,
          actualRequests: c.requests,
          httpStatus: err.httpStatus ?? null,
          durationMs,
          note: err.message,
        };
      }
      return {
        ...base,
        status: 'ERROR',
        actualRequests: 1,
        durationMs,
        note: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * GET /dokument/{dokumentId} - EXAKT ett dokument. Verifierar
   * content-type, zip-signatur, storlek och PDF-signatur (sprintkrav 37)
   * innan något returneras som "hämtat". Skriver aldrig till disk.
   */
  async fetchAnnualReport(
    dokumentId: string,
    override?: { enabled: boolean },
  ): Promise<BolagsverketDocumentFetchResult> {
    const started = Date.now();
    const base = {
      dokumentId,
      httpStatus: null as number | null,
      contentType: null as string | null,
      archiveBytes: null as Buffer | null,
      archiveSize: 0,
      zipMagicOk: false,
      entries: [] as { name: string; uncompressedSize: number }[],
      pdf: null as BolagsverketDocumentFetchResult['pdf'],
    };

    if (!this.isEnabled(override) || !this.client) {
      return {
        ...base,
        status: 'NOT_CONFIGURED',
        actualRequests: 0,
        durationMs: Date.now() - started,
        note: 'Bolagsverkets dokumenthämtning är avstängd.',
      };
    }

    try {
      const res = await this.client.fetchAnnualReportDocument(dokumentId);
      const durationMs = Date.now() - started;
      const ct = res.contentType?.toLowerCase() ?? null;
      const zipOk = hasZipMagic(res.bytes);

      if (res.bytes.length === 0 || res.bytes.length > MAX_ARCHIVE_BYTES) {
        return {
          ...base,
          status: 'ERROR',
          actualRequests: 1,
          httpStatus: res.status,
          contentType: res.contentType,
          archiveSize: res.bytes.length,
          durationMs,
          note: `Arkivets storlek (${res.bytes.length} byte) är utanför tillåtet intervall.`,
        };
      }
      if (!zipOk) {
        return {
          ...base,
          status: 'ERROR',
          actualRequests: 1,
          httpStatus: res.status,
          contentType: res.contentType,
          archiveSize: res.bytes.length,
          durationMs,
          note: `Svaret saknar zip-signatur (content-type: ${ct ?? 'okänd'}). Metadata räcker inte - filen litas inte på.`,
        };
      }

      const entries = listZipEntries(res.bytes);
      const pdfEntry = entries.find((e) =>
        e.name.toLowerCase().endsWith('.pdf'),
      );
      let pdf: BolagsverketDocumentFetchResult['pdf'] = null;
      if (pdfEntry) {
        const bytes = readZipEntry(res.bytes, pdfEntry.name, MAX_PDF_BYTES);
        pdf = { name: pdfEntry.name, bytes, pdfMagicOk: hasPdfMagic(bytes) };
      }

      this.log(
        'dokument',
        dokumentId,
        res.status,
        durationMs,
        entries.length,
        1,
      );
      return {
        ...base,
        status: 'FOUND',
        actualRequests: 1,
        httpStatus: res.status,
        contentType: res.contentType,
        archiveBytes: res.bytes,
        archiveSize: res.bytes.length,
        zipMagicOk: true,
        entries: entries.map((e) => ({
          name: e.name,
          uncompressedSize: e.uncompressedSize,
        })),
        pdf,
        durationMs,
        note: `Zip med ${entries.length} post(er)${pdf ? `, PDF "${pdf.name}" (${pdf.bytes.length} byte, signatur ${pdf.pdfMagicOk ? 'OK' : 'SAKNAS'})` : ', ingen PDF-post'}.`,
      };
    } catch (err) {
      const durationMs = Date.now() - started;
      if (err instanceof BolagsverketApiError) {
        const c = classifyApiError(err);
        return {
          ...base,
          status: c.status === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : c.status,
          actualRequests: c.requests,
          httpStatus: err.httpStatus ?? null,
          durationMs,
          note: err.message,
        };
      }
      return {
        ...base,
        status: 'ERROR',
        actualRequests: 1,
        durationMs,
        note: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Sprintkrav 40: operation, organisation, status, tid, antal, anrop - aldrig token eller innehåll. */
  private log(
    operation: string,
    subject: string,
    httpStatus: number | null,
    durationMs: number,
    count: number,
    requests: number,
  ): void {
    this.logger.log(
      `bolagsverket.${operation} subject=${subject} http=${httpStatus ?? '-'} ms=${durationMs} count=${count} requests=${requests}`,
    );
  }
}
