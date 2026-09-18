import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import { DiscoveryMethod } from '../../../generated/prisma/client';
import { SafeFetchError, SafeHttpClient } from '../safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../safe-fetch/url-guard';
import { fetchRobotsRules } from './robots-txt';
import { scoreCandidate } from './candidate-scoring';
import { buildPageEvidence } from './identity';
import { normalizeUrlForCrawl } from './normalize-url';
import {
  BrfForDiscovery,
  DiscoverOptions,
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './discovery-provider.interface';

// Kontrollerade gränser - detta är INTE en generell internetcrawler. Se
// BRF-004-specen: begränsat sidantal, länkantal, filstorlek och tid, samt
// respekt för robots.txt.
const MAX_PAGES_TOTAL = 6; // startsidan + högst 5 uppföljda interna länkar
// Detta begränsar bara HUR MÅNGA redan nedladdade länkar vi bearbetar i
// minnet - INTE antalet nätverksanrop (det styrs av MAX_PAGES_TOTAL/
// timeoutMs/maxBytes) - så gränsen kan vara generös utan att påverka
// artighet mot externa servrar. Sattes ursprungligen till 60, men
// pilotkörningen mot riktiga BRF-webbplatser visade att en vanlig
// WordPress-sida med meny/sociala länkar/widgets ofta har en PDF-länk
// (t.ex. ett nyhetsbrev) betydligt längre ner i DOM-ordningen än så.
const MAX_LINKS_CONSIDERED_PER_PAGE = 300;
const MAX_CANDIDATES = 25;
// BRF-112: kön får hålla fler länkar än sidbudgeten - det är URVALET av
// vilka som besöks som är begränsat, inte vad vi känner till. Kostar inga
// nätverksanrop.
const MAX_QUEUED_LINKS = 60;
const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;
// BRF-067: en köad "sida" som visar sig vara en PDF (eller annat icke-HTML-
// svar) behöver ALDRIG sitt fulla innehåll här - bara headers (Content-Type/
// Content-Disposition) plus några enstaka bytes för magic-bytes-kontrollen
// (DEL 6). Verifierat mot ett riktigt fall (HSB Brf Lustgården): den
// faktiska årsredovisningen där är 5,5 MB, dvs. STÖRRE än PAGE_FETCH_MAX_BYTES
// - utan denna gräns skulle SafeHttpClient kasta TOO_LARGE och kandidaten gå
// förlorad, exakt det ursprungliga WRONG_CONTENT_TYPE-problemet i ny skepnad.
const NON_HTML_PEEK_BYTES = 64;

// BRF-004B: utökad med fler verkliga nav-etiketter (t.ex. "För medlemmar",
// "Föreningsinformation") som pilotkörningen mot 10 riktiga webbplatser
// visade förekommer utan att fångas av den ursprungliga, snävare listan.
// BRF-070 DEL 3/6: exporterad så `website-deep-rescore.ts` (identitets-
// fokuserad, begränsad omgranskning i search-discovery/) kan återanvända
// EXAKT samma sidprioritering istället för en egen, parallell lista.
// BRF-112: listan är UNIONEN av de tre prioritetsnivåerna nedan - vad som
// FÅR följas är oförändrat i andemening; vad som följs FÖRST styrs av
// `classifyFollowPriority()`.
export const FOLLOW_KEYWORDS = [
  'årsredovisning',
  'årsredovisningar',
  'arsredovisning',
  'årsberättelse',
  'arsberattelse',
  'årsber',
  'arsber',
  'årsrapport',
  'arsrapport',
  'verksamhetsberättelse',
  'verksamhetsberattelse',
  'dokument',
  'ekonomi',
  'dokumentarkiv',
  'arkiv',
  'föreningsdokument',
  'foreningsdokument',
  'medlemsinformation',
  'styrelse',
  'för föreningen',
  'for foreningen',
  'om föreningen',
  'om foreningen',
  'föreningsinformation',
  'foreningsinformation',
  'för medlemmar',
  'for medlemmar',
  'stadga',
  'ekonomisk plan',
];

/**
 * BRF-112 - prioritet för en intern länk som kandidat att FÖLJA.
 *
 * Baslinjen (BRF-112 §39) visade att en FIFO-kö i DOM-ordning lät
 * "Om föreningen"/"Styrelse"/"Kontakt" fylla den lilla sidbudgeten innan
 * "Årsredovisningar" nåddes. Nivåerna är GENERELLA semantiska signaler
 * (sprintkrav 7/20) och avgör ordning, aldrig ensamma om en sida "är" ett
 * arkiv - det avgörs av vad sidan faktiskt innehåller.
 *
 *   HIGH   - länken pekar uttryckligen mot årsredovisningar/dokumentarkiv
 *   MEDIUM - dokument-/ekonomi-/medlemssidor där arkivet ofta ligger
 *   LOW    - allmän föreningsinformation som ibland länkar vidare
 *   NONE   - följs inte
 */
export type FollowPriority = 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';

const HIGH_PRIORITY_SIGNALS = [
  'årsredovisning',
  'arsredovisning',
  'årsberättelse',
  'arsberattelse',
  'årsber',
  'arsber',
  'årsrapport',
  'arsrapport',
  'verksamhetsberättelse',
  'verksamhetsberattelse',
  'dokumentarkiv',
];
const MEDIUM_PRIORITY_SIGNALS = [
  'dokument',
  'arkiv',
  'ekonomi',
  'föreningsdokument',
  'foreningsdokument',
  'medlemsinformation',
  'för medlemmar',
  'for medlemmar',
  'föreningsinformation',
  'foreningsinformation',
];
const LOW_PRIORITY_SIGNALS = [
  'för föreningen',
  'for foreningen',
  'om föreningen',
  'om foreningen',
  'styrelse',
  'stadga',
  'ekonomisk plan',
];

const PRIORITY_RANK: Record<FollowPriority, number> = {
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
  NONE: 0,
};

export function classifyFollowPriority(text: string): FollowPriority {
  const lower = text.toLowerCase();
  if (HIGH_PRIORITY_SIGNALS.some((k) => lower.includes(k))) return 'HIGH';
  if (MEDIUM_PRIORITY_SIGNALS.some((k) => lower.includes(k))) return 'MEDIUM';
  if (LOW_PRIORITY_SIGNALS.some((k) => lower.includes(k))) return 'LOW';
  return 'NONE';
}

function isPdfLink(pathname: string): boolean {
  return pathname.toLowerCase().endsWith('.pdf');
}

function fileNameFromUrl(url: URL): string {
  const segments = url.pathname.split('/').filter(Boolean);
  return segments.length > 0
    ? decodeURIComponent(segments[segments.length - 1])
    : url.hostname;
}

export function matchesFollowKeyword(text: string): boolean {
  const lower = text.toLowerCase();
  return FOLLOW_KEYWORDS.some((keyword) => lower.includes(keyword));
}

// BRF-067 DEL 3: många CMS/WordPress-nedladdningsslutpunkter (t.ex.
// "/download/4501?tmstv=...") har INGEN ".pdf" i URL:en alls, men svarar
// ändå med en riktig PDF - upptäckt via ett verkligt fall (HSB Brf
// Lustgården i Göteborg, BRF-066). `isPdfLink()` (URL-mönster) missar
// dessa helt. Denna lista kompletterar - ALDRIG ersätter - den kontrollen
// med en Content-Type-baserad signal från ett svar som redan hämtats
// (samma sidbudget som redan fanns, INGA extra nätverksanrop).
const PDF_LIKE_CONTENT_TYPE_PREFIXES = ['application/pdf'];
// BRF-067 DEL 3: octet-stream är en generisk "jag vet inte"-typ många
// servrar använder för alla möjliga nedladdningar - ENDAST tillräckligt
// om ytterligare, konkret evidens (Content-Disposition-filnamn ELLER
// magic bytes, se nedan) bekräftar att det verkligen är en PDF. Aldrig
// tillräckligt ensamt.
const AMBIGUOUS_BINARY_CONTENT_TYPE_PREFIXES = ['application/octet-stream'];

function contentTypeStartsWithAny(
  contentType: string,
  prefixes: string[],
): boolean {
  const lower = contentType.toLowerCase();
  return prefixes.some((p) => lower.startsWith(p));
}

// BRF-067 DEL 5: Content-Disposition: attachment; filename="X.pdf" är en
// stark, redan standardiserad PDF-signal - ofta det ENDA stället ett CMS
// avslöjar det riktiga filnamnet (URL:en självt kan vara en godtycklig
// numerisk databas-ID som i Lustgården-fallet).
function extractPdfFilenameFromContentDisposition(
  headerValue: string | string[] | undefined,
): string | null {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) return null;
  const match = raw.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (!match) return null;
  const fileName = decodeURIComponent(match[1].trim());
  return fileName.toLowerCase().endsWith('.pdf') ? fileName : null;
}

// BRF-067 DEL 6: PDF magic bytes ("%PDF-") - EN SISTA, verifierande signal
// för det redan hämtade svaret (ingen ny/extra nedladdning) när
// Content-Type ensamt är opålitligt (octet-stream) och Content-Disposition
// saknar en tydlig .pdf-filnamnsledtråd. Används ALDRIG som en primär
// upptäcktsregel - se DEL 6 i sprintuppdraget.
function looksLikePdfMagicBytes(body: Buffer): boolean {
  return body.subarray(0, 5).toString('latin1') === '%PDF-';
}

/** BRF-112: vad som hände under EN crawl - för mätning och Deep Check-telemetri. */
export interface WebsiteCrawlTelemetry {
  pagesFetched: number;
  htmlPages: number;
  nonHtmlResponses: number;
  pagesSkippedByRobots: number;
  pagesFailed: number;
  redirectsFollowed: number;
  linksQueued: number;
  /** Köade länkar som aldrig besöktes (budgeten tog slut eller early-stop). */
  linksLeftInQueue: number;
  /** Sidor i besöksordning med prioritet och vad de gav. */
  visited: {
    url: string;
    priority: FollowPriority | 'ROOT';
    linkText: string;
    kind: 'HTML' | 'PDF' | 'OTHER' | 'FAILED' | 'ROBOTS';
    annualReportLinks: number;
    annualReportYears: number[];
  }[];
  /** Sidor som gav minst en årsredovisningslänk. */
  archivePages: string[];
  /** Sidor som gav årsredovisningar för >= 2 olika aktiva år. */
  multiYearArchivePages: string[];
  earlyStop: { triggered: boolean; afterPages: number; yearsCovered: number[] };
}

export function emptyWebsiteCrawlTelemetry(): WebsiteCrawlTelemetry {
  return {
    pagesFetched: 0,
    htmlPages: 0,
    nonHtmlResponses: 0,
    pagesSkippedByRobots: 0,
    pagesFailed: 0,
    redirectsFollowed: 0,
    linksQueued: 0,
    linksLeftInQueue: 0,
    visited: [],
    archivePages: [],
    multiYearArchivePages: [],
    earlyStop: { triggered: false, afterPages: 0, yearsCovered: [] },
  };
}

/**
 * Enda fullt fungerande discovery-providern i denna pilot. Besöker BRF:ens
 * egen, redan kända webbplats (Brf.website - ett fält föreningen/förvaltaren
 * själva har angett, inte en gissning), letar efter länkar till PDF:er samt
 * ett begränsat antal interna sidor som verkar handla om dokument/ekonomi,
 * och poängsätter varje hittad PDF-länk deterministiskt (candidate-scoring.ts).
 *
 * Laddar ALDRIG ner själva PDF-filen här - det sker först vid Godkänn, via
 * den befintliga BRF-003-pipelinen (dokumentimport återanvänds, dupliceras
 * inte).
 *
 * BRF-112: interna länkar följs i PRIORITETSORDNING (se
 * `classifyFollowPriority`), inte i DOM-ordning, och crawlen avslutas
 * tidigt när alla aktiva räkenskapsår (om anroparen anger dem) redan har
 * en årsredovisningskandidat. Sidbudgeten är oförändrad.
 */
@Injectable()
export class BrfWebsiteProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  private readonly logger = new Logger(BrfWebsiteProvider.name);

  constructor(private readonly safeHttp: SafeHttpClient) {}

  async discover(
    brf: BrfForDiscovery,
    options: DiscoverOptions = {},
  ): Promise<DiscoveryCandidateInput[]> {
    const telemetry = options.websiteTelemetry ?? emptyWebsiteCrawlTelemetry();
    const activeYears = options.activeFiscalYears
      ? new Set(options.activeFiscalYears)
      : null;

    if (!brf.website) {
      return [];
    }

    let homepageUrl: URL;
    try {
      homepageUrl = parseAllowedUrl(brf.website);
    } catch (err) {
      this.logger.warn(
        `Ogiltig/otillåten webbplats för BRF ${brf.id}: ${(err as Error).message}`,
      );
      return [];
    }

    const robots = await fetchRobotsRules(
      this.safeHttp,
      new URL(homepageUrl.origin),
    );

    const candidates: DiscoveryCandidateInput[] = [];
    const seenCandidateUrls = new Set<string>();
    const visitedPages = new Set<string>();
    // Aktiva år som redan har en årsredovisningskandidat - grunden för
    // early-stop (BRF-112 §23). Kandidatnivå: verifieringen sker senare i
    // samma pipeline som förut.
    const coveredActiveYears = new Set<number>();

    // BRF-067: en könad sida bär nu med sig VARIFRÅN och med VILKEN länktext
    // den hittades - annars, om hämtningen senare visar sig vara en PDF
    // (Content-Type, se DEL 3) istället för en HTML-sida, finns ingen
    // kontext kvar att poängsätta kandidaten mot (BRF-namn/org.nr i
    // länktext, omgivande sidtext m.m.) - exakt det Lustgården-fallet visade.
    interface QueuedPage {
      url: string;
      linkText: string;
      sourcePageUrl: string;
      pageTextSnippet: string;
      priority: FollowPriority | 'ROOT';
      /** Upptäcktsordning - bryter lika prioritet stabilt. */
      seq: number;
    }
    // BRF-020A DEL 4: normaliserade från start - fragment/tracking-params/
    // avslutande snedstreck ska aldrig göra att samma sida besöks två gånger.
    const homepageSeed = normalizeUrlForCrawl(homepageUrl);
    let seq = 0;
    const pagesToVisit: QueuedPage[] = [
      {
        url: homepageSeed,
        linkText: '',
        sourcePageUrl: homepageSeed,
        pageTextSnippet: '',
        priority: 'ROOT',
        seq: seq++,
      },
    ];
    const rankOf = (p: FollowPriority | 'ROOT'): number =>
      p === 'ROOT' ? 99 : PRIORITY_RANK[p];
    // BRF-112: högsta prioritet först; vid lika prioritet den som
    // upptäcktes först. Detta ersätter FIFO.
    const takeNextPage = (): QueuedPage => {
      let bestIdx = 0;
      for (let i = 1; i < pagesToVisit.length; i += 1) {
        const a = pagesToVisit[i];
        const b = pagesToVisit[bestIdx];
        if (
          rankOf(a.priority) > rankOf(b.priority) ||
          (rankOf(a.priority) === rankOf(b.priority) && a.seq < b.seq)
        ) {
          bestIdx = i;
        }
      }
      return pagesToVisit.splice(bestIdx, 1)[0];
    };
    // Webbplatsen kan omdirigera (t.ex. www -> icke-www, http -> https).
    // Interna länkar ska jämföras mot värdnamnet EFTER omdirigering, annars
    // känns ingen enda länk igen som "intern" och inga sidor följs alls.
    let siteHostname = homepageUrl.hostname;

    // BRF-067: delad kandidat-byggare - ANVÄNDS AV BÅDA den ursprungliga
    // ".pdf i URL:en"-vägen OCH den nya Content-Type-baserade vägen, så
    // exakt samma poängsättning/identitetsevidens-logik gäller oavsett
    // vilken signal som avslöjade att länken är en PDF (DEL 9/10: ingen
    // separat, svagare kvalitetsväg för CMS-fynd).
    const buildPdfCandidate = (params: {
      linkUrl: URL;
      linkText: string;
      sourcePageUrl: string;
      pageTitle: string;
      pageTextSnippet: string;
      discoveredFileNameOverride?: string;
      extraNotes?: string;
    }): DiscoveryCandidateInput | null => {
      const normalizedUrl = normalizeUrlForCrawl(params.linkUrl);
      if (seenCandidateUrls.has(normalizedUrl)) return null;
      seenCandidateUrls.add(normalizedUrl);

      const fileName =
        params.discoveredFileNameOverride ?? fileNameFromUrl(params.linkUrl);
      const isOwnBrfDomain = params.linkUrl.hostname === siteHostname;
      const scoring = scoreCandidate({
        brfName: brf.name,
        organisationNumber: brf.organisationNumber,
        linkText: params.linkText,
        fileName,
        pageTitle: params.pageTitle,
        pageTextSnippet: params.pageTextSnippet,
        isOwnBrfDomain,
      });

      return {
        url: normalizedUrl,
        sourcePageUrl: params.sourcePageUrl,
        sourceDomain: params.linkUrl.hostname,
        discoveredFileName: fileName,
        suggestedDocumentType: scoring.suggestedDocumentType,
        suggestedFiscalYear: scoring.suggestedFiscalYear,
        title: params.linkText || fileName,
        discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
        relevanceScore: scoring.score,
        notes: [...scoring.reasons, params.extraNotes]
          .filter(Boolean)
          .join(' '),
        evidence: buildPageEvidence({
          hasOrgNumberOnPage: scoring.hasOrgNumberOnPage,
          hasBrfNameOnPage: scoring.hasBrfNameOnPage,
          isOwnBrfDomain,
          suggestedDocumentType: scoring.suggestedDocumentType,
          suggestedFiscalYear: scoring.suggestedFiscalYear,
        }),
      };
    };

    /** Bokför en ny kandidat i sidtelemetrin och i early-stop-täckningen. */
    const noteCandidate = (
      candidate: DiscoveryCandidateInput,
      pageEntry: WebsiteCrawlTelemetry['visited'][number],
    ): void => {
      candidates.push(candidate);
      if (candidate.suggestedDocumentType !== 'ANNUAL_REPORT') return;
      pageEntry.annualReportLinks += 1;
      const y = candidate.suggestedFiscalYear;
      if (y !== undefined) {
        if (!pageEntry.annualReportYears.includes(y)) {
          pageEntry.annualReportYears.push(y);
        }
        if (activeYears?.has(y)) coveredActiveYears.add(y);
      }
    };

    const allActiveYearsCovered = (): boolean =>
      activeYears !== null &&
      activeYears.size > 0 &&
      [...activeYears].every((y) => coveredActiveYears.has(y));

    while (
      pagesToVisit.length > 0 &&
      visitedPages.size < MAX_PAGES_TOTAL &&
      candidates.length < MAX_CANDIDATES
    ) {
      // BRF-112 §23: alla aktiva år har redan en kandidat - inga fler sidor.
      if (allActiveYearsCovered()) {
        telemetry.earlyStop = {
          triggered: true,
          afterPages: visitedPages.size,
          yearsCovered: [...coveredActiveYears].sort((a, b) => b - a),
        };
        break;
      }

      const queued = takeNextPage();
      const pageUrl = queued.url;
      if (visitedPages.has(pageUrl)) continue;
      visitedPages.add(pageUrl);

      const pageEntry: WebsiteCrawlTelemetry['visited'][number] = {
        url: pageUrl,
        priority: queued.priority,
        linkText: queued.linkText,
        kind: 'FAILED',
        annualReportLinks: 0,
        annualReportYears: [],
      };
      telemetry.visited.push(pageEntry);

      let html: string;
      let finalUrl: URL;
      try {
        const parsed = new URL(pageUrl);
        if (!robots.isAllowed(parsed.pathname)) {
          this.logger.debug(
            `robots.txt förbjuder ${parsed.pathname} - hoppar över.`,
          );
          pageEntry.kind = 'ROBOTS';
          telemetry.pagesSkippedByRobots += 1;
          continue;
        }
        // BRF-067 DEL 3/4: denna länk köades för att den MATCHADE ett
        // FOLLOW_KEYWORD (t.ex. "årsredovisning" i länktexten) - men den
        // riktiga servern kan visa sig svara med en PDF direkt (ett CMS-
        // nedladdningsslutpunkt utan ".pdf" i URL:en, se Lustgården-fallet)
        // istället för en HTML-sida. Prefixlistan utökas därför konservativt
        // (INTE en bredare "acceptera allt") - INGET extra nätverksanrop
        // görs för detta, det är SAMMA hämtning som redan skulle göras.
        telemetry.pagesFetched += 1;
        const res = await this.safeHttp.fetch(pageUrl, {
          allowedContentTypePrefixes: [
            'text/html',
            ...PDF_LIKE_CONTENT_TYPE_PREFIXES,
            ...AMBIGUOUS_BINARY_CONTENT_TYPE_PREFIXES,
          ],
          maxBytes: PAGE_FETCH_MAX_BYTES,
          timeoutMs: PAGE_FETCH_TIMEOUT_MS,
          nonTextBodyPeekBytes: NON_HTML_PEEK_BYTES,
        });
        telemetry.redirectsFollowed += res.redirectCount ?? 0;
        finalUrl = new URL(res.finalUrl);
        if (pageUrl === homepageSeed) {
          siteHostname = finalUrl.hostname;
        }

        const contentType = String(
          res.headers['content-type'] ?? '',
        ).toLowerCase();
        const isHtml = contentType.startsWith('text/html');

        if (!isHtml) {
          telemetry.nonHtmlResponses += 1;
          // BRF-067 DEL 3/5/6: inte en HTML-sida trots att den matchade ett
          // FOLLOW_KEYWORD - avgör om SVARET SJÄLVT (redan hämtat, ingen
          // extra request) är en giltig PDF-kandidat.
          const isClearPdf = contentTypeStartsWithAny(
            contentType,
            PDF_LIKE_CONTENT_TYPE_PREFIXES,
          );
          const isAmbiguousBinary = contentTypeStartsWithAny(
            contentType,
            AMBIGUOUS_BINARY_CONTENT_TYPE_PREFIXES,
          );
          const dispositionFileName = extractPdfFilenameFromContentDisposition(
            res.headers['content-disposition'],
          );
          // DEL 6: magic bytes är ENDAST en sista, verifierande signal för
          // det oklara octet-stream-fallet - ALDRIG en primär regel, och
          // ALDRIG tillämpad på en redan tydlig (icke-PDF, icke-oktett)
          // Content-Type.
          const hasMagicBytes =
            isAmbiguousBinary && !dispositionFileName
              ? looksLikePdfMagicBytes(res.body)
              : false;

          const isConfirmedPdf =
            isClearPdf ||
            (isAmbiguousBinary &&
              (dispositionFileName !== null || hasMagicBytes));

          if (isConfirmedPdf) {
            pageEntry.kind = 'PDF';
            const evidenceParts = [
              isClearPdf ? `Content-Type: ${contentType}.` : null,
              dispositionFileName
                ? `Content-Disposition-filnamn: "${dispositionFileName}".`
                : null,
              hasMagicBytes ? 'PDF magic bytes ("%PDF-") bekräftade.' : null,
              // BRF-067 DEL 8: jämför mot den FAKTISKT köade/hämtade URL:en
              // (pageUrl), inte mot sourcePageUrl (den sida länken hittades
              // PÅ, t.ex. startsidan) - annars skulle detta villkor slå till
              // för varenda CMS-fynd (sourcePageUrl skiljer sig nästan alltid
              // från nedladdningslänken) oavsett om en riktig redirect skett.
              pageUrl !== finalUrl.toString()
                ? `Ursprunglig länk: ${pageUrl}, löst till: ${finalUrl.toString()}.`
                : null,
            ]
              .filter(Boolean)
              .join(' ');

            const candidate = buildPdfCandidate({
              linkUrl: finalUrl,
              linkText: queued.linkText,
              sourcePageUrl: queued.sourcePageUrl,
              pageTitle: '',
              pageTextSnippet: queued.pageTextSnippet,
              discoveredFileNameOverride: dispositionFileName ?? undefined,
              extraNotes: evidenceParts || undefined,
            });
            if (candidate) noteCandidate(candidate, pageEntry);
          } else {
            pageEntry.kind = 'OTHER';
            this.logger.debug(
              `${pageUrl} svarade med Content-Type "${contentType}" - varken en HTML-sida eller en bekräftad PDF, hoppar över.`,
            );
          }
          continue;
        }

        html = res.body.toString('utf-8');
        pageEntry.kind = 'HTML';
        telemetry.htmlPages += 1;
      } catch (err) {
        telemetry.pagesFailed += 1;
        if (err instanceof SafeFetchError) {
          this.logger.warn(
            `Kunde inte hämta ${pageUrl}: ${err.reason} - ${err.message}`,
          );
        } else {
          this.logger.warn(
            `Kunde inte hämta ${pageUrl}: ${(err as Error).message}`,
          );
        }
        continue;
      }

      const $ = cheerio.load(html);
      const pageTitle = $('title').first().text().trim();
      const links = $('a[href]')
        .toArray()
        .slice(0, MAX_LINKS_CONSIDERED_PER_PAGE);

      for (const el of links) {
        const hrefRaw = $(el).attr('href');
        if (!hrefRaw) continue;

        let linkUrl: URL;
        try {
          linkUrl = new URL(hrefRaw, finalUrl);
        } catch {
          continue;
        }
        if (linkUrl.protocol !== 'http:' && linkUrl.protocol !== 'https:')
          continue;

        const linkText = $(el).text().trim();

        if (isPdfLink(linkUrl.pathname)) {
          const pageTextSnippet = $(el)
            .parent()
            .text()
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);

          const candidate = buildPdfCandidate({
            linkUrl,
            linkText,
            sourcePageUrl: finalUrl.toString(),
            pageTitle,
            pageTextSnippet,
          });
          if (candidate) noteCandidate(candidate, pageEntry);

          if (candidates.length >= MAX_CANDIDATES) break;
          continue;
        }

        const isInternal = linkUrl.hostname === siteHostname;
        const normalizedPageUrl = normalizeUrlForCrawl(linkUrl);
        const alreadyQueuedOrVisited =
          visitedPages.has(normalizedPageUrl) ||
          pagesToVisit.some((p) => p.url === normalizedPageUrl);

        // BRF-112: prioriteten bedöms på länktext + URL-sökväg + title-
        // attribut (sprintkrav 7). Kön är inte längre begränsad av
        // sidbudgeten - urvalet sker när nästa sida ska besökas.
        const titleAttr = $(el).attr('title') ?? '';
        const priority = classifyFollowPriority(
          `${linkText} ${titleAttr} ${linkUrl.pathname}`,
        );

        if (
          isInternal &&
          !alreadyQueuedOrVisited &&
          priority !== 'NONE' &&
          pagesToVisit.length < MAX_QUEUED_LINKS
        ) {
          const queuedPageTextSnippet = $(el)
            .parent()
            .text()
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);
          pagesToVisit.push({
            url: normalizedPageUrl,
            linkText,
            sourcePageUrl: finalUrl.toString(),
            pageTextSnippet: queuedPageTextSnippet,
            priority,
            seq: seq++,
          });
          telemetry.linksQueued += 1;
        }
      }
    }

    telemetry.linksLeftInQueue = pagesToVisit.length;
    telemetry.archivePages = telemetry.visited
      .filter((v) => v.annualReportLinks > 0)
      .map((v) => v.url);
    telemetry.multiYearArchivePages = telemetry.visited
      .filter((v) => {
        const active = activeYears
          ? v.annualReportYears.filter((y) => activeYears.has(y))
          : v.annualReportYears;
        return new Set(active).size >= 2;
      })
      .map((v) => v.url);

    return candidates;
  }
}
