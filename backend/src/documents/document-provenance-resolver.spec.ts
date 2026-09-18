import {
  resolveDocumentProvenance,
  CanonicalSourceInput,
  LegacyCandidateInput,
} from './document-provenance-resolver';

const uploadedAt = new Date('2026-01-10T12:00:00Z');

function canonical(
  overrides: Partial<CanonicalSourceInput> = {},
): CanonicalSourceInput {
  return {
    type: 'WEBSITE',
    url: 'https://example.se/files/arsredovisning-2025.pdf',
    discoveryPageUrl: 'https://example.se/arsredovisningar',
    capturedAt: new Date('2026-01-10T12:00:00Z'),
    ...overrides,
  };
}

function legacyCandidate(
  overrides: Partial<LegacyCandidateInput> = {},
): LegacyCandidateInput {
  return {
    url: 'https://example.se/files/arsredovisning-2025.pdf',
    sourcePageUrl: 'https://example.se/arsredovisningar',
    discoveryMethod: 'SVENSKBRF',
    discoveredAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('resolveDocumentProvenance (BRF-091 DEL 17/18)', () => {
  it('DEL 26 #1/#3: canonical källa - direkt URL returneras, skild från discoveryPageUrl', () => {
    const result = resolveDocumentProvenance(canonical(), [], uploadedAt);
    expect(result.origin).toBe('CANONICAL');
    expect(result.directDocumentUrl).toBe(
      'https://example.se/files/arsredovisning-2025.pdf',
    );
    expect(result.discoveryPageUrl).toBe('https://example.se/arsredovisningar');
    expect(result.directDocumentUrl).not.toBe(result.discoveryPageUrl);
  });

  it('DEL 26 #2: canonical discoveryPageUrl null hanteras korrekt (ingen känd sida)', () => {
    const result = resolveDocumentProvenance(
      canonical({ discoveryPageUrl: null }),
      [],
      uploadedAt,
    );
    expect(result.discoveryPageUrl).toBeNull();
    expect(result.directDocumentUrl).not.toBeNull();
  });

  it('DEL 26 #16: canonical PRIORITERAS framför legacy även när båda finns', () => {
    const result = resolveDocumentProvenance(
      canonical({ url: 'https://canonical.example/direct.pdf' }),
      [legacyCandidate({ url: 'https://legacy.example/other.pdf' })],
      uploadedAt,
    );
    expect(result.origin).toBe('CANONICAL');
    expect(result.directDocumentUrl).toBe(
      'https://canonical.example/direct.pdf',
    );
  });

  it('DEL 26 #15: legacy fallback används när canonical saknas OCH kandidaterna är eniga', () => {
    const result = resolveDocumentProvenance(
      null,
      [legacyCandidate()],
      uploadedAt,
    );
    expect(result.origin).toBe('LEGACY_FALLBACK');
    expect(result.directDocumentUrl).toBe(
      'https://example.se/files/arsredovisning-2025.pdf',
    );
    expect(result.discoveryPageUrl).toBe('https://example.se/arsredovisningar');
  });

  it('DEL 26 #8: motstridiga legacy-kandidat-URL:er -> UNKNOWN, ALDRIG en gissning', () => {
    const result = resolveDocumentProvenance(
      null,
      [
        legacyCandidate({ url: 'https://a.example/one.pdf' }),
        legacyCandidate({ url: 'https://b.example/two.pdf' }),
      ],
      uploadedAt,
    );
    expect(result.origin).toBe('UNKNOWN');
    expect(result.directDocumentUrl).toBeNull();
  });

  it('DEL 26 #9: eniga direkt-URL:er men motstridiga sidUL:er -> direkt URL ändå resolvbar, discoveryPageUrl null', () => {
    const result = resolveDocumentProvenance(
      null,
      [
        legacyCandidate({ sourcePageUrl: 'https://a.example/list' }),
        legacyCandidate({ sourcePageUrl: 'https://b.example/list' }),
      ],
      uploadedAt,
    );
    expect(result.origin).toBe('LEGACY_FALLBACK');
    expect(result.directDocumentUrl).toBe(
      'https://example.se/files/arsredovisning-2025.pdf',
    );
    expect(result.discoveryPageUrl).toBeNull();
  });

  it('DEL 26 #6/#9: varken canonical eller legacy -> UNKNOWN, samtliga fält null (aldrig gissat)', () => {
    const result = resolveDocumentProvenance(null, [], uploadedAt);
    expect(result.origin).toBe('UNKNOWN');
    expect(result.sourceType).toBeNull();
    expect(result.directDocumentUrl).toBeNull();
    expect(result.discoveryPageUrl).toBeNull();
    expect(result.retrievedAt).toBeNull();
  });

  it('retrievedAt använder canonical.capturedAt när satt, annars Document.uploadedAt', () => {
    const withCapturedAt = resolveDocumentProvenance(
      canonical({ capturedAt: new Date('2020-05-05T00:00:00Z') }),
      [],
      uploadedAt,
    );
    expect(withCapturedAt.retrievedAt).toBe('2020-05-05T00:00:00.000Z');

    const withoutCapturedAt = resolveDocumentProvenance(
      canonical({ capturedAt: null }),
      [],
      uploadedAt,
    );
    expect(withoutCapturedAt.retrievedAt).toBe(uploadedAt.toISOString());
  });
});
