import { PrismaService } from '../prisma/prisma.service';
import type { BrokerDocumentFinding } from './broker-document-classification';
import type { ListingBrfMatch } from './bjurfors-brf-matching';

/**
 * BRF-115 §3: en explicit dokumentreferens på en mäklarannons blir en
 * PERSISTENT `DocumentCandidate` - även när PDF:en inte kan hämtas
 * (BLOCKED_BY_ROBOTS är en funnen referens, BRF-113 regel 2). Mäklar-
 * oberoende: Bjurfors (BRF-102) och Lundin (BRF-115) skriver via samma
 * funktion så att dedup (brfId+url), lastSeenAt-uppdatering och identitets-
 * grinden är identiska.
 *
 * Skrivs ALDRIG för en annons vars identitet inte är stark nog, och aldrig
 * för en annan BRF än målföreningen när körningen är målskopad.
 */
export interface BrokerDocumentListingRef {
  url: string;
  status: string;
  primaryMatch: ListingBrfMatch | null;
  documents: readonly BrokerDocumentFinding[];
}

export interface PersistBrokerDocumentResult {
  written: number;
  created: number;
  updated: number;
  candidateIds: string[];
}

export async function persistBrokerDocumentReferences(
  prisma: PrismaService,
  provider: string,
  listing: BrokerDocumentListingRef,
  targetBrfId: string | undefined,
  warnings: string[],
  now: Date = new Date(),
): Promise<PersistBrokerDocumentResult> {
  const empty: PersistBrokerDocumentResult = {
    written: 0,
    created: 0,
    updated: 0,
    candidateIds: [],
  };
  const match = listing.primaryMatch;
  if (!match) return empty;
  const strongEnough =
    match.level === 'HIGH' ||
    (match.level === 'MEDIUM' && targetBrfId === match.brf.id);
  if (!strongEnough) return empty;
  if (targetBrfId && match.brf.id !== targetBrfId) return empty;

  const result: PersistBrokerDocumentResult = { ...empty, candidateIds: [] };
  for (const doc of listing.documents) {
    const documentType =
      doc.documentType === 'ANNUAL_REPORT'
        ? 'ANNUAL_REPORT'
        : doc.documentType === 'BYLAWS'
          ? 'BYLAWS'
          : null;
    const fetchStatus =
      doc.access === 'DOCUMENT_FOUND_BUT_BLOCKED'
        ? 'BLOCKED_BY_ROBOTS'
        : doc.access === 'DOCUMENT_FOUND_ACCESSIBLE'
          ? 'ALLOWED'
          : 'UNKNOWN';
    const identityConfidence = match.level === 'HIGH' ? 'HIGH' : 'MEDIUM';
    let sourceDomain = '';
    try {
      sourceDomain = new URL(doc.url).hostname;
    } catch {
      continue; // ogiltig URL - ingen referens
    }
    try {
      const existing = await prisma.documentCandidate.findUnique({
        where: { brfId_url: { brfId: match.brf.id, url: doc.url } },
        select: { id: true },
      });
      const candidate = await prisma.documentCandidate.upsert({
        where: { brfId_url: { brfId: match.brf.id, url: doc.url } },
        create: {
          brfId: match.brf.id,
          url: doc.url,
          sourcePageUrl: listing.url,
          sourceDomain,
          discoveredFileName: null,
          suggestedDocumentType: documentType,
          suggestedFiscalYear: doc.fiscalYear,
          fiscalYearBasis: doc.fiscalYear !== null ? 'LISTING' : null,
          title: doc.label,
          discoveryMethod: 'BROKER',
          provider,
          relevanceScore: match.level === 'HIGH' ? 70 : 50,
          notes: `Mäklarannons (${listing.status}): ${doc.reason} Identitet ${match.level} via ${match.method}.`,
          identityConfidence,
          fetchStatus,
          fetchStatusCheckedAt: now,
          lastSeenAt: now,
        },
        // BRF-113 regel 10: discoveredAt skrivs aldrig över; lastSeenAt bär "senast sedd".
        update: {
          lastSeenAt: now,
          sourcePageUrl: listing.url,
          title: doc.label,
          fetchStatus,
          fetchStatusCheckedAt: now,
        },
        select: { id: true },
      });
      result.written += 1;
      result.candidateIds.push(candidate.id);
      if (existing) result.updated += 1;
      else result.created += 1;
    } catch (error) {
      warnings.push(
        `Dokumentreferens kunde inte sparas (${doc.url}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  return result;
}
