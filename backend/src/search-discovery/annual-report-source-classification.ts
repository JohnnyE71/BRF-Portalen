/**
 * BRF-024E3: källklassificering och -prioritering ENDAST för
 * ANNUAL_REPORT_EXTERNAL-sökningen (Steg 4). Detta är EN NY, fristående
 * modul - rör ALDRIG `result-classification.ts`s `KNOWN_DIRECTORY_
 * HOSTNAMES` (den listan styr UTESLUTANDE OFFICIAL_WEBSITE-gaten från
 * BRF-024E1, se filkommentaren där). Syftet här är ett ANNAT: ranka VILKEN
 * ORDNING kandidat-URL:er verifieras i (DEL 8) och FÖRKLARA för en
 * granskare varför ett resultat inte blev en `DocumentCandidate` (DEL
 * 17/18) - detta ersätter ALDRIG BRF-024E2:s obligatoriska
 * `verifyDocumentResource()`-gate. En domän i en av kategorierna nedan
 * FÅR fortsatt förekomma som sökresultat, användas som discovery-ledtråd,
 * och innehålla en faktisk dokumentlänk som verifieras och blir en
 * kandidat (DEL 6) - detta är ranking, inte en blocklista.
 */

import { parseAllowedUrl } from '../document-discovery/safe-fetch/url-guard';
import { IdentityConfidence } from '../../generated/prisma/client';
import type { DocumentVerificationStatus } from './document-resource-verification';

/** DEL 6: liveobserverade + rimligt närliggande domäner, indelade i sin faktiska typ (inte en enda odifferentierad "DIRECTORY"-hög). */
export type AnnualReportSourceCategory =
  | 'PROPERTY_LISTING'
  | 'COMPANY_DIRECTORY'
  | 'MANAGING_AGENT_DOMAIN'
  | 'DOCUMENT_ARCHIVE'
  | 'UNKNOWN';

/** booli/krafman: bostads-/föreningsannons- eller sammanfattningssidor - nämner ofta föreningens namn/org.nr men är ALDRIG föreningens egen dokumentkälla. */
const PROPERTY_LISTING_HOSTNAMES = ['booli.se', 'krafman.se'];

/** Generella företags-/kontaktkataloger - kan nämna korrekt org.nr utan att vara en dokumentkälla. */
const COMPANY_DIRECTORY_HOSTNAMES = [
  'ratsit.se',
  'bolagsfakta.se',
  'allabolag.se',
  'hitta.se',
  'merinfo.se',
  'proff.se',
  'eniro.se',
];

/** DEL 9: HSB/Riksbyggen/SBC - förekommer naturligt för många BRF:er, får ALDRIG hårdkodas som automatiskt korrekta, men en sida hos dem som faktiskt innehåller en dokumentlänk till rätt förening ska prioriteras högre än en ren annons-/kontaktkatalog. */
const MANAGING_AGENT_HOSTNAMES = ['hsb.se', 'riksbyggen.se', 'sbc.se'];

/** DEL 6/11 (BRF-024E2): bevisat legitima dokumentarkiv (allabrf.se innehöll riktiga PDF-årsredovisningar i BRF-024E1-livepiloten) - inte en genväg till kandidat, men inte heller en lågprioriterad annons-/kontaktkatalog. */
const DOCUMENT_ARCHIVE_HOSTNAMES = ['allabrf.se', 'svenskbrf.se'];

function hostMatches(hostname: string, domains: string[]): boolean {
  const host = hostname.toLowerCase();
  return domains.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
}

export function classifyAnnualReportSourceHost(
  hostname: string,
): AnnualReportSourceCategory {
  if (hostMatches(hostname, PROPERTY_LISTING_HOSTNAMES))
    return 'PROPERTY_LISTING';
  if (hostMatches(hostname, COMPANY_DIRECTORY_HOSTNAMES))
    return 'COMPANY_DIRECTORY';
  if (hostMatches(hostname, MANAGING_AGENT_HOSTNAMES))
    return 'MANAGING_AGENT_DOMAIN';
  if (hostMatches(hostname, DOCUMENT_ARCHIVE_HOSTNAMES))
    return 'DOCUMENT_ARCHIVE';
  return 'UNKNOWN';
}

const PDF_EXTENSION_RE = /\.pdf(\?|#|$)/i;

/**
 * DEL 8: prioritetsordning för VILKEN ORDNING kandidat-URL:er skickas
 * genom `verifyDocumentResource()` (dyra SafeFetch/PDF-anrop) - lägre
 * tal = kontrolleras FÖRST. Ersätter INTE gaten; en URL som hamnar sist
 * verifieras fortfarande fullt ut, bara senare (vilket i praktiken ofta
 * innebär "inte alls", eftersom en tidigare, högre rankad URL redan
 * utlöste early-stop, DEL 15). En direkt PDF-signal (filändelse/mimeType)
 * väger alltid tyngst (DEL 11) - en riktig PDF är en riktig PDF oavsett
 * värddomän.
 */
export function rankAnnualReportCandidate(input: {
  normalizedUrl: string;
  mimeType?: string;
}): number {
  const hasDirectPdfSignal =
    input.mimeType === 'application/pdf' ||
    PDF_EXTENSION_RE.test(input.normalizedUrl);
  if (hasDirectPdfSignal) return 1;

  let hostname: string;
  try {
    hostname = parseAllowedUrl(input.normalizedUrl).hostname;
  } catch {
    return 2;
  }
  switch (classifyAnnualReportSourceHost(hostname)) {
    case 'MANAGING_AGENT_DOMAIN':
      return 3;
    case 'DOCUMENT_ARCHIVE':
      return 4;
    case 'PROPERTY_LISTING':
    case 'COMPANY_DIRECTORY':
      return 5;
    case 'UNKNOWN':
    default:
      // Okänd, oklassificerad domän (t.ex. föreningens egen, ännu okända
      // webbplats) - varken bevisat en dokumentkälla eller en annons-/
      // kontaktkatalog, så den rankas näst högst.
      return 2;
  }
}

/** DEL 17: förklarbar läsmodell-klassificering per observation - en SUPERMÄNGD av `DocumentVerificationStatus` (som förblir oförändrad, se document-resource-verification.ts) med källtypen utredd för HTML-utfall. */
export type AnnualReportResultExplanation =
  | 'DIRECT_PDF'
  | 'DOCUMENT_LANDING_PAGE'
  | 'DIRECTORY_REFERENCE'
  | 'PROPERTY_LISTING'
  | 'COMPANY_DIRECTORY'
  | 'OTHER_HTML'
  | 'FETCH_BLOCKED'
  | 'TECHNICAL_ERROR'
  | 'IDENTITY_CONFLICT';

const EXPLANATION_TEXT: Record<
  AnnualReportResultExplanation,
  (identityConfidence: IdentityConfidence | null) => string
> = {
  DIRECT_PDF: (id) => `PDF verifierad — identitet ${id ?? 'okänd'}`,
  DOCUMENT_LANDING_PAGE: (id) =>
    `PDF hittad via länk på sidan — identitet ${id ?? 'okänd'}`,
  PROPERTY_LISTING: () =>
    'Bostads-/föreningsannonssida — ingen dokumentlänk hittades',
  COMPANY_DIRECTORY: () => 'Företagskatalog — ingen verifierad årsredovisning',
  DIRECTORY_REFERENCE: () =>
    'Katalog-/arkivsida — ingen verifierad dokumentlänk hittades',
  OTHER_HTML: () => 'Vanlig webbsida — ingen dokumentlänk hittades',
  FETCH_BLOCKED: () =>
    'Sidan kunde inte hämtas (robots.txt blockerar automatisk hämtning)',
  TECHNICAL_ERROR: () => 'Tekniskt fel vid hämtning',
  IDENTITY_CONFLICT: () => 'Dokument hittat, men fel förening — blockerad',
};

/** DEL 18: `/brfs/discovery/search` ska kunna visa en kort, icke-teknisk förklaring per observation utan att exponera interna detaljer. */
export function explainAnnualReportObservation(input: {
  url: string;
  verificationStatus: DocumentVerificationStatus;
  sourcePageUrl: string | null;
  identityConfidence: IdentityConfidence | null;
}): { classification: AnnualReportResultExplanation; explanation: string } {
  let classification: AnnualReportResultExplanation;

  if (input.verificationStatus === 'VERIFIED_DOCUMENT') {
    classification = input.sourcePageUrl
      ? 'DOCUMENT_LANDING_PAGE'
      : 'DIRECT_PDF';
  } else if (input.verificationStatus === 'IDENTITY_CONFLICT') {
    classification = 'IDENTITY_CONFLICT';
  } else if (input.verificationStatus === 'FETCH_BLOCKED') {
    classification = 'FETCH_BLOCKED';
  } else if (input.verificationStatus === 'TECHNICAL_ERROR') {
    classification = 'TECHNICAL_ERROR';
  } else {
    // POSSIBLE_DOCUMENT_REFERENCE - avgör källtyp för en begriplig förklaring.
    let hostname: string | null = null;
    try {
      hostname = parseAllowedUrl(input.url).hostname;
    } catch {
      hostname = null;
    }
    const category = hostname
      ? classifyAnnualReportSourceHost(hostname)
      : 'UNKNOWN';
    if (category === 'PROPERTY_LISTING') classification = 'PROPERTY_LISTING';
    else if (category === 'COMPANY_DIRECTORY')
      classification = 'COMPANY_DIRECTORY';
    else if (
      category === 'MANAGING_AGENT_DOMAIN' ||
      category === 'DOCUMENT_ARCHIVE'
    )
      classification = 'DIRECTORY_REFERENCE';
    else classification = 'OTHER_HTML';
  }

  return {
    classification,
    explanation: EXPLANATION_TEXT[classification](input.identityConfidence),
  };
}
