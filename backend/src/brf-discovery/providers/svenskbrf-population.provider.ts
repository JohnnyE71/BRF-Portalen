import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import {
  SafeHttpClient,
  SafeFetchError,
} from '../../document-discovery/safe-fetch/safe-http-client';
import {
  fetchRobotsRules,
  RobotsTxtRules,
} from '../../document-discovery/providers/robots-txt';
import { parseAllowedUrl } from '../../document-discovery/safe-fetch/url-guard';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import { runWithConcurrency } from '../../bulk-discovery/concurrency-pool';
import {
  emptyPopulationFetchQuality,
  PopulationErrorCategory,
  PopulationErrorSample,
  PopulationFetchOptions,
  PopulationFetchQuality,
  PopulationFetchResult,
  PopulationProvider,
  PopulationRecordInput,
} from './population-provider.interface';
import { BrfPopulationSource } from '../../../generated/prisma/client';

// BRF-019C: skyddsvärde mot en oändlig sidloop om källans "tom sida"-
// signal någon gång skulle sluta fungera som förväntat. Göteborg (den
// största verifierade kommunen i denna pipeline) har 13 sidor - 50 ger
// gott om marginal utan att riskera en skenande körning.
const MAX_CATALOG_PAGES = 50;

const BASE_URL = 'https://www.svenskbrf.se';
const PAGE_FETCH_MAX_BYTES = 3 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;
// Konservativt: en enda källa/host (svenskbrf.se) för hela körningen -
// samma princip som BRF-017:s HostThrottle men enklare eftersom ALLA
// anrop i denna provider redan går mot EN host (ingen separat
// per-host-uppdelning behövs, bara ett globalt tak). Se DEL M §39.
const DETAIL_PAGE_CONCURRENCY = 3;
const MIN_REQUEST_SPACING_MS = 400;

// BRF-019J DEL 9: "Max exempelvis 10 per kategori. Undvik enorma loggblobbar."
const MAX_ERROR_SAMPLES_PER_CATEGORY = 10;

// Buggfix (2026-08-20, Arvika-fyndet): en ENSTAKA transient TIMEOUT mot
// svenskbrf.se fick tidigare hela crawlen att avbryta sig direkt (om den
// träffade katalogsida 1, blev resultatet en tyst "0 träffar, COMPLETED" -
// oskiljbart från en kommun som genuint saknar föreningar). Ett kort,
// begränsat omförsök (INTE en oändlig/aggressiv retry-loop) ger en
// enskild trög sidladdning en andra chans innan den räknas som ett
// verkligt fel. Endast TIMEOUT omförsöks - ALDRIG HTTP_404/
// REDIRECT_FAILURE/robots.txt-block, som är permanenta och inte blir
// annorlunda av ett nytt försök.
const MAX_FETCH_ATTEMPTS = 3;
const FETCH_RETRY_DELAY_MS = 1_000;

// Samma buggfix: `fetchHtml()` gjorde tidigare ETT separat robots.txt-anrop
// PER sidhämtning (katalog- och detaljsidor) - för en kommun med många
// föreningar kunde detta betyda dussintals redundanta robots.txt-hämtningar
// mot SAMMA host inom en och samma körning, vilket i onödan ökade den
// totala tiden en långsam källa hade för att trigga ett timeout. robots.txt
// ändras i praktiken sällan - en kort, per-host-cache (delad även mellan
// olika kommuners körningar, eftersom ALLA går mot samma host) tar bort
// den redundansen utan att ge upp "best effort, on demand"-principen.
const ROBOTS_CACHE_TTL_MS = 10 * 60 * 1000;
// BRF-019J DEL 5: hur ofta (i antal SLUTFÖRDA detaljsidehämtningar, lyckade
// eller misslyckade) ett onProgress-anrop görs under detaljfasen - en
// avvägning mellan "läsbar löpande status" och "inte ett DB-skriv per post"
// (Göteborg: ~1800 poster).
const PROGRESS_FLUSH_EVERY_N_DETAIL_PAGES = 25;

/** BRF-019J DEL 6/9: samlar begränsade felprover per kategori, ordnat men utan att växa obegränsat. */
class ErrorSampleCollector {
  private readonly countByCategory = new Map<PopulationErrorCategory, number>();
  readonly samples: PopulationErrorSample[] = [];

  add(category: PopulationErrorCategory, url: string, message: string): void {
    const count = this.countByCategory.get(category) ?? 0;
    this.countByCategory.set(category, count + 1);
    if (count < MAX_ERROR_SAMPLES_PER_CATEGORY) {
      this.samples.push({ category, url, message });
    }
  }
}

type HtmlFetchResult =
  | { ok: true; html: string }
  | { ok: false; category: PopulationErrorCategory; message: string };

/** `Partille` -> `partille`, `Mölndal` -> `molndal` (svenskbrf.se:s URL-slugs är rena ASCII-lowercase). */
function slugifyMunicipality(municipality: string): string {
  return municipality
    .trim()
    .toLowerCase()
    .replace(/[åä]/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

interface CatalogEntry {
  name: string;
  detailUrl: string;
}

interface CatalogLinkCandidate {
  href: string;
  name: string;
  segments: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * BRF-019C: en länk är en "hub"-/mellansidelänk - t.ex. en stadsdelssida
 * som "fassberg" i Mölndals nästlade katalogstruktur
 * (`/forening/molndal/fassberg/{brf-slug}`, verifierat läsning-only mot
 * den riktiga sajten) - om dess segmentväg är ett STRIKT prefix av en
 * ANNAN länks segmentväg på SAMMA sida. Generell och kommun-agnostisk:
 * kräver ingen hårdkodning av "stadsdel" eller ett specifikt kommunnamn,
 * och fungerar oförändrat både för platta katalogstrukturer
 * (Partille/Göteborg, verifierat: ingen länk är någonsin ett prefix av
 * en annan där) och nästlade (Mölndal).
 */
function excludeHubLinks(
  candidates: CatalogLinkCandidate[],
): CatalogLinkCandidate[] {
  return candidates.filter(
    (candidate) =>
      !candidates.some(
        (other) =>
          other !== candidate &&
          other.segments.length > candidate.segments.length &&
          candidate.segments.every(
            (segment, i) => other.segments[i] === segment,
          ),
      ),
  );
}

/**
 * BRF-019C: säkerhetsnät mot att samma förening skulle förekomma på flera
 * sidor. Inte observerat i den läsning-only-verifieringen (Göteborgs 13
 * sidor gav 1851 unika poster - exakt summan av per-sida-antalen, alltså
 * noll dubbletter) - men organisationsnummer är den enda pålitliga
 * identiteten för en post, så deduplicering sker HÄR, efter att
 * detaljsidan är hämtad, inte på katalogens länknivå (som bara har
 * namn/URL, inte org.nr).
 */
function dedupeByOrgNumber(records: PopulationRecordInput[]): {
  records: PopulationRecordInput[];
  duplicatesRemoved: number;
} {
  const seen = new Set<string>();
  const result: PopulationRecordInput[] = [];
  let duplicatesRemoved = 0;
  for (const record of records) {
    if (!record.organisationNumber) {
      result.push(record);
      continue;
    }
    if (seen.has(record.organisationNumber)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(record.organisationNumber);
    result.push(record);
  }
  return { records: result, duplicatesRemoved };
}

/**
 * BRF-019B: population-källa mot svenskbrf.se:s öppna, paginerade
 * kommunkatalog (verifierad i BRF-019A/B - se DOKUMENTATION.md för
 * fullständig verifiering av robots.txt/struktur/juridiska överväganden).
 * MEDVETET INTE Bolagsverket/SCB:s bulkfil (SVENSKBRF_DIRECTORY, inte
 * BULK_FILE) - se DEL B-verifieringens slutsats: den faktiska
 * bulkfilshämtningen kunde inte automatiseras i denna sprint
 * (bolagsverket.se är genomgående bot-skyddat).
 *
 * Hämtar katalogsidan för kommunen (med paginering om fler sidor finns),
 * följer därefter VARJE enskild föreningslänk för att hämta
 * organisationsnummer/adress (katalogens listvy visar bara namn+länk, inte
 * organisationsnummer - se BRF-019A:s verifiering). Detta är den enda
 * platsen i providern som gör "många" nätverksanrop, så samma
 * SafeFetch+konservativ-concurrency-princip som BRF-017 tillämpas.
 */
@Injectable()
export class SvenskBrfPopulationProvider implements PopulationProvider {
  readonly source = BrfPopulationSource.SVENSKBRF_DIRECTORY;
  private readonly logger = new Logger(SvenskBrfPopulationProvider.name);
  // Buggfix (2026-08-20): delad, TTL-baserad robots.txt-cache per origin -
  // se konstantkommentaren ovan (ROBOTS_CACHE_TTL_MS).
  private readonly robotsCache = new Map<
    string,
    { rules: RobotsTxtRules; fetchedAt: number }
  >();

  constructor(private readonly safeHttp: SafeHttpClient) {}

  private async getCachedRobotsRules(origin: string): Promise<RobotsTxtRules> {
    const cached = this.robotsCache.get(origin);
    if (cached && Date.now() - cached.fetchedAt < ROBOTS_CACHE_TTL_MS) {
      return cached.rules;
    }
    const rules = await fetchRobotsRules(this.safeHttp, new URL(origin));
    this.robotsCache.set(origin, { rules, fetchedAt: Date.now() });
    return rules;
  }

  async fetchMunicipality(
    municipality: string,
    options?: PopulationFetchOptions,
  ): Promise<PopulationFetchResult> {
    const quality = emptyPopulationFetchQuality();
    const errorSamples = new ErrorSampleCollector();
    const slug = slugifyMunicipality(municipality);

    const isCancelled = async (): Promise<boolean> =>
      (await options?.isCancelled?.()) === true;
    const flushProgress = async (): Promise<void> => {
      await options?.onProgress?.({ ...quality });
    };

    const { entries, cancelled: cancelledDuringCatalog } =
      await this.fetchCatalogEntries(
        slug,
        quality,
        errorSamples,
        isCancelled,
        flushProgress,
      );
    await flushProgress();

    const records: PopulationRecordInput[] = [];
    let lastRequestAt = 0;
    let cancelledDuringDetail = false;
    let completedSinceFlush = 0;

    if (!cancelledDuringCatalog) {
      await runWithConcurrency(
        entries,
        DETAIL_PAGE_CONCURRENCY,
        async (entry) => {
          if (cancelledDuringDetail) return;
          if (await isCancelled()) {
            cancelledDuringDetail = true;
            return;
          }

          // Enkel global spacing (inte per-host, eftersom ALLA anrop redan
          // delar samma host här) - undviker att concurrency-poolens N
          // arbetare startar sina första anrop exakt samtidigt.
          const wait = lastRequestAt + MIN_REQUEST_SPACING_MS - Date.now();
          if (wait > 0) await sleep(wait);
          lastRequestAt = Date.now();

          quality.detailPagesAttempted += 1;
          try {
            const record = await this.fetchDetail(entry, quality, errorSamples);
            if (record) {
              quality.detailPagesSucceeded += 1;
              records.push(record);
            } else {
              quality.detailPagesFailed += 1;
            }
          } catch (err) {
            // BRF-019C §14-analogt: ett enskilt fels isolering - men BRF-019J
            // klassificerar det ÄVEN som parseErrors (den enda kategori ett
            // KASTAT, inte redan hanterat, fel rimligen tillhör här - se
            // fetchDetail()).
            quality.detailPagesFailed += 1;
            quality.parseErrors += 1;
            errorSamples.add(
              'PARSE_ERROR',
              entry.detailUrl,
              (err as Error).message,
            );
            this.logger.warn(
              `Kunde inte hämta detaljsida för "${entry.name}" (${entry.detailUrl}): ${(err as Error).message}`,
            );
          }

          completedSinceFlush += 1;
          if (completedSinceFlush >= PROGRESS_FLUSH_EVERY_N_DETAIL_PAGES) {
            completedSinceFlush = 0;
            await flushProgress();
          }
        },
      );
    }

    const deduped = dedupeByOrgNumber(records);
    quality.duplicatesRemoved += deduped.duplicatesRemoved;
    await flushProgress();

    return {
      records: deduped.records,
      datasetVersion: null,
      quality,
      errorSamples: errorSamples.samples,
      cancelled: cancelledDuringCatalog || cancelledDuringDetail,
    };
  }

  /**
   * BRF-019C: generell, kommun-agnostisk paginering. Läsning-only-
   * verifiering mot den riktiga sajten visade att sidan adresseras via
   * ETT extra path-segment (`/forening/{kommun}/{sida}`, INTE en
   * query-parameter), att `/forening/{kommun}/` och
   * `/forening/{kommun}/1` ger identiskt innehåll, och att en sida bortom
   * den sista sidan svarar HTTP 200 men helt UTAN riktiga poster
   * (verifierat både för en paginerad kommun, Göteborg sida 14 av 13, och
   * en enkelsidig kommun, Mölndal sida 2 av 1) - det är den
   * deterministiska stoppsignalen som används här, i stället för att lita
   * på att tolka sajtens "Sida: 1 2 3 …"-widget (som dessutom saknas helt
   * på enkelsidiga kommunsidor).
   */
  private async fetchCatalogEntries(
    municipalitySlug: string,
    quality: PopulationFetchQuality,
    errorSamples: ErrorSampleCollector,
    isCancelled: () => Promise<boolean>,
    // Buggfix/UX-förbättring (2026-08-20): flushas nu EFTER VARJE
    // katalogsida (inte bara en gång efter hela katalogfasen) - en kommun
    // med flera katalogsidor lämnade tidigare statusen på "0 hämtade" en
    // längre inledande period, vilket gjorde en ny progressbar mindre
    // användbar än den kunde vara. Detaljfasens egen, mer finkorniga
    // flush-takt (var 25:e post, se PROGRESS_FLUSH_EVERY_N_DETAIL_PAGES)
    // är oförändrad - katalogfasen har typiskt FÅ sidor, så en flush per
    // sida är billigt.
    flushProgress: () => Promise<void>,
  ): Promise<{ entries: CatalogEntry[]; cancelled: boolean }> {
    const entries: CatalogEntry[] = [];
    const seenHrefs = new Set<string>();

    for (let page = 1; page <= MAX_CATALOG_PAGES; page += 1) {
      if (await isCancelled()) {
        return { entries, cancelled: true };
      }

      const pageUrl = `${BASE_URL}/forening/${municipalitySlug}/${page}`;
      const fetched = await this.fetchHtml(pageUrl);
      if (!fetched.ok) {
        errorSamples.add(fetched.category, pageUrl, fetched.message);
        break;
      }
      quality.catalogPagesFetched += 1;
      await flushProgress();
      const $ = cheerio.load(fetched.html);

      const candidates: CatalogLinkCandidate[] = [];
      $(`a[href*="/forening/${municipalitySlug}/"]`).each((_, el) => {
        const href = $(el).attr('href');
        const name = $(el).text().trim();
        if (!href || !name) return;
        const path = href.replace(BASE_URL, '');
        const segments = path.split('/').filter(Boolean);
        if (segments.length < 3 || segments[0] !== 'forening') return;
        // Sidnumreringswidgetens länkar ("Sida: 1 2 3 …") har alltid ett
        // rent numeriskt sista segment - aldrig en riktig förenings-slug.
        if (/^\d+$/.test(segments[segments.length - 1])) return;
        candidates.push({ href, name, segments });
      });

      const realEntries = excludeHubLinks(candidates);
      quality.hubLinksExcluded += candidates.length - realEntries.length;
      if (realEntries.length === 0) break;

      // Buggfix (2026-08-20, Alingsås-fyndet): "en sida bortom den sista
      // svarar HTTP 200 men helt UTAN riktiga poster" (kommentaren ovan,
      // verifierad för Göteborg/Mölndal vid tidpunkten) visade sig INTE
      // gälla generellt - läsning-only-verifiering mot den RIKTIGA sajten
      // visade att Alingsås sida 2 och alla följande sidor (3, 10, 20, 50 -
      // identiskt) istället returnerar EXAKT SAMMA två länkar om och om
      // igen (`/forening/alingsas/lerum`, `/forening/alingsas/
      // ostadkulle` - båda själva KATALOGsidor, inte enskilda föreningar),
      // så `realEntries.length === 0` triggades ALDRIG och crawlen körde
      // hela vägen till MAX_CATALOG_PAGES (50) för en kommun vars riktiga
      // innehåll fick plats på EN sida. Den robusta signalen är därför
      // "gav den här sidan NÅGON post vi inte redan sett", inte "gav den
      // här sidan NÅGRA poster alls".
      let newEntriesOnThisPage = 0;
      for (const candidate of realEntries) {
        if (seenHrefs.has(candidate.href)) continue;
        seenHrefs.add(candidate.href);
        newEntriesOnThisPage += 1;
        quality.catalogEntriesFound += 1;
        entries.push({
          name: candidate.name,
          detailUrl: candidate.href.endsWith('/')
            ? candidate.href
            : `${candidate.href}/`,
        });
      }
      if (newEntriesOnThisPage === 0) break;
    }

    return { entries, cancelled: false };
  }

  private async fetchDetail(
    entry: CatalogEntry,
    quality: PopulationFetchQuality,
    errorSamples: ErrorSampleCollector,
  ): Promise<PopulationRecordInput | null> {
    const fetched = await this.fetchHtml(entry.detailUrl);
    if (!fetched.ok) {
      switch (fetched.category) {
        case 'TIMEOUT':
          quality.timeouts += 1;
          break;
        case 'HTTP_404':
          quality.http404 += 1;
          break;
        case 'REDIRECT_FAILURE':
          quality.redirectFailures += 1;
          break;
        default:
          quality.otherHttpErrors += 1;
      }
      errorSamples.add(fetched.category, entry.detailUrl, fetched.message);
      return null;
    }
    const $ = cheerio.load(fetched.html);

    const bodyText = $('body').text();
    const orgMatch = bodyText.match(
      /Organisationsnummer:\s*([\d]{6}-?[\d]{4})/,
    );
    // BRF-019B pilotbugg (upptäckt under Partille-körningen, fixad samma
    // sprint): fångstgruppen använde tidigare `\s` (matchar även radbrytning)
    // utan någon bortre gräns, vilket lät matchningen "läcka" förbi
    // radslutet och in i efterföljande rubriker/etiketter (t.ex.
    // "PARTILLE\nInformationOrganisationsnummer" istället för bara
    // "PARTILLE"). `[^\n\r]+` binder matchningen till SAMMA textrad som
    // `cheerio`s `.text()` producerar mellan blockelement.
    const adressMatch = bodyText.match(/Adress:\s*([^\n\r]+)/);
    const postortMatch = bodyText.match(
      /Postort:\s*(\d{3}\s?\d{2})[ \t]+([^\n\r]+)/,
    );
    const registrationYearMatch = bodyText.match(/Registreringsår:\s*(\d{4})/);

    const h1Name = $('h1').first().text().trim();
    const name = h1Name || entry.name;

    const organisationNumber = orgMatch
      ? normalizeOrgNumberDigits(orgMatch[1])
      : null;
    const validOrganisationNumber =
      organisationNumber && organisationNumber.length === 10
        ? organisationNumber
        : null;

    // BRF-055B DEL 6: en sida som varken har ett organisationsnummer eller
    // en adress är strukturellt inte en enskild förenings detaljsida - det
    // är typiskt en katalog-/distriktsöversiktssida som `excludeHubLinks()`
    // (ovan) INTE fångade, t.ex. för att dess enda barn-länkar låg på en
    // annan sida än hub-länken själv. Varje verklig förenings detaljsida
    // som verifierats i denna sprint (28 st, se DEL 2) hade BÅDA fälten -
    // en post som saknar BÅDA är därför aldrig en riktig förening, oavsett
    // vilket namn den råkar ha. Generell, namn-agnostisk kontroll (ingen
    // specialregel för en specifik sträng) - hindrar denna artefaktklass
    // (upptäckt som "Bostadsrättsföreningar, Mölndal, Stensjön"/"...
    // Fässberg", BRF-055) från att någonsin skapa en ny kandidatrad igen.
    if (!validOrganisationNumber && !adressMatch) {
      quality.parseErrors += 1;
      errorSamples.add(
        'PARSE_ERROR',
        entry.detailUrl,
        `Sidan saknar både organisationsnummer och adress - troligen en katalog-/distriktssida, inte en enskild förenings detaljsida (rubrik: "${name}").`,
      );
      return null;
    }

    return {
      organisationNumber: validOrganisationNumber,
      name: name.replace(/^Brf\s+/i, 'Brf ').trim(),
      // svenskbrf.se är per definition en katalog över bostadsrättsföreningar
      // (dess egen produktkategori) - den anger ingen egen "juridisk
      // form"-kod som Bolagsverket/SCB gör, så fältet lämnas null istället
      // för att hitta på en text källan aldrig visade (§8).
      organisationForm: null,
      municipality: null, // sätts av anropande service (känt scope, inte källans eget fält)
      municipalityCode: null,
      county: null,
      address: adressMatch ? adressMatch[1].trim() : null,
      postalCode: postortMatch ? postortMatch[1].replace(/\s/g, '') : null,
      city: postortMatch ? postortMatch[2].trim() : null,
      registrationDate: registrationYearMatch
        ? new Date(`${registrationYearMatch[1]}-01-01T00:00:00.000Z`)
        : null,
      sourceStatus: null,
      sourceRecordIdentity: entry.detailUrl,
    };
  }

  /**
   * Robots.txt-kontroll (delad cache, se `getCachedRobotsRules`) + SafeFetch,
   * samma princip som external-sources.service.ts. Returnerar ett
   * diskriminerat resultat (inte kastar) vid robots-block/fel så en
   * enskild sida aldrig stoppar hela körningen (§14-analogt) - men
   * BRF-019J DEL 6 kräver att ANROPAREN kan kategorisera VARFÖR den
   * misslyckades (deterministiskt, från SafeFetchError.reason - aldrig
   * gissat).
   *
   * Buggfix (2026-08-20, Arvika-fyndet): ett enda TIMEOUT-försök omförsöks
   * nu upp till `MAX_FETCH_ATTEMPTS` gånger innan det räknas som ett
   * verkligt fel - se konstantkommentaren. Alla andra kategorier
   * (HTTP_404/REDIRECT_FAILURE/permanenta fel) omförsöks ALDRIG, eftersom
   * ett nytt försök per definition inte kan ändra utfallet.
   */
  private async fetchHtml(url: string): Promise<HtmlFetchResult> {
    let last: HtmlFetchResult | null = null;
    for (let attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt += 1) {
      const result = await this.fetchHtmlOnce(url);
      if (result.ok) return result;
      last = result;
      if (result.category !== 'TIMEOUT' || attempt === MAX_FETCH_ATTEMPTS) {
        break;
      }
      this.logger.warn(
        `Timeout mot ${url} (försök ${attempt}/${MAX_FETCH_ATTEMPTS}) - försöker igen om ${FETCH_RETRY_DELAY_MS}ms.`,
      );
      await sleep(FETCH_RETRY_DELAY_MS);
    }
    return last!;
  }

  private async fetchHtmlOnce(url: string): Promise<HtmlFetchResult> {
    try {
      const parsed = parseAllowedUrl(url);
      const robots = await this.getCachedRobotsRules(parsed.origin);
      if (!robots.isAllowed(parsed.pathname)) {
        const message = `robots.txt förbjuder hämtning av ${url}`;
        this.logger.warn(message);
        return { ok: false, category: 'OTHER_HTTP_ERROR', message };
      }
      const res = await this.safeHttp.fetch(url, {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      return { ok: true, html: res.body.toString('utf-8') };
    } catch (err) {
      const category = classifySafeFetchError(err);
      const message =
        err instanceof SafeFetchError
          ? `${err.reason}: ${err.message}`
          : (err as Error).message;
      this.logger.warn(`Kunde inte hämta ${url}: ${message}`);
      return { ok: false, category, message };
    }
  }
}

/**
 * BRF-019J DEL 6: deterministisk, uttömmande mappning från
 * SafeFetchError.reason (och HTTP-status för HTTP_ERROR, se
 * SafeFetchError.httpStatus) till providerns felkategorier. `default`-
 * grenen fångar reasons som inte har en egen dedikerad kategori
 * (FORBIDDEN_URL/DNS_RESOLUTION_FAILED/TOO_LARGE/WRONG_CONTENT_TYPE/
 * NETWORK_ERROR) - dessa ÄR verkliga, uppmätta fel, bara utan en egen
 * bucket i den efterfrågade minimilistan (§DEL 6).
 */
function classifySafeFetchError(err: unknown): PopulationErrorCategory {
  if (!(err instanceof SafeFetchError)) return 'OTHER_HTTP_ERROR';
  switch (err.reason) {
    case 'TIMEOUT':
      return 'TIMEOUT';
    case 'TOO_MANY_REDIRECTS':
      return 'REDIRECT_FAILURE';
    case 'HTTP_ERROR':
      return err.httpStatus === 404 ? 'HTTP_404' : 'OTHER_HTTP_ERROR';
    default:
      return 'OTHER_HTTP_ERROR';
  }
}
