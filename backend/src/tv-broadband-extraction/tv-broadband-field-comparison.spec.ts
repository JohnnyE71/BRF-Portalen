import {
  compareField,
  fieldComparisonRequiresConfirmation,
  FieldComparisonInput,
} from './tv-broadband-field-comparison';

/**
 * BRF-025C DEL 33 (#6/#7): DataQuality-skyddet är kärnan i hela sprinten -
 * dessa tester bevisar att ett VERIFIED-värde ALDRIG klassas som fritt att
 * skriva över, och att "nyare INFERRED" fortfarande kräver mänsklig review
 * (aldrig auto-skrivning).
 */

function base(
  overrides: Partial<FieldComparisonInput> = {},
): FieldComparisonInput {
  return {
    existingValue: null,
    existingDataQuality: null,
    existingSourceFiscalYear: null,
    proposedValue: 'Telia',
    newSourceFiscalYear: null,
    ...overrides,
  };
}

describe('compareField (BRF-025C DEL 9/10/11)', () => {
  it('NYTT_FALT: befintligt värde saknas helt', () => {
    expect(compareField(base({ existingValue: null }))).toBe('NYTT_FALT');
  });

  it('SAMMA_VARDE: identiska strängar (case-okänsligt)', () => {
    expect(
      compareField(base({ existingValue: 'telia', proposedValue: 'Telia' })),
    ).toBe('SAMMA_VARDE');
  });

  it('SAMMA_VARDE: identiska tal', () => {
    expect(
      compareField(
        base({
          existingValue: 100,
          proposedValue: 100,
          existingDataQuality: 'VERIFIED',
        }),
      ),
    ).toBe('SAMMA_VARDE');
  });

  it('DEL 10: VERIFIED befintligt + avvikande INFERRED-fynd -> SVAGARE_EVIDENS (ALDRIG auto-overwrite)', () => {
    const status = compareField(
      base({
        existingValue: 'Telia',
        existingDataQuality: 'VERIFIED',
        proposedValue: 'Sappa',
      }),
    );
    expect(status).toBe('SVAGARE_EVIDENS');
    expect(fieldComparisonRequiresConfirmation(status)).toBe(true);
  });

  it('DEL 11: befintligt INFERRED från äldre dokument + nytt fynd från nyare dokument -> STARKARE_NYARE_EVIDENS, men kräver ändå bekräftelse', () => {
    const status = compareField(
      base({
        existingValue: 'Telia',
        existingDataQuality: 'INFERRED',
        existingSourceFiscalYear: 2014,
        proposedValue: 'Sappa',
        newSourceFiscalYear: 2025,
      }),
    );
    expect(status).toBe('STARKARE_NYARE_EVIDENS');
    expect(fieldComparisonRequiresConfirmation(status)).toBe(true);
  });

  it('Avvikande värden, okänd relativ ålder -> generisk KONFLIKT', () => {
    const status = compareField(
      base({
        existingValue: 'Telia',
        existingDataQuality: 'INFERRED',
        proposedValue: 'Sappa',
      }),
    );
    expect(status).toBe('KONFLIKT');
    expect(fieldComparisonRequiresConfirmation(status)).toBe(true);
  });

  it('NYTT_FALT och SAMMA_VARDE kräver ALDRIG bekräftelse', () => {
    expect(fieldComparisonRequiresConfirmation('NYTT_FALT')).toBe(false);
    expect(fieldComparisonRequiresConfirmation('SAMMA_VARDE')).toBe(false);
  });

  it('Äldre nytt dokument än befintlig (icke-VERIFIED) källa -> generisk KONFLIKT, inte STARKARE_NYARE_EVIDENS', () => {
    const status = compareField(
      base({
        existingValue: 'Telia',
        existingDataQuality: 'INFERRED',
        existingSourceFiscalYear: 2023,
        proposedValue: 'Sappa',
        newSourceFiscalYear: 2014,
      }),
    );
    expect(status).toBe('KONFLIKT');
  });

  it('Booleska värden jämförs exakt', () => {
    expect(
      compareField(base({ existingValue: true, proposedValue: true })),
    ).toBe('SAMMA_VARDE');
    expect(
      compareField(
        base({
          existingValue: true,
          existingDataQuality: 'VERIFIED',
          proposedValue: false,
        }),
      ),
    ).toBe('SVAGARE_EVIDENS');
  });
});
