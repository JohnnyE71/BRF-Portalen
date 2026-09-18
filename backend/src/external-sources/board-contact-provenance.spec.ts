import {
  isBrowsableUrl,
  resolveContactProvenanceForRecords,
  ProvenanceRecordInput,
} from './board-contact-provenance';
import { PrismaService } from '../prisma/prisma.service';

function record(
  overrides: Partial<ProvenanceRecordInput> = {},
): ProvenanceRecordInput {
  return {
    id: 'rec-1',
    verificationStatus: 'UNVERIFIED',
    documentId: null,
    sourceReference: {
      source: {
        type: 'WEBSITE',
        url: 'https://example.se/styrelse',
        capturedAt: new Date('2026-08-28T00:00:00Z'),
      },
    },
    ...overrides,
  };
}

describe('isBrowsableUrl (BRF-093 DEL 4/13)', () => {
  it('accepterar riktiga http(s)-URL:er', () => {
    expect(isBrowsableUrl('https://example.se/sida')).toBe(true);
    expect(isBrowsableUrl('http://example.se/sida')).toBe(true);
  });

  it('avvisar en intern pseudo-URL (t.ex. SCB-importens scb://-cachenyckel, BRF-023D) - aldrig en klickbar länk', () => {
    expect(isBrowsableUrl('scb://je/hamtaforetag?OrgNr=1234567890')).toBe(
      false,
    );
  });

  it('avvisar null, tomsträng och en trasig URL', () => {
    expect(isBrowsableUrl(null)).toBe(false);
    expect(isBrowsableUrl('')).toBe(false);
    expect(isBrowsableUrl('inte en url')).toBe(false);
  });
});

describe('resolveContactProvenanceForRecords - icke-dokumentbaserade fall (BRF-093 DEL 4)', () => {
  // Ingen documentId i något av dessa fall -> prisma.document.findMany
  // anropas aldrig (se documentIds.length>0-grenen i implementationen) -
  // en overifierad stub räcker, ingen riktig databas krävs.
  const unusedPrisma = {} as PrismaService;

  it('EXACT_SOURCE: webbcrawl-källa med en riktig, klickbar URL', async () => {
    const result = await resolveContactProvenanceForRecords(unusedPrisma, [
      record({
        verificationStatus: 'VERIFIED',
        sourceReference: {
          source: {
            type: 'WEBSITE',
            url: 'https://brf-exempel.se/styrelse',
            capturedAt: new Date('2026-08-28T00:00:00Z'),
          },
        },
      }),
    ]);
    expect(result.get('rec-1')).toEqual({
      sourceType: 'WEBSITE',
      sourceName: 'Webbplats',
      sourceUrl: 'https://brf-exempel.se/styrelse',
      sourcePageUrl: null,
      documentId: null,
      documentType: null,
      documentFiscalYear: null,
      retrievedAt: '2026-08-28T00:00:00.000Z',
      verified: true,
      resolution: 'EXACT_SOURCE',
    });
  });

  it('SOURCE_ONLY: manuellt registrerad (MANUAL_ENTRY, ingen url)', async () => {
    const result = await resolveContactProvenanceForRecords(unusedPrisma, [
      record({
        sourceReference: {
          source: { type: 'MANUAL_ENTRY', url: null, capturedAt: new Date() },
        },
      }),
    ]);
    const resolved = result.get('rec-1')!;
    expect(resolved.resolution).toBe('SOURCE_ONLY');
    expect(resolved.sourceName).toBe('Manuellt importerad');
    expect(resolved.sourceUrl).toBeNull();
  });

  it('SOURCE_ONLY: EXTERNAL_API-källa vars "url" är en intern pseudo-URL, ALDRIG rapporterad som en klickbar EXACT_SOURCE (den konkreta SCB-scb://-bugklassen)', async () => {
    const result = await resolveContactProvenanceForRecords(unusedPrisma, [
      record({
        sourceReference: {
          source: {
            type: 'EXTERNAL_API',
            url: 'scb://je/hamtaforetag?OrgNr=1234567890',
            capturedAt: new Date(),
          },
        },
      }),
    ]);
    const resolved = result.get('rec-1')!;
    expect(resolved.resolution).toBe('SOURCE_ONLY');
    expect(resolved.sourceName).toBe('Officiell myndighetskälla');
    // STOPPREGEL: en overifierad/oklickbar url får ALDRIG rapporteras som sourceUrl.
    expect(resolved.sourceUrl).toBeNull();
  });

  it('UNKNOWN: ingen SourceReference/Source alls (defensivt - i praktiken oåtkomligt då sourceReferenceId är obligatoriskt i schemat)', async () => {
    const result = await resolveContactProvenanceForRecords(unusedPrisma, [
      {
        id: 'rec-1',
        verificationStatus: 'UNVERIFIED',
        documentId: null,
        sourceReference: undefined as never,
      },
    ]);
    expect(result.get('rec-1')).toEqual({
      sourceType: null,
      sourceName: null,
      sourceUrl: null,
      sourcePageUrl: null,
      documentId: null,
      documentType: null,
      documentFiscalYear: null,
      retrievedAt: null,
      verified: false,
      resolution: 'UNKNOWN',
    });
  });

  it('verified=true ENDAST när verificationStatus faktiskt är VERIFIED - aldrig härlett från updatedAt eller någon annan tidsstämpel (DEL 9)', async () => {
    const result = await resolveContactProvenanceForRecords(unusedPrisma, [
      record({ verificationStatus: 'UNVERIFIED' }),
    ]);
    expect(result.get('rec-1')!.verified).toBe(false);
  });
});
