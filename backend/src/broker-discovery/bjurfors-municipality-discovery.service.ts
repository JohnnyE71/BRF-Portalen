/**
 * BRF-102 DEL 3/5/6/7/15/21-24/37/38 — produktionskomponenten för
 * kommunbaserad Bjurfors-discovery.
 *
 * KOMMUN FÖRST (DEL 5). Vi frågar aldrig "vad finns om den här föreningen?"
 * utan "vad finns i den här kommunen?" - och matchar sedan kommunens index
 * mot registret. BRF-099B mätte den skillnaden till 5,4 gånger färre
 * discovery-frågor, och ett kommunindex kan dessutom återanvändas av flera
 * Deep Checks (DEL 33) medan en per-förening-sökning aldrig kan det.
 *
 * Tjänsten äger ORKESTRERINGEN. All klassificering ligger i redan befintliga,
 * testade moduler (BRF-098/099A/099B) och all parsning i de rena filerna
 * bredvid - inget beslutsregelverk duplicerats hit.
 *
 * SKRIVNINGAR: kommunindex (discovery-cache) och ExternalSourceCandidate med
 * kind=BROKER_SITE (discovery-kandidat). Aldrig produktdata.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  BrokerInventoryStatus,
  DiscoveryMethod,
  ExternalSourceKind,
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  classifyBrokerDocument,
  type BrokerDocumentFinding,
} from './broker-document-classification';
import { persistBrokerDocumentReferences as persistBrokerDocumentReferencesShared } from './broker-document-candidate-persistence';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import {
  RobotsTxtRules,
  fetchRobotsRules,
} from '../document-discovery/providers/robots-txt';
import { BudgetState, canSpend, spend } from '../deep-check/request-budget';
import {
  MunicipalityScope,
  SourceConsistency,
  classifyListingMunicipality,
  classifySourceConsistency,
  isSafeTelecom,
} from '../document-discovery/broker-municipality-discovery-logic';
import {
  TelecomTechnology,
  classifyCollectiveStatus,
} from '../document-discovery/broker-source-audit-logic';
import {
  SupplierObservation,
  TelecomFeeStatus,
  classifyTelecomFeeStatus,
  separateSuppliers,
} from '../document-discovery/broker-telecom-audit-logic';
import {} from '../documents/annual-report-import-policy';
import {
  BJURFORS_BROKER_KEY,
  BJURFORS_MIN_REQUEST_SPACING_MS,
  BJURFORS_REQUEST_TIMEOUT_MS,
  DEFAULT_MAX_LISTING_FETCHES,
  PAGE_MAX_BYTES,
  ROBOTS_CACHE_TTL_MS,
  SITEMAP_MAX_BYTES,
} from './broker-discovery.config';
import {
  extractListingLinksFromIndexHtml,
  parseBjurforsSitemap,
  resolveMunicipality,
  BJURFORS_ORIGIN,
  BJURFORS_SITEMAP_URL,
} from './bjurfors-sitemap';
import {
  ParsedBjurforsListing,
  parseBjurforsListing,
} from './bjurfors-listing-parser';
import {
  ListingBrfMatch,
  RegisterBrf,
  matchListingAgainstRegister,
  selectPrimaryMatch,
  streetNameOnly,
} from './bjurfors-brf-matching';
import {
  classifyFeeSemantics,
  extractSpeed,
  extractSupplierObservations,
  extractTechnologyEvidence,
  extractTelecomSurcharges,
} from './bjurfors-telecom-extraction';
import {
  BrokerMunicipalityInventoryService,
  InventoryListing,
  MunicipalityInventory,
} from './broker-municipality-inventory.service';
import {
  BrokerSourceSettingsService,
  ResolvedBrokerSource,
} from './broker-source-settings.service';

/** DEL 38: anrop räknas per SYFTE, inte som en enda klump. */
export interface BrokerRequestAccounting {
  municipalityDiscovery: number;
  listingFetch: number;
  documentValidation: number;
}

export type BrokerDiscoveryEventType =
  | 'DISCOVERY_STARTED'
  | 'MUNICIPALITY_INVENTORY_REUSED'
  | 'MUNICIPALITY_INVENTORY_REFRESHED'
  | 'LISTING_MATCH_CANDIDATE'
  | 'IDENTITY_VERIFIED'
  | 'IDENTITY_CONFLICT'
  | 'LISTING_FOUND'
  | 'DOCUMENT_FOUND'
  | 'FIELD_FOUND'
  | 'SOURCE_UNAVAILABLE'
  | 'BUDGET_EXHAUSTED';

export interface BrokerDiscoveryEvent {
  type: BrokerDiscoveryEventType;
  message: string;
  metadata: Record<string, unknown>;
}

export type {
  DocumentAccessStatus,
  BrokerDocumentFinding,
} from './broker-document-classification';

export interface TelecomFieldFinding {
  field: string;
  value: string;
  evidenceText: string;
  sourceUrl: string;
  retrievedAt: Date;
  /** Observationens verkliga tidpunkt (DEL 24) - annonsdatum, inte hämtningstid. */
  observedAt: Date | null;
}

export interface AnalyzedListing {
  url: string;
  status: ParsedBjurforsListing['status'];
  rawAvailability: string | null;
  streetAddress: string | null;
  postalCode: string | null;
  locality: string | null;
  listingDate: Date | null;
  statedBrfName: string | null;
  municipalityScope: MunicipalityScope;
  matches: ListingBrfMatch[];
  primaryMatch: ListingBrfMatch | null;
  sourceConsistency: SourceConsistency;
  telecomFields: TelecomFieldFinding[];
  suppliers: SupplierObservation[];
  technology: TelecomTechnology;
  feeStatus: TelecomFeeStatus;
  /** DEL 19: belopp som identifierats som NÅGOT ANNAT än telekom. */
  rejectedNonTelecomAmounts: string[];
  safeTelecom: boolean;
  documents: BrokerDocumentFinding[];
  retrievedAt: Date;
}

export interface MunicipalityDiscoveryOptions {
  municipalityCode: string;
  municipalityName: string;
  /** Deep Check: begränsa analysen till EN förening. */
  targetBrfId?: string;
  forceRefresh?: boolean;
  /** Deep Checks delade budget. Utelämnad = fristående kommunkörning. */
  budget?: BudgetState;
  maxListingFetches?: number;
  onEvent?: (event: BrokerDiscoveryEvent) => void;
}

export interface MunicipalityDiscoveryResult {
  broker: string;
  municipalityCode: string;
  municipalityName: string;
  status: BrokerInventoryStatus;
  inventoryReused: boolean;
  inventoryRetrievedAt: Date;
  inventoryListingCount: number;
  checkedUrls: string[];
  registerBrfCount: number;
  /** Annonser vars adress/namn gör dem värda att hämta (DEL 15). */
  relevantListingCount: number;
  analyzed: AnalyzedListing[];
  requests: BrokerRequestAccounting;
  budget: BudgetState | null;
  candidatesWritten: number;
  warnings: string[];
  reason: string | null;
}

@Injectable()
export class BjurforsMunicipalityDiscoveryService {
  private readonly logger = new Logger(
    BjurforsMunicipalityDiscoveryService.name,
  );
  private robotsCache: { rules: RobotsTxtRules; fetchedAt: number } | null =
    null;
  private lastRequestAt = 0;

  /**
   * BRF-113: skriver annonsens dokumentlänkar som DocumentCandidate med
   * discoveryMethod BROKER. Annonssidan blir sourcePageUrl (discovery-
   * proveniens), dokumentet url (dokumentkälla). Hämtningsstatus speglar
   * annonsens robots-bedömning - BLOCKED är fortfarande en FUNNEN referens.
   * Idempotent på (brfId, url); en ny observation uppdaterar lastSeenAt,
   * aldrig status/granskning.
   */
  private async persistBrokerDocumentReferences(
    listing: AnalyzedListing,
    targetBrfId: string | undefined,
    warnings: string[],
  ): Promise<number> {
    // BRF-115: mäklaroberoende persistens (delad med Lundin).
    const r = await persistBrokerDocumentReferencesShared(
      this.prisma,
      BJURFORS_BROKER_KEY,
      listing,
      targetBrfId,
      warnings,
    );
    return r.written;
  }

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
    const rules = await fetchRobotsRules(
      this.safeHttp,
      new URL(BJURFORS_ORIGIN),
    );
    this.robotsCache = { rules, fetchedAt: Date.now() };
    return rules;
  }

  /** Bokar nästa lediga tidslucka så att parallella anrop inte kolliderar. */
  private async waitForSlot(): Promise<void> {
    const now = Date.now();
    const earliest = Math.max(
      now,
      this.lastRequestAt + BJURFORS_MIN_REQUEST_SPACING_MS,
    );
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
    if (!robots.isAllowed(parsed.pathname)) {
      return { body: null, blocked: true };
    }
    await this.waitForSlot();
    const response = await this.safeHttp.fetch(url, {
      timeoutMs: BJURFORS_REQUEST_TIMEOUT_MS,
      maxBytes,
      allowedContentTypePrefixes: ['text/html', 'application/xml', 'text/xml'],
    });
    return { body: response.body.toString('utf8'), blocked: false };
  }

  // -------------------------------------------------------------------------
  // DEL 6 — kommunindex ur Bjurfors EGEN sitemap. Ingen gissad slug.
  // -------------------------------------------------------------------------

  private async buildInventory(
    options: MunicipalityDiscoveryOptions,
    accounting: BrokerRequestAccounting,
  ): Promise<MunicipalityInventory> {
    const checkedUrls: string[] = [];
    const retrievedAt = new Date();

    let sitemapXml: string;
    try {
      checkedUrls.push(BJURFORS_SITEMAP_URL);
      accounting.municipalityDiscovery += 1;
      const sitemap = await this.fetchAllowedText(
        BJURFORS_SITEMAP_URL,
        SITEMAP_MAX_BYTES,
      );
      if (sitemap.blocked || !sitemap.body) {
        return {
          broker: BJURFORS_BROKER_KEY,
          municipalityCode: options.municipalityCode,
          municipalityName: options.municipalityName,
          status: BrokerInventoryStatus.FAILED,
          checkedUrls,
          listings: [],
          requestsUsed: accounting.municipalityDiscovery,
          retrievedAt,
          errorMessage: sitemap.blocked
            ? 'robots.txt tillåter inte hämtning av sitemap.xml.'
            : 'Sitemapen kunde inte läsas.',
        };
      }
      sitemapXml = sitemap.body;
    } catch (error) {
      return {
        broker: BJURFORS_BROKER_KEY,
        municipalityCode: options.municipalityCode,
        municipalityName: options.municipalityName,
        status: BrokerInventoryStatus.FAILED,
        checkedUrls,
        listings: [],
        requestsUsed: accounting.municipalityDiscovery,
        retrievedAt,
        errorMessage:
          error instanceof Error ? error.message : 'Okänt fel vid sitemap.',
      };
    }

    const entries = parseBjurforsSitemap(sitemapXml);
    const resolution = resolveMunicipality(entries, options.municipalityName);
    if (resolution.status === 'UNAVAILABLE') {
      return {
        broker: BJURFORS_BROKER_KEY,
        municipalityCode: options.municipalityCode,
        municipalityName: options.municipalityName,
        status: BrokerInventoryStatus.FAILED,
        checkedUrls,
        listings: [],
        requestsUsed: accounting.municipalityDiscovery,
        retrievedAt,
        errorMessage: resolution.reason,
      };
    }

    // Kommunindexsidan visar vad som marknadsförs JUST NU. Den är ett
    // komplement till sitemapen (som även innehåller äldre objekt), inte en
    // ersättning - och den kostar bara ett anrop.
    let indexListingUrls: string[] = [];
    let partial = false;
    try {
      checkedUrls.push(resolution.indexUrl);
      accounting.municipalityDiscovery += 1;
      const indexPage = await this.fetchAllowedText(
        resolution.indexUrl,
        PAGE_MAX_BYTES,
      );
      if (indexPage.body) {
        indexListingUrls = extractListingLinksFromIndexHtml(
          indexPage.body,
          resolution.municipalitySlug,
        );
      } else {
        partial = true;
      }
    } catch (error) {
      // DEL 59: kommunindexsidan är ett komplement. Faller den bort har vi
      // fortfarande sitemapens fullständiga URL-lista - resultatet blir
      // PARTIAL, aldrig FAILED.
      partial = true;
      this.logger.warn(
        `Kommunindexsidan kunde inte läsas (${resolution.indexUrl}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const onIndex = new Set(indexListingUrls);
    const bySitemap = new Map<string, InventoryListing>();
    for (const entry of entries) {
      if (entry.kind !== 'LISTING') continue;
      if (entry.municipalitySlug !== resolution.municipalitySlug) continue;
      bySitemap.set(entry.url, {
        url: entry.url,
        areaSlug: entry.areaSlug,
        addressSlug: entry.addressSlug,
        lastModified: entry.lastModified
          ? entry.lastModified.toISOString()
          : null,
        onIndexPage: onIndex.has(entry.url),
      });
    }
    // En annons som ligger på indexsidan men (ännu) inte i sitemapen är
    // fortfarande en verklig annons - dedupliceringen sker på URL.
    for (const url of indexListingUrls) {
      if (bySitemap.has(url)) continue;
      bySitemap.set(url, {
        url,
        areaSlug: null,
        addressSlug: null,
        lastModified: null,
        onIndexPage: true,
      });
    }

    return {
      broker: BJURFORS_BROKER_KEY,
      municipalityCode: options.municipalityCode,
      municipalityName: options.municipalityName,
      status: partial
        ? BrokerInventoryStatus.PARTIAL
        : BrokerInventoryStatus.SUCCESS,
      checkedUrls,
      listings: [...bySitemap.values()],
      requestsUsed: accounting.municipalityDiscovery,
      retrievedAt,
      errorMessage: partial ? 'Kommunindexsidan kunde inte läsas.' : null,
    };
  }

  // -------------------------------------------------------------------------
  // DEL 16-24 — analys av EN annonssida.
  // -------------------------------------------------------------------------

  private classifyDocument(
    doc: { url: string; label: string },
    robots: RobotsTxtRules,
    now: Date,
  ): BrokerDocumentFinding {
    return classifyBrokerDocument(doc, robots, now);
  }

  private analyzeListing(
    parsed: ParsedBjurforsListing,
    register: readonly RegisterBrf[],
    inventoryListing: InventoryListing | undefined,
    robots: RobotsTxtRules,
    municipalityScope: MunicipalityScope,
    retrievedAt: Date,
    config: ResolvedBrokerSource,
  ): AnalyzedListing {
    const matches = matchListingAgainstRegister(
      {
        addressSlug: inventoryListing?.addressSlug ?? null,
        streetAddress: parsed.streetAddress,
        statedBrfName: parsed.statedBrfName,
        statedOrganisationNumber: parsed.statedOrganisationNumber,
        municipalityScope,
      },
      register,
    );
    const primaryMatch = selectPrimaryMatch(matches);

    // Är telekomextraktion avstängd i Inställningar tolkas annonsens
    // TV/bredbandstext aldrig - vi låtsas då inte heller att den fanns.
    const telecomText = config.telecomEnabled ? parsed.telecomText : null;
    const supplierExtraction = extractSupplierObservations(telecomText);
    const technology = extractTechnologyEvidence(telecomText);
    const speed = extractSpeed(telecomText);
    const feeSemantics = classifyFeeSemantics(
      config.telecomEnabled ? parsed.feeFootnote : null,
    );
    const surcharges = extractTelecomSurcharges(telecomText);
    const separated = separateSuppliers(supplierExtraction.observations);

    const feeStatus = classifyTelecomFeeStatus({
      statedIncludedInFee: feeSemantics.statedIncludedInFee,
      statedExplicitlyNotIncluded: false,
      statedOptional: false,
      telecomSurcharge: surcharges.surcharges[0] ?? null,
    });
    const collectiveStatus = classifyCollectiveStatus({
      statedIncludedInFee: feeSemantics.statedIncludedInFee,
      statedIndividualContract: false,
      statedOptional: false,
    });

    // DEL 23/24: varje fält bär sin egen evidens och sin egen observationstid.
    // Observationstiden är annonsens publiceringsdatum - ALDRIG hämtningstiden.
    const observedAt = parsed.listingDate;
    const telecomFields: TelecomFieldFinding[] = [];
    const addField = (
      field: string,
      value: string | null,
      evidenceText: string | null,
    ) => {
      if (value === null || evidenceText === null) return;
      telecomFields.push({
        field,
        value,
        evidenceText,
        sourceUrl: parsed.url,
        retrievedAt,
        observedAt,
      });
    };
    const telecomExcerpt = telecomText;
    if (separated.broadbandSupplier) {
      addField(
        'broadbandSupplier',
        separated.broadbandSupplier,
        supplierExtraction.evidence.find(
          (e) => e.name === separated.broadbandSupplier,
        )?.excerpt ?? telecomExcerpt,
      );
    }
    if (separated.tvSupplier) {
      addField(
        'tvSupplier',
        separated.tvSupplier,
        supplierExtraction.evidence.find((e) => e.name === separated.tvSupplier)
          ?.excerpt ?? telecomExcerpt,
      );
    }
    for (const owner of separated.networkOwners) {
      addField('networkOwner', owner, telecomExcerpt);
    }
    for (const operator of separated.communicationOperators) {
      addField('communicationOperator', operator, telecomExcerpt);
    }
    if (technology.technology !== 'UNKNOWN' && technology.evidence) {
      addField('technology', technology.technology, technology.evidence);
    }
    if (speed.speed.downMbit !== null && speed.evidence) {
      addField('speedDown', String(speed.speed.downMbit), speed.evidence);
    }
    if (speed.speed.upMbit !== null && speed.evidence) {
      addField('speedUp', String(speed.speed.upMbit), speed.evidence);
    }
    if (feeStatus !== 'UNKNOWN' && feeSemantics.evidence) {
      addField('feeStatus', feeStatus, feeSemantics.evidence);
    }
    if (collectiveStatus !== 'UNKNOWN' && feeSemantics.evidence) {
      addField('collectiveStatus', collectiveStatus, feeSemantics.evidence);
    }
    for (const surcharge of surcharges.surcharges) {
      addField(
        `mandatorySurcharge:${surcharge.scope}`,
        `${surcharge.amountSek} kr/${surcharge.period}`,
        telecomExcerpt,
      );
    }

    // DEL 21: källkonsistens beskriver KÄLLAN, inte vår extraktion.
    //
    // En motsägelse är när samma tjänst pekas ut med två olika leverantörer i
    // samma text. Flertydighet är när annonsen namnger en leverantör men inte
    // vilken tjänst den avser - då går det inte att avgöra vad uppgiften
    // gäller. Att bara vissa fält saknas är PARTIAL: ofullständigt, inte
    // opålitligt (BRF-099B DEL 18).
    const serviceProviderScopes = supplierExtraction.observations
      .filter((o) => o.role === 'SERVICE_PROVIDER')
      .map((o) => o.scope);
    const conflictingValuesForSameField = (['TV', 'BROADBAND'] as const).some(
      (scope) =>
        new Set(
          supplierExtraction.observations
            .filter((o) => o.role === 'SERVICE_PROVIDER' && o.scope === scope)
            .map((o) => o.name.toLowerCase()),
        ).size > 1,
    );
    const sourceConsistency = classifySourceConsistency({
      conflictingValuesForSameField,
      multipleInterpretationsPossible:
        serviceProviderScopes.includes('UNKNOWN_SCOPE'),
      someFieldsMissing: telecomFields.length < 4,
    });

    // Dokumentdiscovery kan stängas av separat: annonsen analyseras då fullt
    // ut i övrigt, men inga dokumentlänkar rapporteras.
    const documents = config.documentDiscoveryEnabled
      ? parsed.documents.map((doc) =>
          this.classifyDocument(doc, robots, retrievedAt),
        )
      : [];

    return {
      url: parsed.url,
      status: parsed.status,
      rawAvailability: parsed.rawAvailability,
      streetAddress: parsed.streetAddress,
      postalCode: parsed.postalCode,
      locality: parsed.locality,
      listingDate: parsed.listingDate,
      statedBrfName: parsed.statedBrfName,
      municipalityScope,
      matches,
      primaryMatch,
      sourceConsistency,
      telecomFields,
      suppliers: supplierExtraction.observations,
      technology: technology.technology,
      feeStatus,
      rejectedNonTelecomAmounts: [
        ...surcharges.rejectedNonTelecom,
        ...feeSemantics.excludedNonTelecomItems.map(
          (item) => `avgiftspost: ${item}`,
        ),
      ],
      safeTelecom: isSafeTelecom({
        matchLevel: primaryMatch?.level ?? 'NO_MATCH',
        sourceConsistency,
        usableFieldCount: telecomFields.length,
        municipalityScope,
      }),
      documents,
      retrievedAt,
    };
  }

  // -------------------------------------------------------------------------
  // DEL 29/32 — kandidatskrivning via BEFINTLIG modell.
  // -------------------------------------------------------------------------

  /**
   * Skriver annonsen som en `ExternalSourceCandidate` med kind=BROKER_SITE -
   * exakt samma modell och samma idempotenta `(brfId, url)`-nyckel som
   * external-sources redan använder. Ingen parallell kandidatmodell införs.
   *
   * En omkörning uppdaterar raden; den skapar aldrig en andra. Status,
   * granskning och apply rörs ALDRIG här - det är mänskliga beslut i redan
   * befintliga flöden. Detta är en DISCOVERY_CANDIDATE_WRITE, aldrig
   * produktdata.
   */
  private async writeCandidate(
    listing: AnalyzedListing,
    match: ListingBrfMatch,
  ): Promise<void> {
    const identityConfidence =
      match.level === 'HIGH'
        ? IdentityConfidence.HIGH
        : match.level === 'MEDIUM'
          ? IdentityConfidence.MEDIUM
          : IdentityConfidence.LOW;

    const notes = [
      `BRF-102 kommunbaserad Bjurfors-discovery (${match.level}/${match.method}).`,
      ...match.reasons,
      listing.statedBrfName
        ? `Annonsen anger föreningen "${listing.statedBrfName}".`
        : 'Annonsen anger inget föreningsnamn.',
    ].join(' ');

    const candidate = await this.prisma.externalSourceCandidate.upsert({
      where: { brfId_url: { brfId: match.brf.id, url: listing.url } },
      create: {
        brfId: match.brf.id,
        url: listing.url,
        domain: new URL(listing.url).hostname,
        kind: ExternalSourceKind.BROKER_SITE,
        title: listing.streetAddress,
        discoveryMethod: DiscoveryMethod.SEARCH,
        notes,
        identityConfidence,
      },
      update: {
        discoveredAt: new Date(),
        title: listing.streetAddress,
        notes,
        identityConfidence,
      },
    });

    // Evidensen speglar alltid den SENASTE bedömningen - därför ersätts den,
    // samma mönster som external-sources redan använder.
    const evidence: { type: IdentityEvidenceType; detail: string }[] = [];
    if (match.method === 'ORGANISATION_NUMBER') {
      evidence.push({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE,
        detail: 'Organisationsnumret på annonsen matchar registret.',
      });
    }
    if (listing.statedBrfName) {
      evidence.push({
        type: IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE,
        detail: `Annonsen anger "${listing.statedBrfName}".`,
      });
    }
    if (
      match.method === 'STATED_NAME_WITH_ADDRESS_SUPPORT' ||
      match.method === 'ADDRESS_VIA_EXTERNAL_INDEX'
    ) {
      evidence.push({
        type: IdentityEvidenceType.ADDRESS_MATCH_ON_PAGE,
        detail: `Annonsadressen motsvarar ${match.brf.correspondenceStreet}.`,
      });
    }
    if (match.level === 'CONFLICT') {
      evidence.push({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
        detail: match.reasons.join(' '),
      });
    }
    await this.prisma.externalSourceCandidateEvidence.deleteMany({
      where: { candidateId: candidate.id },
    });
    if (evidence.length > 0) {
      await this.prisma.externalSourceCandidateEvidence.createMany({
        data: evidence.map((e) => ({
          candidateId: candidate.id,
          type: e.type,
          detail: e.detail,
        })),
      });
    }
  }

  // -------------------------------------------------------------------------
  // Orkestrering.
  // -------------------------------------------------------------------------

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

    // Den CENTRALA konfigurationen läses FÖRST, innan något som helst anrop.
    // Är källan avstängd i Inställningar sker ingenting alls - varken ett
    // sitemap-anrop eller en cacheläsning. Deep Check har ingen egen switch
    // för detta; båda vägarna in läser exakt samma inställning.
    const config = await this.settings.get(BJURFORS_BROKER_KEY);
    if (!config.enabled || !config.municipalityDiscoveryEnabled) {
      const reason = !config.enabled
        ? 'Bjurfors är avstängd i Inställningar.'
        : 'Kommun-discovery är avstängd för Bjurfors i Inställningar.';
      emit({
        type: 'SOURCE_UNAVAILABLE',
        message: reason,
        metadata: { broker: BJURFORS_BROKER_KEY, disabledBySettings: true },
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
      message: `Kontrollerar Bjurfors i ${options.municipalityName} kommun`,
      metadata: {
        broker: BJURFORS_BROKER_KEY,
        municipality: options.municipalityName,
      },
    });

    const register = await this.loadRegister(
      options.municipalityName,
      options.targetBrfId,
    );

    // DEL 33/34/36: färskhet avgörs INNAN något anrop görs.
    const { freshness, cached } = await this.inventoryService.resolveFreshness(
      options.municipalityCode,
      options.forceRefresh === true,
    );

    let inventory: MunicipalityInventory;
    let inventoryReused = false;
    if (freshness === 'FRESH' && cached) {
      inventory = cached;
      inventoryReused = true;
      emit({
        type: 'MUNICIPALITY_INVENTORY_REUSED',
        message: `Återanvänder kommunindex från ${cached.retrievedAt.toLocaleTimeString('sv-SE', { hour12: false })}`,
        metadata: {
          listings: cached.listings.length,
          retrievedAt: cached.retrievedAt.toISOString(),
        },
      });
    } else {
      // DEL 37: budgeten kontrolleras FÖRE anropet, aldrig efter.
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
          [`Anropsbudget slut (${decision}) - kommunindexet hämtades inte.`],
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
          message: inventory.errorMessage ?? 'Bjurfors kunde inte läsas.',
          metadata: { municipality: options.municipalityName },
        });
        return {
          broker: BJURFORS_BROKER_KEY,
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
        message: `${inventory.listings.length} annonser hittades`,
        metadata: {
          listings: inventory.listings.length,
          checkedUrls: inventory.checkedUrls.length,
        },
      });
    }

    // DEL 15: hämta ENDAST annonser som kan vara relevanta. Urvalet sker på
    // redan känd information (adressslug mot registrets adresser) och kostar
    // inte ett enda anrop.
    const relevant = this.selectRelevantListings(
      inventory.listings,
      register,
      options.targetBrfId !== undefined,
    );
    emit({
      type: 'LISTING_MATCH_CANDIDATE',
      message:
        relevant.length === 1
          ? '1 möjlig träff i kommunindexet'
          : `${relevant.length} möjliga träffar i kommunindexet`,
      metadata: { relevant: relevant.length, total: inventory.listings.length },
    });

    // Orter som bevisligen ligger i kommunen, hämtade ur registrets egna
    // postorter - grunden for kommunkontrollen i DEL 10.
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

    for (const listing of relevant.slice(0, maxFetches)) {
      if (budget) {
        const decision = canSpend(budget, 'BROKER');
        if (decision !== 'ALLOWED') {
          warnings.push(
            'Anropsbudgeten tog slut innan alla relevanta annonser hunnit analyseras.',
          );
          emit({
            type: 'BUDGET_EXHAUSTED',
            message: 'Anropsbudgeten för mäklarkällor är förbrukad.',
            metadata: { decision, analyzed: analyzed.length },
          });
          break;
        }
      }
      let parsed: ParsedBjurforsListing;
      try {
        accounting.listingFetch += 1;
        if (budget) budget = spend(budget, 'BROKER');
        const page = await this.fetchAllowedText(listing.url, PAGE_MAX_BYTES);
        if (page.blocked || !page.body) {
          // DEL 59/60: en enskild annons som inte går att läsa fäller aldrig
          // hela kommunkörningen, och den raderar aldrig något vi redan vet.
          warnings.push(
            `Annonsen kunde inte läsas (${page.blocked ? 'robots' : 'tomt svar'}): ${listing.url}`,
          );
          continue;
        }
        parsed = parseBjurforsListing(page.body, listing.url);
      } catch (error) {
        warnings.push(
          `Annonsen kunde inte hämtas (${
            error instanceof Error ? error.message : String(error)
          }): ${listing.url}`,
        );
        continue;
      }

      const scope = this.classifyScopeForListing(
        parsed,
        options.municipalityName,
        knownLocalities,
      );
      const result = this.analyzeListing(
        parsed,
        register,
        listing,
        robots,
        scope,
        new Date(),
        config,
      );
      analyzed.push(result);

      emit({
        type: 'LISTING_FOUND',
        message: `Annons analyserad: ${result.streetAddress ?? listing.url}`,
        metadata: {
          url: result.url,
          status: result.status,
          statedBrfName: result.statedBrfName,
          documents: result.documents.length,
        },
      });

      if (result.primaryMatch) {
        if (result.primaryMatch.level === 'CONFLICT') {
          emit({
            type: 'IDENTITY_CONFLICT',
            message: `Annons avvisad - adressen matchar inte ${result.primaryMatch.brf.name}`,
            metadata: {
              url: result.url,
              brfId: result.primaryMatch.brf.id,
              reasons: result.primaryMatch.reasons,
            },
          });
        } else {
          emit({
            type: 'IDENTITY_VERIFIED',
            message: `Identitet ${result.primaryMatch.level}: ${result.primaryMatch.brf.name}`,
            metadata: {
              url: result.url,
              brfId: result.primaryMatch.brf.id,
              level: result.primaryMatch.level,
              method: result.primaryMatch.method,
            },
          });
        }
        await this.writeCandidate(result, result.primaryMatch);
        candidatesWritten += 1;
      }

      for (const field of result.telecomFields) {
        emit({
          type: 'FIELD_FOUND',
          message: `${field.field}: ${field.value}`,
          metadata: {
            field: field.field,
            value: field.value,
            evidence: field.evidenceText,
            sourceUrl: field.sourceUrl,
            safe: result.safeTelecom,
          },
        });
      }
      // BRF-113: persistera dokumentreferenserna TIDIGT. Mäklarannonser är
      // tidskänsliga - en referens som bara lever i en körnings händelselogg
      // är borta när annonsen är det. Skrivs enbart när annonsen är säkert
      // knuten till en förening (HIGH, eller MEDIUM när Deep Check redan
      // riktade körningen mot just den föreningen). Inga extra anrop.
      const persistedCount = await this.persistBrokerDocumentReferences(
        result,
        options.targetBrfId,
        warnings,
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
            broker: BJURFORS_BROKER_KEY,
            brokerName: config.name,
            brfId:
              result.primaryMatch && result.primaryMatch.level !== 'CONFLICT'
                ? result.primaryMatch.brf.id
                : null,
            sourcePageUrl: result.url,
            persisted: persistedCount > 0,
          },
        });
      }
    }

    const truncated = relevant.length > maxFetches;
    if (truncated) {
      warnings.push(
        `${relevant.length - maxFetches} relevanta annonser analyserades inte (taket ${maxFetches} nåddes).`,
      );
    }

    return {
      broker: BJURFORS_BROKER_KEY,
      municipalityCode: options.municipalityCode,
      municipalityName: options.municipalityName,
      // DEL 46/59: en körning som inte hann/kunde täcka allt är PARTIAL - och
      // en PARTIAL får aldrig ligga till grund för "annonsen finns inte längre".
      status:
        truncated ||
        warnings.length > 0 ||
        inventory.status === BrokerInventoryStatus.PARTIAL
          ? BrokerInventoryStatus.PARTIAL
          : BrokerInventoryStatus.SUCCESS,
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

  /**
   * DEL 10. Kommuntillhörighet, avgjord på annonsens EGEN postort.
   *
   * Att annonsen ligger under kommunens gren i sitemapen är mäklarens egen
   * indelning, och den räcker inte som bevis: Bjurfors kontorssida för en
   * kommun listar bevisligen även objekt i grannkommuner (BRF-099B DEL 8).
   * Orterna som bevisligen tillhör kommunen härleds ur registrets egna
   * postorter för just den kommunen - aldrig ur en gissad ortlista.
   */
  private classifyScopeForListing(
    parsed: ParsedBjurforsListing,
    municipalityName: string,
    knownLocalities: readonly string[],
  ): MunicipalityScope {
    return classifyListingMunicipality({
      // Bjurfors annonssidor anger ort, inte kommun - vi låtsas aldrig att
      // ortnamnet är en kommunangivelse.
      statedMunicipality: null,
      targetMunicipality: municipalityName,
      knownLocalitiesInMunicipality: [municipalityName, ...knownLocalities],
      locality: parsed.locality,
    });
  }

  private selectRelevantListings(
    listings: readonly InventoryListing[],
    register: readonly RegisterBrf[],
    targetScoped: boolean,
  ): InventoryListing[] {
    // Gatunamn (utan portnummer) för samtliga föreningar i urvalet. Samma
    // normalisering som identitetsmatchningen använder - urvalet och
    // bedömningen får aldrig ha var sin uppfattning om vad en gata heter.
    const registerStreets = new Set(
      register
        .map((brf) => streetNameOnly(brf.correspondenceStreet))
        .filter((street): street is string => !!street),
    );
    return listings.filter((listing) => {
      // En annons som marknadsförs JUST NU är alltid värd att analysera i en
      // KOMMUNKÖRNING: de är få (kommunens indexsida rymmer ett tiotal), de är
      // per definition aktuella, och de är de enda som kan bära en färsk
      // telekomuppgift.
      //
      // I en Deep Check för EN förening gäller motsatsen. Där ska budgeten gå
      // till just den föreningens annonser - inte till grannarnas. Utan denna
      // skillnad förbrukade en enda Deep Check hela mäklarbudgeten på tio
      // annonser som mestadels tillhörde andra föreningar (verifierat live).
      if (listing.onIndexPage && !targetScoped) return true;
      // Äldre annonser i sitemapen hämtas bara när adressen redan pekar på en
      // förening i registret - annars skulle en enda kommunkörning kosta
      // hundratals anrop utan att med säkerhet röra någon känd förening (DEL 15).
      if (!listing.addressSlug) return false;
      // Gatunivå: en förening äger normalt flera portar på sin egen gata, så
      // ett exakt portnummer vore ett för snävt urvalskriterium.
      const listingStreet = streetNameOnly(listing.addressSlug);
      return listingStreet !== null && registerStreets.has(listingStreet);
    });
  }

  private async loadRegister(
    municipalityName: string,
    targetBrfId?: string,
  ): Promise<RegisterBrf[]> {
    const rows = await this.prisma.brf.findMany({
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
    return rows;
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
      broker: BJURFORS_BROKER_KEY,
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
}
