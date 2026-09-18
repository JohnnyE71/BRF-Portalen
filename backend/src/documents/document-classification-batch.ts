import { PrismaService } from '../prisma/prisma.service';
import {
  classifyDigitalOriginal,
  DigitalOriginalClassificationResult,
  PageExtractionMethod,
} from './pdf/digital-original-classification';

/**
 * BRF-092 DEL 4/5: batchad väg från ett gäng dokument-id:n till en
 * digital/skannad-klassificering per dokument, via den redan verifierade,
 * rena `classifyDigitalOriginal()` (BRF-090). ENDA I/O:t är EN fråga mot
 * redan lagrad `DocumentText.extractionMethod` (ingen PDF-fil öppnas, ingen
 * runtime-analys av själva filen - se BRF-090s header-kommentar om varför
 * `extractionMethod` räcker och textinnehåll aldrig används). Detta gör
 * klassificeringen billig nog för att köras vid varje request (DEL 5s
 * "STOPPA UI-kopplingen om runtime blir dyr" behöver alltså INTE
 * tillämpas - se ARCHITECTURE.md för mätningen).
 */

export async function classifyDocumentsBatch(
  prisma: PrismaService,
  documentIds: readonly string[],
): Promise<Map<string, DigitalOriginalClassificationResult>> {
  const result = new Map<string, DigitalOriginalClassificationResult>();
  if (documentIds.length === 0) return result;

  const pages = await prisma.documentText.findMany({
    where: { documentId: { in: [...documentIds] } },
    select: { documentId: true, pageNumber: true, extractionMethod: true },
    orderBy: [{ documentId: 'asc' }, { pageNumber: 'asc' }],
  });

  const methodsByDocId = new Map<string, PageExtractionMethod[]>();
  for (const p of pages) {
    const list = methodsByDocId.get(p.documentId) ?? [];
    list.push(p.extractionMethod);
    methodsByDocId.set(p.documentId, list);
  }

  for (const documentId of documentIds) {
    result.set(
      documentId,
      classifyDigitalOriginal(methodsByDocId.get(documentId) ?? []),
    );
  }
  return result;
}
