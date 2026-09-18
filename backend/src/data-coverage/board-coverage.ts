import {
  normalizeEmailForComparison,
  normalizePhoneForComparison,
} from '../external-sources/contact-normalize';
import {
  hasBoardContactReach,
  reclassifyContactReach,
} from '../external-sources/board-contactability';
import {
  BrfContactCategory,
  VerificationStatus,
} from '../../generated/prisma/client';

/**
 * BRF-040A: styrelse-/kontakttäckning per kommun. Ren read-model, samma
 * princip som document-coverage.ts (DEL 15 där) - beräknas UTESLUTANDE
 * från redan hämtade BoardMember-/BrfContact-rader, ingen ny lagring.
 *
 * SCOPE (DEL 7 - datainventering, viktigt beslut): "aktuell styrelse" =
 * `BoardMember`-rader med `documentId === null` (samma etablerade
 * definition som brf-completeness.ts:s computeKontakt() redan använder för
 * "aktuell webbstyrelse", till skillnad från `documentId != null` som är
 * en HISTORISK styrelse enligt en specifik årsredovisning). Styrelsefynd
 * extraherade ur årsredovisningar räknas ALDRIG in här - de beskriver ett
 * förflutet år, inte "just nu".
 *
 * BRF-047 DEL 7-8: UPPDATERAT datafynd - kommentaren nedan beskrev
 * databasens innehåll 2026-08-25, INNAN BRF-046:s webbdiscoverypilot och
 * BRF-047:s parserfix/precisionsstädning gav BÅDE riktiga person-
 * samlokaliserade BoardMember.email/phone-värden OCH (potentiellt)
 * BOARD_ROLE-kategoriserade BrfContact-rader. Två uppdateringar därför:
 * 1) alla mått filtreras nu till AKTUELLA rader (`verificationStatus` in
 *    UNVERIFIED/VERIFIED) - ett REJECTED/OUTDATED-fynd (t.ex. en rad som
 *    parserfixen i DEL 2 gjorde inaktuell via en omkörning) ska aldrig
 *    synas som "täckning". 2) en ny sammansatt "kontaktväg till
 *    styrelsen"-familj av mått (`brfWithAnyContactReach` m.fl.) återanvänder
 *    `board-contactability.ts` (DEL 5-6) - person-e-post/telefon ELLER en
 *    BOARD_ROLE-kontakt räknas, en ren BRF_GENERAL-brevlåda gör det
 *    MEDVETET inte (samma "aldrig ogrundat BRF_GENERAL"-princip).
 *
 * (Historik, ej längre aktuellt: en inventering 2026-08-25 visade att INGEN
 * BoardMember-rad då hade email/phone och att ingen BOARD_ROLE-BrfContact
 * fanns - se DOKUMENTATION.md för den tidigare, nu inaktuella, 0-siffran.)
 */

export interface BoardCoverageMemberInput {
  brfId: string;
  name: string;
  role: string;
  email: string | null;
  phone: string | null;
  verificationStatus: VerificationStatus;
}

export interface BoardCoverageContactInput {
  brfId: string;
  category: BrfContactCategory;
  email: string | null;
  verificationStatus: VerificationStatus;
}

export interface BoardCoverageBrfInput {
  id: string;
  name: string;
  municipality: string | null;
}

const ACTIVE_STATUSES: VerificationStatus[] = [
  VerificationStatus.UNVERIFIED,
  VerificationStatus.VERIFIED,
];
function isActive(status: VerificationStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/** Räknas ENDAST som en verklig kontaktuppgift om den, trimmad, är icke-tom (DEL 7 - inga tomsträngar/whitespace observerade i data, men skyddet kostar inget). */
function hasRealValue(value: string | null): boolean {
  return value !== null && value.trim().length > 0;
}

export interface BrfBoardFacts {
  brfId: string;
  hasBoardMember: boolean;
  memberCount: number;
  hasChairperson: boolean;
  chairpersonName: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  chairpersonHasEmail: boolean;
  chairpersonHasPhone: boolean;
  /** Normaliserade (se contact-normalize.ts), unika e-postadresser för DENNA BRF - underlag för de globala unika-räknarna. */
  normalizedEmails: string[];
  normalizedPhones: string[];
  /** BRF-047 DEL 7-8: se board-contactability.ts - en AKTUELL BOARD_ROLE-BrfContact (t.ex. "styrelsen@brf.se"), oavsett om någon namngiven person också har egen kontaktuppgift. */
  hasBoardRoleContact: boolean;
  /** Sammansatt "kontaktväg till styrelsen" - person-e-post/telefon ELLER en BOARD_ROLE-kontakt. Aldrig sant enbart av en BRF_GENERAL-brevlåda. */
  hasAnyContactReach: boolean;
}

/**
 * En rad per BRF (`brfId`), oavsett antal styrelsemedlemmar/kontakter.
 * `contacts` är valfritt (default `[]`) - befintliga anrop utan kontakt-
 * data (t.ex. äldre tester) fortsätter fungera oförändrat för alla mått
 * UTOM `hasBoardRoleContact`/`hasAnyContactReach` (som då bara speglar
 * person-kontakt, exakt som innan BRF-047).
 */
export function computeBrfBoardFacts(
  brfs: BoardCoverageBrfInput[],
  members: BoardCoverageMemberInput[],
  contacts: BoardCoverageContactInput[] = [],
): Map<string, BrfBoardFacts> {
  const membersByBrf = new Map<string, BoardCoverageMemberInput[]>();
  for (const m of members) {
    if (!isActive(m.verificationStatus)) continue;
    const list = membersByBrf.get(m.brfId) ?? [];
    list.push(m);
    membersByBrf.set(m.brfId, list);
  }
  const contactsByBrf = new Map<string, BoardCoverageContactInput[]>();
  for (const c of contacts) {
    if (!isActive(c.verificationStatus)) continue;
    const list = contactsByBrf.get(c.brfId) ?? [];
    list.push(c);
    contactsByBrf.set(c.brfId, list);
  }

  const result = new Map<string, BrfBoardFacts>();
  for (const brf of brfs) {
    const brfMembers = membersByBrf.get(brf.id) ?? [];
    const brfContacts = contactsByBrf.get(brf.id) ?? [];
    const chairpersons = brfMembers.filter((m) => m.role === 'ORDFORANDE');
    const chairperson = chairpersons[0];

    const emailSet = new Set<string>();
    const phoneSet = new Set<string>();
    for (const m of brfMembers) {
      if (hasRealValue(m.email))
        emailSet.add(normalizeEmailForComparison(m.email as string));
      if (hasRealValue(m.phone))
        phoneSet.add(normalizePhoneForComparison(m.phone as string));
    }

    const hasBoardRoleContact = brfContacts.some(
      (c) => reclassifyContactReach(c) === 'BOARD_ROLE',
    );
    // Redan filtrerade (aktiva) listor ovan - hasBoardContactReach() gör
    // sin egen statusfiltrering också, men den är no-op här eftersom
    // inaktiva rader redan sorterats bort in i membersByBrf/contactsByBrf.
    const hasAnyContactReach = hasBoardContactReach({
      boardMembers: brfMembers,
      brfContacts,
    });

    result.set(brf.id, {
      brfId: brf.id,
      hasBoardMember: brfMembers.length > 0,
      memberCount: brfMembers.length,
      hasChairperson: chairperson !== undefined,
      chairpersonName: chairperson?.name ?? null,
      hasEmail: emailSet.size > 0,
      hasPhone: phoneSet.size > 0,
      chairpersonHasEmail: chairpersons.some((m) => hasRealValue(m.email)),
      chairpersonHasPhone: chairpersons.some((m) => hasRealValue(m.phone)),
      normalizedEmails: [...emailSet],
      normalizedPhones: [...phoneSet],
      hasBoardRoleContact,
      hasAnyContactReach,
    });
  }
  return result;
}

export interface MunicipalityBoardCoverageSummary {
  municipality: string;
  brfTotal: number;
  brfWithBoardMember: number;
  brfWithChairperson: number;
  brfWithEmail: number;
  brfWithPhone: number;
  brfWithBothEmailAndPhone: number;
  brfMissingEmail: number;
  brfMissingPhone: number;
  brfMissingAnyContact: number;
  /** DEL 5: SKILT mått från BRF-täckningen ovan - antal DISTINKTA e-postadresser/telefonnummer inom kommunen, inte antal BRF:er. */
  uniqueEmailCount: number;
  uniquePhoneCount: number;
  chairpersonWithEmail: number;
  chairpersonWithPhone: number;
  chairpersonWithBoth: number;
  chairpersonMissingContact: number;
  /** BRF-047 DEL 7-8: se BrfBoardFacts - EN AKTUELL BOARD_ROLE-kontakt (t.ex. "styrelsen@brf.se"). */
  brfWithBoardRoleContact: number;
  /** Sammansatt: person-e-post/telefon ELLER BOARD_ROLE - aldrig enbart BRF_GENERAL. */
  brfWithAnyContactReach: number;
  brfMissingAnyContactReach: number;
}

export function computeMunicipalityBoardCoverageSummaries(input: {
  brfs: BoardCoverageBrfInput[];
  members: BoardCoverageMemberInput[];
  contacts?: BoardCoverageContactInput[];
}): MunicipalityBoardCoverageSummary[] {
  const facts = computeBrfBoardFacts(input.brfs, input.members, input.contacts);
  const municipalityByBrfId = new Map<string, string>();
  const brfIdsByMunicipality = new Map<string, Set<string>>();
  for (const brf of input.brfs) {
    const municipality = brf.municipality ?? 'Okänd kommun';
    municipalityByBrfId.set(brf.id, municipality);
    if (!brfIdsByMunicipality.has(municipality)) {
      brfIdsByMunicipality.set(municipality, new Set());
    }
    brfIdsByMunicipality.get(municipality)!.add(brf.id);
  }

  const municipalities = [...brfIdsByMunicipality.keys()].sort((a, b) =>
    a.localeCompare(b, 'sv'),
  );

  return municipalities.map((municipality) => {
    const brfIds = brfIdsByMunicipality.get(municipality)!;
    const brfTotal = brfIds.size;

    let brfWithBoardMember = 0;
    let brfWithChairperson = 0;
    let brfWithEmail = 0;
    let brfWithPhone = 0;
    let brfWithBoth = 0;
    let brfWithAnyContact = 0;
    let chairpersonWithEmail = 0;
    let chairpersonWithPhone = 0;
    let chairpersonWithBoth = 0;
    let chairpersonMissingContact = 0;
    let brfWithBoardRoleContact = 0;
    let brfWithAnyContactReach = 0;
    const uniqueEmails = new Set<string>();
    const uniquePhones = new Set<string>();

    for (const brfId of brfIds) {
      const f = facts.get(brfId);
      if (!f) continue;
      if (f.hasBoardMember) brfWithBoardMember++;
      if (f.hasChairperson) brfWithChairperson++;
      if (f.hasEmail) brfWithEmail++;
      if (f.hasPhone) brfWithPhone++;
      if (f.hasEmail && f.hasPhone) brfWithBoth++;
      if (f.hasEmail || f.hasPhone) brfWithAnyContact++;
      if (f.hasBoardRoleContact) brfWithBoardRoleContact++;
      if (f.hasAnyContactReach) brfWithAnyContactReach++;
      if (f.hasChairperson) {
        if (f.chairpersonHasEmail) chairpersonWithEmail++;
        if (f.chairpersonHasPhone) chairpersonWithPhone++;
        if (f.chairpersonHasEmail && f.chairpersonHasPhone)
          chairpersonWithBoth++;
        if (!f.chairpersonHasEmail && !f.chairpersonHasPhone)
          chairpersonMissingContact++;
      }
      for (const e of f.normalizedEmails) uniqueEmails.add(e);
      for (const p of f.normalizedPhones) uniquePhones.add(p);
    }

    return {
      municipality,
      brfTotal,
      brfWithBoardMember,
      brfWithChairperson,
      brfWithEmail,
      brfWithPhone,
      brfWithBothEmailAndPhone: brfWithBoth,
      brfMissingEmail: brfTotal - brfWithEmail,
      brfMissingPhone: brfTotal - brfWithPhone,
      brfMissingAnyContact: brfTotal - brfWithAnyContact,
      uniqueEmailCount: uniqueEmails.size,
      uniquePhoneCount: uniquePhones.size,
      chairpersonWithEmail,
      chairpersonWithPhone,
      chairpersonWithBoth,
      chairpersonMissingContact,
      brfWithBoardRoleContact,
      brfWithAnyContactReach,
      brfMissingAnyContactReach: brfTotal - brfWithAnyContactReach,
    };
  });
}

export type BoardDrillDownFilter =
  | 'all'
  | 'hasBoardMember'
  | 'missingBoardMember'
  | 'hasChairperson'
  | 'missingChairperson'
  | 'hasEmail'
  | 'missingEmail'
  | 'hasPhone'
  | 'missingPhone'
  | 'hasBothEmailAndPhone'
  | 'missingAnyContact'
  | 'chairpersonHasEmail'
  | 'chairpersonHasPhone'
  | 'chairpersonHasBoth'
  | 'chairpersonMissingContact'
  | 'hasBoardRoleContact'
  | 'hasAnyContactReach'
  | 'missingAnyContactReach';

export const BOARD_DRILL_DOWN_FILTERS: BoardDrillDownFilter[] = [
  'all',
  'hasBoardMember',
  'missingBoardMember',
  'hasChairperson',
  'missingChairperson',
  'hasEmail',
  'missingEmail',
  'hasPhone',
  'missingPhone',
  'hasBothEmailAndPhone',
  'missingAnyContact',
  'chairpersonHasEmail',
  'chairpersonHasPhone',
  'chairpersonHasBoth',
  'chairpersonMissingContact',
  'hasBoardRoleContact',
  'hasAnyContactReach',
  'missingAnyContactReach',
];

function matchesBoardFilter(
  f: BrfBoardFacts,
  filter: BoardDrillDownFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'hasBoardMember':
      return f.hasBoardMember;
    case 'missingBoardMember':
      return !f.hasBoardMember;
    case 'hasChairperson':
      return f.hasChairperson;
    case 'missingChairperson':
      return !f.hasChairperson;
    case 'hasEmail':
      return f.hasEmail;
    case 'missingEmail':
      return !f.hasEmail;
    case 'hasPhone':
      return f.hasPhone;
    case 'missingPhone':
      return !f.hasPhone;
    case 'hasBothEmailAndPhone':
      return f.hasEmail && f.hasPhone;
    case 'missingAnyContact':
      return !f.hasEmail && !f.hasPhone;
    case 'chairpersonHasEmail':
      return f.hasChairperson && f.chairpersonHasEmail;
    case 'chairpersonHasPhone':
      return f.hasChairperson && f.chairpersonHasPhone;
    case 'chairpersonHasBoth':
      return f.hasChairperson && f.chairpersonHasEmail && f.chairpersonHasPhone;
    case 'chairpersonMissingContact':
      return (
        f.hasChairperson && !f.chairpersonHasEmail && !f.chairpersonHasPhone
      );
    case 'hasBoardRoleContact':
      return f.hasBoardRoleContact;
    case 'hasAnyContactReach':
      return f.hasAnyContactReach;
    case 'missingAnyContactReach':
      return !f.hasAnyContactReach;
  }
}

export interface BrfBoardCoverageRow {
  id: string;
  name: string;
  municipality: string | null;
  memberCount: number;
  chairpersonName: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  hasBoardRoleContact: boolean;
  hasAnyContactReach: boolean;
}

/**
 * DEL 8/12: drill-down - EXAKT de BRF:er (i angiven kommun) som matchar
 * angivet filter. Ren funktion (samma indata som summary-beräkningen ovan)
 * - se BoardCoverageService för den (billiga, kommunskopade) frågan.
 */
export function computeBrfBoardCoverageRows(input: {
  brfs: BoardCoverageBrfInput[];
  members: BoardCoverageMemberInput[];
  contacts?: BoardCoverageContactInput[];
  filter: BoardDrillDownFilter;
}): BrfBoardCoverageRow[] {
  const facts = computeBrfBoardFacts(input.brfs, input.members, input.contacts);

  const rows: BrfBoardCoverageRow[] = [];
  for (const brf of input.brfs) {
    const f = facts.get(brf.id);
    if (!f || !matchesBoardFilter(f, input.filter)) continue;
    rows.push({
      id: brf.id,
      name: brf.name,
      municipality: brf.municipality,
      memberCount: f.memberCount,
      chairpersonName: f.chairpersonName,
      hasEmail: f.hasEmail,
      hasPhone: f.hasPhone,
      hasBoardRoleContact: f.hasBoardRoleContact,
      hasAnyContactReach: f.hasAnyContactReach,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}
