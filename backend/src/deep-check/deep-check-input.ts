/**
 * BRF-100 DEL 2/3/5: hur en Deep Check-förfrågan tolkas till EN entydig BRF.
 *
 * Kärnregeln: INGA externa anrop får göras förrän identiteten är entydig.
 * Ett tvetydigt namn ska ge användaren en valjlista, aldrig en gissning -
 * BRF-099B mätte konkret vad namnbaserad gissning kostar (en annons angav ett
 * exakt registernamn som visade sig tillhöra en annan förening).
 *
 * Återanvänder `validateOrgNumber()` från brf-import/parsers (10/12-siffrigt
 * format + Luhn) - ingen egen orgnr-validering implementeras här.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

import { validateOrgNumber } from '../brf-import/parsers';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';

export type DeepCheckInputKind = 'ORGANISATION_NUMBER' | 'BRF_NAME' | 'BRF_ID';

export type InputResolution =
  /** Exakt en känd BRF - körningen kan starta direkt. */
  | 'RESOLVED_EXISTING_BRF'
  /** Giltigt org.nr som inte finns i registret - Bolagsverket/SCB får slås upp, men ingen Brf skapas. */
  | 'RESOLVED_UNKNOWN_ORGANISATION'
  /** Flera möjliga BRF - användaren måste välja. INGA externa anrop. */
  | 'AMBIGUOUS_REQUIRES_SELECTION'
  /** Ingen träff alls på ett namn - inget att slå upp externt. */
  | 'NOT_FOUND'
  /** Ogiltigt org.nr - felmeddelande, INGA externa anrop. */
  | 'INVALID_ORGANISATION_NUMBER'
  /** Tom eller obrukbar indata. */
  | 'EMPTY_INPUT';

export interface BrfCandidateRow {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  address: string | null;
}

export interface InputResolutionResult {
  resolution: InputResolution;
  kind: DeepCheckInputKind | null;
  /** Satt endast vid RESOLVED_EXISTING_BRF. */
  brfId: string | null;
  /** Normaliserat org.nr (10 siffror) när indata var ett org.nr. */
  normalizedOrganisationNumber: string | null;
  /** Kandidater att välja mellan vid AMBIGUOUS_REQUIRES_SELECTION. */
  candidates: BrfCandidateRow[];
  /** Får externa anrop göras utifrån detta resultat? */
  externalCallsAllowed: boolean;
  message: string | null;
}

/**
 * DEL 2: avgör om fritextinmatningen är ett organisationsnummer eller ett namn.
 * Ett org.nr är det enda som består enbart av siffror och skiljetecken - så
 * fort en bokstav förekommer är det ett namn. Det gör tolkningen deterministisk
 * och undviker att "Brf 2-rumsstandard" felaktigt tas för ett nummer.
 */
export function detectInputKind(raw: string): DeepCheckInputKind | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return /^[\d\s-]+$/.test(trimmed) ? 'ORGANISATION_NUMBER' : 'BRF_NAME';
}

/**
 * DEL 3: namnmatchning för att hitta rätt rad i registret.
 *
 * Normaliserar bort juridiska prefix men ALDRIG siffror eller ordningstal -
 * "Göteborgsvägen 43" och "Göteborgsvägen 45" är två skilda föreningar (båda
 * finns i Partilleregistret), och samma sak gäller "Omberg 1" mot "Omberg 3".
 * Detta är samma regel som `normalizeBrfName()` i BRF-099B, medvetet upprepad
 * som ett eget krav här eftersom konsekvensen av att bryta den är en tyst
 * felmatchning mot fel förening.
 */
export function normalizeNameForLookup(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(bostadsrättsföreningen|bostadsrättsförening|brf)\b/g, ' ')
    .replace(/\b(hsb|riksbyggen)\b/g, ' ')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findNameMatches(
  query: string,
  register: readonly BrfCandidateRow[],
): BrfCandidateRow[] {
  const normalizedQuery = normalizeNameForLookup(query);
  if (normalizedQuery.length === 0) return [];
  const exact = register.filter(
    (b) => normalizeNameForLookup(b.name) === normalizedQuery,
  );
  if (exact.length > 0) return exact;
  // Fallback: delsträngsmatchning, ENDAST för att bygga en valjlista åt
  // användaren - aldrig för att automatiskt välja en förening. Det är därför
  // resolveInput() nedan kräver exakt EN träff för att gå vidare utan val.
  return register.filter((b) =>
    normalizeNameForLookup(b.name).includes(normalizedQuery),
  );
}

/**
 * DEL 2/3/5. Den enda vägen in i en Deep Check-körning.
 *
 * `externalCallsAllowed` är den avgörande utdatan: den är sann ENBART när
 * identiteten är entydig. Anroparen får aldrig starta ett externt steg utan
 * att först ha kontrollerat den.
 */
export function resolveInput(params: {
  raw: string;
  register: readonly BrfCandidateRow[];
}): InputResolutionResult {
  const raw = params.raw.trim();
  const empty: InputResolutionResult = {
    resolution: 'EMPTY_INPUT',
    kind: null,
    brfId: null,
    normalizedOrganisationNumber: null,
    candidates: [],
    externalCallsAllowed: false,
    message: 'Ange ett organisationsnummer eller ett BRF-namn.',
  };
  if (raw.length === 0) return empty;

  const kind = detectInputKind(raw);
  if (kind === null) return empty;

  if (kind === 'ORGANISATION_NUMBER') {
    const validation = validateOrgNumber(raw);
    if (!validation.validFormat || !validation.validLuhn) {
      return {
        resolution: 'INVALID_ORGANISATION_NUMBER',
        kind,
        brfId: null,
        normalizedOrganisationNumber: null,
        candidates: [],
        externalCallsAllowed: false,
        message: `"${raw}" är inte ett giltigt organisationsnummer.`,
      };
    }
    const digits = normalizeOrgNumberDigits(validation.normalized ?? raw);
    const local = params.register.filter(
      (b) =>
        b.organisationNumber !== null &&
        normalizeOrgNumberDigits(b.organisationNumber) === digits,
    );
    if (local.length === 1) {
      return {
        resolution: 'RESOLVED_EXISTING_BRF',
        kind,
        brfId: local[0].brfId,
        normalizedOrganisationNumber: digits,
        candidates: local,
        externalCallsAllowed: true,
        message: null,
      };
    }
    if (local.length > 1) {
      // Två registerrader med samma org.nr är en dataavvikelse, inte ett
      // normalfall - användaren måste avgöra vilken som avses.
      return {
        resolution: 'AMBIGUOUS_REQUIRES_SELECTION',
        kind,
        brfId: null,
        normalizedOrganisationNumber: digits,
        candidates: local,
        externalCallsAllowed: false,
        message:
          'Flera föreningar i registret har detta organisationsnummer. Välj vilken som avses.',
      };
    }
    return {
      resolution: 'RESOLVED_UNKNOWN_ORGANISATION',
      kind,
      brfId: null,
      normalizedOrganisationNumber: digits,
      candidates: [],
      externalCallsAllowed: true,
      message: 'BRF finns inte i portalen.',
    };
  }

  const matches = findNameMatches(raw, params.register);
  if (matches.length === 1) {
    return {
      resolution: 'RESOLVED_EXISTING_BRF',
      kind,
      brfId: matches[0].brfId,
      normalizedOrganisationNumber: null,
      candidates: matches,
      externalCallsAllowed: true,
      message: null,
    };
  }
  if (matches.length > 1) {
    return {
      resolution: 'AMBIGUOUS_REQUIRES_SELECTION',
      kind,
      brfId: null,
      normalizedOrganisationNumber: null,
      candidates: matches,
      externalCallsAllowed: false,
      message: `${matches.length} föreningar matchar "${raw}". Välj vilken som avses innan kontrollen startar.`,
    };
  }
  return {
    resolution: 'NOT_FOUND',
    kind,
    brfId: null,
    normalizedOrganisationNumber: null,
    candidates: [],
    externalCallsAllowed: false,
    message: `Ingen förening i portalen matchar "${raw}". Sök på organisationsnummer om föreningen saknas i registret.`,
  };
}
