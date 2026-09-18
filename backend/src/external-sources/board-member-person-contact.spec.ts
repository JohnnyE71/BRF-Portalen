import {
  PersonContactSourceRow,
  analyzeContactCandidates,
  buildPersonBoardViews,
  collectContactCandidates,
  effectivePersonKey,
  groupBoardMembersByPerson,
  selectCurrentBoardMemberRow,
} from './board-member-person-contact';

/**
 * BRF-143 STEG 11 — täcker samtliga tolv uttryckligen begärda scenarier
 * (#1-10 här som ren enhetstestning av denna fil, #11-12 verifierade separat
 * i browser/integrationstester, se board-contact-142.integration.spec.ts och
 * slutrapporten).
 */

let idCounter = 0;
function row(
  overrides: Partial<PersonContactSourceRow> = {},
): PersonContactSourceRow {
  idCounter += 1;
  return {
    id: overrides.id ?? `row-${idCounter}`,
    name: 'Anna Andersson',
    role: 'LEDAMOT',
    personKey: null,
    phone: null,
    email: null,
    startDate: null,
    endDate: null,
    reportingYear: null,
    documentId: null,
    verificationStatus: 'UNVERIFIED',
    lastObservedAt: '2026-01-01T00:00:00.000Z',
    contactMethod: null,
    contactSourceLabel: null,
    contactSourceUrl: null,
    contactRegisteredAt: null,
    provenance: null,
    ...overrides,
  };
}

describe('effectivePersonKey / groupBoardMembersByPerson (STEG 2)', () => {
  it('#1 samma person över flera år -> ett personKey', () => {
    const rows = [
      row({ id: 'a1', name: 'Anna Andersson', reportingYear: 2024 }),
      row({ id: 'a2', name: 'Anna Andersson', reportingYear: 2025 }),
      row({
        id: 'a3',
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        reportingYear: 2026,
      }),
    ];
    const groups = groupBoardMembersByPerson(rows);
    expect(groups.size).toBe(1);
    expect([...groups.values()][0]).toHaveLength(3);
  });

  it('#2 olika personer med liknande namn -> ingen felaktig merge', () => {
    const rows = [
      row({ id: 'b1', name: 'Anna Andersson' }),
      row({ id: 'b2', name: 'Anna Andersson-Berg' }),
      row({ id: 'b3', name: 'Anna Persson' }),
    ];
    const groups = groupBoardMembersByPerson(rows);
    expect(groups.size).toBe(3);
  });

  it('normaliserar whitespace/skiftläge men slår ALDRIG ihop olika namn', () => {
    expect(
      effectivePersonKey({ name: 'Anna  Andersson', personKey: null }),
    ).toBe(effectivePersonKey({ name: 'anna andersson', personKey: null }));
    expect(
      effectivePersonKey({ name: 'Anna Andersson', personKey: null }),
    ).not.toBe(
      effectivePersonKey({ name: 'Anna Anderssons', personKey: null }),
    );
  });

  it('en lagrad personKey vinner alltid över en live-beräknad (ingen omberäkning för rader som redan har en)', () => {
    expect(
      effectivePersonKey({ name: 'Vad som helst', personKey: 'fast-nyckel' }),
    ).toBe('fast-nyckel');
  });
});

describe('selectCurrentBoardMemberRow (STEG 3)', () => {
  it('#5 en verifierad rad med AKTIV mandatperiod prioriteras över en äldre, avslutad', () => {
    const active = row({
      id: 'active',
      verificationStatus: 'VERIFIED',
      startDate: '2026-01-01',
      endDate: null,
      reportingYear: 2025,
    });
    const ended = row({
      id: 'ended',
      verificationStatus: 'VERIFIED',
      startDate: '2020-01-01',
      endDate: '2025-01-01',
      reportingYear: 2024,
    });
    expect(selectCurrentBoardMemberRow([ended, active])?.id).toBe('active');
  });

  it('#6 en OUTDATED/overifierad rad kan användas när inget bättre finns (historisk kontakt som fallback)', () => {
    const onlyOutdated = row({ id: 'only', verificationStatus: 'OUTDATED' });
    expect(selectCurrentBoardMemberRow([onlyOutdated])?.id).toBe('only');
  });

  it('ett rent årtal får ALDRIG ensamt slå en starkare (verifierad, aktiv) signal', () => {
    const newerButUnverified = row({
      id: 'newer-unverified',
      verificationStatus: 'UNVERIFIED',
      reportingYear: 2026,
    });
    const olderButVerifiedActive = row({
      id: 'older-verified-active',
      verificationStatus: 'VERIFIED',
      startDate: '2020-01-01',
      endDate: null,
      reportingYear: 2020,
    });
    expect(
      selectCurrentBoardMemberRow([newerButUnverified, olderButVerifiedActive])
        ?.id,
    ).toBe('older-verified-active');
  });

  it('är deterministisk vid en fullständig oavgjord situation (samma id-baserade tiebreak varje gång)', () => {
    const a = row({ id: 'a-tie', verificationStatus: 'VERIFIED' });
    const b = row({ id: 'b-tie', verificationStatus: 'VERIFIED' });
    const result1 = selectCurrentBoardMemberRow([b, a])?.id;
    const result2 = selectCurrentBoardMemberRow([a, b])?.id;
    expect(result1).toBe(result2);
    expect(result1).toBe('a-tie');
  });

  it('tom lista ger null', () => {
    expect(selectCurrentBoardMemberRow([])).toBeNull();
  });
});

describe('collectContactCandidates - normalisering (STEG 4)', () => {
  it('#3 samma telefon i olika format identifieras som samma kontakt', () => {
    const rows = [
      row({ id: 'p1', phone: '070-123 45 67' }),
      row({ id: 'p2', phone: '0701234567' }),
      row({ id: 'p3', phone: '+46 70 123 45 67' }),
    ];
    const candidates = collectContactCandidates(rows, 'PHONE');
    const normalizedValues = new Set(candidates.map((c) => c.normalizedValue));
    expect(normalizedValues.size).toBe(1);
    // Originalvärdena förstörs ALDRIG - alla tre bevaras ordagrant.
    expect(candidates.map((c) => c.value).sort()).toEqual(
      ['+46 70 123 45 67', '070-123 45 67', '0701234567'].sort(),
    );
  });

  it('#4 samma e-post med olika casing identifieras som samma kontakt', () => {
    const rows = [
      row({ id: 'e1', email: 'Anna.Andersson@Brf.se' }),
      row({ id: 'e2', email: 'anna.andersson@brf.se' }),
    ];
    const candidates = collectContactCandidates(rows, 'EMAIL');
    expect(new Set(candidates.map((c) => c.normalizedValue)).size).toBe(1);
    expect(candidates[0].value).toBe('Anna.Andersson@Brf.se'); // orört originalvärde
  });

  it('en REJECTED rads kontaktvärde är aldrig en kandidat (filtreras redan bort av buildPersonBoardViews, se den sviten)', () => {
    // collectContactCandidates() själv filtrerar inte REJECTED - det görs en
    // nivå upp (buildPersonBoardViews) eftersom en REJECTED rad ändå aldrig
    // ska GRUPPERAS in i en person. Detta test dokumenterar den gränsen.
    const rows = [
      row({ id: 'r1', phone: '0701234567', verificationStatus: 'REJECTED' }),
    ];
    expect(collectContactCandidates(rows, 'PHONE')).toHaveLength(1);
  });

  it('tomma/saknade värden ger ingen kandidat', () => {
    const rows = [row({ id: 'n1', phone: null }), row({ id: 'n2', phone: '' })];
    expect(collectContactCandidates(rows, 'PHONE')).toHaveLength(0);
  });
});

describe('analyzeContactCandidates - status och primär kontakt (STEG 5/6/8)', () => {
  it('#5 en verifierad kontakt från den aktuella styrelseraden prioriteras som primär (bland flera samstämmiga verifierade förekomster)', () => {
    const candidates = collectContactCandidates(
      [
        row({ id: 'old', phone: '0701111111', verificationStatus: 'VERIFIED' }),
        row({
          id: 'current',
          phone: '0701111111',
          verificationStatus: 'VERIFIED',
        }),
      ],
      'PHONE',
    );
    const analysis = analyzeContactCandidates(candidates, 'current');
    expect(analysis.status).toBe('VERIFIED');
    expect(analysis.primary).toEqual({
      value: '0701111111',
      boardMemberId: 'current',
    });
  });

  it('#6 historisk (overifierad) kontakt kan användas som primär när ingen bättre finns', () => {
    const candidates = collectContactCandidates(
      [
        row({
          id: 'hist',
          phone: '0701111111',
          verificationStatus: 'UNVERIFIED',
        }),
      ],
      'PHONE',
    );
    const analysis = analyzeContactCandidates(candidates, null);
    expect(analysis.status).toBe('UNVERIFIED');
    expect(analysis.primary).toEqual({
      value: '0701111111',
      boardMemberId: 'hist',
    });
  });

  it('#7 två verkligt motstridiga VERIFIERADE kontakter -> CONFLICT, ingen primär', () => {
    const candidates = collectContactCandidates(
      [
        row({
          id: 'v1',
          phone: '070-123 45 67',
          verificationStatus: 'VERIFIED',
        }),
        row({
          id: 'v2',
          phone: '031-123 45 67',
          verificationStatus: 'VERIFIED',
        }),
      ],
      'PHONE',
    );
    const analysis = analyzeContactCandidates(candidates, null);
    expect(analysis.status).toBe('CONFLICT');
    expect(analysis.primary).toBeNull();
  });

  it('#8 en verifierad kontakt vinner ALLTID över en avvikande overifierad - ingen tyst overwrite av det verifierade värdet', () => {
    const candidates = collectContactCandidates(
      [
        row({
          id: 'verified',
          phone: '0701111111',
          verificationStatus: 'VERIFIED',
        }),
        row({
          id: 'unverified-different',
          phone: '0709999999',
          verificationStatus: 'UNVERIFIED',
        }),
      ],
      'PHONE',
    );
    const analysis = analyzeContactCandidates(candidates, null);
    expect(analysis.status).toBe('VERIFIED');
    expect(analysis.primary).toEqual({
      value: '0701111111',
      boardMemberId: 'verified',
    });
  });

  it('flera olika OVERIFIERADE värden ger UNVERIFIED (inte CONFLICT) men fortsatt ingen gissad primär', () => {
    const candidates = collectContactCandidates(
      [
        row({
          id: 'u1',
          phone: '0701111111',
          verificationStatus: 'UNVERIFIED',
        }),
        row({
          id: 'u2',
          phone: '0709999999',
          verificationStatus: 'UNVERIFIED',
        }),
      ],
      'PHONE',
    );
    const analysis = analyzeContactCandidates(candidates, null);
    expect(analysis.status).toBe('UNVERIFIED');
    expect(analysis.primary).toBeNull();
  });

  it('inga kandidater -> NO_CONTACT', () => {
    const analysis = analyzeContactCandidates([], null);
    expect(analysis.status).toBe('NO_CONTACT');
    expect(analysis.primary).toBeNull();
  });

  it('en kontakt med egen proveniens (contactMethod) vinner tiebreaken när ingen "aktuell rad" är satt', () => {
    const candidates = collectContactCandidates(
      [
        row({
          id: 'auto',
          phone: '0701111111',
          verificationStatus: 'VERIFIED',
          contactMethod: null,
        }),
        row({
          id: 'manual',
          phone: '0701111111',
          verificationStatus: 'VERIFIED',
          contactMethod: 'MANUAL_EXTERNAL_LOOKUP',
          contactSourceLabel: 'Manuell sökning (Hitta.se)',
          contactRegisteredAt: '2026-01-01',
        }),
      ],
      'PHONE',
    );
    const analysis = analyzeContactCandidates(candidates, null);
    expect(analysis.primary?.boardMemberId).toBe('manual');
  });
});

describe('buildPersonBoardViews - helheten (STEG 2-6/9/10)', () => {
  it('en person med tre historiska poster och en aktuell -> en PersonBoardView med korrekt aktuell rad och all historik kvar', () => {
    const rows = [
      row({
        id: 'y2024',
        name: 'Johnny Eskilsson',
        role: 'LEDAMOT',
        reportingYear: 2024,
        verificationStatus: 'VERIFIED',
        startDate: '2023-05-01',
        endDate: '2024-05-01',
      }),
      row({
        id: 'y2025',
        name: 'Johnny Eskilsson',
        role: 'LEDAMOT',
        reportingYear: 2025,
        verificationStatus: 'VERIFIED',
        startDate: '2024-05-01',
        endDate: '2025-05-01',
      }),
      row({
        id: 'y2026',
        name: 'Johnny Eskilsson',
        role: 'ORDFORANDE',
        reportingYear: 2026,
        verificationStatus: 'VERIFIED',
        startDate: '2025-05-01',
        endDate: null,
      }),
    ];
    const views = buildPersonBoardViews(rows);
    expect(views).toHaveLength(1);
    const [view] = views;
    expect(view.currentBoardMemberId).toBe('y2026');
    expect(view.currentRole).toBe('ORDFORANDE');
    expect(view.boardMemberIds.sort()).toEqual(
      ['y2024', 'y2025', 'y2026'].sort(),
    );
  });

  it('#9 manuell kontakt (egen proveniens) på en rad påverkar den personens härledda vy, utan att någon annan rads proveniens rörs', () => {
    const rows = [
      row({
        id: 'doc-row',
        name: 'Erik Eriksson',
        documentId: 'doc-1',
        reportingYear: 2025,
        verificationStatus: 'VERIFIED',
        phone: null,
      }),
      row({
        id: 'current-row',
        name: 'Erik Eriksson',
        verificationStatus: 'VERIFIED',
        startDate: '2026-01-01',
        endDate: null,
        phone: '0701234567',
        contactMethod: 'MANUAL_EXTERNAL_LOOKUP',
        contactSourceLabel: 'Manuell sökning (Hitta.se)',
        contactRegisteredAt: '2026-09-16',
      }),
    ];
    const [view] = buildPersonBoardViews(rows);
    expect(view.currentBoardMemberId).toBe('current-row');
    expect(view.primaryPhone).toEqual({
      value: '0701234567',
      boardMemberId: 'current-row',
    });
    expect(view.phoneCandidates).toHaveLength(1);
    expect(view.phoneCandidates[0].sourceLabel).toBe(
      'Manuell sökning (Hitta.se)',
    );
    // Dokumentraden är oförändrad - fortfarande kvar, fortfarande utan telefon.
    expect(view.boardMemberIds).toContain('doc-row');
  });

  it('#10 personens historiska styrelserader förblir oförändrade/åtkomliga (bara läsning, ingen mutation, inga rader tas bort)', () => {
    const original = [
      row({ id: 'h1', name: 'Helena Koorp', reportingYear: 2024 }),
      row({ id: 'h2', name: 'Helena Koorp', reportingYear: 2025 }),
    ];
    const snapshotBefore = JSON.stringify(original);
    const views = buildPersonBoardViews(original);
    expect(JSON.stringify(original)).toBe(snapshotBefore); // ingen mutation av indata
    expect(views[0].boardMemberIds).toHaveLength(2);
  });

  it('REJECTED-rader ingår aldrig i en persons vy (varken som aktuell eller som kandidat)', () => {
    const rows = [
      row({
        id: 'rejected',
        name: 'Fel Person',
        verificationStatus: 'REJECTED',
        phone: '0700000000',
      }),
    ];
    const views = buildPersonBoardViews(rows);
    expect(views).toHaveLength(0);
  });

  it('flera olika personer i samma BRF ger separata, oberoende vyer (ingen sammanblandning)', () => {
    const rows = [
      row({
        id: 'p1',
        name: 'Anna Andersson',
        phone: '0701111111',
        verificationStatus: 'VERIFIED',
      }),
      row({
        id: 'p2',
        name: 'Bertil Berg',
        phone: '0702222222',
        verificationStatus: 'VERIFIED',
      }),
    ];
    const views = buildPersonBoardViews(rows);
    expect(views).toHaveLength(2);
    const anna = views.find((v) => v.name === 'Anna Andersson')!;
    expect(anna.primaryPhone?.value).toBe('0701111111');
  });
});
