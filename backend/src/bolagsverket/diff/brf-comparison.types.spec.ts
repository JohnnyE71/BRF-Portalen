import { compareField } from './brf-comparison.types';

/**
 * Regressionstester (produktionsverifiering, Brf Antennen 757201-7684):
 * fältspecifik ekvivalensnormalisering för correspondencePostalCode/
 * correspondencePostalCity, medvetet INTE för name/correspondenceCareOf.
 */
describe('compareField - fältspecifik normalisering', () => {
  it('correspondencePostalCode: "851 04" vs "85104" => SAME (ignorerar whitespace)', () => {
    const result = compareField('correspondencePostalCode', '851 04', '85104');
    expect(result.status).toBe('SAME');
    // Originalvärdena ska fortfarande visas oförändrade (endast kant-trim).
    expect(result.localValue).toBe('851 04');
    expect(result.remoteValue).toBe('85104');
  });

  it('correspondencePostalCity: "Sundsvall" vs "SUNDSVALL" => SAME (skiftlägesokänsligt)', () => {
    const result = compareField(
      'correspondencePostalCity',
      'Sundsvall',
      'SUNDSVALL',
    );
    expect(result.status).toBe('SAME');
    expect(result.localValue).toBe('Sundsvall');
    expect(result.remoteValue).toBe('SUNDSVALL');
  });

  it('correspondencePostalCity: " Sundsvall " vs "SUNDSVALL" => SAME (trim + skiftläge)', () => {
    const result = compareField(
      'correspondencePostalCity',
      ' Sundsvall ',
      'SUNDSVALL',
    );
    expect(result.status).toBe('SAME');
    expect(result.localValue).toBe('Sundsvall');
    expect(result.remoteValue).toBe('SUNDSVALL');
  });

  it('name: "Brf Antennen" vs "Bostadsrättsföreningen Antennen" => fortfarande DIFFERENT (ingen fuzzy matchning)', () => {
    const result = compareField(
      'name',
      'Brf Antennen',
      'Bostadsrättsföreningen Antennen',
    );
    expect(result.status).toBe('DIFFERENT');
  });

  it('correspondenceCareOf: "SBC" vs "C/o Sveriges Bostadsrättscentrum" => fortfarande DIFFERENT (ingen organisationsnamn-expansion)', () => {
    const result = compareField(
      'correspondenceCareOf',
      'SBC',
      'C/o Sveriges Bostadsrättscentrum',
    );
    expect(result.status).toBe('DIFFERENT');
  });

  it('genuint olika postnummer förblir DIFFERENT (normaliseringen döljer inte riktiga skillnader)', () => {
    const result = compareField('correspondencePostalCode', '851 04', '412 00');
    expect(result.status).toBe('DIFFERENT');
  });

  it('genuint olika postort förblir DIFFERENT', () => {
    const result = compareField(
      'correspondencePostalCity',
      'Sundsvall',
      'Göteborg',
    );
    expect(result.status).toBe('DIFFERENT');
  });

  it('övriga fält (t.ex. registeredAt) påverkas inte - fortsatt exakt strängjämförelse', () => {
    const same = compareField('registeredAt', '1941-02-28', '1941-02-28');
    expect(same.status).toBe('SAME');
    const different = compareField('registeredAt', '1941-02-28', '1941-02-29');
    expect(different.status).toBe('DIFFERENT');
  });
});
