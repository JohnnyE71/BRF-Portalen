import {
  matchAgainstExistingBrf,
  ExistingBrfLookup,
} from './existing-brf-matcher';
import { PopulationRecordInput } from '../providers/population-provider.interface';

function record(
  overrides: Partial<PopulationRecordInput> = {},
): PopulationRecordInput {
  return {
    organisationNumber: '7696123456',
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

describe('matchAgainstExistingBrf', () => {
  const existingBrf: ExistingBrfLookup = {
    id: 'brf-1',
    name: 'Brf Testexempel',
    municipality: 'Partille',
  };

  it('ger NEW om organisationsnummer saknas helt', () => {
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: null }),
      new Map(),
      'Partille',
    );
    expect(result.kind).toBe('NEW');
  });

  it('ger NEW om organisationsnumret inte är 10 siffror efter normalisering', () => {
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '123' }),
      new Map(),
      'Partille',
    );
    expect(result.kind).toBe('NEW');
  });

  it('ger NEW om organisationsnumret inte finns bland befintliga BRF:er', () => {
    const existing = new Map([['7696123456', existingBrf]]);
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '7699999999' }),
      existing,
      'Partille',
    );
    expect(result.kind).toBe('NEW');
  });

  it('ger EXACT_MATCH för exakt organisationsnummer (rent format, samma kommun)', () => {
    const existing = new Map([['7696123456', existingBrf]]);
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '7696123456' }),
      existing,
      'Partille',
    );
    expect(result.kind).toBe('EXACT_MATCH');
    if (result.kind === 'EXACT_MATCH') expect(result.brf.id).toBe('brf-1');
  });

  it('normaliserar bindestreckat organisationsnummer till samma identitet som utan bindestreck', () => {
    const existing = new Map([['7696123456', existingBrf]]);
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '769612-3456' }),
      existing,
      'Partille',
    );
    expect(result.kind).toBe('EXACT_MATCH');
  });

  it('matchar oavsett vilket av de två formaten källan råkar leverera', () => {
    const existing = new Map([['7696123456', existingBrf]]);
    const withHyphen = matchAgainstExistingBrf(
      record({ organisationNumber: '769612-3456' }),
      existing,
      'Partille',
    );
    const withoutHyphen = matchAgainstExistingBrf(
      record({ organisationNumber: '7696123456' }),
      existing,
      'Partille',
    );
    expect(withHyphen.kind).toBe(withoutHyphen.kind);
  });

  it('ger IDENTITY_CONFLICT om samma organisationsnummer redan är registrerat på en ANNAN kommun', () => {
    const existing = new Map([['7696123456', existingBrf]]); // existingBrf.municipality = "Partille"
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '7696123456' }),
      existing,
      'Göteborg', // scope-kommunen skiljer sig från den befintliga BRF:ens kommun
    );
    expect(result.kind).toBe('IDENTITY_CONFLICT');
    if (result.kind === 'IDENTITY_CONFLICT') {
      expect(result.brf.id).toBe('brf-1');
      expect(result.reason).toContain('7696123456');
    }
  });

  it('EXACT_MATCH (inte konflikt) om befintlig BRF saknar registrerad kommun att jämföra mot', () => {
    const existing = new Map([
      [
        '7696123456',
        { id: 'brf-2', name: 'Brf Utan Kommun', municipality: null },
      ],
    ]);
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '7696123456' }),
      existing,
      'Göteborg',
    );
    expect(result.kind).toBe('EXACT_MATCH');
  });

  it('kommunjämförelsen är skiftlägesokänslig och whitespace-tolerant', () => {
    const existing = new Map([
      [
        '7696123456',
        { id: 'brf-3', name: 'Brf X', municipality: ' Partille ' },
      ],
    ]);
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '7696123456' }),
      existing,
      'partille',
    );
    expect(result.kind).toBe('EXACT_MATCH');
  });

  it('namnvariation ensam (utan org.nr-matchning) skapar aldrig en match - bara NEW', () => {
    // Källan har ETT annat organisationsnummer än den befintliga BRF:en, trots
    // liknande namn - fuzzy namn-matchning får ALDRIG ensam avgöra EXACT_MATCH.
    const existing = new Map([['7696123456', existingBrf]]);
    const result = matchAgainstExistingBrf(
      record({ organisationNumber: '7691112222', name: 'Brf Testexempel' }),
      existing,
      'Partille',
    );
    expect(result.kind).toBe('NEW');
  });
});
