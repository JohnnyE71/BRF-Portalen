import {
  BrfContactCategory,
  VerificationStatus,
} from '../../generated/prisma/client';
import { classifyEmailAddress } from './contact-classification';

/**
 * BRF-047 DEL 5-6: rapporteringsnivåns kontakttaxonomi - INGEN ny databas-
 * modell/enum (sprintuppdraget säger uttryckligen "återanvänd befintlig
 * modell"; en ny kontaktmodell är ett uttryckligt STOPPVILLKOR). Bygger
 * ISTÄLLET vidare på den redan lagrade `BrfContactCategory`
 * (BRF_GENERAL/BOARD_ROLE/MANAGING_AGENT, BRF-021C) och BoardMembers
 * person-samlokaliserade email/phone (BRF-021C DEL 8).
 *
 * `BRF_GENERAL` i databasen är i praktiken TVÅ olika saker som råkar dela
 * lagringskategori (se board-contact.service.ts's classifyPageContacts):
 * antingen en BEKRÄFTAT allmän brevlåda (klassificerad "GENERAL" av
 * classifyEmailAddress, t.ex. "info@brf.se") ELLER en kontakt som varken
 * kunde knytas till en roll eller bekräftas allmän ("UNCLASSIFIED") och
 * som DEFAULTADES till BRF_GENERAL enbart för att den måste lagras
 * någonstans. Den skillnaden är relevant för rapportering (en bekräftad
 * allmän brevlåda säger något annat om föreningen än en okänd kontakt) men
 * var tidigare osynlig efter lagring. `reclassifyContactReach` återskapar
 * distinktionen genom att köra OM samma deterministiska `classifyEmailAddress`
 * på den redan lagrade e-postadressen - ingen ny gissning, samma regel som
 * redan avgjorde lagringskategorin en gång.
 *
 * Ett rent telefonnummer kan INTE omklassificeras i efterhand (ingen
 * `nearbyText` sparas kvar efter lagring, se classifyPhoneByNearbyText) -
 * då behålls den redan lagrade kategorin oförändrad (ingen ny gissning här
 * heller).
 */
export type ContactReachCategory = 'BOARD_ROLE' | 'BRF_GENERAL' | 'OTHER';

export function reclassifyContactReach(contact: {
  category: BrfContactCategory;
  email: string | null;
}): ContactReachCategory {
  if (contact.category === BrfContactCategory.MANAGING_AGENT) {
    // Förvaltaren är INTE styrelsen - räknas aldrig som en väg till den.
    return 'OTHER';
  }
  if (contact.category === BrfContactCategory.BOARD_ROLE) {
    return 'BOARD_ROLE';
  }
  // category === BRF_GENERAL - avgör om det var en BEKRÄFTAT allmän
  // brevlåda eller bara en lagringsdefault för en okänd adress.
  if (contact.email) {
    const reclassified = classifyEmailAddress(contact.email);
    if (reclassified.category === 'UNCLASSIFIED') return 'OTHER';
    if (reclassified.category === 'ROLE') return 'BOARD_ROLE';
    return 'BRF_GENERAL';
  }
  // Rent telefonnummer utan e-post - ingen efterhandsomklassificering möjlig.
  return 'BRF_GENERAL';
}

const ACTIVE_STATUSES: VerificationStatus[] = [
  VerificationStatus.UNVERIFIED,
  VerificationStatus.VERIFIED,
];

/**
 * "BRF med kontaktväg till styrelsen" (DEL 6): SANT endast om minst EN av
 * följande föreligger, aldrig gissat:
 * 1) en AKTUELL (ej REJECTED/OUTDATED) styrelsemedlem har en person-
 *    samlokaliserad e-post ELLER telefon (BRF-021C DEL 8), eller
 * 2) en AKTUELL BrfContact omklassificeras (se ovan) som BOARD_ROLE.
 * En BEKRÄFTAT allmän brevlåda (BRF_GENERAL) räcker MEDVETET inte -
 * sprintuppdraget är uttryckligt: "aldrig ogrundat BRF_GENERAL" (en
 * allmän brevlåda är inte bevisligen en väg TILL styrelsen specifikt).
 */
export function hasBoardContactReach(input: {
  boardMembers: {
    verificationStatus: VerificationStatus;
    email: string | null;
    phone: string | null;
  }[];
  brfContacts: {
    verificationStatus: VerificationStatus;
    category: BrfContactCategory;
    email: string | null;
  }[];
}): boolean {
  const hasPersonContact = input.boardMembers.some(
    (m) =>
      ACTIVE_STATUSES.includes(m.verificationStatus) &&
      (m.email !== null || m.phone !== null),
  );
  if (hasPersonContact) return true;

  return input.brfContacts.some(
    (c) =>
      ACTIVE_STATUSES.includes(c.verificationStatus) &&
      reclassifyContactReach(c) === 'BOARD_ROLE',
  );
}
