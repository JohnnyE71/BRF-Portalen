import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfBolagsverketCompareService } from '../compare/brf-bolagsverket-compare.service';
import { deriveCheckOutcome } from '../check/derive-check-outcome';
import { BolagsverketBulkCheckRun } from '../../../generated/prisma/client';

/**
 * Masskontroll av BRF-registret mot Bolagsverket - READ-ONLY vad gäller
 * BRF-data (se BrfBolagsverketCompareService.compare(), som denna tjänst
 * återanvänder OFÖRÄNDRAD per BRF - ingen parallell jämförelselogik).
 *
 * BRF-005C-ARKITEKTURBESLUT: masskontroll gör INGA nätverksanrop längre -
 * `compare()` jämför bara lokal Brf mot en redan importerad
 * `BolagsverketOrganisation`-snapshot (se snapshot/-mappen och
 * bulk-import/BolagsverketBulkImportService, som är den SEPARATA åtgärden
 * som faktiskt hämtar från Bolagsverket). Frågan nedan filtrerar därför
 * uttryckligen till BRF:er som REDAN har en importerad snapshot - en BRF
 * utan snapshot har inget att jämföra mot ännu ("aldrig kontrollerad", ett
 * fullt hanterat UI-läge, inte ett fel att räkna med här).
 *
 * ARKITEKTURBESLUT (avviker medvetet från document-discovery/DiscoveryRun-
 * mönstret, som kör synkront inom HTTP-anropet): ett fullt registervarv kan
 * ta lite tid även utan nätverksanrop (sekventiella DB-anrop per BRF) - för
 * konsekvens med `bulk-import` (som FAKTISKT är nätverksbunden och
 * rate-limiterad) återanvänds samma "fire-and-forget"-mönster: `start()`
 * skapar körningsraden synkront men kör själva loopen i bakgrunden.
 * Frontend pollar `GET .../bulk-check/latest` för status.
 *
 * `brfIds`: valfri explicit scope (BRF-005C, krav #10 - testisolering).
 * Utelämnad i produktion (hela registret). Se
 * BolagsverketBulkImportService för samma mönster och motivering.
 */
@Injectable()
export class BolagsverketBulkCheckService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly compareService: BrfBolagsverketCompareService,
  ) {}

  async start(brfIds?: string[]): Promise<BolagsverketBulkCheckRun> {
    const alreadyRunning = await this.prisma.bolagsverketBulkCheckRun.findFirst(
      { where: { status: 'RUNNING' } },
    );
    if (alreadyRunning) {
      throw new ConflictException(
        'En masskontroll mot Bolagsverket körs redan - vänta tills den är klar.',
      );
    }

    const brfs = await this.prisma.brf.findMany({
      where: {
        ...(brfIds ? { id: { in: brfIds } } : {}),
        organisationNumber: { not: null },
        bolagsverketOrganisation: { isNot: null },
      },
      select: { id: true },
    });

    const run = await this.prisma.bolagsverketBulkCheckRun.create({
      data: { status: 'RUNNING', totalCount: brfs.length },
    });

    // Medvetet INTE `await` - se klasskommentaren. Fel i bakgrundsloopen
    // fångas i sin helhet av runInBackground() (markerar körningen FAILED),
    // så detta kan aldrig bli en "unhandled rejection".
    void this.runInBackground(
      run.id,
      brfs.map((b) => b.id),
    );

    return run;
  }

  getLatest(): Promise<BolagsverketBulkCheckRun | null> {
    return this.prisma.bolagsverketBulkCheckRun.findFirst({
      orderBy: { startedAt: 'desc' },
    });
  }

  private async runInBackground(
    runId: string,
    brfIds: string[],
  ): Promise<void> {
    let checked = 0;
    let noDifferences = 0;
    let remoteOnlyOnly = 0;
    let hasDifferent = 0;
    let identityConflict = 0;
    let checkError = 0;

    try {
      for (const brfId of brfIds) {
        try {
          // Samma metod som den enskilda BRF-dialogen använder - skriver
          // ALDRIG till Brf-fält, bara till BolagsverketCheckResult
          // (kontrollhistorik) via compare()-anropet självt.
          const result = await this.compareService.compare(brfId);
          const { outcome } = deriveCheckOutcome(result);
          switch (outcome) {
            case 'NO_DIFFERENCES':
              noDifferences++;
              break;
            case 'REMOTE_ONLY_ONLY':
              remoteOnlyOnly++;
              break;
            case 'HAS_DIFFERENT':
              hasDifferent++;
              break;
            case 'IDENTITY_CONFLICT':
              identityConflict++;
              break;
            case 'CHECK_ERROR':
              // Når aldrig hit i praktiken - deriveCheckOutcome() härleder
              // bara ur en LYCKAD BrfComparisonResult (se check-error-grenen
              // nedan, som fångar de faktiska Bolagsverket-felen).
              checkError++;
              break;
          }
        } catch {
          // Ett fel på EN BRF stoppar ALDRIG resten av batchen. Om felet
          // kom från ett faktiskt Bolagsverket-anrop har compare() redan
          // sparat CHECK_ERROR i BolagsverketCheckResult åt oss.
          checkError++;
        }
        checked++;
        await this.prisma.bolagsverketBulkCheckRun.update({
          where: { id: runId },
          data: {
            checkedCount: checked,
            noDifferencesCount: noDifferences,
            remoteOnlyOnlyCount: remoteOnlyOnly,
            hasDifferentCount: hasDifferent,
            identityConflictCount: identityConflict,
            checkErrorCount: checkError,
          },
        });
      }

      await this.prisma.bolagsverketBulkCheckRun.update({
        where: { id: runId },
        data: { status: 'COMPLETED', completedAt: new Date() },
      });
    } catch (err) {
      await this.prisma.bolagsverketBulkCheckRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
}
