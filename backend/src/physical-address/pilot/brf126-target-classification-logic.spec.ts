import {
  classifyBlockingReason,
  GroupARow,
} from './brf126-target-classification-logic';

function row(overrides: Partial<GroupARow> = {}): GroupARow {
  return {
    id: 'brf-1',
    correspondenceCareOf: null,
    correspondenceStreet: null,
    correspondencePostalCode: null,
    correspondencePostalCity: null,
    municipality: 'Göteborg',
    paStatus: null,
    notes: null,
    ...overrides,
  };
}

describe('BRF-126: classifyBlockingReason()', () => {
  it('BOX: aldrig kontrollerad, boxadress', () => {
    expect(
      classifyBlockingReason(row({ correspondenceStreet: 'Box 1060' })),
    ).toBe('BOX');
  });

  it('CARE_OF: aldrig kontrollerad, c/o-fält', () => {
    expect(
      classifyBlockingReason(
        row({
          correspondenceCareOf: 'HSB',
          correspondenceStreet: 'Storgatan 1',
        }),
      ),
    ).toBe('CARE_OF');
  });

  it('MANAGER_ADDRESS: aldrig kontrollerad, förvaltarkod', () => {
    expect(
      classifyBlockingReason(
        row({ correspondenceStreet: 'Kundnummer: 1234, Storgatan 1' }),
      ),
    ).toBe('MANAGER_ADDRESS');
  });

  it('NO_LANTMATERIET_MATCH: aldrig kontrollerad, en i övrigt fysiskt formad adress', () => {
    expect(
      classifyBlockingReason(
        row({
          correspondenceStreet: 'Storgatan 1',
          correspondencePostalCode: '41101',
          correspondencePostalCity: 'Göteborg',
        }),
      ),
    ).toBe('NO_LANTMATERIET_MATCH');
  });

  it('PROPERTY_COLLISION: redan kontrollerad, notes nämner en annan redan VERIFIED förening', () => {
    expect(
      classifyBlockingReason(
        row({
          paStatus: 'CONFLICT',
          notes: [
            'Denna fastighet är redan VERIFIED för 1 annan/andra förening(ar).',
          ],
        }),
      ),
    ).toBe('PROPERTY_COLLISION');
  });

  it('SOURCE_CONFLICT: redan kontrollerad, notes nämner en avvikande verifierad adress', () => {
    expect(
      classifyBlockingReason(
        row({
          paStatus: 'CONFLICT',
          notes: [
            'En ny kontroll gav en AVVIKANDE verifierad adress jämfört med den redan lagrade.',
          ],
        }),
      ),
    ).toBe('SOURCE_CONFLICT');
  });

  it('SHARED_ADDRESS_RISK: redan kontrollerad, notes nämner en delad adress', () => {
    expect(
      classifyBlockingReason(
        row({
          paStatus: 'UNRESOLVED',
          notes: ['Adressen delas av 3 orelaterade föreningar - blockerad.'],
        }),
      ),
    ).toBe('SHARED_ADDRESS_RISK');
  });

  it('fallback per status utan matchande notes-text', () => {
    expect(
      classifyBlockingReason(row({ paStatus: 'CANDIDATE', notes: [] })),
    ).toBe('NO_LANTMATERIET_MATCH');
    expect(
      classifyBlockingReason(row({ paStatus: 'UNRESOLVED', notes: [] })),
    ).toBe('NO_LANTMATERIET_MATCH');
  });
});
