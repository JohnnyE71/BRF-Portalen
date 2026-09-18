import { classifyDocumentSource, providerLabel } from './document-source-kind';

/**
 * BRF-140 STEG 16: säkerställer att en referens som redan flödat in via
 * SEARCH (t.ex. Brave -> Fastighetsbyråns objektsida) korrekt identifieras
 * som BROKER/FASTIGHETSBYRAN - ren klassificeringsmetadata, ingen ny
 * discovery/crawling aktiveras av detta (FASTIGHETSBYRAN är POLICY_DISABLED
 * i broker-source-registry.ts och används därför aldrig som DiscoveryMethod
 * 'BROKER' i produktion - detta test gäller endast domänidentifiering för en
 * referens som redan uppstått, t.ex. via ett sökresultat eller manuellt
 * flöde).
 */
describe('classifyDocumentSource - Fastighetsbyrån (BRF-140)', () => {
  it('en SEARCH-träff på fastighetsbyran.com klassificeras som BROKER/FASTIGHETSBYRAN', () => {
    const result = classifyDocumentSource({
      discoveryMethod: 'SEARCH',
      sourceDomain: 'www.fastighetsbyran.com',
    });
    expect(result.sourceKind).toBe('BROKER');
    expect(result.provider).toBe('FASTIGHETSBYRAN');
  });

  it('en SEARCH-träff på media.fastighetsbyran.se (dokumentfilvärden) klassificeras likaledes', () => {
    const result = classifyDocumentSource({
      discoveryMethod: 'SEARCH',
      sourceDomain: 'media.fastighetsbyran.se',
    });
    expect(result.sourceKind).toBe('BROKER');
    expect(result.provider).toBe('FASTIGHETSBYRAN');
  });

  it('den äldre .se-domänen klassificeras fortsatt korrekt', () => {
    const result = classifyDocumentSource({
      discoveryMethod: 'SEARCH',
      sourceDomain: 'fastighetsbyran.se',
    });
    expect(result.provider).toBe('FASTIGHETSBYRAN');
  });

  it('providerLabel ger en läsbar etikett för FASTIGHETSBYRAN', () => {
    expect(providerLabel('FASTIGHETSBYRAN')).toBe('Fastighetsbyrån');
  });
});
