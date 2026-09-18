import {
  analyzeRoleConflicts,
  classifyRolesForYear,
  pickDominantCategory,
  YearRoleFinding,
} from './board-person-identity-role-analysis';

describe('BRF-145 (Board Person Identity Review): board-person-identity-role-analysis', () => {
  describe('classifyRolesForYear()', () => {
    it('en enda distinkt roll (upprepad) -> POSSIBLE_DUPLICATE_EXTRACTION', () => {
      expect(classifyRolesForYear(['LEDAMOT', 'LEDAMOT', 'LEDAMOT'])).toBe(
        'POSSIBLE_DUPLICATE_EXTRACTION',
      );
    });

    it.each([
      ['ORDFORANDE', 'LEDAMOT'],
      ['VICE_ORDFORANDE', 'LEDAMOT'],
      ['KASSOR', 'LEDAMOT'],
      ['SEKRETERARE', 'LEDAMOT'],
    ] as const)(
      '%s + %s är en känd kompatibel kombination -> COMPATIBLE_ROLE_COMBINATION',
      (a, b) => {
        expect(classifyRolesForYear([a, b])).toBe(
          'COMPATIBLE_ROLE_COMBINATION',
        );
      },
    );

    it('SUPPLEANT + ORDFORANDE saknar en naturlig gemensam förklaring -> TRUE_ROLE_CONFLICT', () => {
      expect(classifyRolesForYear(['SUPPLEANT', 'ORDFORANDE'])).toBe(
        'TRUE_ROLE_CONFLICT',
      );
    });

    it('två officer-roller utan LEDAMOT (KASSOR + SEKRETERARE) -> TRUE_ROLE_CONFLICT', () => {
      expect(classifyRolesForYear(['KASSOR', 'SEKRETERARE'])).toBe(
        'TRUE_ROLE_CONFLICT',
      );
    });

    it('REVISOR deltar ALDRIG i kompatibilitet, även tillsammans med LEDAMOT', () => {
      expect(classifyRolesForYear(['REVISOR', 'LEDAMOT'])).toBe(
        'TRUE_ROLE_CONFLICT',
      );
    });

    it('VALBEREDNING deltar ALDRIG i kompatibilitet', () => {
      expect(classifyRolesForYear(['VALBEREDNING', 'ORDFORANDE'])).toBe(
        'TRUE_ROLE_CONFLICT',
      );
    });

    it('tre eller fler distinkta roller samma år -> TRUE_ROLE_CONFLICT (aldrig kompatibel)', () => {
      expect(
        classifyRolesForYear(['ORDFORANDE', 'LEDAMOT', 'SEKRETERARE']),
      ).toBe('TRUE_ROLE_CONFLICT');
    });

    it('tom lista -> INSUFFICIENT_EVIDENCE', () => {
      expect(classifyRolesForYear([])).toBe('INSUFFICIENT_EVIDENCE');
    });
  });

  describe('pickDominantCategory()', () => {
    it('TRUE_ROLE_CONFLICT vinner alltid över mindre anmärkningsvärda fynd', () => {
      const findings: YearRoleFinding[] = [
        {
          year: 2019,
          roles: ['LEDAMOT'],
          category: 'POSSIBLE_DUPLICATE_EXTRACTION',
        },
        {
          year: 2020,
          roles: ['SUPPLEANT', 'ORDFORANDE'],
          category: 'TRUE_ROLE_CONFLICT',
        },
        {
          year: 2021,
          roles: ['ORDFORANDE', 'LEDAMOT'],
          category: 'COMPATIBLE_ROLE_COMBINATION',
        },
      ];
      expect(pickDominantCategory(findings)).toBe('TRUE_ROLE_CONFLICT');
    });

    it('utan TRUE_ROLE_CONFLICT väljs COMPATIBLE_ROLE_COMBINATION framför POSSIBLE_DUPLICATE_EXTRACTION', () => {
      const findings: YearRoleFinding[] = [
        {
          year: 2019,
          roles: ['LEDAMOT'],
          category: 'POSSIBLE_DUPLICATE_EXTRACTION',
        },
        {
          year: 2020,
          roles: ['ORDFORANDE', 'LEDAMOT'],
          category: 'COMPATIBLE_ROLE_COMBINATION',
        },
      ];
      expect(pickDominantCategory(findings)).toBe(
        'COMPATIBLE_ROLE_COMBINATION',
      );
    });

    it('tom lista -> INSUFFICIENT_EVIDENCE', () => {
      expect(pickDominantCategory([])).toBe('INSUFFICIENT_EVIDENCE');
    });
  });

  describe('analyzeRoleConflicts()', () => {
    it('bygger en läsbar, sammansatt svensk förklaring per berört år, sorterat på år', () => {
      const result = analyzeRoleConflicts(
        new Map([
          [2020, ['SUPPLEANT', 'ORDFORANDE']],
          [2019, ['LEDAMOT', 'LEDAMOT']],
        ]),
      );
      expect(result.category).toBe('TRUE_ROLE_CONFLICT');
      expect(result.yearFindings.map((f) => f.year)).toEqual([2019, 2020]);
      expect(result.reason).toMatch(/2019/);
      expect(result.reason).toMatch(/2020/);
      expect(result.reason).toMatch(/naturlig gemensam förklaring/);
    });

    it('COMPATIBLE_ROLE_COMBINATION-texten nämner den formella ledamotskopplingen', () => {
      const result = analyzeRoleConflicts(
        new Map([[2025, ['ORDFORANDE', 'LEDAMOT']]]),
      );
      expect(result.category).toBe('COMPATIBLE_ROLE_COMBINATION');
      expect(result.reason).toMatch(/formellt även är ledamot/);
    });

    it('tom karta -> INSUFFICIENT_EVIDENCE med en generell text', () => {
      const result = analyzeRoleConflicts(new Map());
      expect(result.category).toBe('INSUFFICIENT_EVIDENCE');
      expect(result.yearFindings).toHaveLength(0);
      expect(result.reason.length).toBeGreaterThan(0);
    });
  });
});
