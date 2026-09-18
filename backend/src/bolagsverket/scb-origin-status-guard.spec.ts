import {
  isKnownScbOriginStatusText,
  KNOWN_SCB_ORIGIN_STATUS_TEXT,
} from './scb-origin-status-guard';

describe('isKnownScbOriginStatusText', () => {
  it('BRF-086: känner igen SCB:s "Är verksam" som ett känt SCB-ursprungsvärde', () => {
    expect(isKnownScbOriginStatusText('Är verksam')).toBe(true);
  });

  it('null är INTE ett känt SCB-ursprungsvärde (annan, redan hanterad betydelse)', () => {
    expect(isKnownScbOriginStatusText(null)).toBe(false);
  });

  it('en genuin, känd Bolagsverket-avregistreringstext är INTE ett SCB-ursprungsvärde', () => {
    expect(isKnownScbOriginStatusText('Konkurs')).toBe(false);
    expect(isKnownScbOriginStatusText('Likvidation')).toBe(false);
    expect(
      isKnownScbOriginStatusText('Ingen verksamhet de senaste tio åren'),
    ).toBe(false);
  });

  it('ett okänt, ej tidigare observerat värde tolkas KONSERVATIVT som Bolagsverket-text (returnerar false, gissar aldrig SCB-ursprung)', () => {
    expect(isKnownScbOriginStatusText('Ett helt nytt, aldrig sett värde')).toBe(
      false,
    );
  });

  it('allowlistan är smal och explicit (BRF-072B-mönstret)', () => {
    expect(KNOWN_SCB_ORIGIN_STATUS_TEXT.size).toBe(1);
  });
});
