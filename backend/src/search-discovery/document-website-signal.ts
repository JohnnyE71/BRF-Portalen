import { isKnownDirectoryHost } from './result-classification';
import {
  DocumentCandidateStatus,
  DocumentType,
} from '../../generated/prisma/client';

export interface DocumentWebsiteSignalInput {
  url: string;
  status: DocumentCandidateStatus;
  suggestedDocumentType?: DocumentType | null;
}

export interface DocumentWebsiteSignal {
  hostname: string;
  /** Antal dokumentkandidater (oavsett status) hostade på denna domän. */
  candidateCount: number;
  /** Antal av dem som faktiskt är IMPORTED - den starkaste, redan verifierade signalen. */
  importedCount: number;
  documentTypes: DocumentType[];
  urls: string[];
}

/**
 * BRF-068 DEL 12: en BRF:ens egna dokumentkandidater (t.ex. en verifierad
 * årsredovisning) kan avslöja BRF:ens EGEN domän - ett dokument hostat direkt
 * på "brf2rumsstandard.se" är en meningsfull ledtråd, till skillnad från ett
 * dokument hostat på en delad PDF-host/CDN (t.ex. svenskbrf.se, redan i
 * KNOWN_DIRECTORY_HOSTNAMES - `isKnownDirectoryHost()` fångar ÄVEN
 * subdomäner som cdn.svenskbrf.se via samma `.endsWith()`-regel).
 *
 * Detta är en RÅ SIGNAL - inte ett godkännande. Ett IMPORTED-dokument
 * (verifierat, redan importerat) väger tyngre än ett PENDING-fynd, men även
 * en domän som ENDAST har PENDING-kandidater ytas här som ett förslag att
 * köra igenom den riktiga identitetskontrollen (SearchIdentityChecker,
 * DEL 6/8) mot - det är DEN kontrollen, inte dokumentstatusen ensam, som
 * avgör om domänen faktiskt är en trovärdig officiell webbplats.
 */
export function deriveWebsiteSignalsFromDocumentCandidates(
  candidates: DocumentWebsiteSignalInput[],
): DocumentWebsiteSignal[] {
  const byHost = new Map<string, DocumentWebsiteSignal>();

  for (const c of candidates) {
    let hostname: string;
    try {
      hostname = new URL(c.url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      continue;
    }
    if (isKnownDirectoryHost(hostname)) continue;

    let entry = byHost.get(hostname);
    if (!entry) {
      entry = {
        hostname,
        candidateCount: 0,
        importedCount: 0,
        documentTypes: [],
        urls: [],
      };
      byHost.set(hostname, entry);
    }
    entry.candidateCount += 1;
    if (c.status === DocumentCandidateStatus.IMPORTED) entry.importedCount += 1;
    if (
      c.suggestedDocumentType &&
      !entry.documentTypes.includes(c.suggestedDocumentType)
    ) {
      entry.documentTypes.push(c.suggestedDocumentType);
    }
    entry.urls.push(c.url);
  }

  // Starkast signal (flest IMPORTED, sedan flest kandidater totalt) först.
  return [...byHost.values()].sort(
    (a, b) =>
      b.importedCount - a.importedCount || b.candidateCount - a.candidateCount,
  );
}
