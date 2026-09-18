import { VerificationStatus } from '../../generated/prisma/client';
import {
  ManagingAgentCoverageBrfInput,
  ManagingAgentFindingInput,
  ManagingAgentNameInput,
  computeBrfManagingAgentCoverageRows,
  computeMunicipalityManagingAgentCoverageSummaries,
} from './managing-agent-coverage';

const brfs: ManagingAgentCoverageBrfInput[] = [
  {
    id: 'brf-1',
    name: 'Brf Ett',
    municipality: 'Göteborg',
    managingAgentId: null,
  },
  {
    id: 'brf-2',
    name: 'Brf Två',
    municipality: 'Göteborg',
    managingAgentId: null,
  },
  {
    id: 'brf-3',
    name: 'Brf Tre',
    municipality: 'Mölndal',
    managingAgentId: null,
  },
];

const agents: ManagingAgentNameInput[] = [
  { id: 'agent-hsb', name: 'HSB' },
  { id: 'agent-nabo', name: 'Nabo' },
  { id: 'agent-other', name: 'Fastum UBC Förvaltning AB' },
];

function finding(
  overrides: Partial<ManagingAgentFindingInput> & { brfId: string },
): ManagingAgentFindingInput {
  return {
    id: `finding-${Math.random()}`,
    verificationStatus: VerificationStatus.UNVERIFIED,
    proposedFields: {
      providerNameRaw: 'Nabo',
      normalizedName: 'Nabo',
      managementType: 'ECONOMIC',
      sourcePattern: 'AVTALET_MED',
    },
    correctedFields: null,
    identifiedManagingAgentId: null,
    ...overrides,
  };
}

describe('BRF-043 DEL 6/14: computeMunicipalityManagingAgentCoverageSummaries', () => {
  it('A. DISTINCT BRF-räkning: en BRF med FLERA fynd av samma leverantör räknas EN gång i brfWithAnyFinding', () => {
    const findings: ManagingAgentFindingInput[] = [
      finding({ brfId: 'brf-1' }),
      finding({ brfId: 'brf-1' }),
    ];
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings,
    });
    expect(goteborg.brfWithAnyFinding).toBe(1);
  });

  it('B. Brf.managingAgentId satt (applicerad) räknas i brfWithAppliedManagingAgent, INTE i brfWithFindingNotYetApplied', () => {
    const appliedBrfs: ManagingAgentCoverageBrfInput[] = [
      { ...brfs[0], managingAgentId: 'agent-hsb' },
      brfs[1],
      brfs[2],
    ];
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs: appliedBrfs,
      agents,
      findings: [],
    });
    expect(goteborg.brfWithAppliedManagingAgent).toBe(1);
    expect(goteborg.brfWithFindingNotYetApplied).toBe(0);
  });

  it('C. ett UNVERIFIED (PENDING) fynd räknas ALDRIG som applicerad förvaltare - hamnar i brfWithFindingNotYetApplied', () => {
    const findings: ManagingAgentFindingInput[] = [
      finding({
        brfId: 'brf-1',
        verificationStatus: VerificationStatus.UNVERIFIED,
      }),
    ];
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings,
    });
    expect(goteborg.brfWithAppliedManagingAgent).toBe(0);
    expect(goteborg.brfWithAnyFinding).toBe(1);
    expect(goteborg.brfWithFindingNotYetApplied).toBe(1);
  });

  it('D. ett REJECTED fynd räknas INTE som ett giltigt fynd - BRF:en hamnar i brfWithNoIdentifiedManagingAgent', () => {
    const findings: ManagingAgentFindingInput[] = [
      finding({
        brfId: 'brf-1',
        verificationStatus: VerificationStatus.REJECTED,
      }),
    ];
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings,
    });
    expect(goteborg.brfWithAnyFinding).toBe(0);
    expect(goteborg.brfWithNoIdentifiedManagingAgent).toBe(2);
  });

  it('E. TECHNICAL-fynd räknas fortfarande som ett giltigt dokumentfynd (typrestriktionen gäller endast apply, inte täckning)', () => {
    const findings: ManagingAgentFindingInput[] = [
      finding({
        brfId: 'brf-1',
        verificationStatus: VerificationStatus.VERIFIED,
        proposedFields: {
          providerNameRaw: 'Nabo',
          normalizedName: 'Nabo',
          managementType: 'TECHNICAL',
          sourcePattern: 'AVTALET_MED',
        },
      }),
    ];
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings,
    });
    expect(goteborg.brfWithAnyFinding).toBe(1);
    expect(goteborg.brfWithFindingNotYetApplied).toBe(1);
    expect(goteborg.findingDistribution['Nabo']).toBe(1);
  });

  it('F. en applicerad förvaltare OCH ett separat, ytterligare fynd (t.ex. teknisk utöver den applicerade ekonomiska) - båda räknas, ej motstridiga', () => {
    const appliedBrfs: ManagingAgentCoverageBrfInput[] = [
      { ...brfs[0], managingAgentId: 'agent-nabo' },
      brfs[1],
      brfs[2],
    ];
    const findings: ManagingAgentFindingInput[] = [
      finding({
        brfId: 'brf-1',
        verificationStatus: VerificationStatus.VERIFIED,
        identifiedManagingAgentId: 'agent-hsb',
        proposedFields: {
          providerNameRaw: 'HSB',
          normalizedName: 'HSB',
          managementType: 'TECHNICAL',
          sourcePattern: 'BYTTES_TILL',
        },
      }),
    ];
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs: appliedBrfs,
      agents,
      findings,
    });
    expect(goteborg.brfWithAppliedManagingAgent).toBe(1);
    expect(goteborg.brfWithAnyFinding).toBe(1);
    // Applicerad - findet räknas INTE som "ej applicerad" trots att just DETTA fynd inte är den applicerade kopplingen.
    expect(goteborg.brfWithFindingNotYetApplied).toBe(0);
  });

  it('G. fördelning per förvaltare (appliedDistribution) - okänt namn hamnar i "Övriga"', () => {
    const appliedBrfs: ManagingAgentCoverageBrfInput[] = [
      { ...brfs[0], managingAgentId: 'agent-hsb' },
      { ...brfs[1], managingAgentId: 'agent-other' },
      brfs[2],
    ];
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs: appliedBrfs,
      agents,
      findings: [],
    });
    expect(goteborg.appliedDistribution['HSB']).toBe(1);
    expect(goteborg.appliedDistribution['Övriga']).toBe(1);
  });

  it('kommuner separeras korrekt - Mölndals fynd påverkar aldrig Göteborgs summering', () => {
    const findings: ManagingAgentFindingInput[] = [finding({ brfId: 'brf-3' })];
    const summaries = computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings,
    });
    const goteborg = summaries.find((s) => s.municipality === 'Göteborg')!;
    const molndal = summaries.find((s) => s.municipality === 'Mölndal')!;
    expect(goteborg.brfWithAnyFinding).toBe(0);
    expect(molndal.brfWithAnyFinding).toBe(1);
  });

  it('en BRF varken applicerad eller med fynd räknas i brfWithNoIdentifiedManagingAgent', () => {
    const [goteborg] = computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings: [],
    });
    expect(goteborg.brfWithNoIdentifiedManagingAgent).toBe(2);
  });
});

describe('BRF-043 DEL 7/14: computeBrfManagingAgentCoverageRows (drill-down matchar exakt räknaren)', () => {
  it('H. filter=applied returnerar EXAKT samma population som brfWithAppliedManagingAgent anger', () => {
    const appliedBrfs = [
      { ...brfs[0], managingAgentId: 'agent-hsb' },
      brfs[1],
      brfs[2],
    ];
    const summaries = computeMunicipalityManagingAgentCoverageSummaries({
      brfs: appliedBrfs,
      agents,
      findings: [],
    });
    const goteborg = summaries.find((s) => s.municipality === 'Göteborg')!;
    const rows = computeBrfManagingAgentCoverageRows({
      brfs: appliedBrfs.filter((b) => b.municipality === 'Göteborg'),
      agents,
      findings: [],
      filter: 'applied',
    });
    expect(rows).toHaveLength(goteborg.brfWithAppliedManagingAgent);
    expect(rows.map((r) => r.id)).toEqual(['brf-1']);
    expect(rows[0].appliedAgentName).toBe('HSB');
  });

  it('I. filter=findingNotYetApplied returnerar EXAKT samma population som brfWithFindingNotYetApplied anger', () => {
    const findings: ManagingAgentFindingInput[] = [
      finding({
        brfId: 'brf-1',
        verificationStatus: VerificationStatus.UNVERIFIED,
      }),
    ];
    const summaries = computeMunicipalityManagingAgentCoverageSummaries({
      brfs,
      agents,
      findings,
    });
    const goteborg = summaries.find((s) => s.municipality === 'Göteborg')!;
    const rows = computeBrfManagingAgentCoverageRows({
      brfs: brfs.filter((b) => b.municipality === 'Göteborg'),
      agents,
      findings,
      filter: 'findingNotYetApplied',
    });
    expect(rows).toHaveLength(goteborg.brfWithFindingNotYetApplied);
    expect(rows.map((r) => r.id)).toEqual(['brf-1']);
    expect(rows[0].findings).toHaveLength(1);
  });

  it('J. filter=noneIdentified returnerar EXAKT samma population som brfWithNoIdentifiedManagingAgent anger', () => {
    const rows = computeBrfManagingAgentCoverageRows({
      brfs: brfs.filter((b) => b.municipality === 'Göteborg'),
      agents,
      findings: [],
      filter: 'noneIdentified',
    });
    expect(rows.map((r) => r.id).sort()).toEqual(['brf-1', 'brf-2']);
  });

  it('K. filter=all returnerar samtliga BRF:er i indatan', () => {
    const rows = computeBrfManagingAgentCoverageRows({
      brfs,
      agents,
      findings: [],
      filter: 'all',
    });
    expect(rows).toHaveLength(3);
  });
});
