import {
  DOCUMENT_DISCOVERY_ENV_FLAG,
  describeBolagsverketDocumentCapability,
  isBolagsverketDocumentDiscoveryEnabled,
} from './bolagsverket-annual-report-source';

/**
 * BRF-109 - Bolagsverkets dokumentkapabilitet.
 *
 * Testet låser fast att källan rapporterar sitt LÄGE ärligt: den påstår
 * aldrig att den fungerar, och den påstår aldrig att funktionen saknas i
 * produkten. Den säger att kontraktet inte är verifierat - vilket är exakt
 * skillnaden mellan "vi kan inte" och "vi vet inte än".
 */

describe('Bolagsverket som årsredovisningskälla', () => {
  it('är NOT_CONFIGURED i dagens läge och räknar upp vad som saknas', () => {
    const report = describeBolagsverketDocumentCapability({
      documentDiscoveryEnabled: false,
    });

    expect(report.capability).toBe('NOT_CONFIGURED');
    // BRF-110: kontraktet är verifierat (contracts/vardefulla-datamangder-v1
    // .openapi.json) - det som återstår är BRF-täckning och flaggan.
    expect(report.endpointContractKnown).toBe(true);
    expect(report.brfCoverageConfirmed).toBe(false);
    expect(report.missing).toHaveLength(2);
    expect(report.missing.join(' ')).not.toContain('Dokumentlista');
    expect(report.missing.join(' ')).toContain('ekonomiska föreningar');
  });

  it('rapporterar ALDRIG NOT_AVAILABLE - funktionen finns i produkten', () => {
    // Den gamla stubben utgick från att det inte fanns någon dokumentfunktion
    // för oss alls. Officiell dokumentation säger motsatsen; det som saknas
    // är kontraktet, inte funktionen.
    const report = describeBolagsverketDocumentCapability({
      documentDiscoveryEnabled: true,
    });
    expect(report.capability).not.toBe('NOT_AVAILABLE');
    expect(report.note).toContain('Värdefulla datamängder');
  });

  it('kräver ALLA tre villkoren för AVAILABLE', () => {
    expect(
      describeBolagsverketDocumentCapability({
        documentDiscoveryEnabled: true,
        endpointContractKnown: true,
        brfCoverageConfirmed: false,
      }).capability,
    ).toBe('NOT_CONFIGURED');

    expect(
      describeBolagsverketDocumentCapability({
        documentDiscoveryEnabled: false,
        endpointContractKnown: true,
        brfCoverageConfirmed: true,
      }).capability,
    ).toBe('NOT_CONFIGURED');

    const ready = describeBolagsverketDocumentCapability({
      documentDiscoveryEnabled: true,
      endpointContractKnown: true,
      brfCoverageConfirmed: true,
    });
    expect(ready.capability).toBe('AVAILABLE');
    expect(ready.missing).toEqual([]);
  });

  it('flaggan är avstängd om värdet inte är exakt "true"', () => {
    expect(isBolagsverketDocumentDiscoveryEnabled({})).toBe(false);
    expect(
      isBolagsverketDocumentDiscoveryEnabled({
        [DOCUMENT_DISCOVERY_ENV_FLAG]: '',
      }),
    ).toBe(false);
    expect(
      isBolagsverketDocumentDiscoveryEnabled({
        [DOCUMENT_DISCOVERY_ENV_FLAG]: 'yes',
      }),
    ).toBe(false);
    expect(
      isBolagsverketDocumentDiscoveryEnabled({
        [DOCUMENT_DISCOVERY_ENV_FLAG]: 'TRUE',
      }),
    ).toBe(true);
  });

  it('den nuvarande miljön har dokumentdiscovery avstängd', () => {
    // Ingen sprintkörning får råka slå på en overifierad extern integration.
    expect(isBolagsverketDocumentDiscoveryEnabled(process.env)).toBe(false);
  });
});
