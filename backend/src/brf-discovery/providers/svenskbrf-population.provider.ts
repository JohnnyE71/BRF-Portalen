import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import {
  SafeHttpClient,
  SafeFetchError,
} from '../../document-discovery/safe-fetch/safe-http-client';
import { fetchRobotsRules } from '../../document-discovery/providers/robots-txt';
import { parseAllowedUrl } from '../../document-discovery/safe-fetch/url-guard';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import { runWithConcurrency } from '../../bulk-discovery/concurrency-pool';
import {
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
function dedupeByOrgNumber(
  records: PopulationRecordInput[],
): PopulationRecordInput[] {
  const seen = new Set<string>();
  const result: PopulationRecordInput[] = [];
  for (const record of records) {
    if (!record.organisationNumber) {
      result.push(record);
      continue;
    }
    if (seen.has(record.organisationNumber)) continue;
    seen.add(record.organisationNumber);
    result.push(record);
  }
  return result;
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

  constructor(private readonly safeHttp: SafeHttpClient) {}

  async fetchMunicipality(
    municipality: string,
  ): Promise<PopulationFetchResult> {
    const slug = slugifyMunicipality(municipality);
    const entries = await this.fetchCatalogEntries(slug);

    const records: PopulationRecordInput[] = [];
    let lastRequestAt = 0;

    await runWithConcurrency(
      entries,
      DETAIL_PAGE_CONCURRENCY,
      async (entry) => {
        // Enkel global spacing (inte per-host, eftersom ALLA anrop redan
        // delar samma host här) - undviker att concurrency-poolens N
        // arbetare startar sina första anrop exakt samtidigt.
        const wait = lastRequestAt + MIN_REQUEST_SPACING_MS - Date.now();
        if (wait > 0) await sleep(wait);
        lastRequestAt = Date.now();

        try {
          const record = await this.fetchDetail(entry);
          if (record) records.push(record);
        } catch (err) {
          this.logger.warn(
            `Kunde inte hämta detaljsida för "${entry.name}" (${entry.detailUrl}): ${(err as Error).message}`,
          );
        }
      },
    );

    return { records: dedupeByOrgNumber(records), datasetVersion: null };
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
  ): Promise<CatalogEntry[]> {
    const entries: CatalogEntry[] = [];
    const seenHrefs = new Set<string>();

    for (let page = 1; page <= MAX_CATALOG_PAGES; page += 1) {
      const pageUrl = `${BASE_URL}/forening/${municipalitySlug}/${page}`;
      const html = await this.fetchHtml(pageUrl);
      if (html === null) break;
      const $ = cheerio.load(html);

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
      if (realEntries.length === 0) break;

      for (const candidate of realEntries) {
        if (seenHrefs.has(candidate.href)) continue;
        seenHrefs.add(candidate.href);
        entries.push({
          name: candidate.name,
          detailUrl: candidate.href.endsWith('/')
            ? candidate.href
            : `${candidate.href}/`,
        });
      }
    }

    return entries;
  }

  private async fetchDetail(
    entry: CatalogEntry,
  ): Promise<PopulationRecordInput | null> {
    const html = await this.fetchHtml(entry.detailUrl);
    if (html === null) return null;
    const $ = cheerio.load(html);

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

    return {
      organisationNumber:
        organisationNumber && organisationNumber.length === 10
          ? organisationNumber
          : null,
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

  /** Robots.txt-kontroll + SafeFetch, samma princip som external-sources.service.ts. Returnerar null (inte kastar) vid robots-block/fel så en enskild sida aldrig stoppar hela körningen (§14-analogt). */
  private async fetchHtml(url: string): Promise<string | null> {
    try {
      const parsed = parseAllowedUrl(url);
      const robots = await fetchRobotsRules(
        this.safeHttp,
        new URL(parsed.origin),
      );
      if (!robots.isAllowed(parsed.pathname)) {
        this.logger.warn(`robots.txt förbjuder hämtning av ${url}`);
        return null;
      }
      const res = await this.safeHttp.fetch(url, {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      return res.body.toString('utf-8');
    } catch (err) {
      const message =
        err instanceof SafeFetchError
          ? `${err.reason}: ${err.message}`
          : (err as Error).message;
      this.logger.warn(`Kunde inte hämta ${url}: ${message}`);
      return null;
    }
  }
}
