import { classifyContactFieldStatus } from './scb-contact-field-status';

describe('classifyContactFieldStatus', () => {
  it('BRF-023D DEL12: EMPTY om SCB-observationen saknar värde', () => {
    expect(
      classifyContactFieldStatus({
        normalizedValue: null,
        isInvalid: false,
        existingNormalizedValues: ['019213260'],
      }),
    ).toBe('EMPTY');
  });

  it('BRF-023D DEL12: INVALID tar företräde framför NEW/EXISTING', () => {
    expect(
      classifyContactFieldStatus({
        normalizedValue: 'inte-en-adress',
        isInvalid: true,
        existingNormalizedValues: [],
      }),
    ).toBe('INVALID');
  });

  it('BRF-023D DEL12: NEW när BRF:en inte har någon befintlig BRF_GENERAL-kontakt av detta slag', () => {
    expect(
      classifyContactFieldStatus({
        normalizedValue: '019213260',
        isInvalid: false,
        existingNormalizedValues: [],
      }),
    ).toBe('NEW');
  });

  it('BRF-023D DEL12: EXISTING när normaliserat värde exakt matchar en befintlig kontakt', () => {
    expect(
      classifyContactFieldStatus({
        normalizedValue: '019213260',
        isInvalid: false,
        existingNormalizedValues: ['019213260'],
      }),
    ).toBe('EXISTING');
  });

  it('BRF-023D DEL12: DIFFERENT_EXISTING_VALUE (inte "CONFLICT") när BRF:en redan har ett ANNAT värde av samma sort', () => {
    expect(
      classifyContactFieldStatus({
        normalizedValue: '070123456',
        isInvalid: false,
        existingNormalizedValues: ['019213260'],
      }),
    ).toBe('DIFFERENT_EXISTING_VALUE');
  });
});
