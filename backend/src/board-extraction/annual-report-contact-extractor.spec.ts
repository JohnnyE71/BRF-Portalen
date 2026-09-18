import { extractSharedBoardContacts } from './annual-report-contact-extractor';

describe('annual-report-contact-extractor (BRF-044 DEL 7)', () => {
  function contactsFrom(text: string, pageNumber = 1) {
    return extractSharedBoardContacts([{ pageNumber, text }]);
  }

  it('delad styrelse-e-post: "Styrelsen nås på styrelsen@brfexempel.se" -> BRF_GENERAL', () => {
    const contacts = contactsFrom(
      'Vid frågor kan styrelsen nås på styrelsen@brfexempel.se.',
    );
    expect(contacts).toEqual([
      expect.objectContaining({
        email: 'styrelsen@brfexempel.se',
        category: 'BRF_GENERAL',
        role: null,
      }),
    ]);
  });

  it('rollbaserad e-post: "ordforande@brf.se" -> BOARD_ROLE/ORDFORANDE', () => {
    const contacts = contactsFrom(
      'Styrelsens ordförande nås på ordforande@brf.se.',
    );
    expect(contacts).toEqual([
      expect.objectContaining({
        email: 'ordforande@brf.se',
        category: 'BOARD_ROLE',
        role: 'ORDFORANDE',
      }),
    ]);
  });

  it('delat styrelsetelefonnummer: "Styrelsen kan kontaktas på 031-123 45 67" -> BRF_GENERAL', () => {
    const contacts = contactsFrom(
      'Styrelsen kan kontaktas på 031-123 45 67 vardagar.',
    );
    expect(contacts).toEqual([
      expect.objectContaining({
        phone: '031-123 45 67',
        category: 'BRF_GENERAL',
        role: null,
      }),
    ]);
  });

  it('rollbaserat telefonnummer: "Kassören nås på 070-123 45 67" -> BOARD_ROLE/KASSOR', () => {
    const contacts = contactsFrom('Kassören nås på 070-123 45 67.');
    expect(contacts).toEqual([
      expect.objectContaining({
        phone: '070-123 45 67',
        category: 'BOARD_ROLE',
        role: 'KASSOR',
      }),
    ]);
  });

  it('sprintuppdragets exempel: "Ekonomisk förvaltning: Nabo, 010-xxx xx xx" ska ALDRIG bli styrelsens telefonnummer', () => {
    const contacts = contactsFrom(
      'Ekonomisk förvaltning: Nabo, 010-234 56 78.',
    );
    expect(contacts).toEqual([]);
  });

  it('HSB som förvaltare i samma mening som ett telefonnummer avvisas, även om "styrelsen" nämns i en ANNAN mening', () => {
    const contacts = contactsFrom(
      'Styrelsen har under året anlitat HSB som förvaltare. Vid frågor om förvaltningen, ring HSB på 031-999 88 77.',
    );
    expect(contacts).toEqual([]);
  });

  it('revisorns kontaktuppgift ska aldrig bli en styrelsekontakt', () => {
    const contacts = contactsFrom(
      'Revisor Göran Didriksson nås på revisor@exempel.se.',
    );
    expect(contacts).toEqual([]);
  });

  it('valberedningens kontaktuppgift ska aldrig bli en styrelsekontakt', () => {
    const contacts = contactsFrom(
      'Valberedningen nås på valberedning@brfexempel.se.',
    );
    expect(contacts).toEqual([]);
  });

  it('vaktmästarens/jourens telefonnummer ska aldrig bli en styrelsekontakt', () => {
    const contacts = contactsFrom(
      'Vid akuta fel, kontakta fastighetsskötarens jour på 08-555 44 33.',
    );
    expect(contacts).toEqual([]);
  });

  it('en e-postadress med ett personnamn i lokaldelen (utan rollord) klassificeras UNCLASSIFIED och avvisas', () => {
    const contacts = contactsFrom(
      'Styrelsen har under året bestått av flera medlemmar, kontakt anna.andersson@brfexempel.se.',
    );
    expect(contacts).toEqual([]);
  });

  it('mening utan e-post/telefon ger inget fynd', () => {
    const contacts = contactsFrom('Styrelsen har under året haft 6 möten.');
    expect(contacts).toEqual([]);
  });

  it('dedupliceras om samma adress förekommer flera gånger i dokumentet (t.ex. sidfot på varje sida)', () => {
    const pages = [
      { pageNumber: 1, text: 'Styrelsen nås på styrelsen@brfexempel.se.' },
      {
        pageNumber: 2,
        text: 'Kontakt: styrelsen nås på styrelsen@brfexempel.se.',
      },
    ];
    const contacts = extractSharedBoardContacts(pages);
    expect(contacts).toHaveLength(1);
    expect(contacts[0].pageNumber).toBe(1);
  });

  it('evidenstext innehåller hela meningen kontaktuppgiften kom ifrån', () => {
    const contacts = contactsFrom(
      'Vid frågor kan styrelsen nås på styrelsen@brfexempel.se.',
    );
    expect(contacts[0].evidenceText).toContain('styrelsen@brfexempel.se');
    expect(contacts[0].evidenceText.toLowerCase()).toContain(
      'styrelsen nås på',
    );
  });

  it('BRF-048 DEL 9: toppdomänen sväljer INTE in ett sammanhängande efterföljande ord', () => {
    const contacts = contactsFrom(
      'Vid frågor kan styrelsen nås på styrelsen@brfexempel.seKontakt oss gärna.',
    );
    expect(contacts[0].email).toBe('styrelsen@brfexempel.se');
  });
});
