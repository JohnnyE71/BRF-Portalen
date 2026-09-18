import {
  BoardRole,
  ContactAcquisitionMethod,
  VerificationStatus,
} from '../../generated/prisma/client';
import { computePersonKey } from './board-member-identity';
import {
  normalizeEmailForComparison,
  normalizeSwedishPhoneForComparison,
} from './contact-normalize';
import type { ContactProvenanceApiShape } from './board-contact-provenance';

/**
 * BRF-143 — personbaserad gruppering, aktuell-rad-val, kontaktkandidater,
 * konfliktstatus och primär kontakt. REN, källagnostisk logik - ingen
 * databas, inget nätverk, inget nytt persistent state (STEG 3: "härledd
 * logik"). Körs över en BRF:s REDAN hämtade `BoardMember`-rader
 * (board-contact.service.ts:s `listForBrf()`), en gång per BRF, aldrig
 * matchad mot en ANNAN BRF:s rader (STEG 2: ingen global identitet).
 */

// -----------------------------------------------------------------------
// Indata-formen: precis de fält logiken behöver, oberoende av Prisma-typens
// exakta form (gör modulen testbar med enkla literalobjekt).
// -----------------------------------------------------------------------

export interface PersonContactSourceRow {
  id: string;
  name: string;
  role: BoardRole;
  personKey: string | null;
  phone: string | null;
  email: string | null;
  startDate: Date | string | null;
  endDate: Date | string | null;
  reportingYear: number | null;
  documentId: string | null;
  verificationStatus: VerificationStatus;
  lastObservedAt: Date | string;
  contactMethod: ContactAcquisitionMethod | null;
  contactSourceLabel: string | null;
  contactSourceUrl: string | null;
  contactRegisteredAt: Date | string | null;
  /** Radens VANLIGA proveniens (namn/roll) - fallback när contactMethod är null. Valfri: rader utan detta hanteras ändå korrekt (bara sourceLabel/sourceUrl blir null). */
  provenance?: ContactProvenanceApiShape | null;
}

export type PersonContactStatusValue =
  'VERIFIED' | 'UNVERIFIED' | 'CONFLICT' | 'NO_CONTACT';

export type ContactValueType = 'PHONE' | 'EMAIL';

export interface PersonContactCandidate {
  type: ContactValueType;
  /** Originalvärdet, ALDRIG normaliserat om - se STEG 4 ("normalisera endast för jämförelse"). */
  value: string;
  normalizedValue: string;
  boardMemberId: string;
  verificationStatus: VerificationStatus;
  method: ContactAcquisitionMethod | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
  /** ISO-sträng eller null - används för "senaste vinner"-tiebreaks, ALDRIG för att ensamt avgöra "aktuell", se STEG 3. */
  asOf: string | null;
}

export interface ContactAnalysis {
  status: PersonContactStatusValue;
  primary: { value: string; boardMemberId: string } | null;
  candidates: PersonContactCandidate[];
}

export interface PersonBoardView {
  personKey: string;
  name: string;
  currentBoardMemberId: string;
  currentRole: BoardRole;
  currentStartDate: string | null;
  currentEndDate: string | null;
  /** Samtliga rader (inkl. `currentBoardMemberId`) för denna person - historiken raderas eller döljs aldrig, se STEG 7/9. */
  boardMemberIds: string[];
  phoneStatus: PersonContactStatusValue;
  emailStatus: PersonContactStatusValue;
  primaryPhone: { value: string; boardMemberId: string } | null;
  primaryEmail: { value: string; boardMemberId: string } | null;
  phoneCandidates: PersonContactCandidate[];
  emailCandidates: PersonContactCandidate[];
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// -----------------------------------------------------------------------
// STEG 2 — personbaserad gruppering INOM en BRF.
// -----------------------------------------------------------------------

/**
 * `personKey` finns bara satt (BRF-142) på rader skapade/uppdaterade EFTER
 * migrationen - en äldre rad kan sakna den. Faller då tillbaka på en
 * live-beräknad `computePersonKey(name)` - REN läsning, skriver aldrig
 * tillbaka till databasen (ingen bakåtfyllning, se STEG 3/BRF-142s kända
 * begränsning). Ren substräng-/normaliseringsmatchning - ALDRIG fuzzy -
 * håller false-positive-risken (STEG 2) nere: två olika men liknande namn
 * ("Anna Andersson" / "Anna Andersson-Berg") normaliserar till OLIKA nycklar.
 */
export function effectivePersonKey(row: {
  name: string;
  personKey: string | null;
}): string {
  return row.personKey ?? computePersonKey(row.name);
}

export function groupBoardMembersByPerson<T extends PersonContactSourceRow>(
  rows: readonly T[],
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = effectivePersonKey(row);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

// -----------------------------------------------------------------------
// STEG 3 — deterministiskt val av personens AKTUELLA styrelserad.
// -----------------------------------------------------------------------

// Lägre tal = "mer aktuell". REJECTED räknas aldrig hit (filtreras bort
// innan grupperingen, se buildPersonBoardViews) - en avvisad rad representerar
// per definition inte en verklig, tillförlitlig observation av personen.
function rowRecencyTier(row: PersonContactSourceRow): number {
  const hasActiveMandate =
    row.startDate !== null &&
    row.startDate !== undefined &&
    (row.endDate === null || row.endDate === undefined);
  const isVerified = row.verificationStatus === 'VERIFIED';
  const isOutdated = row.verificationStatus === 'OUTDATED';

  if (isOutdated) return hasActiveMandate ? 4 : 5;
  if (isVerified) return hasActiveMandate ? 0 : 1;
  // UNVERIFIED/CORRECTED
  return hasActiveMandate ? 2 : 3;
}

function rowRecencySortTime(row: PersonContactSourceRow): number {
  const candidates = [
    row.reportingYear ? Date.UTC(row.reportingYear, 11, 31) : null,
    toIsoOrNull(row.startDate)
      ? new Date(toIsoOrNull(row.startDate)!).getTime()
      : null,
    toIsoOrNull(row.contactRegisteredAt)
      ? new Date(toIsoOrNull(row.contactRegisteredAt)!).getTime()
      : null,
    toIsoOrNull(row.lastObservedAt)
      ? new Date(toIsoOrNull(row.lastObservedAt)!).getTime()
      : null,
  ].filter((v): v is number => v !== null);
  return candidates.length > 0 ? Math.max(...candidates) : -Infinity;
}

/**
 * STEG 3: "Årtal får inte ensamt göra en gammal eller osäker post 'aktuell'
 * om starkare data säger motsatsen" - realiseras genom att TIER (verifierad?
 * aktiv mandatperiod?) ALLTID avgör FÖRE tid/år. Två rader i samma tier
 * avgörs av senaste tidssignal; en sista, deterministisk tiebreak på `id`
 * garanterar att funktionen ALDRIG är slumpmässig (samma indata -> samma
 * utdata varje gång).
 */
export function selectCurrentBoardMemberRow<T extends PersonContactSourceRow>(
  rows: readonly T[],
): T | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => {
    const tierDiff = rowRecencyTier(a) - rowRecencyTier(b);
    if (tierDiff !== 0) return tierDiff;
    const timeDiff = rowRecencySortTime(b) - rowRecencySortTime(a);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });
  return sorted[0];
}

// -----------------------------------------------------------------------
// STEG 4 — kontaktkandidater (per typ) för en persons samtliga rader.
// -----------------------------------------------------------------------

function fallbackMethodLabel(method: ContactAcquisitionMethod): string {
  switch (method) {
    case 'AUTOMATIC_PUBLIC_ROLE_SOURCE':
      return 'Automatisk offentlig BRF-källa';
    case 'MANUAL_EXTERNAL_LOOKUP':
      return 'Manuellt tillagd (extern personsökning)';
    case 'MANUAL_ENTRY':
      return 'Manuellt tillagd';
  }
}

export function collectContactCandidates<T extends PersonContactSourceRow>(
  rows: readonly T[],
  type: ContactValueType,
): PersonContactCandidate[] {
  const candidates: PersonContactCandidate[] = [];
  for (const row of rows) {
    const rawValue = type === 'PHONE' ? row.phone : row.email;
    if (!rawValue || !rawValue.trim()) continue;
    const normalizedValue =
      type === 'PHONE'
        ? normalizeSwedishPhoneForComparison(rawValue)
        : normalizeEmailForComparison(rawValue);
    // BRF-142: en kontaktuppgift med EGEN proveniens (contactMethod satt)
    // beskrivs av DEN - annars faller vi tillbaka på radens vanliga
    // proveniens (namn/rollens källa gäller då även kontakten).
    const hasOwnProvenance = row.contactMethod !== null;
    candidates.push({
      type,
      value: rawValue,
      normalizedValue,
      boardMemberId: row.id,
      verificationStatus: row.verificationStatus,
      method: row.contactMethod,
      sourceLabel: hasOwnProvenance
        ? (row.contactSourceLabel ??
          fallbackMethodLabel(row.contactMethod as ContactAcquisitionMethod))
        : (row.provenance?.sourceName ?? row.provenance?.documentType ?? null),
      sourceUrl: hasOwnProvenance
        ? row.contactSourceUrl
        : (row.provenance?.sourceUrl ?? row.provenance?.sourcePageUrl ?? null),
      asOf: hasOwnProvenance
        ? toIsoOrNull(row.contactRegisteredAt)
        : toIsoOrNull(row.lastObservedAt),
    });
  }
  return candidates;
}

// -----------------------------------------------------------------------
// STEG 5/6 — status + primär kontakt, EN gemensam analys så de aldrig kan
// säga emot varandra (t.ex. status=VERIFIED men primary=null).
// -----------------------------------------------------------------------

interface ValueGroup {
  normalizedValue: string;
  occurrences: PersonContactCandidate[];
  bestStatus: VerificationStatus;
}

const STATUS_RANK: Record<VerificationStatus, number> = {
  VERIFIED: 0,
  UNVERIFIED: 1,
  CORRECTED: 1,
  OUTDATED: 2,
  REJECTED: 3,
};

function pickBestStatus(statuses: VerificationStatus[]): VerificationStatus {
  return statuses.reduce((best, current) =>
    (STATUS_RANK[current] ?? 2) < (STATUS_RANK[best] ?? 2) ? current : best,
  );
}

function groupByNormalizedValue(
  candidates: readonly PersonContactCandidate[],
): ValueGroup[] {
  const map = new Map<string, PersonContactCandidate[]>();
  for (const c of candidates) {
    const list = map.get(c.normalizedValue);
    if (list) list.push(c);
    else map.set(c.normalizedValue, [c]);
  }
  return [...map.entries()].map(([normalizedValue, occurrences]) => ({
    normalizedValue,
    occurrences,
    bestStatus: pickBestStatus(occurrences.map((o) => o.verificationStatus)),
  }));
}

/**
 * STEG 5/6/8 — EN analys som avgör BÅDE status och primärval, så de två
 * ALLTID är konsistenta. Kärnregel: primär väljs ENDAST när exakt EN distinkt
 * (normaliserad) värdegrupp leder på den starkaste tillgängliga statusnivån -
 * finns två eller fler därute, väljs INGEN primär (STEG 6: "hellre visa
 * konflikt än godtyckligt välja ett värde") - ALDRIG en tyst overwrite
 * (STEG 5/8). `CONFLICT` som EXPLICIT status reserveras för den starkaste
 * nivån VERIFIED (STEG 5:s exempel: "två relevanta VERIFIERADE källor") -
 * en motsvarande dragkamp bland enbart overifierade värden rapporteras som
 * `UNVERIFIED` (fortsatt ingen primär, men inte den allvarligare etiketten).
 */
export function analyzeContactCandidates(
  candidates: readonly PersonContactCandidate[],
  currentBoardMemberId: string | null,
): ContactAnalysis {
  const candidateList = [...candidates];
  if (candidateList.length === 0) {
    return { status: 'NO_CONTACT', primary: null, candidates: candidateList };
  }

  const groups = groupByNormalizedValue(candidateList);
  const bestRank = Math.min(
    ...groups.map((g) => STATUS_RANK[g.bestStatus] ?? 2),
  );
  const leadingGroups = groups.filter(
    (g) => (STATUS_RANK[g.bestStatus] ?? 2) === bestRank,
  );

  if (leadingGroups.length > 1) {
    const status: PersonContactStatusValue =
      bestRank === 0 ? 'CONFLICT' : 'UNVERIFIED';
    return { status, primary: null, candidates: candidateList };
  }

  const winner = leadingGroups[0];
  const status: PersonContactStatusValue =
    winner.bestStatus === 'VERIFIED' ? 'VERIFIED' : 'UNVERIFIED';

  // STEG 6 tiebreak-ordning för VILKEN förekomst inom vinnargruppen som visas:
  // 1) från den aktuella styrelseraden, 2) har egen kontaktproveniens,
  // 3) senast observerad, 4) första förekomsten (deterministisk sista utväg).
  const fromCurrent = currentBoardMemberId
    ? winner.occurrences.find((o) => o.boardMemberId === currentBoardMemberId)
    : undefined;
  const withOwnProvenance = winner.occurrences.find((o) => o.method !== null);
  const mostRecent = [...winner.occurrences].sort((a, b) =>
    (b.asOf ?? '').localeCompare(a.asOf ?? ''),
  )[0];
  const chosen =
    fromCurrent ?? withOwnProvenance ?? mostRecent ?? winner.occurrences[0];

  return {
    status,
    primary: { value: chosen.value, boardMemberId: chosen.boardMemberId },
    candidates: candidateList,
  };
}

// -----------------------------------------------------------------------
// Toppnivå — bygger en komplett PersonBoardView per personKey.
// -----------------------------------------------------------------------

/**
 * STEG 2-6 sammanslaget. `REJECTED`-rader filtreras bort INNAN gruppering -
 * en avvisad rad representerar per definition inte en verklig observation
 * (samma princip som den redan befintliga `splitCurrentAndHistory()` i
 * BoardContactCard.tsx). `OUTDATED`-rader behålls (historiskt sanna, bara
 * inte längre aktuella).
 */
export function buildPersonBoardViews<T extends PersonContactSourceRow>(
  rows: readonly T[],
): PersonBoardView[] {
  const eligibleRows = rows.filter((r) => r.verificationStatus !== 'REJECTED');
  const groups = groupBoardMembersByPerson(eligibleRows);
  const views: PersonBoardView[] = [];

  for (const [personKey, personRows] of groups) {
    const current = selectCurrentBoardMemberRow(personRows);
    if (!current) continue; // kan inte hända (personRows är aldrig tom), men typsäkert

    const phoneCandidates = collectContactCandidates(personRows, 'PHONE');
    const emailCandidates = collectContactCandidates(personRows, 'EMAIL');
    const phoneAnalysis = analyzeContactCandidates(phoneCandidates, current.id);
    const emailAnalysis = analyzeContactCandidates(emailCandidates, current.id);

    views.push({
      personKey,
      name: current.name,
      currentBoardMemberId: current.id,
      currentRole: current.role,
      currentStartDate: toIsoOrNull(current.startDate),
      currentEndDate: toIsoOrNull(current.endDate),
      boardMemberIds: personRows.map((r) => r.id),
      phoneStatus: phoneAnalysis.status,
      emailStatus: emailAnalysis.status,
      primaryPhone: phoneAnalysis.primary,
      primaryEmail: emailAnalysis.primary,
      phoneCandidates: phoneAnalysis.candidates,
      emailCandidates: emailAnalysis.candidates,
    });
  }

  return views;
}
