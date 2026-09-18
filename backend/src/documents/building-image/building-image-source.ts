import { SourceType } from '../../../generated/prisma/client';

/**
 * BRF-140 - samma struktur/mönster som
 * `board-extraction/provenance/document-text-source.ts`s `createDocumentTextSource()`
 * (Source type=DOCUMENT + SourceReference, en fräsch Source PER kandidat) -
 * en syskonfil snarare än återanvänd rakt av, eftersom beskrivningstexten är
 * fyndtypsspecifik ("Byggnadsbildskandidat" vs "Styrelseextraktion").
 */
export interface BuildingImageSourceWriter {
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

export interface BuildingImageSourceInput {
  documentId: string;
  documentTitle: string;
  pageNumber: number;
}

export async function createBuildingImageSource(
  db: BuildingImageSourceWriter,
  input: BuildingImageSourceInput,
): Promise<{ sourceId: string; sourceReferenceId: string }> {
  const source = await db.source.create({
    data: {
      type: SourceType.DOCUMENT,
      documentId: input.documentId,
      description: `Byggnadsbildskandidat från "${input.documentTitle}"`,
      capturedAt: new Date(),
    },
  });
  const sourceReference = await db.sourceReference.create({
    data: {
      sourceId: source.id,
      pageNumber: input.pageNumber,
      excerpt: `Inbäddad bild extraherad från sida ${input.pageNumber}.`,
    },
  });
  return { sourceId: source.id, sourceReferenceId: sourceReference.id };
}
