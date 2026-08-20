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

export interface DiscoveryProvider {
  readonly method: DiscoveryMethod;
  discover(brf: BrfForDiscovery): Promise<DiscoveryCandidateInput[]>;
}
