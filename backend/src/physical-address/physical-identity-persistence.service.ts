import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PhysicalIdentityService } from './physical-identity.service';
import {
  PhysicalIdentity,
  PhysicalIdentityAddress,
  PhysicalIdentityBuilding,
  PhysicalIdentityProperty,
} from './physical-identity-types';
import {
  decidePhysicalIdentityPersistence,
  StoredPhysicalIdentitySummary,
} from './physical-identity-persistence';
import { checkPropertyCollision } from './property-collision';
import { AddressInput } from './physical-address-resolver';
import { buildPhysicalIdentityFromRegisterenhet } from './physical-identity-resolver';
import { LANTMATERIET_PROPERTY_LOOKUP } from './physical-address.tokens';
import type { LantmaterietPropertyLookup } from './lantmateriet-property-lookup';
import { Prisma } from '../../generated/prisma/client';
import {
  matchBuildingsToProperties,
  type PropertyMatchInput,
} from './building-property-matching';
import {
  PhysicalIdentityMappingConflictError,
  PhysicalIdentityPreWriteValidationError,
} from './physical-identity-apply-errors';
import { validatePreWrite } from './physical-identity-pre-write-validation';

/** BRF-140: en Prisma-klient ELLER en aktiv `$transaction()`-callback-klient - båda exponerar samma modelldelegat-API. */
type PrismaClientLike = PrismaService | Prisma.TransactionClient;

const NEVER_CHECKED_NOTE = 'Fysisk identitet har inte kontrollerats ännu.';

/**
 * BRF-127 — resultatet av ett additivt tillägg av en YTTERLIGARE fastighet
 * till en redan VERIFIED BRF (se `addPropertyFromRegisterenhet()`).
 * `identity.status` är ALLTID `VERIFIED` efter ett anrop (den befintliga
 * identiteten degraderas ALDRIG av ett avvisat tillägg) - `added`/
 * `rejectionReason` är den enda tillförlitliga signalen för om en NY
 * fastighet faktiskt skrevs.
 */
export interface AddPropertyResult {
  identity: PhysicalIdentity;
  added: boolean;
  rejectionReason:
    'COLLISION' | 'NO_FRESH_MATCH' | 'ALREADY_PRESENT' | 'CHECK_ERROR' | null;
}

// BRF-120B: `street`/`postal_code`/`city`/`latitude`/`longitude`/
// `lantmateriet_object_id` på `brf_physical_address` är ÖVERGÅNGSFÄLT (se
// schemakommentaren) - denna tjänst läser/skriver dem ALDRIG längre.
// Samtliga adresser (inklusive den primära) kommer nu uteslutande från
// `BrfPropertyAddress` (1..N per fastighet).
type StoredRow = Prisma.BrfPhysicalAddressGetPayload<{
  include: { properties: { include: { buildings: true; addresses: true } } };
}>;
type StoredPropertyAddress =
  StoredRow['properties'][number]['addresses'][number];

function toIdentityAddress(a: StoredPropertyAddress): PhysicalIdentityAddress {
  return {
    street: a.street,
    postalCode: a.postalCode,
    city: a.city,
    latitude: a.latitude,
    longitude: a.longitude,
    objectId: a.lantmaterietObjectId,
    isPrimary: a.isPrimary,
  };
}

function toPhysicalIdentity(
  brfId: string,
  row: StoredRow | null,
): PhysicalIdentity {
  if (!row) {
    return {
      brfId,
      status: 'UNRESOLVED',
      primaryAddress: null,
      properties: [],
      buildings: [],
      addresses: [],
      provenance: {
        addressSource: '(ingen kontroll gjord ännu)',
        propertySource: null,
        buildingSource: null,
        resolvedAt: new Date().toISOString(),
      },
      notes: [NEVER_CHECKED_NOTE],
      applied: false,
    };
  }
  const properties: PhysicalIdentityProperty[] = row.properties.map((p) => ({
    objectId: p.lantmaterietObjectId,
    designation: p.designation,
    municipality: p.municipality,
    geometry: (p.geometry as PhysicalIdentityProperty['geometry']) ?? null,
    centroid:
      p.centroidLat != null && p.centroidLng != null
        ? { lat: p.centroidLat, lng: p.centroidLng }
        : null,
    arealSqm: p.arealSqm,
    addresses: p.addresses.map(toIdentityAddress),
  }));
  const buildings: PhysicalIdentityBuilding[] = row.properties.flatMap((p) =>
    p.buildings.map((b) => ({
      objectId: b.lantmaterietObjectId,
      propertyObjectId: p.lantmaterietObjectId,
      centroid:
        b.centroidLat != null && b.centroidLng != null
          ? { lat: b.centroidLat, lng: b.centroidLng }
          : null,
      geometry: (b.geometry as PhysicalIdentityBuilding['geometry']) ?? null,
      isMainBuilding: b.isMainBuilding,
      constructionYear: b.constructionYear,
    })),
  );
  // BRF-120B: adresser flackas över SAMTLIGA fastigheter (normalt bara en) -
  // primären listas först, resten i den redan lagrade canonical ordningen.
  const allAddresses = properties.flatMap((p) => p.addresses);
  const primary = allAddresses.find((a) => a.isPrimary) ?? null;
  return {
    brfId,
    status: row.status,
    primaryAddress: row.status === 'VERIFIED' ? primary : null,
    properties: row.status === 'VERIFIED' ? properties : [],
    buildings: row.status === 'VERIFIED' ? buildings : [],
    addresses: row.status === 'VERIFIED' ? allAddresses : [],
    provenance: {
      addressSource: row.addressSource,
      propertySource: row.propertySource,
      buildingSource: row.buildingSource,
      resolvedAt: (row.lastVerifiedAt ?? row.updatedAt).toISOString(),
    },
    notes: row.notes,
    applied: false,
  };
}

function toStoredSummary(
  row: StoredRow | null,
): StoredPhysicalIdentitySummary | null {
  if (!row) return null;
  const primary = row.properties
    .flatMap((p) => p.addresses)
    .find((a) => a.isPrimary);
  return {
    status: row.status,
    lantmaterietObjectId: primary?.lantmaterietObjectId ?? null,
    street: primary?.street ?? null,
    postalCode: primary?.postalCode ?? null,
    city: primary?.city ?? null,
    firstVerifiedAt: row.firstVerifiedAt,
  };
}

/**
 * BRF-117D — läser/skriver den PERMANENTA fysiska identiteten. Skiljer
 * strikt READ (aldrig ett Lantmäteriet-anrop) från VERIFY/REFRESH (en
 * explicit, uttryckligen begärd live-omkontroll som går genom det centrala
 * degraderingsskyddet, se `physical-identity-persistence.ts`).
 */
@Injectable()
export class PhysicalIdentityPersistenceService {
  private readonly logger = new Logger(PhysicalIdentityPersistenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: PhysicalIdentityService,
    @Inject(LANTMATERIET_PROPERTY_LOOKUP)
    private readonly propertyLookup: LantmaterietPropertyLookup,
  ) {}

  /**
   * BRF-140: accepterar en valfri klient - `this.prisma` (standard, en
   * fristående läsning) ELLER en aktiv `tx` från en pågående transaktion
   * (`applyPreResolvedInTransaction()`, som MÅSTE läsa via SAMMA `tx` för
   * att se sina egna, ännu ej committade skrivningar).
   */
  private async readStoredRow(
    brfId: string,
    client: PrismaClientLike = this.prisma,
  ): Promise<StoredRow | null> {
    return client.brfPhysicalAddress.findUnique({
      where: { brfId },
      include: {
        properties: { include: { buildings: true, addresses: true } },
      },
    });
  }

  /** Läser lagrad identitet - GÖR ALDRIG ett Lantmäteriet-anrop. */
  async getStored(
    brfId: string,
    client: PrismaClientLike = this.prisma,
  ): Promise<PhysicalIdentity> {
    const row = await this.readStoredRow(brfId, client);
    return toPhysicalIdentity(brfId, row);
  }

  /**
   * Kör en NY, live upplösning och tillämpar degraderingsskyddet innan
   * något skrivs. Returnerar alltid den (eventuellt oförändrade, om
   * degraderingsskyddet avvisade försöket) LAGRADE identiteten efteråt -
   * aldrig ett rått, ej skyddat resultat.
   */
  // BRF-123 STEG 9: `documentEvidence` frivillig (default tom - HTTP-
  // endpointens normala anrop är helt oförändrat). Samtliga guards nedan
  // (property-collision, degraderingsskydd) körs OFÖRÄNDRADE oavsett om
  // resultatet kom från BRF/Bolagsverket-data eller inkluderade
  // dokumentevidens - evidensen är bara ETT extra, likvärdigt kandidatvärde
  // i `resolvePhysicalAddress()`s redan existerande distinct/conflict-logik.
  async verifyAndPersist(
    brfId: string,
    documentEvidence: AddressInput[] = [],
  ): Promise<PhysicalIdentity> {
    const existingRow = await this.readStoredRow(brfId);
    const existingSummary = toStoredSummary(existingRow);

    let fresh: PhysicalIdentity | null = null;
    let checkError: string | null = null;
    try {
      fresh = await this.resolver.resolve(brfId, documentEvidence);
    } catch (err) {
      checkError = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Fysisk identitet: live-upplösning misslyckades för BRF ${brfId}: ${checkError}`,
      );
    }

    return this.applyResolved(
      brfId,
      existingRow,
      existingSummary,
      fresh,
      checkError,
    );
  }

  /**
   * BRF-125 — samma skrivväg/guards som `verifyAndPersist()`, men startad
   * direkt från en REDAN KÄND registerenhet (`registerenhetsreferens` från en
   * fastighetsbeteckning-träff i Fastighetsindelning Direkt) i stället för
   * från en adress. Anropas ENDAST för en kandidat som `classifyDesignationCandidate()`
   * (`designation-recovery.ts`) redan klassificerat som `EXACT_MATCH` - men
   * degraderingsskyddet och property-collision-guarden nedan körs ändå
   * OFÖRÄNDRAT, som ett andra, oberoende säkerhetslager (STEG 7: "Får aldrig
   * skriva över en starkare identitet" gäller oavsett anropsväg).
   */
  async verifyAndPersistFromRegisterenhet(
    brfId: string,
    registerenhetId: string,
    designation: string | null,
  ): Promise<PhysicalIdentity> {
    const existingRow = await this.readStoredRow(brfId);
    const existingSummary = toStoredSummary(existingRow);

    let fresh: PhysicalIdentity | null = null;
    let checkError: string | null = null;
    try {
      fresh = await buildPhysicalIdentityFromRegisterenhet(
        brfId,
        registerenhetId,
        designation,
        (id, d) => this.propertyLookup.resolveChainFromRegisterenhet(id, d),
      );
    } catch (err) {
      checkError = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Fysisk identitet (fastighetsbeteckning): live-upplösning misslyckades för BRF ${brfId}: ${checkError}`,
      );
    }

    return this.applyResolved(
      brfId,
      existingRow,
      existingSummary,
      fresh,
      checkError,
      'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)',
    );
  }

  /**
   * BRF-131 — samma degraderingsskydd/property-collision-guard/transaktionella
   * skrivning som `verifyAndPersist()`, men startad från en REDAN utförd live-
   * upplösning (`fresh`) i stället för att göra ett NYTT Lantmäteriet-anrop
   * här. Avsedd för en kontrollerad reverification-runner som redan gjort sitt
   * EGET `resolve()`-anrop för att klassificera förändringen (NO_CHANGE/
   * ATTRIBUTE_ENRICHMENT/STRUCTURAL_CHANGE/...) INNAN den bestämmer sig för
   * att skriva - ett andra, dolt resolve()-anrop inuti `verifyAndPersist()`
   * skulle annars dubblera varje Lantmäteriet-anrop i onödan (STEG 7:
   * "runnern skall vara konservativ"). Samtliga guards är EXAKT desamma som
   * `verifyAndPersist()` - detta är en ren omkoppling av samma, redan
   * validerade `applyResolved()`-kärna, inte en ny skrivväg.
   */
  async applyPreResolved(
    brfId: string,
    fresh: PhysicalIdentity,
  ): Promise<PhysicalIdentity> {
    const existingRow = await this.readStoredRow(brfId);
    const existingSummary = toStoredSummary(existingRow);
    return this.applyResolved(brfId, existingRow, existingSummary, fresh, null);
  }

  /**
   * BRF-140 STEG 8/9 — samma kärna som `applyPreResolved()`, men körs INUTI
   * en redan öppen, av ANROPAREN ägd transaktion (`tx`) i stället för att
   * öppna en egen. Detta är den ENDA vägen som gör post-write-fingerprint-
   * kontrollen till en verklig commit-gate: `PhysicalIdentityReviewService.
   * approve()` läser tillbaka resultatet via SAMMA `tx` (ser sin egen, ännu
   * ej committade skrivning) och kastar INUTI transaktionen vid en missmatch
   * - Prisma rullar då tillbaka HELA `tx`, inklusive denna skrivning, ALDRIG
   * bara en delmängd.
   *
   * Körs i STRIKT läge (`strictBuildingMapping: true`): om
   * `matchBuildingsToProperties()` inte kan koppla samtliga byggnader
   * entydigt kastas `PhysicalIdentityMappingConflictError` i stället för att
   * (som den toleranta standardvägen) notera och fortsätta - ingen byggnad
   * får någonsin tystas bort i denna väg (STEG 6/14).
   */
  async applyPreResolvedInTransaction(
    tx: Prisma.TransactionClient,
    brfId: string,
    fresh: PhysicalIdentity,
  ): Promise<PhysicalIdentity> {
    const existingRow = await this.readStoredRow(brfId, tx);
    const existingSummary = toStoredSummary(existingRow);
    await this.applyResolvedCore(
      tx,
      brfId,
      existingRow,
      existingSummary,
      fresh,
      null,
      'Lantmäteriet Belägenhetsadress Direkt v4.2',
      { strictBuildingMapping: true },
    );
    return this.getStored(brfId, tx);
  }

  /**
   * BRF-127 — additiv skrivväg: lägger till EN YTTERLIGARE fastighet till en
   * BRF som REDAN har en VERIFIED fysisk identitet. Till skillnad från
   * `verifyAndPersistFromRegisterenhet()`/`applyResolved()` (som ALLTID
   * ersätter HELA fastighetsuppsättningen - BRF-117D DEL 8, nödvändigt för
   * idempotent OMverifiering av SAMMA identitet) skapar denna metod ENDAST
   * en NY `BrfProperty`-rad med sina byggnader/adresser - de BEFINTLIGA
   * fastigheterna rörs ALDRIG. Samma property-collision-guard (BRF-122A)
   * som `applyResolved()` körs OFÖRÄNDRAD mot den NYA fastigheten - en
   * kollision avvisar ENDAST tillägget, degraderar ALDRIG den redan
   * VERIFIED identiteten (permanent regel: "VERIFIED ska skyddas mot senare
   * degradering", CLAUDE.md `## Fysisk identitet`). Kräver att BRF:en REDAN
   * är VERIFIED - använd `verifyAndPersistFromRegisterenhet()` för den
   * FÖRSTA skrivningen (skapar identiteten, sätter `firstVerifiedAt`).
   */
  async addPropertyFromRegisterenhet(
    brfId: string,
    registerenhetId: string,
    designation: string | null,
  ): Promise<AddPropertyResult> {
    const existingRow = await this.readStoredRow(brfId);
    if (!existingRow || existingRow.status !== 'VERIFIED') {
      throw new Error(
        `addPropertyFromRegisterenhet() kräver en redan VERIFIED BRF (fick: ${existingRow?.status ?? 'ingen rad'}) - använd verifyAndPersistFromRegisterenhet() för första skrivningen.`,
      );
    }

    let fresh: PhysicalIdentity | null = null;
    let checkError: string | null = null;
    try {
      fresh = await buildPhysicalIdentityFromRegisterenhet(
        brfId,
        registerenhetId,
        designation,
        (id, d) => this.propertyLookup.resolveChainFromRegisterenhet(id, d),
      );
    } catch (err) {
      checkError = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Fysisk identitet (additiv fastighet): live-upplösning misslyckades för BRF ${brfId}: ${checkError}`,
      );
    }

    if (checkError) {
      await this.prisma.brfPhysicalAddress.update({
        where: { id: existingRow.id },
        data: { lastCheckedAt: new Date(), lastCheckError: checkError },
      });
      return {
        identity: await this.getStored(brfId),
        added: false,
        rejectionReason: 'CHECK_ERROR',
      };
    }

    if (
      !fresh ||
      fresh.status !== 'VERIFIED' ||
      fresh.properties.length === 0
    ) {
      await this.prisma.brfPhysicalAddress.update({
        where: { id: existingRow.id },
        data: { lastCheckedAt: new Date(), lastCheckError: null },
      });
      return {
        identity: await this.getStored(brfId),
        added: false,
        rejectionReason: 'NO_FRESH_MATCH',
      };
    }

    const newObjectIds = fresh.properties
      .map((p) => p.objectId)
      .filter((id): id is string => id !== null);

    // Idempotens: BRF:en har redan EXAKT denna fastighet (t.ex. en omkörning
    // efter ett tidigare lyckat tillägg) - gör ingenting, skapa aldrig en
    // dubblettrad.
    const alreadyPresent = existingRow.properties.some(
      (p) =>
        p.lantmaterietObjectId !== null &&
        newObjectIds.includes(p.lantmaterietObjectId),
    );
    if (alreadyPresent) {
      await this.prisma.brfPhysicalAddress.update({
        where: { id: existingRow.id },
        data: { lastCheckedAt: new Date(), lastCheckError: null },
      });
      return {
        identity: await this.getStored(brfId),
        added: false,
        rejectionReason: 'ALREADY_PRESENT',
      };
    }

    // BRF-122A property-collision-guard - OFÖRÄNDRAD, körs mot den NYA
    // fastigheten precis som i applyResolved(). En kollision avvisar ENDAST
    // den nya fastigheten.
    if (newObjectIds.length > 0) {
      const existingClaimants = await this.prisma.brfProperty.findMany({
        where: {
          lantmaterietObjectId: { in: newObjectIds },
          physicalAddress: { status: 'VERIFIED' },
        },
        select: { physicalAddress: { select: { brfId: true } } },
      });
      const collision = checkPropertyCollision(
        brfId,
        existingClaimants.map((c) => ({ brfId: c.physicalAddress.brfId })),
      );
      if (collision.hasCollision) {
        this.logger.warn(
          `Fysisk identitet (additiv fastighet): property-kollision för BRF ${brfId} - ${collision.note}`,
        );
        await this.prisma.brfPhysicalAddress.update({
          where: { id: existingRow.id },
          data: {
            lastCheckedAt: new Date(),
            lastCheckError: null,
            notes: Array.from(
              new Set([...existingRow.notes, collision.note as string]),
            ),
          },
        });
        return {
          identity: await this.getStored(brfId),
          added: false,
          rejectionReason: 'COLLISION',
        };
      }
    }

    await this.prisma.$transaction(async (tx) => {
      for (const p of fresh.properties) {
        const exact = fresh.buildings.filter(
          (b) => b.propertyObjectId === p.objectId,
        );
        await tx.brfProperty.create({
          data: {
            physicalAddressId: existingRow.id,
            lantmaterietObjectId: p.objectId,
            designation: p.designation,
            municipality: p.municipality,
            geometry: (p.geometry ??
              Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
            arealSqm: p.arealSqm,
            centroidLat: p.centroid?.lat ?? null,
            centroidLng: p.centroid?.lng ?? null,
            buildings: {
              create: exact.map((b) => ({
                lantmaterietObjectId: b.objectId,
                centroidLat: b.centroid?.lat ?? null,
                centroidLng: b.centroid?.lng ?? null,
                geometry: (b.geometry ??
                  Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
                isMainBuilding: b.isMainBuilding,
                constructionYear: b.constructionYear,
              })),
            },
            addresses: {
              create: p.addresses
                .filter(
                  (a): a is typeof a & { objectId: string } =>
                    a.objectId !== null,
                )
                .map((a) => ({
                  lantmaterietObjectId: a.objectId,
                  street: a.street,
                  postalCode: a.postalCode,
                  city: a.city,
                  latitude: a.latitude,
                  longitude: a.longitude,
                  // En additivt tillagd fastighets adress är ALDRIG primär -
                  // den befintliga primäradressen (satt vid den FÖRSTA
                  // verifieringen) rörs aldrig (BRF-117D: exakt en primär
                  // adress per BRF, oförändrad regel).
                  isPrimary: false,
                })),
            },
          },
        });
      }
      await tx.brfPhysicalAddress.update({
        where: { id: existingRow.id },
        data: {
          lastCheckedAt: new Date(),
          lastCheckError: null,
          notes: Array.from(
            new Set([
              ...existingRow.notes,
              `Ytterligare fastighet tillagd via fastighetsbeteckning${
                designation ? ` (${designation})` : ''
              } - BRF-127.`,
            ]),
          ),
        },
      });
    });

    return {
      identity: await this.getStored(brfId),
      added: true,
      rejectionReason: null,
    };
  }

  /**
   * BRF-125 — den delade kärnan (property-collision-guard + degraderings-
   * skydd + transaktionell skrivning) som BÅDA `verifyAndPersist()` (adress-
   * vägen) och `verifyAndPersistFromRegisterenhet()` (fastighetsbeteckning-
   * vägen) använder oförändrat - ingen av guarderna nedan är specifika för
   * hur `fresh` togs fram.
   *
   * BRF-140 STEG 2/8: öppnar sin EGEN transaktion (oförändrat beteende för
   * ALLA befintliga anropare - `verifyAndPersist()`,
   * `verifyAndPersistFromRegisterenhet()`, `applyPreResolved()`). Den nya,
   * transaktionella review-approve-vägen använder i stället
   * `applyPreResolvedInTransaction()`, som anropar samma `applyResolvedCore()`
   * men med en av ANROPAREN redan öppen `tx`.
   */
  private async applyResolved(
    brfId: string,
    existingRow: StoredRow | null,
    existingSummary: StoredPhysicalIdentitySummary | null,
    freshInput: PhysicalIdentity | null,
    checkError: string | null,
    fallbackAddressSource: string = 'Lantmäteriet Belägenhetsadress Direkt v4.2',
  ): Promise<PhysicalIdentity> {
    await this.prisma.$transaction((tx) =>
      this.applyResolvedCore(
        tx,
        brfId,
        existingRow,
        existingSummary,
        freshInput,
        checkError,
        fallbackAddressSource,
        { strictBuildingMapping: false },
      ),
    );
    return this.getStored(brfId);
  }

  /**
   * BRF-140 STEG 6/8/9 — den faktiska skriv-kärnan, nu parameteriserad med
   * en Prisma-klient (antingen `this.prisma`s egen `$transaction()`-tx, via
   * `applyResolved()`, eller en av ANROPAREN redan öppen `tx`, via
   * `applyPreResolvedInTransaction()`) i stället för att alltid öppna sin
   * egen. `options.strictBuildingMapping` avgör vad som händer när
   * `matchBuildingsToProperties()` inte kan koppla samtliga byggnader
   * entydigt:
   *
   *   false (alla BEFINTLIGA anropare, OFÖRÄNDRAT beteende, STEG 16) -
   *     notera och fortsätt, precis som innan BRF-140. Byggnader som inte
   *     kan kopplas skrivs inte, men resten av identiteten (fastigheter,
   *     adresser) skrivs som vanligt.
   *
   *   true (ENDAST `applyPreResolvedInTransaction()`, STEG 6/14) - kasta
   *   `PhysicalIdentityMappingConflictError`. Eftersom detta anrop görs
   *   INUTI anroparens `tx` rullar Prisma tillbaka HELA transaktionen -
   *   noll skrivningar, aldrig en partiell apply.
   */
  private async applyResolvedCore(
    client: PrismaClientLike,
    brfId: string,
    existingRow: StoredRow | null,
    existingSummary: StoredPhysicalIdentitySummary | null,
    freshInput: PhysicalIdentity | null,
    checkError: string | null,
    fallbackAddressSource: string,
    options: { strictBuildingMapping: boolean },
  ): Promise<void> {
    let fresh = freshInput;
    // BRF-122A STEG 9 - post-resolution property-collision guard. Defense-
    // in-depth VID SIDAN AV shared-address-risksignalen (STEG 8): fångar
    // bl.a. fall där Lantmäteriets fritextsökning matchar två föreningar med
    // HELT OLIKA administrativa adresser mot SAMMA registerenhet (BRF-122:s
    // "Mölndal Postmästaren 1"-fall) - något en delad-adress-signal aldrig
    // kan upptäcka i förväg, eftersom adresserna inte är delade. Körs ENDAST
    // när upplösningen faktiskt gav VERIFIED - ett CANDIDATE/CONFLICT/
    // UNRESOLVED-resultat äger ingen fastighet att kollidera med.
    if (fresh && fresh.status === 'VERIFIED') {
      const claimedObjectIds = fresh.properties
        .map((p) => p.objectId)
        .filter((id): id is string => id !== null);
      if (claimedObjectIds.length > 0) {
        const existingClaimants = await client.brfProperty.findMany({
          where: {
            lantmaterietObjectId: { in: claimedObjectIds },
            physicalAddress: { status: 'VERIFIED' },
          },
          select: { physicalAddress: { select: { brfId: true } } },
        });
        const collision = checkPropertyCollision(
          brfId,
          existingClaimants.map((c) => ({ brfId: c.physicalAddress.brfId })),
        );
        if (collision.hasCollision) {
          this.logger.warn(
            `Fysisk identitet: property-kollision för BRF ${brfId} - ${collision.note}`,
          );
          fresh = {
            ...fresh,
            status: 'CONFLICT',
            properties: [],
            buildings: [],
            addresses: [],
            primaryAddress: null,
            notes: [...fresh.notes, collision.note as string],
          };
        }
      }
    }

    const decision = decidePhysicalIdentityPersistence(
      existingSummary,
      fresh,
      checkError,
    );

    if (!decision.applyIdentity) {
      // Degraderingsskyddet avvisade skrivningen - bokför ENDAST
      // kontrollförsöket (aldrig huvudidentiteten).
      if (existingRow) {
        await client.brfPhysicalAddress.update({
          where: { id: existingRow.id },
          data: {
            lastCheckedAt: new Date(),
            ...(decision.lastCheckOutcome
              ? { lastCheckOutcome: decision.lastCheckOutcome }
              : {}),
            lastCheckError: decision.lastCheckError,
            notes: decision.note
              ? Array.from(new Set([...existingRow.notes, decision.note]))
              : existingRow.notes,
          },
        });
      } else if (checkError) {
        // Aldrig kontrollerad förut OCH ett tekniskt fel - skapa en
        // bokföringsrad utan identitet (UNRESOLVED-default), så felet
        // syns i stället för att försvinna spårlöst.
        await client.brfPhysicalAddress.create({
          data: {
            brfId,
            status: 'UNRESOLVED',
            addressSource: fallbackAddressSource,
            lastCheckOutcome: 'UNRESOLVED',
            lastCheckError: checkError,
          },
        });
      }
      return;
    }

    // decision.applyIdentity === true ⇒ fresh är garanterat satt.
    const f = fresh!;

    // BRF-140 STEG 7 - pre-write-validering av FÖRSLAGET SJÄLVT (dubbla
    // fastighets-id, tvetydig huvudbyggnad, saknad proveniens) - oberoende
    // av byggnadsmatchningen nedan. ENDAST i strikt läge (STEG 16: de
    // befintliga, toleranta anroparna får INTE ett nytt sätt att blockeras
    // på som de inte redan hanterade före BRF-140).
    if (options.strictBuildingMapping) {
      const issues = validatePreWrite(f);
      if (issues.length > 0) {
        throw new PhysicalIdentityPreWriteValidationError(issues);
      }
    }

    // BRF-140 STEG 5/6/7 - deterministisk byggnad→fastighet-matchning,
    // beräknad EN gång INNAN något skrivs (pre-write-validering, STEG 7):
    // om strikt läge är påslaget och matchningen inte lyckas fullt ut
    // avbryts HÄR, före första `brfProperty.create()`.
    const matchResult = matchBuildingsToProperties(
      f.properties.map((p) => ({
        objectId: p.objectId,
        registerenhetId: p.registerenhetId ?? null,
      })),
      f.buildings.map((b) => ({
        objectId: b.objectId,
        propertyObjectId: b.propertyObjectId,
      })),
    );
    if (
      options.strictBuildingMapping &&
      matchResult.unresolvedBuildingIds.length > 0
    ) {
      throw new PhysicalIdentityMappingConflictError(
        matchResult.unresolvedBuildingIds,
        `${matchResult.unresolvedBuildingIds.length} byggnad(er) kunde inte kopplas entydigt till en av de ${f.properties.length} fastigheterna i förslaget - ingen skrivning gjord.`,
      );
    }

    // BRF-120B: de fem övergångsfälten (street/postalCode/city/latitude/
    // longitude/lantmaterietObjectId) skrivs INTE längre - primäradressen
    // lever uteslutande i `BrfPropertyAddress.isPrimary` nedan.
    const baseData = {
      status: f.status,
      addressSource: f.provenance.addressSource,
      propertySource: f.provenance.propertySource,
      buildingSource: f.provenance.buildingSource,
      notes: f.notes,
      lastCheckedAt: new Date(),
      lastCheckOutcome: decision.lastCheckOutcome ?? f.status,
      lastCheckError: null,
    };

    const row = existingRow
      ? await client.brfPhysicalAddress.update({
          where: { id: existingRow.id },
          data: {
            ...baseData,
            ...(decision.setFirstVerifiedAt
              ? { firstVerifiedAt: new Date() }
              : {}),
            ...(decision.setLastVerifiedAt
              ? { lastVerifiedAt: new Date() }
              : {}),
          },
        })
      : await client.brfPhysicalAddress.create({
          data: {
            brfId,
            ...baseData,
            firstVerifiedAt: decision.setFirstVerifiedAt ? new Date() : null,
            lastVerifiedAt: decision.setLastVerifiedAt ? new Date() : null,
          },
        });

    // BRF-117D DEL 8 (idempotens): fastigheter/byggnader ersätts alltid
    // helt vid en tillämpad skrivning - aldrig en diff/merge - så att en
    // upprepad körning mot samma BRF aldrig skapar dubbletter.
    await client.brfProperty.deleteMany({
      where: { physicalAddressId: row.id },
    });

    for (const p of f.properties) {
      const matched = matchResult.assignments.get(p.objectId) ?? [];
      await client.brfProperty.create({
        data: {
          physicalAddressId: row.id,
          lantmaterietObjectId: p.objectId,
          designation: p.designation,
          municipality: p.municipality,
          geometry: (p.geometry ??
            Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
          arealSqm: p.arealSqm,
          centroidLat: p.centroid?.lat ?? null,
          centroidLng: p.centroid?.lng ?? null,
          buildings: {
            create: matched.map((matchedBuilding) => {
              const b = f.buildings.find(
                (x) => x.objectId === matchedBuilding.objectId,
              )!;
              return {
                lantmaterietObjectId: b.objectId,
                centroidLat: b.centroid?.lat ?? null,
                centroidLng: b.centroid?.lng ?? null,
                geometry: (b.geometry ??
                  Prisma.JsonNull) as unknown as Prisma.InputJsonValue,
                isMainBuilding: b.isMainBuilding,
                constructionYear: b.constructionYear,
              };
            }),
          },
          // BRF-120B STEG 2/5: SAMTLIGA belägenhetsadresser för denna
          // fastighet - aldrig bara den ursprungligt matchade. Exakt en
          // rad per fastighet har isPrimary=true (den redan verifierade
          // ingångsadressen, STEG 7-regel 1 - satt av resolvern, aldrig
          // omvärderad här).
          addresses: {
            // En adress utan eget objektidentitet kan inte vara en riktig
            // Lantmäteriet-belägenhetsadress (aldrig gissa/interpolera
            // fram ett id) - utesluts hellre än att felmärkas.
            create: p.addresses
              .filter(
                (a): a is typeof a & { objectId: string } =>
                  a.objectId !== null,
              )
              .map((a) => ({
                lantmaterietObjectId: a.objectId,
                street: a.street,
                postalCode: a.postalCode,
                city: a.city,
                latitude: a.latitude,
                longitude: a.longitude,
                isPrimary: a.isPrimary,
              })),
          },
        },
      });
    }

    // BRF-140: i det TOLERANTA (icke-strikta) läget - oförändrat beteende
    // sedan BRF-117D DEL 5 - noteras olösta byggnader i stället för att
    // stoppa hela skrivningen (`options.strictBuildingMapping` har redan
    // kastat ovan om läget är strikt och något är olöst).
    if (matchResult.unresolvedBuildingIds.length > 0) {
      const note = `${matchResult.unresolvedBuildingIds.length} byggnad(er) kunde inte kopplas till en specifik fastighet bland flera - visas inte (ingen gissad koppling).`;
      await client.brfPhysicalAddress.update({
        where: { id: row.id },
        data: { notes: [...f.notes, note] },
      });
    }
  }
}
