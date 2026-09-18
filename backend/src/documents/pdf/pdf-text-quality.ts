/**
 * BRF-024F DEL 8/9: konservativ, deterministisk kvalitetsklassificering av
 * en PDF:s inbyggda textlager - ERSÄTTER den tidigare, mycket svaga
 * regeln i `extractPdfText()` (`hasExtractableText = pages.some(p =>
 * p.text.length > 0)` - EN enda tecken på EN enda sida räckte för att
 * hela dokumentet skulle räknas som "klart", vilket aldrig var en
 * medveten kvalitetsbedömning). Flera signaler istället för en enda
 * hårdkodad gräns (DEL 9): totalt tecken, andel sidor med meningsfull
 * text, och ett extra "gles över många sidor"-fall (typiskt en skannad
 * PDF där bara en enstaka sida - t.ex. ett försättsblad - råkar ha ett
 * textlager). Ingen AI/NLP-ordlistekontroll (skulle kräva en svensk
 * ordlista och riskera falska negativ på ovanligt formaterade riktiga
 * dokument) - se ARCHITECTURE.md för den avvägningen.
 */

export type TextLayerQuality =
  'TEXT_LAYER_GOOD' | 'TEXT_LAYER_INSUFFICIENT' | 'IMAGE_ONLY_OR_SCANNED';

/** En sida räknas som "meningsfull" (inte bara ett sidnummer/vattenstämpel) vid minst detta antal tecken. */
const MIN_MEANINGFUL_PAGE_CHARS = 10;
/** Total textmängd under denna gräns räknas som otillräcklig även om enstaka sidor passerade MIN_MEANINGFUL_PAGE_CHARS. Medvetet lågt (DEL 9: hårdkoda inte en enda sträng gräns som absolut sanning) - kompletteras av sidandelsregeln nedan. */
const MIN_TOTAL_CHARS_FOR_GOOD = 30;
/** "Gles över många sidor"-regeln: ett dokument med minst så här många sidor DÄR färre än denna andel har meningsfull text flaggas som otillräckligt, även om totalsumman råkar passera ovan. */
const SPARSE_MIN_PAGE_COUNT = 5;
const SPARSE_MEANINGFUL_FRACTION_THRESHOLD = 0.15;

export interface TextLayerQualityInput {
  text: string;
}

/**
 * `pages` = EXAKT den redan extraherade sid-för-sida-texten (från
 * `extractPdfText()`) - ingen ny PDF-parsning här, bara en bedömning av
 * ett redan känt resultat. Ett tomt `pages`-argument (0 sidor, t.ex. ett
 * korrupt dokument pdfjs ändå lyckades öppna utan fel) klassas som
 * IMAGE_ONLY_OR_SCANNED - det finns inget textlager att bedöma.
 */
export function classifyTextLayerQuality(
  pages: TextLayerQualityInput[],
): TextLayerQuality {
  const meaningfulPages = pages.filter(
    (p) => p.text.trim().length >= MIN_MEANINGFUL_PAGE_CHARS,
  );
  if (meaningfulPages.length === 0) return 'IMAGE_ONLY_OR_SCANNED';

  const totalChars = pages.reduce((sum, p) => sum + p.text.length, 0);
  const meaningfulFraction = meaningfulPages.length / pages.length;
  const isSparseAcrossManyPages =
    pages.length >= SPARSE_MIN_PAGE_COUNT &&
    meaningfulFraction < SPARSE_MEANINGFUL_FRACTION_THRESHOLD;

  if (totalChars < MIN_TOTAL_CHARS_FOR_GOOD || isSparseAcrossManyPages) {
    return 'TEXT_LAYER_INSUFFICIENT';
  }
  return 'TEXT_LAYER_GOOD';
}
