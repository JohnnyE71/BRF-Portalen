/**
 * Normalisering av förvaltare (BRF-002 §10).
 *
 * TYP-kolumnen ger en tillförlitlig grov klassificering (HSB/Riksbyggen/SBC/Övriga).
 * För "Övriga" måste den faktiska förvaltaren (om någon) läsas ur fritextfältet
 * "Bolagets co address". Vi skapar ENDAST ett nytt ManagingAgent-namn när träffen
 * är säker (ett tydligt bolagsnamn med juridisk ändelse) — personnamn eller
 * oklara strängar flaggas för manuell granskning istället för att gissa.
 */

import { cellToString } from './parsers';

export type ManagingAgentCandidateStatus =
  'EMPTY' | 'MATCHED_KNOWN' | 'NORMALIZED' | 'REVIEW';

export interface ManagingAgentCandidate {
  /** Kanoniskt namn att koppla/skapa ManagingAgent med. Null om EMPTY eller REVIEW. */
  name: string | null;
  status: ManagingAgentCandidateStatus;
}

export const CANONICAL_MANAGING_AGENTS = ['HSB', 'Riksbyggen', 'SBC'] as const;

const LEGAL_ENTITY_SUFFIX =
  /\b(AB|HB|KB|Fastighetsförvaltning|Förvaltning|Fastigheter)\b/i;
const CO_PREFIX = /^c\/o[\s.]*?/i;

/**
 * Tolkar en "Bolagets co address"-cell för TYP=Övriga-rader.
 * Antar att chefen (TYP=HSB/Riksbyggen/SBC) redan hanteras direkt av importservicen
 * och aldrig skickas hit.
 */
export function normalizeManagingAgentFromCoAddress(
  coAddress: unknown,
): ManagingAgentCandidate {
  const trimmed = cellToString(coAddress);
  if (!trimmed) return { name: null, status: 'EMPTY' };

  const withoutPrefix = trimmed.replace(CO_PREFIX, '').trim();
  if (!withoutPrefix) return { name: null, status: 'EMPTY' };

  if (/^sbc$/i.test(withoutPrefix))
    return { name: 'SBC', status: 'MATCHED_KNOWN' };
  if (/^hsb\b/i.test(withoutPrefix))
    return { name: 'HSB', status: 'MATCHED_KNOWN' };
  if (/^riksbyggen$/i.test(withoutPrefix))
    return { name: 'Riksbyggen', status: 'MATCHED_KNOWN' };

  if (LEGAL_ENTITY_SUFFIX.test(withoutPrefix)) {
    const normalized = withoutPrefix.replace(/\s+/g, ' ').trim();
    return { name: normalized, status: 'NORMALIZED' };
  }

  return { name: null, status: 'REVIEW' };
}
