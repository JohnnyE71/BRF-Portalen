import {
  boardYearsFromPrimary,
  selectBoardSourceDocument,
  type BoardSourceDocumentInput,
} from './board-year-policy';
import { boardFingerprint, compareBoardObservations } from './board-comparison';

/** BRF-114 §32 - årspolicy är dynamisk: primaryYear först, primaryYear-1 endast som fallback, äldre aldrig. */

function doc(
  over: Partial<BoardSourceDocumentInput> & {
    id: string;
    fiscalYear: number | null;
  },
): BoardSourceDocumentInput {
  return {
    fileHash: `hash-${over.id}`,
    hasText: true,
    boardObservationCount: 3,
    boardFingerprint: 'a|LEDAMOT;b|ORDFORANDE',
    appliedMemberCount: 0,
    uploadedAt: new Date('2026-01-01'),
    ...over,
  };
}

describe('BRF-114 årspolicy', () => {
  it('boardPrimaryYear = primaryYear, boardFallbackYear = primaryYear - 1 (dynamiskt)', () => {
    expect(boardYearsFromPrimary(2025)).toEqual({
      primaryYear: 2025,
      fallbackYear: 2024,
    });
    expect(boardYearsFromPrimary(2027)).toEqual({
      primaryYear: 2027,
      fallbackYear: 2026,
    });
  });

  it('Test A: 2025 och 2024 har båda styrelse -> 2025 väljs', () => {
    const s = selectBoardSourceDocument(
      [
        doc({ id: 'd25', fiscalYear: 2025 }),
        doc({ id: 'd24', fiscalYear: 2024 }),
      ],
      2025,
    );
    expect(s.state).toBe('SELECTED_PRIMARY');
    expect(s.selected?.id).toBe('d25');
    expect(s.selectedYear).toBe(2025);
  });

  it('Test B: 2025 finns men saknar användbar styrelsesektion -> 2024 väljs som fallback', () => {
    const s = selectBoardSourceDocument(
      [
        doc({
          id: 'd25',
          fiscalYear: 2025,
          boardObservationCount: 0,
          boardFingerprint: null,
        }),
        doc({ id: 'd24', fiscalYear: 2024 }),
      ],
      2025,
    );
    expect(s.state).toBe('SELECTED_FALLBACK');
    expect(s.selected?.id).toBe('d24');
    expect(s.selectedYear).toBe(2024);
  });

  it('Test C: endast 2023 -> ingen "aktuellast" från dokumentfallback; 2023 är historisk evidens', () => {
    const s = selectBoardSourceDocument(
      [doc({ id: 'd23', fiscalYear: 2023 })],
      2025,
    );
    expect(s.state).toBe('NO_DOCUMENT');
    expect(s.selected).toBeNull();
    expect(s.historicalOnlyDocumentIds).toEqual(['d23']);
  });

  it('policyn följer primaryYear: med primaryYear 2026 blir 2025 fallback och 2024 historik', () => {
    const s = selectBoardSourceDocument(
      [
        doc({ id: 'd25', fiscalYear: 2025 }),
        doc({ id: 'd24', fiscalYear: 2024 }),
      ],
      2026,
    );
    expect(s.state).toBe('SELECTED_FALLBACK');
    expect(s.selectedYear).toBe(2025);
    expect(s.historicalOnlyDocumentIds).toEqual(['d24']);
  });

  it('två 2025-dokument med SAMMA hash räknas som ett; med olika styrelser -> CONFLICT', () => {
    const same = selectBoardSourceDocument(
      [
        doc({ id: 'a', fiscalYear: 2025, fileHash: 'h' }),
        doc({ id: 'b', fiscalYear: 2025, fileHash: 'h' }),
      ],
      2025,
    );
    expect(same.state).toBe('SELECTED_PRIMARY');
    const conflict = selectBoardSourceDocument(
      [
        doc({ id: 'a', fiscalYear: 2025, boardFingerprint: 'x|ORDFORANDE' }),
        doc({ id: 'b', fiscalYear: 2025, boardFingerprint: 'y|ORDFORANDE' }),
      ],
      2025,
    );
    expect(conflict.state).toBe('CONFLICT');
    expect(conflict.conflictingDocumentIds.sort()).toEqual(['a', 'b']);
    expect(conflict.selected).toBeNull();
  });

  it('primärår utan text -> NEEDS_TEXT_EXTRACTION; med text men utan observationer och utan fallback -> NEEDS_EXTRACTION', () => {
    const noText = selectBoardSourceDocument(
      [
        doc({
          id: 'd25',
          fiscalYear: 2025,
          hasText: false,
          boardObservationCount: 0,
          boardFingerprint: null,
        }),
      ],
      2025,
    );
    expect(noText.state).toBe('NEEDS_TEXT_EXTRACTION');
    expect(noText.selected?.id).toBe('d25');
    const noObs = selectBoardSourceDocument(
      [
        doc({
          id: 'd25',
          fiscalYear: 2025,
          boardObservationCount: 0,
          boardFingerprint: null,
        }),
      ],
      2025,
    );
    expect(noObs.state).toBe('NEEDS_EXTRACTION');
  });

  it('ett redan applicerat dokument vinner över ett med fler observationer för samma år', () => {
    const s = selectBoardSourceDocument(
      [
        doc({
          id: 'applied',
          fiscalYear: 2025,
          fileHash: 'h1',
          appliedMemberCount: 5,
          boardObservationCount: 5,
          boardFingerprint: 'f',
        }),
        doc({
          id: 'other',
          fiscalYear: 2025,
          fileHash: 'h2',
          boardObservationCount: 7,
          boardFingerprint: 'f',
        }),
      ],
      2025,
    );
    expect(s.selected?.id).toBe('applied');
  });
});

describe('BRF-114 jämförelse med befintlig styrelse', () => {
  const observed = [
    { key: 'f1', name: 'Anna Andersson', role: 'ORDFORANDE' as const },
    { key: 'f2', name: 'Bertil Bengtsson', role: 'LEDAMOT' as const },
    { key: 'f3', name: 'Cecilia Carlsson', role: 'SUPPLEANT' as const },
    { key: 'f4', name: 'Doris Dahl', role: 'KASSOR' as const },
  ];
  const existing = [
    {
      id: 'e1',
      name: 'Anna Andersson',
      role: 'ORDFORANDE' as const,
      source: 'CURRENT' as const,
      reportingYear: null,
    },
    {
      id: 'e2',
      name: 'bertil bengtsson',
      role: 'SUPPLEANT' as const,
      source: 'CURRENT' as const,
      reportingYear: null,
    },
    {
      id: 'e3',
      name: 'Gamle Gubbe',
      role: 'LEDAMOT' as const,
      source: 'CURRENT' as const,
      reportingYear: null,
    },
    {
      id: 'e4',
      name: 'Kalle Kassör',
      role: 'KASSOR' as const,
      source: 'CURRENT' as const,
      reportingYear: null,
    },
  ];
  it('klassificerar NEW/SAME/CHANGED_ROLE/ROLE_CONFLICT och NO_LONGER_OBSERVED utan att radera', () => {
    const r = compareBoardObservations(observed, existing);
    const st = Object.fromEntries(r.rows.map((x) => [x.key, x.status]));
    expect(st.f1).toBe('SAME_PERSON_SAME_ROLE');
    expect(st.f2).toBe('SAME_PERSON_CHANGED_ROLE');
    expect(st.f3).toBe('NEW_PERSON');
    expect(st.f4).toBe('ROLE_CONFLICT');
    expect(r.noLongerObserved.map((n) => n.name).sort()).toEqual([
      'Gamle Gubbe',
      'Kalle Kassör',
    ]);
    expect(r.summary).toEqual({
      newPersons: 1,
      unchanged: 1,
      changedRole: 1,
      conflicts: 1,
      noLongerObserved: 2,
    });
  });
  it('samma namn med två specifika roller i källan -> NAME_CONFLICT; fingeravtryck är ordningsoberoende', () => {
    const r = compareBoardObservations(
      [
        { key: 'a', name: 'Anna Andersson', role: 'ORDFORANDE' },
        { key: 'b', name: 'Anna Andersson', role: 'KASSOR' },
      ],
      [],
    );
    expect(r.rows.every((x) => x.status === 'NAME_CONFLICT')).toBe(true);
    expect(
      boardFingerprint([
        { name: 'B', role: 'LEDAMOT' },
        { name: 'A', role: 'ORDFORANDE' },
      ]),
    ).toBe(
      boardFingerprint([
        { name: 'a', role: 'ORDFORANDE' },
        { name: 'b ', role: 'LEDAMOT' },
      ]),
    );
  });

  it('E (BRF-114 hardening): en suppleant som blivit ledamot i nyare rapport -> SAME_PERSON_CHANGED_ROLE, aldrig NY + NO_LONGER_OBSERVED', () => {
    const r = compareBoardObservations(
      [{ key: 'k1', name: 'Nils Nilsson', role: 'LEDAMOT' }],
      [
        {
          id: 'e1',
          name: 'Nils Nilsson',
          role: 'SUPPLEANT',
          source: 'DOCUMENT',
          reportingYear: 2024,
        },
      ],
    );
    expect(r.rows[0].status).toBe('SAME_PERSON_CHANGED_ROLE');
    expect(r.noLongerObserved).toEqual([]);
    expect(r.summary.changedRole).toBe(1);
  });
});
