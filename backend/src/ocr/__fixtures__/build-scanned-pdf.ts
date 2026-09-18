import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';

/**
 * BRF-021B2 DEL 24: bygger en RIKTIG, giltig PDF där varje sida ENDAST är
 * en rastrerad bild (ingen text-layer alls) - dvs. en genuint syntetisk
 * motsvarighet till en skannad årsredovisning, byggd helt lokalt utan
 * någon extern webbkälla. `extractPdfText()` (native) ska ärligt ge
 * `hasExtractableText: false` för denna PDF, exakt som för en riktig
 * skanning - vilket gör den till en korrekt testfixtur för hela
 * OCR-kedjan (rastrering → tesseract.js → DocumentText → board-extraction).
 */
export async function buildScannedPdf(pagesLines: string[][]): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const width = 1240;
  const height = 1600;

  for (const lines of pagesLines) {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = 'black';
    ctx.font = '34px sans-serif';
    lines.forEach((line, i) => ctx.fillText(line, 60, 100 + i * 50));

    const png = canvas.toBuffer('image/png');
    const image = await pdfDoc.embedPng(png);
    const page = pdfDoc.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
  }

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
