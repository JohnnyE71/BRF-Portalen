/**
 * BRF-132 — DB-vändande orkestrering runt den rena kärnan i
 * `register-unit-reverification.ts` och BRF-131s redan validerade
 * klassificerings-/persistenskärna. Strukturellt en syskon-tjänst till
 * `../reverification/physical-identity-reverification.service.ts` (BRF-131) -
 * BRF-131s adressbaserade runner rörs INTE av denna fil.
 *
 * VIKTIG PRINCIP (samma som BRF-131): ett anrop till `run()` betyder ALDRIG
 * "uppdatera alla VERIFIED registerenhet-BRF" - `brfIds` är alltid en
 * EXPLICIT, UTOMSTÅENDE bestämd lista.
 */
import { Injectable, Logger } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityExceptionService } from '../physical-identity-exception/physical-identity-exception.service';
import { PhysicalIdentityReviewService } from '../physical-identity-review/physical-identity-review.service';
import { PhysicalIdentity } from '../physical-identity-types';
import { getPhysicalIdentityVerificationMode } from '../physical-identity-verification-mode';
import { LANTMATERIET_PROPERTY_LOOKUP } from '../physical-address.tokens';
import type { LantmaterietPropertyLookup } from '../lantmateriet-property-lookup';
import {
  classifyReverification,
  hasMissingBrf130Attributes,
  shouldApply,
  ReverificationChangeClassification,
} from '../reverification/physical-identity-reverification';
import {
  resolveRegisterUnitBased,
  RegisterUnitInput,
} from './register-unit-reverification';

export type RegisterUnitReverificationOutcome =
  ReverificationChangeClassification | 'SKIPPED';

export interface RegisterUnitCandidate {
  brfId: string;
  brfName: string;
  propertyCount: number;
  buildingCount: number;
  /** STEG 2 — hur många distinkta registerenheter denna BRF har canonical provenance för. */
  registerUnitCount: number;
}

export interface RegisterUnitSnapshot {
  status: PhysicalIdentity['status'];
  propertyCount: number;
  buildingCount: number;
  buildings: {
    objectId: string;
    isMainBuilding: boolean | null;
    constructionYear: number | null;
    hasCentroid: boolean;
  }[];
  propertiesWithCentroid: number;
}

export interface RegisterUnitTargetResult {
  brfId: string;
  brfName: string;
  outcome: RegisterUnitReverificationOutcome;
  reason: string;
  applied: boolean;
  registerUnitsUsed: string[];
  before: RegisterUnitSnapshot;
  after: RegisterUnitSnapshot | null;
}

export interface RegisterUnitRunReport {
  mode: 'DRY_RUN' | 'SHARP';
  runMode: 'REGISTER_UNIT';
  targets: string[];
  results: RegisterUnitTargetResult[];
  counts: Record<RegisterUnitReverificationOutcome, number>;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

/** STEG 9 — samma konservativa övre gräns som BRF-131. Ingen implicit `--all`. */
export const MAX_BATCH_SIZE = 25;

function emptyCounts(): Record<RegisterUnitReverificationOutcome, number> {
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

function snapshot(identity: PhysicalIdentity): RegisterUnitSnapshot {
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
export class RegisterUnitReverificationService {
  private readonly logger = new Logger(RegisterUnitReverificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly persistence: PhysicalIdentityPersistenceService,
    private readonly exceptions: PhysicalIdentityExceptionService,
    @Inject(LANTMATERIET_PROPERTY_LOOKUP)
    private readonly propertyLookup: LantmaterietPropertyLookup,
    private readonly reviewService: PhysicalIdentityReviewService,
  ) {}

  /**
   * STEG 2 — härleder den canonical listan av registerenhet-indata för en
   * BRF, ALLTID ur `PropertyDesignationLookup`s append-only provenance
   * (`outcome === 'EXACT_MATCH'`). Deduplicerar på registerenhets-ID -
   * SENASTE uppslaget (högst `lookedUpAt`) vinner om flera lookup-rader
   * råkar peka på samma registerenhet (t.ex. flera separata årsredovisnings-
   * fynd av samma fastighet). Aldrig fuzzy, aldrig gissat ur en textbeteckning.
   */
  private async deriveRegisterUnitInputs(
    brfId: string,
  ): Promise<RegisterUnitInput[]> {
    const rows = await this.prisma.propertyDesignationLookup.findMany({
      where: {
        brfId,
        outcome: 'EXACT_MATCH',
        registerenhetsreferens: { not: null },
      },
      orderBy: { lookedUpAt: 'desc' },
      select: {
        registerenhetsreferens: true,
        normalizedDesignation: true,
        lookedUpAt: true,
      },
    });

    const seen = new Set<string>();
    const inputs: RegisterUnitInput[] = [];
    for (const row of rows) {
      const id = row.registerenhetsreferens;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      inputs.push({
        registerenhetId: id,
        designation: row.normalizedDesignation,
        source: 'PROPERTY_DESIGNATION_LOOKUP',
        lookedUpAt: row.lookedUpAt.toISOString(),
      });
    }
    return inputs;
  }

  /**
   * STEG 10 — beräknar HELA den aktuella kandidatmängden (VERIFIED +
   * REGISTER_UNIT_BASED + minst ett saknat BRF-130-attribut + inget öppet
   * BRF-129-undantag), kapar FÖRST DÄREFTER till `limit`
   * (shrinking-target-safety, BRF-083/BRF-131-mönstret - aldrig en offset-
   * paginerad live-fråga). Gör INGA Lantmäteriet-anrop.
   */
  async findEligibleCandidates(
    limit?: number,
  ): Promise<RegisterUnitCandidate[]> {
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

    const candidates: RegisterUnitCandidate[] = [];
    for (const row of rows) {
      if (openExceptionBrfIds.has(row.brfId)) continue;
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
      if (
        getPhysicalIdentityVerificationMode(asIdentity) !==
        'REGISTER_UNIT_BASED'
      ) {
        continue;
      }
      if (!hasMissingBrf130Attributes(asIdentity)) continue;
      const inputs = await this.deriveRegisterUnitInputs(row.brfId);
      candidates.push({
        brfId: row.brfId,
        brfName: row.brf.name,
        propertyCount: row.properties.length,
        buildingCount: row.properties.reduce(
          (sum, p) => sum + p.buildings.length,
          0,
        ),
        registerUnitCount: inputs.length,
      });
    }

    return limit != null ? candidates.slice(0, limit) : candidates;
  }

  /**
   * STEG 9/12/13 — kör mot en EXPLICIT, redan fryst `brfIds`-lista.
   * `apply: false` (default, dry-run) gör Lantmäteriet-anrop och
   * klassificerar men SKRIVER INGENTING. `apply: true` skriver ENDAST för
   * ATTRIBUTE_ENRICHMENT-klassificerade mål.
   */
  async run(
    brfIds: readonly string[],
    options: { apply: boolean },
  ): Promise<RegisterUnitRunReport> {
    if (brfIds.length === 0) {
      throw new Error(
        'BRF-132: run() kräver minst ett explicit brfId - ingen implicit "alla VERIFIED".',
      );
    }
    if (options.apply && brfIds.length > MAX_BATCH_SIZE) {
      throw new Error(
        `BRF-132: skarpt läge tillåter högst ${MAX_BATCH_SIZE} mål per körning (fick ${brfIds.length}) - dela upp i mindre, explicita batcher.`,
      );
    }

    const startedAt = new Date();
    const openExceptionBrfIds = new Set(
      (await this.exceptions.listExceptions())
        .filter((e) => e.isOpen)
        .map((e) => e.brfId),
    );

    const results: RegisterUnitTargetResult[] = [];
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
      runMode: 'REGISTER_UNIT',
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
  ): Promise<RegisterUnitTargetResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { name: true },
    });
    const brfName = brf?.name ?? '(okänt BRF-id)';

    try {
      const old = await this.persistence.getStored(brfId);

      if (openExceptionBrfIds.has(brfId)) {
        return {
          brfId,
          brfName,
          outcome: 'SKIPPED',
          reason:
            'BRF:en har ett öppet, olöst BRF-129-fysisk-identitetsundantag - hanteras av det granskningsflödet, inte av BRF-132.',
          applied: false,
          registerUnitsUsed: [],
          before: snapshot(old),
          after: null,
        };
      }
      if (old.status !== 'VERIFIED') {
        return {
          brfId,
          brfName,
          outcome: 'SKIPPED',
          reason: `Identiteten är inte VERIFIED (${old.status}) - inte en BRF-132-kandidat.`,
          applied: false,
          registerUnitsUsed: [],
          before: snapshot(old),
          after: null,
        };
      }
      // STEG 1/14 (försvar-i-djupet, samma princip som BRF-131s adress-gate):
      // en ADRESS-baserad (eller UNKNOWN-källad) identitet hanteras ALDRIG av
      // denna register-unit-runner, oavsett hur target-listan sattes samman.
      // Ingen implicit cross-mode-fallback åt någotdera hållet.
      if (getPhysicalIdentityVerificationMode(old) !== 'REGISTER_UNIT_BASED') {
        return {
          brfId,
          brfName,
          outcome: 'SKIPPED',
          reason:
            'Identiteten är inte registerenhet-baserad (adressbaserad eller okänd källa) - BRF-132 hanterar bara registerenhet-baserade identiteter. Adressbaserade hanteras av BRF-131s runner.',
          applied: false,
          registerUnitsUsed: [],
          before: snapshot(old),
          after: null,
        };
      }
      if (!this.propertyLookup.enabled) {
        return {
          brfId,
          brfName,
          outcome: 'SOURCE_UNAVAILABLE',
          reason:
            'Lantmäteriets fastighets-/byggnadskedja (Byggnad Direkt/Fastighetsindelning Direkt) är inte aktiverad.',
          applied: false,
          registerUnitsUsed: [],
          before: snapshot(old),
          after: null,
        };
      }

      const inputs = await this.deriveRegisterUnitInputs(brfId);
      if (inputs.length === 0) {
        return {
          brfId,
          brfName,
          outcome: 'SOURCE_UNAVAILABLE',
          reason:
            'Ingen registerenhets-provenance (PropertyDesignationLookup EXACT_MATCH) hittades för denna BRF - kan inte omverifiera säkert utan ett känt registerenhets-ID.',
          applied: false,
          registerUnitsUsed: [],
          before: snapshot(old),
          after: null,
        };
      }

      const { fresh, checkError } = await resolveRegisterUnitBased(
        brfId,
        inputs,
        (id, designation) =>
          this.propertyLookup.resolveChainFromRegisterenhet(id, designation),
      );

      const { classification, reason } = classifyReverification(
        old,
        fresh,
        checkError,
      );

      // BRF-133 STEG 2 — se motsvarande kommentar i BRF-131s
      // `physical-identity-reverification.service.ts`: ett blockerat fynd
      // materialiseras alltid som ett granskningsobjekt, oavsett dry-run/
      // skarpt läge.
      if (
        (classification === 'STRUCTURAL_CHANGE' ||
          classification === 'IDENTITY_CONFLICT') &&
        fresh
      ) {
        try {
          await this.reviewService.recordBlockedChange({
            brfId,
            verificationMode: 'REGISTER_UNIT_BASED',
            classification,
            reason,
            current: old,
            proposed: fresh,
            sourceRunLabel:
              'BRF-132 registerenhetsbaserad reverification-runner',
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
            `BRF-132: skrivning misslyckades för BRF ${brfId}: ${writeError}`,
          );
          return {
            brfId,
            brfName,
            outcome: 'ERROR',
            reason: `Klassificerad som ${classification} men skrivningen misslyckades: ${writeError}`,
            applied: false,
            registerUnitsUsed: inputs.map((i) => i.registerenhetId),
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
        registerUnitsUsed: inputs.map((i) => i.registerenhetId),
        before: snapshot(old),
        after: applied && after ? snapshot(after) : null,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`BRF-132: oväntat fel för BRF ${brfId}: ${message}`);
      return {
        brfId,
        brfName,
        outcome: 'ERROR',
        reason: message,
        applied: false,
        registerUnitsUsed: [],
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
