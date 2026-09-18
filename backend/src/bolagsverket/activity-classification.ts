import { BolagsverketOrganisation } from './dto/bolagsverket-organisation.dto';
import { BolagsverketApiError } from './http/bolagsverket-api.errors';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';

/**
 * BRF-078 DEL 2-3: kanonisk aktivitetsklassificering byggd ORDAGRANT på
 * `organisation-mapper.ts`s redan hårt förvärvade, produktionsverifierade
 * kunskap (BRF-004D-B): Bolagsverkets API har INGEN positiv "aktiv"-signal
 * - `verksamOrganisation` är SCB:s ekonomiska aktivitetsindikator (ett
 * ANNAT begrepp, redan bekräftat missvisande för detta syfte - en riktig,
 * fungerande BRF hade `verksamOrganisation=NEJ`). Den ENDA tillförlitliga
 * signalen är NEGATIV: `avregistreradOrganisation` (satt = avregistrerad,
 * `status`-fältet bär då avregistreringsorsaken; ej satt = INGEN
 * avregistrering hittad, den bästa tillgängliga proxyn för "aktiv" men
 * ALDRIG en oberoende, positiv bekräftelse).
 */

export type ActivityStatus =
  'ACTIVE' | 'INACTIVE' | 'UNCERTAIN' | 'FETCH_ERROR' | 'IDENTITY_CONFLICT';

export type ActivityReason =
  | 'REGISTERED_ACTIVE'
  | 'DEREGISTERED_BANKRUPTCY'
  | 'DEREGISTERED_LIQUIDATION'
  | 'DEREGISTERED_MERGED'
  | 'DEREGISTERED_TERMINATED'
  | 'DEREGISTERED_OTHER'
  | 'STATUS_MISSING'
  | 'STATUS_UNCLEAR'
  | 'IDENTITY_MISMATCH'
  | 'FETCH_FAILED';

export interface ActivityClassification {
  status: ActivityStatus;
  reason: ActivityReason;
  /** Bolagsverkets EGEN, råa avregistreringstext (t.ex. "Konkurs") - null om ingen avregistrering hittades. */
  rawStatus: string | null;
  detail: string;
}

/**
 * DEL 11: bucketar Bolagsverkets FRITEXT-avregistreringsorsak. Matchar
 * ENDAST mot redan OBSERVERADE, verkliga svenska termer (se
 * DOKUMENTATION.md/BRF-078 för de faktiskt påträffade värdena) -
 * uppfinner inga nya kategorier som API:t aldrig visat sig använda.
 * Okända/ej tidigare observerade texter hamnar ärligt i DEREGISTERED_OTHER
 * med den råa texten bevarad i `detail`, ALDRIG gissade in i en specifik
 * bucket.
 */
function bucketDeregistrationReason(rawText: string): ActivityReason {
  const lower = rawText.toLowerCase();
  if (lower.includes('konkurs')) return 'DEREGISTERED_BANKRUPTCY';
  if (lower.includes('likvidation')) return 'DEREGISTERED_LIQUIDATION';
  if (lower.includes('fusion') || lower.includes('sammanslag'))
    return 'DEREGISTERED_MERGED';
  if (lower.includes('ingen verksamhet')) return 'DEREGISTERED_TERMINATED';
  return 'DEREGISTERED_OTHER';
}

/** DEL 9: fångar BolagsverketApiError-orsaker som betyder "vi vet genuint inte" (UNCERTAIN) skilt från tekniska/transienta fel (FETCH_ERROR). */
const UNCERTAIN_ERROR_REASONS = new Set([
  'NOT_FOUND',
  'UNEXPECTED_RESPONSE',
  'INVALID_REQUEST',
]);

export type LookupOutcome =
  | { ok: true; organisation: BolagsverketOrganisation }
  | { ok: false; error: BolagsverketApiError };

/**
 * DEL 9: org.nr är PRIMÄR identitet. `organisation.organisationNumber`
 * ekar bara frågan (se DTO:ns egen kommentar) - den verkliga kontrollen är
 * `rawOrganisationNumber` (vad SVARET självt påstår) mot det EFTERFRÅGADE
 * numret. En avvikelse HÄR stoppar all aktivitetsklassificering (IDENTITY_
 * CONFLICT), oavsett vad `status`-fältet i övrigt säger.
 */
export function classifyActivityFromLookup(
  requestedOrgNumber: string,
  outcome: LookupOutcome,
): ActivityClassification {
  if (!outcome.ok) {
    if (UNCERTAIN_ERROR_REASONS.has(outcome.error.reason)) {
      return {
        status: 'UNCERTAIN',
        reason:
          outcome.error.reason === 'NOT_FOUND'
            ? 'STATUS_MISSING'
            : 'STATUS_UNCLEAR',
        rawStatus: null,
        detail: `Bolagsverket: ${outcome.error.reason} - ${outcome.error.message}`,
      };
    }
    return {
      status: 'FETCH_ERROR',
      reason: 'FETCH_FAILED',
      rawStatus: null,
      detail: `Bolagsverket: ${outcome.error.reason} - ${outcome.error.message}`,
    };
  }

  const org = outcome.organisation;
  const requestedNormalized = normalizeOrgNumberDigits(requestedOrgNumber);
  const respondedNormalized = org.rawOrganisationNumber
    ? normalizeOrgNumberDigits(org.rawOrganisationNumber)
    : null;
  if (respondedNormalized && respondedNormalized !== requestedNormalized) {
    return {
      status: 'IDENTITY_CONFLICT',
      reason: 'IDENTITY_MISMATCH',
      rawStatus: org.status,
      detail: `Bolagsverkets svar gällde org.nr ${org.rawOrganisationNumber}, inte det efterfrågade ${requestedOrgNumber}.`,
    };
  }

  if (!org.status) {
    return {
      status: 'ACTIVE',
      reason: 'REGISTERED_ACTIVE',
      rawStatus: null,
      detail:
        'Ingen avregistrering hittades hos Bolagsverket (bästa tillgängliga proxy för aktiv - se organisation-mapper.ts).',
    };
  }

  return {
    status: 'INACTIVE',
    reason: bucketDeregistrationReason(org.status),
    rawStatus: org.status,
    detail: `Bolagsverket: avregistrerad - "${org.status}".`,
  };
}
