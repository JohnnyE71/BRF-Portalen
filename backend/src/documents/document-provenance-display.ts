import { DocumentProvenanceOrigin } from './document-provenance-resolver';

/**
 * BRF-092 DEL 8: `resolveDocumentProvenance()`s `sourceName`-fält är
 * MEDVETET rått (BRF-091, redan testat/stabilt) - antingen ett
 * `Source.type`-värde (CANONICAL-grenen) eller ett `DocumentCandidate.
 * discoveryMethod`-värde (LEGACY_FALLBACK-grenen), aldrig samma vokabulär.
 * UI:t ska INTE själva behöva känna till vilken av de två det är (DEL 1) -
 * denna funktion vet det redan via `origin` och översätter till ETT,
 * begripligt svenskt namn. Ett okänt värde (t.ex. ett framtida enum-
 * tillägg) faller tillbaka till råvärdet - ALDRIG en gissning, bara ingen
 * översättning.
 */

const SOURCE_TYPE_LABELS: Record<string, string> = {
  WEBSITE: 'Webbplats',
  DOCUMENT: 'Dokument',
  EMAIL: 'E-post',
  MANUAL_ENTRY: 'Manuellt importerad',
  EXCEL_IMPORT: 'Excel-import',
  AI_INFERENCE: 'AI-tolkning',
  EXTERNAL_API: 'Officiell myndighetskälla',
  OTHER: 'Okänd källa',
};

const DISCOVERY_METHOD_LABELS: Record<string, string> = {
  BRF_WEBSITE: 'Föreningens webbplats',
  HSB: 'HSB',
  RIKSBYGGEN: 'Riksbyggen',
  SEARCH: 'Sökresultat',
  BOLAGSVERKET: 'Bolagsverket',
  SBC: 'SBC',
  SVENSKBRF: 'SvenskBRF',
  MANUAL: 'Manuellt importerad',
  OTHER: 'Okänd källa',
};

export function friendlySourceName(
  origin: DocumentProvenanceOrigin,
  rawSourceName: string | null,
): string | null {
  if (rawSourceName === null) return null;
  if (origin === 'CANONICAL') {
    return SOURCE_TYPE_LABELS[rawSourceName] ?? rawSourceName;
  }
  if (origin === 'LEGACY_FALLBACK') {
    return DISCOVERY_METHOD_LABELS[rawSourceName] ?? rawSourceName;
  }
  return null;
}
