import { BoardRole, VerificationStatus } from '../../generated/prisma/client';

/**
 * BRF-047 DEL 9-10: apply-PREFLIGHT - en REN, read-only dry-run-
 * klassificering. Skriver INGENTING och triggar INGEN faktisk apply -
 * varken nu eller senare i denna sprint (uttryckligt sprintvillkor:
 * "BRF-047 får INTE applicera discoveryfynd till aktuell styrelse/
 * masterdata"). Syftet är att svara på frågan "OM ett framtida apply-flöde
 * byggdes (analogt med hur ManagingAgent redan har ett ExtractedFinding ->
 * Brf.managingAgentId-apply-steg, se BRF-043) - vilken risknivå skulle VARJE
 * enskilt discoveryfynd (BoardMember/BrfContact, documentId===null,
 * webbcrawl) då hamna i?" BoardMember/BrfContact saknar UTTRYCKLIGEN denna
 * gate idag (ett bekräftat, rapporterat fynd från BRF-046) - ett UNVERIFIED
 * fynd räknas redan idag rakt in i /data-coverage:s siffror utan mänsklig
 * bekräftelse. Denna modul bygger INGEN sådan gate - den mäter/rapporterar
 * bara, som underlag för ett framtida, separat sprintbeslut.
 *
 * Klassificeringen är MEDVETET konservativ ordnad - farligast/mest
 * blockerande vinner FÖRST:
 *
 * 1. HISTORICAL_ONLY - kandidaten kommer ENDAST från ett dokument
 *    (documentId !== null, en årsredovisning) - beskriver ett förflutet år,
 *    aldrig "just nu", oavsett övriga signaler.
 * 2. CONFLICTING_PERSON - en ANNAN, redan mänskligt VERIFIED person
 *    innehar SAMMA roll för samma BRF - kandidaten skulle annars tysta
 *    ersätta en redan bekräftad rollinnehavare.
 * 3. CONFLICTING_ROLE - SAMMA person är redan VERIFIED med en ANNAN roll
 *    för samma BRF - kandidatens roll motsäger en redan bekräftad uppgift
 *    om samma person.
 * 4. IDENTICAL - exakt (namn, roll) är redan VERIFIED - inget att
 *    applicera, en no-op.
 * 5. INSUFFICIENT_RECENCY - ingen positiv aktualitetssignal (BRF-046:s
 *    `findRecencySignal`) stöder att fyndet beskriver NUVARANDE styrelse,
 *    trots att det är webbcrawl-kält (documentId===null) - en gammal,
 *    sedan länge okrawlad sida ger annars falsk trygghet.
 * 6. INSUFFICIENT_VERIFICATION - inga konflikter, aktualitet stöder
 *    fyndet, men det är fortfarande INTE mänskligt VERIFIED - kräver
 *    granskning innan det bör litas på som sanning.
 * 7. SAFE_NEW - inga konflikter, aktualitet stöder fyndet ELLER det är
 *    redan VERIFIED - en genuint ny, säker post.
 *
 * En ÅTTONDE kategori, AMBIGUOUS_CONTACT_OWNER, gäller ENDAST kontakt-
 * kandidater (e-post/telefon) vars normaliserade värde observerats för
 * FLERA olika namngivna personer inom samma BRF - se
 * `flagAmbiguousContactOwners` nedan. Den kan INTE avgöras av den vanliga
 * ordningen ovan (den handlar om ägarskap, inte roll-/personkonflikt) och
 * kontrolleras därför separat, före resten av ordningen, för kontakt-
 * kandidater.
 */

export type ApplyPreflightCategory =
  | 'IDENTICAL'
  | 'SAFE_NEW'
  | 'CONFLICTING_ROLE'
  | 'CONFLICTING_PERSON'
  | 'HISTORICAL_ONLY'
  | 'INSUFFICIENT_RECENCY'
  | 'INSUFFICIENT_VERIFICATION'
  | 'AMBIGUOUS_CONTACT_OWNER';

export interface BoardApplyCandidate {
  id: string;
  brfId: string;
  name: string;
  role: BoardRole;
  documentId: string | null;
  verificationStatus: VerificationStatus;
  hasRecencySignal: boolean;
  /** Normaliserad (se contact-normalize.ts) e-post/telefon samlokaliserad med DENNA kandidat - `null` om ingen. Underlag för AMBIGUOUS_CONTACT_OWNER. */
  normalizedContact: string | null;
}

export interface ExistingVerifiedBoardMember {
  brfId: string;
  name: string;
  role: BoardRole;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * DEL 9: kontaktägarskap kan INTE avgöras per kandidat isolerat - kräver
 * hela BRF:ens kandidatpopulation samtidigt. Returnerar mängden av
 * kandidat-ID:n vars `normalizedContact` delas av MINST TVÅ OLIKA namn
 * inom samma BRF (samma person som nämns två gånger med samma kontakt är
 * INTE ambiguöst - endast när kontakten pekar mot flera OLIKA personer).
 */
export function flagAmbiguousContactOwners(
  candidates: BoardApplyCandidate[],
): Set<string> {
  const namesByContact = new Map<string, Set<string>>();
  for (const c of candidates) {
    if (!c.normalizedContact) continue;
    const key = `${c.brfId}|${c.normalizedContact}`;
    const names = namesByContact.get(key) ?? new Set<string>();
    names.add(c.name.trim().toLowerCase());
    namesByContact.set(key, names);
  }

  const ambiguousIds = new Set<string>();
  for (const c of candidates) {
    if (!c.normalizedContact) continue;
    const key = `${c.brfId}|${c.normalizedContact}`;
    if ((namesByContact.get(key)?.size ?? 0) > 1) {
      ambiguousIds.add(c.id);
    }
  }
  return ambiguousIds;
}

/**
 * Klassificerar EN kandidat mot den redan mänskligt VERIFIED delen av
 * aktuell masterdata (`existingVerified`, SAMMA brfId). `isAmbiguousOwner`
 * kommer från `flagAmbiguousContactOwners` ovan (hela BRF:ens population -
 * beräknas EN gång, inte per kandidat, av anroparen).
 */
export function classifyApplyCandidate(
  candidate: BoardApplyCandidate,
  existingVerified: ExistingVerifiedBoardMember[],
  isAmbiguousOwner: boolean,
): ApplyPreflightCategory {
  if (isAmbiguousOwner) return 'AMBIGUOUS_CONTACT_OWNER';

  if (candidate.documentId !== null) return 'HISTORICAL_ONLY';

  // Defensivt brf-scopat HÄR (inte bara hos anroparen) - en robusthetsgräns
  // ifall `existingVerified` någon gång skulle innehålla rader från fler än
  // en BRF (t.ex. vid ett framtida anropsmisstag).
  const sameBrf = existingVerified.filter((v) => v.brfId === candidate.brfId);

  const sameRoleOtherPerson = sameBrf.find(
    (v) => v.role === candidate.role && !sameName(v.name, candidate.name),
  );
  if (sameRoleOtherPerson) return 'CONFLICTING_PERSON';

  const samePersonOtherRole = sameBrf.find(
    (v) => sameName(v.name, candidate.name) && v.role !== candidate.role,
  );
  if (samePersonOtherRole) return 'CONFLICTING_ROLE';

  const identical = sameBrf.some(
    (v) => sameName(v.name, candidate.name) && v.role === candidate.role,
  );
  if (identical) return 'IDENTICAL';

  if (!candidate.hasRecencySignal) return 'INSUFFICIENT_RECENCY';

  if (candidate.verificationStatus !== VerificationStatus.VERIFIED) {
    return 'INSUFFICIENT_VERIFICATION';
  }

  return 'SAFE_NEW';
}

/**
 * Bekvämlighetsfunktion för DEL 9:s dry-run-rapport - klassificerar en
 * HEL BRF:s kandidatpopulation i ett svep (kör `flagAmbiguousContactOwners`
 * en gång, sedan `classifyApplyCandidate` per kandidat).
 */
export function classifyApplyCandidates(
  candidates: BoardApplyCandidate[],
  existingVerifiedByBrf: Map<string, ExistingVerifiedBoardMember[]>,
): { candidateId: string; category: ApplyPreflightCategory }[] {
  const ambiguousIds = flagAmbiguousContactOwners(candidates);
  return candidates.map((c) => ({
    candidateId: c.id,
    category: classifyApplyCandidate(
      c,
      existingVerifiedByBrf.get(c.brfId) ?? [],
      ambiguousIds.has(c.id),
    ),
  }));
}
