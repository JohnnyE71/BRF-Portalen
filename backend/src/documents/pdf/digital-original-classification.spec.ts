import { classifyDigitalOriginal } from './digital-original-classification';

describe('classifyDigitalOriginal (BRF-090 SPÅR B)', () => {
  it('samtliga sidor PDF_TEXT_LAYER -> DIGITAL_ORIGINAL, HIGH confidence', () => {
    const result = classifyDigitalOriginal([
      'PDF_TEXT_LAYER',
      'PDF_TEXT_LAYER',
      'PDF_TEXT_LAYER',
    ]);
    expect(result.classification).toBe('DIGITAL_ORIGINAL');
    expect(result.confidence).toBe('HIGH');
    expect(result.reasonCodes).toEqual(['NATIVE_TEXT_ALL_PAGES']);
  });

  it('samtliga sidor OCR (bildbaserad, skannad) -> SCANNED, HIGH confidence', () => {
    const result = classifyDigitalOriginal(['OCR', 'OCR', 'OCR']);
    expect(result.classification).toBe('SCANNED');
    expect(result.confidence).toBe('HIGH');
    expect(result.reasonCodes).toEqual(['OCR_ALL_PAGES']);
  });

  it('blandning av PDF_TEXT_LAYER och OCR -> MIXED', () => {
    const result = classifyDigitalOriginal([
      'PDF_TEXT_LAYER',
      'PDF_TEXT_LAYER',
      'OCR',
    ]);
    expect(result.classification).toBe('MIXED');
    expect(result.confidence).toBe('HIGH');
    expect(result.reasonCodes).toEqual(['MIXED_TEXT_AND_IMAGE_PAGES']);
  });

  it('0 DocumentText-rader (aldrig extraherat) -> UNKNOWN, LOW confidence, INSUFFICIENT_FILE_DATA', () => {
    const result = classifyDigitalOriginal([]);
    expect(result.classification).toBe('UNKNOWN');
    expect(result.confidence).toBe('LOW');
    expect(result.reasonCodes).toEqual(['INSUFFICIENT_FILE_DATA']);
  });

  it('endast MANUAL-sidor -> UNKNOWN (säger ingenting om originalets natur), inte DIGITAL_ORIGINAL', () => {
    const result = classifyDigitalOriginal(['MANUAL', 'MANUAL']);
    expect(result.classification).toBe('UNKNOWN');
    expect(result.reasonCodes).toEqual(['MANUAL_TEXT_ONLY']);
  });

  // DEL B4: den kritiska kvalitetsregeln - detta test bevisar att
  // klassificeraren FAKTISKT skiljer native text från OCR-genererad text,
  // inte bara "text finns". Samma antal sidor, samma total textmängd
  // (irrelevant här - klassificeraren tar aldrig emot textinnehåll alls),
  // men OLIKA extractionMethod ger definitivt OLIKA klassificering.
  it('DEL B4: native text-sidor och OCR-sidor med SAMMA sidantal ger ALDRIG samma klassificering', () => {
    const native = classifyDigitalOriginal([
      'PDF_TEXT_LAYER',
      'PDF_TEXT_LAYER',
    ]);
    const ocr = classifyDigitalOriginal(['OCR', 'OCR']);
    expect(native.classification).not.toBe(ocr.classification);
    expect(native.classification).toBe('DIGITAL_ORIGINAL');
    expect(ocr.classification).toBe('SCANNED');
  });

  it('en enda OCR-sida bland i övrigt native sidor räcker för MIXED - jämnas inte ut som brus', () => {
    const result = classifyDigitalOriginal([
      'PDF_TEXT_LAYER',
      'PDF_TEXT_LAYER',
      'PDF_TEXT_LAYER',
      'PDF_TEXT_LAYER',
      'OCR',
    ]);
    expect(result.classification).toBe('MIXED');
  });

  it('pageCounts speglar exakt indata, för transparens', () => {
    const result = classifyDigitalOriginal([
      'PDF_TEXT_LAYER',
      'OCR',
      'MANUAL',
      null,
    ]);
    expect(result.pageCounts).toEqual({
      total: 4,
      nativeTextLayer: 1,
      ocr: 1,
      manual: 1,
      unknownMethod: 1,
    });
  });
});
