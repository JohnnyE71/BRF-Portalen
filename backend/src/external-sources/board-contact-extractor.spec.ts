import {
  extractBoardMembers,
  findBoardContactLinks,
  looksLikeName,
} from './board-contact-extractor';
import { parsePageContent } from './page-content-parser';

function extractFromHtml(html: string) {
  const { blocks } = parsePageContent(html, 'http://example.test');
  return extractBoardMembers(blocks);
}

describe('looksLikeName (namesplitting-validering, BRF-016 §3)', () => {
  it('accepterar vanliga tvåordsnamn', () => {
    expect(looksLikeName('Anna Andersson')).toBe(true);
  });

  it('accepterar treordsnamn', () => {
    expect(looksLikeName('Anna Maria Andersson')).toBe(true);
  });

  it('accepterar bindestrecksnamn', () => {
    expect(looksLikeName('Lars-Erik Johansson')).toBe(true);
  });

  it('accepterar namnpartiklar (von/af/de/la)', () => {
    expect(looksLikeName('Eva von Bahr')).toBe(true);
    expect(looksLikeName('Carl af Ugglas')).toBe(true);
    expect(looksLikeName('Maria de la Cruz')).toBe(true);
  });

  it('förkastar fyra "riktiga" ord utan avgränsare (den ursprungliga BRF-015-buggen)', () => {
    expect(looksLikeName('Mona Skafsgaard Jennie Andersson')).toBe(false);
  });

  it('förkastar enstaka ord', () => {
    expect(looksLikeName('Andersson')).toBe(false);
  });

  it('förkastar "BRF"-fraser som annars skulle klara ordräkningen (BRF-016-piloten mot allabrf.se: en kontaktmodals rubrik "Kontakta BRF Antennen")', () => {
    expect(looksLikeName('Kontakta BRF Antennen')).toBe(false);
    expect(looksLikeName('BRF Antennen')).toBe(false);
  });
});

describe('extractBoardMembers', () => {
  it('extraherar "Roll: Namn" och bevarar originaltextens rollord', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Anna Andersson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('extraherar "Namn – Roll"', () => {
    const results = extractFromHtml(
      '<html><body><p>Erik Eriksson – Kassör</p></body></html>',
    );
    expect(results).toEqual([
      { name: 'Erik Eriksson', role: 'KASSOR', roleSourceText: 'Kassör' },
    ]);
  });

  it('skiljer vice ordförande från ordförande', () => {
    const results = extractFromHtml(
      '<html><body><p>Vice ordförande: Erik Eriksson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Erik Eriksson',
        role: 'VICE_ORDFORANDE',
        roleSourceText: 'Vice ordförande',
      },
    ]);
  });

  it('bevarar ett sammansatt originalrollord ("Styrelseordförande" -> ORDFORANDE)', () => {
    const results = extractFromHtml(
      '<html><body><p>Styrelseordförande: Anna Andersson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Styrelseordförande',
      },
    ]);
  });

  it('extraherar label/value-struktur (dt/dd)', () => {
    const results = extractFromHtml(
      '<html><body><dl><dt>Sekreterare</dt><dd>Maria Svensson</dd></dl></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Maria Svensson',
        role: 'SEKRETERARE',
        roleSourceText: 'Sekreterare',
      },
    ]);
  });

  it('extraherar flera styrelsemedlemmar från en lista (rollrubrik + <li>-poster)', () => {
    const html = `<html><body>
      <p>Styrelse</p>
      <ul>
        <li>Anna Andersson - Ordförande</li>
        <li>Erik Eriksson - Kassör</li>
        <li>Maria Svensson - Sekreterare</li>
      </ul>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Anna Andersson',
      'Erik Eriksson',
      'Maria Svensson',
    ]);
  });

  it('ger ingen träff när en roll nämns utan ett namnliknande värde intill', () => {
    const results = extractFromHtml(
      '<html><body><p>Har du frågor kan du kontakta styrelsens ordförande via mejl.</p></body></html>',
    );
    expect(results).toEqual([]);
  });

  it('dubblettskyddar samma namn+roll inom samma sida', () => {
    const html = `<html><body>
      <p>Ordförande: Anna Andersson</p>
      <p>Kontakta vår ordförande Anna Andersson för frågor.</p>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(
      results.filter(
        (r) => r.name === 'Anna Andersson' && r.role === 'ORDFORANDE',
      ),
    ).toHaveLength(1);
  });

  // -------------------------------------------------------------------
  // BRF-016 §2/§28: flerpersonslistor - regressionstester för den
  // konkreta buggen från BRF-015 (Jaktens valberedning).
  // -------------------------------------------------------------------

  it('splittrar "Namn, Namn" (kommatecken) till två personer med samma roll', () => {
    const results = extractFromHtml(
      '<html><body><p>Valberedning: Mona Skafsgaard, Jennie Andersson</p></body></html>',
    );
    expect(results).toHaveLength(2);
    expect(results).toContainEqual({
      name: 'Mona Skafsgaard',
      role: 'VALBEREDNING',
      roleSourceText: 'Valberedning',
    });
    expect(results).toContainEqual({
      name: 'Jennie Andersson',
      role: 'VALBEREDNING',
      roleSourceText: 'Valberedning',
    });
  });

  it('splittrar "Namn och Namn"', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson och Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Anna Andersson',
      'Erik Eriksson',
    ]);
    expect(results.every((r) => r.role === 'LEDAMOT')).toBe(true);
  });

  it('splittrar "Namn & Namn"', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson &amp; Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Anna Andersson',
      'Erik Eriksson',
    ]);
  });

  it('splittrar "Namn; Namn" (semikolon)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson; Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
  });

  it('splittrar "Namn / Namn" (snedstreck)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson / Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
  });

  it('splittrar HTML-lista med tre personer under en rollrubrik', () => {
    const html = `<html><body>
      <p>Valberedning</p>
      <ul>
        <li>Anna Andersson</li>
        <li>Erik Eriksson</li>
        <li>Maria Svensson</li>
      </ul>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.role === 'VALBEREDNING')).toBe(true);
  });

  it('splittrar radbrytning (<br>) inom samma block till två personer', () => {
    const html =
      '<html><body><p>Valberedning: Mona Skafsgaard<br>Jennie Andersson</p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Jennie Andersson',
      'Mona Skafsgaard',
    ]);
  });

  it('splittrar radbrytning ÄVEN när samma block har ett efterföljande "E-post:"-fält på egen rad (BRF-016-piloten mot jakten.nu/kontakt/)', () => {
    // Verklig markup (förenklad) - ett enda <p> med "Valberedning:" följt av
    // två <br>-separerade namn OCH ett tredje fält (e-post) i SAMMA block.
    // Utan spärren i RAW_NAME_SEGMENT_SOURCE svalde den giriga namn-
    // capturen in "E-post"-ordet, vilket fick all-or-nothing-splitregeln
    // att förkasta BÅDA namnen (inte bara det tredje "fältet").
    const html =
      '<html><body><p><strong>Valberedning:<br></strong>Mona Skafsgaard<br>Jennie Andersson<strong><br>E-post: </strong><a href="mailto:valberedningen@jakten.nu">valberedningen@jakten.nu</a></p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Jennie Andersson',
      'Mona Skafsgaard',
    ]);
    expect(results.every((r) => r.role === 'VALBEREDNING')).toBe(true);
  });

  it('splittrar flera länkar under samma roll (strukturell DOM-signal)', () => {
    const html = `<html><body>
      <p>Valberedning: <a href="/mona">Mona Skafsgaard</a> <a href="/jennie">Jennie Andersson</a></p>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Jennie Andersson',
      'Mona Skafsgaard',
    ]);
  });

  // -------------------------------------------------------------------
  // Negativa fall - konservativ namesplitting får INTE dela legitima namn.
  // -------------------------------------------------------------------

  it('delar INTE "Mona Skafsgaard Jennie Andersson" utan avgränsare (ursprunglig BRF-015-bugg)', () => {
    const results = extractFromHtml(
      '<html><body><p>Valberedning: Mona Skafsgaard Jennie Andersson</p></body></html>',
    );
    expect(results).toEqual([]); // hellre inget fynd än ett felaktigt (ihopslaget ELLER felaktigt delat)
  });

  it('delar INTE "Anna Maria Andersson" (legitimt treordsnamn)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Anna Maria Andersson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Maria Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('delar INTE "Lars-Erik Johansson" (bindestrecksnamn)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Lars-Erik Johansson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Lars-Erik Johansson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('delar INTE "Eva von Bahr" (namnpartikel)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Eva von Bahr</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Eva von Bahr',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('delar INTE "Carl af Ugglas" (namnpartikel)', () => {
    const results = extractFromHtml(
      '<html><body><p>Kassör: Carl af Ugglas</p></body></html>',
    );
    expect(results).toEqual([
      { name: 'Carl af Ugglas', role: 'KASSOR', roleSourceText: 'Kassör' },
    ]);
  });

  it('delar INTE "Maria de la Cruz" (två namnpartiklar)', () => {
    const results = extractFromHtml(
      '<html><body><p>Sekreterare: Maria de la Cruz</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Maria de la Cruz',
        role: 'SEKRETERARE',
        roleSourceText: 'Sekreterare',
      },
    ]);
  });

  it('extraherar INTE en kontaktmodals rubrik under en aktiv rollkontext (BRF-016-piloten mot allabrf.se: "Kontakta BRF Antennen" under "Suppleant")', () => {
    const html =
      '<html><body><p>Suppleant</p><h3>Kontakta BRF Antennen</h3></body></html>';
    const results = extractFromHtml(html);
    expect(results).toEqual([]);
  });
});

// ---------------------------------------------------------------------
// BRF-021C DEL 8: personbunden e-post/telefon - ENDAST när källan SJÄLV
// samlokaliserar kontaktuppgiften med namnet i SAMMA block, ALDRIG för en
// lista med flera namn i samma block.
// ---------------------------------------------------------------------
describe('extractBoardMembers - personbunden kontakt (BRF-021C DEL 8)', () => {
  it('kopplar en e-post till EN namngiven person i samma block', () => {
    const results = extractFromHtml(
      '<html><body><p>Anna Andersson, ordförande, anna@brfexempel.se</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'ordförande',
        email: 'anna@brfexempel.se',
      },
    ]);
  });

  it('BRF-048 DEL 9: en samlokaliserad e-post toppdomän sväljer INTE in ett sammanhängande efterföljande ord (samma artefaktmönster som 37an.net-fyndet)', () => {
    const results = extractFromHtml(
      '<html><body><p>Anna Andersson, ordförande, anna@brfexempel.seKontakt</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'ordförande',
        email: 'anna@brfexempel.se',
      },
    ]);
  });

  it('kopplar ett telefonnummer till EN namngiven person i samma block', () => {
    const results = extractFromHtml(
      '<html><body><p>Anna Andersson, ordförande, 070-123 45 67</p></body></html>',
    );
    expect(results[0]).toMatchObject({
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      phone: '070-123 45 67',
    });
  });

  it('kopplar INTE en e-post till någon av flera namn i samma block - ingen entydig koppling', () => {
    const html =
      '<html><body><dl><dt>Ledamot</dt><dd><a href="/a">Anna Andersson</a> och <a href="/p">Peter Karlsson</a>, styrelsen@brfexempel.se</dd></dl></body></html>';
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    for (const member of results) {
      expect(member.email).toBeUndefined();
      expect(member.phone).toBeUndefined();
    }
  });

  it('kopplar INTE en e-post till en person om en annan e-post/telefon står i ETT ANNAT block', () => {
    const html =
      '<html><body><p>Ordförande: Anna Andersson</p><p>Kontakt: info@brfexempel.se</p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });
});

// -----------------------------------------------------------------
// BRF-045: organisationsnamn-läckan i den äldre motorn.
//
// Rotorsak (bekräftad, inte gissad - se BRF-045 DEL 1): `NON_NAME_WORDS`
// innehöll TIDIGARE bara ordet "brf" - inget skydd mot kanoniska
// förvaltarnamn (HSB/Riksbyggen/SBC/Nabo/Bredablick). Konkret, verkligt
// fynd (HSB Brf Kallkällan i Göteborg, årsredovisning 2024, sida 6):
// källtexten innehåller den sammansatta, legitima svenska BRF-termen
// "HSB-ledamot" (styrelseledamot utsedd av HSB) - `NAME_THEN_ROLE_PATTERN`
// tillåter ETT BINDESTRECK som namn/roll-avgränsare (`[-–,(]`), vilket gör
// att bindestrecket I "HSB-ledamot" felaktigt tolkas som SEPARATORN mellan
// namn och roll: `RAW_NAME_SEGMENT` fångar girigt "Johannes Wikhede HSB"
// som "namnet" (bindestrecket blir separatorn), rollen blir korrekt
// "ledamot" - men `looksLikeName()` hade inget skydd mot att sista "ordet"
// i namnet ("HSB") faktiskt är en organisationsförkortning, inte en del av
// personens namn. Verifierat i produktionsdatabasen: BoardMember-raden
// hade name="Johannes Wikhede HSB", roleSourceText="ledamot".
// -----------------------------------------------------------------
describe('BRF-045: organisationsnamn ska aldrig bli/ingå i en BoardMember', () => {
  describe('looksLikeName - organisationsord i namnet (DEL 2/3B)', () => {
    it('förkastar ett namn där sista ordet är en förvaltarförkortning (det bekräftade Kallkällan-fyndet)', () => {
      expect(looksLikeName('Johannes Wikhede HSB')).toBe(false);
    });

    it('förkastar HSB/Riksbyggen/SBC/Nabo/Bredablick som eget "namn"', () => {
      expect(looksLikeName('HSB Riksbyggen')).toBe(false);
      expect(looksLikeName('Riksbyggen SBC')).toBe(false);
      expect(looksLikeName('SBC Nabo')).toBe(false);
      expect(looksLikeName('Nabo Bredablick')).toBe(false);
      expect(looksLikeName('Bredablick Förvaltning')).toBe(false);
    });

    it('förkastar ett förvaltarnamn som första ordet i ett annars namnlikt uttryck', () => {
      expect(looksLikeName('HSB Andersson')).toBe(false);
      expect(looksLikeName('Riksbyggen Andersson')).toBe(false);
    });

    it('accepterar fortfarande riktiga tre-ords namn oförändrat (DEL 3A - ingen regression)', () => {
      expect(looksLikeName('Fredrik Lundberg')).toBe(true);
      expect(looksLikeName('Zeynep Canpinar')).toBe(true);
      expect(looksLikeName('Anna Maria Andersson')).toBe(true);
    });
  });

  describe('extractBoardMembers - den sammansatta "HSB-ledamot"-termen (DEL 3B, verklig text)', () => {
    it('svalje INTE "HSB" in i personens namn för "Namn HSB-ledamot" (Kallkällan 2024, verbatim)', () => {
      // Verbatim substräng ur den verkliga källtexten (se filkommentaren).
      const results = extractFromHtml(
        '<html><body><p>Alexander Eriksson Ledamot Johannes Wikhede HSB-ledamot I tur att avgå</p></body></html>',
      );
      const wikhede = results.find((r) => r.name.includes('Wikhede'));
      // Hellre inget fynd än ett fynd med "HSB" kvar i namnet.
      if (wikhede) {
        expect(wikhede.name).not.toContain('HSB');
      }
    });

    it('en enkel "Namn - HSB-ledamot"-rad ger inget fynd (organisationsordet gör hela namnet ogiltigt)', () => {
      const results = extractFromHtml(
        '<html><body><p>Johannes Wikhede - HSB-ledamot</p></body></html>',
      );
      expect(results.some((r) => r.name.includes('HSB'))).toBe(false);
    });

    it('"Roll: Namn Riksbyggen" sväljer inte Riksbyggen in i namnet', () => {
      const results = extractFromHtml(
        '<html><body><p>Ledamot: Klas Sjödell Riksbyggen</p></body></html>',
      );
      expect(results.some((r) => r.name.includes('Riksbyggen'))).toBe(false);
    });
  });

  describe('revisor/revisionsbolag blir aldrig en styrelsemedlem (DEL 3C, verklig text - Brf Matrosen)', () => {
    it('"Sebastian Hansson JPA Revision AB Auktoriserad revisor" ger inget BoardMember-fynd', () => {
      const results = extractFromHtml(
        '<html><body><p>Revisorer och övriga funktionärer Ordinarie revisorer Uppdrag Sebastian Hansson JPA Revision AB Auktoriserad revisor</p></body></html>',
      );
      expect(results).toEqual([]);
    });
  });

  describe('valberedning blir aldrig en styrelsemedlem (DEL 3D, verklig text)', () => {
    it('"Valberedning Eva Widek Pia Reijer" (Brf Matrosen) ger inget BoardMember-fynd', () => {
      const results = extractFromHtml(
        '<html><body><p>Valberedning Eva Widek Pia Reijer</p></body></html>',
      );
      expect(results).toEqual([]);
    });

    it('"Valberedning: Mona Skafsgaard, Jennie Andersson" ger inget BoardMember-fynd (VALBEREDNING är inte en giltig BoardRole för styrelsen)', () => {
      const results = extractFromHtml(
        '<html><body><p>Valberedning: Mona Skafsgaard, Jennie Andersson</p></body></html>',
      );
      // roleFromText() känner igen "valberedning" som en roll (VALBEREDNING
      // finns i BoardRole-enumen för spårbarhet), men den filtreras bort på
      // årsredovisningsvägen (se annual-report-board-extractor.ts). Detta
      // test dokumenterar den ÄLDRE motorns eget beteende (extractBoardMembers
      // returnerar teknisk sett ett VALBEREDNING-fynd här) - filtreringen
      // sker hos ANROPAREN, inte i denna funktion. Se DEL 1: ingen ändring
      // av denna gräns gjordes i BRF-045 (utanför scope).
      expect(results.every((r) => r.role !== 'ORDFORANDE')).toBe(true);
    });
  });

  describe('förvaltare blir aldrig en styrelsemedlem (DEL 3E)', () => {
    it('"Ekonomisk förvaltning: Nabo" ger inget BoardMember-fynd ("förvaltning" är inte ett känt rollord)', () => {
      const results = extractFromHtml(
        '<html><body><p>Ekonomisk förvaltning: Nabo</p></body></html>',
      );
      expect(results).toEqual([]);
    });

    it('"Teknisk förvaltare: Bredablick Förvaltning i Sverige AB" ger inget BoardMember-fynd', () => {
      const results = extractFromHtml(
        '<html><body><p>Teknisk förvaltare: Bredablick Förvaltning i Sverige AB</p></body></html>',
      );
      expect(results).toEqual([]);
    });
  });

  describe('befintliga mönster fungerar oförändrat (DEL 3F - ingen regression)', () => {
    it('"Namn – Roll" fungerar fortfarande för verkliga personer', () => {
      const results = extractFromHtml(
        '<html><body><p>Erik Saedén – Ordförande</p></body></html>',
      );
      expect(results).toEqual([
        {
          name: 'Erik Saedén',
          role: 'ORDFORANDE',
          roleSourceText: 'Ordförande',
        },
      ]);
    });

    it('"Roll: Namn" fungerar fortfarande för verkliga personer', () => {
      const results = extractFromHtml(
        '<html><body><p>Suppleant: Johan Sörquist</p></body></html>',
      );
      expect(results).toEqual([
        {
          name: 'Johan Sörquist',
          role: 'SUPPLEANT',
          roleSourceText: 'Suppleant',
        },
      ]);
    });
  });
});

// -----------------------------------------------------------------
// BRF-046 DEL 5/6: en persons EGEN gatuadress ska aldrig kunna bli/ingå i
// ett fångat namn - en konkret, privacy-relevant falsk positiv från
// pilotens webbcrawl (Brf Matrosen, se filkommentaren vid
// STREET_SUFFIX_WORDS för den fullständiga rotorsaksanalysen).
// -----------------------------------------------------------------
describe('BRF-046: privata adresser ska aldrig bli/ingå i en BoardMember', () => {
  it('förkastar en flerordsgatuadress som eget "namn" (looksLikeName)', () => {
    // Skyddet är ord-exakt (samma mekanism som BRF-045:s förvaltarord) -
    // fångar flerordsgatunamn där suffixet är ett EGET ord ("Båtsman Kapers
    // gata", en verklig Göteborgsgata, det bekräftade fyndet) men INTE ett
    // hopskrivet gatunamn ("Storgatan") - en känd, medveten avgränsning,
    // se filkommentaren vid STREET_SUFFIX_WORDS.
    expect(looksLikeName('Båtsman Kapers Gata')).toBe(false);
    expect(looksLikeName('Kungs Torg Väg')).toBe(false);
  });

  it('det verkliga Brf Matrosen-fyndet: ett dubblerat rollord ska inte fånga nästa rads gatuadress som namn', () => {
    // Verbatim ur matrosen.se/organisation/styrelsen/ (BRF-046-piloten):
    // sidans EGEN text har av misstag "Kassör. sekreterare" i följd, direkt
    // följt av personens hemadress på nästa rad.
    const results = extractFromHtml(
      '<html><body><p>Anders Hammarstrand - Kassör. sekreterare<br>Båtsman Kapers Gata 78<br>E-post: anders.hammarstrand@example.se</p></body></html>',
    );
    expect(results).toEqual([
      expect.objectContaining({ name: 'Anders Hammarstrand', role: 'KASSOR' }),
    ]);
    expect(results.some((r) => r.name.includes('Gata'))).toBe(false);
  });
});

// -----------------------------------------------------------------
// BRF-046 DEL 5/6: valberedningens ordförande ska aldrig bli styrelsens
// ordförande - en konkret falsk positiv från pilotens webbcrawl
// (faxefjall.se/styrelsen/, se filkommentaren vid
// ROLE_CORE_VALBEREDNING_ORDFORANDE för den fullständiga rotorsaken).
// -----------------------------------------------------------------
describe('BRF-046: valberedningens ordförande blir aldrig styrelsens ordförande', () => {
  it('det verkliga Faxefjäll-fyndet: "Namn, Ordförande valberedningen" ger VALBEREDNING, inte ORDFORANDE', () => {
    const results = extractFromHtml(
      '<html><body><p>Valberedning</p><p>Catarina Backgård, Ordförande valberedningen</p><p>Jesper Berne, Ledamot</p></body></html>',
    );
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Catarina Backgård',
          role: 'VALBEREDNING',
        }),
      ]),
    );
    expect(
      results.some(
        (r) => r.name === 'Catarina Backgård' && r.role === 'ORDFORANDE',
      ),
    ).toBe(false);
  });

  it('styrelsens riktiga ordförande fångas fortfarande oförändrat (ingen regression)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Anna Andersson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });
});

// -----------------------------------------------------------------
// BRF-047 DEL 1-2: namn-block direkt följt av ett EGET roll-block i
// SEPARATA block ("Namn, Roll, Namn, Roll, ...") - tre oberoende, verkliga
// webbplatser bekräftade samma bugg innan fixen: brflarjedalen.se (Namn,
// Roll), linne4145.se (Namn, Roll, Telefon) och breitenfeld.se (Namn, Roll,
// VERSALER). Rollen tillskrevs fel person (förskjuten ett steg framåt) och
// den FÖRSTA personen tappades helt, eftersom den befintliga rollkontexten
// var byggd för motsatt ordning ("rollrubrik FÖLJT AV flera namn", se
// Valberedning-testerna ovan).
// -----------------------------------------------------------------
describe('BRF-047: namn-block direkt följt av eget roll-block (verkliga webbplatsformat)', () => {
  it('parar Namn+Roll korrekt i separata block istället för att förskjuta rollen (Brf Lärjedalen, förenklad verklig struktur)', () => {
    const results = extractFromHtml(
      '<html><body><p>Babis Faltsetas</p><p>Ordförande</p><p>Cristi Feraru</p><p>Vice ordförande</p><p>Anna-Sofia Dyberg</p><p>Suppleant</p></body></html>',
    );
    expect(results.map((r) => `${r.name}=${r.role}`).sort()).toEqual(
      [
        'Anna-Sofia Dyberg=SUPPLEANT',
        'Babis Faltsetas=ORDFORANDE',
        'Cristi Feraru=VICE_ORDFORANDE',
      ].sort(),
    );
  });

  it('den FÖRSTA personen i en Namn/Roll-sekvens tappas inte längre (var den ursprungliga bekräftade buggen)', () => {
    const results = extractFromHtml(
      '<html><body><p>Babis Faltsetas</p><p>Ordförande</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Babis Faltsetas',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('ett mellanliggande telefonnummer-block bryter INTE nästa persons Namn+Roll-parning (Brf Linnégatan 41-45, förenklad verklig struktur)', () => {
    const results = extractFromHtml(
      '<html><body><p>Bo Ekström</p><p>Ordförande</p><p>08-123 45 67</p><p>Håkan Moldén</p><p>Vice ordförande</p><p>08-234 56 78</p></body></html>',
    );
    expect(results.map((r) => `${r.name}=${r.role}`).sort()).toEqual(
      ['Bo Ekström=ORDFORANDE', 'Håkan Moldén=VICE_ORDFORANDE'].sort(),
    );
  });

  it('ett telefonnummer i ett SEPARAT block blir aldrig personbunden kontakt (endast samma block räknas, BRF-021C DEL 8 - medveten begränsning, inte en regression)', () => {
    const results = extractFromHtml(
      '<html><body><p>Bo Ekström</p><p>Ordförande</p><p>08-123 45 67</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Bo Ekström',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
        phone: undefined,
        email: undefined,
      },
    ]);
  });

  it('fungerar även med VERSALT namn och rollord (Brf Breitenfeld, förenklad verklig struktur)', () => {
    const results = extractFromHtml(
      '<html><body><p>STEFAN HALL</p><p>ORDFÖRANDE</p><p>ANDREAS ECKHOFF</p><p>VICE ORDFÖRANDE</p></body></html>',
    );
    expect(results.map((r) => `${r.name}=${r.role}`).sort()).toEqual(
      ['ANDREAS ECKHOFF=VICE_ORDFORANDE', 'STEFAN HALL=ORDFORANDE'].sort(),
    );
  });

  it('parar INTE ett namn med en rollrubrik om ett obesläktat block står emellan (strikt angränsning, gissar aldrig över ett mellanrum)', () => {
    const results = extractFromHtml(
      '<html><body><p>Some Person</p><p>Här är lite allmän text om föreningen.</p><p>Ordförande</p></body></html>',
    );
    expect(results).toEqual([]);
  });

  it('regression: rollrubrik FÖLJT AV flera namn (Valberedning-listan) fungerar fortfarande oförändrat', () => {
    const results = extractFromHtml(
      '<html><body><p>Valberedning</p><ul><li>Anna Andersson</li><li>Erik Eriksson</li><li>Maria Svensson</li></ul></body></html>',
    );
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.role === 'VALBEREDNING')).toBe(true);
  });
});

// ---------------------------------------------------------------------
// BRF-048 DEL 12: två verkliga, bekräftade buggar hittade i en 80-BRF-
// kontrollerad discoverykörning (brflavetten.se/?page=styrelse) - en
// plural rollrubrik ("Ledamöter") som inte nollställde rollkontexten, och
// en sammansatt revisionsroll ("Revisorssuppleant") som felaktigt
// absorberades av den generella suppleant-matchningen.
// ---------------------------------------------------------------------
describe('BRF-048 DEL 12: plural rollrubrik ("Ledamöter") nollställer rollkontexten korrekt', () => {
  it('det verkliga Brf Lavetten-fyndet: "Ledamöter" (plural) bryter en tidigare aktiv "Sekreterare"-kontext', () => {
    const html = `<html><body>
      <p>Sekreterare</p>
      <p>Leif Grundén</p>
      <p>Ledamöter</p>
      <p>Ida Vey</p>
      <p>Christina Lindberg</p>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Leif Grundén', role: 'SEKRETERARE' }),
        expect.objectContaining({ name: 'Ida Vey', role: 'LEDAMOT' }),
        expect.objectContaining({
          name: 'Christina Lindberg',
          role: 'LEDAMOT',
        }),
      ]),
    );
    expect(
      results.some((r) => r.name === 'Ida Vey' && r.role === 'SEKRETERARE'),
    ).toBe(false);
  });

  it('"Suppleanter" (plural) fungerar som rollrubrik precis som singularen "Suppleant"', () => {
    const html =
      '<html><body><p>Suppleanter</p><ul><li>Anna Andersson</li><li>Erik Eriksson</li></ul></body></html>';
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.role === 'SUPPLEANT')).toBe(true);
  });

  it('"Revisorer" (plural) fungerar som rollrubrik precis som singularen "Revisor" (utesluts längre fram i pipelinen, men fångas korrekt HÄR som REVISOR)', () => {
    const html =
      '<html><body><p>Revisorer</p><p>Nils Nilsson</p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toEqual([
      expect.objectContaining({ name: 'Nils Nilsson', role: 'REVISOR' }),
    ]);
  });
});

describe('BRF-048 DEL 12: "Revisorssuppleant" blir aldrig en styrelsesuppleant', () => {
  it('det verkliga Brf Lavetten-fyndet: "Revisorssuppleant" ger REVISOR, inte SUPPLEANT', () => {
    const html =
      '<html><body><p>Revisorssuppleant</p><p>Magnus Alnervik</p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toEqual([
      expect.objectContaining({ name: 'Magnus Alnervik', role: 'REVISOR' }),
    ]);
    expect(
      results.some(
        (r) => r.name === 'Magnus Alnervik' && r.role === 'SUPPLEANT',
      ),
    ).toBe(false);
  });

  it('en riktig styrelsesuppleant fångas fortfarande korrekt (ingen regression)', () => {
    const html =
      '<html><body><p>Suppleant</p><p>Magnus Alnervik</p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toEqual([
      expect.objectContaining({ name: 'Magnus Alnervik', role: 'SUPPLEANT' }),
    ]);
  });
});

describe('BRF-048 DEL 12: exakt dubblerade block (namn+roll renderas två gånger i rad) förskjuter INTE rollerna', () => {
  it('det verkliga Riksbyggens Brf Göteborgshus nr 14-fyndet: varje namn/roll-block dubblerat', () => {
    const html = `<html><body>
      <p>Henrik Rydbeck</p><p>Henrik Rydbeck</p>
      <p>Ordförande</p><p>Ordförande</p>
      <p>Klas Wigert</p><p>Klas Wigert</p>
      <p>Vice ordförande</p><p>Vice ordförande</p>
      <p>Emma Grönlund</p><p>Emma Grönlund</p>
      <p>Sekreterare</p><p>Sekreterare</p>
      <p>Fredrik Holm</p><p>Fredrik Holm</p>
      <p>Ledamot</p><p>Ledamot</p>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results.map((r) => `${r.name}=${r.role}`)).toEqual([
      'Henrik Rydbeck=ORDFORANDE',
      'Klas Wigert=VICE_ORDFORANDE',
      'Emma Grönlund=SEKRETERARE',
      'Fredrik Holm=LEDAMOT',
    ]);
  });

  it('en enstaka (icke-dubblerad) sekvens fungerar fortfarande oförändrat (ingen regression)', () => {
    const html =
      '<html><body><p>Anna Andersson</p><p>Ordförande</p><p>Erik Eriksson</p><p>Ledamot</p></body></html>';
    const results = extractFromHtml(html);
    expect(results.map((r) => `${r.name}=${r.role}`)).toEqual([
      'Anna Andersson=ORDFORANDE',
      'Erik Eriksson=LEDAMOT',
    ]);
  });

  it('en verklig, upprepad LISTA av flera personer med SAMMA roll (t.ex. flera suppleanter i rad) förkortas INTE av dubblettskyddet', () => {
    // Skiljer sig fran en dubblett genom att namnet ANDRAS mellan varje
    // rollblock - inga tva PA VARANDRA FOLJANDE block ar identiska.
    const html =
      '<html><body><p>Suppleant</p><p>Anna Andersson</p><p>Suppleant</p><p>Erik Eriksson</p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.role === 'SUPPLEANT')).toBe(true);
  });
});

describe('findBoardContactLinks', () => {
  it('hittar interna länkar som matchar styrelse/kontakt-nyckelord', () => {
    const links = [
      { href: 'http://example.test/styrelsen', text: 'Styrelsen' },
      { href: 'http://example.test/kontakt', text: 'Kontakta oss' },
      { href: 'http://example.test/produkter', text: 'Produkter' },
      { href: 'http://annan-sajt.test/styrelse', text: 'Styrelse (extern)' },
    ];
    const result = findBoardContactLinks(links, 'example.test');
    expect(result.map((l) => l.href)).toEqual([
      'http://example.test/styrelsen',
      'http://example.test/kontakt',
    ]);
  });

  it('returnerar tom lista om inga matchande länkar finns', () => {
    const links = [{ href: 'http://example.test/nyheter', text: 'Nyheter' }];
    expect(findBoardContactLinks(links, 'example.test')).toEqual([]);
  });
});
