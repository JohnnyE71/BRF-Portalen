/**
 * BRF-113A: multer levererar `originalname` avkodat som latin1, vilket gör
 * att ett UTF-8-filnamn som "Årsredovisning 2025.pdf" lagras som
 * "Ã…rsredovisning 2025.pdf" (observerat i den första riktiga importen).
 *
 * Avkodningen är ren och defensiv: bytes tolkas om som UTF-8 ENDAST om
 * resultatet är giltigt (ingen U+FFFD) och faktiskt skiljer sig - ett redan
 * korrekt ASCII-/UTF-8-namn passerar oförändrat. Filnamnet är aldrig
 * identitet (BRF/år/typ kommer alltid ur serverns verifiering), men det ska
 * återges korrekt i audit och Document.
 */
export function decodeMulterOriginalName(name: string | undefined): string {
  if (!name) return 'dokument.pdf';
  // Snabbväg: rent ASCII kan inte vara feltolkat.
  if (!/[-ÿ]/.test(name)) return name;
  // Innehåller redan tecken utanför latin1-intervallet -> redan korrekt UTF-8.
  if (/[Ā-￿]/.test(name)) return name;
  const reinterpreted = Buffer.from(name, 'latin1').toString('utf8');
  if (reinterpreted.includes('�')) return name;
  return reinterpreted;
}
