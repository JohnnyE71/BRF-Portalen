import { MunicipalityCoverageSummary } from '../search-discovery/document-coverage';
import { MunicipalityBoardCoverageSummary } from './board-coverage';
import { MunicipalityManagingAgentCoverageSummary } from './managing-agent-coverage';

/**
 * BRF-043 DEL 2: de översta KPI-korten - en nationell totalsumma över
 * kommunerna. Ren reducering av de redan beräknade per-kommun-summeringarna
 * (document-coverage.ts/board-coverage.ts/managing-agent-coverage.ts) -
 * INGEN egen databasfråga, INGEN parallell räknelogik (DEL 1:s uttryckliga
 * krav). `totalAnnualReportDocuments` är det ENDA fältet här som avser
 * antal DOKUMENT snarare än antal DISTINKTA BRF:er (DEL 2 efterfrågar
 * uttryckligen båda) - hämtas separat av
 * `DataCoverageSummaryService.getSummary()` eftersom ingen av de befintliga
 * per-kommun-summeringarna redan bär det talet.
 */

/** BRF-044 DEL 12/13: minimalt indata för räkning av historiska styrelsefynd - se filkommentaren nedan. */
export interface AnnualReportBoardMemberInput {
  brfId: string;
  role: string;
  email: string | null;
  phone: string | null;
}

export interface DataCoverageSummary {
  brfTotal: number;
  documents: {
    totalAnnualReportDocuments: number;
    brfWithAnyAnnualReport: number;
    brfMissingAnnualReport: number;
  };
  board: {
    brfWithBoard: number;
    brfWithChairperson: number;
    brfWithEmail: number;
    brfWithPhone: number;
    brfWithBothEmailAndPhone: number;
    brfMissingAnyContact: number;
    uniqueEmailCount: number;
    uniquePhoneCount: number;
    /** BRF-047 DEL 7: se board-coverage.ts - personbunden e-post/telefon ELLER en BOARD_ROLE-kontakt, aldrig enbart en allmän BRF_GENERAL-brevlåda. */
    brfWithAnyContactReach: number;
    brfMissingAnyContactReach: number;
  };
  // BRF-044 DEL 12/13: MEDVETET ett HELT SEPARAT fält från `board` ovan -
  // `board` avser UTESLUTANDE aktuell masterdata (BoardMember.documentId
  // === null, se board-coverage.ts). Detta fält avser HISTORISKA fynd
  // extraherade ur årsredovisningar (documentId !== null) - en BRF räknas
  // här så fort MINST ETT dokument gett ett fynd, oavsett vilket år. Får
  // ALDRIG summeras ihop med `board` - de svarar på olika frågor ("vem
  // sitter i styrelsen NU" vs. "vad har vi identifierat i inskannade
  // årsredovisningar, ännu inte granskat mot aktuell masterdata").
  annualReportBoardFindings: {
    totalFindings: number;
    brfWithBoardFindings: number;
    brfWithChairpersonFound: number;
    brfWithEmailFound: number;
    brfWithPhoneFound: number;
  };
  managingAgents: {
    brfWithAppliedManagingAgent: number;
    brfWithAnyFinding: number;
    brfWithFindingNotYetApplied: number;
    brfWithNoIdentifiedManagingAgent: number;
  };
}

export function computeDataCoverageSummary(input: {
  brfTotal: number;
  totalAnnualReportDocuments: number;
  documentSummaries: MunicipalityCoverageSummary[];
  boardSummaries: MunicipalityBoardCoverageSummary[];
  annualReportBoardMembers: AnnualReportBoardMemberInput[];
  managingAgentSummaries: MunicipalityManagingAgentCoverageSummary[];
}): DataCoverageSummary {
  const documents = input.documentSummaries.reduce(
    (acc, s) => ({
      brfWithAnyAnnualReport:
        acc.brfWithAnyAnnualReport + s.brfWithVerifiedAnnualReport,
      brfMissingAnnualReport:
        acc.brfMissingAnnualReport + s.brfMissingAnnualReportEntirely,
    }),
    { brfWithAnyAnnualReport: 0, brfMissingAnnualReport: 0 },
  );

  const board = input.boardSummaries.reduce(
    (acc, s) => ({
      brfWithBoard: acc.brfWithBoard + s.brfWithBoardMember,
      brfWithChairperson: acc.brfWithChairperson + s.brfWithChairperson,
      brfWithEmail: acc.brfWithEmail + s.brfWithEmail,
      brfWithPhone: acc.brfWithPhone + s.brfWithPhone,
      brfWithBothEmailAndPhone:
        acc.brfWithBothEmailAndPhone + s.brfWithBothEmailAndPhone,
      brfMissingAnyContact: acc.brfMissingAnyContact + s.brfMissingAnyContact,
      uniqueEmailCount: acc.uniqueEmailCount + s.uniqueEmailCount,
      uniquePhoneCount: acc.uniquePhoneCount + s.uniquePhoneCount,
      brfWithAnyContactReach:
        acc.brfWithAnyContactReach + s.brfWithAnyContactReach,
      brfMissingAnyContactReach:
        acc.brfMissingAnyContactReach + s.brfMissingAnyContactReach,
    }),
    {
      brfWithBoard: 0,
      brfWithChairperson: 0,
      brfWithEmail: 0,
      brfWithPhone: 0,
      brfWithBothEmailAndPhone: 0,
      brfMissingAnyContact: 0,
      uniqueEmailCount: 0,
      uniquePhoneCount: 0,
      brfWithAnyContactReach: 0,
      brfMissingAnyContactReach: 0,
    },
  );

  const managingAgents = input.managingAgentSummaries.reduce(
    (acc, s) => ({
      brfWithAppliedManagingAgent:
        acc.brfWithAppliedManagingAgent + s.brfWithAppliedManagingAgent,
      brfWithAnyFinding: acc.brfWithAnyFinding + s.brfWithAnyFinding,
      brfWithFindingNotYetApplied:
        acc.brfWithFindingNotYetApplied + s.brfWithFindingNotYetApplied,
      brfWithNoIdentifiedManagingAgent:
        acc.brfWithNoIdentifiedManagingAgent +
        s.brfWithNoIdentifiedManagingAgent,
    }),
    {
      brfWithAppliedManagingAgent: 0,
      brfWithAnyFinding: 0,
      brfWithFindingNotYetApplied: 0,
      brfWithNoIdentifiedManagingAgent: 0,
    },
  );

  // uniqueEmailCount/uniquePhoneCount ovan är per-kommun-summor - eftersom
  // adresser i praktiken aldrig delas MELLAN kommuner i denna data
  // (verifierat: 0 e-postadresser/telefonnummer finns överhuvudtaget just
  // nu, se board-coverage.ts:s dokumenterade datafynd) är en enkel summa
  // korrekt idag. Om det i framtiden visar sig finnas en adress delad
  // MELLAN kommuner skulle denna summa räkna den en gång per kommun den
  // förekommer i - ett känt, medvetet accepterat undantag, dokumenterat
  // i slutrapporten snarare än löst med en fjärde databasfråga för ett
  // scenario som (ännu) inte existerar i verklig data.

  const boardBrfIds = new Set<string>();
  const chairBrfIds = new Set<string>();
  const emailBrfIds = new Set<string>();
  const phoneBrfIds = new Set<string>();
  for (const m of input.annualReportBoardMembers) {
    boardBrfIds.add(m.brfId);
    if (m.role === 'ORDFORANDE') chairBrfIds.add(m.brfId);
    if (m.email) emailBrfIds.add(m.brfId);
    if (m.phone) phoneBrfIds.add(m.brfId);
  }

  return {
    brfTotal: input.brfTotal,
    documents: {
      totalAnnualReportDocuments: input.totalAnnualReportDocuments,
      ...documents,
    },
    board,
    annualReportBoardFindings: {
      totalFindings: input.annualReportBoardMembers.length,
      brfWithBoardFindings: boardBrfIds.size,
      brfWithChairpersonFound: chairBrfIds.size,
      brfWithEmailFound: emailBrfIds.size,
      brfWithPhoneFound: phoneBrfIds.size,
    },
    managingAgents,
  };
}
