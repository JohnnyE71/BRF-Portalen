import {
  computeAddressSourceFingerprint,
  computeAddressSourceReviewVersion,
} from './address-source-conflict-fingerprint';
import { AdministrativeAddress } from '../address-shape';

const addr = (
  overrides: Partial<AdministrativeAddress> = {},
): AdministrativeAddress => ({
  careOf: null,
  street: 'Kristinelundsgatan 5',
  postalCode: '41135',
  postalCity: 'GÖTEBORG',
  ...overrides,
});

describe('BRF-145: computeAddressSourceFingerprint()', () => {
  it('samma två snapshots ⇒ samma fingerprint (deterministisk)', () => {
    const input = {
      brfSourceAddress: addr(),
      bolagsverketSourceAddress: addr({ postalCode: '41137' }),
    };
    expect(computeAddressSourceFingerprint(input)).toBe(
      computeAddressSourceFingerprint({ ...input }),
    );
  });

  it('ändrat husnummer ⇒ nytt fingerprint', () => {
    const a = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ street: 'Kristinelundsgatan 5' }),
      bolagsverketSourceAddress: addr({ street: 'Kristinelundsgatan 5' }),
    });
    const b = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ street: 'Kristinelundsgatan 7' }),
      bolagsverketSourceAddress: addr({ street: 'Kristinelundsgatan 5' }),
    });
    expect(a).not.toBe(b);
  });

  it('ändrad gata ⇒ nytt fingerprint', () => {
    const a = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ street: 'Kristinelundsgatan 5' }),
      bolagsverketSourceAddress: addr({ street: 'Annangatan 5' }),
    });
    const b = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ street: 'Ettannangatan 5' }),
      bolagsverketSourceAddress: addr({ street: 'Annangatan 5' }),
    });
    expect(a).not.toBe(b);
  });

  it('source A/B får inte råka byta identitet - att byta plats på brf/bolagsverket ger ett annat fingerprint när adresserna skiljer sig', () => {
    const a = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ postalCode: '41135' }),
      bolagsverketSourceAddress: addr({ postalCode: '41137' }),
    });
    const swapped = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ postalCode: '41137' }),
      bolagsverketSourceAddress: addr({ postalCode: '41135' }),
    });
    expect(a).not.toBe(swapped);
  });

  it('endast irrelevant formatting (redan normaliserat lika) ⇒ samma fingerprint om värdena är byte-identiska', () => {
    const a = computeAddressSourceFingerprint({
      brfSourceAddress: addr(),
      bolagsverketSourceAddress: addr(),
    });
    const b = computeAddressSourceFingerprint({
      brfSourceAddress: addr(),
      bolagsverketSourceAddress: addr(),
    });
    expect(a).toBe(b);
  });

  it('en tidigare c/o-markering som försvinner räknas som en materiell förändring', () => {
    const a = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ careOf: 'c/o Riksbyggen' }),
      bolagsverketSourceAddress: addr(),
    });
    const b = computeAddressSourceFingerprint({
      brfSourceAddress: addr({ careOf: null }),
      bolagsverketSourceAddress: addr(),
    });
    expect(a).not.toBe(b);
  });
});

describe('BRF-145: computeAddressSourceReviewVersion()', () => {
  it('ändrad fingerprint ⇒ ny reviewVersion', () => {
    const a = computeAddressSourceReviewVersion({
      fingerprint: 'f1',
      status: 'OPEN',
    });
    const b = computeAddressSourceReviewVersion({
      fingerprint: 'f2',
      status: 'OPEN',
    });
    expect(a).not.toBe(b);
  });

  it('ändrad status ⇒ ny reviewVersion även med samma fingerprint', () => {
    const a = computeAddressSourceReviewVersion({
      fingerprint: 'f1',
      status: 'OPEN',
    });
    const b = computeAddressSourceReviewVersion({
      fingerprint: 'f1',
      status: 'STALE',
    });
    expect(a).not.toBe(b);
  });
});
