import { BolagsverketConfig } from './config/bolagsverket-config';
import { BolagsverketAuthService } from './auth/bolagsverket-auth.service';
import { BolagsverketHttpClient } from './http/bolagsverket-http-client';
import { BolagsverketApiError } from './http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from './dto/bolagsverket-organisation.dto';
import { mapBolagsverketOrganisation } from './mapping/organisation-mapper';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';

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
}
