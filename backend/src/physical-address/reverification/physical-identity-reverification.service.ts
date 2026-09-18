/**
 * BRF-131 — DB-vändande orkestrering runt den rena kärnan i
 * `physical-identity-reverification.ts`. Denna fil känner till Prisma/Nest;
 * all faktisk eligibility-/klassificeringslogik ligger OFÖRÄNDRAT i den
 * redan testade, rena modulen.
 *
 * VIKTIG PRINCIP (sprintuppdraget): ett anrop till `run()` betyder ALDRIG
 * "uppdatera alla VERIFIED BRF" - `brfIds` är alltid en EXPLICIT,
 * UTOMSTÅENDE bestämd lista (från `findEligibleCandidates()` FÖLJT AV att
 * operatören fryser listan, eller en manuellt angiven pilotlista). Denna
 * tjänst itererar ALDRIG över "alla VERIFIED" på egen hand.
 */
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { PhysicalIdentityExceptionService } from '../physical-identity-exception/physical-identity-exception.service';
import { PhysicalIdentityReviewService } from '../physical-identity-review/physical-identity-review.service';
import { PhysicalIdentity } from '../physical-identity-types';
import {
  classifyReverification,
  hasMissingBrf130Attributes,
  isAddressBasedVerification,
  reconcilePartialScopePropertySet,
  shouldApply,
  ReverificationChangeClassification,
} from './physical-identity-reverification';

export type ReverificationOutcome =
  ReverificationChangeClassification | 'SKIPPED';

export interface ReverificationCandidate {
  brfId: string;
  brfName: string;
  propertyCount: number;
  buildingCount: number;
}

export interface ReverificationSnapshot {
  status: PhysicalIdentity['status'];
  propertyCount: number;
  buildingCount: number;
  /** Kompakt sammanfattning av BRF-130-attribut per byggnad, för läsbar rapportering. */
  buildings: {
    objectId: string;
    isMainBuilding: boolean | null;
    constructionYear: number | null;
    hasCentroid: boolean;
  }[];
  propertiesWithCentroid: number;
}

export interface ReverificationTargetResult {
  brfId: string;
  brfName: string;
  outcome: ReverificationOutcome;
  reason: string;
  applied: boolean;
  before: ReverificationSnapshot;
  after: ReverificationSnapshot | null;
}

export interface ReverificationRunReport {
  mode: 'DRY_RUN' | 'SHARP';
  targets: string[];
  results: ReverificationTargetResult[];
  counts: Record<ReverificationOutcome, number>;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

/** STEG 9 — en konservativ, hårdkodad övre gräns för EN explicit körning denna sprint. Ingen implicit `--all`. */
export const MAX_BATCH_SIZE = 25;

function emptyCounts(): Record<ReverificationOutcome, number> {
  return {
    NO_CHANGE: 0,
    ATTRIBUTE_ENRICHMENT: 0,
    STRUCTURAL_CHANGE: 0,
    IDENTITY_CONFLICT: 0,
    SOURCE_UNAVAILABLE: 0,
    ERROR: 0,
    SKIPPED: 0,
  };
}

function snapshot(identity: PhysicalIdentity): ReverificationSnapshot {
  return {
    status: identity.status,
    propertyCount: identity.properties.length,
    buildingCount: identity.buildings.length,
    buildings: identity.buildings.map((b) => ({
      objectId: b.objectId,
      isMainBuilding: b.isMainBuilding,
      constructionYear: b.constructionYear,
      hasCentroid: b.centroid != null,
    })),
    propertiesWithCentroid: identity.properties.filter(
      (p) => p.centroid != null,
    ).length,
  };
}

@Injectable()
export class PhysicalIdentityReverificationService {
  private readonly logger = new Logger(
    PhysicalIdentityReverificationService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly persistence: PhysicalIdentityPersistenceService,
    private readonly resolver: PhysicalIdentityService,
    private readonly exceptions: PhysicalIdentityExceptionService,
    private readonly reviewService: PhysicalIdentityReviewService,
  ) {}

  /**
   * STEG 1 — beräknar HELA den aktuella kandidatmängden (VERIFIED + minst
   * ett saknat BRF-130-attribut + inget öppet BRF-129-undantag), sorterad
   * deterministiskt, och kapar FÖRST DÄREFTER till `limit` (BRF-083-mönstret:
   * ta `[0, limit)` av den färskt beräknade, hela listan - aldrig en
   * offset-paginerad live-fråga). Gör INGA Lantmäteriet-anrop.
   */
  async findEligibleCandidates(
    limit?: number,
  ): Promise<ReverificationCandidate[]> {
    const rows = await this.prisma.brfPhysicalAddress.findMany({
      where: { status: 'VERIFIED' },
      select: {
        brfId: true,
        addressSource: true,
        brf: { select: { name: true } },
        properties: {
          select: {
            centroidLat: true,
            centroidLng: true,
            buildings: {
              select: {
                isMainBuilding: true,
                constructionYear: true,
                centroidLat: true,
                centroidLng: true,
              },
            },
          },
        },
      },
      orderBy: { brfId: 'asc' },
    });

    const openExceptionBrfIds = new Set(
      (await this.exceptions.listExceptions())
        .filter((e) => e.isOpen)
        .map((e) => e.brfId),
    );

    const candidates: ReverificationCandidate[] = [];
    for (const row of rows) {
      if (openExceptionBrfIds.has(row.brfId)) continue;
      // BRF-131 STEG 1: en minimal, VERIFIED-formad identitet ENDAST för att
      // återanvända den redan testade `hasMissingBrf130Attributes()` - ingen
      // egen, parallell eligibility-regel.
      const asIdentity: PhysicalIdentity = {
        brfId: row.brfId,
        status: 'VERIFIED',
        primaryAddress: null,
        addresses: [],
        properties: row.properties.map((p) => ({
          objectId: '',
          designation: null,
          municipality: null,
          geometry: null,
          centroid:
            p.centroidLat != null && p.centroidLng != null
              ? { lat: p.centroidLat, lng: p.centroidLng }
              : null,
          arealSqm: null,
          addresses: [],
        })),
        buildings: row.properties.flatMap((p) =>
          p.buildings.map((b) => ({
            objectId: '',
            propertyObjectId: null,
            centroid:
              b.centroidLat != null && b.centroidLng != null
                ? { lat: b.centroidLat, lng: b.centroidLng }
                : null,
            geometry: null,
            isMainBuilding: b.isMainBuilding,
            constructionYear: b.constructionYear,
          })),
        ),
        provenance: {
          addressSource: row.addressSource,
          propertySource: null,
          buildingSource: null,
          resolvedAt: '',
        },
        notes: [],
        applied: false,
      };
      // BRF-131 STEG 8 (pilotupptäckt) - se `isAddressBasedVerification()`s
      // dokumentation: en registerenhet-verifierad identitet stöds ännu inte
      // av denna adressbaserade omverifiering, oavsett saknade attribut.
      if (!isAddressBasedVerification(asIdentity)) continue;
      if (!hasMissingBrf130Attributes(asIdentity)) continue;
      candidates.push({
        brfId: row.brfId,
        brfName: row.brf.name,
        propertyCount: row.properties.length,
        buildingCount: row.properties.reduce(
          (sum, p) => sum + p.buildings.length,
          0,
        ),
      });
    }

    return limit != null ? candidates.slice(0, limit) : candidates;
  }

  /**
   * STEG 2/4/9 — kör mot en EXPLICIT, redan fryst `brfIds`-lista. `apply:
   * false` (default, dry-run) gör Lantmäteriet-anrop och klassificerar men
   * SKRIVER INGENTING. `apply: true` (skarpt läge) skriver ENDAST för
   * ATTRIBUTE_ENRICHMENT-klassificerade mål - se `shouldApply()`.
   */
  async run(
    brfIds: readonly string[],
    options: { apply: boolean },
  ): Promise<ReverificationRunReport> {
    if (brfIds.length === 0) {
      throw new Error(
        'BRF-131: run() kräver minst ett explicit brfId - ingen implicit "alla VERIFIED".',
      );
    }
    if (options.apply && brfIds.length > MAX_BATCH_SIZE) {
      throw new Error(
        `BRF-131: skarpt läge tillåter högst ${MAX_BATCH_SIZE} mål per körning (fick ${brfIds.length}) - dela upp i mindre, explicita batcher.`,
      );
    }

    const startedAt = new Date();
    const openExceptionBrfIds = new Set(
      (await this.exceptions.listExceptions())
        .filter((e) => e.isOpen)
        .map((e) => e.brfId),
    );

    const results: ReverificationTargetResult[] = [];
    for (const brfId of brfIds) {
      results.push(
        await this.processOne(brfId, options.apply, openExceptionBrfIds),
      );
    }

    const counts = emptyCounts();
    for (const r of results) counts[r.outcome] += 1;

    const finishedAt = new Date();
    return {
      mode: options.apply ? 'SHARP' : 'DRY_RUN',
      targets: [...brfIds],
      results,
      counts,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
    };
  }

  private async processOne(
    brfId: string,
    apply: boolean,
    openExceptionBrfIds: ReadonlySet<string>,
  ): Promise<ReverificationTargetResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { name: true },
    });
    const brfName = brf?.name ?? '(okänt BRF-id)';

    try {
      const old = await this.persistence.getStored(brfId);

      // STEG 13 — ett BRF med ett ÖPPET BRF-129-undantag (oavsett hur det
      // hamnade i target-listan) hoppas alltid över, oavsett dess huvud-
      // identitets status. Inget Lantmäteriet-anrop görs alls för dessa.
      if (openExceptionBrfIds.has(brfId)) {
        return {
          brfId,
          brfName,
          outcome: 'SKIPPED',
          reason:
            'BRF:en har ett öppet, olöst BRF-129-fysisk-identitetsundantag - hanteras av det granskningsflödet, inte av BRF-131.',
          applied: false,
          before: snapshot(old),
          after: null,
        };
      }
      if (old.status !== 'VERIFIED') {
        return {
          brfId,
          brfName,
          outcome: 'SKIPPED',
          reason: `Identiteten är inte VERIFIED (${old.status}) - inte en BRF-131-kandidat.`,
          applied: false,
          before: snapshot(old),
          after: null,
        };
      }
      if (!isAddressBasedVerification(old)) {
        // STEG 8 (pilotupptäckt, se isAddressBasedVerification()s moduldoc):
        // ett adress-först-omförsök av en registerenhet-verifierad identitet
        // ger korrekt men vilseledande UNRESOLVED - hoppas alltid över HÄR,
        // INNAN något Lantmäteriet-anrop görs, oavsett hur target-listan
        // sattes samman (samma försvar-i-djupet-princip som BRF-129-undantags-
        // kontrollen ovan).
        return {
          brfId,
          brfName,
          outcome: 'SKIPPED',
          reason:
            'Identiteten verifierades via fastighetsbeteckning (registerenhet), inte adress - BRF-131 stödjer ännu bara adressbaserad omverifiering (se rekommenderat nästa steg).',
          applied: false,
          before: snapshot(old),
          after: null,
        };
      }

      let fresh: PhysicalIdentity | null = null;
      let checkError: string | null = null;
      try {
        fresh = await this.resolver.resolve(brfId);
      } catch (err) {
        checkError = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `BRF-131: live-upplösning misslyckades för BRF ${brfId}: ${checkError}`,
        );
      }

      // BRF-142 — den adressbaserade resolvern är strukturellt aldrig
      // authoritative för en multi-property-BRF:s HELA fastighetsmängd (se
      // `reconcilePartialScopePropertySet()`s moduldoc). Reconciliation körs
      // ENDAST här, ALDRIG i den registerenhetsbaserade motsvarigheten
      // (`register-unit-reverification.service.ts`), som redan är
      // authoritative för sin fulla, kända registerenhetsmängd.
      if (fresh) {
        fresh = reconcilePartialScopePropertySet(old, fresh);
      }

      const { classification, reason } = classifyReverification(
        old,
        fresh,
        checkError,
      );

      // BRF-133 STEG 2 — ett blockerat fynd (aldrig auto-applicerat, se
      // `shouldApply()`) materialiseras alltid som ett granskningsobjekt,
      // OAVSETT dry-run/skarpt läge (att SURFACE:a fyndet för en människa är
      // inte en "skrivning av fysisk identitet" - se moduldoc i
      // `physical-identity-review.service.ts`). Idempotent/dedupe-säkert -
      // en oförändrad upprepning skapar aldrig en dubblett.
      if (
        (classification === 'STRUCTURAL_CHANGE' ||
          classification === 'IDENTITY_CONFLICT') &&
        fresh
      ) {
        try {
          await this.reviewService.recordBlockedChange({
            brfId,
            verificationMode: 'ADDRESS_BASED',
            classification,
            reason,
            current: old,
            proposed: fresh,
            sourceRunLabel: 'BRF-131 adressbaserad reverification-runner',
          });
        } catch (err) {
          this.logger.warn(
            `BRF-133: kunde inte materialisera granskningsobjekt för BRF ${brfId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      let applied = false;
      let after: PhysicalIdentity | null = null;
      if (apply && shouldApply(classification) && fresh) {
        try {
          after = await this.persistence.applyPreResolved(brfId, fresh);
          applied = true;
        } catch (err) {
          const writeError = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `BRF-131: skrivning misslyckades för BRF ${brfId}: ${writeError}`,
          );
          return {
            brfId,
            brfName,
            outcome: 'ERROR',
            reason: `Klassificerad som ${classification} men skrivningen misslyckades: ${writeError}`,
            applied: false,
            before: snapshot(old),
            after: null,
          };
        }
      }

      return {
        brfId,
        brfName,
        outcome: classification,
        reason,
        applied,
        before: snapshot(old),
        after: applied && after ? snapshot(after) : null,
      };
    } catch (err) {
      // STEG 6 — ett fel på ETT mål (t.ex. en oväntad bugg, inte bara ett
      // Lantmäteriet-timeout som redan hanteras ovan) får ALDRIG stoppa
      // resten av batchen.
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`BRF-131: oväntat fel för BRF ${brfId}: ${message}`);
      return {
        brfId,
        brfName,
        outcome: 'ERROR',
        reason: message,
        applied: false,
        before: {
          status: 'UNRESOLVED',
          propertyCount: 0,
          buildingCount: 0,
          buildings: [],
          propertiesWithCentroid: 0,
        },
        after: null,
      };
    }
  }
}
