/**
 * BRF-145 — granskningskö för genuina, kvarvarande adresskällkonflikter
 * (BRF-postens korrespondensadress vs Bolagsverkets senaste snapshot) hos
 * BRF:er som ANNARS saknar en `BrfPhysicalAddress`-rad helt.
 *
 * Arkitektur (se docs/ARCHITECTURE.md för fullständig motivering):
 *
 *   discoverConflicts() → för varje BRF utan physical-identity-rad:
 *     buildAddressInputs() (OFÖRÄNDRAD, physical-address.service.ts)
 *     → resolvePhysicalAddress() (BRF-145-fixad: postnummer-tolerant)
 *     → status === 'CONFLICT'? → recordConflict() (idempotent, dedupe/supersede)
 *     → AddressSourceConflictReview (OPEN)
 *     → operatörsbeslut (useBrfSource/useBolagsverketSource/keepUnresolved)
 *     → server-side revalidation MOT LIVE källdata (aldrig ett blint beslut)
 *
 * Ett beslut skriver ALDRIG `BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding`
 * och sätter ALDRIG VERIFIED - det registrerar bara VILKEN adress som får
 * användas som fysisk kandidat i ett SENARE, separat steg (BRF-146). Ingen
 * bulk-approve - varje beslut är ett explicit, enskilt anrop.
 */
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AdministrativeAddress,
  classifyAddressShape,
  normalizePhysicalAddress,
} from '../address-shape';
import {
  buildAddressInputs,
  PrismaPhysicalAddressReader,
} from '../physical-address.service';
import {
  PhysicalAddressCandidate,
  PhysicalAddressResolution,
  resolvePhysicalAddress,
} from '../physical-address-resolver';
import { NoopLantmaterietAddressLookup } from '../lantmateriet-address-lookup';
import {
  computeAddressSourceFingerprint,
  computeAddressSourceReviewVersion,
} from './address-source-conflict-fingerprint';
import { describeAddressSourceConflict } from './address-source-conflict-taxonomy';
import {
  AddressSourceConflictDecisionType,
  Prisma,
} from '../../../generated/prisma/client';

export interface DiscoverConflictsResult {
  scanned: number;
  conflictsFound: number;
  created: number;
  superseded: number;
  unchanged: number;
}

export interface ConflictPreview {
  brfId: string;
  brfSourceAddress: AdministrativeAddress;
  bolagsverketSourceAddress: AdministrativeAddress;
  conflictReason: string;
}

export interface PreviewConflictsResult {
  scanned: number;
  conflicts: ConflictPreview[];
}

interface FoundConflict {
  brfId: string;
  brfCandidate: PhysicalAddressCandidate;
  bolagsverketCandidate: PhysicalAddressCandidate;
}

export interface DecisionInput {
  reviewVersion: string;
  decisionNote: string;
  decidedById?: string;
}

const noopLookup = new NoopLantmaterietAddressLookup();

@Injectable()
export class AddressSourceConflictReviewService {
  private readonly logger = new Logger(AddressSourceConflictReviewService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * STEG 19/34 — skannar samtliga BRF UTAN en `BrfPhysicalAddress`-rad
   * (samma population som BRF-143/BRF-144), löser varje ADRESS LOKALT (ingen
   * Lantmäteriet-/extern anrop - `NoopLantmaterietAddressLookup`+standard
   * Noop-delad-adress-risk) och skapar/superseder ett granskningsobjekt för
   * varje genuint kvarvarande CONFLICT. Idempotent: en oförändrad konflikt
   * återanvänder samma OPEN-objekt (STEG 20), en ändrad konflikt superseder
   * det gamla. Ingen behandling av BRF med en redan existerande rad (CANDIDATE/
   * UNRESOLVED/VERIFIED/CONFLICT-persisterade via Lantmäteriet-vägen) - se
   * moduldoc/BRF-144 STEG 0 för varför de är en HELT annan, opåverkad mängd.
   */
  /**
   * STEG 34 — read-only motsvarighet till `discoverConflicts()`: EXAKT samma
   * lokala klassificering (0 externa anrop, 0 skrivningar), men returnerar
   * bara listan i stället för att skapa/superseda granskningsobjekt. Avsedd
   * att köras FÖRE en skarp `discoverConflicts()`-körning (frys target-set,
   * räkna, kontrollera - samma prepare/dry-run-disciplin som BRF-134s
   * populationsmotor, fast utan behovet av en separat Run-modell här
   * eftersom hela operationen redan är en enda, snabb, lokal klassificering).
   */
  async previewConflicts(
    brfIds?: readonly string[],
  ): Promise<PreviewConflictsResult> {
    const found = await this.findConflicts(brfIds);
    return {
      scanned: found.scanned,
      conflicts: found.conflicts.map((c) => ({
        brfId: c.brfId,
        brfSourceAddress: c.brfCandidate.raw,
        bolagsverketSourceAddress: c.bolagsverketCandidate.raw,
        conflictReason: this.describeConflict(c),
      })),
    };
  }

  /**
   * STEG 19/34 — skannar samtliga BRF UTAN en `BrfPhysicalAddress`-rad
   * (samma population som BRF-143/BRF-144), löser varje ADRESS LOKALT (ingen
   * Lantmäteriet-/extern anrop - `NoopLantmaterietAddressLookup`+standard
   * Noop-delad-adress-risk) och skapar/superseder ett granskningsobjekt för
   * varje genuint kvarvarande CONFLICT. Idempotent: en oförändrad konflikt
   * återanvänder samma OPEN-objekt (STEG 20), en ändrad konflikt superseder
   * det gamla. Ingen behandling av BRF med en redan existerande rad (CANDIDATE/
   * UNRESOLVED/VERIFIED/CONFLICT-persisterade via Lantmäteriet-vägen) - se
   * moduldoc/BRF-144 STEG 0 för varför de är en HELT annan, opåverkad mängd.
   */
  async discoverConflicts(
    // Frivillig, explicit scope (testfixturer/en riktad omkörning) - default
    // (utelämnad) skannar HELA populationen utan `BrfPhysicalAddress`-rad,
    // exakt samma mängd som BRF-143/BRF-144 (den enda avsedda vägen för den
    // LIVE, engångs-körningen i STEG 34/CLI:t). Ett test som anropar denna
    // metod UTAN scope skulle annars skanna och skapa granskningsobjekt för
    // HELA den delade dev-databasens verkliga population - alltid farligt
    // (samma lärdom som BRF-062A/BRF-091: scope:a alltid ett tests egna
    // frågor till dess egna fixtur, aldrig en oscopad, delad datamängd).
    brfIds?: readonly string[],
  ): Promise<DiscoverConflictsResult> {
    const found = await this.findConflicts(brfIds);

    let created = 0;
    let superseded = 0;
    let unchanged = 0;

    for (const c of found.conflicts) {
      const result = await this.recordConflict({
        brfId: c.brfId,
        brfSourceAddress: c.brfCandidate.raw,
        bolagsverketSourceAddress: c.bolagsverketCandidate.raw,
      });
      if (result.created && result.superseded) superseded++;
      else if (result.created) created++;
      else unchanged++;
    }

    return {
      scanned: found.scanned,
      conflictsFound: found.conflicts.length,
      created,
      superseded,
      unchanged,
    };
  }

  private describeConflict(c: FoundConflict): string {
    return c.brfCandidate.normalized && c.bolagsverketCandidate.normalized
      ? describeAddressSourceConflict(
          c.brfCandidate.normalized,
          c.bolagsverketCandidate.normalized,
        )
      : 'Källorna anger olika fysiska adresser.';
  }

  /** Gemensam, read-only klassificeringskärna för `previewConflicts()`/`discoverConflicts()`. */
  private async findConflicts(brfIds?: readonly string[]): Promise<{
    scanned: number;
    conflicts: FoundConflict[];
  }> {
    const reader = new PrismaPhysicalAddressReader(this.prisma);
    const candidates = await this.prisma.brf.findMany({
      where: {
        physicalAddress: null,
        ...(brfIds ? { id: { in: [...brfIds] } } : {}),
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    const conflicts: FoundConflict[] = [];

    for (const { id: brfId } of candidates) {
      const model = await reader.read(brfId);
      const inputs = buildAddressInputs(model);
      const resolution = await resolvePhysicalAddress(
        brfId,
        inputs,
        noopLookup,
      );
      if (resolution.status !== 'CONFLICT') continue;

      const brfCandidate = this.eligibleCandidateOf(resolution, 'BRF_RECORD');
      const bolagsverketCandidate = this.eligibleCandidateOf(
        resolution,
        'BOLAGSVERKET',
      );
      // STEG 6/STEG 19 — denna kö representerar SPECIFIKT BRF_RECORD-vs-
      // BOLAGSVERKET-oenighet (de enda två källorna `buildAddressInputs()`
      // någonsin bygger utan dokumentevidens). Ett CONFLICT som av någon
      // annan anledning saknar endera sidan (borde strukturellt inte kunna
      // hända här) hoppas medvetet över snarare än att gissa.
      if (!brfCandidate || !bolagsverketCandidate) continue;

      conflicts.push({ brfId, brfCandidate, bolagsverketCandidate });
    }

    return { scanned: candidates.length, conflicts };
  }

  private eligibleCandidateOf(
    resolution: PhysicalAddressResolution,
    source: 'BRF_RECORD' | 'BOLAGSVERKET',
  ): PhysicalAddressCandidate | null {
    const candidate = resolution.candidates.find(
      (c) => c.source === source && c.eligible && c.normalized,
    );
    return candidate ?? null;
  }

  /**
   * STEG 20 — idempotent/duplicate-safe skapande, exakt samma mönster som
   * BRF-133s `recordBlockedChange()`: en oförändrad konflikt (samma
   * fingerprint) återanvänder det befintliga OPEN-objektet; en ÄNDRAD
   * konflikt superseder det gamla och skapar ett nytt.
   */
  private async recordConflict(input: {
    brfId: string;
    brfSourceAddress: AdministrativeAddress;
    bolagsverketSourceAddress: AdministrativeAddress;
  }): Promise<{ reviewId: string; created: boolean; superseded: boolean }> {
    const fingerprint = computeAddressSourceFingerprint(input);
    const existingOpen =
      await this.prisma.addressSourceConflictReview.findFirst({
        where: { brfId: input.brfId, status: 'OPEN' },
      });

    if (existingOpen) {
      if (existingOpen.fingerprint === fingerprint) {
        return { reviewId: existingOpen.id, created: false, superseded: false };
      }
      const createdRow = await this.createOpenReview(input, fingerprint);
      await this.prisma.addressSourceConflictReview.update({
        where: { id: existingOpen.id },
        data: { status: 'SUPERSEDED', supersededById: createdRow.id },
      });
      return { reviewId: createdRow.id, created: true, superseded: true };
    }

    const createdRow = await this.createOpenReview(input, fingerprint);
    return { reviewId: createdRow.id, created: true, superseded: false };
  }

  private async createOpenReview(
    input: {
      brfId: string;
      brfSourceAddress: AdministrativeAddress;
      bolagsverketSourceAddress: AdministrativeAddress;
    },
    fingerprint: string,
  ) {
    const a = normalizePhysicalAddress(input.brfSourceAddress);
    const b = normalizePhysicalAddress(input.bolagsverketSourceAddress);
    const conflictReason =
      a && b
        ? describeAddressSourceConflict(a, b)
        : 'Källorna anger olika fysiska adresser.';
    const reviewVersion = computeAddressSourceReviewVersion({
      fingerprint,
      status: 'OPEN',
    });
    return this.prisma.addressSourceConflictReview.create({
      data: {
        brfId: input.brfId,
        brfSourceAddress:
          input.brfSourceAddress as unknown as Prisma.InputJsonValue,
        bolagsverketSourceAddress:
          input.bolagsverketSourceAddress as unknown as Prisma.InputJsonValue,
        conflictReason,
        status: 'OPEN',
        fingerprint,
        reviewVersion,
      },
    });
  }

  async listReviews(
    options: {
      status?: 'OPEN' | 'RESOLVED' | 'STALE' | 'SUPERSEDED';
      municipality?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) {
    const page = options.page && options.page > 0 ? options.page : 1;
    const pageSize =
      options.pageSize && options.pageSize > 0 && options.pageSize <= 200
        ? options.pageSize
        : 50;
    const where: Prisma.AddressSourceConflictReviewWhereInput = {
      ...(options.status ? { status: options.status } : {}),
      ...(options.municipality
        ? { brf: { municipality: options.municipality } }
        : {}),
    };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.addressSourceConflictReview.count({ where }),
      this.prisma.addressSourceConflictReview.findMany({
        where,
        include: {
          brf: {
            select: {
              name: true,
              organisationNumber: true,
              municipality: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      items: items.map((i) => this.toListItem(i)),
      total,
      page,
      pageSize,
    };
  }

  async getReviewsForBrf(brfId: string) {
    const items = await this.prisma.addressSourceConflictReview.findMany({
      where: { brfId },
      include: {
        brf: {
          select: { name: true, organisationNumber: true, municipality: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return items.map((i) => this.toListItem(i));
  }

  async getReviewDetail(id: string) {
    const item = await this.prisma.addressSourceConflictReview.findUnique({
      where: { id },
      include: {
        brf: {
          select: { name: true, organisationNumber: true, municipality: true },
        },
        auditEvents: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!item)
      throw new NotFoundException(`Inget granskningsobjekt med id ${id}.`);
    return {
      ...this.toListItem(item),
      brfSourceAddress:
        item.brfSourceAddress as unknown as AdministrativeAddress,
      bolagsverketSourceAddress:
        item.bolagsverketSourceAddress as unknown as AdministrativeAddress,
      auditEvents: item.auditEvents.map((e) => ({
        id: e.id,
        decision: e.decision,
        outcome: e.outcome,
        note: e.note,
        createdAt: e.createdAt,
      })),
    };
  }

  private toListItem(
    item: Prisma.AddressSourceConflictReviewGetPayload<{
      include: {
        brf: {
          select: { name: true; organisationNumber: true; municipality: true };
        };
      };
    }>,
  ) {
    const brfShape = classifyAddressShape(
      item.brfSourceAddress as unknown as AdministrativeAddress,
    );
    const bolagsverketShape = classifyAddressShape(
      item.bolagsverketSourceAddress as unknown as AdministrativeAddress,
    );
    return {
      id: item.id,
      brfId: item.brfId,
      brfName: item.brf.name,
      organisationNumber: item.brf.organisationNumber,
      municipality: item.brf.municipality,
      status: item.status,
      conflictReason: item.conflictReason,
      reviewVersion: item.reviewVersion,
      decision: item.decision,
      decisionNote: item.decisionNote,
      decidedAt: item.decidedAt,
      brfSourceAddress:
        item.brfSourceAddress as unknown as AdministrativeAddress,
      brfSourceShape: brfShape,
      bolagsverketSourceAddress:
        item.bolagsverketSourceAddress as unknown as AdministrativeAddress,
      bolagsverketSourceShape: bolagsverketShape,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  /**
   * STEG 17 — den gemensamma server-side-revalideringen samtliga tre beslut
   * kör innan något sparas. Läser AKTUELL källdata LIVE (aldrig den lagrade
   * snapshoten) - om BRF:ens eller Bolagsverket-snapshotens adress hunnit
   * ändras sedan granskningsobjektet skapades markeras det STALE, aldrig ett
   * blint beslut mot inaktuellt underlag.
   */
  private async loadAndRevalidate(id: string, reviewVersion: string) {
    const item = await this.prisma.addressSourceConflictReview.findUnique({
      where: { id },
    });
    if (!item)
      throw new NotFoundException(`Inget granskningsobjekt med id ${id}.`);
    if (item.status !== 'OPEN') {
      throw new ConflictException({
        code: 'ADDRESS_SOURCE_CONFLICT_NOT_OPEN',
        message: `Granskningsobjektet är redan i ett terminalt tillstånd (${item.status}) - kan inte beslutas igen.`,
      });
    }

    const reader = new PrismaPhysicalAddressReader(this.prisma);
    const model = await reader.read(item.brfId);
    const liveFingerprint = computeAddressSourceFingerprint({
      brfSourceAddress: model.brf
        ? {
            careOf: model.brf.correspondenceCareOf,
            street: model.brf.correspondenceStreet,
            postalCode: model.brf.correspondencePostalCode,
            postalCity: model.brf.correspondencePostalCity,
          }
        : { careOf: null, street: null, postalCode: null, postalCity: null },
      bolagsverketSourceAddress: model.snapshot
        ? {
            careOf: model.snapshot.correspondenceCareOf,
            street: model.snapshot.correspondenceStreet,
            postalCode: model.snapshot.correspondencePostalCode,
            postalCity: model.snapshot.correspondencePostalCity,
          }
        : { careOf: null, street: null, postalCode: null, postalCity: null },
    });
    if (liveFingerprint !== item.fingerprint) {
      await this.prisma.addressSourceConflictReview.update({
        where: { id: item.id },
        data: { status: 'STALE' },
      });
      await this.logAuditEvent(item, null, 'STALE_BLOCKED', null);
      throw new ConflictException({
        code: 'ADDRESS_SOURCE_CONFLICT_STALE',
        message:
          'Källadresserna har ändrats sedan detta granskningsobjekt skapades - inget kan beslutas blint. Objektet är markerat inaktuellt.',
      });
    }

    const freshReviewVersion = computeAddressSourceReviewVersion({
      fingerprint: item.fingerprint,
      status: item.status,
    });
    if (freshReviewVersion !== reviewVersion) {
      throw new ConflictException({
        code: 'ADDRESS_SOURCE_CONFLICT_VERSION_MISMATCH',
        message:
          'Granskningsversionen matchar inte - underlaget kan ha ändrats. Ladda om och kontrollera igen.',
        currentReviewVersion: freshReviewVersion,
      });
    }

    return item;
  }

  private async logAuditEvent(
    item: { id: string; reviewVersion: string; fingerprint: string },
    decision: AddressSourceConflictDecisionType | null,
    outcome: string,
    note: string | null,
    decidedById?: string,
  ) {
    await this.prisma.addressSourceConflictAuditEvent.create({
      data: {
        reviewItemId: item.id,
        decision,
        reviewVersionAtEvent: item.reviewVersion,
        fingerprintAtEvent: item.fingerprint,
        outcome,
        note,
        decidedById: decidedById ?? null,
      },
    });
  }

  private async decide(
    id: string,
    decision: AddressSourceConflictDecisionType,
    input: DecisionInput,
  ) {
    const item = await this.loadAndRevalidate(id, input.reviewVersion);
    const updated = await this.prisma.addressSourceConflictReview.update({
      where: { id: item.id },
      data: {
        status: 'RESOLVED',
        decision,
        decisionNote: input.decisionNote,
        decidedAt: new Date(),
        decidedById: input.decidedById ?? null,
      },
    });
    await this.logAuditEvent(
      item,
      decision,
      'RESOLVED',
      input.decisionNote,
      input.decidedById,
    );
    this.logger.log(
      `BRF-145: adresskällkonflikt för BRF ${item.brfId} löst -> ${decision}.`,
    );
    return this.getReviewDetail(updated.id);
  }

  /**
   * STEG 16 — betyder ENDAST "denna adress får användas som fysisk
   * adresskandidat i ett senare, separat steg (BRF-146)". Skriver ALDRIG
   * `BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding`, sätter ALDRIG VERIFIED.
   */
  useBrfSourceAddress(id: string, input: DecisionInput) {
    return this.decide(id, 'USE_BRF_SOURCE_ADDRESS', input);
  }

  useBolagsverketSourceAddress(id: string, input: DecisionInput) {
    return this.decide(id, 'USE_BOLAGSVERKET_ADDRESS', input);
  }

  /** STEG 16 — fortsätter blockera nedströms (STEG 25: `KEEP_UNRESOLVED` ger aldrig en effectivePhysicalAddress). */
  keepUnresolved(id: string, input: DecisionInput) {
    return this.decide(id, 'KEEP_UNRESOLVED', input);
  }

  /**
   * STEG 25 — den enda platsen som härleder en "effektiv fysisk adress" ur
   * ett granskningsbeslut. Returnerar `null` om granskningen inte är
   * OPEN/RESOLVED-med-ett-USE_*-beslut ELLER om den blivit STALE/SUPERSEDED
   * sedan dess - en framtida konsument (BRF-146) FÅR ALDRIG anta att ett
   * gammalt `decision`-fält fortfarande är giltigt utan att gå via denna
   * metod (som implicit kräver att `status` fortfarande är RESOLVED).
   */
  async getEffectivePhysicalAddress(
    brfId: string,
  ): Promise<AdministrativeAddress | null> {
    const item = await this.prisma.addressSourceConflictReview.findFirst({
      where: { brfId, status: 'RESOLVED' },
      orderBy: { decidedAt: 'desc' },
    });
    if (!item || !item.decision || item.decision === 'KEEP_UNRESOLVED')
      return null;
    return item.decision === 'USE_BRF_SOURCE_ADDRESS'
      ? (item.brfSourceAddress as unknown as AdministrativeAddress)
      : (item.bolagsverketSourceAddress as unknown as AdministrativeAddress);
  }
}
