import {
  BoardCoverageBrfInput,
  BoardCoverageContactInput,
  BoardCoverageMemberInput,
  computeBrfBoardCoverageRows,
  computeMunicipalityBoardCoverageSummaries,
} from './board-coverage';

const brfs: BoardCoverageBrfInput[] = [
  { id: 'brf-1', name: 'Brf Ett', municipality: 'Göteborg' },
  { id: 'brf-2', name: 'Brf Två', municipality: 'Göteborg' },
  { id: 'brf-3', name: 'Brf Tre', municipality: 'Mölndal' },
];

function member(
  overrides: Partial<BoardCoverageMemberInput>,
): BoardCoverageMemberInput {
  return {
    brfId: 'brf-1',
    name: 'Namn Namnsson',
    role: 'LEDAMOT',
    email: null,
    phone: null,
    verificationStatus: 'UNVERIFIED',
    ...overrides,
  };
}

function contact(
  overrides: Partial<BoardCoverageContactInput>,
): BoardCoverageContactInput {
  return {
    brfId: 'brf-1',
    category: 'BOARD_ROLE',
    email: 'styrelsen@brf1.se',
    verificationStatus: 'UNVERIFIED',
    ...overrides,
  };
}

describe('BRF-040A: computeMunicipalityBoardCoverageSummaries', () => {
  it('A. BRF med flera styrelsepersoner räknas en gång i brfWithBoardMember/brfWithEmail', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', name: 'Anna', email: 'anna@brf1.se' }),
      member({ brfId: 'brf-1', name: 'Bertil', email: 'bertil@brf1.se' }),
      member({ brfId: 'brf-1', name: 'Cecilia', email: null }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithBoardMember).toBe(1);
    expect(goteborg.brfWithEmail).toBe(1);
  });

  it('B. flera OLIKA e-postadresser för samma BRF räknas korrekt i uniqueEmailCount', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', email: 'anna@brf1.se' }),
      member({ brfId: 'brf-1', email: 'bertil@brf1.se' }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.uniqueEmailCount).toBe(2);
  });

  it('C. samma e-postadress duplicerad (även case-variant) räknas INTE dubbelt i uniqueEmailCount', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', email: 'Anna@Brf1.se' }),
      member({ brfId: 'brf-2', email: 'anna@brf1.se ' }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.uniqueEmailCount).toBe(1);
    expect(goteborg.brfWithEmail).toBe(2);
  });

  it('D. tom sträng/whitespace-e-post och -telefon räknas INTE som en kontaktuppgift', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', email: '', phone: '   ' }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithEmail).toBe(0);
    expect(goteborg.brfWithPhone).toBe(0);
    expect(goteborg.uniqueEmailCount).toBe(0);
    expect(goteborg.uniquePhoneCount).toBe(0);
  });

  it('E. BRF med e-post men inget telefonnummer räknas inte i brfWithBothEmailAndPhone', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', email: 'anna@brf1.se', phone: null }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithEmail).toBe(1);
    expect(goteborg.brfWithPhone).toBe(0);
    expect(goteborg.brfWithBothEmailAndPhone).toBe(0);
    expect(goteborg.brfMissingPhone).toBe(2);
  });

  it('F. BRF med telefon men ingen e-post räknas inte i brfWithBothEmailAndPhone', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', email: null, phone: '031-123456' }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithPhone).toBe(1);
    expect(goteborg.brfWithEmail).toBe(0);
    expect(goteborg.brfWithBothEmailAndPhone).toBe(0);
  });

  it('G. ordförande MED kontaktuppgifter räknas i chairpersonWithBoth', () => {
    const members: BoardCoverageMemberInput[] = [
      member({
        brfId: 'brf-1',
        role: 'ORDFORANDE',
        email: 'ordf@brf1.se',
        phone: '031-1',
      }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithChairperson).toBe(1);
    expect(goteborg.chairpersonWithEmail).toBe(1);
    expect(goteborg.chairpersonWithPhone).toBe(1);
    expect(goteborg.chairpersonWithBoth).toBe(1);
    expect(goteborg.chairpersonMissingContact).toBe(0);
  });

  it('G2. ordförande UTAN kontaktuppgifter räknas i chairpersonMissingContact, inte i chairpersonWithEmail/Phone', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', role: 'ORDFORANDE', email: null, phone: null }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithChairperson).toBe(1);
    expect(goteborg.chairpersonWithEmail).toBe(0);
    expect(goteborg.chairpersonWithPhone).toBe(0);
    expect(goteborg.chairpersonMissingContact).toBe(1);
  });

  it('en BRF utan ordförande påverkar aldrig chairperson-måtten', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', role: 'LEDAMOT', email: 'x@x.se' }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithChairperson).toBe(0);
    expect(goteborg.chairpersonWithEmail).toBe(0);
    expect(goteborg.chairpersonMissingContact).toBe(0);
  });

  it('kommuner separeras korrekt - Mölndals fynd påverkar aldrig Göteborgs summering', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-3', email: 'x@molndal.se' }),
    ];
    const summaries = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    const goteborg = summaries.find((s) => s.municipality === 'Göteborg')!;
    const molndal = summaries.find((s) => s.municipality === 'Mölndal')!;
    expect(goteborg.brfWithEmail).toBe(0);
    expect(molndal.brfWithEmail).toBe(1);
  });
});

describe('BRF-040A: computeBrfBoardCoverageRows (drill-down)', () => {
  const members: BoardCoverageMemberInput[] = [
    member({
      brfId: 'brf-1',
      role: 'ORDFORANDE',
      name: 'Anna',
      email: 'anna@brf1.se',
      phone: null,
    }),
    member({
      brfId: 'brf-2',
      role: 'LEDAMOT',
      name: 'Bertil',
      email: null,
      phone: null,
    }),
  ];

  it('H. filter=hasEmail returnerar EXAKT rätt BRF-population', () => {
    const rows = computeBrfBoardCoverageRows({
      brfs,
      members,
      filter: 'hasEmail',
    });
    expect(rows.map((r) => r.id)).toEqual(['brf-1']);
  });

  it('H2. filter=missingEmail returnerar de ÖVRIGA (inkl. BRF utan styrelse alls)', () => {
    const rows = computeBrfBoardCoverageRows({
      brfs,
      members,
      filter: 'missingEmail',
    });
    expect(rows.map((r) => r.id).sort()).toEqual(['brf-2', 'brf-3']);
  });

  it('H3. filter=all returnerar samtliga BRF:er i indatan', () => {
    const rows = computeBrfBoardCoverageRows({ brfs, members, filter: 'all' });
    expect(rows).toHaveLength(3);
  });

  it('H4. filter=hasChairperson returnerar endast BRF med ordförande', () => {
    const rows = computeBrfBoardCoverageRows({
      brfs,
      members,
      filter: 'hasChairperson',
    });
    expect(rows.map((r) => r.id)).toEqual(['brf-1']);
    expect(rows[0].chairpersonName).toBe('Anna');
  });

  it('H5. filter=missingAnyContact returnerar BRF utan vare sig e-post eller telefon', () => {
    const rows = computeBrfBoardCoverageRows({
      brfs,
      members,
      filter: 'missingAnyContact',
    });
    expect(rows.map((r) => r.id).sort()).toEqual(['brf-2', 'brf-3']);
  });
});

// ---------------------------------------------------------------------
// BRF-047 DEL 7-8: AKTUELL-filtrering (verificationStatus) och den nya
// "kontaktväg till styrelsen"-familjen (board-contactability.ts, DEL 5-6).
// ---------------------------------------------------------------------
describe('BRF-047: verificationStatus-filtrering (endast AKTUELLA rader räknas)', () => {
  it('en REJECTED styrelsemedlems e-post räknas INTE i brfWithEmail', () => {
    const members: BoardCoverageMemberInput[] = [
      member({
        brfId: 'brf-1',
        email: 'anna@brf1.se',
        verificationStatus: 'REJECTED',
      }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithEmail).toBe(0);
    expect(goteborg.brfWithBoardMember).toBe(0);
  });

  it('en OUTDATED styrelsemedlem (t.ex. ersatt efter en parserfix) räknas INTE som aktuell täckning', () => {
    const members: BoardCoverageMemberInput[] = [
      member({
        brfId: 'brf-1',
        role: 'ORDFORANDE',
        email: 'gammal@brf1.se',
        verificationStatus: 'OUTDATED',
      }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithChairperson).toBe(0);
    expect(goteborg.brfWithEmail).toBe(0);
  });

  it('en VERIFIED styrelsemedlem räknas som aktuell (samma som UNVERIFIED)', () => {
    const members: BoardCoverageMemberInput[] = [
      member({
        brfId: 'brf-1',
        email: 'anna@brf1.se',
        verificationStatus: 'VERIFIED',
      }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithEmail).toBe(1);
  });
});

describe('BRF-047 DEL 6-7: brfWithBoardRoleContact / brfWithAnyContactReach', () => {
  it('en AKTUELL BOARD_ROLE-kontakt räknas i brfWithBoardRoleContact/brfWithAnyContactReach, även UTAN någon namngiven styrelsemedlem', () => {
    const contacts: BoardCoverageContactInput[] = [
      contact({ brfId: 'brf-1', category: 'BOARD_ROLE' }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members: [],
      contacts,
    });
    expect(goteborg.brfWithBoardRoleContact).toBe(1);
    expect(goteborg.brfWithAnyContactReach).toBe(1);
    expect(goteborg.brfMissingAnyContactReach).toBe(1); // brf-2 saknar
  });

  it('en bekräftat allmän BRF_GENERAL-kontakt räknas ALDRIG i brfWithAnyContactReach ("aldrig ogrundat BRF_GENERAL")', () => {
    const contacts: BoardCoverageContactInput[] = [
      contact({
        brfId: 'brf-1',
        category: 'BRF_GENERAL',
        email: 'info@brf1.se',
      }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members: [],
      contacts,
    });
    expect(goteborg.brfWithBoardRoleContact).toBe(0);
    expect(goteborg.brfWithAnyContactReach).toBe(0);
  });

  it('en styrelsemedlems e-post ger brfWithAnyContactReach även utan någon BrfContact', () => {
    const members: BoardCoverageMemberInput[] = [
      member({ brfId: 'brf-1', email: 'anna@brf1.se' }),
    ];
    const [goteborg] = computeMunicipalityBoardCoverageSummaries({
      brfs,
      members,
    });
    expect(goteborg.brfWithAnyContactReach).toBe(1);
  });

  it('drill-down filter=hasBoardRoleContact/hasAnyContactReach/missingAnyContactReach returnerar exakt rätt BRF-population', () => {
    const contacts: BoardCoverageContactInput[] = [
      contact({ brfId: 'brf-1', category: 'BOARD_ROLE' }),
    ];
    expect(
      computeBrfBoardCoverageRows({
        brfs,
        members: [],
        contacts,
        filter: 'hasBoardRoleContact',
      }).map((r) => r.id),
    ).toEqual(['brf-1']);
    expect(
      computeBrfBoardCoverageRows({
        brfs,
        members: [],
        contacts,
        filter: 'hasAnyContactReach',
      }).map((r) => r.id),
    ).toEqual(['brf-1']);
    expect(
      computeBrfBoardCoverageRows({
        brfs,
        members: [],
        contacts,
        filter: 'missingAnyContactReach',
      })
        .map((r) => r.id)
        .sort(),
    ).toEqual(['brf-2', 'brf-3']);
  });
});
