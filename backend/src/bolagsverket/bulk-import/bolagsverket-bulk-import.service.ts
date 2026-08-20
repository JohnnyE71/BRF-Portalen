import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfBolagsverketImportService } from '../snapshot/bolagsverket-organisation-import.service';
import { BolagsverketBulkImportRun } from '../../../generated/prisma/client';

/**
 * Massimport av Bolagsverkets organisationsdata (BRF-005C) - HÄMTAR OCH
 * UPSERTAR ENDAST `BolagsverketOrganisation`-snapshoten per BRF. Rör ALDRIG
 * Brf-fält (se GRUNDPRINCIPEN i schema.prisma). Helt separat åtgärd från
 * "Kontrollera alla mot Bolagsverket" (bulk-check/) - den senare är nu en
 * gratis lokal diff mot redan importerade snapshots, utan nätverksanrop.
 *
 * Återanvänder EXAKT samma arkitektur som BolagsverketBulkCheckService:
 * synkron körningsrad + "fire-and-forget" bakgrundsloop (se den klassens
 * kommentar för den fullständiga motiveringen), sekventiell körning (delar
 * samma rate-limiterade `BolagsverketClientService`-singleton via
 * `BrfBolagsverketImportService`), och ett fel per BRF stoppar aldrig resten.
 *
 * `brfIds`: valfri explicit scope (BRF-005C, krav #10 - testisolering).
 * Utelämnad i produktion (hela registret, som `bulk-check` alltid gjort).
 * Integrationstester ska ALLTID ange denna explicit, så en testkörning
 * ALDRIG kan röra de riktiga BRF:erna eller deras snapshots/körningshistorik
 * - genuin isolering istället för cleanup-efter-test.
 */
@Injectable()
export class BolagsverketBulkImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly importService: BrfBolagsverketImportService,
  ) {}

  async start(brfIds?: string[]): Promise<BolagsverketBulkImportRun> {
    const alreadyRunning =
      await this.prisma.bolagsverketBulkImportRun.findFirst({
        where: { status: 'RUNNING' },
      });
    if (alreadyRunning) {
      throw new ConflictException(
        'En massimport från Bolagsverket körs redan - vänta tills den är klar.',
      );
    }

    const brfs = await this.prisma.brf.findMany({
      where: brfIds
        ? { id: { in: brfIds }, organisationNumber: { not: null } }
        : { organisationNumber: { not: null } },
      select: { id: true },
    });

    const run = await this.prisma.bolagsverketBulkImportRun.create({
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

  getLatest(): Promise<BolagsverketBulkImportRun | null> {
    return this.prisma.bolagsverketBulkImportRun.findFirst({
      orderBy: { startedAt: 'desc' },
    });
  }

  private async runInBackground(
    runId: string,
    brfIds: string[],
  ): Promise<void> {
    let checked = 0;
    let imported = 0;
    let failed = 0;

    try {
      for (const brfId of brfIds) {
        try {
          // Skriver ENDAST till BolagsverketOrganisation (+ Source/
          // SourceReference) - se BrfBolagsverketImportService. Rör aldrig Brf.
          await this.importService.import(brfId);
          imported++;
        } catch {
          // Ett fel på EN BRF stoppar ALDRIG resten av batchen.
          failed++;
        }
        checked++;
        await this.prisma.bolagsverketBulkImportRun.update({
          where: { id: runId },
          data: {
            checkedCount: checked,
            importedCount: imported,
            failedCount: failed,
          },
        });
      }

      await this.prisma.bolagsverketBulkImportRun.update({
        where: { id: runId },
        data: { status: 'COMPLETED', completedAt: new Date() },
      });
    } catch (err) {
      await this.prisma.bolagsverketBulkImportRun.update({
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
