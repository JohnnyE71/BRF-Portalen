import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';

/**
 * BRF-005C: den minimala formen av en LAGRAD `BolagsverketOrganisation`-rad
 * som behövs för att mappa tillbaka till samma DTO-form som
 * `compareBrfWithBolagsverket()` (diff/) och `APPLICABLE_FIELDS` (apply/)
 * redan använder - så BÅDA kan återanvändas OFÖRÄNDRADE oavsett om `remote`
 * kommer från en färsk hämtning eller en lagrad snapshot.
 */
export interface StoredBolagsverketOrganisation {
  organisationNumber: string;
  name: string | null;
  organisationForm: string | null;
  status: string | null;
  businessDescription: string | null;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  registeredAt: Date | null;
}

/**
 * Mappar en lagrad snapshot-rad till samma `BolagsverketOrganisation`-DTO
 * som en färsk Bolagsverket-hämtning ger. `rawOrganisationNumber` sätts
 * alltid till samma värde som `organisationNumber` - GARANTERAT identiskt
 * med den lokala BRF:ens org.nr, eftersom import (se
 * `bolagsverket-organisation-import.service.ts`) VÄGRAR skriva en snapshot
 * vid identitetskonflikt. Ingen ny identitetskontroll görs alltså här.
 *
 * `raw` är avsiktligt tom - snapshoten lagrar bara normaliserade fält (se
 * schema.prisma), fullständig rådata finns i Source/SourceReference för den
 * hämtning som skapade/senast uppdaterade snapshoten.
 */
export function snapshotToOrganisationDto(
  row: StoredBolagsverketOrganisation,
): BolagsverketOrganisation {
  return {
    organisationNumber: row.organisationNumber,
    rawOrganisationNumber: row.organisationNumber,
    name: row.name,
    organisationForm: row.organisationForm,
    status: row.status,
    registrationDate: row.registeredAt
      ? row.registeredAt.toISOString().slice(0, 10)
      : null,
    careOf: row.correspondenceCareOf,
    street: row.correspondenceStreet,
    postalCode: row.correspondencePostalCode,
    postalCity: row.correspondencePostalCity,
    // Bolagsverket levererar aldrig kommun - se mapping/organisation-mapper.ts.
    municipality: null,
    businessDescription: row.businessDescription,
    raw: {},
  };
}
