import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';
import {
  BrfForComparison,
  compareBrfWithBolagsverket,
} from './brf-comparison.service';

const LOCAL: BrfForComparison = {
  id: 'brf-1',
  name: 'HSB Brf Kallkällan i Göteborg',
  organisationNumber: '757200-9186',
  municipality: 'Göteborg',
  correspondenceCareOf: 'c/o HSB Göteborg',
  correspondenceStreet: 'Testgatan 1',
  correspondencePostalCode: '412 00',
  correspondencePostalCity: 'Göteborg',
  registeredAt: '1985-03-01',
  organisationForm: null,
  status: null,
  businessDescription: null,
};

function remote(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: '7572009186',
    rawOrganisationNumber: '7572009186',
    name: 'HSB Brf Kallkällan i Göteborg',
    organisationForm: 'Bostadsrättsförening',
    status: 'Aktiv',
    registrationDate: '1985-03-01',
    careOf: 'c/o HSB Göteborg',
    street: 'Testgatan 1',
    postalCode: '412 00',
    postalCity: 'Göteborg',
    municipality: 'Göteborg',
    businessDescription: null,
    raw: {},
    ...overrides,
  };
}

describe('compareBrfWithBolagsverket', () => {
  it('markerar identiska fält som SAME', () => {
    const result = compareBrfWithBolagsverket(LOCAL, remote());
    expect(result.identityConflict).toBe(false);
    const name = result.fields.find((f) => f.field === 'name');
    expect(name?.status).toBe('SAME');
  });

  it('markerar avvikande fält som DIFFERENT', () => {
    const result = compareBrfWithBolagsverket(
      LOCAL,
      remote({ name: 'Annat namn' }),
    );
    const name = result.fields.find((f) => f.field === 'name');
    expect(name?.status).toBe('DIFFERENT');
    expect(name?.localValue).toBe('HSB Brf Kallkällan i Göteborg');
    expect(name?.remoteValue).toBe('Annat namn');
  });

  it('markerar fält som REMOTE_ONLY när lokalt värde saknas men Bolagsverket har ett', () => {
    const result = compareBrfWithBolagsverket(
      { ...LOCAL, municipality: null },
      remote(),
    );
    const municipality = result.fields.find((f) => f.field === 'municipality');
    expect(municipality?.status).toBe('REMOTE_ONLY');
  });

  it('markerar fält som LOCAL_ONLY när Bolagsverket saknar värde', () => {
    const result = compareBrfWithBolagsverket(
      LOCAL,
      remote({ municipality: null }),
    );
    const municipality = result.fields.find((f) => f.field === 'municipality');
    expect(municipality?.status).toBe('LOCAL_ONLY');
  });

  it('markerar BOTH_EMPTY när ingen av källorna har ett värde', () => {
    const result = compareBrfWithBolagsverket(
      { ...LOCAL, correspondenceCareOf: null },
      remote({ careOf: null }),
    );
    const careOf = result.fields.find(
      (f) => f.field === 'correspondenceCareOf',
    );
    expect(careOf?.status).toBe('BOTH_EMPTY');
  });

  it(
    'regression (produktionsverifiering, org.nr 757201-7684): organisationForm/status/' +
      'businessDescription läser det VERKLIGA lokala värdet, inte hårdkodat null - ' +
      'annars kan ett applicerat fält aldrig bli SAME vid en efterföljande jämförelse',
    () => {
      const result = compareBrfWithBolagsverket(
        {
          ...LOCAL,
          organisationForm: 'Bostadsrättsförening',
          status: 'Aktiv',
          businessDescription: 'Samma text som Bolagsverket',
        },
        remote({
          organisationForm: 'Bostadsrättsförening',
          status: 'Aktiv',
          businessDescription: 'Samma text som Bolagsverket',
        }),
      );
      expect(
        result.fields.find((f) => f.field === 'organisationForm')?.status,
      ).toBe('SAME');
      expect(result.fields.find((f) => f.field === 'status')?.status).toBe(
        'SAME',
      );
      expect(
        result.fields.find((f) => f.field === 'businessDescription')?.status,
      ).toBe('SAME');
    },
  );

  it('flaggar identityConflict när Bolagsverkets EGET org.nr i svaret skiljer sig från lokalt org.nr', () => {
    const result = compareBrfWithBolagsverket(
      LOCAL,
      remote({ rawOrganisationNumber: '7696095228' }), // ett annat, verkligt org.nr
    );
    expect(result.identityConflict).toBe(true);
    // Vid konflikt ska INGA fält jämföras/litas på.
    expect(result.fields).toEqual([]);
  });

  it('flaggar INTE konflikt om Bolagsverket inte ekar tillbaka ett eget org.nr', () => {
    const result = compareBrfWithBolagsverket(
      LOCAL,
      remote({ rawOrganisationNumber: null }),
    );
    expect(result.identityConflict).toBe(false);
  });

  it('flaggar INTE konflikt vid formatskillnad (bindestreck vs inte)', () => {
    const result = compareBrfWithBolagsverket(
      LOCAL,
      remote({ rawOrganisationNumber: '757200-9186' }),
    );
    expect(result.identityConflict).toBe(false);
  });
});
