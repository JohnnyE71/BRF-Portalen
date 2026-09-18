import {
  hasPdfMagicBytes,
  isGenericBinaryMimeType,
  isPdfCompatibleMimeType,
  isPdfMimeType,
  isWithinSizeLimit,
  validatePdfUpload,
  MAX_PDF_SIZE_BYTES,
} from './pdf-validation';

describe('hasPdfMagicBytes', () => {
  it('godkänner en buffert som börjar med %PDF-', () => {
    expect(hasPdfMagicBytes(Buffer.from('%PDF-1.7 resten av filen...'))).toBe(
      true,
    );
  });

  it('avvisar en buffert utan PDF-signatur (t.ex. en omdöpt .exe/.txt)', () => {
    expect(
      hasPdfMagicBytes(Buffer.from('Detta är bara text, inte en PDF.')),
    ).toBe(false);
  });

  it('avvisar en tom/för kort buffert', () => {
    expect(hasPdfMagicBytes(Buffer.from('%PD'))).toBe(false);
    expect(hasPdfMagicBytes(Buffer.alloc(0))).toBe(false);
  });
});

describe('isPdfMimeType', () => {
  it('godkänner application/pdf', () => {
    expect(isPdfMimeType('application/pdf')).toBe(true);
  });

  it('avvisar andra mimetyper', () => {
    expect(isPdfMimeType('image/png')).toBe(false);
    expect(isPdfMimeType(undefined)).toBe(false);
    expect(isPdfMimeType(null)).toBe(false);
  });

  it('BRF-140 Fall E: godkänner application/pdf med parametrar (t.ex. "; charset=binary")', () => {
    expect(isPdfMimeType('application/pdf; charset=binary')).toBe(true);
    expect(isPdfMimeType('application/pdf;charset=UTF-8')).toBe(true);
  });

  it('BRF-140 Fall F: skiftlägesokänslig', () => {
    expect(isPdfMimeType('Application/PDF')).toBe(true);
    expect(isPdfMimeType('APPLICATION/PDF; charset=binary')).toBe(true);
  });

  it('BRF-140: whitespace runt värdet stör inte', () => {
    expect(isPdfMimeType('  application/pdf  ')).toBe(true);
  });
});

describe('isGenericBinaryMimeType', () => {
  it('godkänner application/octet-stream (skiftlägesokänsligt, med whitespace)', () => {
    expect(isGenericBinaryMimeType('application/octet-stream')).toBe(true);
    expect(isGenericBinaryMimeType('Application/Octet-Stream')).toBe(true);
    expect(isGenericBinaryMimeType('  application/octet-stream  ')).toBe(true);
  });

  it('avvisar application/pdf och andra specifika mimetyper', () => {
    expect(isGenericBinaryMimeType('application/pdf')).toBe(false);
    expect(isGenericBinaryMimeType('image/png')).toBe(false);
    expect(isGenericBinaryMimeType(undefined)).toBe(false);
    expect(isGenericBinaryMimeType(null)).toBe(false);
  });
});

describe('isPdfCompatibleMimeType (BRF-020A4 DEL 4)', () => {
  it('godkänner application/pdf', () => {
    expect(isPdfCompatibleMimeType('application/pdf')).toBe(true);
  });

  it('godkänner application/octet-stream (generisk binärtyp - magic bytes avgör resten)', () => {
    expect(isPdfCompatibleMimeType('application/octet-stream')).toBe(true);
  });

  it('avvisar en KONKRET, annan mimetype oavsett vad den kallas', () => {
    expect(isPdfCompatibleMimeType('image/png')).toBe(false);
    expect(isPdfCompatibleMimeType('text/html')).toBe(false);
  });
});

describe('isWithinSizeLimit', () => {
  it('godkänner storlekar inom gränsen', () => {
    expect(isWithinSizeLimit(1024)).toBe(true);
    expect(isWithinSizeLimit(MAX_PDF_SIZE_BYTES)).toBe(true);
  });

  it('avvisar 0 och negativa storlekar', () => {
    expect(isWithinSizeLimit(0)).toBe(false);
    expect(isWithinSizeLimit(-1)).toBe(false);
  });

  it('avvisar storlekar över 50 MB', () => {
    expect(isWithinSizeLimit(MAX_PDF_SIZE_BYTES + 1)).toBe(false);
  });
});

describe('validatePdfUpload', () => {
  it('godkänner en giltig, lagom stor PDF med rätt mimetype', () => {
    const buffer = Buffer.concat([
      Buffer.from('%PDF-1.4\n'),
      Buffer.alloc(100),
    ]);
    expect(validatePdfUpload(buffer, 'application/pdf')).toEqual({
      valid: true,
    });
  });

  it('BRF-020A4 DEL 4: godkänner application/octet-stream när magic bytes verkligen är en PDF (t.ex. SBC:s dokumentnedladdning)', () => {
    const buffer = Buffer.concat([
      Buffer.from('%PDF-1.4\n'),
      Buffer.alloc(100),
    ]);
    expect(validatePdfUpload(buffer, 'application/octet-stream')).toEqual({
      valid: true,
    });
  });

  it('avvisar application/octet-stream när innehållet INTE är en PDF (annan binärfil)', () => {
    const buffer = Buffer.from('inte en pdf, bara godtycklig binärdata');
    expect(validatePdfUpload(buffer, 'application/octet-stream')).toEqual({
      valid: false,
      reason: 'INVALID_FILE_CONTENT',
    });
  });

  it('avvisar en KONKRET, annan mimetype även om innehållet råkar se ut som en PDF', () => {
    const buffer = Buffer.from('%PDF-1.4\n');
    expect(validatePdfUpload(buffer, 'image/png')).toEqual({
      valid: false,
      reason: 'INVALID_MIME_TYPE',
    });
  });

  it('avvisar rätt mimetype men fel filinnehåll (spoofad mimetype)', () => {
    const buffer = Buffer.from('#!/bin/sh\necho hej');
    expect(validatePdfUpload(buffer, 'application/pdf')).toEqual({
      valid: false,
      reason: 'INVALID_FILE_CONTENT',
    });
  });

  it('avvisar filer som överstiger maxstorleken', () => {
    const buffer = Buffer.concat([
      Buffer.from('%PDF-1.4\n'),
      Buffer.alloc(MAX_PDF_SIZE_BYTES),
    ]);
    expect(validatePdfUpload(buffer, 'application/pdf')).toEqual({
      valid: false,
      reason: 'TOO_LARGE',
    });
  });

  it('avvisar tomma filer', () => {
    expect(validatePdfUpload(Buffer.alloc(0), 'application/pdf')).toEqual({
      valid: false,
      reason: 'EMPTY',
    });
  });

  it('BRF-140 Fall E: godkänner application/pdf med charset-parameter (t.ex. extensionless dokument-URL:er som media.fastighetsbyran.se/Fil/{id})', () => {
    const buffer = Buffer.concat([
      Buffer.from('%PDF-1.4\n'),
      Buffer.alloc(100),
    ]);
    expect(
      validatePdfUpload(buffer, 'application/pdf; charset=binary'),
    ).toEqual({ valid: true });
  });

  it('BRF-020A4 DEL 10: filändelsen i sig (t.ex. ett filnamn som slutar på ".pdf") räcker ALDRIG ensamt - validatePdfUpload() tar inte ens emot ett filnamn, bara innehållet räknas', () => {
    // Simulerar en fil som HETER "arsredovisning.pdf" men vars faktiska
    // innehåll inte är en PDF (t.ex. en felmärkt/spoofad nedladdning).
    // Funktionens signatur har ingen filnamn-parameter överhuvudtaget -
    // detta test dokumenterar/bevisar den garantin explicit.
    const spoofedContent = Buffer.from('Detta ar en text-fil, inte en PDF.');
    expect(validatePdfUpload(spoofedContent, 'application/pdf')).toEqual({
      valid: false,
      reason: 'INVALID_FILE_CONTENT',
    });
    expect(
      validatePdfUpload(spoofedContent, 'application/octet-stream'),
    ).toEqual({
      valid: false,
      reason: 'INVALID_FILE_CONTENT',
    });
  });
});
