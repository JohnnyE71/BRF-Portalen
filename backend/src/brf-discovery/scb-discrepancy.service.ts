import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScbBusinessRegistryClient } from '../scb-business-registry/scb-business-registry-client';
import { SCB_BUSINESS_REGISTRY_CLIENT } from '../scb-business-registry/scb-business-registry-client.token';
import { ScbBusinessRegistryError } from '../scb-business-registry/scb-business-registry.errors';
import { str } from '../scb-business-registry/population/scb-business-registry-population.provider';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import {
  classifyPopulationDiscrepancy,
  PopulationDiscrepancyClassification,
  ScbOrgLookupResult,
} from './population-discrepancy';
import { SourceType } from '../../generated/prisma/client';

export interface ScbDiscrepancyCheckResult extends PopulationDiscrepancyClassification {
  organisationNumber: string;
  municipalityCode: string;
  checkedAt: Date;
  scbResult: ScbOrgLookupResult | null;
}

function toLookupResult(row: Record<string, unknown>): ScbOrgLookupResult {
  return {
    scbOrganisationNumber: str(row, 'OrgNr') ?? '',
    name: str(row, 'Företagsnamn'),
    foretagsstatusKod: str(row, 'Företagsstatus, kod'),
    foretagsstatus: str(row, 'Företagsstatus'),
    registreringsstatusKod: str(row, 'Registrerad hos SKV, kod'),
    registreringsstatus: str(row, 'Registrerad hos SKV'),
    juridiskFormKod: str(row, 'Juridisk form, kod'),
    juridiskForm: str(row, 'Juridisk form'),
    sateskommunKod: str(row, 'Säteskommun, kod'),
    sateskommun: str(row, 'Säteskommun'),
    sateslanKod: str(row, 'Säteslän, kod'),
    sateslan: str(row, 'Säteslän'),
    postort: str(row, 'PostOrt'),
    registreringsdatum: str(row, 'Registreringsdatum'),
  };
}

/**
 * BRF-023C2 DEL 6/8: den ENDA platsen i hela BRF-023C/023C2-familjen som
 * gör ett SCB-anrop UTLÖST AV en mänsklig handling på coverage-sidan
 * (den explicita "Kontrollera mot SCB"-knappen, DEL 8) - `/brfs/population`
 * själv gör ALDRIG ett eget SCB-anrop vid vanlig sidvisning (DEL 6:
 * `ScbCoverageService` läser uteslutande redan persisterade
 * `ScbPopulationDiscrepancyCheck`-rader, se `getLatestCheck()` nedan).
 *
 * Återanvänder `ScbBusinessRegistryClient` OFÖRÄNDRAD (samma rate limiter
 * som alla andra SCB-anrop, DEL 8 punkt 5) - `fetchCompanies()` med ett
 * `variabler`-filter (`OrgNr (10 siffror)` = ett specifikt
 * organisationsnummer, dokumenterat i SCB:s egna exempelsidor, se
 * BRF-023A/023C DEL 2) istället för `Kategorier` (kommun-scopad hämtning).
 * Rör ALDRIG `Brf`/`BrfCandidate` (DEL 8 punkt 3) - skriver UTESLUTANDE
 * en ny `ScbPopulationDiscrepancyCheck`-rad.
 */
@Injectable()
export class ScbDiscrepancyService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(SCB_BUSINESS_REGISTRY_CLIENT)
    private readonly client: ScbBusinessRegistryClient | null,
  ) {}

  /** DEL 6: read-only läsning av senast PERSISTERADE kontroll - gör ALDRIG ett SCB-anrop. `null` = ingen kontroll gjord ännu ("Orsak ej fastställd" i UI). */
  async getLatestCheck(
    organisationNumber: string,
    municipalityCode: string,
  ): Promise<ScbDiscrepancyCheckResult | null> {
    const row = await this.prisma.scbPopulationDiscrepancyCheck.findFirst({
      where: { organisationNumber, municipalityCode },
      orderBy: { checkedAt: 'desc' },
    });
    if (!row) return null;
    return {
      reasonCode:
        row.reasonCode as PopulationDiscrepancyClassification['reasonCode'],
      reason: row.reason,
      detail: row.detail,
      organisationNumber: row.organisationNumber,
      municipalityCode: row.municipalityCode,
      checkedAt: row.checkedAt,
      scbResult: null,
    };
  }

  /**
   * DEL 26 (samma N+1-undvikande princip som `ScbCoverageService`): EN
   * batch-fråga för samtliga PORTAL_ONLY/CANDIDATE_ONLY-organisationsnummer
   * i en kommundetalj, istället för en fråga per rad. Returnerar den
   * senaste kontrollen per organisationsnummer.
   */
  async getLatestChecksBatch(
    organisationNumbers: string[],
    municipalityCode: string,
  ): Promise<Map<string, ScbDiscrepancyCheckResult>> {
    if (organisationNumbers.length === 0) return new Map();
    const rows = await this.prisma.scbPopulationDiscrepancyCheck.findMany({
      where: {
        organisationNumber: { in: organisationNumbers },
        municipalityCode,
      },
      orderBy: { checkedAt: 'desc' },
    });
    const result = new Map<string, ScbDiscrepancyCheckResult>();
    for (const row of rows) {
      // Rader kommer i checkedAt DESC-ordning - första träffen per org.nr är alltså redan den senaste.
      if (result.has(row.organisationNumber)) continue;
      result.set(row.organisationNumber, {
        reasonCode:
          row.reasonCode as PopulationDiscrepancyClassification['reasonCode'],
        reason: row.reason,
        detail: row.detail,
        organisationNumber: row.organisationNumber,
        municipalityCode: row.municipalityCode,
        checkedAt: row.checkedAt,
        scbResult: null,
      });
    }
    return result;
  }

  /**
   * DEL 8: den explicita, mänskligt utlösta kontrollen. EN targeted
   * `fetchCompanies()`-anrop (aldrig en kommun-fetch, aldrig en count).
   * `municipalityName` slås ALLTID upp via det officiella
   * Municipality-registret (aldrig ett fritextvärde från anroparen) -
   * samma princip som `classifyScope()` redan etablerar.
   */
  async checkOrganisation(params: {
    organisationNumber: string;
    municipalityCode: string;
  }): Promise<ScbDiscrepancyCheckResult> {
    if (!this.client) {
      throw new Error(
        'SCB Företagsregister är inte konfigurerat (certifikat/lösenord saknas i miljön).',
      );
    }
    const normalized = normalizeOrgNumberDigits(params.organisationNumber);
    if (normalized.length !== 10) {
      throw new BadRequestException(
        `Organisationsnumret "${params.organisationNumber}" är inte ett giltigt 10-siffrigt nummer.`,
      );
    }
    const municipality = await this.prisma.municipality.findUnique({
      where: { code: params.municipalityCode },
      select: { name: true },
    });
    if (!municipality) {
      throw new BadRequestException(
        `Okänd kommunkod "${params.municipalityCode}".`,
      );
    }
    const municipalityName = municipality.name;

    const requestBody = {
      variabler: [
        {
          Varde1: normalized,
          Varde2: '',
          Operator: 'ArLikaMed',
          Variabel: 'OrgNr (10 siffror)',
        },
      ],
    };

    let rawRows: unknown;
    try {
      rawRows = await this.client.fetchCompanies(requestBody);
    } catch (err) {
      throw new Error(
        `SCB-uppslagning misslyckades: ${err instanceof ScbBusinessRegistryError ? err.message : String(err)}`,
      );
    }

    const scbResult =
      Array.isArray(rawRows) &&
      rawRows.length > 0 &&
      typeof rawRows[0] === 'object' &&
      rawRows[0] !== null
        ? toLookupResult(rawRows[0] as Record<string, unknown>)
        : null;

    const classification = classifyPopulationDiscrepancy({
      requestedOrganisationNumber: normalized,
      expectedMunicipalityCode: params.municipalityCode,
      expectedMunicipalityName: municipalityName,
      scbResult,
    });

    const checkedAt = new Date();
    const source = await this.prisma.source.create({
      data: {
        type: SourceType.EXTERNAL_API,
        url: `scb://je/hamtaforetag?OrgNr=${normalized}`,
        description: `SCB Företagsregister – riktad avvikelsekontroll för organisationsnummer ${normalized} (BRF-023C2)`,
        capturedAt: checkedAt,
        reliability: 'HIGH',
      },
    });
    const sourceReference = await this.prisma.sourceReference.create({
      data: {
        sourceId: source.id,
        excerpt: JSON.stringify({
          requested: normalized,
          scbResult,
          classification,
        }),
      },
    });

    await this.prisma.scbPopulationDiscrepancyCheck.create({
      data: {
        organisationNumber: normalized,
        municipalityCode: params.municipalityCode,
        reasonCode: classification.reasonCode,
        reason: classification.reason,
        detail: classification.detail,
        sourceReferenceId: sourceReference.id,
        checkedAt,
      },
    });

    return {
      ...classification,
      organisationNumber: normalized,
      municipalityCode: params.municipalityCode,
      checkedAt,
      scbResult,
    };
  }
}
