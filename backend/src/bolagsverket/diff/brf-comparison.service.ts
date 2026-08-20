import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';
import { orgNumbersMatch } from '../../document-discovery/providers/org-number-match';
import { BrfComparisonResult, compareField } from './brf-comparison.types';

/** Minimal, endast-läsande vy av de lokala Brf-fält som kan jämföras. */
export interface BrfForComparison {
  id: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  /** ISO-datum (YYYY-MM-DD) eller null. */
  registeredAt: string | null;
  organisationForm: string | null;
  status: string | null;
  businessDescription: string | null;
}

/**
 * Ren diff-funktion - gör INGA nätverksanrop och skriver INGET till
 * databasen (krav #8). Jämför en redan hämtad `BolagsverketOrganisation`
 * mot en lokal Brf. OBS: `correspondence*`-fälten är BRF:ens
 * KORRESPONDENSADRESS (ofta en förvaltares adress), inte fastighetens
 * fysiska adress - se Brf-modellens egen kommentar i schema.prisma. Samma
 * försiktighet gäller Bolagsverkets postadress-fält, som jämförs mot
 * korrespondensadressen, inte mot en (obefintlig) fastighetsadressmodell.
 */
export function compareBrfWithBolagsverket(
  local: BrfForComparison,
  remote: BolagsverketOrganisation,
): BrfComparisonResult {
  const identityConflict =
    remote.rawOrganisationNumber !== null &&
    !orgNumbersMatch(local.organisationNumber, remote.rawOrganisationNumber);

  const fields = identityConflict
    ? []
    : [
        compareField('name', local.name, remote.name),
        compareField('municipality', local.municipality, remote.municipality),
        compareField(
          'correspondenceCareOf',
          local.correspondenceCareOf,
          remote.careOf,
        ),
        compareField(
          'correspondenceStreet',
          local.correspondenceStreet,
          remote.street,
        ),
        compareField(
          'correspondencePostalCode',
          local.correspondencePostalCode,
          remote.postalCode,
        ),
        compareField(
          'correspondencePostalCity',
          local.correspondencePostalCity,
          remote.postalCity,
        ),
        compareField(
          'registeredAt',
          local.registeredAt,
          remote.registrationDate,
        ),
        // BUGGFIX (upptäckt vid produktionsverifiering av apply, org.nr
        // 757201-7684): dessa tre läste tidigare ALLTID `null` som lokalt
        // värde, oavsett vad som faktiskt stod i Brf-raden - vilket gjorde
        // att ett fält som just applicerats aldrig kunde bli SAME vid en
        // efterföljande jämförelse. Kolumnerna har funnits på Brf sedan
        // Sprint 1 (organisation_form/status/business_description) men
        // lästes aldrig här.
        compareField(
          'organisationForm',
          local.organisationForm,
          remote.organisationForm,
        ),
        compareField('status', local.status, remote.status),
        compareField(
          'businessDescription',
          local.businessDescription,
          remote.businessDescription,
        ),
      ];

  return {
    brfId: local.id,
    brfName: local.name,
    localOrganisationNumber: local.organisationNumber,
    queriedOrganisationNumber: remote.organisationNumber,
    identityConflict,
    fields,
  };
}
