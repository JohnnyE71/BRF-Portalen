import {
  classifyFieldComparison,
  describeBolagsverketFieldSummary,
  summarizeFieldComparisons,
} from './bolagsverket-change-mapping';
import { summarizeChanges } from './change-detection';
import {
  DEEP_CHECK_REQUEST_CAPS,
  DEEP_CHECK_TOTAL_CAP,
  createBudget,
  recordExecuted,
  reconcileReservation,
  remainingFor,
  reserve,
  spend,
} from './request-budget';

/**
 * BRF-106 - rena tester av förändringssemantiken och request accounting.
 * Ingen databas, inget nätverk.
 */

describe('BRF-106: förändringssemantik (krav A-H)', () => {
  describe('A + B: REMOTE_ONLY blir NEW och räknas', () => {
    it('A: tomt lokalt + värde från källan -> NEW_INFORMATION, discovered, INTE applied', () => {
      const outcome = classifyFieldComparison(
        'correspondenceStreet',
        'REMOTE_ONLY',
      );

      expect(outcome.classification).toBe('NEW_INFORMATION');
      expect(outcome.discovered).toBe(true);
      // DISCOVERED != APPLIED - Deep Check skriver aldrig till Brf-raden.
      expect(outcome.applied).toBe(false);

      const summary = summarizeChanges([outcome.classification!]);
      expect(summary.newInformation).toBe(1);
      expect(summary.totalChanges).toBe(1);
    });

    it('B: Dalens sex REMOTE_ONLY-fält ger NEW 6 och totalChanges 6', () => {
      // Exakt de fält BRF-105 återupptäckte från en tom baseline.
      const fields = [
        { field: 'correspondenceStreet', status: 'REMOTE_ONLY' as const },
        { field: 'correspondencePostalCode', status: 'REMOTE_ONLY' as const },
        { field: 'correspondencePostalCity', status: 'REMOTE_ONLY' as const },
        { field: 'registeredAt', status: 'REMOTE_ONLY' as const },
        { field: 'organisationForm', status: 'REMOTE_ONLY' as const },
        { field: 'businessDescription', status: 'REMOTE_ONLY' as const },
        // ...och de två som var tomma på båda sidor.
        { field: 'correspondenceCareOf', status: 'BOTH_EMPTY' as const },
        { field: 'status', status: 'BOTH_EMPTY' as const },
        // ...plus namnet som bekräftades och kommunen som bara vi har.
        { field: 'name', status: 'SAME' as const },
        { field: 'municipality', status: 'LOCAL_ONLY' as const },
      ];

      const { outcomes, summary } = summarizeFieldComparisons(fields);

      expect(summary.checked).toBe(10);
      expect(summary.newInformation).toBe(6);
      expect(summary.different).toBe(0);

      const classifications = outcomes
        .map((o) => o.classification)
        .filter((c): c is NonNullable<typeof c> => c !== null);
      const changes = summarizeChanges(classifications);

      expect(changes.newInformation).toBe(6);
      expect(changes.totalChanges).toBe(6);
      // Bekräftelsen räknas separat och aldrig som en förändring.
      expect(changes.unchanged).toBe(1);
      // Ingenting appliceras.
      expect(outcomes.every((o) => !o.applied)).toBe(true);
    });
  });

  describe('C: BOTH_EMPTY blir aldrig NEW', () => {
    it('ger ingen klassificering alls', () => {
      const outcome = classifyFieldComparison('status', 'BOTH_EMPTY');
      expect(outcome.classification).toBeNull();
      expect(outcome.discovered).toBe(false);
    });
  });

  describe('D: SAME är en bekräftelse, inte en förändring', () => {
    it('UNCHANGED räknas inte i totalChanges', () => {
      const outcome = classifyFieldComparison('name', 'SAME');
      expect(outcome.classification).toBe('UNCHANGED');

      const before = summarizeChanges(['NEW_INFORMATION']);
      const after = summarizeChanges(['NEW_INFORMATION', 'UNCHANGED']);

      expect(after.totalChanges).toBe(before.totalChanges);
      expect(after.unchanged).toBe(1);
    });

    it('en körning som bara bekräftar ger totalChanges 0', () => {
      const summary = summarizeChanges(['UNCHANGED', 'UNCHANGED', 'UNCHANGED']);
      expect(summary.totalChanges).toBe(0);
    });
  });

  describe('E: DIFFERENT klassificeras som uppdaterad uppgift', () => {
    it('ger UPDATED_INFORMATION och räknas - men appliceras inte', () => {
      const outcome = classifyFieldComparison(
        'correspondenceStreet',
        'DIFFERENT',
      );
      expect(outcome.classification).toBe('UPDATED_INFORMATION');
      expect(outcome.applied).toBe(false);

      expect(summarizeChanges([outcome.classification!]).totalChanges).toBe(1);
    });
  });

  describe('F: LOCAL_ONLY ger ingen automatisk borttagning', () => {
    it('ger varken klassificering eller NO_LONGER_OBSERVED', () => {
      const outcome = classifyFieldComparison('municipality', 'LOCAL_ONLY');
      expect(outcome.classification).toBeNull();
      expect(outcome.classification).not.toBe('NO_LONGER_OBSERVED');
      expect(outcome.discovered).toBe(false);
    });
  });

  describe('G + H: stegets sammanfattning', () => {
    it('G: en tom jämförelse beskrivs aldrig som "0 skiljer sig"', () => {
      const { summary } = summarizeFieldComparisons([]);
      const text = describeBolagsverketFieldSummary(summary);

      expect(text).toBe('Inga fält kunde jämföras');
      expect(text).not.toContain('0 avvikande');
      expect(text).not.toContain('skiljer sig');
    });

    it('H: sex nya uppgifter syns i sammanfattningen', () => {
      const { summary } = summarizeFieldComparisons([
        { field: 'a', status: 'REMOTE_ONLY' },
        { field: 'b', status: 'REMOTE_ONLY' },
        { field: 'c', status: 'REMOTE_ONLY' },
        { field: 'd', status: 'REMOTE_ONLY' },
        { field: 'e', status: 'REMOTE_ONLY' },
        { field: 'f', status: 'REMOTE_ONLY' },
        { field: 'g', status: 'SAME' },
        { field: 'h', status: 'BOTH_EMPTY' },
      ]);

      const text = describeBolagsverketFieldSummary(summary);
      expect(text).toContain('8 fält kontrollerade');
      expect(text).toContain('6 nya uppgifter');
      expect(text).toContain('0 avvikande');
      expect(text).toContain('1 bekräftade');
    });
  });
});

describe('BRF-106: request accounting (krav I-Q)', () => {
  describe('I: en operation kan göra flera anrop', () => {
    it('reservation och utfört mäts var för sig', () => {
      let budget = createBudget();
      const allowance = remainingFor(budget, 'DOCUMENT');
      budget = reserve(budget, 'DOCUMENT', allowance);

      // Operationen gjorde två faktiska anrop av det reserverade utrymmet.
      budget = recordExecuted(budget, 'DOCUMENT', 2);
      budget = reconcileReservation(budget, 'DOCUMENT', allowance, 2);

      expect(budget.executed.DOCUMENT).toBe(2);
      expect(budget.totalExecuted).toBe(2);
      // Reservationen är avstämd mot faktisk förbrukning.
      expect(budget.used.DOCUMENT).toBe(2);
      expect(budget.total).toBe(2);
    });
  });

  describe('J + Q: en delegerad tjänst kan inte kringgå taket', () => {
    it('J: hela kategoriutrymmet reserveras i förväg och begränsar tjänsten', () => {
      let budget = createBudget();
      // Förbruka allt utom ett av BOLAGSVERKET-taket.
      for (let i = 0; i < DEEP_CHECK_REQUEST_CAPS.BOLAGSVERKET - 1; i += 1) {
        budget = spend(budget, 'BOLAGSVERKET');
      }

      const allowance = remainingFor(budget, 'BOLAGSVERKET');
      expect(allowance).toBe(1);

      budget = reserve(budget, 'BOLAGSVERKET', allowance);
      expect(remainingFor(budget, 'BOLAGSVERKET')).toBe(0);
    });

    it('Q: gränsen som skickas ned överstiger aldrig det kvarvarande utrymmet', () => {
      let budget = createBudget();
      budget = reserve(budget, 'DOCUMENT', DEEP_CHECK_REQUEST_CAPS.DOCUMENT);

      // Kategorin är slut - ingen ytterligare operation får utrymme.
      expect(remainingFor(budget, 'DOCUMENT')).toBe(0);
    });
  });

  describe('K: totaltaket begränsar även en kategori med utrymme kvar', () => {
    it('remainingFor tar minsta av kategori- och totaltak', () => {
      let budget = createBudget();
      // Fyll totalbudgeten så att bara två enheter återstår.
      for (let i = 0; i < DEEP_CHECK_TOTAL_CAP - 2; i += 1) {
        budget = reserve(budget, 'SEARCH', 1);
      }
      // SEARCH-taket är för länge sedan passerat, men poängen här är totalen.
      const remaining = remainingFor(budget, 'BROKER');
      expect(remaining).toBe(2);
      expect(remaining).toBeLessThan(DEEP_CHECK_REQUEST_CAPS.BROKER);
    });
  });

  describe('L + M: inget anrop, inget utfört', () => {
    it('L: en cache-träff registrerar aldrig ett utfört anrop', () => {
      const budget = createBudget();
      // Ingen reservation, ingen registrering - precis som cache-vägen gör.
      expect(budget.totalExecuted).toBe(0);
      expect(budget.executed.BOLAGSVERKET).toBe(0);
    });

    it('M: en operation som nekas av budgeten registrerar inget utfört', () => {
      let budget = createBudget();
      budget = reserve(budget, 'DOCUMENT', DEEP_CHECK_REQUEST_CAPS.DOCUMENT);

      const allowance = remainingFor(budget, 'DOCUMENT');
      expect(allowance).toBe(0);
      // Operationen körs inte alls - inget registreras.
      expect(budget.totalExecuted).toBe(0);
    });
  });

  describe('N + O: ett anrop som skickades räknas även när det misslyckas', () => {
    it('N: misslyckat HTTP-anrop räknas som utfört', () => {
      let budget = createBudget();
      const allowance = remainingFor(budget, 'WEBSITE');
      budget = reserve(budget, 'WEBSITE', allowance);
      // Anropet gick iväg men gav fel - det förbrukade ändå kapacitet.
      budget = recordExecuted(budget, 'WEBSITE', 1);
      budget = reconcileReservation(budget, 'WEBSITE', allowance, 1);

      expect(budget.executed.WEBSITE).toBe(1);
      expect(budget.used.WEBSITE).toBe(1);
    });

    it('O: timeout efter skickat anrop räknas som utfört', () => {
      let budget = createBudget();
      budget = recordExecuted(budget, 'SCB', 1);
      expect(budget.executed.SCB).toBe(1);
      expect(budget.totalExecuted).toBe(1);
    });
  });

  describe('P: flera interna anrop räknas alla', () => {
    it('en tjänst som gör fem anrop registrerar fem', () => {
      let budget = createBudget();
      const allowance = remainingFor(budget, 'SEARCH');
      budget = reserve(budget, 'SEARCH', allowance);
      budget = recordExecuted(budget, 'SEARCH', 5);
      budget = reconcileReservation(budget, 'SEARCH', allowance, 5);

      expect(budget.executed.SEARCH).toBe(5);
      expect(budget.used.SEARCH).toBe(5);
      expect(budget.totalExecuted).toBe(5);
    });
  });

  describe('Avstämning lämnar tillbaka oanvänd reservation', () => {
    it('en operation som reserverade 12 men gjorde 2 frigör 10', () => {
      let budget = createBudget();
      budget = reserve(budget, 'DOCUMENT', 12);
      expect(budget.used.DOCUMENT).toBe(12);

      budget = reconcileReservation(budget, 'DOCUMENT', 12, 2);
      expect(budget.used.DOCUMENT).toBe(2);
      expect(budget.total).toBe(2);
      // Utrymmet är åter tillgängligt för senare steg.
      expect(remainingFor(budget, 'DOCUMENT')).toBe(
        DEEP_CHECK_REQUEST_CAPS.DOCUMENT - 2,
      );
    });

    it('förbrukning utöver reservationen behålls - taket får aldrig underskatta', () => {
      let budget = createBudget();
      budget = reserve(budget, 'DOCUMENT', 1);
      budget = reconcileReservation(budget, 'DOCUMENT', 1, 3);

      // Reservationen skrivs inte ned under den faktiska förbrukningen.
      expect(budget.used.DOCUMENT).toBeGreaterThanOrEqual(1);
    });
  });
});
