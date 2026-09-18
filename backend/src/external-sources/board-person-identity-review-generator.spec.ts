import {
  BoardPersonIdentityGeneratorInputRow,
  buildBoardPersonIdentityReviewCandidates,
} from './board-person-identity-review-generator';

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `bm-${idCounter}`;
}

function row(
  overrides: Partial<BoardPersonIdentityGeneratorInputRow> & {
    brfId: string;
    name: string;
  },
): BoardPersonIdentityGeneratorInputRow {
  return {
    id: nextId(),
    personKey: null,
    verificationStatus: 'UNVERIFIED',
    role: 'LEDAMOT',
    roleSourceText: null,
    reportingYear: 2024,
    termYear: null,
    startDate: null,
    endDate: null,
    note: null,
    phone: null,
    email: null,
    documentId: null,
    document: null,
    sourceReferenceId: null,
    sourceReference: null,
    ...overrides,
  };
}

describe('BRF-145 (Board Person Identity Review): board-person-identity-review-generator', () => {
  beforeEach(() => {
    idCounter = 0;
  });

  it('är deterministisk: samma indata ger identisk output (inkl. fingerprint) vid upprepad körning', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'ORDFORANDE',
        reportingYear: 2025,
      }),
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'LEDAMOT',
        reportingYear: 2025,
      }),
    ];
    const result1 = buildBoardPersonIdentityReviewCandidates(rows);
    const result2 = buildBoardPersonIdentityReviewCandidates(rows);
    expect(result1).toEqual(result2);
    expect(result1.summary.populationFingerprint).toBe(
      result2.summary.populationFingerprint,
    );
  });

  it('grupperar ALDRIG över BRF-gränser - samma namn i två olika BRF blir två separata kandidater', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'ORDFORANDE',
        reportingYear: 2025,
      }),
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'LEDAMOT',
        reportingYear: 2025,
      }),
      row({
        brfId: 'brf-2',
        name: 'Granit Haxhijaj',
        role: 'KASSOR',
        reportingYear: 2025,
      }),
      row({
        brfId: 'brf-2',
        name: 'Granit Haxhijaj',
        role: 'LEDAMOT',
        reportingYear: 2025,
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(2);
    expect(new Set(candidates.map((c) => c.brfId))).toEqual(
      new Set(['brf-1', 'brf-2']),
    );
    for (const c of candidates) {
      expect(c.boardMemberIds.length).toBe(2);
    }
  });

  it('en genuin SAME_YEAR_ROLE_CONFLICT (ordförande+ledamot, samma dokument) klassas COMPATIBLE_ROLE_COMBINATION - "Granit Haxhijaj"-mönstret', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'LEDAMOT',
        reportingYear: 2024,
      }),
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'ORDFORANDE',
        reportingYear: 2025,
      }),
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'LEDAMOT',
        reportingYear: 2025,
      }),
      row({
        brfId: 'brf-1',
        name: 'Granit Haxhijaj',
        role: 'LEDAMOT',
        reportingYear: 2023,
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].blockers).toEqual(['SAME_YEAR_ROLE_CONFLICT:2025']);
    expect(candidates[0].roleConflictCategory).toBe(
      'COMPATIBLE_ROLE_COMBINATION',
    );
    expect(candidates[0].boardMemberIds).toHaveLength(4);
  });

  it('samma roll upprepad för samma år via flera dokument klassas POSSIBLE_DUPLICATE_EXTRACTION - "Lennart Jagemar"-mönstret', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Lennart Jagemar',
        role: 'SUPPLEANT',
        reportingYear: 2019,
        documentId: 'doc-a',
      }),
      row({
        brfId: 'brf-1',
        name: 'Lennart Jagemar',
        role: 'SUPPLEANT',
        reportingYear: 2020,
        documentId: 'doc-b',
      }),
      row({
        brfId: 'brf-1',
        name: 'Lennart Jagemar',
        role: 'SUPPLEANT',
        reportingYear: 2020,
        documentId: 'doc-c',
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].blockers).toEqual(['DUPLICATE_SAME_YEAR_ROLE:2020']);
    expect(candidates[0].roleConflictCategory).toBe(
      'POSSIBLE_DUPLICATE_EXTRACTION',
    );
  });

  it('en genuin rollkonflikt utan naturlig förklaring klassas TRUE_ROLE_CONFLICT', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Okänd Person',
        role: 'SUPPLEANT',
        reportingYear: 2024,
      }),
      row({
        brfId: 'brf-1',
        name: 'Okänd Person',
        role: 'ORDFORANDE',
        reportingYear: 2024,
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].roleConflictCategory).toBe('TRUE_ROLE_CONFLICT');
  });

  it('en redan korrekt länkad (ALREADY_LINKED) grupp blir ALDRIG en kandidat', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Redan Länkad',
        personKey: 'redan länkad',
        role: 'LEDAMOT',
        reportingYear: 2024,
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(0);
  });

  it('REJECTED-rader deltar aldrig i grupperingen (samma princip som BRF-144:s planner)', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Avvisad Person',
        role: 'LEDAMOT',
        reportingYear: 2024,
        verificationStatus: 'REJECTED',
      }),
      row({
        brfId: 'brf-1',
        name: 'Avvisad Person',
        role: 'ORDFORANDE',
        reportingYear: 2024,
        verificationStatus: 'REJECTED',
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(0);
  });

  it('en enskild rad utan grupp (ingen 2+ radblockerare) blir ALDRIG en kandidat', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Ensam Person',
        role: 'LEDAMOT',
        reportingYear: 2024,
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(0);
  });

  it('motstridiga telefonnummer utan rollkonflikt beskrivs i reason-texten', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Kontakt Person',
        role: 'LEDAMOT',
        reportingYear: 2024,
        phone: '0701234567',
      }),
      row({
        brfId: 'brf-1',
        name: 'Kontakt Person',
        role: 'LEDAMOT',
        reportingYear: 2023,
        phone: '0709999999',
      }),
    ];
    const { candidates } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].blockers).toContain('PHONE_CONFLICT');
    expect(candidates[0].reason).toMatch(/motstridiga telefonnummer/);
  });

  it('summary.reasonCategoryCounts summerar korrekt över samtliga kandidater', () => {
    const rows = [
      row({
        brfId: 'brf-1',
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        reportingYear: 2024,
      }),
      row({
        brfId: 'brf-1',
        name: 'Anna Andersson',
        role: 'LEDAMOT',
        reportingYear: 2024,
      }),
      row({
        brfId: 'brf-2',
        name: 'Bertil Berg',
        role: 'SUPPLEANT',
        reportingYear: 2024,
      }),
      row({
        brfId: 'brf-2',
        name: 'Bertil Berg',
        role: 'ORDFORANDE',
        reportingYear: 2024,
      }),
    ];
    const { summary } = buildBoardPersonIdentityReviewCandidates(rows);
    expect(summary.totalCandidateGroups).toBe(2);
    expect(summary.totalBrf).toBe(2);
    expect(summary.reasonCategoryCounts.COMPATIBLE_ROLE_COMBINATION).toBe(1);
    expect(summary.reasonCategoryCounts.TRUE_ROLE_CONFLICT).toBe(1);
  });
});
