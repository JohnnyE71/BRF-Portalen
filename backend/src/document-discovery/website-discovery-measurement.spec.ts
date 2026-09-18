import type { DiscoveryCandidateInput } from './providers/discovery-provider.interface';
import type { PdfIdentityResult } from './providers/pdf-identity-inspector';
import {
  currentRequestAccounting,
  noteRedirectFollowed,
  noteRequestAttempted,
  noteRequestCompleted,
  runWithRequestAccounting,
} from './safe-fetch/request-accounting';
import {
  aggregateMeasurements,
  measureWebsiteDiscovery,
} from './website-discovery-measurement';
import { AnnualReportSourcePlan } from '../deep-check/annual-report-source-strategy';

/**
 * BRF-112 - mätlogik, anropsräkning och årssemantik. Bokstäverna/§ följer
 * sprintuppdragets testlista (§52-§61).
 */

const BRF = {
  id: 'brf-1',
  name: 'Bostadsrättsföreningen Exempel',
  organisationNumber: '7696000001',
  website: 'https://brfexempel.se',
  municipality: 'Göteborg',
};
const ACTIVE = [2025, 2024, 2023];

function ar(
  url: string,
  year: number | undefined,
  page = 'https://brfexempel.se/arsredovisningar/',
): DiscoveryCandidateInput {
  return {
    url,
    sourcePageUrl: page,
    sourceDomain: 'brfexempel.se',
    suggestedDocumentType: 'ANNUAL_REPORT',
    suggestedFiscalYear: year,
    discoveryMethod: 'BRF_WEBSITE',
    relevanceScore: 60,
    evidence: [
      { type: 'OFFICIAL_BRF_DOMAIN' },
      { type: 'EXACT_BRF_NAME_ON_PAGE' },
    ],
  };
}

/** Fejkad inspektör: "hämtar" (räknar 2 requests: robots + PDF) och bekräftar org.nr + år. */
function inspectorConfirming(
  yearByUrl: Record<string, number | null>,
  opts?: { blocked?: string[] },
) {
  return {
    inspect: jest.fn((url: string): Promise<PdfIdentityResult> => {
      if (opts?.blocked?.includes(url)) {
        // robots-blockerad: ingen PDF-hämtning görs (bara robots-anropet).
        noteRequestAttempted('brfexempel.se');
        noteRequestCompleted();
        return Promise.resolve({
          inspected: false,
          evidence: [],
          failureReason: 'FORBIDDEN_URL',
        });
      }
      noteRequestAttempted('brfexempel.se');
      noteRequestCompleted();
      noteRequestAttempted('brfexempel.se');
      noteRequestCompleted();
      const y = yearByUrl[url];
      if (y === undefined) {
        return Promise.resolve({
          inspected: false,
          evidence: [],
          failureReason: 'HTTP_ERROR',
        });
      }
      return Promise.resolve({
        inspected: true,
        evidence: [
          { type: 'ORGANISATION_NUMBER_IN_DOCUMENT' },
          { type: 'DOCUMENT_TYPE_MATCH' },
          ...(y !== null
            ? [{ type: 'DOCUMENT_YEAR_MATCH' as const, detail: String(y) }]
            : []),
        ],
      });
    }),
  };
}

/** Fejkad provider som "kostar" ett givet antal requests och returnerar kandidater. */
function providerReturning(
  cands: DiscoveryCandidateInput[],
  crawlRequests = 3,
) {
  return {
    discover: jest.fn(() => {
      for (let i = 0; i < crawlRequests; i += 1) {
        noteRequestAttempted('brfexempel.se');
        noteRequestCompleted();
      }
      return Promise.resolve(cands);
    }),
  };
}

describe('§61 Anropsräkning (AsyncLocalStorage)', () => {
  it('räknar bara inom scope och skiljer attempted/completed/redirects', async () => {
    expect(currentRequestAccounting()).toBeNull();
    noteRequestAttempted('x'); // utanför scope: ignoreras
    const { accounting } = await runWithRequestAccounting(async () => {
      noteRequestAttempted('a.se');
      noteRedirectFollowed();
      noteRequestAttempted('b.se');
      noteRequestCompleted();
      // ett timeout efter påbörjad förfrågan: attempted utan completed
      noteRequestAttempted('c.se');
      await Promise.resolve();
    });
    expect(accounting.attempted).toBe(3);
    expect(accounting.completed).toBe(1);
    expect(accounting.redirects).toBe(1);
    expect(accounting.byHost).toEqual({ 'a.se': 1, 'b.se': 1, 'c.se': 1 });
    expect(currentRequestAccounting()).toBeNull();
  });

  it('nästlade/parallella scopes stör inte varandra', async () => {
    const [a, b] = await Promise.all([
      runWithRequestAccounting(async () => {
        noteRequestAttempted('a');
        await new Promise((r) => setTimeout(r, 5));
        noteRequestAttempted('a');
      }),
      runWithRequestAccounting(async () => {
        noteRequestAttempted('b');
        await Promise.resolve();
      }),
    ]);
    expect(a.accounting.attempted).toBe(2);
    expect(b.accounting.attempted).toBe(1);
  });
});

describe('§52 Multi-year: en arkivsida ger tre årskandidater från en HTML-fetch', () => {
  it('tre år verifieras, en arkivsida räknas som multi-year, exakt räkning', async () => {
    const cands = [
      ar('https://brfexempel.se/ar2025.pdf', 2025),
      ar('https://brfexempel.se/ar2024.pdf', 2024),
      ar('https://brfexempel.se/ar2023.pdf', 2023),
    ];
    const m = await measureWebsiteDiscovery(
      BRF,
      {
        provider: providerReturning(cands, 3), // robots + root + arkivsida
        inspector: inspectorConfirming({
          'https://brfexempel.se/ar2025.pdf': 2025,
          'https://brfexempel.se/ar2024.pdf': 2024,
          'https://brfexempel.se/ar2023.pdf': 2023,
        }),
      },
      { activeYears: ACTIVE },
    );
    expect(m.verifiedActiveYears).toEqual([2025, 2024, 2023]);
    expect(m.archivePages).toEqual(['https://brfexempel.se/arsredovisningar/']);
    expect(m.multiYearArchivePages).toHaveLength(1);
    expect(m.crawlRequests.attempted).toBe(3);
    expect(m.inspectionRequests.attempted).toBe(6); // 3 inspektioner x (robots + PDF)
    expect(m.totalRequests.attempted).toBe(9);
    expect(m.inspections).toBe(3);
  });
});

describe('§53 Partiella år: 2025/2024 löses, 2023 fortsätter kedjan', () => {
  it('2023 blir NOT_FOUND och källkedjan lämnar bara det året vidare', async () => {
    const cands = [
      ar('https://brfexempel.se/ar2025.pdf', 2025),
      ar('https://brfexempel.se/ar2024.pdf', 2024),
    ];
    const m = await measureWebsiteDiscovery(
      BRF,
      {
        provider: providerReturning(cands),
        inspector: inspectorConfirming({
          'https://brfexempel.se/ar2025.pdf': 2025,
          'https://brfexempel.se/ar2024.pdf': 2024,
        }),
      },
      { activeYears: ACTIVE },
    );
    expect(m.years.map((y) => [y.fiscalYear, y.status])).toEqual([
      [2025, 'VERIFIED'],
      [2024, 'VERIFIED'],
      [2023, 'NOT_FOUND'],
    ]);

    // §60/§24: nedströms källor hoppar över de lösta åren.
    const plan = new AnnualReportSourcePlan(ACTIVE, []);
    for (const y of m.verifiedActiveYears)
      plan.acceptDocument({ fiscalYear: y, source: 'WEBSITE', verified: true });
    for (const s of ['BROKER', 'MANAGER', 'SVENSKBRF', 'BRAVE'] as const)
      plan.recordSkippedSatisfied(s);
    expect(plan.pendingYears()).toEqual([2023]);
    for (const y of [2025, 2024]) {
      const yp = plan.allYears().find((p) => p.fiscalYear === y)!;
      expect(
        yp.attempts
          .filter((a) => a.status === 'SKIPPED_SATISFIED')
          .map((a) => a.source),
      ).toEqual(['BROKER', 'MANAGER', 'SVENSKBRF', 'BRAVE']);
    }
  });
});

describe('§54 Fel dokument klassificeras aldrig som årsredovisning', () => {
  it('stadgar/budget/stämmoprotokoll 2025 ger inga AR-kandidater och inspekteras inte', async () => {
    const other = (
      url: string,
      type: DiscoveryCandidateInput['suggestedDocumentType'],
    ) => ({
      ...ar(url, 2025),
      suggestedDocumentType: type,
    });
    const cands = [
      other('https://brfexempel.se/stadgar-2025.pdf', 'BYLAWS'),
      other('https://brfexempel.se/budget-2025.pdf', undefined),
      other('https://brfexempel.se/stammoprotokoll-2025.pdf', undefined),
    ];
    const inspector = inspectorConfirming({});
    const m = await measureWebsiteDiscovery(
      BRF,
      { provider: providerReturning(cands), inspector },
      { activeYears: ACTIVE },
    );
    expect(m.annualReportCandidates).toBe(0);
    expect(inspector.inspect).not.toHaveBeenCalled();
    expect(m.verifiedReports).toBe(0);
    expect(m.inspectionRequests.attempted).toBe(0);
  });
});

describe('§55 Årssemantik: publicerad 2026, räkenskapsår 2025', () => {
  it('PDF-textens periodår vinner över filnamnets år', async () => {
    // Filnamnet säger 2026 (publiceringsår) - dokumentet säger 2025.
    const cands = [
      ar('https://brfexempel.se/uploads/2026/03/arsredovisning.pdf', 2026),
    ];
    const m = await measureWebsiteDiscovery(
      BRF,
      {
        provider: providerReturning(cands),
        inspector: inspectorConfirming({
          'https://brfexempel.se/uploads/2026/03/arsredovisning.pdf': 2025,
        }),
      },
      { activeYears: ACTIVE, maxInspections: 6 },
    );
    // 2026 ligger utanför fönstret -> kandidaten skulle hoppas över på
    // filnamnsåret. Okänt år hade inspekterats. Här saknas därför
    // verifiering - och det är RÄTT: filnamnsår är bara en discovery-signal.
    expect(m.verifiedReports).toBe(0);

    const unknownYear = [
      ar('https://brfexempel.se/uploads/2026/03/arsredovisning.pdf', undefined),
    ];
    const m2 = await measureWebsiteDiscovery(
      BRF,
      {
        provider: providerReturning(unknownYear),
        inspector: inspectorConfirming({
          'https://brfexempel.se/uploads/2026/03/arsredovisning.pdf': 2025,
        }),
      },
      { activeYears: ACTIVE },
    );
    expect(m2.verifiedActiveYears).toEqual([2025]);
    expect(m2.candidates[0].yearBasis).toBe('PDF_TEXT');
    expect(m2.candidates[0].resolvedFiscalYear).toBe(2025);
  });
});

describe('§56 Dubblett-URL: en fetch', () => {
  it('samma PDF från flera länkar inspekteras en gång', async () => {
    const cands = [
      ar('https://brfexempel.se/ar2025.pdf', 2025, 'https://brfexempel.se/'),
      ar(
        'https://brfexempel.se/ar2025.pdf/',
        2025,
        'https://brfexempel.se/arsredovisningar/',
      ),
      ar(
        'https://brfexempel.se/ar2025.pdf#top',
        2025,
        'https://brfexempel.se/nyheter/',
      ),
    ];
    const inspector = inspectorConfirming({
      'https://brfexempel.se/ar2025.pdf': 2025,
    });
    const m = await measureWebsiteDiscovery(
      BRF,
      { provider: providerReturning(cands), inspector },
      { activeYears: ACTIVE },
    );
    expect(m.duplicateUrlsSkipped).toBe(2);
    expect(inspector.inspect).toHaveBeenCalledTimes(1);
    expect(m.inspectionRequests.attempted).toBe(2);
  });
});

describe('§58 Robots: blockerad PDF blir aldrig VERIFIED', () => {
  it('räknar robots-anropet (1) men ingen PDF-hämtning, status BLOCKED', async () => {
    const cands = [ar('https://brfexempel.se/fil/pdf/ar2025.pdf', 2025)];
    const m = await measureWebsiteDiscovery(
      BRF,
      {
        provider: providerReturning(cands),
        inspector: inspectorConfirming(
          {},
          { blocked: ['https://brfexempel.se/fil/pdf/ar2025.pdf'] },
        ),
      },
      { activeYears: ACTIVE },
    );
    expect(m.robotsBlocked).toBe(1);
    expect(m.verifiedReports).toBe(0);
    expect(m.candidates[0].robotsBlocked).toBe(true);
    expect(m.inspectionRequests.attempted).toBe(1);
  });
});

describe('§23 Early-stop per år inom inspektionen', () => {
  it('när alla aktiva år är verifierade görs inga fler inspektioner', async () => {
    const cands = [
      ar('https://brfexempel.se/ar2025.pdf', 2025),
      ar('https://brfexempel.se/ar2024.pdf', 2024),
      ar('https://brfexempel.se/ar2023.pdf', 2023),
      ar('https://brfexempel.se/ar2025-kopia.pdf', 2025),
      ar('https://brfexempel.se/ar2022.pdf', 2022),
    ];
    const inspector = inspectorConfirming({
      'https://brfexempel.se/ar2025.pdf': 2025,
      'https://brfexempel.se/ar2024.pdf': 2024,
      'https://brfexempel.se/ar2023.pdf': 2023,
    });
    const m = await measureWebsiteDiscovery(
      BRF,
      { provider: providerReturning(cands), inspector },
      { activeYears: ACTIVE, maxInspections: 10 },
    );
    expect(m.inspections).toBe(3);
    expect(inspector.inspect).not.toHaveBeenCalledWith(
      'https://brfexempel.se/ar2022.pdf',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(inspector.inspect).not.toHaveBeenCalledWith(
      'https://brfexempel.se/ar2025-kopia.pdf',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('§31 Felisolering: ett trasigt dokument förstör inte de andra', () => {
  it('2025 404, 2024/2023 giltiga -> 2024/2023 behålls', async () => {
    const cands = [
      ar('https://brfexempel.se/ar2025.pdf', 2025),
      ar('https://brfexempel.se/ar2024.pdf', 2024),
      ar('https://brfexempel.se/ar2023.pdf', 2023),
    ];
    const m = await measureWebsiteDiscovery(
      BRF,
      {
        provider: providerReturning(cands),
        inspector: inspectorConfirming({
          'https://brfexempel.se/ar2024.pdf': 2024,
          'https://brfexempel.se/ar2023.pdf': 2023,
        }),
      },
      { activeYears: ACTIVE },
    );
    expect(m.verifiedActiveYears).toEqual([2024, 2023]);
    expect(m.inspectionFailures).toEqual({ HTTP_ERROR: 1 });
    expect(m.years.find((y) => y.fiscalYear === 2025)?.status).toBe(
      'CANDIDATE_ONLY',
    );
  });
});

describe('Aggregat (§39/§41)', () => {
  it('räknar per år, per BRF och kvoter', async () => {
    const a = await measureWebsiteDiscovery(
      BRF,
      {
        provider: providerReturning(
          [ar('https://brfexempel.se/a.pdf', 2025)],
          2,
        ),
        inspector: inspectorConfirming({ 'https://brfexempel.se/a.pdf': 2025 }),
      },
      { activeYears: ACTIVE },
    );
    const b = await measureWebsiteDiscovery(
      { ...BRF, id: 'brf-2' },
      {
        provider: providerReturning([], 2),
        inspector: inspectorConfirming({}),
      },
      { activeYears: ACTIVE },
    );
    const agg = aggregateMeasurements([a, b]);
    expect(agg.brfsAttempted).toBe(2);
    expect(agg.externalRequests).toBe(2 + 2 + 2);
    expect(agg.verifiedReports).toBe(1);
    expect(agg.verifiedPerYear).toEqual({ 2025: 1, 2024: 0, 2023: 0 });
    expect(agg.brfsWithAtLeastOneVerified).toBe(1);
    expect(agg.brfsWithAllActiveYears).toBe(0);
    expect(agg.verifiedReportsPerRequest).toBeCloseTo(1 / 6);
  });
});
