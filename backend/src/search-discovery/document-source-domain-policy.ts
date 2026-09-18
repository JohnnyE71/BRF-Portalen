/**
 * BRF-108 - central domänpolicy för dokumentdiscovery.
 *
 * BRF-107 mätte 44 observationer över 11 domäner för 20 föreningar. Fyra
 * rena företagskatalogdomäner stod för 26 av dem och gav noll verifierade
 * dokument - men varje sådan observation kostade ändå en HTTP-hämtning via
 * `verifyDocumentResource()`/`PdfIdentityInspector.inspect()`.
 *
 * Policyn klassificerar ett sökresultat INNAN den hämtningen görs, så att
 * uppenbart improduktiva katalogträffar kan avvisas utan nätverksarbete.
 *
 * VIKTIGT om vad som faktiskt sparas: själva SÖKANROPET som producerade
 * resultatlistan är redan förbrukat när denna policy körs. Filtret kan
 * därför aldrig spara ett sökanrop - bara de efterföljande resurshämtningar
 * som annars hade gjorts per träff. Det räknas separat i telemetrin.
 *
 * Ren funktion - ingen databas, inget nätverk.
 */

export type DocumentSourceClass =
  /** En direkt dokumentresurs (PDF e.d.). Hämtas alltid. */
  | 'DIRECT_DOCUMENT'
  /** Föreningens egen eller en förvaltares sida - hög sannolikhet för dokument. */
  | 'PREFERRED_DOCUMENT_SOURCE'
  /** Mäklarannons - kan bära bilagor och dokumentmetadata. */
  | 'BROKER_DISCOVERY_SOURCE'
  /** Okänd domän - hanteras enligt säker default (hämtas). */
  | 'POTENTIAL_DOCUMENT_SOURCE'
  /** Företagskatalog/personsök - mätt noll dokumentvärde. Hämtas inte. */
  | 'LOW_VALUE_DIRECTORY';

export type PreFetchRejectionReason =
  | 'LOW_VALUE_DIRECTORY'
  | 'DUPLICATE_URL'
  | 'ALREADY_KNOWN_DOCUMENT'
  | 'YEAR_ALREADY_SATISFIED'
  | 'UNSUPPORTED_RESOURCE';

/**
 * Domäner vars sidor är företags-/personregister, inte dokumentarkiv.
 *
 * Urvalet är EMPIRISKT: varje domän här observerades i BRF-107 och gav noll
 * verifierade dokument, och dess affärsidé är en sökbar företagsprofil -
 * inte publicering av föreningsdokument. Listan utökas aldrig på magkänsla.
 *
 * Notera vad som med avsikt INTE står här: `allabrf.se` (en BRF-katalog som
 * faktiskt kan referera dokument), mäklardomäner som `krafman.se`, och
 * förvaltar-/föreningsdomäner. Se `classifyDocumentSourceUrl()`.
 */
export const LOW_VALUE_DIRECTORY_HOSTS: readonly string[] = [
  'ratsit.se',
  'merinfo.se',
  'hitta.se',
  'allabolag.se',
  'proff.se',
  'bolagsfakta.se',
  'largestcompanies.com',
  'birthday.se',
  'eniro.se',
];

/** Mäklardomäner - annonser kan bära dokumentbilagor (BRF-102). */
const BROKER_HOSTS: readonly string[] = [
  'bjurfors.se',
  'krafman.se',
  'maklarobjekt.se',
  'hemnet.se',
  'svenskfast.se',
  'fastighetsbyran.se',
  // BRF-140 (efter BRF-139): fastighetsbyran.se omdirigerar till .com, som
  // är domänen som faktiskt används - .se behålls (kan fortfarande förekomma
  // i äldre index) och .com läggs till. media.fastighetsbyran.se är den
  // separata värden där de faktiska dokumentfilerna ligger
  // (BRF-139-verifierat: "/Fil/{id}", inget robots.txt där). Ren
  // klassificeringsmetadata - aktiverar INGEN discovery/crawling mot källan
  // (se broker-source-registry.ts: FASTIGHETSBYRAN är POLICY_DISABLED).
  'fastighetsbyran.com',
  'media.fastighetsbyran.se',
  'lansfast.se',
  'maklarhuset.se',
  'erikolsson.se',
  'notar.se',
  'booli.se',
  // BRF-108: lundin.se bekräftat som dokumentbärande mäklarkälla - dess
  // objektsida för Växthusgatan 20B listar "Årsredovisning 2025 - BRF
  // Dalen 26" under Dokument & Länkar. Sidan får aldrig filtreras bort;
  // att själva PDF:en ligger bakom Disallow är en separat fråga.
  'lundin.se',
];

/** Förvaltar-/plattformsdomäner som legitimt hostar föreningsdokument. */
const MANAGER_OR_HOSTED_HOSTS: readonly string[] = [
  'hsb.se',
  'riksbyggen.se',
  'sbc.se',
  'bostadsratterna.se',
  'svenskbrf.se',
  'allabrf.se',
];

/** Filändelser som betyder "detta ÄR dokumentet", inte en sida om det. */
const DIRECT_DOCUMENT_EXTENSIONS: readonly string[] = ['.pdf'];

function hostOf(url: string): string | null {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h.startsWith('www.') ? h.slice(4) : h;
  } catch {
    return null;
  }
}

/** Matchar exakt värdnamn eller en underdomän till det. */
function hostMatches(host: string, candidates: readonly string[]): boolean {
  return candidates.some((c) => host === c || host.endsWith(`.${c}`));
}

function looksLikeDirectDocument(url: string): boolean {
  try {
    const path = new URL(url).pathname.toLowerCase();
    return DIRECT_DOCUMENT_EXTENSIONS.some((ext) => path.endsWith(ext));
  } catch {
    return false;
  }
}

/**
 * Klassificerar ett sökresultat före hämtning.
 *
 * Ordningen är avsiktlig och skyddar mot för bred filtrering:
 *
 *  1. En direkt dokumentresurs vinner ALLTID - även på en katalogdomän.
 *     En katalog som råkar länka en PDF ska inte kastas bort (krav 9/10).
 *     Filändelsen avgör bara att resursen är värd att HÄMTA; om den
 *     verkligen är rätt dokument avgörs som förut av den befintliga
 *     innehållsvalideringen.
 *  2. Förvaltare/föreningsplattformar - får aldrig klassas som katalog bara
 *     för att sidan inte är en direkt PDF.
 *  3. Mäklare - annonser kan bära bilagor och filtreras aldrig generellt.
 *  4. Rena företagskataloger - avvisas.
 *  5. Allt annat är okänt och hämtas, som förut.
 */
export function classifyDocumentSourceUrl(url: string): DocumentSourceClass {
  if (looksLikeDirectDocument(url)) return 'DIRECT_DOCUMENT';

  const host = hostOf(url);
  if (!host) return 'POTENTIAL_DOCUMENT_SOURCE';

  if (hostMatches(host, MANAGER_OR_HOSTED_HOSTS)) {
    return 'PREFERRED_DOCUMENT_SOURCE';
  }
  if (hostMatches(host, BROKER_HOSTS)) return 'BROKER_DISCOVERY_SOURCE';
  if (hostMatches(host, LOW_VALUE_DIRECTORY_HOSTS)) {
    return 'LOW_VALUE_DIRECTORY';
  }
  return 'POTENTIAL_DOCUMENT_SOURCE';
}

export interface PreFetchDecision {
  fetch: boolean;
  sourceClass: DocumentSourceClass;
  rejectionReason: PreFetchRejectionReason | null;
}

/**
 * Avgör om en kandidat ska hämtas.
 *
 * Endast `LOW_VALUE_DIRECTORY` avvisas av domänskäl. Allt annat hämtas som
 * förut - policyn gör pipelinen snålare, aldrig snävare.
 */
export function decidePreFetch(url: string): PreFetchDecision {
  const sourceClass = classifyDocumentSourceUrl(url);
  if (sourceClass === 'LOW_VALUE_DIRECTORY') {
    return {
      fetch: false,
      sourceClass,
      rejectionReason: 'LOW_VALUE_DIRECTORY',
    };
  }
  return { fetch: true, sourceClass, rejectionReason: null };
}

/**
 * Sorteringsnyckel - direkta dokument först, kataloger sist.
 *
 * Kompletterar den befintliga `rankAnnualReportCandidate()`: den rangordnar
 * inom en träfflista, detta rangordnar mellan källtyper.
 */
export function documentSourcePriority(
  sourceClass: DocumentSourceClass,
): number {
  switch (sourceClass) {
    case 'DIRECT_DOCUMENT':
      return 0;
    case 'PREFERRED_DOCUMENT_SOURCE':
      return 1;
    case 'BROKER_DISCOVERY_SOURCE':
      return 2;
    case 'POTENTIAL_DOCUMENT_SOURCE':
      return 3;
    case 'LOW_VALUE_DIRECTORY':
      return 4;
  }
}
