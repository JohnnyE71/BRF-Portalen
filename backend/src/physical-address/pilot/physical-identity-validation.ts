/**
 * BRF-117C — read-only valideringskörning: bevisar att BRF-117B:s kedja är
 * GENERELL, inte bara byggd för Dalen nr 26. Återanvänder EXAKT samma
 * produktionskod som `PhysicalAddressService`/`PhysicalIdentityService`
 * (`buildAddressInputs`, `resolvePhysicalAddress`, `buildPhysicalIdentity`)
 * - ingen egen, parallell resolveringslogik.
 *
 * Ligger MEDVETET i en egen, icke-körbar modul (BRF-084A) - ingen
 * top-level-exekvering här.
 *
 * Gör ENDAST läsande Prisma-anrop (Brf, BolagsverketOrganisation). Skriver
 * aldrig något.
 */
import { PrismaClient } from '../../../generated/prisma/client';
import {
  buildAddressInputs,
  PhysicalAddressReadModel,
} from '../physical-address.service';
import { LantmaterietAddressLookup } from '../lantmateriet-address-lookup';
import { LantmaterietPropertyLookup } from '../lantmateriet-property-lookup';
import { resolvePhysicalAddress } from '../physical-address-resolver';
import { buildPhysicalIdentity } from '../physical-identity-resolver';
import { PhysicalIdentity } from '../physical-identity-types';

export interface ValidationCase {
  /** Vilken sprint-kategori (A-G) fallet är avsett att täcka, för rapportering. */
  label: string;
  brfId: string;
}

export interface ValidationResult {
  label: string;
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  localAddress: { careOf: string | null; street: string | null } | null;
  snapshotAddress: { careOf: string | null; street: string | null } | null;
  identity: PhysicalIdentity;
  addressStatus: string;
  addressNotes: string[];
  addressConflicts: string[];
}

async function readModel(
  prisma: PrismaClient,
  brfId: string,
): Promise<
  PhysicalAddressReadModel & { name: string; organisationNumber: string | null }
> {
  const brf = await prisma.brf.findUniqueOrThrow({
    where: { id: brfId },
    select: {
      id: true,
      name: true,
      organisationNumber: true,
      correspondenceCareOf: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
      correspondencePostalCity: true,
      updatedAt: true,
      managingAgentId: true,
      municipality: true,
    },
  });
  const snapshot = await prisma.bolagsverketOrganisation.findUnique({
    where: { brfId },
    select: {
      id: true,
      correspondenceCareOf: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
      correspondencePostalCity: true,
      fetchedAt: true,
    },
  });
  return {
    brf,
    snapshot,
    name: brf.name,
    organisationNumber: brf.organisationNumber,
  };
}

export async function runValidationCase(
  prisma: PrismaClient,
  lookup: LantmaterietAddressLookup,
  propertyLookup: LantmaterietPropertyLookup,
  testCase: ValidationCase,
): Promise<ValidationResult> {
  const model = await readModel(prisma, testCase.brfId);
  const inputs = buildAddressInputs(model);
  const addressResolution = await resolvePhysicalAddress(
    testCase.brfId,
    inputs,
    lookup,
  );
  const identity = await buildPhysicalIdentity(addressResolution, (id) =>
    propertyLookup.resolveChain(id),
  );
  return {
    label: testCase.label,
    brfId: testCase.brfId,
    brfName: model.name,
    organisationNumber: model.organisationNumber,
    localAddress: model.brf
      ? {
          careOf: model.brf.correspondenceCareOf,
          street: model.brf.correspondenceStreet,
        }
      : null,
    snapshotAddress: model.snapshot
      ? {
          careOf: model.snapshot.correspondenceCareOf,
          street: model.snapshot.correspondenceStreet,
        }
      : null,
    identity,
    addressStatus: addressResolution.status,
    addressNotes: addressResolution.notes,
    addressConflicts: addressResolution.conflicts,
  };
}

export async function runValidationSuite(
  prisma: PrismaClient,
  lookup: LantmaterietAddressLookup,
  propertyLookup: LantmaterietPropertyLookup,
  cases: readonly ValidationCase[],
): Promise<ValidationResult[]> {
  const results: ValidationResult[] = [];
  for (const c of cases) {
    results.push(await runValidationCase(prisma, lookup, propertyLookup, c));
  }
  return results;
}

/**
 * BRF-117C DEL 12 — Lantmäteriet-flakighet: kör EXAKT samma adressuppslag N
 * gånger i rad mot RIKTIGA Lantmäteriet-tjänster och rapporterar om utfallet
 * (MATCHES/NO_MATCH/UNAVAILABLE, exactHouseNumber) är stabilt eller växlar.
 * Gör INGEN egen retry/cache - mäter det befintliga beteendet rakt av.
 */
export interface RepeatedLookupObservation {
  attempt: number;
  outcomeKind: string;
  exactMatchCount: number;
  errorReason: string | null;
  elapsedMs: number;
}

export async function runRepeatedLookupDiagnostic(
  lookup: LantmaterietAddressLookup,
  address: {
    streetName: string;
    houseNumber: string;
    houseNumberSuffix: string | null;
    postalCode: string;
    postalCity: string;
    comparisonKey: string;
    display: string;
  },
  attempts: number,
): Promise<RepeatedLookupObservation[]> {
  const observations: RepeatedLookupObservation[] = [];
  for (let i = 1; i <= attempts; i++) {
    const start = Date.now();
    const outcome = await lookup.lookup(address);
    const elapsedMs = Date.now() - start;
    observations.push({
      attempt: i,
      outcomeKind: outcome.kind,
      exactMatchCount:
        outcome.kind === 'MATCHES'
          ? outcome.references.filter((r) =>
              r.adress
                .toLowerCase()
                .includes(
                  `${address.streetName} ${address.houseNumber}`.toLowerCase(),
                ),
            ).length
          : 0,
      errorReason: outcome.kind === 'UNAVAILABLE' ? outcome.reason : null,
      elapsedMs,
    });
  }
  return observations;
}
