import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-address/physical-identity-persistence.service';
import { getPhysicalIdentityVerificationMode } from '../physical-address/physical-identity-verification-mode';
import type {
  PhysicalIdentityAddress,
  PhysicalIdentityBuilding,
  PhysicalIdentityProperty,
  PhysicalIdentityStatus,
} from '../physical-address/physical-identity-types';

/**
 * BRF-141 — External Register Data Workspace. En REN läsvy över data som
 * redan finns lagrad från tre externa register (Bolagsverket/SCB/
 * Lantmäteriet). Gör ALDRIG ett externt nätverksanrop, skriver ALDRIG,
 * återanvänder `PhysicalIdentityPersistenceService.getStored()` rakt av
 * istället för att duplicera Lantmäteriet-läslogiken.
 *
 * VIKTIGASTE REGELN (§11 i sprintuppdraget): en registrerad/postal adress
 * (Bolagsverket/Brf) och en fysisk byggnadsadress (Lantmäteriet) är
 * principiellt olika typer och jämförs ALDRIG mot varandra i
 * `comparison`-sektionen — de flaggas alltid `EJ_JAMFORBART` om det
 * försöks. Endast Brf<->Bolagsverket (båda korrespondens-/postadresser,
 * samma typ) jämförs faktiskt.
 */

export type RegisterComparisonOutcome =
  | 'OVERENSSTAMMER'
  | 'AVVIKER'
  | 'EJ_JAMFORBART'
  | 'SAKNAS';

export interface BrfRegisterDataResponse {
  canonical: {
    organisationNumber: string | null;
    name: string;
    municipality: string | null;
    correspondenceAddress: string | null;
  };
  bolagsverket: {
    status: 'AVAILABLE' | 'NOT_AVAILABLE';
    data: {
      organisationNumber: string;
      name: string | null;
      organisationForm: string | null;
      organisationStatus: string | null;
      correspondenceCareOf: string | null;
      correspondenceStreet: string | null;
      correspondencePostalCode: string | null;
      correspondencePostalCity: string | null;
      registeredAt: string | null;
      fetchedAt: string;
    } | null;
  };
  scb: {
    status:
      | 'MATCHED'
      | 'NO_BRF'
      | 'MUNICIPALITY_CONFLICT'
      | 'DUPLICATE_ORG_NUMBER'
      | 'NOT_AVAILABLE';
    data: {
      organisationNumber: string;
      scbName: string;
      municipalityCode: string | null;
      municipalityName: string | null;
      phoneStatus: string;
      phoneValidity: string | null;
      emailStatus: string;
      emailValidity: string | null;
      fetchedAt: string;
    } | null;
  };
  lantmateriet: {
    status: PhysicalIdentityStatus;
    verificationMode: 'ADDRESS_BASED' | 'REGISTER_UNIT_BASED' | 'UNKNOWN';
    primaryAddress: PhysicalIdentityAddress | null;
    properties: PhysicalIdentityProperty[];
    buildings: PhysicalIdentityBuilding[];
    addresses: PhysicalIdentityAddress[];
    provenance: {
      addressSource: string;
      propertySource: string | null;
      buildingSource: string | null;
      firstVerifiedAt: string | null;
      lastVerifiedAt: string | null;
    };
  };
  comparison: {
    organisationNumber: RegisterComparisonOutcome;
    name: RegisterComparisonOutcome;
    municipality: RegisterComparisonOutcome;
    correspondenceAddress: RegisterComparisonOutcome;
  };
}

/** Whitespace-/case-normaliserad strängjämförelse — ALDRIG fuzzy. */
function normalize(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim().replace(/\s+/g, ' ').toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Jämför ett värde från upp till tre källor. `EJ_JAMFORBART` används ALDRIG
 * här — det är reserverat för principiellt olika datatyper (adresstyper),
 * inte "vi har bara en källa". Se `compareCorrespondenceAddress()` för den
 * enda platsen `EJ_JAMFORBART` faktiskt kan uppstå.
 */
function compareValues(
  ...values: (string | null | undefined)[]
): RegisterComparisonOutcome {
  const present = values.map(normalize).filter((v): v is string => v != null);
  if (present.length === 0) return 'SAKNAS';
  if (present.length === 1) return 'SAKNAS';
  const distinct = new Set(present);
  return distinct.size === 1 ? 'OVERENSSTAMMER' : 'AVVIKER';
}

function formatAddress(
  street: string | null | undefined,
  postalCode: string | null | undefined,
  city: string | null | undefined,
): string | null {
  const parts = [street, [postalCode, city].filter(Boolean).join(' ')].filter(
    (p) => p && p.trim().length > 0,
  );
  return parts.length > 0 ? parts.join(', ') : null;
}

@Injectable()
export class BrfRegisterDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly physicalIdentity: PhysicalIdentityPersistenceService,
  ) {}

  async getRegisterData(brfId: string): Promise<BrfRegisterDataResponse> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        organisationNumber: true,
        name: true,
        municipality: true,
        correspondenceCareOf: true,
        correspondenceStreet: true,
        correspondencePostalCode: true,
        correspondencePostalCity: true,
      },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const [bolagsverket, latestScbItem, identity, storedAddress] =
      await Promise.all([
        this.prisma.bolagsverketOrganisation.findUnique({
          where: { brfId },
          select: {
            organisationNumber: true,
            name: true,
            organisationForm: true,
            status: true,
            correspondenceCareOf: true,
            correspondenceStreet: true,
            correspondencePostalCode: true,
            correspondencePostalCity: true,
            registeredAt: true,
            fetchedAt: true,
          },
        }),
        this.prisma.scbContactPreviewItem.findFirst({
          where: { brfId },
          orderBy: { createdAt: 'desc' },
          select: {
            organisationNumber: true,
            scbName: true,
            matchStatus: true,
            phoneStatus: true,
            phoneValidity: true,
            emailStatus: true,
            emailValidity: true,
            createdAt: true,
            run: { select: { municipalityCode: true, municipalityName: true } },
          },
        }),
        this.physicalIdentity.getStored(brfId),
        // Read-only, ingen extra logik — `getStored()`s egen mappning
        // exponerar inte `firstVerifiedAt` i det publika `PhysicalIdentity`-
        // svaret (se physical-identity-persistence.service.ts), så det läses
        // separat här. Fortfarande 0 externa nätverksanrop.
        this.prisma.brfPhysicalAddress.findUnique({
          where: { brfId },
          select: { firstVerifiedAt: true },
        }),
      ]);

    const bolagsverketFormatted = bolagsverket
      ? {
          organisationNumber: bolagsverket.organisationNumber,
          name: bolagsverket.name,
          organisationForm: bolagsverket.organisationForm,
          organisationStatus: bolagsverket.status,
          correspondenceCareOf: bolagsverket.correspondenceCareOf,
          correspondenceStreet: bolagsverket.correspondenceStreet,
          correspondencePostalCode: bolagsverket.correspondencePostalCode,
          correspondencePostalCity: bolagsverket.correspondencePostalCity,
          registeredAt: bolagsverket.registeredAt?.toISOString() ?? null,
          fetchedAt: bolagsverket.fetchedAt.toISOString(),
        }
      : null;

    const scbFormatted = latestScbItem
      ? {
          organisationNumber: latestScbItem.organisationNumber,
          scbName: latestScbItem.scbName,
          municipalityCode: latestScbItem.run?.municipalityCode ?? null,
          municipalityName: latestScbItem.run?.municipalityName ?? null,
          phoneStatus: latestScbItem.phoneStatus,
          phoneValidity: latestScbItem.phoneValidity,
          emailStatus: latestScbItem.emailStatus,
          emailValidity: latestScbItem.emailValidity,
          fetchedAt: latestScbItem.createdAt.toISOString(),
        }
      : null;
    // §STEG 6: `matchStatus` är null endast för legacy-rader från före
    // SCB-BRF-146 — eftersom vi filtrerat på `brfId` (aldrig satt för
    // NO_BRF/DUPLICATE_ORG_NUMBER) var en sådan legacy-rad alltid en
    // faktisk match, se schema.prisma-kommentaren på ScbContactPreviewItem.
    const scbStatus = latestScbItem
      ? ((latestScbItem.matchStatus ?? 'MATCHED') as
          | 'MATCHED'
          | 'NO_BRF'
          | 'MUNICIPALITY_CONFLICT'
          | 'DUPLICATE_ORG_NUMBER')
      : 'NOT_AVAILABLE';

    const canonicalCorrespondenceAddress = formatAddress(
      brf.correspondenceStreet,
      brf.correspondencePostalCode,
      brf.correspondencePostalCity,
    );

    const verificationMode = getPhysicalIdentityVerificationMode(identity);

    return {
      canonical: {
        organisationNumber: brf.organisationNumber,
        name: brf.name,
        municipality: brf.municipality,
        correspondenceAddress: canonicalCorrespondenceAddress,
      },
      bolagsverket: {
        status: bolagsverket ? 'AVAILABLE' : 'NOT_AVAILABLE',
        data: bolagsverketFormatted,
      },
      scb: {
        status: scbStatus,
        data: scbFormatted,
      },
      lantmateriet: {
        status: identity.status,
        verificationMode,
        primaryAddress: identity.primaryAddress,
        properties: identity.properties,
        buildings: identity.buildings,
        addresses: identity.addresses,
        provenance: {
          addressSource: identity.provenance.addressSource,
          propertySource: identity.provenance.propertySource,
          buildingSource: identity.provenance.buildingSource,
          firstVerifiedAt: storedAddress?.firstVerifiedAt?.toISOString() ?? null,
          lastVerifiedAt:
            identity.status === 'VERIFIED' ? identity.provenance.resolvedAt : null,
        },
      },
      comparison: {
        organisationNumber: compareValues(
          brf.organisationNumber,
          bolagsverket?.organisationNumber,
          latestScbItem?.organisationNumber,
        ),
        name: compareValues(brf.name, bolagsverket?.name, latestScbItem?.scbName),
        municipality: compareValues(
          brf.municipality,
          latestScbItem?.run?.municipalityName,
        ),
        // §11 — jämförs ENDAST mot Bolagsverket (samma adresstyp). Lantmäteriets
        // fysiska adress deltar ALDRIG i denna jämförelse.
        correspondenceAddress: compareValues(
          canonicalCorrespondenceAddress,
          formatAddress(
            bolagsverket?.correspondenceStreet,
            bolagsverket?.correspondencePostalCode,
            bolagsverket?.correspondencePostalCity,
          ),
        ),
      },
    };
  }
}
