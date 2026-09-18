import {
  classifyAnnualReportSourceHost,
  explainAnnualReportObservation,
  rankAnnualReportCandidate,
} from './annual-report-source-classification';
import { IdentityConfidence } from '../../generated/prisma/client';

/**
 * BRF-024E3: tester för den nya källklassificerings-/prioriterings-/
 * förklaringsmodulen. DEL 21: de 5 liveobserverade domänerna från FAS C
 * (BRF-024E1) klassificeras alla korrekt - och FÅR ALDRIG klassificeras som
 * DIRECT_PDF/DOCUMENT_LANDING_PAGE (dvs. de kan aldrig "förklaras som" en
 * verifierad dokumentträff, oavsett verificationStatus som skickas in).
 */
describe('classifyAnnualReportSourceHost (BRF-024E3 DEL 6/9)', () => {
  it('booli.se och krafman.se -> PROPERTY_LISTING', () => {
    expect(classifyAnnualReportSourceHost('www.booli.se')).toBe(
      'PROPERTY_LISTING',
    );
    expect(classifyAnnualReportSourceHost('krafman.se')).toBe(
      'PROPERTY_LISTING',
    );
  });

  it('ratsit.se/bolagsfakta.se/eniro.se -> COMPANY_DIRECTORY', () => {
    expect(classifyAnnualReportSourceHost('www.ratsit.se')).toBe(
      'COMPANY_DIRECTORY',
    );
    expect(classifyAnnualReportSourceHost('www.bolagsfakta.se')).toBe(
      'COMPANY_DIRECTORY',
    );
    expect(classifyAnnualReportSourceHost('www.eniro.se')).toBe(
      'COMPANY_DIRECTORY',
    );
  });

  it('DEL 9: hsb.se/riksbyggen.se/sbc.se -> MANAGING_AGENT_DOMAIN (inte automatiskt korrekt, bara en egen kategori)', () => {
    expect(classifyAnnualReportSourceHost('www.hsb.se')).toBe(
      'MANAGING_AGENT_DOMAIN',
    );
    expect(classifyAnnualReportSourceHost('www.riksbyggen.se')).toBe(
      'MANAGING_AGENT_DOMAIN',
    );
    expect(classifyAnnualReportSourceHost('hemma.sbc.se')).toBe(
      'MANAGING_AGENT_DOMAIN',
    );
  });

  it('allabrf.se -> DOCUMENT_ARCHIVE (bevisat legitim dokumentkälla, BRF-024E2 DEL 11)', () => {
    expect(classifyAnnualReportSourceHost('www.allabrf.se')).toBe(
      'DOCUMENT_ARCHIVE',
    );
  });

  it('en okänd domän (t.ex. föreningens egen) -> UNKNOWN', () => {
    expect(classifyAnnualReportSourceHost('brf-exempel.se')).toBe('UNKNOWN');
  });
});

describe('rankAnnualReportCandidate (BRF-024E3 DEL 8)', () => {
  it('en direkt PDF-signal rankas alltid högst (tier 1), oavsett domän', () => {
    const catalogPdf = rankAnnualReportCandidate({
      normalizedUrl: 'https://www.bolagsfakta.se/dok/ar-2025.pdf',
    });
    const unknownHtml = rankAnnualReportCandidate({
      normalizedUrl: 'https://brf-exempel.se/sida',
    });
    expect(catalogPdf).toBeLessThan(unknownHtml);
  });

  it('okänd (potentiellt egen) domän rankas högre än förvaltardomän', () => {
    const unknown = rankAnnualReportCandidate({
      normalizedUrl: 'https://brf-exempel.se/ekonomi',
    });
    const managingAgent = rankAnnualReportCandidate({
      normalizedUrl: 'https://www.hsb.se/brf-exempel/',
    });
    expect(unknown).toBeLessThan(managingAgent);
  });

  it('förvaltardomän rankas högre än dokumentarkiv, som i sin tur rankas högre än katalog/annons', () => {
    const managingAgent = rankAnnualReportCandidate({
      normalizedUrl: 'https://www.riksbyggen.se/brf-exempel/',
    });
    const archive = rankAnnualReportCandidate({
      normalizedUrl: 'https://www.allabrf.se/brf-exempel/',
    });
    const listing = rankAnnualReportCandidate({
      normalizedUrl: 'https://www.booli.se/bostadsrattsforening/1',
    });
    expect(managingAgent).toBeLessThan(archive);
    expect(archive).toBeLessThan(listing);
  });

  it('en full prioritetsordning kan sorteras korrekt med Array.prototype.sort', () => {
    const items = [
      { normalizedUrl: 'https://www.booli.se/x' },
      { normalizedUrl: 'https://www.bolagsfakta.se/x' },
      { normalizedUrl: 'https://www.allabrf.se/x' },
      { normalizedUrl: 'https://www.hsb.se/x' },
      { normalizedUrl: 'https://brf-exempel.se/x' },
      { normalizedUrl: 'https://brf-exempel.se/arsredovisning-2025.pdf' },
    ];
    const sorted = [...items].sort(
      (a, b) => rankAnnualReportCandidate(a) - rankAnnualReportCandidate(b),
    );
    expect(sorted[0].normalizedUrl).toBe(
      'https://brf-exempel.se/arsredovisning-2025.pdf',
    );
    expect(sorted[sorted.length - 1].normalizedUrl).toMatch(
      /booli\.se|bolagsfakta\.se/,
    );
  });
});

describe('explainAnnualReportObservation (BRF-024E3 DEL 17/18/21)', () => {
  const directPdfLikeStatuses = ['DIRECT_PDF', 'DOCUMENT_LANDING_PAGE'];

  it.each([
    ['https://www.booli.se/bostadsrattsforening/79061', 'PROPERTY_LISTING'],
    [
      'https://krafman.se/bostadsrattsforeningen-brattaskarr/x/sammanfattning',
      'PROPERTY_LISTING',
    ],
    ['https://www.ratsit.se/x-Bostadsrattsforeningen', 'COMPANY_DIRECTORY'],
    [
      'https://www.bolagsfakta.se/x-Bostadsrattsforeningen',
      'COMPANY_DIRECTORY',
    ],
    ['https://www.eniro.se/x', 'COMPANY_DIRECTORY'],
  ])(
    'DEL 21 (regression mot de verkliga FAS C-fynden): %s med POSSIBLE_DOCUMENT_REFERENCE förklaras som %s, ALDRIG som en verifierad dokumentträff',
    (url, expectedClassification) => {
      const result = explainAnnualReportObservation({
        url,
        verificationStatus: 'POSSIBLE_DOCUMENT_REFERENCE',
        sourcePageUrl: null,
        identityConfidence: null,
      });
      expect(result.classification).toBe(expectedClassification);
      expect(directPdfLikeStatuses).not.toContain(result.classification);
    },
  );

  it('en direkt VERIFIED_DOCUMENT utan sourcePageUrl -> DIRECT_PDF', () => {
    const result = explainAnnualReportObservation({
      url: 'https://brf-exempel.se/ar-2025.pdf',
      verificationStatus: 'VERIFIED_DOCUMENT',
      sourcePageUrl: null,
      identityConfidence: IdentityConfidence.VERY_HIGH,
    });
    expect(result.classification).toBe('DIRECT_PDF');
    expect(result.explanation).toContain('VERY_HIGH');
  });

  it('en VERIFIED_DOCUMENT löst fram från en landningssida -> DOCUMENT_LANDING_PAGE', () => {
    const result = explainAnnualReportObservation({
      url: 'https://www.allabrf.se/documents/ar-2025.pdf',
      verificationStatus: 'VERIFIED_DOCUMENT',
      sourcePageUrl: 'https://www.allabrf.se/brf-exempel/ekonomi',
      identityConfidence: IdentityConfidence.HIGH,
    });
    expect(result.classification).toBe('DOCUMENT_LANDING_PAGE');
  });

  it('IDENTITY_CONFLICT förklaras tydligt, aldrig som ett verifierat dokument', () => {
    const result = explainAnnualReportObservation({
      url: 'https://example-wrong-brf.invalid/ar-2025.pdf',
      verificationStatus: 'IDENTITY_CONFLICT',
      sourcePageUrl: null,
      identityConfidence: IdentityConfidence.CONFLICT,
    });
    expect(result.classification).toBe('IDENTITY_CONFLICT');
  });

  it('en okänd domäns POSSIBLE_DOCUMENT_REFERENCE -> OTHER_HTML', () => {
    const result = explainAnnualReportObservation({
      url: 'https://brf-exempel.se/om-oss',
      verificationStatus: 'POSSIBLE_DOCUMENT_REFERENCE',
      sourcePageUrl: null,
      identityConfidence: null,
    });
    expect(result.classification).toBe('OTHER_HTML');
  });

  it('FETCH_BLOCKED/TECHNICAL_ERROR mappas rakt av, utan källklassificering', () => {
    expect(
      explainAnnualReportObservation({
        url: 'https://example.invalid/x',
        verificationStatus: 'FETCH_BLOCKED',
        sourcePageUrl: null,
        identityConfidence: null,
      }).classification,
    ).toBe('FETCH_BLOCKED');
    expect(
      explainAnnualReportObservation({
        url: 'https://example.invalid/x',
        verificationStatus: 'TECHNICAL_ERROR',
        sourcePageUrl: null,
        identityConfidence: null,
      }).classification,
    ).toBe('TECHNICAL_ERROR');
  });
});
