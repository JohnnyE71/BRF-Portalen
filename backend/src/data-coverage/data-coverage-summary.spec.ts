import { computeDataCoverageSummary } from './data-coverage-summary';

describe('BRF-043 DEL 2: computeDataCoverageSummary (ren summering over kommuner)', () => {
  it('summerar korrekt over flera kommuner utan att blanda ihop matten', () => {
    const summary = computeDataCoverageSummary({
      brfTotal: 213,
      totalAnnualReportDocuments: 61,
      documentSummaries: [
        {
          municipality: 'Göteborg',
          brfTotal: 161,
          brfWithVerifiedAnnualReport: 10,
          brfWithPendingAnnualReportCandidateOnly: 5,
          brfMissingAnnualReportEntirely: 146,
          coveragePercent: 6.2,
          byYear: [],
          brfWithVerifiedManagementReport: 0,
          brfWithPendingManagementReportCandidateOnly: 0,
        },
        {
          municipality: 'Mölndal',
          brfTotal: 27,
          brfWithVerifiedAnnualReport: 2,
          brfWithPendingAnnualReportCandidateOnly: 0,
          brfMissingAnnualReportEntirely: 25,
          coveragePercent: 7.4,
          byYear: [],
          brfWithVerifiedManagementReport: 0,
          brfWithPendingManagementReportCandidateOnly: 0,
        },
      ],
      boardSummaries: [
        {
          municipality: 'Göteborg',
          brfTotal: 161,
          brfWithBoardMember: 4,
          brfWithChairperson: 2,
          brfWithEmail: 0,
          brfWithPhone: 0,
          brfWithBothEmailAndPhone: 0,
          brfMissingEmail: 161,
          brfMissingPhone: 161,
          brfMissingAnyContact: 161,
          uniqueEmailCount: 0,
          uniquePhoneCount: 0,
          chairpersonWithEmail: 0,
          chairpersonWithPhone: 0,
          chairpersonWithBoth: 0,
          chairpersonMissingContact: 2,
          brfWithBoardRoleContact: 0,
          brfWithAnyContactReach: 0,
          brfMissingAnyContactReach: 161,
        },
      ],
      annualReportBoardMembers: [
        { brfId: 'brf-1', role: 'ORDFORANDE', email: null, phone: null },
        { brfId: 'brf-1', role: 'LEDAMOT', email: null, phone: null },
        { brfId: 'brf-2', role: 'LEDAMOT', email: 'a@b.se', phone: null },
      ],
      managingAgentSummaries: [
        {
          municipality: 'Göteborg',
          brfTotal: 161,
          brfWithAppliedManagingAgent: 1,
          brfWithAnyFinding: 5,
          brfWithFindingNotYetApplied: 4,
          brfWithNoIdentifiedManagingAgent: 156,
          appliedDistribution: { SBC: 1 },
          findingDistribution: { Nabo: 3, Riksbyggen: 2 },
        },
      ],
    });

    expect(summary.brfTotal).toBe(213);
    expect(summary.documents.totalAnnualReportDocuments).toBe(61);
    expect(summary.documents.brfWithAnyAnnualReport).toBe(12);
    expect(summary.documents.brfMissingAnnualReport).toBe(171);
    expect(summary.board.brfWithChairperson).toBe(2);
    expect(summary.board.brfWithAnyContactReach).toBe(0);
    expect(summary.board.brfMissingAnyContactReach).toBe(161);
    expect(summary.managingAgents.brfWithAppliedManagingAgent).toBe(1);
    expect(summary.managingAgents.brfWithFindingNotYetApplied).toBe(4);

    // BRF-044 DEL 12/13: helt separat rakning fran `board` ovan.
    expect(summary.annualReportBoardFindings.totalFindings).toBe(3);
    expect(summary.annualReportBoardFindings.brfWithBoardFindings).toBe(2);
    expect(summary.annualReportBoardFindings.brfWithChairpersonFound).toBe(1);
    expect(summary.annualReportBoardFindings.brfWithEmailFound).toBe(1);
    expect(summary.annualReportBoardFindings.brfWithPhoneFound).toBe(0);
  });

  it('tom indata ger 0 overallt, kraschar inte', () => {
    const summary = computeDataCoverageSummary({
      brfTotal: 0,
      totalAnnualReportDocuments: 0,
      documentSummaries: [],
      boardSummaries: [],
      annualReportBoardMembers: [],
      managingAgentSummaries: [],
    });
    expect(summary.documents.brfWithAnyAnnualReport).toBe(0);
    expect(summary.board.brfWithChairperson).toBe(0);
    expect(summary.managingAgents.brfWithAppliedManagingAgent).toBe(0);
    expect(summary.annualReportBoardFindings.brfWithBoardFindings).toBe(0);
  });
});
