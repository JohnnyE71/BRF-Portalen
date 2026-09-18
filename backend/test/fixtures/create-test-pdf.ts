import { PDFDocument, StandardFonts } from 'pdf-lib';

/**
 * Genererar en liten, lokal testPDF i minnet (ingen extern nedladdning, inget
 * commitat binärt testfixture-behov). Innehåller tre sidor med känd text,
 * inklusive en mening som nämner "Tele2" på sida 2 - används för att
 * verifiera fulltextsökning end-to-end.
 */
export async function createTestPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page1 = doc.addPage([400, 400]);
  page1.drawText('BRF Testfixtur - arsredovisning 2025.', {
    x: 50,
    y: 350,
    size: 14,
    font,
  });
  page1.drawText('Sida ett innehaller ingen speciell information.', {
    x: 50,
    y: 320,
    size: 12,
    font,
  });

  const page2 = doc.addPage([400, 400]);
  page2.drawText('Foreningen tecknade under aret ett', {
    x: 50,
    y: 350,
    size: 14,
    font,
  });
  page2.drawText('nytt femarigt gruppavtal med Tele2.', {
    x: 50,
    y: 330,
    size: 14,
    font,
  });

  const page3 = doc.addPage([400, 400]);
  page3.drawText('Sida tre: styrelsen bestod av fem ledamoter.', {
    x: 50,
    y: 350,
    size: 12,
    font,
  });

  const bytes = await doc.save();
  return Buffer.from(bytes);
}

/**
 * BRF-024E2: en enkelsidig testPDF med GODTYCKLIG, anropar-vald text - för
 * tester som behöver en riktig, parsningsbar PDF vars innehåll (org.nr/
 * BRF-namn/"årsredovisning"/årtal) styr identitetskontrollens utfall,
 * istället för `createTestPdfBuffer()`s fasta Tele2-innehåll.
 */
export async function createTestPdfBufferWithText(
  lines: string[],
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 400]);
  let y = 350;
  for (const line of lines) {
    page.drawText(line, { x: 50, y, size: 12, font });
    y -= 20;
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

/** En "skannad" PDF utan extraherbar text - simulerar en bildbaserad PDF (ingen OCR-pipeline i denna sprint). */
export async function createTextlessPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 400]);
  doc.addPage([400, 400]);
  const bytes = await doc.save();
  return Buffer.from(bytes);
}
