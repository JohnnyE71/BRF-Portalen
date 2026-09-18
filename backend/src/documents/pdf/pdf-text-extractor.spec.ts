import {
  createTestPdfBuffer,
  createTextlessPdfBuffer,
} from '../../../test/fixtures/create-test-pdf';
import { extractPdfText, stripNulBytes } from './pdf-text-extractor';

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

// BRF-031 DEL 7/8: rotorsaken till EXTRACTION_FAILED trots läsbar text -
// pdfjs kan (vid en trasig/skadad inbäddad font) avkoda enstaka tecken som
// NUL-byte (U+0000) mitt i annars normal text. Postgres text-kolumner kan
// aldrig lagra NUL-byte (`22021: invalid byte sequence`), vilket tidigare
// fick documentText.upsert() att kasta på just den sidan medan felet
// svaldes tyst i ett yttre catch-block.
describe('stripNulBytes', () => {
  it('tar bort NUL-byte mitt i text utan att skada omgivande innehåll', () => {
    const withNul = `Arsredovisning${String.fromCharCode(0)} 2025`;
    expect(stripNulBytes(withNul)).toBe('Arsredovisning 2025');
  });

  it('lämnar text utan NUL-byte helt oförändrad', () => {
    const clean = 'Vanlig text utan konstiga tecken';
    expect(stripNulBytes(clean)).toBe(clean);
  });

  it('tar bort flera NUL-byte i samma sträng', () => {
    const withMany = `${String.fromCharCode(0)}A${String.fromCharCode(0)}B${String.fromCharCode(0)}`;
    expect(stripNulBytes(withMany)).toBe('AB');
  });
});
