import {
  classifyDocumentSourceUrl,
  decidePreFetch,
} from './document-source-domain-policy';

/**
 * BRF-140 STEG 16: säkerställer att fastighetsbyran.com (den faktiska,
 * live domänen - .se omdirigerar dit, se BRF-139) och media.fastighetsbyran.se
 * (den separata dokumentfilvärden) klassificeras korrekt som mäklarkällor -
 * REN metadata, ingen ny hämtning/discovery aktiveras av detta (se
 * broker-source-registry.ts: FASTIGHETSBYRAN är POLICY_DISABLED).
 */
describe('classifyDocumentSourceUrl - Fastighetsbyrån (BRF-140)', () => {
  it('fastighetsbyran.com klassificeras som BROKER_DISCOVERY_SOURCE', () => {
    expect(
      classifyDocumentSourceUrl(
        'https://www.fastighetsbyran.com/sv/sverige/objekt/?objektID=123',
      ),
    ).toBe('BROKER_DISCOVERY_SOURCE');
  });

  it('den äldre .se-domänen klassificeras fortsatt som BROKER_DISCOVERY_SOURCE', () => {
    expect(
      classifyDocumentSourceUrl('https://www.fastighetsbyran.se/objekt/123'),
    ).toBe('BROKER_DISCOVERY_SOURCE');
  });

  it('media.fastighetsbyran.se (dokumentfilvärden) klassificeras som BROKER_DISCOVERY_SOURCE', () => {
    expect(
      classifyDocumentSourceUrl(
        'https://media.fastighetsbyran.se/Fil/16393349',
      ),
    ).toBe('BROKER_DISCOVERY_SOURCE');
  });

  it('en direkt .pdf-URL på media.fastighetsbyran.se är ändå DIRECT_DOCUMENT (filändelsen vinner alltid)', () => {
    expect(
      classifyDocumentSourceUrl('https://media.fastighetsbyran.se/rapport.pdf'),
    ).toBe('DIRECT_DOCUMENT');
  });

  it('decidePreFetch hämtar fortsatt - klassificeringen filtrerar aldrig bort en mäklarkälla', () => {
    const decision = decidePreFetch(
      'https://www.fastighetsbyran.com/sv/sverige/objekt/?objektID=123',
    );
    expect(decision.fetch).toBe(true);
    expect(decision.rejectionReason).toBeNull();
  });
});
