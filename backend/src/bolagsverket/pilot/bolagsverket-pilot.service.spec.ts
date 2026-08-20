import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';
import {
  BrfForComparisonRow,
  PilotBrfReader,
} from './bolagsverket-pilot.service';
import {
  formatPilotReportAsMarkdown,
  runBolagsverketPilot,
} from './bolagsverket-pilot.service';

const LOCAL_BRF: BrfForComparisonRow = {
  id: 'brf-1',
  name: 'HSB Brf Kallkällan i Göteborg',
  organisationNumber: '757200-9186',
  municipality: 'Göteborg',
  correspondenceCareOf: null,
  correspondenceStreet: null,
  correspondencePostalCode: null,
  correspondencePostalCity: null,
  registeredAt: null,
  organisationForm: null,
  status: null,
  businessDescription: null,
};

function remoteOrg(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: '7572009186',
    rawOrganisationNumber: '7572009186',
    name: 'HSB Brf Kallkällan i Göteborg',
    organisationForm: null,
    status: null,
    registrationDate: null,
    careOf: null,
    street: null,
    postalCode: null,
    postalCity: null,
    municipality: 'Göteborg',
    businessDescription: null,
    raw: {},
    ...overrides,
  };
}

describe('runBolagsverketPilot', () => {
  it('markerar NO_LOCAL_MATCH när BRF:en inte finns lokalt - gör INGET Bolagsverket-anrop för den raden', async () => {
    const db: PilotBrfReader = {
      brf: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const getOrganisation = jest.fn();

    const report = await runBolagsverketPilot(
      db,
      { getOrganisation },
      ['999999-9999'],
      'test',
    );

    expect(report.rows[0].outcome).toBe('NO_LOCAL_MATCH');
    expect(getOrganisation).not.toHaveBeenCalled();
  });

  it('markerar COMPARED och bifogar en diff vid lyckad hämtning', async () => {
    const db: PilotBrfReader = {
      brf: { findUnique: jest.fn().mockResolvedValue(LOCAL_BRF) },
    };
    const getOrganisation = jest.fn().mockResolvedValue(remoteOrg());

    const report = await runBolagsverketPilot(
      db,
      { getOrganisation },
      ['757200-9186'],
      'test',
    );

    expect(report.rows[0].outcome).toBe('COMPARED');
    expect(report.rows[0].comparison?.identityConflict).toBe(false);
  });

  it('markerar BOLAGSVERKET_ERROR utan att avbryta resten av körningen', async () => {
    const db: PilotBrfReader = {
      brf: { findUnique: jest.fn().mockResolvedValue(LOCAL_BRF) },
    };
    const getOrganisation = jest
      .fn()
      .mockRejectedValueOnce(
        new BolagsverketApiError('NOT_FOUND', 'saknas', 404),
      )
      .mockResolvedValueOnce(remoteOrg());

    const report = await runBolagsverketPilot(
      db,
      { getOrganisation },
      ['757200-9186', '769609-5228'],
      'test',
    );

    expect(report.rows).toHaveLength(2);
    expect(report.rows[0].outcome).toBe('BOLAGSVERKET_ERROR');
    expect(report.rows[0].errorReason).toContain('NOT_FOUND');
    expect(report.rows[1].outcome).toBe('COMPARED');
  });

  it('bearbetar varje organisationsnummer isolerat, i den ordning de angavs', async () => {
    const findUnique = jest
      .fn()
      .mockResolvedValueOnce(LOCAL_BRF)
      .mockResolvedValueOnce(null);
    const db: PilotBrfReader = { brf: { findUnique } };
    const getOrganisation = jest.fn().mockResolvedValue(remoteOrg());

    const report = await runBolagsverketPilot(
      db,
      { getOrganisation },
      ['757200-9186', '999999-9999'],
      'test',
    );

    expect(report.rows.map((r) => r.outcome)).toEqual([
      'COMPARED',
      'NO_LOCAL_MATCH',
    ]);
  });

  it('resulterar aldrig i ett anrop till en skrivande metod (db-gränssnittet exponerar bara findUnique)', () => {
    // Typkontrollen av PilotBrfReader-gränssnittet (bara `brf.findUnique`)
    // är själva garantin här - detta test dokumenterar avsikten explicit.
    const db: PilotBrfReader = {
      brf: { findUnique: jest.fn().mockResolvedValue(LOCAL_BRF) },
    };
    expect(Object.keys(db.brf)).toEqual(['findUnique']);
  });
});

describe('formatPilotReportAsMarkdown', () => {
  it('producerar en Markdown-tabell med en rad per BRF', async () => {
    const report = await runBolagsverketPilot(
      { brf: { findUnique: jest.fn().mockResolvedValue(LOCAL_BRF) } },
      {
        getOrganisation: jest
          .fn()
          .mockResolvedValue(remoteOrg({ name: 'Annat namn' })),
      },
      ['757200-9186'],
      'test',
    );
    const markdown = formatPilotReportAsMarkdown(report);
    expect(markdown).toContain('| BRF | Org.nr |');
    expect(markdown).toContain('HSB Brf Kallkällan i Göteborg');
  });

  it('flaggar identitetskonflikt tydligt i tabellen', async () => {
    const report = await runBolagsverketPilot(
      { brf: { findUnique: jest.fn().mockResolvedValue(LOCAL_BRF) } },
      {
        getOrganisation: jest
          .fn()
          .mockResolvedValue(
            remoteOrg({ rawOrganisationNumber: '7696095228' }),
          ),
      },
      ['757200-9186'],
      'test',
    );
    const markdown = formatPilotReportAsMarkdown(report);
    expect(markdown).toContain('IDENTITETSKONFLIKT');
  });
});
