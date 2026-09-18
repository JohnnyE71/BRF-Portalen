import { Injectable, Logger } from '@nestjs/common';
import {
  BrokerInventoryStatus,
  DiscoveryMethod,
  ExternalSourceKind,
  IdentityConfidence,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import {
  fetchRobotsRules,
  RobotsTxtRules,
} from '../document-discovery/providers/robots-txt';
import { BudgetState, canSpend, spend } from '../deep-check/request-budget';
import {
  classifyListingMunicipality,
  type MunicipalityScope,
} from '../document-discovery/broker-municipality-discovery-logic';
import {
  matchListingAgainstRegister,
  selectPrimaryMatch,
  streetNameOnly,
  type ListingBrfMatch,
  type RegisterBrf,
} from './bjurfors-brf-matching';
import { normalizeBrfName } from '../document-discovery/broker-municipality-discovery-logic';
import type {
  AnalyzedListing,
  BrokerDiscoveryEvent,
  BrokerRequestAccounting,
  MunicipalityDiscoveryOptions,
  MunicipalityDiscoveryResult,
} from './bjurfors-municipality-discovery.service';
import {
  BrokerMunicipalityInventoryService,
  type InventoryListing,
  type MunicipalityInventory,
} from './broker-municipality-inventory.service';
import { BrokerSourceSettingsService } from './broker-source-settings.service';
import { classifyBrokerDocument } from './broker-document-classification';
import { persistBrokerDocumentReferences } from './broker-document-candidate-persistence';
import {
  extractLundinListingLinks,
  LUNDIN_BROKER_KEY,
  LUNDIN_ORIGIN,
  LUNDIN_SITEMAP_URL,
  parseLundinSitemap,
  resolveLundinAreas,
} from './lundin-sitemap';
import { parseLundinListing } from './lundin-listing-parser';

const ROBOTS_CACHE_TTL_MS = 60 * 60 * 1000;
const MIN_REQUEST_SPACING_MS = 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const SITEMAP_MAX_BYTES = 512 * 1024;
const PAGE_MAX_BYTES = 1536 * 1024;
const DEFAULT_MAX_LISTING_FETCHES = 8;

/**
 * BRF-115: kommunbaserad Lundin-discovery med SAMMA kontrakt som Bjurfors
 * (`MunicipalityDiscoveryResult`), så att Deep Checks mäklarsteg kan köra
 * varje aktiverad mäklare i tur och ordning utan egen logik per mäklare.
 *
 * Skillnader mot Bjurfors som följer av källan själv (inte av val):
 *  - sitemapen listar bara OMRÅDESSIDOR; annonserna hämtas ur dem (1 anrop
 *    per områdessida, cachat via kommuninventariet precis som Bjurfors);
 *  - områdessidan bär inget föreningsnamn - identiteten avgörs på annons-
 *    sidan (`assoc`/"Allmänt om föreningen"/dokumenttitel). Saknar mål-
 *    föreningen registrerad gatuadress prioriteras därför annonser i
 *    inventariets ordning inom `maxListingFetches`, i stället för att
 *    ingen annons alls kan väljas;
 *  - ingen telekomextraktion (utanför BRF-115:s scope) - `telecomFields` är
 *    alltid tom och `safeTelecom` false.
 *
 * Robots (lundin.se): `/file/` och `/fil/pdf/` är förbjudna - dokumentfiler
 * hämtas aldrig; referensen persisteras som BLOCKED_BY_ROBOTS (BRF-113 §2).
 */
@Injectable()
export class LundinMunicipalityDiscoveryService {
  private readonly logger = new Logger(LundinMunicipalityDiscoveryService.name);
  private robotsCache: { rules: RobotsTxtRules; fetchedAt: number } | null =
    null;
  private lastRequestAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly safeHttp: SafeHttpClient,
    private readonly inventoryService: BrokerMunicipalityInventoryService,
    private readonly settings: BrokerSourceSettingsService,
  ) {}

  private async getRobots(): Promise<RobotsTxtRules> {
    if (
      this.robotsCache &&
      Date.now() - this.robotsCache.fetchedAt < ROBOTS_CACHE_TTL_MS
    ) {
      return this.robotsCache.rules;
    }
    const rules = await fetchRobotsRules(this.safeHttp, new URL(LUNDIN_ORIGIN));
    this.robotsCache = { rules, fetchedAt: Date.now() };
    return rules;
  }

  private async waitForSlot(): Promise<void> {
    const now = Date.now();
    const earliest = Math.max(now, this.lastRequestAt + MIN_REQUEST_SPACING_MS);
    this.lastRequestAt = earliest;
    const delay = earliest - now;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }

  private async fetchAllowedText(
    url: string,
    maxBytes: number,
  ): Promise<{ body: string | null; blocked: boolean }> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { body: null, blocked: false };
    }
    const robots = await this.getRobots();
    if (!robots.isAllowed(parsed.pathname))
      return { body: null, blocked: true };
    await this.waitForSlot();
    const response = await this.safeHttp.fetch(url, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes,
      allowedContentTypePrefixes: ['text/html', 'application/xml', 'text/xml'],
    });
    return { body: response.body.toString('utf8'), blocked: false };
  }

  private async buildInventory(
    options: MunicipalityDiscoveryOptions,
    accounting: BrokerRequestAccounting,
  ): Promise<MunicipalityInventory> {
    const checkedUrls: string[] = [];
    const retrievedAt = new Date();
    const failed = (errorMessage: string): MunicipalityInventory => ({
      broker: LUNDIN_BROKER_KEY,
      municipalityCode: options.municipalityCode,
      municipalityName: options.municipalityName,
      status: BrokerInventoryStatus.FAILED,
      checkedUrls,
      listings: [],
      requestsUsed: accounting.municipalityDiscovery,
      retrievedAt,
      errorMessage,
    });

    let sitemapXml: string;
    try {
      checkedUrls.push(LUNDIN_SITEMAP_URL);
      accounting.municipalityDiscovery += 1;
      const sitemap = await this.fetchAllowedText(
        LUNDIN_SITEMAP_URL,
        SITEMAP_MAX_BYTES,
      );
      if (sitemap.blocked || !sitemap.body) {
        return failed(
          sitemap.blocked
            ? 'robots.txt tillåter inte hämtning av sitemap.xml.'
            : 'Sitemapen kunde inte läsas.',
        );
      }
      sitemapXml = sitemap.body;
    } catch (error) {
      return failed(
        error instanceof Error ? error.message : 'Okänt fel vid sitemap.',
      );
    }

    const resolution = resolveLundinAreas(
      parseLundinSitemap(sitemapXml),
      options.municipalityName,
    );
    if (resolution.status === 'UNAVAILABLE') return failed(resolution.reason);

    const listings = new Map<string, InventoryListing>();
    let partial = false;
    for (const areaUrl of resolution.areaUrls) {
      try {
        checkedUrls.push(areaUrl);
        accounting.municipalityDiscovery += 1;
        const page = await this.fetchAllowedText(areaUrl, PAGE_MAX_BYTES);
        if (!page.body) {
          partial = true;
          continue;
        }
        const areaSlug = areaUrl.split('/').pop() ?? null;
        for (const link of extractLundinListingLinks(
          page.body,
          LUNDIN_ORIGIN,
        )) {
          if (listings.has(link.url)) continue;
          listings.set(link.url, {
            url: link.url,
            areaSlug,
            addressSlug: link.addressSlug,
            lastModified: null,
            onIndexPage: true,
          });
        }
      } catch (error) {
        partial = true;
        this.logger.warn(
          `Områdessidan kunde inte läsas (${areaUrl}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return {
      broker: LUNDIN_BROKER_KEY,
      municipalityCode: options.municipalityCode,
      municipalityName: options.municipalityName,
      status: partial
        ? BrokerInventoryStatus.PARTIAL
        : BrokerInventoryStatus.SUCCESS,
      checkedUrls,
      listings: [...listings.values()],
      requestsUsed: accounting.municipalityDiscovery,
      retrievedAt,
      errorMessage: partial ? 'Minst en områdessida kunde inte läsas.' : null,
    };
  }

  /**
   * Adressmatchade annonser först (samma regel som Bjurfors). Saknar mål-
   * föreningen registrerad gata (t.ex. c/o förvaltare) tas inventariets
   * annonser i ordning - identiteten avgörs ändå först på annonssidan, och
   * `maxListingFetches` + budgeten sätter taket.
   */
  private selectRelevantListings(
    listings: readonly InventoryListing[],
    register: readonly RegisterBrf[],
    targetScoped: boolean,
  ): InventoryListing[] {
    const registerStreets = new Set(
      register
        .map((brf) => streetNameOnly(brf.correspondenceStreet))
        .filter((street): street is string => !!street),
    );
    const registerIds = new Set(register.map((b) => b.id));
    const registerNames = new Set(
      register.map((b) => normalizeBrfName(b.name)),
    );
    const identityMatched = listings.filter(
      (l) =>
        (l.matchedBrfId && registerIds.has(l.matchedBrfId)) ||
        (l.statedBrfName &&
          registerNames.has(normalizeBrfName(l.statedBrfName))),
    );
    const addressMatched = listings.filter((listing) => {
      if (!listing.addressSlug) return false;
      const street = streetNameOnly(listing.addressSlug);
      return street !== null && registerStreets.has(street);
    });
    if (!targetScoped) return [...listings];
    // Målskopad körning: först annonser som en tidigare analys redan knutit
    // till föreningen (0 extra anrop), sedan adressmatchade, sedan övriga
    // (identiteten avgörs på annonssidan) - dedup, ordning bevaras.
    const ordered = [...identityMatched, ...addressMatched, ...listings];
    const seen = new Set<string>();
    return ordered.filter((l) =>
      seen.has(l.url) ? false : (seen.add(l.url), true),
    );
  }

  /** Bästa matchning över ALLA namnvarianter annonsen anger (HIGH > MEDIUM > övriga). */
  private matchWithNameVariants(
    listing: InventoryListing,
    parsed: ReturnType<typeof parseLundinListing>,
    municipalityScope: MunicipalityScope,
    register: readonly RegisterBrf[],
  ): { matches: ListingBrfMatch[]; primaryMatch: ListingBrfMatch | null } {
    const rank: Record<string, number> = {
      HIGH: 3,
      MEDIUM: 2,
      LOW: 1,
      CONFLICT: 0,
      NO_MATCH: -1,
    };
    const variants = parsed.statedBrfNames.length
      ? parsed.statedBrfNames
      : [null];
    let best: {
      matches: ListingBrfMatch[];
      primaryMatch: ListingBrfMatch | null;
    } = { matches: [], primaryMatch: null };
    for (const name of variants) {
      const matches = matchListingAgainstRegister(
        {
          addressSlug: listing.addressSlug,
          streetAddress: parsed.streetAddress,
          statedBrfName: name,
          statedOrganisationNumber: parsed.statedOrganisationNumber,
          municipalityScope,
        },
        register,
      );
      const primaryMatch = selectPrimaryMatch(matches);
      const score = primaryMatch ? (rank[primaryMatch.level] ?? -1) : -1;
      const bestScore = best.primaryMatch
        ? (rank[best.primaryMatch.level] ?? -1)
        : -1;
      if (score > bestScore) best = { matches, primaryMatch };
      if (score >= 3) break;
    }
    return best;
  }

  private async loadRegister(
    municipalityName: string,
    targetBrfId?: string,
  ): Promise<RegisterBrf[]> {
    return this.prisma.brf.findMany({
      where: targetBrfId
        ? { id: targetBrfId }
        : { municipality: municipalityName },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        correspondenceStreet: true,
        correspondencePostalCode: true,
        correspondencePostalCity: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  private partialResult(
    options: MunicipalityDiscoveryOptions,
    cached: MunicipalityInventory | null,
    accounting: BrokerRequestAccounting,
    budget: BudgetState | null,
    warnings: string[],
    reason: string,
    registerBrfCount: number,
  ): MunicipalityDiscoveryResult {
    return {
      broker: LUNDIN_BROKER_KEY,
      municipalityCode: options.municipalityCode,
      municipalityName: options.municipalityName,
      status: BrokerInventoryStatus.PARTIAL,
      inventoryReused: false,
      inventoryRetrievedAt: cached?.retrievedAt ?? new Date(),
      inventoryListingCount: cached?.listings.length ?? 0,
      checkedUrls: cached?.checkedUrls ?? [],
      registerBrfCount,
      relevantListingCount: 0,
      analyzed: [],
      requests: accounting,
      budget,
      candidatesWritten: 0,
      warnings,
      reason,
    };
  }

  async discover(
    options: MunicipalityDiscoveryOptions,
  ): Promise<MunicipalityDiscoveryResult> {
    const emit = (event: BrokerDiscoveryEvent) => options.onEvent?.(event);
    const accounting: BrokerRequestAccounting = {
      municipalityDiscovery: 0,
      listingFetch: 0,
      documentValidation: 0,
    };
    let budget = options.budget ?? null;
    const warnings: string[] = [];

    const config = await this.settings.get(LUNDIN_BROKER_KEY);
    if (!config.enabled || !config.municipalityDiscoveryEnabled) {
      const reason = !config.enabled
        ? 'Lundin är avstängd i Inställningar.'
        : 'Kommun-discovery är avstängd för Lundin i Inställningar.';
      emit({
        type: 'SOURCE_UNAVAILABLE',
        message: reason,
        metadata: { broker: LUNDIN_BROKER_KEY, disabledBySettings: true },
      });
      return this.partialResult(
        options,
        null,
        accounting,
        budget,
        [reason],
        reason,
        0,
      );
    }

    emit({
      type: 'DISCOVERY_STARTED',
      message: `Kontrollerar Lundin i ${options.municipalityName} kommun`,
      metadata: {
        broker: LUNDIN_BROKER_KEY,
        municipality: options.municipalityName,
      },
    });

    const register = await this.loadRegister(
      options.municipalityName,
      options.targetBrfId,
    );

    const { freshness, cached } = await this.inventoryService.resolveFreshness(
      options.municipalityCode,
      options.forceRefresh === true,
      new Date(),
      LUNDIN_BROKER_KEY,
    );

    let inventory: MunicipalityInventory;
    let inventoryReused = false;
    if (freshness === 'FRESH' && cached) {
      inventory = cached;
      inventoryReused = true;
      emit({
        type: 'MUNICIPALITY_INVENTORY_REUSED',
        message: `Återanvänder Lundins kommunindex från ${cached.retrievedAt.toLocaleTimeString('sv-SE', { hour12: false })}`,
        metadata: {
          listings: cached.listings.length,
          retrievedAt: cached.retrievedAt.toISOString(),
        },
      });
    } else {
      const decision = budget ? canSpend(budget, 'BROKER') : 'ALLOWED';
      if (decision !== 'ALLOWED') {
        emit({
          type: 'BUDGET_EXHAUSTED',
          message: 'Anropsbudgeten för mäklarkällor är förbrukad.',
          metadata: { decision },
        });
        return this.partialResult(
          options,
          cached,
          accounting,
          budget,
          [
            `Anropsbudget slut (${decision}) - Lundins kommunindex hämtades inte.`,
          ],
          'Budgeten tillät inte en ny kommunindexering.',
          register.length,
        );
      }
      inventory = await this.buildInventory(options, accounting);
      if (budget) {
        for (let i = 0; i < accounting.municipalityDiscovery; i += 1) {
          budget = spend(budget, 'BROKER');
        }
      }
      await this.inventoryService.save(inventory);
      if (inventory.status === BrokerInventoryStatus.FAILED) {
        emit({
          type: 'SOURCE_UNAVAILABLE',
          message: inventory.errorMessage ?? 'Lundin kunde inte läsas.',
          metadata: { municipality: options.municipalityName },
        });
        return {
          broker: LUNDIN_BROKER_KEY,
          municipalityCode: options.municipalityCode,
          municipalityName: options.municipalityName,
          status: BrokerInventoryStatus.FAILED,
          inventoryReused: false,
          inventoryRetrievedAt: inventory.retrievedAt,
          inventoryListingCount: 0,
          checkedUrls: inventory.checkedUrls,
          registerBrfCount: register.length,
          relevantListingCount: 0,
          analyzed: [],
          requests: accounting,
          budget,
          candidatesWritten: 0,
          warnings,
          reason: inventory.errorMessage,
        };
      }
      emit({
        type: 'MUNICIPALITY_INVENTORY_REFRESHED',
        message: `${inventory.listings.length} annonser hittades hos Lundin`,
        metadata: {
          listings: inventory.listings.length,
          checkedUrls: inventory.checkedUrls.length,
        },
      });
    }

    const relevant = this.selectRelevantListings(
      inventory.listings,
      register,
      options.targetBrfId !== undefined,
    );
    emit({
      type: 'LISTING_MATCH_CANDIDATE',
      message: `${relevant.length} annonser att analysera (av ${inventory.listings.length})`,
      metadata: { relevant: relevant.length, total: inventory.listings.length },
    });

    const knownLocalities = [
      ...new Set(
        register
          .map((brf) => brf.correspondencePostalCity)
          .filter((city): city is string => !!city),
      ),
    ];
    const maxFetches = options.maxListingFetches ?? DEFAULT_MAX_LISTING_FETCHES;
    const robots = await this.getRobots();
    const analyzed: AnalyzedListing[] = [];
    let candidatesWritten = 0;
    let inventoryDirty = false;

    for (const listing of relevant.slice(0, maxFetches)) {
      if (budget) {
        const decision = canSpend(budget, 'BROKER');
        if (decision !== 'ALLOWED') {
          warnings.push(
            'Anropsbudgeten tog slut innan alla relevanta Lundin-annonser hunnit analyseras.',
          );
          emit({
            type: 'BUDGET_EXHAUSTED',
            message: 'Anropsbudgeten för mäklarkällor är förbrukad.',
            metadata: { decision, analyzed: analyzed.length },
          });
          break;
        }
      }
      let parsed: ReturnType<typeof parseLundinListing>;
      try {
        accounting.listingFetch += 1;
        if (budget) budget = spend(budget, 'BROKER');
        const page = await this.fetchAllowedText(listing.url, PAGE_MAX_BYTES);
        if (page.blocked || !page.body) {
          warnings.push(
            `Annonsen kunde inte läsas (${page.blocked ? 'robots' : 'tomt svar'}): ${listing.url}`,
          );
          continue;
        }
        parsed = parseLundinListing(page.body, listing.url);
      } catch (error) {
        warnings.push(
          `Annonsen kunde inte hämtas (${
            error instanceof Error ? error.message : String(error)
          }): ${listing.url}`,
        );
        continue;
      }

      const retrievedAt = new Date();
      const municipalityScope: MunicipalityScope = classifyListingMunicipality({
        statedMunicipality: null,
        targetMunicipality: options.municipalityName,
        knownLocalitiesInMunicipality: [
          options.municipalityName,
          ...knownLocalities,
        ],
        locality: parsed.locality,
      });
      const { matches, primaryMatch } = this.matchWithNameVariants(
        listing,
        parsed,
        municipalityScope,
        register,
      );
      // Berika inventariet (cache) med det observerade föreningsnamnet, så att
      // nästa målskopade körning kan välja rätt annons utan att gissa.
      const inv = inventory.listings.find((l) => l.url === listing.url);
      if (inv) {
        inv.statedBrfName = parsed.statedBrfName;
        inv.matchedBrfId =
          primaryMatch && primaryMatch.level !== 'CONFLICT'
            ? primaryMatch.brf.id
            : (inv.matchedBrfId ?? null);
        inventoryDirty = true;
      }
      const documents = config.documentDiscoveryEnabled
        ? parsed.documents.map((doc) =>
            classifyBrokerDocument(doc, robots, retrievedAt),
          )
        : [];

      const result: AnalyzedListing = {
        url: parsed.url,
        status: parsed.status,
        rawAvailability: parsed.rawAvailability,
        streetAddress: parsed.streetAddress,
        postalCode: null,
        locality: parsed.locality,
        listingDate: null,
        statedBrfName: parsed.statedBrfName,
        municipalityScope,
        matches,
        primaryMatch,
        sourceConsistency: 'SOURCE_PARTIAL',
        telecomFields: [],
        suppliers: [],
        technology: 'UNKNOWN',
        feeStatus: 'UNKNOWN',
        rejectedNonTelecomAmounts: [],
        safeTelecom: false,
        documents,
        retrievedAt,
      };
      analyzed.push(result);

      emit({
        type: 'LISTING_FOUND',
        message: `Annons analyserad: ${result.streetAddress ?? listing.url}`,
        metadata: {
          url: result.url,
          status: result.status,
          statedBrfName: result.statedBrfName,
          documents: result.documents.length,
          broker: LUNDIN_BROKER_KEY,
        },
      });

      if (primaryMatch) {
        if (primaryMatch.level === 'CONFLICT') {
          emit({
            type: 'IDENTITY_CONFLICT',
            message: `Annons avvisad - adressen matchar inte ${primaryMatch.brf.name}`,
            metadata: {
              url: result.url,
              brfId: primaryMatch.brf.id,
              reasons: primaryMatch.reasons,
            },
          });
        } else {
          emit({
            type: 'IDENTITY_VERIFIED',
            message: `Identitet ${primaryMatch.level}: ${primaryMatch.brf.name}`,
            metadata: {
              url: result.url,
              brfId: primaryMatch.brf.id,
              level: primaryMatch.level,
              method: primaryMatch.method,
            },
          });
          await this.writeSourceCandidate(
            result,
            primaryMatch.brf.id,
            primaryMatch,
          );
          candidatesWritten += 1;
        }
      }

      const persisted = await persistBrokerDocumentReferences(
        this.prisma,
        LUNDIN_BROKER_KEY,
        result,
        options.targetBrfId,
        warnings,
        retrievedAt,
      );
      // BRF-115A: dokument på en annons som INTE matchats mot en förening är
      // discovery-kontext - aldrig ett fynd. Räknas i LISTING_FOUND-metadata.
      const matchedForDocuments =
        !!result.primaryMatch && result.primaryMatch.level !== 'CONFLICT';
      for (const doc of matchedForDocuments ? result.documents : []) {
        emit({
          type: 'DOCUMENT_FOUND',
          message: `${doc.label} (${doc.access})`,
          metadata: {
            url: doc.url,
            documentType: doc.documentType,
            fiscalYear: doc.fiscalYear,
            access: doc.access,
            reason: doc.reason,
            broker: LUNDIN_BROKER_KEY,
            brokerName: config.name,
            brfId:
              primaryMatch && primaryMatch.level !== 'CONFLICT'
                ? primaryMatch.brf.id
                : null,
            sourcePageUrl: result.url,
            persisted: persisted.written > 0,
          },
        });
      }
    }

    if (inventoryDirty) {
      try {
        await this.inventoryService.save(inventory);
      } catch (error) {
        warnings.push(
          `Kommunindexet kunde inte berikas: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return {
      broker: LUNDIN_BROKER_KEY,
      municipalityCode: options.municipalityCode,
      municipalityName: options.municipalityName,
      status: inventory.status,
      inventoryReused,
      inventoryRetrievedAt: inventory.retrievedAt,
      inventoryListingCount: inventory.listings.length,
      checkedUrls: inventory.checkedUrls,
      registerBrfCount: register.length,
      relevantListingCount: relevant.length,
      analyzed,
      requests: accounting,
      budget,
      candidatesWritten,
      warnings,
      reason: null,
    };
  }

  /** Samma ExternalSourceCandidate(BROKER_SITE)-skrivning som Bjurfors gör för en identifierad annons. */
  private async writeSourceCandidate(
    listing: AnalyzedListing,
    brfId: string,
    match: NonNullable<AnalyzedListing['primaryMatch']>,
  ): Promise<void> {
    const identityConfidence =
      match.level === 'HIGH'
        ? IdentityConfidence.HIGH
        : match.level === 'MEDIUM'
          ? IdentityConfidence.MEDIUM
          : IdentityConfidence.LOW;
    const notes = [
      `BRF-115 kommunbaserad Lundin-discovery (${match.level}/${match.method}).`,
      ...match.reasons,
      listing.statedBrfName
        ? `Annonsen anger föreningen "${listing.statedBrfName}".`
        : 'Annonsen anger inget föreningsnamn.',
    ].join(' ');
    let domain = 'www.lundin.se';
    try {
      domain = new URL(listing.url).hostname;
    } catch {
      /* behåll default */
    }
    await this.prisma.externalSourceCandidate.upsert({
      where: { brfId_url: { brfId, url: listing.url } },
      create: {
        brfId,
        url: listing.url,
        domain,
        kind: ExternalSourceKind.BROKER_SITE,
        title: listing.streetAddress,
        discoveryMethod: DiscoveryMethod.SEARCH,
        identityConfidence,
        notes,
      },
      update: {
        title: listing.streetAddress,
        identityConfidence,
        notes,
      },
    });
  }
}
