import { Inject, Injectable } from '@nestjs/common';
import { BolagsverketClientService } from '../../bolagsverket/bolagsverket-client.service';
import { BolagsverketApiError } from '../../bolagsverket/http/bolagsverket-api.errors';
import {
  BOLAGSVERKET_CONFIG,
  BolagsverketConfig,
} from '../../bolagsverket/config/bolagsverket-config';
import { BOLAGSVERKET_CLIENT } from '../../bolagsverket/bolagsverket-client.token';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import { PopulationRecordInput } from '../providers/population-provider.interface';
import { classifyOrganisation } from './classify-bolagsverket-verification';
import { compareCandidateNames, NameComparison } from './name-comparison';

export type BolagsverketVerificationOutcome =
  | 'VERIFIED_BRF'
  | 'NOT_BRF'
  | 'NOT_FOUND'
  | 'IDENTITY_CONFLICT'
  | 'LOOKUP_ERROR'
  | 'NOT_VERIFIABLE';

export interface BolagsverketVerificationResult {
  outcome: BolagsverketVerificationOutcome;
  /** Normaliserat org.nr som faktiskt slogs upp - null om NOT_VERIFIABLE (inget att slå upp). */
  organisationNumberRequested: string | null;
  bolagsverketName: string | null;
  bolagsverketOrganisationForm: string | null;
  bolagsverketOrganisationFormKod: string | null;
  bolagsverketRawOrganisationNumber: string | null;
  // BRF-055B DEL 7: Bolagsverkets REGISTRERADE korrespondensadress - INTE
  // nödvändigtvis föreningens fysiska fastighetsadress (se CLAUDE.md/
  // BRF-055B: kan vara en förvaltares egen adress). Sparas ändå additivt,
  // eftersom BRF-055B visade att just denna adress (jämförd mot ett annat
  // kommun-scopeat SCB-uppslag) är den konkreta signal som förklarar VARFÖR
  // en fysiskt Mölndal-baserad förening kan sakna i Mölndals SCB-population.
  // Endast satt för VERIFIED_BRF/NOT_BRF (org faktiskt hittad) - null annars.
  bolagsverketStreet: string | null;
  bolagsverketPostalCode: string | null;
  bolagsverketPostalCity: string | null;
  bolagsverketCareOf: string | null;
  /** §6: sekundär namnkontroll - satt ENDAST för VERIFIED_BRF. */
  nameComparison: NameComparison | null;
  nameConflict: boolean;
  errorMessage: string | null;
  /**
   * Den faktiskt anropade endpointen (utan Authorization-header/token) - för
   * provenance (§8, createBolagsverketSource). Null om inget nätverksanrop
   * gjordes (NOT_VERIFIABLE).
   */
  requestUrl: string | null;
  verifiedAt: Date;
}

function notVerifiable(verifiedAt: Date): BolagsverketVerificationResult {
  return {
    outcome: 'NOT_VERIFIABLE',
    organisationNumberRequested: null,
    bolagsverketName: null,
    bolagsverketOrganisationForm: null,
    bolagsverketOrganisationFormKod: null,
    bolagsverketRawOrganisationNumber: null,
    bolagsverketStreet: null,
    bolagsverketPostalCode: null,
    bolagsverketPostalCity: null,
    bolagsverketCareOf: null,
    nameComparison: null,
    nameConflict: false,
    errorMessage: null,
    requestUrl: null,
    verifiedAt,
  };
}

function lookupError(
  normalized: string,
  verifiedAt: Date,
  requestUrl: string | null,
  message: string,
): BolagsverketVerificationResult {
  return {
    outcome: 'LOOKUP_ERROR',
    organisationNumberRequested: normalized,
    bolagsverketName: null,
    bolagsverketOrganisationForm: null,
    bolagsverketOrganisationFormKod: null,
    bolagsverketRawOrganisationNumber: null,
    bolagsverketStreet: null,
    bolagsverketPostalCode: null,
    bolagsverketPostalCity: null,
    bolagsverketCareOf: null,
    nameComparison: null,
    nameConflict: false,
    errorMessage: message,
    requestUrl,
    verifiedAt,
  };
}

/**
 * BRF-019E: verifieringslagret mellan ExistingBrfMatcher och
 * BrfCandidate-skapande (se BrfPopulationDiscoveryService.execute()).
 * Återanvänder den BEFINTLIGA, redan produktionsverifierade
 * `BolagsverketClientService` (OAuth-cache + rate limiter, se
 * bolagsverket/http/bolagsverket-http-client.ts) - duplicerar INGEN egen
 * HTTP-/auth-implementation (§7). `client`/`config` är `null` när
 * Bolagsverket-integrationen inte är konfigurerad (helt normalt i
 * utveckling/tester) - `verify()` degraderar då varje uppslag till
 * LOOKUP_ERROR (tekniskt, retrybart) istället för att krascha.
 */
@Injectable()
export class BolagsverketCandidateVerificationService {
  constructor(
    @Inject(BOLAGSVERKET_CLIENT)
    private readonly client: Pick<
      BolagsverketClientService,
      'getOrganisation'
    > | null,
    @Inject(BOLAGSVERKET_CONFIG)
    private readonly config: BolagsverketConfig | null,
  ) {}

  private requestUrl(): string | null {
    return this.config ? `${this.config.apiBaseUrl}/organisationer` : null;
  }

  /**
   * §5: saknat/otolkbart organisationsnummer -> NOT_VERIFIABLE, INGET
   * nätverksanrop och INGEN gissning via namn-/fuzzy-matchning.
   */
  async verify(
    record: PopulationRecordInput,
  ): Promise<BolagsverketVerificationResult> {
    const verifiedAt = new Date();
    if (!record.organisationNumber) {
      return notVerifiable(verifiedAt);
    }
    const normalized = normalizeOrgNumberDigits(record.organisationNumber);
    if (normalized.length !== 10) {
      return notVerifiable(verifiedAt);
    }

    const requestUrl = this.requestUrl();
    if (!this.client) {
      return lookupError(
        normalized,
        verifiedAt,
        requestUrl,
        'Bolagsverket-integrationen är inte konfigurerad (BOLAGSVERKET_CLIENT saknas).',
      );
    }

    try {
      const org = await this.client.getOrganisation(normalized);
      const classification = classifyOrganisation(normalized, org);

      let nameComparison: NameComparison | null = null;
      let nameConflict = false;
      if (classification.outcome === 'VERIFIED_BRF' && org.name) {
        const cmp = compareCandidateNames(record.name, org.name);
        nameComparison = cmp.comparison;
        nameConflict = cmp.comparison === 'NAME_CONFLICT';
      }

      return {
        outcome: classification.outcome,
        organisationNumberRequested: normalized,
        bolagsverketName: org.name,
        bolagsverketOrganisationForm: org.organisationForm,
        bolagsverketOrganisationFormKod: classification.organisationFormKod,
        bolagsverketRawOrganisationNumber: org.rawOrganisationNumber,
        bolagsverketStreet: org.street,
        bolagsverketPostalCode: org.postalCode,
        bolagsverketPostalCity: org.postalCity,
        bolagsverketCareOf: org.careOf,
        nameComparison,
        nameConflict,
        errorMessage: null,
        requestUrl,
        verifiedAt,
      };
    } catch (err) {
      const isNotFound =
        err instanceof BolagsverketApiError && err.reason === 'NOT_FOUND';
      if (isNotFound) {
        return {
          outcome: 'NOT_FOUND',
          organisationNumberRequested: normalized,
          bolagsverketName: null,
          bolagsverketOrganisationForm: null,
          bolagsverketOrganisationFormKod: null,
          bolagsverketRawOrganisationNumber: null,
          bolagsverketStreet: null,
          bolagsverketPostalCode: null,
          bolagsverketPostalCity: null,
          bolagsverketCareOf: null,
          nameComparison: null,
          nameConflict: false,
          errorMessage: null,
          requestUrl,
          verifiedAt,
        };
      }
      // §4: alla ANDRA fel (AUTH_FAILED/RATE_LIMITED/TIMEOUT/NETWORK_ERROR/
      // SERVER_ERROR/UNEXPECTED_RESPONSE/NOT_CONFIGURED/INVALID_REQUEST) är
      // tekniska och retrybara - INTE ett Bolagsverket-avvisande.
      return lookupError(
        normalized,
        verifiedAt,
        requestUrl,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}
