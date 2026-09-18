import * as cheerio from 'cheerio';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { SafeFetchError } from '../document-discovery/safe-fetch/safe-http-client';
import type { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { isUrlAllowedByRobots } from '../document-discovery/providers/robots-txt';
import { normalizeUrlForCrawl } from '../document-discovery/providers/normalize-url';
import { looksLikeDocumentLinkText } from '../document-discovery/providers/candidate-scoring';
import {
  dedupeEvidence,
  computeIdentityConfidence,
} from '../document-discovery/providers/identity';
import type { IdentityEvidenceItem } from '../document-discovery/providers/identity';
import {
  DocumentType,
  IdentityConfidence,
} from '../../generated/prisma/client';

/**
 * BRF-024E2: skiljer strikt mellan en SÖKTRÄFF (bara en URL en sökmotor
 * returnerade) och en VERIFIERAD DOKUMENTRESURS (en URL som faktiskt
 * bekräftats vara en hämtningsbar PDF). Rotorsaken till FAS C-pilotens
 * (BRF-024E1) tre falska "fynd" (booli.se/krafman.se/bolagsfakta.se) var
 * att `looksLikeAnnualReport()` (result-classification.ts, oförändrad -
 * en RÅ discovery-signal, aldrig en verifiering) klassificerade en träff
 * som "möjlig årsredovisning" enbart för att titel/snippet innehöll ordet
 * "årsredovisning" - vilket i praktiken nästan alltid stämmer eftersom
 * SJÄLVA SÖKFRÅGAN innehåller det ordet. Denna fil är den NYA, obligatoriska
 * GATE:en mellan den råa klassificeringen och `DocumentCandidate`-skapande:
 * en kandidat får ENDAST skapas för en URL som faktiskt bekräftats vara en
 * PDF (direkt, eller framresolvad från en HTML-landningssidas konkreta
 * dokumentlänk, DEL 5) - ALDRIG för en HTML-sida bara för att den nämner
 * ordet.
 */

export type DocumentVerificationStatus =
  | 'VERIFIED_DOCUMENT'
  | 'POSSIBLE_DOCUMENT_REFERENCE'
  | 'FETCH_BLOCKED'
  | 'IDENTITY_CONFLICT'
  | 'TECHNICAL_ERROR';

export interface DocumentResourceVerification {
  status: DocumentVerificationStatus;
  /** Den FAKTISKA, verifierade dokument-URL:en - kan skilja sig från den ursprungliga träff-URL:en om den löstes fram från en HTML-landningssida (DEL 5). `null` om ingen dokumentresurs kunde bekräftas. */
  documentUrl: string | null;
  /** Satt ENDAST när `documentUrl` löstes fram från en separat landningssida (DEL 5) - annars `null`. */
  sourcePageUrl: string | null;
  evidence: IdentityEvidenceItem[];
  identityConfidence: IdentityConfidence | null;
  suggestedFiscalYear: number | null;
  /**
   * BRF-026A DEL 13: härledd UTESLUTANDE ur PDF-innehållets egen
   * DOCUMENT_TYPE_MATCH-bevis (pdf-identity-inspector.ts, samma säkra
   * ANNUAL_REPORT-vinner-alltid-ordning) - ALDRIG gissad från vilket
   * sökmål som initierade sökningen. `null` om innehållet inte gav något
   * säkert svar - anroparen avgör då själv (t.ex. faller tillbaka på det
   * sökta målets typ).
   */
  suggestedDocumentType: DocumentType | null;
  title: string | null;
}

const LANDING_PAGE_FETCH_MAX_BYTES = 3 * 1024 * 1024;
const LANDING_PAGE_FETCH_TIMEOUT_MS = 12_000;
// BRF-140 STEG 6/8: bound hur många länkar på en landningssida som ens
// övervägs som kandidat (samma ordning av magnitud som
// brf-website.provider.ts:s MAX_LINKS_CONSIDERED_PER_PAGE - ren DOM-
// genomgång, inget nätverksarbete) respektive hur många av dem som faktiskt
// HTTP-verifieras (varje sådan verifiering är ett riktigt externt anrop via
// PdfIdentityInspector). Håller fallbacken en enkel länk-uppslagning för EN
// sida, aldrig en crawler.
const MAX_LINKS_SCANNED_PER_PAGE = 300;
const MAX_DOCUMENT_LINK_CANDIDATES = 3;

export interface DocumentVerificationDeps {
  pdfInspector: PdfIdentityInspector;
  safeHttp: SafeHttpClient;
}

function extractYearFromEvidence(
  evidence: IdentityEvidenceItem[],
): number | null {
  const yearEvidence = evidence.find((e) => e.type === 'DOCUMENT_YEAR_MATCH');
  if (!yearEvidence?.detail) return null;
  const parsed = Number.parseInt(yearEvidence.detail, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/** DEL 13: läser samma DOCUMENT_TYPE_MATCH-bevis buildPdfTextEvidence() redan producerar (pdf-identity-inspector.ts) - ingen ny klassificeringslogik, bara en läsning. */
function extractDocumentTypeFromEvidence(
  evidence: IdentityEvidenceItem[],
): DocumentType | null {
  const typeEvidence = evidence.find((e) => e.type === 'DOCUMENT_TYPE_MATCH');
  if (typeEvidence?.detail === 'ANNUAL_REPORT')
    return DocumentType.ANNUAL_REPORT;
  if (typeEvidence?.detail === 'MANAGEMENT_REPORT')
    return DocumentType.MANAGEMENT_REPORT;
  return null;
}

/**
 * DEL 3A/4: kör PdfIdentityInspector (OFÖRÄNDRAD - samma SafeFetch/robots/
 * PDF-validering/textextraktion som redan används överallt annars) på EN
 * URL. Returnerar `null` ENDAST när fel-orsaken bevisar att URL:en helt
 * enkelt INTE är en PDF (`WRONG_CONTENT_TYPE`/`INVALID_PDF:...`) - då kan
 * anroparen försöka DEL 5:s HTML-landningssidefallback. Alla andra utfall
 * (verifierad, konflikt, blockerad, tekniskt fel) är slutgiltiga.
 */
async function inspectPdfCandidate(
  pdfUrl: string,
  sourcePageUrl: string | null,
  brf: { name: string; organisationNumber: string | null },
  pdfInspector: PdfIdentityInspector,
): Promise<DocumentResourceVerification | null> {
  const inspection = await pdfInspector.inspect(pdfUrl, brf);

  if (inspection.inspected) {
    const evidence = dedupeEvidence(inspection.evidence);
    const identityConfidence = computeIdentityConfidence(evidence);
    return {
      status:
        identityConfidence === IdentityConfidence.CONFLICT
          ? 'IDENTITY_CONFLICT'
          : 'VERIFIED_DOCUMENT',
      documentUrl: pdfUrl,
      sourcePageUrl,
      evidence,
      identityConfidence,
      suggestedFiscalYear: extractYearFromEvidence(evidence),
      suggestedDocumentType: extractDocumentTypeFromEvidence(evidence),
      title: null,
    };
  }

  if (inspection.failureReason === 'FORBIDDEN_URL') {
    return {
      status: 'FETCH_BLOCKED',
      documentUrl: null,
      sourcePageUrl,
      evidence: [],
      identityConfidence: null,
      suggestedFiscalYear: null,
      suggestedDocumentType: null,
      title: null,
    };
  }

  // DEL 3B: exakt den signal som bevisar "detta var aldrig en PDF" - inte
  // ett fetch-/nätverksfel. `PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES`
  // (application/pdf, application/octet-stream) gör att en HTML-sida
  // ALLTID ger denna specifika orsak, aldrig ett generellt fel.
  if (
    inspection.failureReason === 'WRONG_CONTENT_TYPE' ||
    inspection.failureReason?.startsWith('INVALID_PDF')
  ) {
    return null;
  }

  return {
    status: 'TECHNICAL_ERROR',
    documentUrl: null,
    sourcePageUrl,
    evidence: [],
    identityConfidence: null,
    suggestedFiscalYear: null,
    suggestedDocumentType: null,
    title: null,
  };
}

interface CandidateLink {
  url: string;
  text: string;
  isPdfSuffixed: boolean;
}

/**
 * BRF-140 STEG 3/6/7: samlar KANDIDATLÄNKAR från en landningssidas
 * `<a href>`-element - en `.pdf`-filändelse är fortsatt en stark, tillräcklig
 * signal ensam (Fall A), men är sedan denna sprint INTE längre ett KRAV
 * (Fall B/D): en länk utan filändelse blir också en kandidat om dess text/
 * filnamn/sökväg GENERELLT ser dokumentlik ut (looksLikeDocumentLinkText()).
 * Detta avgör ENDAST vilka länkar som är värda en efterföljande HTTP-
 * verifiering - aldrig en slutgiltig klassificering, se
 * `tryResolveFromLandingPage()`. `.pdf`-suffixade kandidater prioriteras
 * alltid FÖRE extensionless kandidater (samma prioritetsordning som redan
 * gällde innan denna sprint), och listan är deduplicerad och hård-begränsad
 * (MAX_DOCUMENT_LINK_CANDIDATES) - fallbacken förblir en enkel länk-
 * uppslagning för EN sida, aldrig en crawler som testar varje länk.
 */
function collectCandidateLinks(
  $: cheerio.CheerioAPI,
  finalUrl: URL,
): CandidateLink[] {
  const seen = new Set<string>();
  const pdfSuffixed: CandidateLink[] = [];
  const extensionless: CandidateLink[] = [];

  $('a[href]')
    .slice(0, MAX_LINKS_SCANNED_PER_PAGE)
    .each((_, el) => {
      const hrefRaw = $(el).attr('href');
      if (!hrefRaw) return;
      let linkUrl: URL;
      try {
        linkUrl = new URL(hrefRaw, finalUrl);
      } catch {
        return;
      }
      const isPdfSuffixed = /\.pdf(\?|#|$)/i.test(linkUrl.pathname);
      const linkText = $(el).text().trim();
      const fileName = linkUrl.pathname.split('/').filter(Boolean).pop() ?? '';
      // Relevanssignalen (looksLikeDocumentLinkText) krävs OAVSETT om länken
      // har en .pdf-filändelse eller inte - detta var redan innan denna
      // sprint fallbackens medvetna, snävare princip (endast en KONKRET,
      // relevant länk blir kandidat, aldrig varje PDF-länk på sidan). Det
      // som ändras i BRF-140 är BREDDEN på nyckelordslistan
      // (looksLikeDocumentLinkText), inte kravet att en signal måste finnas.
      if (
        !looksLikeDocumentLinkText(
          `${linkText} ${fileName} ${linkUrl.pathname}`,
        )
      ) {
        return;
      }
      const normalized = normalizeUrlForCrawl(linkUrl);
      if (seen.has(normalized)) return;
      seen.add(normalized);
      const candidate: CandidateLink = {
        url: normalized,
        text: linkText,
        isPdfSuffixed,
      };
      (isPdfSuffixed ? pdfSuffixed : extensionless).push(candidate);
    });

  return [...pdfSuffixed, ...extensionless].slice(
    0,
    MAX_DOCUMENT_LINK_CANDIDATES,
  );
}

/**
 * DEL 5 (utökad av BRF-140 STEG 6): URL:en var INTE en PDF - hämta den som
 * en vanlig HTML-sida (SafeFetch, robots.txt respekterad) och gå igenom en
 * begränsad, deduplicerad lista av kandidatlänkar (collectCandidateLinks())
 * i prioritetsordning tills en av dem faktiskt verifieras vara en PDF.
 * Hittas ingen kandidat, eller verifieras ingen av dem faktiskt vara en PDF:
 * sidan är en giltig DISCOVERY-signal (`POSSIBLE_DOCUMENT_REFERENCE`),
 * ALDRIG en kandidat. Verifieras en: den går vidare genom EXAKT samma
 * kontroll som en direktträff (DEL 3B: "den länken går vidare genom normal
 * dokumentkontroll").
 */
async function tryResolveFromLandingPage(
  landingPageUrl: string,
  brf: { name: string; organisationNumber: string | null },
  deps: DocumentVerificationDeps,
): Promise<DocumentResourceVerification> {
  const blocked: DocumentResourceVerification = {
    status: 'FETCH_BLOCKED',
    documentUrl: null,
    sourcePageUrl: landingPageUrl,
    evidence: [],
    identityConfidence: null,
    suggestedFiscalYear: null,
    suggestedDocumentType: null,
    title: null,
  };
  const technicalError: DocumentResourceVerification = {
    ...blocked,
    status: 'TECHNICAL_ERROR',
  };
  const possibleReference: DocumentResourceVerification = {
    status: 'POSSIBLE_DOCUMENT_REFERENCE',
    documentUrl: null,
    sourcePageUrl: landingPageUrl,
    evidence: [],
    identityConfidence: null,
    suggestedFiscalYear: null,
    suggestedDocumentType: null,
    title: null,
  };

  try {
    const allowedByRobots = await isUrlAllowedByRobots(
      deps.safeHttp,
      landingPageUrl,
    );
    if (!allowedByRobots) return blocked;

    const res = await deps.safeHttp.fetch(landingPageUrl, {
      allowedContentTypePrefixes: ['text/html'],
      maxBytes: LANDING_PAGE_FETCH_MAX_BYTES,
      timeoutMs: LANDING_PAGE_FETCH_TIMEOUT_MS,
    });
    const html = res.body.toString('utf-8');
    const finalUrl = new URL(res.finalUrl);
    const $ = cheerio.load(html);

    const candidates = collectCandidateLinks($, finalUrl);
    if (candidates.length === 0) return possibleReference;

    // BRF-140 STEG 6: prova kandidaterna i prioritetsordning (.pdf-suffixade
    // först) tills en FAKTISKT verifieras vara en PDF - `null` betyder bara
    // att just DEN kandidaten inte höll vid HTTP-verifiering, inte att hela
    // sidan saknar dokument.
    for (const candidate of candidates) {
      const linkedResult = await inspectPdfCandidate(
        candidate.url,
        landingPageUrl,
        brf,
        deps.pdfInspector,
      );
      if (linkedResult === null) continue;
      return {
        ...linkedResult,
        title: linkedResult.title ?? (candidate.text || null),
      };
    }

    // Ingen kandidat kunde faktiskt bekräftas som PDF - fortfarande bara en
    // referens, med den högst prioriterade kandidatens URL/titel som hint
    // (samma beteende som gällde för en enskild länk innan denna sprint).
    const first = candidates[0];
    return {
      ...possibleReference,
      documentUrl: first.url,
      title: first.text || null,
    };
  } catch (err) {
    if (err instanceof SafeFetchError && err.reason === 'FORBIDDEN_URL') {
      return blocked;
    }
    return technicalError;
  }
}

/**
 * Huvudingången: verifierar om `url` (en rå SearchProvider-träff,
 * klassificerad POTENTIAL_ANNUAL_REPORT) faktiskt representerar en
 * hämtningsbar, identitetskontrollerad dokumentresurs. Se filkommentaren
 * för den fullständiga DEL 2-5-motiveringen.
 */
export async function verifyDocumentResource(
  url: string,
  brf: { name: string; organisationNumber: string | null },
  deps: DocumentVerificationDeps,
): Promise<DocumentResourceVerification> {
  const direct = await inspectPdfCandidate(url, null, brf, deps.pdfInspector);
  if (direct !== null) return direct;
  return tryResolveFromLandingPage(url, brf, deps);
}
