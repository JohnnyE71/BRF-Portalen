/**
 * BRF-025B DEL 4: en deterministisk, "gott nog"-meningsdelare - INTE en
 * fullständig NLP-tokenizer. Syftet är att ge varje TV-/bredbandsträff
 * (DEL 3/4) ett begränsat men SAMMANHÄNGANDE textutdrag för mänsklig
 * bedömning, istället för en godtycklig fast teckenradie som kan klippa
 * mitt i en mening. Fungerar på redan extraherad DocumentText.rawText
 * (en sida i taget - se text-extraction.service.ts, PDF_TEXT_LAYER/OCR
 * ger normaliserad, enradig text per sida).
 */

const SENTENCE_BOUNDARY_RE = /(?<=[.!?])\s+(?=[A-ZÅÄÖ0-9])/g;

/**
 * Delar sidans text i meningsliknande segment. Mycket korta segment (t.ex.
 * en ensam rubrik eller ett radbrytningsartefakt) slås ihop med nästa
 * segment istället för att bli en egen, meningslös "mening".
 */
export function splitIntoSentences(pageText: string): string[] {
  const raw = pageText
    .split(SENTENCE_BOUNDARY_RE)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const MIN_SENTENCE_CHARS = 15;
  const merged: string[] = [];
  for (const segment of raw) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && prev.length < MIN_SENTENCE_CHARS) {
      merged[merged.length - 1] = `${prev} ${segment}`;
    } else {
      merged.push(segment);
    }
  }
  return merged;
}
