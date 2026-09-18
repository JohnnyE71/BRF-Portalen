/**
 * BRF-125 — ren, testbar klassificeringslogik för fastighetsbeteckning-
 * baserad recovery av fysisk identitet. Bygger vidare på BRF-124:s bevisade
 * capability (`property-designation.ts`/`getParcelByDesignation()`), men
 * lägger till allt som krävs för en SÄKER, kontrollerad population:
 * omklassificering mot AKTUELL data (aldrig en sparad pilotträff som ensam
 * grund), en fullständig utfallstaxonomi, och identitetskontroll mot
 * befintlig fysisk identitet innan något får populeras.
 *
 * VIKTIG PRINCIP (sprintuppdraget): EXACT_MATCH är kandidatunderlag, inte
 * automatiskt tillstånd att skriva data - se `designation-recovery.service.ts`
 * för den faktiska, guardade skrivvägen.
 */
import { parsePropertyDesignation } from './property-designation';
import { FastighetsindelningFeatureCollection } from './fastighetsindelning.dto';
import {
  checkPropertyCollision,
  ExistingPropertyClaimant,
} from '../../physical-address/property-collision';

export const DESIGNATION_RECOVERY_METHOD_VERSION = 'BRF-125-v1';

export type DesignationRecoveryOutcome =
  | 'EXACT_MATCH'
  | 'NO_MATCH'
  | 'AMBIGUOUS'
  | 'MUNICIPALITY_MISMATCH'
  | 'PARSE_FAILED'
  | 'SOURCE_INVALID'
  | 'ALREADY_VERIFIED'
  | 'CONFLICT'
  | 'ERROR';

/** BRF-125 STEG 3 — säkerhetsnivå för den normalisering som faktiskt tillämpades. */
export type NormalizationSafety = 'NORMALIZED_SAFE' | 'NORMALIZATION_UNCERTAIN';

const DOCUMENTED_PREFIX_PATTERN = /^fastighet(en|erna)\s+/i;

/**
 * BRF-125 STEG 3 — ENDAST säker, deterministisk normalisering: trim,
 * whitespace, och borttagning av det redan dokumenterade (BRF-124-buggen)
 * prefixet "fastigheten"/"fastigheterna". Ändrar ALDRIG en trakt, ett block
 * eller en enhet i sak.
 */
export function normalizeDesignationInput(raw: string): {
  normalized: string;
  prefixStripped: boolean;
} {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  const withoutPrefix = trimmed.replace(DOCUMENTED_PREFIX_PATTERN, '');
  return {
    normalized: withoutPrefix,
    prefixStripped: withoutPrefix !== trimmed,
  };
}

/**
 * BRF-125 STEG 3 — genitivformsdetektion. UNDERSÖKS och TESTAS (denna
 * funktion), men används MEDVETET INTE i `classifyDesignationCandidate()`s
 * huvudväg - en trakt som "Mölndals Spinetten" lämnas alltså OSTRIPPAD i
 * den skarpa uppslagningen, vilket ger ett säkert NO_MATCH i stället för en
 * osäker, potentiellt felaktig VERIFIED. Detta är AVSIKTLIGT konservativt
 * (sprintprincip: "får inte börja producera skarpa VERIFIED-resultat om
 * transformationen inte kan visas deterministisk och säker").
 */
export function detectPossibleGenitiveForm(
  traktCandidateText: string,
  knownMunicipality: string | null,
): { isPossibleGenitive: boolean; strippedTrakt: string | null } {
  if (!knownMunicipality)
    return { isPossibleGenitive: false, strippedTrakt: null };
  const genitiveForm = `${knownMunicipality.trim()}s `;
  if (traktCandidateText.toUpperCase().startsWith(genitiveForm.toUpperCase())) {
    return {
      isPossibleGenitive: true,
      strippedTrakt: traktCandidateText.slice(genitiveForm.length).trim(),
    };
  }
  return { isPossibleGenitive: false, strippedTrakt: null };
}

/**
 * BRF-125 STEG 6 — upptäcker om källtexten explicit anger EN ANNAN,
 * officiell kommun (SCB:s Municipality-register, aldrig en ren
 * textjämförelse mot BRF:ens `municipality`-fält - se shared-address-risk.ts
 * för samma redan etablerade princip) än BRF:ens egen, redan registrerade
 * kommun. Ett sådant fall gissar ALDRIG vilken av de två som är rätt -
 * flaggas i stället som MUNICIPALITY_MISMATCH för mänsklig granskning.
 */
export function detectMunicipalityMismatch(
  normalizedDesignation: string,
  knownMunicipality: string | null,
  officialMunicipalities: ReadonlySet<string>,
): string | null {
  if (!knownMunicipality) return null;
  const firstWord = normalizedDesignation.trim().split(/\s+/)[0]?.toUpperCase();
  if (!firstWord) return null;
  if (!officialMunicipalities.has(firstWord)) return null;
  if (firstWord === knownMunicipality.trim().toUpperCase()) return null;
  return firstWord;
}

export interface DesignationRecoveryCandidateInput {
  brfId: string;
  /** BRF:ens EGEN, redan registrerade kommun - ALDRIG parsad ur beteckningstexten. */
  knownMunicipality: string | null;
  rawSnippet: string;
  sourceDocumentId: string | null;
  sourceEvidenceText: string;
  /** Nuvarande, LIVE-lästa fysiska identitetsstatus (STEG 4: "läs aktuell BRF"). */
  existingStatus: 'VERIFIED' | 'CANDIDATE' | 'CONFLICT' | 'UNRESOLVED' | null;
  /**
   * BRF-127 — normaliserade beteckningar (`normalizeDesignationInput().normalized`)
   * som REDAN har resulterat i en persisterad, VERIFIED `BrfProperty` för
   * DENNA BRF, oavsett vilken körning som gjorde det. Källa: append-only
   * `PropertyDesignationLookup` (outcome EXACT_MATCH) korsverifierat mot
   * faktiskt persisterade `BrfProperty.lantmaterietObjectId` - se
   * `designation-recovery.service.ts`s `loadCandidates()`. Används ENDAST
   * för att skilja "denna EXAKTA fastighet är redan klar" (idempotent skip,
   * `ALREADY_VERIFIED`) från "BRF:en är VERIFIED men för en ANNAN fastighet"
   * (en genuint ny multi-property-kandidat som ska klassificeras fullt ut).
   */
  alreadyResolvedNormalizedDesignations: readonly string[];
}

export interface DesignationLookupOutcome {
  featureCount: number;
  lantmaterietObjectId: string | null;
  registerenhetsreferens: string | null;
  returnedKommunnamn: string | null;
  returnedTrakt: string | null;
}

export type DesignationLookupFn = (
  kommunnamn: string,
  trakt: string,
  enhet: number,
  block: string | null,
) => Promise<FastighetsindelningFeatureCollection>;

/**
 * STEG 6/7 — hämtar de BEFINTLIGA, VERIFIED `brf_property`-claimanterna för en
 * given Lantmäteriet-fastighet (live-läsning). Själva kollisionsbedömningen
 * görs ALLTID av den redan etablerade, återanvända `checkPropertyCollision()`
 * (BRF-122A) - denna funktion levererar bara underlaget till den.
 */
export type FetchExistingClaimantsFn = (
  lantmaterietObjectId: string,
) => Promise<readonly ExistingPropertyClaimant[]>;

export interface DesignationRecoveryResult {
  brfId: string;
  outcome: DesignationRecoveryOutcome;
  reason: string;
  rawDesignation: string;
  normalizedDesignation: string;
  lookupMunicipality: string | null;
  trakt: string | null;
  block: string | null;
  enhet: number | null;
  normalizationSafety: NormalizationSafety;
  lantmaterietObjectId: string | null;
  registerenhetsreferens: string | null;
  /** Sant ENDAST för outcome===EXACT_MATCH - se designation-recovery.service.ts för den faktiska skrivgrinden. */
  eligibleForPopulation: boolean;
}

function baseResult(
  input: DesignationRecoveryCandidateInput,
  normalized: string,
  overrides: Partial<DesignationRecoveryResult>,
): DesignationRecoveryResult {
  return {
    brfId: input.brfId,
    outcome: 'ERROR',
    reason: '',
    rawDesignation: input.rawSnippet,
    normalizedDesignation: normalized,
    lookupMunicipality: input.knownMunicipality,
    trakt: null,
    block: null,
    enhet: null,
    normalizationSafety: 'NORMALIZED_SAFE',
    lantmaterietObjectId: null,
    registerenhetsreferens: null,
    eligibleForPopulation: false,
    ...overrides,
  };
}

/**
 * BRF-125 STEG 4-7 — klassificerar EN kandidat mot AKTUELL data. Gör ETT
 * live-uppslag ENDAST om samtliga förutsättningar (parsning, kommun,
 * befintlig identitet) tillåter det - sparar externa anrop och undviker att
 * någonsin skriva över en redan starkare identitet (STEG 7).
 */
export async function classifyDesignationCandidate(
  input: DesignationRecoveryCandidateInput,
  officialMunicipalities: ReadonlySet<string>,
  lookup: DesignationLookupFn,
  fetchExistingClaimants: FetchExistingClaimantsFn,
): Promise<DesignationRecoveryResult> {
  // STEG 4.1-4.2: "läs aktuell BRF"/"läs aktuell designation evidence" -
  // en kandidat utan evidenstext eller känd kommun kan inte omprövas säkert.
  if (!input.sourceEvidenceText.trim() || !input.rawSnippet.trim()) {
    return baseResult(input, '', {
      outcome: 'SOURCE_INVALID',
      reason: 'Källevidens saknas eller är tom vid omkontroll.',
    });
  }

  const { normalized } = normalizeDesignationInput(input.rawSnippet);

  // CLAUDE.md/BRF-122A ("Fysisk identitet"): "CONFLICT får ALDRIG auto-
  // resolvas" - ett absolut, permanent krav, OFÖRÄNDRAT av BRF-127:s
  // multi-property-stöd (sprintuppdraget: "Multi-property-stöd får INTE bli
  // ett sätt att kringgå detta"). `decidePhysicalIdentityPersistence()`
  // skyddar ENDAST en redan VERIFIED rad (CONFLICT/CANDIDATE/UNRESOLVED
  // behandlas där som "ingen skyddad baslinje"), så utan denna spärr HÄR
  // skulle en oberoende, beteckning-baserad EXACT_MATCH tyst kunna skriva
  // över en BRF som redan väntar på mänsklig granskning av en konflikt -
  // upptäckt empiriskt i STEG 10:s kvalitetsgranskning (en riktig BRF,
  // "Serenaden i Västra Eriksberg", hade exakt detta mönster). En BRF i
  // CONFLICT kräver alltså mänsklig granskning INNAN någon ny automatisk
  // skrivning, oavsett hur säker den NYA uppslagningen ser ut, och OAVSETT
  // vilken specifik beteckning kandidaten gäller.
  if (input.existingStatus === 'CONFLICT') {
    return baseResult(input, normalized, {
      outcome: 'CONFLICT',
      reason:
        'BRF:en har redan en olöst CONFLICT-status för fysisk identitet - kräver mänsklig granskning innan någon ny automatisk skrivning (CONFLICT får aldrig auto-resolvas). Inget nytt Lantmäteriet-uppslag gjort.',
    });
  }

  // BRF-127 (ersätter BRF-125:s blanka per-BRF-spärr): en redan VERIFIED
  // identitet blockerar INTE längre varje framtida kandidat för BRF:en - bara
  // DENNA EXAKTA fastighet, om den redan är persisterad. En BRF kan äga
  // 0..N fastigheter (VIKTIG SEMANTIK, sprintuppdraget) - en NY, ANNAN
  // beteckning för en redan VERIFIED BRF ska fortsätta klassificeras fullt
  // ut (parsning/uppslag/kollisionskontroll nedan) som en genuin multi-
  // property-kandidat. Skrivvägen (designation-recovery.service.ts) avgör
  // vid skrivtillfället, mot en FÄRSK statusläsning, om detta blir en
  // additiv skrivning (`addPropertyFromRegisterenhet`) i stället för en
  // förstagångsverifiering.
  if (
    input.existingStatus === 'VERIFIED' &&
    input.alreadyResolvedNormalizedDesignations.includes(normalized)
  ) {
    return baseResult(input, normalized, {
      outcome: 'ALREADY_VERIFIED',
      reason:
        'Denna specifika fastighetsbeteckning har redan en persisterad, VERIFIED fastighet för BRF:en - ingen mutation.',
    });
  }

  const mismatch = detectMunicipalityMismatch(
    normalized,
    input.knownMunicipality,
    officialMunicipalities,
  );
  if (mismatch) {
    return baseResult(input, normalized, {
      outcome: 'MUNICIPALITY_MISMATCH',
      reason: `Källtexten anger uttryckligen "${mismatch}", vilket skiljer sig från BRF:ens registrerade kommun "${input.knownMunicipality}" - gissar aldrig vilken som är rätt.`,
    });
  }

  const parsed = parsePropertyDesignation(normalized, input.knownMunicipality);
  if (!parsed) {
    return baseResult(input, normalized, {
      outcome: 'PARSE_FAILED',
      reason:
        'Beteckningen saknar ett avslutande, parsningsbart tal (block/enhet).',
    });
  }
  if (!input.knownMunicipality) {
    return baseResult(input, normalized, {
      outcome: 'SOURCE_INVALID',
      trakt: parsed.trakt,
      block: parsed.block,
      enhet: parsed.enhet,
      reason:
        'BRF:en saknar en känd, registrerad kommun - uppslag kräver en betrodd kommunkälla.',
    });
  }

  let featureCollection: FastighetsindelningFeatureCollection;
  try {
    featureCollection = await lookup(
      input.knownMunicipality,
      parsed.trakt,
      parsed.enhet,
      parsed.block,
    );
  } catch (err) {
    return baseResult(input, normalized, {
      outcome: 'ERROR',
      trakt: parsed.trakt,
      block: parsed.block,
      enhet: parsed.enhet,
      reason: err instanceof Error ? err.message : String(err),
    });
  }

  const features = featureCollection.features ?? [];
  if (features.length === 0) {
    return baseResult(input, normalized, {
      outcome: 'NO_MATCH',
      trakt: parsed.trakt,
      block: parsed.block,
      enhet: parsed.enhet,
      reason:
        'Fastighetsindelning Direkt gav 0 träffar för kommun+trakt+block/enhet.',
    });
  }
  if (features.length > 1) {
    return baseResult(input, normalized, {
      outcome: 'AMBIGUOUS',
      trakt: parsed.trakt,
      block: parsed.block,
      enhet: parsed.enhet,
      reason: `Fastighetsindelning Direkt gav ${features.length} träffar - väljer aldrig automatiskt en vinnare.`,
    });
  }

  const feature = features[0];
  const lantmaterietObjectId = feature.properties?.objektidentitet ?? null;
  const registerenhetsreferens =
    feature.properties?.registerenhetsreferens ?? null;
  if (!lantmaterietObjectId || !registerenhetsreferens) {
    return baseResult(input, normalized, {
      outcome: 'ERROR',
      trakt: parsed.trakt,
      block: parsed.block,
      enhet: parsed.enhet,
      reason:
        'Träffen saknar objektidentitet/registerenhetsreferens - kan inte användas.',
    });
  }

  // STEG 6/7: identitetskontroll mot BEFINTLIG fysisk identitet (annan BRF) -
  // återanvänder den redan etablerade BRF-122A-guarden rakt av, ingen egen
  // kollisionslogik.
  const existingClaimants = await fetchExistingClaimants(lantmaterietObjectId);
  const collision = checkPropertyCollision(input.brfId, existingClaimants);
  if (collision.hasCollision) {
    return baseResult(input, normalized, {
      outcome: 'CONFLICT',
      trakt: parsed.trakt,
      block: parsed.block,
      enhet: parsed.enhet,
      lantmaterietObjectId,
      registerenhetsreferens,
      reason:
        collision.note ??
        'Registerenheten är redan VERIFIED för en annan förening.',
    });
  }

  return baseResult(input, normalized, {
    outcome: 'EXACT_MATCH',
    trakt: parsed.trakt,
    block: parsed.block,
    enhet: parsed.enhet,
    lantmaterietObjectId,
    registerenhetsreferens,
    eligibleForPopulation: true,
    reason:
      'Exakt en Lantmäteriet-feature, ingen kollision, ingen befintlig starkare identitet.',
  });
}
