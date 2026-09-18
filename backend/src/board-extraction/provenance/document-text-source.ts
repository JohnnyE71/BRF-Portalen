import { SourceType } from '../../../generated/prisma/client';

/**
 * Minsta Prisma-yta denna fil behöver - samma testbarhets-mönster som
 * external-source-source.ts/bolagsverket-source.ts.
 */
export interface SourceWriter {
  source: {
    create: (args: {
      data: {
        type: SourceType;
        documentId: string;
        description: string;
        capturedAt: Date;
      };
    }) => Promise<{ id: string }>;
  };
  sourceReference: {
    create: (args: {
      data: { sourceId: string; pageNumber: number; excerpt: string };
    }) => Promise<{ id: string }>;
  };
}

export interface DocumentTextSourceInput {
  documentId: string;
  documentTitle: string;
  pageNumber: number;
  /** Textutdraget som faktiskt gav upphov till fyndet (DEL 11 - evidens ska kunna återfinnas i källtexten). */
  excerpt: string;
}

/**
 * Skapar en Source (type=DOCUMENT) + SourceReference som beskriver EN
 * styrelseextraktion från ett REDAN importerat Document - återanvänder den
 * befintliga provenance-modellen (samma mönster som createWebCrawlSource/
 * createBolagsverketSource), ingen parallell arkitektur. `Source.documentId`
 * (redan ett fält på Source) länkar direkt till dokumentet - ingen ny FK.
 */
export async function createDocumentTextSource(
  db: SourceWriter,
  input: DocumentTextSourceInput,
): Promise<{ sourceId: string; sourceReferenceId: string }> {
  const source = await db.source.create({
    data: {
      type: SourceType.DOCUMENT,
      documentId: input.documentId,
      description: `Styrelseextraktion från "${input.documentTitle}"`,
      capturedAt: new Date(),
    },
  });
  const sourceReference = await db.sourceReference.create({
    data: {
      sourceId: source.id,
      pageNumber: input.pageNumber,
      excerpt: input.excerpt.slice(0, 500),
    },
  });
  return { sourceId: source.id, sourceReferenceId: sourceReference.id };
}
