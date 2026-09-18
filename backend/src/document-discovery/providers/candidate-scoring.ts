import { DocumentType } from '../../../generated/prisma/client';

/**
 * Deterministisk, regelbaserad poängsättning av en hittad kandidat-länk.
 * INGEN LLM/AI - bara additiva positiva/negativa signaler, se BRF-004-specen.
 * Fuzzy-namnmatchning används ALDRIG ensamt för att avgöra identitet; namn-
 * signalen kräver att BRF-namnet förekommer som substräng i sidans text,
 * inte en "liknar"-bedömning.
 */
export interface ScoringInput {
  brfName: string;
  organisationNumber: string | null;
  linkText: string;
  fileName: string;
  pageTitle: string;
  /** Kort textutdrag från sidan där länken hittades (t.ex. rubrik/omgivande stycke). */
  pageTextSnippet: string;
  /** True om länken/sidan ligger på BRF:ens egen, redan kända webbplats (Brf.website). */
  isOwnBrfDomain: boolean;
}

export interface ScoringResult {
  score: number;
  suggestedDocumentType?: DocumentType;
  suggestedFiscalYear?: number;
  reasons: string[];
  /** Underliggande signaler, exponerade så providers/identity.ts kan bygga
   * strukturerad evidens utan att räkna om samma sak en gång till. */
  hasOrgNumberOnPage: boolean;
  hasBrfNameOnPage: boolean;
  /** BRF-020A DEL 5: best-effort-kategori UTÖVER suggestedDocumentType (se
   * detectFineDocumentCategory) - ENDAST för rapportering/`notes`, ingen
   * DocumentType-medlem finns för dessa kategorier ännu. */
  fineCategory?: string;
}

const CURRENT_YEAR = new Date().getFullYear();
const PRIORITY_FISCAL_YEAR = 2025;

function normalizeOrgNumber(value: string): string {
  return value.replace(/[^0-9]/g, '');
}

function haystack(input: ScoringInput): string {
  return [
    input.linkText,
    input.fileName,
    input.pageTitle,
    input.pageTextSnippet,
  ]
    .join(' ')
    .toLowerCase();
}

function containsOrgNumber(input: ScoringInput): boolean {
  if (!input.organisationNumber) return false;
  const normalizedOrg = normalizeOrgNumber(input.organisationNumber);
  if (normalizedOrg.length < 10) return false;
  const normalizedHaystack = normalizeOrgNumber(haystack(input));
  return normalizedHaystack.includes(normalizedOrg);
}

function containsBrfName(input: ScoringInput): boolean {
  const name = input.brfName.trim().toLowerCase();
  if (name.length < 3) return false;
  return haystack(input).includes(name);
}

// BRF-004B: (?<!\d)...(?!\d) kräver att årtalet inte är omgivet av FLER
// siffror. Utan detta misstolkade t.ex. filnamnet "Arsredovisning-220101-
// 221231.pdf" (ett datumintervall 2022-01-01–2022-12-31, ett verkligt
// mönster från HSB Korndahls webbplats) mittendelen "2010" som ett årtal -
// en felaktig signal som i värsta fall kunde visas för en granskare eller
// sparas som Document.fiscalYear vid godkännande.
const ISOLATED_YEAR_PATTERN = /(?<!\d)(20\d{2})(?!\d)/g;

/**
 * Hittar rimliga (2000..nästa år) fristående årtal i en godtycklig text.
 * Exporterad för återanvändning i PDF-identitetskontrollen
 * (pdf-identity-inspector.ts), som annars hade behövt en egen, riskerar-
 * bli-osynkad kopia av samma regex/gränser.
 */
export function extractPlausibleYears(text: string): number[] {
  const matches = [...text.matchAll(ISOLATED_YEAR_PATTERN)].map((m) =>
    Number(m[0]),
  );
  return matches.filter((y) => y >= 2000 && y <= CURRENT_YEAR + 1);
}

function extractFiscalYear(input: ScoringInput): number | undefined {
  const source = `${input.fileName} ${input.linkText}`;
  const plausible = extractPlausibleYears(source);
  if (plausible.length === 0) return undefined;
  // Om flera år hittas (t.ex. "arsredovisning_2023_2024.pdf") - föredra det
  // SISTA, som brukar vara det år filnamnet faktiskt avser.
  return plausible[plausible.length - 1];
}

// BRF-004B: pilotkörningen mot riktiga webbplatser visade filnamn som
// "arsber2025WEBB.pdf"/"arsber2017.lag_.pdf" (Brf Masthugget) - en vanlig
// kortform av "årsberättelse"/"årsredovisning" som den tidigare, snävare
// regexen missade helt (kandidaten hittades men fick suggestedDocumentType:
// null). Bindestreck/underscore/mellanslag/årtal runt nyckelordet stör inte
// en enkel substräng-sökning - bara själva ordlistan behövde utökas.
const ANNUAL_REPORT_KEYWORDS = [
  'årsredovisning',
  'arsredovisning',
  'årsred',
  'arsred',
  'årsberättelse',
  'arsberattelse',
  'årsber',
  'arsber',
  'verksamhetsberättelse',
  'verksamhetsberattelse',
];

/**
 * Avgör om en text (filnamn, länktext, eller extraherad PDF-text)
 * innehåller en igenkänd svensk benämning på en årsredovisning, inklusive
 * vanliga kortformer och ASCII-varianter (å/ä → a). Exporterad för
 * återanvändning i PDF-identitetskontrollen (se pdf-identity.ts).
 */
export function containsAnnualReportKeyword(text: string): boolean {
  const lower = text.toLowerCase();
  return ANNUAL_REPORT_KEYWORDS.some((keyword) => lower.includes(keyword));
}

// BRF-026A DEL 13: MEDVETET separat från ANNUAL_REPORT_KEYWORDS - en
// årsredovisning innehåller praktiskt taget ALLTID en
// "Förvaltningsberättelse"-rubrik som en av sina egna sektioner. Denna lista
// får ALDRIG kollas FÖRE (eller oberoende av) ANNUAL_REPORT_KEYWORDS - se
// `containsManagementReportKeyword()`s egen kommentar och
// `detectDocumentType()` nedan, där ordningen är den faktiska säkerhets-
// spärren mot att en hel årsredovisning felaktigt dubbelklassificeras som
// en separat MANAGEMENT_REPORT.
const MANAGEMENT_REPORT_KEYWORDS = [
  'förvaltningsberättelse',
  'forvaltningsberattelse',
  'förvaltningsber',
  'forvaltningsber',
];

/**
 * DEL 13: sant ENDAST för texter som INTE redan innehåller ett
 * årsredovisnings-nyckelord - se `detectDocumentType()`. Anropas ALDRIG
 * fristående för att avgöra "är detta en förvaltningsberättelse" utan att
 * FÖRST ha uteslutit årsredovisning - en isolerad sant/falskt-kontroll här
 * räcker INTE för korrekt klassificering.
 */
export function containsManagementReportKeyword(text: string): boolean {
  const lower = text.toLowerCase();
  return MANAGEMENT_REPORT_KEYWORDS.some((keyword) => lower.includes(keyword));
}

/**
 * Exporterad (utöver `scoreCandidate`) så andra providers med redan
 * strukturerad metadata (t.ex. SBC:s mapp-/filnamn - se sbc-website.provider.ts)
 * kan återanvända SAMMA nyckelordslogik istället för en parallell kopia.
 */
export function detectDocumentType(text: string): DocumentType | undefined {
  // DEL 13: ANNUAL_REPORT kollas ALLTID FÖRST och vinner alltid vid en
  // konflikt - en text som innehåller BÅDA "årsredovisning" och
  // "förvaltningsberättelse" (t.ex. filnamnet "Årsredovisning med
  // förvaltningsberättelse 2025.pdf") är en årsredovisning, ALDRIG en
  // separat förvaltningsberättelse.
  if (containsAnnualReportKeyword(text)) return DocumentType.ANNUAL_REPORT;
  if (containsManagementReportKeyword(text))
    return DocumentType.MANAGEMENT_REPORT;
  const lower = text.toLowerCase();
  if (/stadg(a|ar)/.test(lower)) return DocumentType.BYLAWS;
  if (/ekonomisk.?plan/.test(lower)) return DocumentType.ECONOMIC_PLAN;
  return undefined;
}

// BRF-020A DEL 5: best-effort finkategorisering UTÖVER de kategorier
// `DocumentType`-enumen redan har plats för (ANNUAL_REPORT/ECONOMIC_PLAN/
// BYLAWS/AGREEMENT/OTHER). Dessa fyra kategorier saknar en egen
// `DocumentType`-medlem - att lägga till dem kräver en migration, vilket
// denna sprint uttryckligen INTE gör (§7: "Om schema/migration krävs:
// STOPPA innan migration"). Returvärdet är därför ENDAST till för
// rapportering/`notes`, aldrig för `suggestedDocumentType` (som förblir
// `undefined`/OTHER för dessa fall - `detectDocumentType` ovan är
// oförändrad). Konservativ, substräng-baserad, samma stil som övriga
// nyckelordslistor i denna fil - "gissa inte" om underlaget är svagt.
const FINE_CATEGORY_RULES: Array<{ label: string; keywords: string[] }> = [
  {
    label: 'Energideklaration',
    keywords: ['energideklaration', 'energiprestanda'],
  },
  {
    label: 'Stämmoprotokoll',
    keywords: [
      'stämmoprotokoll',
      'stamprotokoll',
      'årsstämmoprotokoll',
      'arsstammoprotokoll',
      'föreningsstämma',
      'foreningsstamma',
      'årsstämma',
      'arsstamma',
      'extrastämma',
      'extrastamma',
    ],
  },
  {
    label: 'Informationsblad',
    keywords: ['informationsblad', 'infoblad'],
  },
  {
    label: 'Underhållsplan',
    keywords: ['underhållsplan', 'underhallsplan'],
  },
];

/**
 * Best-effort-kategori för de FYRA typer som `DocumentType` inte har plats
 * för (se kommentar ovan). Returnerar `undefined` om inget nyckelord matchar
 * - ingen gissning på svagt underlag.
 */
export function detectFineDocumentCategory(text: string): string | undefined {
  const lower = text.toLowerCase();
  for (const rule of FINE_CATEGORY_RULES) {
    if (rule.keywords.some((keyword) => lower.includes(keyword))) {
      return rule.label;
    }
  }
  return undefined;
}

const GENERIC_FILENAME_PATTERN =
  /^(dokument|fil|file|document|blankett)\d*\.pdf$/i;

/**
 * BRF-140 STEG 7: generellt, källoberoende kandidatfilter för en landnings-
 * sidas länkar - avgör ENDAST om en länk är värd att HTTP-verifieras som en
 * möjlig dokumentresurs, ALDRIG om den faktiskt ÄR ett dokument (det avgörs
 * alltid av den efterföljande Content-Type-/magic-bytes-kontrollen, se
 * document-resource-verification.ts). Härrör från BRF-139/BRF-140: en
 * extensionless dokument-URL (t.ex. "/Fil/{id}", "/download/{id}") saknar
 * den `.pdf`-filändelse den befintliga kandidatlänksdetekteringen krävde -
 * ett mönster som visade sig vara generellt (flera vanliga varianter), inte
 * specifikt för en enskild källa. Ingen hårdkodad domän/sökväg.
 */
const GENERIC_DOCUMENT_LINK_SUBSTRINGS = [
  'dokument',
  'document',
  'download',
  'ladda ner',
  'ladda ned',
  'attachment',
  'bilaga',
  'stadg', // stadga/stadgar/stadgeändring
  'energideklaration',
  'ekonomisk plan',
  'ekonomiskplan',
];

// Korta/riskabla token som lätt kan matcha av misstag som en substräng inuti
// ett annat, orelaterat ord (t.ex. "fil" i "profil"/"familj"/"film") - kräver
// därför en ordgräns, till skillnad från listan ovan.
const GENERIC_DOCUMENT_LINK_WORDS = ['fil', 'file'];

function containsWholeWord(haystackText: string, word: string): boolean {
  return new RegExp(`\\b${word}\\b`, 'i').test(haystackText);
}

/**
 * Avgör om en länks text/filnamn/sökväg GENERELLT ser ut som en dokumentlänk
 * - inklusive redan kända årsredovisnings-/förvaltningsberättelse-nyckelord
 * (containsAnnualReportKeyword/containsManagementReportKeyword, ingen
 * parallell kopia). Detta är ENDAST en kandidatsignal - en positiv träff gör
 * bara URL:en värd en HTTP-verifiering, aldrig ett antagande om dess typ.
 */
export function looksLikeDocumentLinkText(text: string): boolean {
  const lower = text.toLowerCase();
  if (containsAnnualReportKeyword(lower)) return true;
  if (containsManagementReportKeyword(lower)) return true;
  if (GENERIC_DOCUMENT_LINK_SUBSTRINGS.some((k) => lower.includes(k)))
    return true;
  if (GENERIC_DOCUMENT_LINK_WORDS.some((w) => containsWholeWord(lower, w)))
    return true;
  return false;
}

export function scoreCandidate(input: ScoringInput): ScoringResult {
  let score = 0;
  const reasons: string[] = [];

  const hasOrgNumber = containsOrgNumber(input);
  if (hasOrgNumber) {
    score += 40;
    reasons.push('Organisationsnummer hittades i länktext/filnamn/sidtext.');
  }

  const hasBrfName = containsBrfName(input);
  if (hasBrfName) {
    score += 20;
    reasons.push('BRF-namnet förekommer i länktext/filnamn/sidtext.');
  }

  if (input.isOwnBrfDomain) {
    score += 25;
    reasons.push('Källan är BRF:ens egen registrerade webbplats.');
  }

  const suggestedDocumentType = detectDocumentType(
    `${input.fileName} ${input.linkText}`,
  );
  if (suggestedDocumentType === DocumentType.ANNUAL_REPORT) {
    score += 15;
    reasons.push('Länken pekar mot en årsredovisning.');
  } else if (suggestedDocumentType) {
    score += 8;
    reasons.push(`Länken pekar mot dokumenttyp ${suggestedDocumentType}.`);
  }

  const suggestedFiscalYear = extractFiscalYear(input);
  if (suggestedFiscalYear === PRIORITY_FISCAL_YEAR) {
    score += 15;
    reasons.push(`Innehåller prioriterat årtal ${PRIORITY_FISCAL_YEAR}.`);
  } else if (suggestedFiscalYear) {
    score += 10;
    reasons.push(`Innehåller ett rimligt årtal (${suggestedFiscalYear}).`);
  }

  if (
    GENERIC_FILENAME_PATTERN.test(input.fileName) &&
    !hasOrgNumber &&
    !hasBrfName
  ) {
    score -= 15;
    reasons.push('Generiskt filnamn utan någon BRF-identifierande signal.');
  }

  if (!hasOrgNumber && !hasBrfName) {
    score -= 10;
    reasons.push(
      'Varken organisationsnummer eller BRF-namn kunde bekräftas - lågt förtroende.',
    );
  }

  // Endast beräknad när suggestedDocumentType inte redan säger samma sak -
  // ingen anledning att signalera "Årsredovisning" två gånger på olika sätt.
  const fineCategory = suggestedDocumentType
    ? undefined
    : detectFineDocumentCategory(`${input.fileName} ${input.linkText}`);
  if (fineCategory) {
    reasons.push(`Trolig kategori (ej strukturerat fält): ${fineCategory}.`);
  }

  return {
    score,
    suggestedDocumentType,
    suggestedFiscalYear,
    reasons,
    hasOrgNumberOnPage: hasOrgNumber,
    hasBrfNameOnPage: hasBrfName,
    fineCategory,
  };
}
