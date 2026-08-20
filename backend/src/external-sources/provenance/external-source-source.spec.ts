import { SourceType } from '../../../generated/prisma/client';
import { createWebCrawlSource, SourceWriter } from './external-source-source';

function buildFakeDb() {
  const sourceCreate = jest
    .fn<
      ReturnType<SourceWriter['source']['create']>,
      Parameters<SourceWriter['source']['create']>
    >()
    .mockResolvedValue({ id: 'source-1' });
  const sourceReferenceCreate = jest
    .fn<
      ReturnType<SourceWriter['sourceReference']['create']>,
      Parameters<SourceWriter['sourceReference']['create']>
    >()
    .mockResolvedValue({ id: 'ref-1' });
  const db: SourceWriter = {
    source: { create: sourceCreate },
    sourceReference: { create: sourceReferenceCreate },
  };
  return { db, sourceCreate, sourceReferenceCreate };
}

describe('createWebCrawlSource', () => {
  it('skapar en Source med type=WEBSITE och en kopplad SourceReference', async () => {
    const { db, sourceCreate, sourceReferenceCreate } = buildFakeDb();

    const result = await createWebCrawlSource(db, {
      url: 'https://brf-exempel.se/om-foreningen',
      fetchedAt: new Date('2026-08-17T10:00:00Z'),
      excerpt: 'Om föreningen - Brf Exempel',
      reliability: 'HIGH',
    });

    expect(result).toEqual({
      sourceId: 'source-1',
      sourceReferenceId: 'ref-1',
    });
    const args = sourceCreate.mock.calls[0][0].data;
    expect(args.type).toBe(SourceType.WEBSITE);
    expect(args.url).toBe('https://brf-exempel.se/om-foreningen');
    expect(args.reliability).toBe('HIGH');
    expect(sourceReferenceCreate).toHaveBeenCalledWith({
      data: { sourceId: 'source-1', excerpt: 'Om föreningen - Brf Exempel' },
    });
  });

  it('ger en mäklarsida (sekundär källa) reliability MEDIUM när det anges', async () => {
    const { db, sourceCreate } = buildFakeDb();

    await createWebCrawlSource(db, {
      url: 'https://maklare.example/brf-exempel',
      fetchedAt: new Date(),
      excerpt: 'Maklarannons',
      reliability: 'MEDIUM',
    });

    expect(sourceCreate.mock.calls[0][0].data.reliability).toBe('MEDIUM');
  });
});
