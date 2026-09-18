import {
  classifyDocumentSourceUrl,
  decidePreFetch,
  documentSourcePriority,
  LOW_VALUE_DIRECTORY_HOSTS,
} from './document-source-domain-policy';
import {
  attemptedFiscalYears,
  emptyYearTelemetry,
  planYearCoverage,
  shouldSkipTarget,
  targetKey,
} from './document-year-coverage';

/**
 * BRF-108 - domänfiltrering och årstäckning. Rena tester, ingen databas,
 * inget nätverk.
 *
 * Domänurvalet är förankrat i BRF-107:s faktiska observationer: ratsit.se
 * (15), allabolag.se (4), merinfo.se (4) och hitta.se (3) gav tillsammans
 * 26 observationer och noll verifierade dokument.
 */

const AR = 'ANNUAL_REPORT' as never;
const MR = 'MANAGEMENT_REPORT' as never;

describe('BRF-108: domänpolicy (krav A-F)', () => {
  describe('A: kända företagskataloger avvisas före hämtning', () => {
    it('de fyra domänerna som gav noll dokument i BRF-107 filtreras', () => {
      for (const host of [
        'https://www.ratsit.se/7696211437-Brf_Nagon',
        'https://www.allabolag.se/7696211437/brf-nagon',
        'https://www.merinfo.se/company/7696211437',
        'https://www.hitta.se/brf+nagon/gbg/foretag',
      ]) {
        const d = decidePreFetch(host);
        expect(d.fetch).toBe(false);
        expect(d.sourceClass).toBe('LOW_VALUE_DIRECTORY');
        expect(d.rejectionReason).toBe('LOW_VALUE_DIRECTORY');
      }
    });

    it('underdomäner till en katalog omfattas också', () => {
      expect(decidePreFetch('https://foretag.ratsit.se/nagot').fetch).toBe(
        false,
      );
    });
  });

  describe('B: en direkt PDF filtreras aldrig bort', () => {
    it('PDF på katalogdomän hämtas ändå', () => {
      // Avgörande: filtret gör pipelinen snålare, aldrig snävare. En katalog
      // som råkar länka en riktig PDF får inte kastas bort.
      const url = 'https://www.ratsit.se/dokument/arsredovisning-2024.pdf';
      expect(classifyDocumentSourceUrl(url)).toBe('DIRECT_DOCUMENT');
      expect(decidePreFetch(url).fetch).toBe(true);
    });

    it('PDF rankas före allt annat', () => {
      expect(documentSourcePriority('DIRECT_DOCUMENT')).toBeLessThan(
        documentSourcePriority('PREFERRED_DOCUMENT_SOURCE'),
      );
      expect(documentSourcePriority('LOW_VALUE_DIRECTORY')).toBeGreaterThan(
        documentSourcePriority('POTENTIAL_DOCUMENT_SOURCE'),
      );
    });
  });

  describe('C: mäklarresultat filtreras inte generellt', () => {
    it('mäklarannonser klassas som discovery-källa och hämtas', () => {
      // BRF-107: krafman.se gav 9 objektannonser, och ett av de tre
      // verifierade dokumenten kom via en mäklarresurs.
      for (const url of [
        'https://www.krafman.se/objekt/nagon-gata-1',
        'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/molndal/',
        'https://ebad.maklarobjekt.se/vitec/document/S13812/X.pdf',
      ]) {
        expect(decidePreFetch(url).fetch).toBe(true);
      }
      expect(classifyDocumentSourceUrl('https://www.krafman.se/objekt/x')).toBe(
        'BROKER_DISCOVERY_SOURCE',
      );
    });
  });

  describe('D: förvaltare och föreningsplattformar filtreras inte', () => {
    it('HSB, Riksbyggen, SBC, SvenskBRF och allabrf hämtas', () => {
      for (const url of [
        'https://www.hsb.se/gbg/brf/nagon/',
        'https://www.riksbyggen.se/bostadsratt/nagon/',
        'https://hemma.sbc.se/nagon/',
        'https://www.svenskbrf.se/foreningar/nagon',
        'https://www.allabrf.se/brf/nagon',
        'https://nagonbrf.bostadsratterna.se/',
      ]) {
        const d = decidePreFetch(url);
        expect(d.fetch).toBe(true);
        expect(d.sourceClass).toBe('PREFERRED_DOCUMENT_SOURCE');
      }
    });

    it('en förvaltarsida utan PDF klassas ändå inte som katalog', () => {
      expect(
        classifyDocumentSourceUrl('https://www.hsb.se/gbg/brf/x/'),
      ).not.toBe('LOW_VALUE_DIRECTORY');
    });
  });

  describe('E: okänd domän hanteras säkert', () => {
    it('okänd domän hämtas som förut', () => {
      const d = decidePreFetch('https://brfnagonting.se/dokument/');
      expect(d.fetch).toBe(true);
      expect(d.sourceClass).toBe('POTENTIAL_DOCUMENT_SOURCE');
    });

    it('en trasig URL blockeras inte - den hanteras av befintlig validering', () => {
      expect(decidePreFetch('inte-en-url').fetch).toBe(true);
    });
  });

  describe('F: listan är avgränsad och motiverad', () => {
    it('innehåller de fyra empiriskt mätta domänerna', () => {
      for (const h of ['ratsit.se', 'allabolag.se', 'merinfo.se', 'hitta.se']) {
        expect(LOW_VALUE_DIRECTORY_HOSTS).toContain(h);
      }
    });

    it('innehåller INTE mäklare, förvaltare eller BRF-kataloger', () => {
      for (const h of [
        'krafman.se',
        'bjurfors.se',
        'hsb.se',
        'riksbyggen.se',
        'allabrf.se',
        'svenskbrf.se',
        'bostadsratterna.se',
      ]) {
        expect(LOW_VALUE_DIRECTORY_HOSTS).not.toContain(h);
      }
    });
  });
});

describe('BRF-108: årstäckning (krav G-M)', () => {
  const fourYears = [
    { documentType: AR, fiscalYear: 2025 },
    { documentType: AR, fiscalYear: 2024 },
    { documentType: AR, fiscalYear: 2023 },
    { documentType: AR, fiscalYear: 2022 },
  ];

  describe('G: alla fyra åren får ett grundförsök', () => {
    it('med tillräcklig budget får 2025, 2024, 2023 och 2022 var sitt försök', () => {
      const plan = planYearCoverage({ targets: fourYears, totalBudget: 12 });
      const coverage = plan.budgets.filter((b) => b.coverageQueries > 0);

      expect(coverage.map((b) => b.target.fiscalYear)).toEqual([
        2025, 2024, 2023, 2022,
      ]);
      expect(plan.unreachedTargets).toEqual([]);
    });

    it('detta är precis vad BRF-107 saknade: 2023 och 2022 nåddes aldrig', () => {
      // Med den gamla logiken tog de första målen hela budgeten. Nu får
      // varje år sitt grundförsök innan något år får ett andra.
      const plan = planYearCoverage({ targets: fourYears, totalBudget: 4 });
      const years = plan.budgets.map((b) => b.target.fiscalYear);

      expect(years).toContain(2023);
      expect(years).toContain(2022);
      expect(plan.depthBudgetUsed).toBe(0);
    });
  });

  describe('H + I: djuppasset följer prioritet', () => {
    it('H: ett år som redan gett träff får ingen djupbudget', () => {
      const plan = planYearCoverage({ targets: fourYears, totalBudget: 8 });
      const satisfied = new Set([
        targetKey({ documentType: AR, fiscalYear: 2025 }),
      ]);

      // 2025 har redan gett träff - dess budget körs aldrig, oavsett hur
      // mycket djup planen tilldelat det.
      const executed = plan.budgets.filter(
        (b) => !shouldSkipTarget(b.target, satisfied),
      );
      expect(executed.some((b) => b.target.fiscalYear === 2025)).toBe(false);
      // ...och de övriga åren körs fortfarande.
      expect(executed.map((b) => b.target.fiscalYear)).toEqual([
        2024, 2023, 2022,
      ]);
    });

    it('I: ett år utan träff efter täckning får djupprioritet', () => {
      const plan = planYearCoverage({ targets: fourYears, totalBudget: 8 });
      const depth = plan.budgets.filter((b) => b.depthQueries > 0);

      expect(depth.length).toBeGreaterThan(0);
      // Prioritetsordningen består: 2025 först i djuppasset.
      expect(depth[0].target.fiscalYear).toBe(2025);
    });
  });

  describe('J: ett år som redan finns söks inte', () => {
    it('endast saknade år planeras', () => {
      // Pipelinen skickar in enbart aktiva mål - 2024 finns redan.
      const targets = fourYears.filter((t) => t.fiscalYear !== 2024);
      const plan = planYearCoverage({ targets, totalBudget: 8 });

      expect(plan.budgets.some((b) => b.target.fiscalYear === 2024)).toBe(
        false,
      );
    });
  });

  describe('K + L: budgetgränser', () => {
    it('K: budget som bara räcker till täckning ger inget djup', () => {
      const plan = planYearCoverage({ targets: fourYears, totalBudget: 4 });
      expect(plan.coverageBudgetUsed).toBe(4);
      expect(plan.depthBudgetUsed).toBe(0);
      expect(plan.budgets.every((b) => b.depthQueries === 0)).toBe(true);
    });

    it('L: otillräcklig budget redovisar vilka år som inte nåddes', () => {
      const plan = planYearCoverage({ targets: fourYears, totalBudget: 2 });

      expect(plan.budgets).toHaveLength(2);
      expect(plan.unreachedTargets.map((t) => t.fiscalYear)).toEqual([
        2023, 2022,
      ]);
    });

    it('noll budget ger inga försök alls', () => {
      const plan = planYearCoverage({ targets: fourYears, totalBudget: 0 });
      expect(plan.budgets).toEqual([]);
      expect(plan.unreachedTargets).toHaveLength(4);
    });
  });

  describe('M: sökårtal är inte dokumentets räkenskapsår', () => {
    it('telemetrin registrerar målets år, inte ett antaget dokumentår', () => {
      // En sökning på 2025 kan hitta en årsredovisning för 2024 publicerad
      // 2025. Planeraren gör ingen årsmappning - dokumentets faktiska
      // fiscal year fastställs som förut av innehållsvalideringen.
      const tel = emptyYearTelemetry({ documentType: AR, fiscalYear: 2025 });
      expect(tel.fiscalYear).toBe(2025);
      expect(tel).not.toHaveProperty('documentFiscalYear');
      expect(tel.verifiedDocuments).toBe(0);
    });
  });

  describe('Dokumenttyper hålls isär', () => {
    it('samma år för två dokumenttyper är två olika mål', () => {
      const targets = [
        { documentType: AR, fiscalYear: 2025 },
        { documentType: MR, fiscalYear: 2025 },
      ];
      const plan = planYearCoverage({ targets, totalBudget: 2 });

      expect(plan.budgets).toHaveLength(2);
      expect(targetKey(targets[0])).not.toBe(targetKey(targets[1]));
    });
  });
});

describe('BRF-108: telemetri och ärlig årsredovisning (Dalen-observationen)', () => {
  it('endast år med ett verkligt försök redovisas som kontrollerade', () => {
    // Dalen: aktivitetsloggen sa "Söker årsredovisning 2025, 2024, 2023,
    // 2022" medan bara tre anrop gjordes - två år fick aldrig ett försök.
    const telemetry = [
      {
        ...emptyYearTelemetry({ documentType: AR, fiscalYear: 2025 }),
        coverageAttempted: true,
        searchRequests: 2,
      },
      {
        ...emptyYearTelemetry({ documentType: AR, fiscalYear: 2024 }),
        coverageAttempted: true,
        searchRequests: 1,
      },
      emptyYearTelemetry({ documentType: AR, fiscalYear: 2023 }),
      emptyYearTelemetry({ documentType: AR, fiscalYear: 2022 }),
    ];

    expect(attemptedFiscalYears(telemetry)).toEqual([2025, 2024]);
    expect(attemptedFiscalYears(telemetry)).not.toContain(2023);
    expect(attemptedFiscalYears(telemetry)).not.toContain(2022);
  });

  it('inga försök alls ger en tom lista, aldrig de saknade åren', () => {
    const telemetry = [
      emptyYearTelemetry({ documentType: AR, fiscalYear: 2025 }),
      emptyYearTelemetry({ documentType: AR, fiscalYear: 2024 }),
    ];
    expect(attemptedFiscalYears(telemetry)).toEqual([]);
  });
});

/**
 * BRF-108 (pilotfynd) - en cache-besvarad fråga får inte stjäla ett års
 * täckningschans.
 *
 * 4-BRF-piloten mätte att 2022 aldrig fick ett försök trots att bara ETT av
 * de tre planerade anropen var verkligt: budgeten drogs även för de två
 * cache-träffarna, som varken kostade pengar eller externa anrop (BRF-060).
 *
 * Planeraren är avsiktligt ren och känner inte till cachen. Testet låser
 * därför fast de två egenskaper pipelinen bygger sitt adaptiva andra pass
 * på: att bortplanerade mål bevaras, och i vilken ordning de ska tas.
 */
describe('N. Cache-frigjord budget når de bortplanerade åren', () => {
  const targets = [2025, 2024, 2023, 2022].map((fiscalYear) => ({
    documentType: 'ANNUAL_REPORT' as const,
    fiscalYear,
  }));

  it('mål utanför budgeten bevaras i unreachedTargets, aldrig tappade', () => {
    const plan = planYearCoverage({ targets, totalBudget: 3 });

    expect(plan.budgets).toHaveLength(3);
    expect(plan.unreachedTargets.map((t) => t.fiscalYear)).toEqual([2022]);

    // Inget mål får försvinna: summan är alltid hela målmängden.
    expect(plan.budgets.length + plan.unreachedTargets.length).toBe(
      targets.length,
    );
  });

  it('de bortplanerade målen ligger kvar i prioritetsordning', () => {
    const plan = planYearCoverage({ targets, totalBudget: 1 });

    // Pipelinen kör dem i denna ordning när budget frigörs av cache-träffar,
    // så nyast år måste komma först även här.
    expect(plan.unreachedTargets.map((t) => t.fiscalYear)).toEqual([
      2024, 2023, 2022,
    ]);
  });

  it('täckningspasset ger alltid en fråga per mål - aldrig mer', () => {
    // Det är denna egenskap som gör att ett cache-svar frigör exakt en
    // fråga till nästa år, inte en godtycklig andel av budgeten.
    const plan = planYearCoverage({ targets, totalBudget: 3 });

    expect(plan.budgets.every((b) => b.coverageQueries === 1)).toBe(true);
    expect(plan.coverageBudgetUsed).toBe(3);
    expect(plan.depthBudgetUsed).toBe(0);
  });
});
