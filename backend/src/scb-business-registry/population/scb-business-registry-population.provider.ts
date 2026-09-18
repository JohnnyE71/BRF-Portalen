import { Injectable, Logger } from '@nestjs/common';
import {
  PopulationErrorCategory,
  PopulationFetchOptions,
  PopulationFetchResult,
  PopulationProvider,
  PopulationRecordInput,
  emptyPopulationFetchQuality,
} from '../../brf-discovery/providers/population-provider.interface';
import { ScbBusinessRegistryClient } from '../scb-business-registry-client';
import { ScbBusinessRegistryError } from '../scb-business-registry.errors';
import { normalizeScbOrgNumber } from './scb-org-number';
import { BrfPopulationSource } from '../../../generated/prisma/client';

/**
 * BRF-023B DEL 4: den VERIFIERADE BRF-populationsdefinitionen (BRF-023A) -
 * ändra INTE utan ett nytt verifierat skäl (t.ex. en ny live-kontroll mot
 * SCB:s kategorier).
 */
export const SCB_BRF_JURIDISK_FORM_KOD = '53';
export const SCB_FORETAGSSTATUS_VERKSAM = '1';
export const SCB_REGISTRERINGSSTATUS_REGISTRERAD = '1';

/** BRF-023B DEL 5/11: SCB:s dokumenterade gräns - "maximalt 2 000 rader kan hämtas hem vid varje anrop". */
export const SCB_MAX_FETCH_ROWS = 2000;

/**
 * BRF-023B DEL 3/4: fast filter - juridisk form 53 (Bostadsrättsföreningar),
 * verksam, registrerad, avgränsat till EN säteskommun (SCB:s 4-siffriga
 * kod, aldrig ett fritextnamn - se DEL 3 i den anropande servicen).
 *
 * Exporterad fristående (BRF-023D DEL 7) så att kontaktpreview-tjänsten kan
 * återanvända EXAKT samma aktiva BRF-populationsfilter som denna provider -
 * ingen andra, parallell filterdefinition ska någonsin skapas.
 */
export function buildActiveBrfFilterBody(
  municipalityCode: string,
): Record<string, unknown> {
  return {
    Företagsstatus: SCB_FORETAGSSTATUS_VERKSAM,
    Registreringsstatus: SCB_REGISTRERINGSSTATUS_REGISTRERAD,
    Kategorier: [
      { Kategori: 'SätesKommun', Kod: [municipalityCode] },
      { Kategori: 'Juridisk form', Kod: [SCB_BRF_JURIDISK_FORM_KOD] },
    ],
  };
}

export interface ScbCountResult {
  count: number;
  /** DEL 5: count > SCB_MAX_FETCH_ROWS - fetch får INTE köras, kommunen kräver en separat partitioneringsstrategi (ej implementerad i denna sprint). */
  tooLarge: boolean;
}

/**
 * BRF-023B DEL 2: separat, källoberoende provider för SCB:s allmänna
 * Företagsregister - implementerar SAMMA `PopulationProvider`-kontrakt som
 * `SvenskBrfPopulationProvider`, men är en helt egen klass (ingen delad kod
 * med den, bortsett från det gemensamma interfacet). Bygger på den redan
 * isolerade, mTLS-autentiserade `ScbBusinessRegistryClient` (BRF-023A) -
 * rör ALDRIG certifikat/lösenord direkt, de stannar helt inne i klienten.
 *
 * Till skillnad från `SvenskBrfPopulationProvider` (fri webbtextcrawling,
 * ingen inbyggd "räkna före hämta"-mekanism) MÅSTE anroparen här alltid
 * anropa `countMunicipality()` FÖRST och godkänna resultatet innan
 * `fetchMunicipality()` anropas (DEL 5) - `fetchMunicipality()` gör
 * MEDVETET ingen egen intern count-kontroll, för att undvika ett dubbelt
 * SCB-anrop när anroparen (se `ScbPopulationDiscoveryService`) redan gjort
 * kontrollen.
 */
@Injectable()
export class ScbBusinessRegistryPopulationProvider implements PopulationProvider {
  readonly source = BrfPopulationSource.SCB_BUSINESS_REGISTRY;
  private readonly logger = new Logger(
    ScbBusinessRegistryPopulationProvider.name,
  );

  constructor(private readonly client: ScbBusinessRegistryClient) {}

  /** DEL 5: MÅSTE anropas och godkännas innan `fetchMunicipality()`. */
  async countMunicipality(municipalityCode: string): Promise<ScbCountResult> {
    const raw = await this.client.countCompanies(
      buildActiveBrfFilterBody(municipalityCode),
    );
    const count = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(count) || count < 0) {
      throw new ScbBusinessRegistryError(
        'UNEXPECTED_RESPONSE',
        `SCB:s count-svar kunde inte tolkas som ett icke-negativt tal: ${JSON.stringify(raw)}`,
      );
    }
    return { count, tooLarge: count > SCB_MAX_FETCH_ROWS };
  }

  /**
   * DEL 6: hämtar BRF-populationen för en redan count-godkänd kommun.
   * Anroparen ansvarar för att INTE anropa denna om `countMunicipality()`
   * gav `tooLarge: true` (DEL 5 - "STOPPA för den kommunen").
   */
  async fetchMunicipality(
    municipalityCode: string,
    options?: PopulationFetchOptions,
  ): Promise<PopulationFetchResult> {
    const quality = emptyPopulationFetchQuality();

    if (await options?.isCancelled?.()) {
      return {
        records: [],
        datasetVersion: null,
        quality,
        errorSamples: [],
        cancelled: true,
      };
    }

    let rawRows: unknown;
    try {
      rawRows = await this.client.fetchCompanies(
        buildActiveBrfFilterBody(municipalityCode),
      );
    } catch (err) {
      const category = classifyScbBusinessRegistryError(err);
      incrementQualityForCategory(quality, category);
      return {
        records: [],
        datasetVersion: null,
        quality,
        errorSamples: [
          {
            category,
            url: `scb://je/hamtaforetag?SätesKommun=${municipalityCode}`,
            message: err instanceof Error ? err.message : String(err),
          },
        ],
        cancelled: false,
      };
    }

    if (!Array.isArray(rawRows)) {
      quality.parseErrors += 1;
      return {
        records: [],
        datasetVersion: null,
        quality,
        errorSamples: [
          {
            category: 'PARSE_ERROR',
            url: `scb://je/hamtaforetag?SätesKommun=${municipalityCode}`,
            message:
              'SCB:s hamtaforetag-svar var inte en lista av företagsposter.',
          },
        ],
        cancelled: false,
      };
    }

    const records: PopulationRecordInput[] = [];
    for (const raw of rawRows) {
      quality.detailPagesAttempted += 1;
      if (typeof raw !== 'object' || raw === null) {
        quality.parseErrors += 1;
        quality.detailPagesFailed += 1;
        continue;
      }
      records.push(mapScbRow(raw as Record<string, unknown>));
      quality.detailPagesSucceeded += 1;
    }
    // Ett enda API-anrop (SCB:s API stödjer ingen paginering, DEL 11) -
    // "catalogPagesFetched" räknas ändå för att hålla kvalitetsräknarna
    // meningsfulla i UI (t.ex. "1 SCB-anrop genomfört").
    quality.catalogPagesFetched = 1;
    quality.catalogEntriesFound = rawRows.length;

    const deduped = dedupeByOrgNumber(records);
    quality.duplicatesRemoved = records.length - deduped.length;

    return {
      records: deduped,
      datasetVersion: null,
      quality,
      errorSamples: [],
      cancelled: false,
    };
  }
}

function incrementQualityForCategory(
  quality: ReturnType<typeof emptyPopulationFetchQuality>,
  category: PopulationErrorCategory,
): void {
  switch (category) {
    case 'TIMEOUT':
      quality.timeouts += 1;
      break;
    case 'HTTP_404':
      quality.http404 += 1;
      break;
    case 'REDIRECT_FAILURE':
      quality.redirectFailures += 1;
      break;
    case 'PARSE_ERROR':
      quality.parseErrors += 1;
      break;
    default:
      quality.otherHttpErrors += 1;
  }
}

/**
 * DEL 30: deterministisk felklassificering från klientens egna typade fel
 * - samma "switcha på källans redan typade reason"-princip som
 * `SvenskBrfPopulationProvider`s `classifySafeFetchError`. Certifikatfel
 * (`CERT_READ_ERROR`/`TLS_ERROR`) och konfigurationsfel klassas som
 * `OTHER_HTTP_ERROR` (ingen egen kategori finns i den delade
 * `PopulationErrorCategory`-unionen) - men behåller sitt fulla,
 * specifika felmeddelande i `errorSamples[].message`.
 */
export function classifyScbBusinessRegistryError(
  err: unknown,
): PopulationErrorCategory {
  if (!(err instanceof ScbBusinessRegistryError)) return 'OTHER_HTTP_ERROR';
  switch (err.reason) {
    case 'TIMEOUT':
      return 'TIMEOUT';
    case 'NOT_FOUND':
      return 'HTTP_404';
    case 'UNEXPECTED_RESPONSE':
      return 'PARSE_ERROR';
    default:
      // NETWORK_ERROR, UNAUTHORIZED, FORBIDDEN, RATE_LIMITED, SERVER_ERROR,
      // INVALID_REQUEST, CERT_READ_ERROR, TLS_ERROR, NOT_CONFIGURED.
      return 'OTHER_HTTP_ERROR';
  }
}

/** Exporterad (BRF-023C2) för återanvändning av EXAKT samma trimningsregel vid en targeted enskild-org.nr-uppslagning (se scb-discrepancy.service.ts) - ingen dubblettimplementation. */
export function str(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** SCB:s datumformat är "ÅÅÅÅ-MM-DD" - tolkas strikt, aldrig gissad vid avvikande format. */
function parseScbDate(value: string | null): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * DEL 7/8: mappar EN rå SCB-post (verifierade fältnamn, se BRF-023B DEL 1-
 * liveutforskning av `hamtaforetag`) till det källoberoende
 * `PopulationRecordInput`-kontraktet. `organisationNumber` blir `null` om
 * SCB:s org.nr inte klarar `normalizeScbOrgNumber()` - ALDRIG ett gissat/
 * trunkerat värde (DEL 7). DEL 28: Telefon/E-post läses MEDVETET INTE ut
 * här, trots att SCB returnerar dem i samma svar.
 */
export function mapScbRow(row: Record<string, unknown>): PopulationRecordInput {
  const orgResult = normalizeScbOrgNumber({
    orgNr: str(row, 'OrgNr'),
    peOrgNr: str(row, 'PeOrgNr'),
  });

  return {
    organisationNumber: orgResult.value,
    name: str(row, 'Företagsnamn') ?? '(namn saknas)',
    organisationForm: str(row, 'Juridisk form'),
    municipality: str(row, 'Säteskommun'),
    municipalityCode: str(row, 'Säteskommun, kod'),
    county: str(row, 'Säteslän'),
    // DEL 17/8: SCB:s postadress kan vara en förvaltar-/fakturaadress -
    // ALDRIG tolkad som fastighetens fysiska adress, bara metadata/evidens.
    address: str(row, 'PostAdress'),
    postalCode: str(row, 'PostNr'),
    city: str(row, 'PostOrt'),
    registrationDate: parseScbDate(str(row, 'Registreringsdatum')),
    sourceStatus: str(row, 'Företagsstatus'),
    sourceRecordIdentity:
      orgResult.value ??
      orgResult.rawOrgNr ??
      orgResult.rawPeOrgNr ??
      str(row, 'Företagsnamn') ??
      'okänd',
  };
}

/** Säkerhetsnät (samma mönster som SvenskBrfPopulationProvider) - SCB:s eget svar bör redan vara dubblettfritt, men org.nr är den enda pålitliga identiteten om det ändå skulle förekomma. */
function dedupeByOrgNumber(
  records: PopulationRecordInput[],
): PopulationRecordInput[] {
  const seen = new Set<string>();
  const result: PopulationRecordInput[] = [];
  for (const record of records) {
    const key = record.organisationNumber;
    if (key === null) {
      result.push(record);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(record);
  }
  return result;
}
