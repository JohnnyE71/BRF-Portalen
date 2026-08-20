import { normalizeMunicipalityName } from './municipality-normalize';

describe('normalizeMunicipalityName (BRF-019H DEL 2/14)', () => {
  it('versaliserar en gemen kommun korrekt', () => {
    expect(normalizeMunicipalityName('mölndal')).toBe('Mölndal');
  });

  it('gör om VERSALER till korrekt Titel Case', () => {
    expect(normalizeMunicipalityName('GÖTEBORG')).toBe('Göteborg');
  });

  it('trimmar ledande/efterföljande mellanslag', () => {
    expect(normalizeMunicipalityName('  Partille  ')).toBe('Partille');
  });

  it('bevarar redan korrekt casing oförändrad', () => {
    expect(normalizeMunicipalityName('Partille')).toBe('Partille');
    expect(normalizeMunicipalityName('Mölndal')).toBe('Mölndal');
  });

  it('hanterar flerordskommuner - varje ord versaliseras separat', () => {
    expect(normalizeMunicipalityName('upplands väsby')).toBe('Upplands Väsby');
  });

  it('hanterar bindestreck-kommuner - varje segment versaliseras separat', () => {
    expect(normalizeMunicipalityName('malung-sälen')).toBe('Malung-Sälen');
  });

  it('slår ihop flera interna mellanslag till ett', () => {
    expect(normalizeMunicipalityName('mölndal   kommun')).toBe(
      'Mölndal Kommun',
    );
  });

  it('ändrar ALDRIG bokstäver/stavning - ingen fuzzy-korrigering', () => {
    // "Mlndal" är felstavat, men funktionen ska INTE gissa "Mölndal" -
    // det vore en fuzzy-korrigering som kan peka på fel kommun.
    expect(normalizeMunicipalityName('mlndal')).toBe('Mlndal');
  });
});
