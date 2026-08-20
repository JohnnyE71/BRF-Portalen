import {
  classifyOrganisation,
  getOrganisationFormKod,
} from './classify-bolagsverket-verification';
import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';

function org(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: '7696211437',
    rawOrganisationNumber: '7696211437',
    name: 'Bostadsrättsföreningen Testexempel',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: null,
    careOf: null,
    street: null,
    postalCode: null,
    postalCity: null,
    municipality: null,
    businessDescription: null,
    raw: {
      organisationsform: { kod: 'BRF', klartext: 'Bostadsrättsförening' },
    },
    ...overrides,
  };
}

describe('getOrganisationFormKod', () => {
  it('läser kod från organisationsform', () => {
    expect(getOrganisationFormKod({ organisationsform: { kod: 'BRF' } })).toBe(
      'BRF',
    );
  });

  it('returnerar null om organisationsform saknas', () => {
    expect(getOrganisationFormKod({})).toBeNull();
  });

  it('returnerar null om organisationsform inte är ett objekt', () => {
    expect(getOrganisationFormKod({ organisationsform: 'BRF' })).toBeNull();
  });
});

describe('classifyOrganisation (BRF-019E §1/§2)', () => {
  it('ger VERIFIED_BRF när organisationsform.kod === "BRF" och org.nr matchar', () => {
    const result = classifyOrganisation('7696211437', org());
    expect(result.outcome).toBe('VERIFIED_BRF');
    expect(result.organisationFormKod).toBe('BRF');
  });

  it('ger NOT_BRF när organisationsform.kod avviker från "BRF"', () => {
    const result = classifyOrganisation(
      '7696211437',
      org({
        raw: {
          organisationsform: { kod: 'EK', klartext: 'Ekonomisk förening' },
        },
      }),
    );
    expect(result.outcome).toBe('NOT_BRF');
    expect(result.organisationFormKod).toBe('EK');
  });

  it('ger IDENTITY_CONFLICT när svarets organisationsnummer avviker från det uppslagna', () => {
    const result = classifyOrganisation(
      '7696211437',
      org({ rawOrganisationNumber: '5560000000' }),
    );
    expect(result.outcome).toBe('IDENTITY_CONFLICT');
  });

  it('gissar ALDRIG konflikt när rawOrganisationNumber saknas i svaret', () => {
    const result = classifyOrganisation(
      '7696211437',
      org({ rawOrganisationNumber: null }),
    );
    expect(result.outcome).toBe('VERIFIED_BRF');
  });

  it('IDENTITY_CONFLICT tar företräde även om organisationsform råkar vara BRF', () => {
    const result = classifyOrganisation(
      '7696211437',
      org({
        rawOrganisationNumber: '5560000000',
        raw: { organisationsform: { kod: 'BRF' } },
      }),
    );
    expect(result.outcome).toBe('IDENTITY_CONFLICT');
  });
});
