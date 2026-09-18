import { classifyActivityFromLookup } from './activity-classification';
import { BolagsverketApiError } from './http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from './dto/bolagsverket-organisation.dto';

/**
 * BRF-078 DEL 36: ren enhetstestning av klassificeraren - inget
 * nätverksberoende (skiljs medvetet från de riktiga, dyra/rate-begränsade
 * Bolagsverket-anropen som körs via pilot-CLI:n).
 */
function org(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: '7696123456',
    rawOrganisationNumber: '7696123456',
    name: 'Brf Testexempel',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: null,
    careOf: null,
    street: null,
    postalCode: null,
    postalCity: null,
    municipality: null,
    businessDescription: null,
    raw: {},
    ...overrides,
  };
}

describe('BRF-078: classifyActivityFromLookup', () => {
  it('#1: raw status null (ingen avregistrering) -> ACTIVE/REGISTERED_ACTIVE', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: true,
      organisation: org({ status: null }),
    });
    expect(result.status).toBe('ACTIVE');
    expect(result.reason).toBe('REGISTERED_ACTIVE');
  });

  it('#2: officiell avregistreringsstatus "Konkurs" -> INACTIVE/DEREGISTERED_BANKRUPTCY', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: true,
      organisation: org({ status: 'Konkurs' }),
    });
    expect(result.status).toBe('INACTIVE');
    expect(result.reason).toBe('DEREGISTERED_BANKRUPTCY');
    expect(result.rawStatus).toBe('Konkurs');
  });

  it('#2b: "Ingen verksamhet de senaste tio åren" (verkligt observerat värde) -> INACTIVE/DEREGISTERED_TERMINATED', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: true,
      organisation: org({ status: 'Ingen verksamhet de senaste tio åren' }),
    });
    expect(result.status).toBe('INACTIVE');
    expect(result.reason).toBe('DEREGISTERED_TERMINATED');
  });

  it('#2c: en ej tidigare observerad avregistreringstext -> INACTIVE/DEREGISTERED_OTHER, texten bevaras ärligt (gissar aldrig en bucket)', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: true,
      organisation: org({ status: 'Något helt nytt skäl' }),
    });
    expect(result.status).toBe('INACTIVE');
    expect(result.reason).toBe('DEREGISTERED_OTHER');
    expect(result.rawStatus).toBe('Något helt nytt skäl');
  });

  it('#3: NOT_FOUND -> UNCERTAIN/STATUS_MISSING (Bolagsverket har ingen post alls)', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: false,
      error: new BolagsverketApiError('NOT_FOUND', 'ingen träff'),
    });
    expect(result.status).toBe('UNCERTAIN');
    expect(result.reason).toBe('STATUS_MISSING');
  });

  it('#3b: UNEXPECTED_RESPONSE -> UNCERTAIN/STATUS_UNCLEAR', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: false,
      error: new BolagsverketApiError('UNEXPECTED_RESPONSE', 'oväntat svar'),
    });
    expect(result.status).toBe('UNCERTAIN');
    expect(result.reason).toBe('STATUS_UNCLEAR');
  });

  it('nätverks-/serverfel (TIMEOUT/NETWORK_ERROR/SERVER_ERROR/RATE_LIMITED) -> FETCH_ERROR, ALDRIG UNCERTAIN eller ACTIVE', () => {
    for (const reason of [
      'TIMEOUT',
      'NETWORK_ERROR',
      'SERVER_ERROR',
      'RATE_LIMITED',
      'AUTH_FAILED',
    ] as const) {
      const result = classifyActivityFromLookup('7696123456', {
        ok: false,
        error: new BolagsverketApiError(reason, 'tekniskt fel'),
      });
      expect(result.status).toBe('FETCH_ERROR');
    }
  });

  it('#4/#9: rawOrganisationNumber avviker från det efterfrågade org.nr -> IDENTITY_CONFLICT, ALDRIG en aktivitetsklassificering (org.nr är primär identitet)', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: true,
      organisation: org({ rawOrganisationNumber: '5560000000', status: null }),
    });
    expect(result.status).toBe('IDENTITY_CONFLICT');
    expect(result.reason).toBe('IDENTITY_MISMATCH');
  });

  it('#9: identitetskontrollen normaliserar bägge sidor (bindestreck/mellanslag spelar ingen roll)', () => {
    const result = classifyActivityFromLookup('769612-3456', {
      ok: true,
      organisation: org({ rawOrganisationNumber: '7696123456', status: null }),
    });
    expect(result.status).toBe('ACTIVE');
  });

  it('rawOrganisationNumber=null (fältet gick inte att läsa ur svaret) -> ingen identitetskonflikt antas, faller igenom till normal statusklassificering', () => {
    const result = classifyActivityFromLookup('7696123456', {
      ok: true,
      organisation: org({ rawOrganisationNumber: null, status: null }),
    });
    expect(result.status).toBe('ACTIVE');
  });
});
