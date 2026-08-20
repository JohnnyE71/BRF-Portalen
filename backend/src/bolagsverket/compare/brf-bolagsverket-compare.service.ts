import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BrfForComparison,
  compareBrfWithBolagsverket,
} from '../diff/brf-comparison.service';
import { BrfComparisonResult } from '../diff/brf-comparison.types';
import {
  snapshotToOrganisationDto,
  StoredBolagsverketOrganisation,
} from '../snapshot/bolagsverket-organisation-snapshot.mapper';
import { BrfBolagsverketImportService } from '../snapshot/bolagsverket-organisation-import.service';
import { BolagsverketAddressSharingService } from '../snapshot/shared-address';
import { explainAddressDifferenceFromResult } from '../diff/address-difference-explanation';
import { deriveCheckOutcome } from '../check/derive-check-outcome';
import { recordCheckResult } from '../check/record-check-result';

export { BOLAGSVERKET_CLIENT } from '../bolagsverket-client.token';

/**
 * Minsta Prisma-yta denna tjänst behöver - gör kärnlogiken testbar utan
 * riktig databas. Samma mönster som pilot/bolagsverket-pilot.service.ts
 * (PilotBrfReader): ingen `select` i gränssnittet - den riktiga PrismaService
 * returnerar hela Brf-raden, som strukturellt uppfyller BrfForComparisonRow
 * (fler fält än nödvändigt, men det stör inte konsumenten).
 */
export interface BrfBolagsverketReader {
  brf: {
    findUnique: (args: {
      where: { id: string };
    }) => Promise<BrfForComparisonRow | null>;
  };
  bolagsverketOrganisation: {
    findUnique: (args: {
      where: { brfId: string };
    }) => Promise<
      (StoredBolagsverketOrganisation & { fetchedAt: Date }) | null
    >;
  };
}

export type BrfForComparisonRow = Omit<BrfForComparison, 'registeredAt'> & {
  registeredAt: Date | string | null;
};

function toIsoDateOrNull(value: Date | string | null): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return value.toISOString().slice(0, 10);
}

/**
 * Ren, testbar kärnfunktion: läser EN lokal Brf OCH dess lagrade
 * `BolagsverketOrganisation`-snapshot (om någon finns) och returnerar en
 * `BrfComparisonResult` - GÖR ALDRIG NÅGOT NÄTVERKSANROP (BRF-005C:
 * jämförelsen sker nu alltid mot en redan importerad snapshot, inte mot en
 * färsk Bolagsverket-hämtning - se `BrfBolagsverketImportService`/`refresh()`
 * nedan för den enda vägen en ny snapshot faktiskt hämtas). SKRIVER INGET
 * till databasen.
 *
 * Om ingen snapshot finns ännu (BRF:en har aldrig importerats) returneras
 * ett tomt, icke-jämfört resultat (`remoteFetchedAt: null`, `fields: []`) -
 * INTE ett fel. Det är ett fullt normalt, förväntat första-gången-läge, inte
 * en driftstörning.
 */
export async function compareBrfByIdWithBolagsverket(
  reader: BrfBolagsverketReader,
  brfId: string,
): Promise<BrfComparisonResult> {
  const local = await reader.brf.findUnique({ where: { id: brfId } });
  if (!local) {
    throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
  }
  if (!local.organisationNumber) {
    throw new UnprocessableEntityException(
      'BRF:en saknar organisationsnummer - kan inte jämföras mot Bolagsverket.',
    );
  }

  const snapshot = await reader.bolagsverketOrganisation.findUnique({
    where: { brfId },
  });
  if (!snapshot) {
    return {
      brfId: local.id,
      brfName: local.name,
      localOrganisationNumber: local.organisationNumber,
      queriedOrganisationNumber: local.organisationNumber,
      identityConflict: false,
      fields: [],
      remoteFetchedAt: null,
    };
  }

  const remote = snapshotToOrganisationDto(snapshot);
  const result = compareBrfWithBolagsverket(
    { ...local, registeredAt: toIsoDateOrNull(local.registeredAt) },
    remote,
  );
  return { ...result, remoteFetchedAt: snapshot.fetchedAt.toISOString() };
}

@Injectable()
export class BrfBolagsverketCompareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly importService: BrfBolagsverketImportService,
    private readonly addressSharingService: BolagsverketAddressSharingService,
  ) {}

  /**
   * READ-ONLY och GÖR INGET NÄTVERKSANROP (BRF-005C) - jämför bara lokal Brf
   * mot den redan importerade `BolagsverketOrganisation`-snapshoten. Skriver
   * ENDAST till `BolagsverketCheckResult` (kontrollhistorik, se schema.prisma)
   * - och ENDAST om en snapshot faktiskt finns (annars finns inget att
   * kontrollera ännu; `BolagsverketCheckResult` lämnas orört, "aldrig
   * kontrollerad" är redan ett fullt hanterat UI-läge). Återanvänder
   * oförändrad `compareBrfWithBolagsverket()`.
   */
  async compare(brfId: string): Promise<BrfComparisonResult> {
    const result = await compareBrfByIdWithBolagsverket(this.prisma, brfId);

    let addressDifferenceExplanation: BrfComparisonResult['addressDifferenceExplanation'] =
      null;
    if (result.remoteFetchedAt !== null) {
      const derived = deriveCheckOutcome(result);
      await recordCheckResult(this.prisma, {
        brfId,
        succeeded: true,
        outcome: derived.outcome,
        sameCount: derived.sameCount,
        differentCount: derived.differentCount,
        remoteOnlyCount: derived.remoteOnlyCount,
        localOnlyCount: derived.localOnlyCount,
        bothEmptyCount: derived.bothEmptyCount,
        differingFieldCount: derived.differingFieldCount,
        nameDifferent: derived.nameDifferent,
        careOfDifferent: derived.careOfDifferent,
        addressDifferentCount: derived.addressDifferentCount,
      });

      if (derived.addressDifferentCount > 0) {
        const otherBrfsSharingRemoteAddress =
          await this.addressSharingService.countOthersSharingAddress(brfId);
        addressDifferenceExplanation = explainAddressDifferenceFromResult(
          result,
          otherBrfsSharingRemoteAddress,
        );
      }
    }

    const { lastCheckedAt, lastAppliedAt } = await this.getAuditInfo(brfId);
    return {
      ...result,
      lastCheckedAt,
      lastAppliedAt,
      addressDifferenceExplanation,
    };
  }

  /**
   * Det ENDA stället en ny Bolagsverket-hämtning faktiskt triggas från den
   * enskilda BRF-dialogen ("Uppdatera från Bolagsverket", krav #4): hämtar
   * en färsk snapshot (`BrfBolagsverketImportService`) och kör sedan samma
   * `compare()` som ovan mot den precis uppdaterade snapshoten.
   */
  async refresh(brfId: string): Promise<BrfComparisonResult> {
    await this.importService.import(brfId);
    return this.compare(brfId);
  }

  /**
   * `lastCheckedAt`: senaste LYCKADE kontroll (BolagsverketCheckResult,
   * uppdaterad ovan - oavsett om apply skett). `lastAppliedAt`: senaste
   * faktiska fältskrivning (BrfFieldEvidence, från apply/-flödet, orört
   * här). Medvetet separata källor, tillsammans med `remoteFetchedAt`
   * (senaste HÄMTNING av snapshoten) - tre skilda begrepp, se
   * schema.prisma-kommentaren på BolagsverketOrganisation.
   */
  private async getAuditInfo(
    brfId: string,
  ): Promise<{ lastCheckedAt: string | null; lastAppliedAt: string | null }> {
    const [checkResult, latestEvidence] = await Promise.all([
      this.prisma.bolagsverketCheckResult.findUnique({
        where: { brfId },
        select: { lastSucceededAt: true },
      }),
      this.prisma.brfFieldEvidence.findFirst({
        where: {
          brfId,
          retractedAt: null,
          sourceReference: { source: { type: 'EXTERNAL_API' } },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);
    return {
      lastCheckedAt: checkResult?.lastSucceededAt?.toISOString() ?? null,
      lastAppliedAt: latestEvidence?.createdAt.toISOString() ?? null,
    };
  }
}
