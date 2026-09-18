import {
  DiscoveryMethod,
  DocumentType,
} from '../../../generated/prisma/client';
import { IdentityEvidenceItem } from './identity';

/** Minimal, endast-läsande vy av en BRF som providers behöver för att kunna söka. */
export interface BrfForDiscovery {
  id: string;
  name: string;
  organisationNumber: string | null;
  website: string | null;
  municipality: string | null;
}

/**
 * Det en provider hittar - motsvarar (nästan) fälten på DocumentCandidate,
 * men är ännu inte sparat. DocumentDiscoveryService ansvarar för att
 * idempotent skapa/uppdatera DocumentCandidate-rader från dessa.
 */
export interface DiscoveryCandidateInput {
  url: string;
  sourcePageUrl?: string;
  sourceDomain: string;
  discoveredFileName?: string;
  suggestedDocumentType?: DocumentType;
  suggestedFiscalYear?: number;
  title?: string;
  discoveryMethod: DiscoveryMethod;
  relevanceScore: number;
  notes?: string;
  /** Sidnivå-evidens (BRF-004B) - kompletteras ev. med PDF-nivå-evidens av
   * DocumentDiscoveryService innan identityConfidence beräknas och sparas. */
  evidence?: IdentityEvidenceItem[];
}

/**
 * BRF-112: valfria styrsignaler till en provider. Bakåtkompatibelt - varje
 * provider får ignorera dem.
 */
export interface DiscoverOptions {
  /**
   * De räkenskapsår anroparen aktivt letar efter (central year-policy, se
   * documents/active-report-years.ts). En provider som stödjer det får
   * avsluta tidigt när samtliga har en kandidat. Aldrig hårdkodade år.
   */
  activeFiscalYears?: readonly number[];
  /** Om satt fyller BrfWebsiteProvider i sidtelemetri här (mätning/Deep Check). */
  websiteTelemetry?: import('./brf-website.provider').WebsiteCrawlTelemetry;
}

export interface DiscoveryProvider {
  readonly method: DiscoveryMethod;
  discover(
    brf: BrfForDiscovery,
    options?: DiscoverOptions,
  ): Promise<DiscoveryCandidateInput[]>;
}
