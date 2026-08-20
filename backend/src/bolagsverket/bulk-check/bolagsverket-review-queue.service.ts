import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BolagsverketCheckOutcome } from '../../../generated/prisma/client';
import { compareBrfWithBolagsverket } from '../diff/brf-comparison.service';
import {
  AddressDifferenceExplanation,
  explainAddressDifferenceFromResult,
} from '../diff/address-difference-explanation';
import { snapshotToOrganisationDto } from '../snapshot/bolagsverket-organisation-snapshot.mapper';
import { BolagsverketAddressSharingService } from '../snapshot/shared-address';

/**
 * BRF-005D: "behöver granskas" betyder numera INTE längre "har någon
 * DIFFERENT/REMOTE_ONLY" (det gjorde nästan alla 199 BRF:er, mest på grund
 * av det systematiska namnfältet - se granskningskö-sprintens grundprincip).
 * Endast genuint åtgärdskrävande tillstånd räknas hit: identitetskonflikt,
 * kontrollfel, och en faktisk ADRESSAVVIKELSE (som kan betyda att BRF:ens
 * lokala korrespondensadress är inaktuell). Namn- och c/o-skillnader är
 * fortsatt filtrerbara i UI:t, men flaggas inte som "behöver granskas" här.
 */
const NEEDS_REVIEW_OUTCOMES: BolagsverketCheckOutcome[] = [
  'IDENTITY_CONFLICT',
  'CHECK_ERROR',
];

/**
 * BRF-005D: sorteringsprioritet i granskningskön. Adressavvikelse
 * prioriteras uttryckligen högre än en ensam namn- eller c/o-skillnad (se
 * grundprincipen: "Adressavvikelse... bör prioriteras för granskning" medan
 * "Informationsskillnad" som namn kan vara helt legitimt).
 */
function reviewPriority(item: {
  outcome: BolagsverketCheckOutcome | null;
  addressDifferentCount: number;
  careOfDifferent: boolean;
  nameDifferent: boolean;
}): number {
  if (item.outcome === 'IDENTITY_CONFLICT') return 0;
  if (item.outcome === 'CHECK_ERROR') return 1;
  if (item.addressDifferentCount > 0) return 2;
  if (item.careOfDifferent) return 3;
  if (item.nameDifferent) return 4;
  if (item.outcome === null) return 6; // aldrig kontrollerad
  return 5;
}

export interface BrfCheckStatusItem {
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  outcome: BolagsverketCheckOutcome | null;
  sameCount: number;
  differentCount: number;
  remoteOnlyCount: number;
  localOnlyCount: number;
  bothEmptyCount: number;
  /** = differentCount + remoteOnlyCount - "total antal relevanta avvikelser". */
  differingFieldCount: number;
  /** BRF-005D: fältspecifik klassificering - se check/derive-check-outcome.ts. */
  nameDifferent: boolean;
  careOfDifferent: boolean;
  addressDifferentCount: number;
  /**
   * BRF-005E: REN, härledd förklaring till adressavvikelsen (eller `null`
   * om `addressDifferentCount === 0`). Beräknas VID LÄSNING (ingen ny
   * databaslagring) - se BolagsverketAddressSharingService/
   * diff/address-difference-explanation.ts.
   */
  addressDifferenceExplanation: AddressDifferenceExplanation | null;
  identityConflict: boolean;
  lastAttemptedAt: string | null;
  lastSucceededAt: string | null;
  errorMessage: string | null;
  /** Identitetskonflikt, kontrollfel eller adressavvikelse - se NEEDS_REVIEW_OUTCOMES/reviewPriority ovan. */
  needsReview: boolean;
}

/**
 * READ-ONLY. Läser bara `BolagsverketCheckResult` (kontrollhistorik) - rör
 * aldrig Brf-fält. Delar mappningslogik mellan den fullständiga
 * registeröversikten och den filtrerade granskningskön, så de alltid är
 * konsekventa med varandra.
 */
@Injectable()
export class BolagsverketReviewQueueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly addressSharingService: BolagsverketAddressSharingService,
  ) {}

  /**
   * Samtliga BRF:er med organisationsnummer, inklusive de som aldrig
   * kontrollerats. Sorterad efter BRF-005D:s prioritetsordning
   * (identitetskonflikt > kontrollfel > adressavvikelse > c/o-skillnad >
   * namnskillnad > inga avvikelser > aldrig kontrollerad).
   */
  async listAllWithCheckStatus(): Promise<BrfCheckStatusItem[]> {
    const brfs = await this.prisma.brf.findMany({
      where: { organisationNumber: { not: null } },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        bolagsverketCheckResult: true,
      },
      orderBy: { name: 'asc' },
    });
    const items = brfs.map((brf) => toCheckStatusItem(brf));
    const withExplanations = await this.attachAddressExplanations(items);
    return withExplanations.sort(compareByReviewPriority);
  }

  /** Endast BRF:er som genuint behöver granskas (identitetskonflikt/kontrollfel/adressavvikelse). */
  async listNeedsReview(): Promise<BrfCheckStatusItem[]> {
    const rows = await this.prisma.bolagsverketCheckResult.findMany({
      where: {
        OR: [
          { outcome: { in: NEEDS_REVIEW_OUTCOMES } },
          { addressDifferentCount: { gt: 0 } },
        ],
      },
      include: {
        brf: { select: { id: true, name: true, organisationNumber: true } },
      },
    });
    const items = rows.map((row) =>
      toCheckStatusItem({
        id: row.brf.id,
        name: row.brf.name,
        organisationNumber: row.brf.organisationNumber,
        bolagsverketCheckResult: row,
      }),
    );
    const withExplanations = await this.attachAddressExplanations(items);
    return withExplanations.sort(compareByReviewPriority);
  }

  /**
   * BRF-005E: beräknar `addressDifferenceExplanation` VID LÄSNING för de
   * (normalt en delmängd av registret) BRF:er som faktiskt har en
   * adressavvikelse - kör om den OFÖRÄNDRADE `compareBrfWithBolagsverket()`
   * mot redan lagrad Brf+snapshot-data (INGA externa API-anrop). Delad-
   * adress-räkningen (för LIKELY_MANAGER_ADDRESS) hämtas EN gång och
   * återanvänds för samtliga rader, inte per BRF.
   */
  private async attachAddressExplanations(
    items: BrfCheckStatusItem[],
  ): Promise<BrfCheckStatusItem[]> {
    const addressDifferentIds = items
      .filter((i) => i.addressDifferentCount > 0)
      .map((i) => i.brfId);
    if (addressDifferentIds.length === 0) return items;

    const [brfs, sharedAddressCounts] = await Promise.all([
      this.prisma.brf.findMany({
        where: { id: { in: addressDifferentIds } },
        include: { bolagsverketOrganisation: true },
      }),
      this.addressSharingService.getSharedAddressCounts(),
    ]);

    const explanationByBrfId = new Map<
      string,
      AddressDifferenceExplanation | null
    >();
    for (const brf of brfs) {
      if (!brf.bolagsverketOrganisation) continue;
      const remote = snapshotToOrganisationDto(brf.bolagsverketOrganisation);
      const result = compareBrfWithBolagsverket(
        {
          ...brf,
          registeredAt: brf.registeredAt
            ? brf.registeredAt.toISOString().slice(0, 10)
            : null,
        },
        remote,
      );
      explanationByBrfId.set(
        brf.id,
        explainAddressDifferenceFromResult(
          result,
          sharedAddressCounts.get(brf.id) ?? 0,
        ),
      );
    }

    return items.map((item) => ({
      ...item,
      addressDifferenceExplanation: explanationByBrfId.get(item.brfId) ?? null,
    }));
  }
}

interface BrfWithCheckResult {
  id: string;
  name: string;
  organisationNumber: string | null;
  bolagsverketCheckResult: {
    outcome: BolagsverketCheckOutcome;
    sameCount: number;
    differentCount: number;
    remoteOnlyCount: number;
    localOnlyCount: number;
    bothEmptyCount: number;
    differingFieldCount: number;
    nameDifferent: boolean;
    careOfDifferent: boolean;
    addressDifferentCount: number;
    lastAttemptedAt: Date;
    lastSucceededAt: Date | null;
    errorMessage: string | null;
  } | null;
}

function toCheckStatusItem(brf: BrfWithCheckResult): BrfCheckStatusItem {
  const check = brf.bolagsverketCheckResult;
  return {
    brfId: brf.id,
    brfName: brf.name,
    organisationNumber: brf.organisationNumber,
    outcome: check?.outcome ?? null,
    sameCount: check?.sameCount ?? 0,
    differentCount: check?.differentCount ?? 0,
    remoteOnlyCount: check?.remoteOnlyCount ?? 0,
    localOnlyCount: check?.localOnlyCount ?? 0,
    bothEmptyCount: check?.bothEmptyCount ?? 0,
    differingFieldCount: check?.differingFieldCount ?? 0,
    nameDifferent: check?.nameDifferent ?? false,
    careOfDifferent: check?.careOfDifferent ?? false,
    addressDifferentCount: check?.addressDifferentCount ?? 0,
    addressDifferenceExplanation: null, // fylls i av attachAddressExplanations()
    identityConflict: check?.outcome === 'IDENTITY_CONFLICT',
    lastAttemptedAt: check?.lastAttemptedAt.toISOString() ?? null,
    lastSucceededAt: check?.lastSucceededAt?.toISOString() ?? null,
    errorMessage: check?.errorMessage ?? null,
    needsReview:
      !!check &&
      (NEEDS_REVIEW_OUTCOMES.includes(check.outcome) ||
        check.addressDifferentCount > 0),
  };
}

function compareByReviewPriority(
  a: BrfCheckStatusItem,
  b: BrfCheckStatusItem,
): number {
  const aPriority = reviewPriority(a);
  const bPriority = reviewPriority(b);
  if (aPriority !== bPriority) return aPriority - bPriority;
  return b.differingFieldCount - a.differingFieldCount;
}
