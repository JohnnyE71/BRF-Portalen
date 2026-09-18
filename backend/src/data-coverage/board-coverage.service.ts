import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BoardDrillDownFilter,
  BrfBoardCoverageRow,
  MunicipalityBoardCoverageSummary,
  computeBrfBoardCoverageRows,
  computeMunicipalityBoardCoverageSummaries,
} from './board-coverage';

/**
 * BRF-040A DEL 3: hämtar `Brf` + AKTUELL styrelse (`BoardMember` där
 * `documentId=null`, se board-coverage.ts:s klasskommentar) i EXAKT 3
 * frågor totalt (BRF-047 DEL 7-8: en tredje fråga tillkom för `BrfContact`,
 * se board-coverage.ts:s `hasBoardRoleContact`/`hasAnyContactReach`),
 * oavsett antal kommuner - samma "inga N+1"-princip som
 * `DocumentCoverageService`/`MunicipalityDiscoverySummaryService`.
 */
@Injectable()
export class BoardCoverageService {
  constructor(private readonly prisma: PrismaService) {}

  private async fetchBrfsAndCurrentBoard() {
    const [brfs, members, contacts] = await Promise.all([
      this.prisma.brf.findMany({
        select: { id: true, name: true, municipality: true },
      }),
      this.prisma.boardMember.findMany({
        where: { documentId: null },
        select: {
          brfId: true,
          name: true,
          role: true,
          email: true,
          phone: true,
          verificationStatus: true,
        },
      }),
      // BRF-047 DEL 7-8: samma "aktuell" (dokumentId===null) avgränsning
      // som BoardMember ovan - en BOARD_ROLE-brevlåda omnämnd i en gammal
      // årsredovisning beskriver inte nödvändigtvis en väg till DAGENS
      // styrelse.
      this.prisma.brfContact.findMany({
        where: { documentId: null },
        select: {
          brfId: true,
          category: true,
          email: true,
          verificationStatus: true,
        },
      }),
    ]);
    return { brfs, members, contacts };
  }

  async getMunicipalitySummaries(): Promise<
    MunicipalityBoardCoverageSummary[]
  > {
    const { brfs, members, contacts } = await this.fetchBrfsAndCurrentBoard();
    return computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
      contacts,
    });
  }

  /**
   * DEL 3/12: samma indata som summary ovan (3 frågor, oavsett kommun) -
   * filtreringen till EN kommun sker i den rena beräkningen, inte i en
   * separat, smalare fråga. Ingen extra databasresa krävs eftersom hela
   * BRF-populationen redan är liten (~200 rader) - se DEL 3 i
   * sprintrapporten för avvägningen mot att kommun-skopa frågan.
   */
  async getBrfDrillDown(
    municipality: string,
    filter: BoardDrillDownFilter,
  ): Promise<BrfBoardCoverageRow[]> {
    const { brfs, members, contacts } = await this.fetchBrfsAndCurrentBoard();
    const scopedBrfs = brfs.filter(
      (b) => (b.municipality ?? 'Okänd kommun') === municipality,
    );
    const scopedIds = new Set(scopedBrfs.map((b) => b.id));
    const scopedMembers = members.filter((m) => scopedIds.has(m.brfId));
    const scopedContacts = contacts.filter((c) => scopedIds.has(c.brfId));
    return computeBrfBoardCoverageRows({
      brfs: scopedBrfs,
      members: scopedMembers,
      contacts: scopedContacts,
      filter,
    });
  }
}
