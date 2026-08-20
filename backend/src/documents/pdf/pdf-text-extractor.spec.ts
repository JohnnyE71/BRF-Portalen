import {
  createTestPdfBuffer,
  createTextlessPdfBuffer,
} from '../../../test/fixtures/create-test-pdf';
import { extractPdfText } from './pdf-text-extractor';

describe('extractPdfText', () => {
  it('extraherar text per sida i rätt ordning från en textbaserad PDF', async () => {
    const buffer = await createTestPdfBuffer();
    const result = await extractPdfText(buffer);

    expect(result.pageCount).toBe(3);
    expect(result.hasExtractableText).toBe(true);
    expect(result.pages).toHaveLength(3);
    expect(result.pages[0].pageNumber).toBe(1);
    expect(result.pages[1].pageNumber).toBe(2);
    expect(result.pages[2].pageNumber).toBe(3);
  });

  it('hittar det kända ordet "Tele2" på rätt sida (sida 2)', async () => {
    const buffer = await createTestPdfBuffer();
    const result = await extractPdfText(buffer);

    expect(result.pages[1].text).toContain('Tele2');
    expect(result.pages[0].text).not.toContain('Tele2');
    expect(result.pages[2].text).not.toContain('Tele2');
  });

  it('markerar en PDF utan extraherbar text (skannad) korrekt', async () => {
    const buffer = await createTextlessPdfBuffer();
    const result = await extractPdfText(buffer);

    expect(result.pageCount).toBe(2);
    expect(result.hasExtractableText).toBe(false);
    expect(result.pages.every((p) => p.text === '')).toBe(true);
  });
});
