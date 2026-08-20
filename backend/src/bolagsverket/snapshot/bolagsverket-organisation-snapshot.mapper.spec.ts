import { snapshotToOrganisationDto } from './bolagsverket-organisation-snapshot.mapper';

describe('snapshotToOrganisationDto', () => {
  it('mappar en fullständig lagrad snapshot till DTO-formen', () => {
    const dto = snapshotToOrganisationDto({
      organisationNumber: '7572017684',
      name: 'Bostadsrättsföreningen Antennen',
      organisationForm: 'Bostadsrättsförening',
      status: null,
      businessDescription: 'Föreningens ändamål...',
      correspondenceCareOf: 'C/o Sveriges Bostadsrättscentrum',
      correspondenceStreet: 'Box 226',
      correspondencePostalCode: '851 04',
      correspondencePostalCity: 'Sundsvall',
      registeredAt: new Date('1941-02-28T00:00:00.000Z'),
    });

    expect(dto).toEqual({
      organisationNumber: '7572017684',
      rawOrganisationNumber: '7572017684',
      name: 'Bostadsrättsföreningen Antennen',
      organisationForm: 'Bostadsrättsförening',
      status: null,
      registrationDate: '1941-02-28',
      careOf: 'C/o Sveriges Bostadsrättscentrum',
      street: 'Box 226',
      postalCode: '851 04',
      postalCity: 'Sundsvall',
      municipality: null,
      businessDescription: 'Föreningens ändamål...',
      raw: {},
    });
  });

  it('rawOrganisationNumber är alltid identiskt med organisationNumber (ingen ny identitetskontroll här)', () => {
    const dto = snapshotToOrganisationDto({
      organisationNumber: '5560000000',
      name: null,
      organisationForm: null,
      status: null,
      businessDescription: null,
      correspondenceCareOf: null,
      correspondenceStreet: null,
      correspondencePostalCode: null,
      correspondencePostalCity: null,
      registeredAt: null,
    });
    expect(dto.rawOrganisationNumber).toBe(dto.organisationNumber);
  });

  it('registeredAt=null ger registrationDate=null', () => {
    const dto = snapshotToOrganisationDto({
      organisationNumber: '5560000000',
      name: null,
      organisationForm: null,
      status: null,
      businessDescription: null,
      correspondenceCareOf: null,
      correspondenceStreet: null,
      correspondencePostalCode: null,
      correspondencePostalCity: null,
      registeredAt: null,
    });
    expect(dto.registrationDate).toBeNull();
  });
});
