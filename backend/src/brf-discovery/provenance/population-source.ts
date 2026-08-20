import { SourceType } from '../../../generated/prisma/client';

export interface PopulationSourceWriter {
  source: {
    create: (args: {
      data: {
        type: SourceType;
        url: string;
        description: string;
        capturedAt: Date;
        reliability: 'HIGH' | 'MEDIUM' | 'LOW';
      };
    }) => Promise<{ id: string }>;
  };
  sourceReference: {
    create: (args: {
      data: { sourceId: string; excerpt: string };
    }) => Promise<{ id: string }>;
  };
}

/**
 * En Source per Population Discovery-körning (svarar på "vilken
 * körning/hämtning av populationskällan användes" - §9), samma
 * Source/SourceReference-modell som resten av systemet (CLAUDE.md §13,
 * speglar createWebCrawlSource i external-sources/). Anropande kod skapar
 * därefter EN SourceReference per BrfCandidate (excerpt = den specifika
 * källpostens identitet, t.ex. dess URL) via createPopulationRecordReference.
 */
export async function createPopulationRunSource(
  db: PopulationSourceWriter,
  input: { url: string; description: string; capturedAt: Date },
): Promise<{ sourceId: string }> {
  const source = await db.source.create({
    data: {
      type: SourceType.WEBSITE,
      url: input.url,
      description: input.description,
      capturedAt: input.capturedAt,
      reliability: 'MEDIUM',
    },
  });
  return { sourceId: source.id };
}

export async function createPopulationRecordReference(
  db: PopulationSourceWriter,
  sourceId: string,
  excerpt: string,
): Promise<{ sourceReferenceId: string }> {
  const ref = await db.sourceReference.create({ data: { sourceId, excerpt } });
  return { sourceReferenceId: ref.id };
}
