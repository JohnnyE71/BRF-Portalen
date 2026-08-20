import { SourceType } from '../../../generated/prisma/client';
import { createBolagsverketSource, SourceWriter } from './bolagsverket-source';

describe('createBolagsverketSource', () => {
  it('skapar en Source med type=EXTERNAL_API och en kopplad SourceReference', async () => {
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

    const result = await createBolagsverketSource(db, {
      organisationNumber: '757200-9186',
      requestUrl: 'https://example.test/api/organisationer/7572009186',
      fetchedAt: new Date('2026-08-11T10:00:00Z'),
      excerpt: 'Officiellt namn + registreringsdatum',
    });

    expect(result).toEqual({
      sourceId: 'source-1',
      sourceReferenceId: 'ref-1',
    });
    const sourceCreateArgs = sourceCreate.mock.calls[0][0].data;
    expect(sourceCreateArgs.type).toBe(SourceType.EXTERNAL_API);
    expect(sourceCreateArgs.url).toBe(
      'https://example.test/api/organisationer/7572009186',
    );
    expect(sourceCreateArgs.reliability).toBe('HIGH');
    expect(sourceReferenceCreate).toHaveBeenCalledWith({
      data: {
        sourceId: 'source-1',
        excerpt: 'Officiellt namn + registreringsdatum',
      },
    });
  });

  it('URL:en som sparas innehåller aldrig en Authorization-header/token (bara den anropade sökvägen skickas in)', async () => {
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

    await createBolagsverketSource(db, {
      organisationNumber: '757200-9186',
      requestUrl: 'https://example.test/api/organisationer/7572009186',
      fetchedAt: new Date(),
      excerpt: 'x',
    });

    const savedUrl = sourceCreate.mock.calls[0][0].data.url;
    expect(savedUrl).not.toMatch(/Bearer|token|secret/i);
  });
});
