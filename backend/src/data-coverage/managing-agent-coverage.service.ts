import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BrfManagingAgentCoverageRow,
  ManagingAgentDrillDownFilter,
  MunicipalityManagingAgentCoverageSummary,
  computeBrfManagingAgentCoverageRows,
  computeMunicipalityManagingAgentCoverageSummaries,
} from './managing-agent-coverage';

/**
 * BRF-043 DEL 6/13: hämtar `Brf` + `ManagingAgent` + samtliga
 * `MANAGEMENT_COMPANY_MENTION`-fynd i EXAKT 3 frågor totalt, oavsett antal
 * kommuner - samma "inga N+1"-princip som `BoardCoverageService`/
 * `DocumentCoverageService`. `ManagingAgent`-tabellen är liten (10 rader,
 * BRF-042) - hämtas i sin helhet för namnuppslagning, ingen join krävs.
 */
@Injectable()
export class ManagingAgentCoverageService {
  constructor(private readonly prisma: PrismaService) {}

  private async fetchBrfsAgentsAndFindings() {
    const [brfs, agents, findings] = await Promise.all([
      this.prisma.brf.findMany({
        select: {
          id: true,
          name: true,
          municipality: true,
          managingAgentId: true,
        },
      }),
      this.prisma.managingAgent.findMany({ select: { id: true, name: true } }),
      this.prisma.extractedFinding.findMany({
        where: { findingType: 'MANAGEMENT_COMPANY_MENTION' },
        select: {
          id: true,
          brfId: true,
          verificationStatus: true,
          proposedFields: true,
          correctedFields: true,
          identifiedManagingAgentId: true,
        },
      }),
    ]);
    return { brfs, agents, findings };
  }

  async getMunicipalitySummaries(): Promise<
    MunicipalityManagingAgentCoverageSummary[]
  > {
    const { brfs, agents, findings } = await this.fetchBrfsAgentsAndFindings();
    return computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings,
    });
  }

  /**
   * DEL 7/12: samma indata som summary ovan (3 frågor, oavsett kommun) -
   * kommunfiltreringen sker i den rena beräkningen, samma avvägning som
   * BoardCoverageService/DocumentCoverageService redan gör (BRF-populationen
   * är liten nog, ~213 rader, att detta är billigare än en extra, smalare
   * fråga per kommun).
   */
  async getBrfDrillDown(
    municipality: string,
    filter: ManagingAgentDrillDownFilter,
  ): Promise<BrfManagingAgentCoverageRow[]> {
    const { brfs, agents, findings } = await this.fetchBrfsAgentsAndFindings();
    const scopedBrfs = brfs.filter(
      (b) => (b.municipality ?? 'Okänd kommun') === municipality,
    );
    const scopedIds = new Set(scopedBrfs.map((b) => b.id));
    const scopedFindings = findings.filter((f) => scopedIds.has(f.brfId));
    return computeBrfManagingAgentCoverageRows({
      brfs: scopedBrfs,
      agents,
      findings: scopedFindings,
      filter,
    });
  }
}
