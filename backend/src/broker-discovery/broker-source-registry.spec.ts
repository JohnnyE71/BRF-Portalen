import {
  BROKER_SOURCE_REGISTRY,
  findBrokerSource,
  mayEnableCapability,
  mayEnableSource,
} from './broker-source-registry';

describe('BROKER_SOURCE_REGISTRY', () => {
  it('har unika id:n och unika prioriteter', () => {
    const ids = BROKER_SOURCE_REGISTRY.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const priorities = BROKER_SOURCE_REGISTRY.map((s) => s.defaultPriority);
    expect(new Set(priorities).size).toBe(priorities.length);
  });

  it('endast Bjurfors och Lundin (BRF-115) är IMPLEMENTED - registret överdriver aldrig', () => {
    const implemented = BROKER_SOURCE_REGISTRY.filter(
      (s) => s.status === 'IMPLEMENTED',
    );
    expect(implemented.map((s) => s.id)).toEqual(['BJURFORS', 'LUNDIN']);
  });

  it('Bjurfors har högst prioritet bland de implementerade', () => {
    const bjurfors = findBrokerSource('BJURFORS');
    expect(bjurfors?.defaultPriority).toBe(1);
  });

  it('en obyggd källa saknar samtliga förmågor', () => {
    for (const source of BROKER_SOURCE_REGISTRY) {
      if (source.status !== 'NOT_IMPLEMENTED') continue;
      expect(Object.values(source.supports).every((v) => v === false)).toBe(
        true,
      );
      expect(source.defaultEnabled).toBe(false);
    }
  });

  it('Hemnet är policy-avstängd och kan inte aktiveras', () => {
    const hemnet = findBrokerSource('HEMNET');
    expect(hemnet?.status).toBe('POLICY_DISABLED');
    expect(mayEnableSource(hemnet!)).toBe(false);
    expect(mayEnableCapability(hemnet!, 'municipalityDiscovery')).toBe(false);
  });

  it('Booli är endast discovery/identitetsstöd - aldrig telekom eller dokument', () => {
    const booli = findBrokerSource('BOOLI');
    expect(booli?.status).toBe('DISCOVERY_ONLY');
    expect(mayEnableCapability(booli!, 'identityCheck')).toBe(true);
    expect(mayEnableCapability(booli!, 'telecom')).toBe(false);
    expect(mayEnableCapability(booli!, 'documents')).toBe(false);
  });

  it('Fastighetsbyrån är policy-avstängd (BRF-140, efter BRF-139): tekniskt läsbar men robots.txt förbjuder automatiserad åtkomst', () => {
    const fb = findBrokerSource('FASTIGHETSBYRAN');
    expect(fb?.status).toBe('POLICY_DISABLED');
    expect(fb?.note).toMatch(/robots\.txt/i);
    expect(fb?.note).not.toMatch(/begränsad lämplighet/i);
    expect(mayEnableSource(fb!)).toBe(false);
    expect(mayEnableCapability(fb!, 'documents')).toBe(false);
  });

  it('en obyggd källa kan inte aktiveras - kryssrutan ljuger aldrig', () => {
    const sf = findBrokerSource('SVENSK_FASTIGHETSFORMEDLING');
    expect(mayEnableSource(sf!)).toBe(false);
    expect(mayEnableCapability(sf!, 'telecom')).toBe(false);
  });

  it('Bjurfors stödjer samtliga fyra förmågor', () => {
    const bjurfors = findBrokerSource('BJURFORS')!;
    expect(mayEnableSource(bjurfors)).toBe(true);
    for (const capability of [
      'municipalityDiscovery',
      'identityCheck',
      'telecom',
      'documents',
    ] as const) {
      expect(mayEnableCapability(bjurfors, capability)).toBe(true);
    }
  });

  it('okänd källa ger null i stället för att kasta', () => {
    expect(findBrokerSource('FINNS_INTE')).toBeNull();
  });
});
