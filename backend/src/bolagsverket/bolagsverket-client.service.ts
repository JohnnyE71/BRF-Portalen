import { BolagsverketConfig } from './config/bolagsverket-config';
import { BolagsverketAuthService } from './auth/bolagsverket-auth.service';
import { BolagsverketHttpClient } from './http/bolagsverket-http-client';
import { BolagsverketApiError } from './http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from './dto/bolagsverket-organisation.dto';
import { mapBolagsverketOrganisation } from './mapping/organisation-mapper';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { isSafeDocumentId } from './documents/bolagsverket-document-list.contract';

/**
 * Högnivå-klient: det enda BRF-Portalen-kod utanför denna mapp normalt ska
 * behöva prata med. Slår ihop auth + HTTP-transport + mapping bakom EN
 * metod per verksamhetsbehov, så att Bolagsverkets råa svarsformat aldrig
 * läcker ut till diff-/pilot-/provenance-lagren (krav #3).
 *
 * BRF-004D-B: sökväg/metod BEKRÄFTAD mot testmiljön "accept2" (VärdefullaDatamängder
 * v1, hämtad via WSO2 devportalens Swagger-export) - POST /organisationer med
 * JSON-kroppen { identitetsbeteckning }, INTE GET mot en path-parameter som
 * ursprungligen antogs. Svaret är { organisationer: Organisation[] } - en
 * tom lista betyder att organisationen inte hittades (denna API-familj
 * signalerar NOT_FOUND via ett tomt fält i ett 200-svar, inte via HTTP 404).
 */
const ORGANISATION_LOOKUP_PATH = '/organisationer';
/**
 * BRF-110: verifierade mot den officiella OpenAPI-definitionen för samma
 * API-produkt (se documents/bolagsverket-document-list.contract.ts och
 * contracts/vardefulla-datamangder-v1.openapi.json). Samma scope som
 * organisationsuppslaget.
 */
const DOCUMENT_LIST_PATH = '/dokumentlista';
const DOCUMENT_FETCH_PATH_PREFIX = '/dokument/';

export class BolagsverketClientService {
  constructor(
    private readonly config: BolagsverketConfig,
    private readonly httpClient: BolagsverketHttpClient,
  ) {}

  static create(
    config: BolagsverketConfig,
    fetchFn: typeof fetch = fetch,
  ): BolagsverketClientService {
    const auth = new BolagsverketAuthService(config, fetchFn);
    const httpClient = new BolagsverketHttpClient(config, auth, fetchFn);
    return new BolagsverketClientService(config, httpClient);
  }

  async getOrganisation(
    organisationNumber: string,
  ): Promise<BolagsverketOrganisation> {
    const normalized = normalizeOrgNumberDigits(organisationNumber);
    if (normalized.length !== 10) {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        `"${organisationNumber}" är inte ett giltigt 10-siffrigt organisationsnummer.`,
      );
    }

    const raw = await this.httpClient.postJson(ORGANISATION_LOOKUP_PATH, {
      identitetsbeteckning: normalized,
    });
    if (!raw || typeof raw !== 'object') {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        `Bolagsverket returnerade ett svar som inte var ett JSON-objekt för ${normalized}.`,
      );
    }

    const list = (raw as { organisationer?: unknown }).organisationer;
    if (!Array.isArray(list) || list.length === 0) {
      throw new BolagsverketApiError(
        'NOT_FOUND',
        `Bolagsverket hittade ingen organisation för ${normalized}.`,
      );
    }
    // Array.isArray() narrows `unknown` till `any[]` i TS lib-definitionen -
    // explicit cast till `unknown[]` håller kvar den säkra typen.
    const first = (list as unknown[])[0];
    if (!first || typeof first !== 'object') {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        `Bolagsverket returnerade en oväntad post i organisationer-listan för ${normalized}.`,
      );
    }
    return mapBolagsverketOrganisation(
      normalized,
      first as Record<string, unknown>,
    );
  }

  /**
   * BRF-110: POST /dokumentlista - RÅTT svar (tolkas av
   * `parseDokumentlistaSvar()` i contract-modulen, så kontraktslogiken
   * förblir ren och testbar utan nätverk). Kostar exakt ETT anrop oavsett
   * hur många räkenskapsår svaret täcker.
   */
  async listAnnualReportDocumentsRaw(
    organisationNumber: string,
  ): Promise<unknown> {
    const normalized = normalizeOrgNumberDigits(organisationNumber);
    if (normalized.length !== 10) {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        `"${organisationNumber}" är inte ett giltigt 10-siffrigt organisationsnummer.`,
      );
    }
    return this.httpClient.postJson(DOCUMENT_LIST_PATH, {
      identitetsbeteckning: normalized,
    });
  }

  /**
   * BRF-110: GET /dokument/{dokumentId} -> application/zip. Dokument-id:t
   * används ENBART som ett path-segment enligt kontraktet, efter en
   * konservativ teckenkontroll (sprintkrav 38) - aldrig en fri URL.
   */
  async fetchAnnualReportDocument(
    dokumentId: string,
  ): Promise<{ bytes: Buffer; contentType: string | null; status: number }> {
    if (!isSafeDocumentId(dokumentId)) {
      throw new BolagsverketApiError(
        'INVALID_REQUEST',
        'Dokument-id:t innehåller tecken som inte tillåts i en sökväg.',
      );
    }
    return this.httpClient.getBinary(
      `${DOCUMENT_FETCH_PATH_PREFIX}${encodeURIComponent(dokumentId)}`,
    );
  }
}
