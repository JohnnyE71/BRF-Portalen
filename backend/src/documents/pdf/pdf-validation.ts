/** Rena, testbara valideringsfunktioner för uppladdade PDF-filer. */

export const MAX_PDF_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

const PDF_MAGIC_BYTES = Buffer.from('%PDF-', 'ascii');

/** Kontrollerar filens faktiska innehåll (magic bytes), inte bara det klientrapporterade mimetype-fältet. */
export function hasPdfMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < PDF_MAGIC_BYTES.length) return false;
  return buffer.subarray(0, PDF_MAGIC_BYTES.length).equals(PDF_MAGIC_BYTES);
}

/**
 * BRF-140 STEG 4: normaliserar en Content-Type-header för jämförelse - trim,
 * lowercase, och parametrar efter ";" (t.ex. "; charset=binary") strimlas
 * bort. En server kan skicka `Content-Type: application/pdf; charset=binary`
 * eller `Application/PDF` och mena exakt samma sak som `application/pdf` -
 * ingen av dessa fick tidigare godkänt av `isPdfMimeType()`s exakta
 * (skiftlägeskänsliga, parameterkänsliga) strängjämförelse.
 */
function normalizeMimeType(mimetype: string | undefined | null): string {
  return (mimetype ?? '').split(';')[0].trim().toLowerCase();
}

export function isPdfMimeType(mimetype: string | undefined | null): boolean {
  return normalizeMimeType(mimetype) === 'application/pdf';
}

/**
 * BRF-020A4 DEL 4: `application/octet-stream` är en generisk "okänd binärfil"-
 * mimetype som flera servrar (bekräftat för SBC:s dokumentnedladdning i
 * BRF-020A3) skickar även för filer som FAKTISKT är en PDF - servern deklarerar
 * medvetet ingen specifik typ, den ljuger inte om en ANNAN specifik typ.
 * Detta skiljer sig från en KONKRET fel mimetype (t.ex. `image/png`), som
 * fortsatt avvisas oavsett filinnehåll - se `isPdfCompatibleMimeType`.
 */
export function isGenericBinaryMimeType(
  mimetype: string | undefined | null,
): boolean {
  return normalizeMimeType(mimetype) === 'application/octet-stream';
}

/**
 * Mimetyper som ÖVERHUVUDTAGET kan komma ifråga för en PDF - `application/pdf`
 * (uttryckligt) eller en generisk binär-mimetype (`application/octet-stream`,
 * ingen specifik typ deklarerad). En KONKRET, annan mimetype (t.ex.
 * `image/png`, `text/html`) räknas ALDRIG hit, oavsett filinnehåll - ett
 * uttryckligt, specifikt felaktigt typpåstående är en starkare signal än
 * att bara sakna en deklaration.
 */
export function isPdfCompatibleMimeType(
  mimetype: string | undefined | null,
): boolean {
  return isPdfMimeType(mimetype) || isGenericBinaryMimeType(mimetype);
}

/**
 * Delad lista för `SafeHttpClient.fetch({ allowedContentTypePrefixes })` när
 * en PDF-kandidat hämtas över nätverk (approveAndImport/PdfIdentityInspector).
 * Håller `SafeHttpClient`s FÖR-nedladdning-kontroll i synk med
 * `isPdfCompatibleMimeType()`s EFTER-nedladdning-kontroll - annars skulle en
 * `application/octet-stream`-PDF fortsätta blockeras redan vid själva
 * hämtningen, trots att valideringslogiken nedanför numera godkänner den.
 */
export const PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES = [
  'application/pdf',
  'application/octet-stream',
];

export function isWithinSizeLimit(sizeBytes: number): boolean {
  return sizeBytes > 0 && sizeBytes <= MAX_PDF_SIZE_BYTES;
}

export interface PdfUploadValidationResult {
  valid: boolean;
  reason?: 'EMPTY' | 'TOO_LARGE' | 'INVALID_MIME_TYPE' | 'INVALID_FILE_CONTENT';
}

/** Samlad validering: körs på det som faktiskt laddats upp, oavsett vad klienten påstår. */
export function validatePdfUpload(
  buffer: Buffer,
  mimetype: string | undefined | null,
): PdfUploadValidationResult {
  if (!buffer || buffer.length === 0) {
    return { valid: false, reason: 'EMPTY' };
  }
  if (!isWithinSizeLimit(buffer.length)) {
    return { valid: false, reason: 'TOO_LARGE' };
  }
  if (!isPdfCompatibleMimeType(mimetype)) {
    return { valid: false, reason: 'INVALID_MIME_TYPE' };
  }
  if (!hasPdfMagicBytes(buffer)) {
    return { valid: false, reason: 'INVALID_FILE_CONTENT' };
  }
  return { valid: true };
}
