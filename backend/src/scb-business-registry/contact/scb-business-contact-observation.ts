import { str } from '../population/scb-business-registry-population.provider';
import { normalizeScbOrgNumber } from '../population/scb-org-number';
import {
  normalizeEmailForComparison,
  normalizePhoneForComparison,
} from '../../external-sources/contact-normalize';

/**
 * BRF-023D DEL5: konservativ klassificering - "reparerar" aldrig ett
 * oklart värde till vad vi TROR SCB menade. VALID/INVALID för e-post
 * (en adress är antingen syntaktiskt giltig eller inte), tre nivåer för
 * telefon eftersom SCB:s fritextfält ibland innehåller flera nummer eller
 * ovanliga längder som varken är uppenbart fel eller uppenbart giltiga.
 */
export type ScbEmailValidity = 'VALID' | 'INVALID';
export type ScbPhoneValidity = 'VALID' | 'INVALID' | 'AMBIGUOUS';

/**
 * BRF-023D DEL6: källoberoende kontrakt för EN SCB-företagskontaktobservation.
 * Behöver INTE vara en Prisma-modell (DEL6) - konsumeras direkt av
 * kontaktpreview-tjänsten (DEL7-12) innan ev. import skapar en riktig
 * `BrfContact`-rad.
 */
export interface ScbBusinessContactObservation {
  /** `null` om SCB:s org.nr inte klarar `normalizeScbOrgNumber()` - ALDRIG gissat (samma princip som `mapScbRow`). */
  organisationNumber: string | null;
  officialName: string;
  municipalityCode: string | null;
  municipalityName: string | null;
  phoneOriginal: string | null;
  /** Endast för DEDUPLICERINGSJÄMFÖRELSE - ursprungsvärdet bevaras alltid i `phoneOriginal` (DEL4). */
  phoneNormalized: string | null;
  phoneValidity: ScbPhoneValidity | null;
  emailOriginal: string | null;
  /** Endast för DEDUPLICERINGSJÄMFÖRELSE - ursprungsvärdet bevaras alltid i `emailOriginal` (DEL4). */
  emailNormalized: string | null;
  emailValidity: ScbEmailValidity | null;
  source: 'SCB_FORETAGSREGISTER';
  fetchedAt: Date;
}

const EMAIL_PATTERN = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/** Hela (trimmade) värdet måste matcha - detta är ett diskret fält, inte fritext att söka igenom (till skillnad från `ALL_EMAILS_PATTERN` i generic-field-extractor.ts). */
export function classifyEmailValidity(value: string): ScbEmailValidity {
  return EMAIL_PATTERN.test(value.trim()) ? 'VALID' : 'INVALID';
}

/**
 * Svenskt riktnummer/mobilnummer: "0" + 7-9 ytterligare siffror, eller
 * "+"-landskodsprefix med 10-13 siffror totalt. Flera nummer i samma fält
 * (SCB har ibland "0583-123 45, 070-123 45 67") klassas AMBIGUOUS, inte
 * INVALID - de innehåller giltiga siffror, bara i en form vi inte kan
 * tolka säkert utan att gissa vilket nummer som är rätt (DEL5).
 */
export function classifyPhoneValidity(value: string): ScbPhoneValidity {
  const trimmed = value.trim();
  if (trimmed.length === 0) return 'INVALID';
  if (/[,/;]/.test(trimmed)) return 'AMBIGUOUS';

  const normalized = normalizePhoneForComparison(trimmed);
  const hasPlus = normalized.startsWith('+');
  const digits = hasPlus ? normalized.slice(1) : normalized;
  if (digits.length === 0 || !/^\d+$/.test(digits)) return 'INVALID';

  if (hasPlus) {
    return digits.length >= 10 && digits.length <= 13 ? 'VALID' : 'AMBIGUOUS';
  }
  if (!normalized.startsWith('0')) return 'AMBIGUOUS';
  return digits.length >= 8 && digits.length <= 10 ? 'VALID' : 'AMBIGUOUS';
}

export interface ScbContactMapContext {
  /** Fallback om raden saknar eget "Säteskommun"-fält (bör normalt inte hända). */
  municipalityName: string | null;
  fetchedAt: Date;
}

/**
 * BRF-023D DEL2/3/6: mappar EN rå SCB-post (samma verifierade rådata som
 * `mapScbRow` i scb-business-registry-population.provider.ts) till det
 * kontaktspecifika observationskontraktet. Läser `Telefon`/`E-post` -
 * fält som `mapScbRow` MEDVETET INTE läser ut (se dess DEL28-kommentar) -
 * utan att ändra eller duplicera `mapScbRow` självt. Sätter ALDRIG
 * `category`/`BRF_GENERAL` eller någon BrfContact-koppling - det avgörs
 * först av import-/jämförelsesteget (DEL12-13), inte här.
 */
export function mapScbContactRow(
  row: Record<string, unknown>,
  context: ScbContactMapContext,
): ScbBusinessContactObservation {
  const orgResult = normalizeScbOrgNumber({
    orgNr: str(row, 'OrgNr'),
    peOrgNr: str(row, 'PeOrgNr'),
  });

  const phoneOriginal = str(row, 'Telefon');
  const emailOriginal = str(row, 'E-post');

  return {
    organisationNumber: orgResult.value,
    officialName: str(row, 'Företagsnamn') ?? '(namn saknas)',
    municipalityCode: str(row, 'Säteskommun, kod'),
    municipalityName: str(row, 'Säteskommun') ?? context.municipalityName,
    phoneOriginal,
    phoneNormalized: phoneOriginal
      ? normalizePhoneForComparison(phoneOriginal)
      : null,
    phoneValidity: phoneOriginal ? classifyPhoneValidity(phoneOriginal) : null,
    emailOriginal,
    emailNormalized: emailOriginal
      ? normalizeEmailForComparison(emailOriginal)
      : null,
    emailValidity: emailOriginal ? classifyEmailValidity(emailOriginal) : null,
    source: 'SCB_FORETAGSREGISTER',
    fetchedAt: context.fetchedAt,
  };
}
