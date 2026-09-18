import { classifyOrganisation } from '../brf-discovery/verification/classify-bolagsverket-verification';
import { compareCandidateNames } from '../brf-discovery/verification/name-comparison';
import { BrfFieldName } from '../../generated/prisma/client';
import { BolagsverketOrganisation } from '../bolagsverket/dto/bolagsverket-organisation.dto';

/**
 * BRF-084A: ren klassificerings-/diff-logik för legacy-BRF-uppdateringen -
 * INGEN databas-/nätverksåtkomst, INGET `main()`/körbart entrypoint. Medvetet
 * SKILD från `pilot/legacy-official-data-refresh.pilot.cli.ts` (som
 * importerar HÄRIFRÅN) - en tidigare version hade dessa exporterade
 * funktioner direkt i CLI-filen, vilket gjorde att ETT test-imports av dem
 * (`import { x } from './xxx.pilot.cli'`) TRIGGADE CLI-filens ovillkorliga
 * `main().catch(...)` vid modul-laddning, och därmed en riktig, oavsiktlig
 * körning mot BÅDE dev-databasen OCH Bolagsverkets produktions-API (199
 * riktiga anrop) bara genom att köra testsviten. Lösningen är strukturell,
 * inte en execution-guard (`require.main===module` fungerar inte pålitligt
 * i detta ESM/CJS-blandade projekt, se package.json/tsconfig `module`):
 * ren logik hamnar ALDRIG i en fil som också har ett körbart `main()`.
 */

export type ResultGroup =
  | 'NO_CHANGE'
  | 'SAFE_TO_UPDATE'
  | 'NEEDS_REVIEW'
  | 'INACTIVE'
  | 'IDENTITY_CONFLICT'
  | 'OFFICIAL_LOOKUP_FAILED';

export const FIELD_LABELS = [
  'name',
  'correspondenceStreet',
  'correspondencePostalCode',
  'correspondencePostalCity',
  'correspondenceCareOf',
  'organisationForm',
  'status',
] as const;
export type FieldLabel = (typeof FIELD_LABELS)[number];

export const FIELD_TO_BRF_FIELD_NAME: Record<FieldLabel, BrfFieldName> = {
  name: BrfFieldName.NAME,
  correspondenceStreet: BrfFieldName.CORRESPONDENCE_STREET,
  correspondencePostalCode: BrfFieldName.CORRESPONDENCE_POSTAL_CODE,
  correspondencePostalCity: BrfFieldName.CORRESPONDENCE_POSTAL_CITY,
  correspondenceCareOf: BrfFieldName.CORRESPONDENCE_CARE_OF,
  organisationForm: BrfFieldName.ORGANISATION_FORM,
  status: BrfFieldName.STATUS,
};

export interface FieldDiff {
  field: FieldLabel;
  currentValue: string | null;
  officialValue: string;
}

export interface LegacyBrfRow {
  id: string;
  organisationNumber: string | null;
  name: string;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  correspondenceCareOf: string | null;
  organisationForm: string | null;
  status: string | null;
}

function nonEmpty(v: string | null | undefined): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

export function computeDiffs(
  current: LegacyBrfRow,
  org: BolagsverketOrganisation,
): FieldDiff[] {
  const officialByField: Record<FieldLabel, string | null> = {
    name: org.name,
    correspondenceStreet: org.street,
    correspondencePostalCode: org.postalCode,
    correspondencePostalCity: org.postalCity,
    correspondenceCareOf: org.careOf,
    organisationForm: org.organisationForm,
    status: org.status,
  };
  const diffs: FieldDiff[] = [];
  for (const field of FIELD_LABELS) {
    const official = officialByField[field];
    // DEL 5: officiellt TOMT värde skriver ALDRIG över - oavsett nuvarande värde.
    if (!nonEmpty(official)) continue;
    const currentValue = current[field];
    if (currentValue !== official) {
      diffs.push({ field, currentValue, officialValue: official });
    }
  }
  return diffs;
}

export interface LegacyClassification {
  group: ResultGroup;
  diffs: FieldDiff[];
  detail: string;
}

/**
 * DEL 2/3/5/7/14: ren klassificeringsfunktion. Tar ett REDAN hämtat
 * Bolagsverket-svar (eller `null` vid ett misslyckat uppslag) och avgör
 * resultatgrupp + fältdiff. Testbar utan en riktig Bolagsverket-integration
 * (samma mönster som BRF-083 SPÅR B:s `classifyOrganisation`/
 * `classifyActivityFromLookup`-komposition).
 */
export function classifyLegacyBrf(
  row: LegacyBrfRow,
  normalizedOrgNumber: string,
  org: BolagsverketOrganisation | null,
  lookupError: string | null,
): LegacyClassification {
  if (org === null) {
    return {
      group: 'OFFICIAL_LOOKUP_FAILED',
      diffs: [],
      detail: lookupError ?? 'Bolagsverket-uppslag misslyckades.',
    };
  }

  const identity = classifyOrganisation(normalizedOrgNumber, org);
  if (identity.outcome === 'IDENTITY_CONFLICT') {
    return {
      group: 'IDENTITY_CONFLICT',
      diffs: [],
      detail: `Bolagsverkets svar gällde org.nr ${org.rawOrganisationNumber}, inte ${row.organisationNumber} - DO_NOT_UPDATE.`,
    };
  }
  if (identity.outcome === 'NOT_BRF') {
    return {
      group: 'NEEDS_REVIEW',
      diffs: [],
      detail:
        'Bolagsverket anger en annan juridisk form än bostadsrättsförening för en redan importerad BRF - oväntat, kräver mänsklig granskning.',
    };
  }

  // identity.outcome === 'VERIFIED_BRF' härifrån.
  if (nonEmpty(org.status)) {
    return {
      group: 'INACTIVE',
      diffs: [],
      detail: `Avregistrerad hos Bolagsverket: "${org.status}" - rapporteras separat, inga fält uppdaterade denna sprint (DEL 14).`,
    };
  }

  if (org.name) {
    const cmp = compareCandidateNames(row.name, org.name);
    if (cmp.comparison === 'NAME_CONFLICT') {
      return {
        group: 'NEEDS_REVIEW',
        diffs: [],
        detail: `Namnkonflikt: lagrat "${row.name}" vs Bolagsverket "${org.name}" - kräver mänsklig granskning innan uppdatering.`,
      };
    }
  }

  const diffs = computeDiffs(row, org);
  return {
    group: diffs.length === 0 ? 'NO_CHANGE' : 'SAFE_TO_UPDATE',
    diffs,
    detail:
      diffs.length === 0
        ? 'Inga skillnader.'
        : `${diffs.length} fält skiljer sig.`,
  };
}
