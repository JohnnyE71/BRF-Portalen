import {
  ANNUAL_REPORT_SOURCE_ORDER,
  AnnualReportSourcePlan,
  EXTERNAL_SOURCE_ORDER,
  findRequestAccountingViolations,
  ZERO_REQUEST_STATUSES,
} from './annual-report-source-strategy';
import {
  ACTIVE_REPORT_YEAR_COUNT,
  deriveDefaultReportYearAnchor,
  getActiveReportYears,
  isActiveSearchYear,
  resolveCurrentReportYear,
} from '../documents/active-report-years';

/**
 * BRF-109 - källstrategin och det aktiva treårsfönstret.
 *
 * Testerna speglar sprintens acceptanskrav ett mot ett: källordning,
 * early-stop per år, fel år får inte lösa rätt år, redan lagrade dokument
 * kostar noll, och en källa som inte är byggd kostar noll men syns.
 */

const ACTIVE_2026 = [2025, 2024, 2023];

describe('A. Aktivt rapportårsfönster', () => {
  it('är tre år och hårdkodar aldrig ett kalenderår', () => {
    expect(ACTIVE_REPORT_YEAR_COUNT).toBe(3);
    expect(getActiveReportYears(2025)).toEqual([2025, 2024, 2023]);
    expect(getActiveReportYears(2030)).toEqual([2030, 2029, 2028]);
  });

  it('använder konfigurerad primaryYear som ankare', () => {
    const r = resolveCurrentReportYear({
      configuredPrimaryYear: 2025,
      calendarYear: 2026,
    });

    expect(r.currentReportYear).toBe(2025);
    expect(r.source).toBe('CONFIGURED');
    expect(getActiveReportYears(r.currentReportYear)).toEqual(ACTIVE_2026);
  });

  it('faller tillbaka på senast AVSLUTADE år, aldrig det pågående', () => {
    // Kärnan i sprintkrav 1: kalenderåret får inte innebära att innevarande
    // års årsredovisning förväntas finnas.
    expect(deriveDefaultReportYearAnchor(2026)).toBe(2025);

    const r = resolveCurrentReportYear({
      configuredPrimaryYear: null,
      calendarYear: 2026,
    });
    expect(r.currentReportYear).toBe(2025);
    expect(r.source).toBe('DERIVED_FALLBACK');
  });

  it('avvisar ett ankare som ligger i framtiden', () => {
    const r = resolveCurrentReportYear({
      configuredPrimaryYear: 2030,
      calendarYear: 2026,
    });
    expect(r.source).toBe('DERIVED_FALLBACK');
    expect(r.currentReportYear).toBe(2025);
  });

  it('2022 är inte längre ett aktivt sökår för 2026', () => {
    expect(
      isActiveSearchYear({ fiscalYear: 2023, currentReportYear: 2025 }),
    ).toBe(true);
    expect(
      isActiveSearchYear({ fiscalYear: 2022, currentReportYear: 2025 }),
    ).toBe(false);
  });

  it('fönstret rullar utan kodändring när ankaret flyttas', () => {
    expect(getActiveReportYears(2026)).toEqual([2026, 2025, 2024]);
    expect(
      isActiveSearchYear({ fiscalYear: 2023, currentReportYear: 2026 }),
    ).toBe(false);
  });
});

describe('B. Källordningen är EN sanning', () => {
  it('följer den beslutade prioriteringen', () => {
    expect(ANNUAL_REPORT_SOURCE_ORDER).toEqual([
      'EXISTING',
      'BOLAGSVERKET',
      'WEBSITE',
      'BROKER',
      'MANAGER',
      'SVENSKBRF',
      'BRAVE',
    ]);
  });

  it('Brave ligger sist - fallback, aldrig förstahandsval', () => {
    expect(ANNUAL_REPORT_SOURCE_ORDER.at(-1)).toBe('BRAVE');
    expect(EXTERNAL_SOURCE_ORDER[0]).toBe('BOLAGSVERKET');
    expect(EXTERNAL_SOURCE_ORDER).not.toContain('EXISTING');
  });
});

describe('C. Redan lagrat dokument kostar noll (krav 30)', () => {
  it('markerar året ALREADY_PRESENT utan externa anrop', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, [2024]);

    const y2024 = plan.allYears().find((y) => y.fiscalYear === 2024);
    expect(y2024?.state).toBe('ALREADY_PRESENT');
    expect(y2024?.satisfiedBy).toBe('EXISTING');
    expect(plan.isSatisfied(2024)).toBe(true);
    expect(plan.totalRequests()).toBe(0);

    // De andra åren är fortfarande att göra.
    expect(plan.pendingYears()).toEqual([2025, 2023]);
  });
});

describe('D. Early-stop per år (krav 27)', () => {
  it('ett fynd hos Bolagsverket stoppar ENBART det året', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);

    plan.acceptDocument({
      fiscalYear: 2025,
      source: 'BOLAGSVERKET',
      verified: true,
    });

    expect(plan.isSatisfied(2025)).toBe(true);
    // 2024 och 2023 fortsätter normalt.
    expect(plan.pendingYears()).toEqual([2024, 2023]);
  });

  it('senare källor markerar det lösta året som överhoppat, utan anrop', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);
    plan.acceptDocument({
      fiscalYear: 2025,
      source: 'BOLAGSVERKET',
      verified: true,
    });

    for (const source of [
      'WEBSITE',
      'BROKER',
      'MANAGER',
      'SVENSKBRF',
      'BRAVE',
    ] as const) {
      plan.recordSkippedSatisfied(source);
    }

    const y2025 = plan.allYears().find((y) => y.fiscalYear === 2025);
    const skipped = y2025?.attempts.filter(
      (a) => a.status === 'SKIPPED_SATISFIED',
    );
    expect(skipped?.map((a) => a.source)).toEqual([
      'WEBSITE',
      'BROKER',
      'MANAGER',
      'SVENSKBRF',
      'BRAVE',
    ]);
    expect(skipped?.every((a) => a.requests === 0)).toBe(true);
  });
});

describe('E. Fel år kan inte lösa rätt år (krav 29)', () => {
  it('en sökning efter 2025 som ger 2024 löser 2024 - inte 2025', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);

    plan.acceptDocument({
      fiscalYear: 2024,
      source: 'BRAVE',
      verified: true,
    });

    expect(plan.isSatisfied(2024)).toBe(true);
    expect(plan.isSatisfied(2025)).toBe(false);
    expect(plan.pendingYears()).toContain(2025);
  });
});

describe('F. Multi-year i en operation (krav 28)', () => {
  it('en källa som ger flera år löser samtliga', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);

    for (const fiscalYear of [2025, 2024]) {
      plan.acceptDocument({
        fiscalYear,
        source: 'BOLAGSVERKET',
        verified: true,
      });
    }

    expect(plan.isSatisfied(2025)).toBe(true);
    expect(plan.isSatisfied(2024)).toBe(true);
    expect(plan.pendingYears()).toEqual([2023]);
  });
});

describe('G. Historiska dokument (krav 31)', () => {
  it('2022 tas emot men blir aldrig ett aktivt sökmål', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);

    const outcome = plan.acceptDocument({
      fiscalYear: 2022,
      source: 'SVENSKBRF',
      verified: true,
    });

    expect(outcome).toBe('HISTORICAL');
    expect(plan.historicalDocuments()).toEqual([
      { fiscalYear: 2022, source: 'SVENSKBRF', verified: true },
    ]);
    // Fönstret utökas ALDRIG av ett historiskt fynd.
    expect(plan.allYears().map((y) => y.fiscalYear)).toEqual(ACTIVE_2026);
    expect(plan.pendingYears()).toEqual(ACTIVE_2026);
  });
});

describe('H. NOT_IMPLEMENTED kostar noll och stoppar inte kedjan (krav 34)', () => {
  it('förvaltarkällan syns per år, utan anrop, och kedjan fortsätter', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);

    plan.recordSourceUnavailable('MANAGER', 'NOT_IMPLEMENTED', 'stub');

    for (const year of plan.allYears()) {
      const attempt = year.attempts.find((a) => a.source === 'MANAGER');
      expect(attempt?.status).toBe('NOT_IMPLEMENTED');
      expect(attempt?.requests).toBe(0);
    }
    expect(plan.totalRequests()).toBe(0);
    // Ingen SUCCESS, och året är fortfarande olöst.
    expect(plan.pendingYears()).toEqual(ACTIVE_2026);
  });

  it('en otillgänglig källa räknas inte som ett verkligt försök', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);
    plan.recordSourceUnavailable('BOLAGSVERKET', 'NOT_CONFIGURED');

    // Samma UI-ärlighetsregel som BRF-108: bara år med ett RIKTIGT försök
    // får redovisas som kontrollerade.
    expect(plan.attemptedYears()).toEqual([]);
  });
});

describe('I. Request accounting (krav 25)', () => {
  it('noll-anrops-statusar får aldrig bokföra ett anrop', () => {
    expect(ZERO_REQUEST_STATUSES).toContain('NOT_IMPLEMENTED');
    expect(ZERO_REQUEST_STATUSES).toContain('SKIPPED_SATISFIED');
    expect(ZERO_REQUEST_STATUSES).toContain('ALREADY_PRESENT');
    expect(ZERO_REQUEST_STATUSES).toContain('REUSED');
  });

  it('upptäcker om en gratis-status ändå kostade ett anrop', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);
    plan.recordAttempt({
      source: 'MANAGER',
      fiscalYear: 2025,
      status: 'NOT_IMPLEMENTED',
      requests: 1,
    });

    const violations = findRequestAccountingViolations(plan);
    expect(violations).toHaveLength(1);
    expect(violations[0].attempt.source).toBe('MANAGER');
  });

  it('en korrekt kedja har inga överträdelser', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, [2024]);
    plan.recordSourceUnavailable('BOLAGSVERKET', 'NOT_CONFIGURED');
    plan.recordAttempt({
      source: 'WEBSITE',
      fiscalYear: 2025,
      status: 'NOT_FOUND',
      requests: 1,
    });
    plan.recordSkippedSatisfied('WEBSITE');

    expect(findRequestAccountingViolations(plan)).toEqual([]);
    expect(plan.totalRequests()).toBe(1);
  });
});

describe('J. Ett verkligt kedjeförlopp', () => {
  it('2025 löses av webbplatsen, 2024 fanns redan, 2023 faller till Brave', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, [2024]);

    plan.recordSourceUnavailable('BOLAGSVERKET', 'NOT_CONFIGURED');
    plan.recordSkippedSatisfied('BOLAGSVERKET');

    plan.acceptDocument({
      fiscalYear: 2025,
      source: 'WEBSITE',
      verified: true,
    });
    plan.recordAttempt({
      source: 'WEBSITE',
      fiscalYear: 2023,
      status: 'NOT_FOUND',
      requests: 1,
    });

    plan.recordSourceUnavailable('MANAGER', 'NOT_IMPLEMENTED');
    plan.recordAttempt({
      source: 'SVENSKBRF',
      fiscalYear: 2023,
      status: 'NOT_FOUND',
      requests: 1,
    });

    expect(plan.pendingYears()).toEqual([2023]);

    plan.acceptDocument({ fiscalYear: 2023, source: 'BRAVE', verified: true });

    expect(plan.hasPendingWork()).toBe(false);
    expect(plan.allYears().map((y) => [y.fiscalYear, y.satisfiedBy])).toEqual([
      [2025, 'WEBSITE'],
      [2024, 'EXISTING'],
      [2023, 'BRAVE'],
    ]);
    // Bara de två år som verkligen frågades ut kostade något.
    expect(plan.totalRequests()).toBe(2);
    expect(findRequestAccountingViolations(plan)).toEqual([]);
  });
});

describe('K. En källa som fallerar stoppar aldrig kedjan', () => {
  it('ERROR registreras per år och de senare källorna får fortsätta', () => {
    // Pilotfyndet: en webbplatscrawl som aldrig återvände blockerade hela
    // kontrollen. Orkestreringen har nu en egen tidsgräns per källa, och
    // utfallet ska då bli ett ärligt ERROR - aldrig ett tyst NOT_FOUND och
    // aldrig ett avbrott för de källor som står på tur.
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);

    for (const fiscalYear of plan.pendingYears()) {
      plan.recordAttempt({
        source: 'WEBSITE',
        fiscalYear,
        status: 'ERROR',
        requests: 1,
        note: 'Steget ANNUAL_REPORTS överskred tidsgränsen.',
      });
    }

    // Året är fortfarande olöst - ett fel är inte ett svar.
    expect(plan.pendingYears()).toEqual(ACTIVE_2026);
    // Och nästa källa i kedjan kan fortfarande lösa det.
    plan.acceptDocument({
      fiscalYear: 2025,
      source: 'SVENSKBRF',
      verified: true,
    });
    expect(plan.isSatisfied(2025)).toBe(true);

    // Ett ERROR bokför ett anrop - det skickades faktiskt.
    expect(findRequestAccountingViolations(plan)).toEqual([]);
    expect(plan.totalRequests()).toBe(3);
  });
});

describe('L. En operation kostar ETT anrop, inte ett per år', () => {
  it('en scoped källa som täcker tre år bokför en enda kostnad', () => {
    // Pilotfyndet: kostnaden bokfördes per år, vilket multiplicerade ett
    // enda anrop till tre. Operationen är EN - den täcker bara flera år.
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);
    const pending = plan.pendingYears();

    pending.forEach((fiscalYear, index) => {
      plan.recordAttempt({
        source: 'SVENSKBRF',
        fiscalYear,
        status: 'NOT_FOUND',
        requests: index === 0 ? 1 : 0,
      });
    });

    expect(plan.totalRequests()).toBe(1);
    // Men samtliga år ska ändå synas som prövade av källan.
    for (const year of plan.allYears()) {
      expect(year.attempts.some((a) => a.source === 'SVENSKBRF')).toBe(true);
    }
  });
});

describe('M. Brave redovisas i kedjan (pilotfynd)', () => {
  it('ett år som budgeten aldrig räckte till är BUDGET_EXHAUSTED, inte NOT_FOUND', () => {
    const plan = new AnnualReportSourcePlan(ACTIVE_2026, []);

    plan.recordAttempt({
      source: 'BRAVE',
      fiscalYear: 2025,
      status: 'NOT_FOUND',
      requests: 2,
    });
    plan.recordAttempt({
      source: 'BRAVE',
      fiscalYear: 2023,
      status: 'BUDGET_EXHAUSTED',
      requests: 0,
    });

    const y2023 = plan.allYears().find((y) => y.fiscalYear === 2023);
    const attempt = y2023?.attempts.find((a) => a.source === 'BRAVE');
    expect(attempt?.status).toBe('BUDGET_EXHAUSTED');
    expect(attempt?.requests).toBe(0);

    // Bara det år som verkligen söktes räknas som kontrollerat.
    expect(plan.attemptedYears()).toEqual([2025]);
    expect(findRequestAccountingViolations(plan)).toEqual([]);
  });

  describe('BRF-115. En robots-blockerad mäklarreferens är FUNNEN, inte saknad', () => {
    it('acceptDocument(blocked) ger status BLOCKED med blocked=1/candidates=1 - aldrig NOT_FOUND', () => {
      const plan = new AnnualReportSourcePlan([2025, 2024, 2023], []);
      plan.acceptDocument({
        fiscalYear: 2025,
        source: 'BROKER',
        verified: false,
        blocked: true,
      });
      plan.acceptDocument({
        fiscalYear: 2024,
        source: 'BROKER',
        verified: false,
      });
      const y2025 = plan.allYears().find((y) => y.fiscalYear === 2025)!;
      const y2024 = plan.allYears().find((y) => y.fiscalYear === 2024)!;
      expect(y2025.attempts.find((a) => a.source === 'BROKER')).toMatchObject({
        status: 'BLOCKED',
        blocked: 1,
        candidates: 1,
        verified: 0,
      });
      expect(y2024.attempts.find((a) => a.source === 'BROKER')).toMatchObject({
        status: 'NOT_FOUND',
        candidates: 1,
      });
      // Ingen av dem är löst: en blockerad referens tillfredsställer inte året.
      expect(plan.pendingYears()).toEqual(expect.arrayContaining([2025, 2024]));
    });
  });
});
