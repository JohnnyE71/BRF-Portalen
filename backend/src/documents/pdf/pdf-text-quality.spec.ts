import { classifyTextLayerQuality } from './pdf-text-quality';

/**
 * BRF-024F DEL 8/9/24 (#6/#7): konservativ, multi-signal kvalitetsgate -
 * ingen enda hårdkodad teckengräns är ensam sanning.
 */
describe('classifyTextLayerQuality (BRF-024F DEL 8/9)', () => {
  it('DEL 24.6: en normal årsredovisning med rikligt textlager -> TEXT_LAYER_GOOD, ingen OCR', () => {
    const pages = Array.from({ length: 10 }, (_, i) => ({
      text: `Sida ${i + 1}: Förvaltningsberättelse för Brf Exempel. Styrelsen får härmed avge årsredovisning för räkenskapsåret. Resultaträkning och balansräkning bifogas nedan.`,
    }));
    expect(classifyTextLayerQuality(pages)).toBe('TEXT_LAYER_GOOD');
  });

  it('DEL 24.7: en helt tom PDF (0 tecken på alla sidor) -> IMAGE_ONLY_OR_SCANNED, OCR krävs', () => {
    const pages = Array.from({ length: 8 }, () => ({ text: '' }));
    expect(classifyTextLayerQuality(pages)).toBe('IMAGE_ONLY_OR_SCANNED');
  });

  it('en enda sida med bara ett sidnummer ("12") -> IMAGE_ONLY_OR_SCANNED (under meningsfull-gränsen)', () => {
    const pages = [{ text: '' }, { text: '12' }, { text: '' }];
    expect(classifyTextLayerQuality(pages)).toBe('IMAGE_ONLY_OR_SCANNED');
  });

  it('DEL 24.7: en skannad PDF där bara försättsbladet råkar ha ett textlager -> TEXT_LAYER_INSUFFICIENT, OCR krävs trots att "any page > 0" hade sagt OK', () => {
    const pages = [
      { text: 'Brf Exempel Årsredovisning 2025' },
      ...Array.from({ length: 9 }, () => ({ text: '' })),
    ];
    expect(classifyTextLayerQuality(pages)).toBe('TEXT_LAYER_INSUFFICIENT');
  });

  it('en meningsfull sida (>=10 tecken) men mycket kort total text -> TEXT_LAYER_INSUFFICIENT, inte GOOD', () => {
    const pages = [{ text: 'Brf Exempel' }, { text: '' }];
    expect(classifyTextLayerQuality(pages)).toBe('TEXT_LAYER_INSUFFICIENT');
  });

  it('tomt pages-argument -> IMAGE_ONLY_OR_SCANNED', () => {
    expect(classifyTextLayerQuality([])).toBe('IMAGE_ONLY_OR_SCANNED');
  });
});
