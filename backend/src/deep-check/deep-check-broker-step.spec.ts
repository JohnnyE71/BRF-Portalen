import { BrokerInventoryStatus } from '../../generated/prisma/client';
import type { AnalyzedListing } from '../broker-discovery/bjurfors-municipality-discovery.service';
import {
  classifyListingAgainstKnown,
  mapBrokerEvent,
  mayReportNoLongerObserved,
  summarizeBrokerStep,
  scopeBrokerResultToTarget,
} from './deep-check-broker-step';

describe('mapBrokerEvent', () => {
  it('DEL 40: ett återanvänt kommunindex redovisas som INFO, inte som ett anrop', () => {
    const mapped = mapBrokerEvent({
      type: 'MUNICIPALITY_INVENTORY_REUSED',
      message: 'Återanvänder kommunindex',
      metadata: {},
    });
    expect(mapped.status).toBe('INFO');
  });

  it('en färsk indexering redovisas som ett lyckat källresultat', () => {
    expect(
      mapBrokerEvent({
        type: 'MUNICIPALITY_INVENTORY_REFRESHED',
        message: '19 annonser',
        metadata: {},
      }),
    ).toEqual({ type: 'SOURCE_RESULT', status: 'SUCCESS' });
  });

  it('en identitetskonflikt är en varning, aldrig ett lyckat fynd', () => {
    expect(
      mapBrokerEvent({
        type: 'IDENTITY_CONFLICT',
        message: 'Adressen matchar inte',
        metadata: {},
      }),
    ).toEqual({ type: 'COMPARISON', status: 'WARNING' });
  });

  it('samtliga händelsetyper har en mappning - ingen faller igenom', () => {
    const types = [
      'DISCOVERY_STARTED',
      'MUNICIPALITY_INVENTORY_REUSED',
      'MUNICIPALITY_INVENTORY_REFRESHED',
      'LISTING_MATCH_CANDIDATE',
      'IDENTITY_VERIFIED',
      'IDENTITY_CONFLICT',
      'LISTING_FOUND',
      'DOCUMENT_FOUND',
      'FIELD_FOUND',
      'SOURCE_UNAVAILABLE',
      'BUDGET_EXHAUSTED',
    ] as const;
    for (const type of types) {
      expect(mapBrokerEvent({ type, message: '', metadata: {} })).toBeDefined();
    }
  });
});

describe('classifyListingAgainstKnown', () => {
  const known = [
    'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/',
  ];

  it('DEL 45: en redan känd annons är RECONFIRMED, inte ett nytt fynd', () => {
    expect(classifyListingAgainstKnown(known[0], known)).toBe(
      'SOURCE_RECONFIRMED',
    );
  });

  it('matchningen tål protokoll-, www- och slash-skillnader', () => {
    expect(
      classifyListingAgainstKnown(
        'http://bjurfors.se/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6',
        known,
      ),
    ).toBe('SOURCE_RECONFIRMED');
  });

  it('DEL 44: en okänd annons är NEW_BROKER_LISTING', () => {
    expect(
      classifyListingAgainstKnown(
        'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/helgas-vag-15/',
        known,
      ),
    ).toBe('NEW_BROKER_LISTING');
  });
});

describe('mayReportNoLongerObserved', () => {
  const base = {
    sameSource: true,
    sameMunicipalityScope: true,
    discoveryStatus: BrokerInventoryStatus.SUCCESS,
    fullPopulationObserved: true,
  };

  it('tillåts endast när observationen var fullständig och jämförbar', () => {
    expect(mayReportNoLongerObserved(base)).toBe(true);
  });

  it('DEL 46: en PARTIAL discovery får ALDRIG ge NO_LONGER_OBSERVED', () => {
    expect(
      mayReportNoLongerObserved({
        ...base,
        discoveryStatus: BrokerInventoryStatus.PARTIAL,
      }),
    ).toBe(false);
  });

  it('DEL 46: en FAILED discovery får aldrig heller', () => {
    expect(
      mayReportNoLongerObserved({
        ...base,
        discoveryStatus: BrokerInventoryStatus.FAILED,
      }),
    ).toBe(false);
  });

  it('en ofullständigt observerad population räcker inte, trots SUCCESS', () => {
    expect(
      mayReportNoLongerObserved({ ...base, fullPopulationObserved: false }),
    ).toBe(false);
  });

  it('en annan källa eller ett annat kommun-scope diskvalificerar', () => {
    expect(mayReportNoLongerObserved({ ...base, sameSource: false })).toBe(
      false,
    );
    expect(
      mayReportNoLongerObserved({ ...base, sameMunicipalityScope: false }),
    ).toBe(false);
  });
});

function listing(overrides: Partial<AnalyzedListing>): AnalyzedListing {
  return {
    url: 'https://www.bjurfors.se/sv/tillsalu/a/b/c/d/',
    status: 'ACTIVE',
    rawAvailability: null,
    streetAddress: null,
    postalCode: null,
    locality: null,
    listingDate: null,
    statedBrfName: null,
    municipalityScope: 'IN_MUNICIPALITY',
    matches: [],
    primaryMatch: null,
    sourceConsistency: 'SOURCE_CONSISTENT',
    telecomFields: [],
    suppliers: [],
    technology: 'UNKNOWN',
    feeStatus: 'UNKNOWN',
    rejectedNonTelecomAmounts: [],
    safeTelecom: false,
    documents: [],
    retrievedAt: new Date('2026-09-05T10:00:00Z'),
    ...overrides,
  };
}

describe('summarizeBrokerStep', () => {
  it('räknar bara telekomfält från annonser som klarat SAFE-grinden', () => {
    const summary = summarizeBrokerStep(
      [
        listing({
          url: 'https://www.bjurfors.se/a/',
          safeTelecom: true,
          telecomFields: [
            {
              field: 'broadbandSupplier',
              value: 'Bahnhof',
              evidenceText: 'via Bahnhof',
              sourceUrl: 'https://www.bjurfors.se/a/',
              retrievedAt: new Date(),
              observedAt: null,
            },
          ],
        }),
        // Samma sorts fält, men annonsen är INTE säker - får inte räknas.
        listing({
          url: 'https://www.bjurfors.se/b/',
          safeTelecom: false,
          telecomFields: [
            {
              field: 'broadbandSupplier',
              value: 'Telia',
              evidenceText: 'via Telia',
              sourceUrl: 'https://www.bjurfors.se/b/',
              retrievedAt: new Date(),
              observedAt: null,
            },
          ],
        }),
      ],
      [],
    );
    expect(summary.safeTelecomFields).toBe(1);
    expect(summary.listingsAnalyzed).toBe(2);
    expect(summary.newListings).toBe(2);
  });

  it('skiljer nya annonser från redan kända', () => {
    const summary = summarizeBrokerStep(
      [
        listing({ url: 'https://www.bjurfors.se/a/' }),
        listing({ url: 'https://www.bjurfors.se/b/' }),
      ],
      ['https://www.bjurfors.se/a/'],
    );
    expect(summary.newListings).toBe(1);
    expect(summary.reconfirmedListings).toBe(1);
  });

  it('räknar blockerade dokument separat från hittade', () => {
    const summary = summarizeBrokerStep(
      [
        listing({
          documents: [
            {
              url: 'https://www.bjurfors.se/contentassets/x/arsredovisning-ar-2025.pdf',
              label: 'arsredovisning-ar-2025.pdf',
              documentType: 'ANNUAL_REPORT',
              fiscalYear: 2025,
              ageOutcome: 'ELIGIBLE',
              access: 'DOCUMENT_FOUND_BUT_BLOCKED',
              reason: 'robots',
            },
          ],
        }),
      ],
      [],
    );
    expect(summary.documentsFound).toBe(1);
    expect(summary.documentsBlocked).toBe(1);
  });
});

describe('BRF-115A scopeBrokerResultToTarget - inventering ≠ fynd för mål-BRF', () => {
  const doc = (
    url: string,
    label: string,
    fiscalYear: number | null = null,
  ) => ({
    url,
    label,
    documentType: 'ANNUAL_REPORT' as const,
    fiscalYear,
    ageOutcome: null,
    access: 'DOCUMENT_FOUND_BUT_BLOCKED' as const,
    reason: 'robots',
  });
  const listing = (
    url: string,
    brfId: string | null,
    level: 'HIGH' | 'MEDIUM' | 'CONFLICT',
    docs: ReturnType<typeof doc>[],
  ) =>
    ({
      url,
      status: 'ACTIVE',
      rawAvailability: null,
      streetAddress: url.split('/').pop() ?? null,
      postalCode: null,
      locality: null,
      listingDate: null,
      statedBrfName: brfId ? `Brf ${brfId}` : null,
      municipalityScope: 'IN_MUNICIPALITY',
      matches: [],
      primaryMatch: brfId
        ? {
            brf: {
              id: brfId,
              name: `Brf ${brfId}`,
              organisationNumber: null,
              correspondenceStreet: null,
              correspondencePostalCode: null,
              correspondencePostalCity: null,
            },
            level,
            method: 'STATED_NAME_ONLY',
            reasons: [],
          }
        : null,
      sourceConsistency: 'SOURCE_PARTIAL',
      telecomFields: [],
      suppliers: [],
      technology: 'UNKNOWN',
      feeStatus: 'UNKNOWN',
      rejectedNonTelecomAmounts: [],
      safeTelecom: false,
      documents: docs,
      retrievedAt: new Date('2026-09-07T12:00:00Z'),
    }) as unknown as AnalyzedListing;

  const A = listing('https://b.se/a', 'brf-a', 'MEDIUM', [
    doc('https://b.se/a/1.pdf', 'AR 2025', 2025),
    doc('https://b.se/a/2.pdf', 'Stadgar'),
    doc('https://b.se/a/3.pdf', 'Energi'),
  ]);
  const B = listing(
    'https://b.se/b',
    'brf-b',
    'HIGH',
    [1, 2, 3, 4, 5].map((i) => doc(`https://b.se/b/${i}.pdf`, `B${i}`)),
  );
  const C = listing('https://b.se/c', 'brf-c', 'HIGH', [
    doc('https://b.se/c/1.pdf', 'C1'),
    doc('https://b.se/c/2.pdf', 'C2'),
  ]);
  const U = listing('https://b.se/u', null, 'HIGH', [
    doc('https://b.se/u/1.pdf', 'U1'),
  ]);

  it('annons A→BRF A (3 dok), B→BRF B (5), C→BRF C (2): target BRF A ger 1 matchad annons och exakt 3 dokument; inventeringen räknar alla', () => {
    const r = scopeBrokerResultToTarget([A, B, C, U], 'brf-a');
    expect(r.targetMatches.map((l) => l.url)).toEqual(['https://b.se/a']);
    expect(r.documents.map((d) => d.label)).toEqual([
      'AR 2025',
      'Stadgar',
      'Energi',
    ]);
    expect(
      r.documents.every(
        (d) =>
          d.brfId === 'brf-a' &&
          d.sourcePageUrl === 'https://b.se/a' &&
          d.blocked,
      ),
    ).toBe(true);
    expect(r.targetSummary).toMatchObject({
      matchedListings: 1,
      documents: 3,
      blockedDocuments: 3,
      newListings: 1,
      reconfirmedListings: 0,
    });
    expect(r.inventorySummary).toEqual({
      analyzed: 4,
      unmatchedListings: 3,
      unmatchedDocuments: 8,
    });
  });

  it('ingen target-match -> 0 dokumentfynd, inventeringen kvar som statistik', () => {
    const r = scopeBrokerResultToTarget([B, C, U], 'brf-a');
    expect(r.targetMatches).toEqual([]);
    expect(r.documents).toEqual([]);
    expect(r.targetSummary.documents).toBe(0);
    expect(r.inventorySummary.analyzed).toBe(3);
    expect(scopeBrokerResultToTarget([A, B], null).documents).toEqual([]);
  });

  it('flera annonser för samma target-BRF visas alla; samma dokument-URL från två annonser dedupliceras; CONFLICT räknas aldrig', () => {
    const A2 = listing('https://b.se/a2', 'brf-a', 'HIGH', [
      doc('https://b.se/a/1.pdf', 'AR 2025 (samma fil)', 2025),
      doc('https://b.se/a2/9.pdf', 'Extra'),
    ]);
    const X = listing('https://b.se/x', 'brf-a', 'CONFLICT', [
      doc('https://b.se/x/1.pdf', 'X1'),
    ]);
    const r = scopeBrokerResultToTarget([A, A2, X, B], 'brf-a', [
      'https://b.se/a',
    ]);
    expect(r.targetMatches.map((l) => l.url)).toEqual([
      'https://b.se/a',
      'https://b.se/a2',
    ]);
    expect(r.documents.map((d) => d.label)).toEqual([
      'AR 2025',
      'Stadgar',
      'Energi',
      'Extra',
    ]);
    expect(r.targetSummary).toMatchObject({
      matchedListings: 2,
      documents: 4,
      newListings: 1,
      reconfirmedListings: 1,
    });
  });
});
