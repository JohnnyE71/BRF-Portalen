import { BolagsverketCandidateVerificationService } from './bolagsverket-candidate-verification.service';
import { BolagsverketApiError } from '../../bolagsverket/http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';
import { PopulationRecordInput } from '../providers/population-provider.interface';
import { BolagsverketConfig } from '../../bolagsverket/config/bolagsverket-config';

function record(
  overrides: Partial<PopulationRecordInput> = {},
): PopulationRecordInput {
  return {
    organisationNumber: '7696211437',
    name: 'Brf Testexempel',
    organisationForm: null,
    municipality: null,
    municipalityCode: null,
    county: null,
    address: null,
    postalCode: null,
    city: null,
    registrationDate: null,
    sourceStatus: null,
    sourceRecordIdentity: null,
    ...overrides,
  };
}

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
    raw: { organisationsform: { kod: 'BRF' } },
    ...overrides,
  };
}

const config: BolagsverketConfig = {
  environment: 'test',
  clientId: 'x',
  clientSecret: 'x',
  tokenUrl: 'https://example.test/token',
  apiBaseUrl: 'https://example.test/api',
  scope: '',
  timeoutMs: 10_000,
  maxRequestsPerMinute: 30,
  documentDiscoveryEnabled: false,
};

describe('BolagsverketCandidateVerificationService (BRF-019E)', () => {
  it('NOT_VERIFIABLE: saknat organisationsnummer gör INGET nätverksanrop', async () => {
    const getOrganisation = jest.fn();
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record({ organisationNumber: null }));
    expect(result.outcome).toBe('NOT_VERIFIABLE');
    expect(getOrganisation).not.toHaveBeenCalled();
    expect(result.requestUrl).toBeNull();
  });

  it('NOT_VERIFIABLE: otolkbart (icke 10-siffrigt) organisationsnummer gör INGET nätverksanrop', async () => {
    const getOrganisation = jest.fn();
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record({ organisationNumber: '123' }));
    expect(result.outcome).toBe('NOT_VERIFIABLE');
    expect(getOrganisation).not.toHaveBeenCalled();
  });

  it('VERIFIED_BRF: organisationsform.kod === "BRF" -> VERIFIED_BRF', async () => {
    const getOrganisation = jest.fn().mockResolvedValue(org());
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record());
    expect(result.outcome).toBe('VERIFIED_BRF');
    expect(result.bolagsverketOrganisationFormKod).toBe('BRF');
    expect(result.requestUrl).toBe('https://example.test/api/organisationer');
  });

  it('NOT_BRF: organisationsform.kod !== "BRF" -> NOT_BRF, bevarar Bolagsverkets namn/form', async () => {
    const getOrganisation = jest.fn().mockResolvedValue(
      org({
        name: 'Solkatten i Lerum ekonomiska förening',
        organisationForm: 'Ekonomisk förening',
        raw: {
          organisationsform: { kod: 'EK', klartext: 'Ekonomisk förening' },
        },
      }),
    );
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(
      record({ name: 'Brf Domprosten nr 4' }),
    );
    expect(result.outcome).toBe('NOT_BRF');
    expect(result.bolagsverketName).toBe(
      'Solkatten i Lerum ekonomiska förening',
    );
    expect(result.bolagsverketOrganisationForm).toBe('Ekonomisk förening');
  });

  it('IDENTITY_CONFLICT: organisationsnumret i svaret avviker från det uppslagna', async () => {
    const getOrganisation = jest
      .fn()
      .mockResolvedValue(org({ rawOrganisationNumber: '5560000000' }));
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record());
    expect(result.outcome).toBe('IDENTITY_CONFLICT');
    expect(result.bolagsverketRawOrganisationNumber).toBe('5560000000');
  });

  it('NOT_FOUND: BolagsverketApiError med reason NOT_FOUND -> NOT_FOUND (INTE NOT_BRF)', async () => {
    const getOrganisation = jest
      .fn()
      .mockRejectedValue(
        new BolagsverketApiError('NOT_FOUND', 'hittades inte'),
      );
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record());
    expect(result.outcome).toBe('NOT_FOUND');
    expect(result.errorMessage).toBeNull();
  });

  it('LOOKUP_ERROR: ett tekniskt Bolagsverket-fel (t.ex. RATE_LIMITED) blir LOOKUP_ERROR, inte NOT_BRF/NOT_FOUND', async () => {
    const getOrganisation = jest
      .fn()
      .mockRejectedValue(
        new BolagsverketApiError('RATE_LIMITED', 'för många anrop'),
      );
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record());
    expect(result.outcome).toBe('LOOKUP_ERROR');
    expect(result.errorMessage).toBe('för många anrop');
  });

  it('LOOKUP_ERROR: klienten saknas (Bolagsverket inte konfigurerat) -> LOOKUP_ERROR, INTE NOT_BRF', async () => {
    const service = new BolagsverketCandidateVerificationService(null, null);
    const result = await service.verify(record());
    expect(result.outcome).toBe('LOOKUP_ERROR');
    expect(result.requestUrl).toBeNull();
  });

  it('ett oväntat (icke-BolagsverketApiError) fel blir också LOOKUP_ERROR, inte en okontrollerad kraschande throw', async () => {
    const getOrganisation = jest
      .fn()
      .mockRejectedValue(new Error('oväntat nätverksfel'));
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record());
    expect(result.outcome).toBe('LOOKUP_ERROR');
    expect(result.errorMessage).toBe('oväntat nätverksfel');
  });

  it('namnjämförelse görs ENDAST för VERIFIED_BRF, aldrig för NOT_BRF/IDENTITY_CONFLICT', async () => {
    const getOrganisation = jest.fn().mockResolvedValue(
      org({
        name: 'Helt Annat Namn',
        raw: { organisationsform: { kod: 'EK' } },
      }),
    );
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record({ name: 'Brf Testexempel' }));
    expect(result.outcome).toBe('NOT_BRF');
    expect(result.nameComparison).toBeNull();
    expect(result.nameConflict).toBe(false);
  });

  it('flaggar nameConflict=true för VERIFIED_BRF med väsentligt avvikande namn (Cityhuset/Carlstenshus-fallet)', async () => {
    const getOrganisation = jest
      .fn()
      .mockResolvedValue(org({ name: 'Bostadsrättsföreningen Carlstenshus' }));
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(
      record({ name: 'Brf Cityhuset i Norrköping' }),
    );
    expect(result.outcome).toBe('VERIFIED_BRF');
    expect(result.nameComparison).toBe('NAME_CONFLICT');
    expect(result.nameConflict).toBe(true);
  });

  it('BRF-055B DEL 7: VERIFIED_BRF sparar Bolagsverkets registrerade korrespondensadress (street/postalCode/postalCity/careOf)', async () => {
    const getOrganisation = jest.fn().mockResolvedValue(
      org({
        street: 'Box 24016',
        postalCode: '40022',
        postalCity: 'GÖTEBORG',
        careOf: 'c/o Bredablick Förvaltning',
      }),
    );
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record());
    expect(result.outcome).toBe('VERIFIED_BRF');
    expect(result.bolagsverketStreet).toBe('Box 24016');
    expect(result.bolagsverketPostalCode).toBe('40022');
    expect(result.bolagsverketPostalCity).toBe('GÖTEBORG');
    expect(result.bolagsverketCareOf).toBe('c/o Bredablick Förvaltning');
  });

  it('BRF-055B DEL 7: NOT_BRF sparar också adressfälten (samma framgångsgren som VERIFIED_BRF)', async () => {
    const getOrganisation = jest.fn().mockResolvedValue(
      org({
        raw: { organisationsform: { kod: 'EK' } },
        street: 'Storgatan 1',
        postalCode: '43100',
        postalCity: 'MÖLNDAL',
      }),
    );
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record());
    expect(result.outcome).toBe('NOT_BRF');
    expect(result.bolagsverketStreet).toBe('Storgatan 1');
    expect(result.bolagsverketPostalCity).toBe('MÖLNDAL');
  });

  it('BRF-055B DEL 7: NOT_FOUND/LOOKUP_ERROR/NOT_VERIFIABLE lämnar samtliga adressfält null (ingen data att spara)', async () => {
    const notFoundService = new BolagsverketCandidateVerificationService(
      {
        getOrganisation: jest
          .fn()
          .mockRejectedValue(new BolagsverketApiError('NOT_FOUND', 'x')),
      },
      config,
    );
    const notFoundResult = await notFoundService.verify(record());
    expect(notFoundResult.outcome).toBe('NOT_FOUND');
    expect(notFoundResult.bolagsverketStreet).toBeNull();
    expect(notFoundResult.bolagsverketPostalCode).toBeNull();
    expect(notFoundResult.bolagsverketPostalCity).toBeNull();
    expect(notFoundResult.bolagsverketCareOf).toBeNull();

    const notVerifiableService = new BolagsverketCandidateVerificationService(
      { getOrganisation: jest.fn() },
      config,
    );
    const notVerifiableResult = await notVerifiableService.verify(
      record({ organisationNumber: null }),
    );
    expect(notVerifiableResult.bolagsverketPostalCity).toBeNull();

    const lookupErrorService = new BolagsverketCandidateVerificationService(
      null,
      null,
    );
    const lookupErrorResult = await lookupErrorService.verify(record());
    expect(lookupErrorResult.outcome).toBe('LOOKUP_ERROR');
    expect(lookupErrorResult.bolagsverketCareOf).toBeNull();
  });

  it('BRF-prefixvariation flaggas INTE som nameConflict', async () => {
    const getOrganisation = jest
      .fn()
      .mockResolvedValue(org({ name: 'Bostadsrättsföreningen Björnen' }));
    const service = new BolagsverketCandidateVerificationService(
      { getOrganisation },
      config,
    );
    const result = await service.verify(record({ name: 'HSB Brf Björnen' }));
    expect(result.outcome).toBe('VERIFIED_BRF');
    expect(result.nameConflict).toBe(false);
  });
});
