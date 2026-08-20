import {
  DocumentType,
  IdentityConfidence,
} from '../../../generated/prisma/client';
import { IdentityEvidenceItem } from '../../document-discovery/providers/identity';
import { ExtractedFieldCandidate } from '../generic-field-extractor';

/**
 * BRF-015 DEL B: connector-arkitektur. En connector byter ENDAST ut HUR en
 * hämtad sidas HTML tolkas (identitet/fält/dokument) för en KÄND, verifierat
 * konsekvent källdomän - allt annat (ExternalSourceCandidate, evidence-
 * lagring, ExternalSourceFinding, Source/SourceReference-skapande,
 * SafeHttpClient/robots.txt/identitetsberäkning) sköts av
 * external-sources.service.ts precis som för den generiska crawlern. Den
 * generiska crawlern (generic-field-extractor.ts + external-source-
 * identity.ts) är FALLBACK för alla domäner utan egen connector.
 */

export interface BrfForExternalSourceConnector {
  id: string;
  name: string;
  organisationNumber: string | null;
  website: string | null;
  municipality: string | null;
  correspondenceStreet: string | null;
}

export interface ConnectorIdentityResult {
  evidence: IdentityEvidenceItem[];
  identityConfidence: IdentityConfidence;
  title: string | null;
}

export interface ConnectorFieldResult {
  fields: ExtractedFieldCandidate[];
}

export interface ConnectorDocumentCandidate {
  url: string;
  title?: string;
  suggestedDocumentType?: DocumentType;
}

export interface SourceConnector {
  /** Kort, stabil identifierare (t.ex. "allabrf") - används i loggar/rapportering. */
  readonly id: string;

  /** Avgör om denna connector ska hantera en given URL (domänbaserat, inget nätverksanrop). */
  matches(url: string): boolean;

  identify(
    html: string,
    url: string,
    brf: BrfForExternalSourceConnector,
  ): ConnectorIdentityResult;

  extractFields(html: string, url: string): ConnectorFieldResult;

  /** Valfri - de flesta källor har ingen egen dokumentupptäckt. */
  discoverDocuments?(html: string, url: string): ConnectorDocumentCandidate[];
}
