/**
 * BRF-079: read-only analysverktyg för att förklara den kvarstående
 * Göteborgsdivergensen efter BRF-078:s aktivitetsfiltrering (313 ACTIVE
 * kandidater, 119,8 % hypotetisk täckning). Ren, deterministisk,
 * databasoberoende klassificeringslogik - all databasåtkomst sker i
 * anropande CLI-kod (samma "klassificerare separat från I/O"-princip som
 * BRF-076/077/078:s motsvarande moduler).
 */

import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';

// ---------------------------------------------------------------------------
// DEL 5: namnnormalisering och namnmatchning.
// ---------------------------------------------------------------------------

/**
 * DEL 5: KONSERVATIV normalisering - stryker ENDAST det generiska
 * "Brf"/"Bostadsrättsföreningen"-prefixet, skiljetecken, casing och
 * mellanslag. Behåller ALLTID nummer och övriga, potentiellt
 * särskiljande namnkomponenter (t.ex. en gatuadress i namnet, "i
 * Göteborg"-tillägg) - stryker ALDRIG mer text i jakt på fler träffar.
 */
const NAME_PREFIX_PATTERN =
  /^(brf|bostadsrättsföreningen|bostadsrättsförening)\.?\s+/i;

export function normalizeCandidateOrgName(name: string): string {
  return name
    .trim()
    .replace(NAME_PREFIX_PATTERN, '')
    .replace(/[.,;:'"()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export type NameMatchClassification =
  'EXACT_NORMALIZED_NAME' | 'STRONG_NAME_SIMILARITY' | 'NO_NAME_MATCH';

/**
 * DEL 5: namnmatch är ENDAST en analyssignal (kombineras med adress i
 * DEL 7) - används ALDRIG ensam för att avgöra identitet/promotion.
 * "STRONG_NAME_SIMILARITY" kräver att den ena normaliserade strängen
 * innehåller den andra HELT (delsträngsmatchning) - ingen fuzzy-
 * distansberäkning (Levenshtein etc.) som kunde ge falska positiva.
 */
export function classifyNameMatch(
  candidateName: string,
  existingName: string,
): NameMatchClassification {
  const a = normalizeCandidateOrgName(candidateName);
  const b = normalizeCandidateOrgName(existingName);
  if (!a || !b) return 'NO_NAME_MATCH';
  if (a === b) return 'EXACT_NORMALIZED_NAME';
  if (a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a))) {
    return 'STRONG_NAME_SIMILARITY';
  }
  return 'NO_NAME_MATCH';
}

// ---------------------------------------------------------------------------
// DEL 6: adressnormalisering och adressmatchning.
// ---------------------------------------------------------------------------

export interface NormalizedStreetAddress {
  base: string;
  number: string | null;
}

export function normalizeStreetAddress(
  street: string | null,
): NormalizedStreetAddress | null {
  if (!street || !street.trim()) return null;
  const trimmed = street.trim().toLowerCase().replace(/\s+/g, ' ');
  const match = trimmed.match(/^(.*?)\s*(\d+\s*[a-zäöå]?)$/);
  if (match && match[1].trim()) {
    return { base: match[1].trim(), number: match[2].replace(/\s+/g, '') };
  }
  return { base: trimmed, number: null };
}

export type AddressMatchClassification =
  | 'EXACT_ADDRESS_MATCH'
  | 'SAME_STREET_DIFFERENT_NUMBER'
  | 'SAME_POSTAL_ADDRESS'
  | 'NO_ADDRESS_MATCH'
  | 'ADDRESS_MISSING';

function normalizePostalCode(code: string | null): string | null {
  return code ? code.replace(/\s+/g, '') : null;
}

export function classifyAddressMatch(
  candidateStreet: string | null,
  candidatePostalCode: string | null,
  existingStreet: string | null,
  existingPostalCode: string | null,
): AddressMatchClassification {
  const a = normalizeStreetAddress(candidateStreet);
  const b = normalizeStreetAddress(existingStreet);
  if (!a || !b) return 'ADDRESS_MISSING';
  const samePostal =
    normalizePostalCode(candidatePostalCode) !== null &&
    normalizePostalCode(candidatePostalCode) ===
      normalizePostalCode(existingPostalCode);
  if (a.base === b.base && a.number === b.number) return 'EXACT_ADDRESS_MATCH';
  if (a.base === b.base) return 'SAME_STREET_DIFFERENT_NUMBER';
  if (samePostal) return 'SAME_POSTAL_ADDRESS';
  return 'NO_ADDRESS_MATCH';
}

// ---------------------------------------------------------------------------
// DEL 7: POSSIBLE_ORGNR_REPLACEMENT - stark namn+adressmatchning mot en
// BEFINTLIG Brf med ETT ANNAT org.nr.
// ---------------------------------------------------------------------------

export function isPossibleOrgNrReplacement(
  nameMatch: NameMatchClassification,
  addressMatch: AddressMatchClassification,
): boolean {
  const strongName =
    nameMatch === 'EXACT_NORMALIZED_NAME' ||
    nameMatch === 'STRONG_NAME_SIMILARITY';
  return strongName && addressMatch === 'EXACT_ADDRESS_MATCH';
}

// ---------------------------------------------------------------------------
// DEL 8: organisationsform.
// ---------------------------------------------------------------------------

export type LegalFormClassification =
  'CONFIRMED_BRF_LEGAL_FORM' | 'OTHER_LEGAL_FORM' | 'UNKNOWN_LEGAL_FORM';

export function classifyLegalForm(
  rawForm: string | null,
): LegalFormClassification {
  if (!rawForm || !rawForm.trim()) return 'UNKNOWN_LEGAL_FORM';
  return rawForm.trim().toLowerCase() === 'bostadsrättsförening'
    ? 'CONFIRMED_BRF_LEGAL_FORM'
    : 'OTHER_LEGAL_FORM';
}

// ---------------------------------------------------------------------------
// DEL 19-20: "current existence"-analyssignal (INTE permanent policy).
// ---------------------------------------------------------------------------

export type CurrentExistenceClassification =
  'STRONG_CURRENT' | 'WEAK_CURRENT' | 'STALE' | 'UNKNOWN';

export interface CurrentExistenceSignals {
  hasScbObservation: boolean;
  /** Bolagsverkets registreringsdatum för organisationen - ÅLDERN på entiteten, INTE en färskhetssignal i sig (en gammal förening kan vara helt aktiv). */
  registrationDate: Date | null;
  /** Har candidate en STARK dubblett-/successor-signal (DEL 7)? Om ja hanteras entiteten separat (bucket A) - detta fält används bara för att INTE dubbelräkna en redan förklarad kandidat som "stale". */
  hasPossibleOrgNrReplacementSignal: boolean;
}

/**
 * DEL 19: "recent SCB observation"/"recent official website"/"recent
 * annual report" är STRUKTURELLT OMÖJLIGA signaler för en ännu ej
 * promoverad `BrfCandidate` (kräver en riktig `Brf`-FK, se BRF-076s
 * redan etablerade fynd) - används ALDRIG som ett "STALE"-skäl här,
 * eftersom frånvaron är universell för HELA populationen, inte
 * särskiljande. Den enda faktiskt tillgängliga, särskiljande signalen är
 * `registrationDate` - se modulens egen analys i DOKUMENTATION.md/BRF-079
 * för varför `discoveredAt`/`lastObservedAt` INTE användes (de var
 * kluster-identiska för hela populationen - en enda crawl-batch, inte en
 * per-kandidat färskhetssignal).
 */
export function classifyCurrentExistence(
  signals: CurrentExistenceSignals,
): CurrentExistenceClassification {
  if (signals.hasScbObservation) return 'STRONG_CURRENT';
  if (signals.hasPossibleOrgNrReplacementSignal) return 'UNKNOWN'; // hanteras separat, se bucket A
  if (!signals.registrationDate) return 'UNKNOWN';
  const ageYears =
    (Date.now() - signals.registrationDate.getTime()) /
    (365.25 * 24 * 60 * 60 * 1000);
  // En förening kan legitimt vara decennier gammal och ändå helt aktiv -
  // ålder allena är INGEN stark stale-signal. WEAK_CURRENT (inte STALE)
  // är den ärliga slutsatsen när den enda tillgängliga signalen är
  // registreringsåldern och Bolagsverket inte visar avregistrering.
  return ageYears > 50 ? 'STALE' : 'WEAK_CURRENT';
}

// ---------------------------------------------------------------------------
// DEL 22: primär divergensbucket - EXAKT en per kandidat, tydlig
// prioritetsordning (starkaste/mest handlingsrelevanta fyndet checkas
// FÖRST).
// ---------------------------------------------------------------------------

export type DivergenceBucket =
  | 'A_EXISTING_BRF_DUPLICATE_OR_SUCCESSOR'
  | 'B_NOT_CONFIRMED_BRF_LEGAL_FORM'
  | 'C_MUNICIPALITY_CLASSIFICATION_DIFFERENCE'
  | 'D_SCB_SNAPSHOT_TIMING'
  | 'E_STALE_ACTIVE_STATUS'
  | 'F_STRONG_NEW_ACTIVE_BRF'
  | 'G_UNKNOWN';

export interface DivergenceBucketInput {
  possibleOrgNrReplacement: boolean;
  legalForm: LegalFormClassification;
  /** DEL 12: sant om Bolagsverkets postort INTE är exakt Göteborg (redan garanterat falskt för denna specifika population - se DEL 12s egen kommentar i CLI:t om varför). */
  municipalityMismatch: boolean;
  /** DEL 13: sant om registreringsdatum är < 2 år gammalt. */
  recentlyRegistered: boolean;
  currentExistence: CurrentExistenceClassification;
}

export function classifyDivergenceBucket(
  input: DivergenceBucketInput,
): DivergenceBucket {
  if (input.possibleOrgNrReplacement)
    return 'A_EXISTING_BRF_DUPLICATE_OR_SUCCESSOR';
  if (input.legalForm !== 'CONFIRMED_BRF_LEGAL_FORM')
    return 'B_NOT_CONFIRMED_BRF_LEGAL_FORM';
  if (input.municipalityMismatch)
    return 'C_MUNICIPALITY_CLASSIFICATION_DIFFERENCE';
  if (input.recentlyRegistered) return 'D_SCB_SNAPSHOT_TIMING';
  if (input.currentExistence === 'STALE') return 'E_STALE_ACTIVE_STATUS';
  if (
    input.currentExistence === 'STRONG_CURRENT' ||
    input.currentExistence === 'WEAK_CURRENT'
  ) {
    return 'F_STRONG_NEW_ACTIVE_BRF';
  }
  return 'G_UNKNOWN';
}

// ---------------------------------------------------------------------------
// DEL 24: SAFE_ACTIVE_NEW_BRF - en MYCKET konservativ, read-only gate.
// ---------------------------------------------------------------------------

export interface SafeActiveNewBrfInput {
  bucket: DivergenceBucket;
  legalForm: LegalFormClassification;
  hasValidOrgNumber: boolean;
  hasExistingBrfOrgNrMatch: boolean;
  geographicVerified: boolean;
  hasIdentityConflict: boolean;
}

export function isSafeActiveNewBrf(input: SafeActiveNewBrfInput): boolean {
  return (
    input.bucket === 'F_STRONG_NEW_ACTIVE_BRF' &&
    input.legalForm === 'CONFIRMED_BRF_LEGAL_FORM' &&
    input.hasValidOrgNumber &&
    !input.hasExistingBrfOrgNrMatch &&
    input.geographicVerified &&
    !input.hasIdentityConflict
  );
}

// ---------------------------------------------------------------------------
// BRF-080 DEL 1: den kanoniska "Göteborg ACTIVE Tier A"-målpopulationens
// where-villkor, EXAKT den BRF-079s CLI redan använde (DEL 1) - flyttad hit
// (typad, fortsatt INGEN faktisk databasåtkomst i denna fil) så en framtida
// konsument ALDRIG behöver kopiera det literala where-objektet en andra
// gång (se CLAUDE.md/BRF-072A: en delad urvalsdefinition, aldrig en
// parallell kopia). `sourceStatus===null && verifiedAt!==null`
// (BRF-078:s ACTIVE-klassificering) filtreras MEDVETET i kod av
// anroparen efteråt, precis som BRF-079 gjorde - en skör OR-konstruktion
// undviks här.
// ---------------------------------------------------------------------------

export interface GoteborgActiveTierAWhere {
  linkedBrfId: null;
  organisationNumber: { not: null };
  municipality: string;
  candidateStatus: 'PENDING';
  identityConfidence: { in: ('HIGH' | 'VERY_HIGH')[] };
  nameConflict: false;
  svenskBrfObservedAt: { not: null };
  scbObservedAt: null;
  geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY';
  verifiedAt: { not: null };
}

export function buildActiveTierAWhere(
  municipality: string,
): GoteborgActiveTierAWhere {
  return {
    linkedBrfId: null,
    organisationNumber: { not: null },
    municipality,
    candidateStatus: 'PENDING',
    identityConfidence: { in: ['HIGH', 'VERY_HIGH'] },
    nameConflict: false,
    svenskBrfObservedAt: { not: null },
    scbObservedAt: null,
    geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
    verifiedAt: { not: null },
  };
}

// ---------------------------------------------------------------------------
// BRF-080 DEL 1: EN sammansatt, delad funktion som återger EXAKT BRF-079s
// per-kandidat-beräkning (DEL 3-9 dublettkontroll + DEL 19-23 bucket/safe)
// - ren komposition av redan existerande, ovan definierade klassificerare.
// Ingen NY beslutslogik läggs till här, bara en delad orkestrering av den
// befintliga, redan verifierade logiken - så en framtida sprint ALDRIG
// behöver kopiera BRF-079 CLI:ts inline-loop en andra gång.
// ---------------------------------------------------------------------------

export interface ExistingBrfLite {
  id: string;
  organisationNumber: string | null;
  name: string;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
}

export interface DivergenceCandidateInput {
  id: string;
  organisationNumber: string | null;
  name: string;
  address: string | null;
  postalCode: string | null;
  bolagsverketStreet: string | null;
  bolagsverketPostalCode: string | null;
  bolagsverketOrganisationForm: string | null;
  scbObservedAt: Date | null;
  registrationDate: Date | null;
  geographicVerificationStatus: string | null;
  verificationOutcome: string | null;
}

export interface DivergenceClassificationResult {
  bucket: DivergenceBucket;
  safe: boolean;
  bestNameMatch: NameMatchClassification;
  bestAddressMatch: AddressMatchClassification;
  matchedBrf: ExistingBrfLite | null;
}

export function classifyCandidateDivergence(
  candidate: DivergenceCandidateInput,
  existingBrfByOrgNr: ReadonlyMap<string, ExistingBrfLite>,
  targetMunicipalityBrfRows: readonly ExistingBrfLite[],
  nowMs: number,
): DivergenceClassificationResult {
  let bestNameMatch: NameMatchClassification = 'NO_NAME_MATCH';
  let bestAddressMatch: AddressMatchClassification = 'ADDRESS_MISSING';
  let matchedBrf: ExistingBrfLite | null = null;
  let possibleReplacement = false;
  const candidateStreet = candidate.bolagsverketStreet ?? candidate.address;
  const candidatePostal =
    candidate.bolagsverketPostalCode ?? candidate.postalCode;
  for (const b of targetMunicipalityBrfRows) {
    const nameMatch = classifyNameMatch(candidate.name, b.name);
    const addressMatch = classifyAddressMatch(
      candidateStreet,
      candidatePostal,
      b.correspondenceStreet,
      b.correspondencePostalCode,
    );
    const replacement = isPossibleOrgNrReplacement(nameMatch, addressMatch);
    if (replacement) {
      bestNameMatch = nameMatch;
      bestAddressMatch = addressMatch;
      matchedBrf = b;
      possibleReplacement = true;
      break;
    }
    if (
      nameMatch === 'EXACT_NORMALIZED_NAME' &&
      bestNameMatch !== 'EXACT_NORMALIZED_NAME'
    ) {
      bestNameMatch = nameMatch;
      bestAddressMatch = addressMatch;
      matchedBrf = b;
    } else if (
      nameMatch === 'STRONG_NAME_SIMILARITY' &&
      bestNameMatch === 'NO_NAME_MATCH'
    ) {
      bestNameMatch = nameMatch;
      bestAddressMatch = addressMatch;
      matchedBrf = b;
    }
  }

  const ageYears = candidate.registrationDate
    ? (nowMs - candidate.registrationDate.getTime()) /
      (365.25 * 24 * 60 * 60 * 1000)
    : null;
  const recentlyRegistered = ageYears !== null && ageYears < 2;
  const currentExistence = classifyCurrentExistence({
    hasScbObservation: candidate.scbObservedAt !== null,
    registrationDate: candidate.registrationDate,
    hasPossibleOrgNrReplacementSignal: possibleReplacement,
  });
  const legalForm = classifyLegalForm(candidate.bolagsverketOrganisationForm);
  const bucket = classifyDivergenceBucket({
    possibleOrgNrReplacement: possibleReplacement,
    legalForm,
    municipalityMismatch: false,
    recentlyRegistered,
    currentExistence,
  });

  const orgNorm = candidate.organisationNumber
    ? normalizeOrgNumberDigits(candidate.organisationNumber)
    : '';
  const safe = isSafeActiveNewBrf({
    bucket,
    legalForm,
    hasValidOrgNumber: orgNorm.length === 10,
    hasExistingBrfOrgNrMatch: existingBrfByOrgNr.has(orgNorm),
    geographicVerified:
      candidate.geographicVerificationStatus ===
      'CONFIRMED_TARGET_MUNICIPALITY',
    hasIdentityConflict: candidate.verificationOutcome === 'IDENTITY_CONFLICT',
  });

  return { bucket, safe, bestNameMatch, bestAddressMatch, matchedBrf };
}
