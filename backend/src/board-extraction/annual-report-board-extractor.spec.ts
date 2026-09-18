import {
  locateBoardSection,
  splitIntoNameRoleSegments,
  extractAnnualReportBoardMembers,
  collectAnnualReportBoardMatches,
} from './annual-report-board-extractor';

describe('annual-report-board-extractor (BRF-021B)', () => {
  describe('locateBoardSection', () => {
    it('hittar sidan och textfönstret efter en styrelsemarkör', () => {
      const pages = [
        {
          pageNumber: 1,
          text: 'Förvaltningsberättelse. Föreningen bildades 1985.',
        },
        {
          pageNumber: 2,
          text: 'Styrelsen har under året bestått av Anna Andersson (ordförande), Peter Karlsson (ledamot) samt Erik Nilsson (suppleant). Resultaträkning följer nedan.',
        },
      ];
      const result = locateBoardSection(pages);
      expect(result).not.toBeNull();
      expect(result?.pageNumber).toBe(2);
      expect(result?.text).toContain('Anna Andersson');
      expect(result?.text).not.toContain('Resultaträkning');
    });

    it('returnerar null om ingen styrelsemarkör hittas alls - ingen gissning', () => {
      const pages = [
        { pageNumber: 1, text: 'Detta dokument saknar relevanta avsnitt.' },
      ];
      expect(locateBoardSection(pages)).toBeNull();
    });
  });

  describe('splitIntoNameRoleSegments', () => {
    it('delar en kommaseparerad "Namn (Roll)"-lista i enskilda segment', () => {
      const segments = splitIntoNameRoleSegments(
        'Anna Andersson (ordförande), Peter Karlsson (ledamot) samt Erik Nilsson (suppleant)',
      );
      expect(segments).toEqual([
        'Anna Andersson (ordförande)',
        'Peter Karlsson (ledamot)',
        'Erik Nilsson (suppleant)',
      ]);
    });

    it('BRF-021B2-regression: delar "Namn, Roll" en person per rad korrekt - kommat hör ihop med NAMNET FÖRE, inte nästa persons namn', () => {
      // Verklig bugg hittad under den riktiga OCR-piloten (BRF-021B2):
      // tesseract.js bevarar radbrytningar (till skillnad från den platta
      // PDF_TEXT_LAYER-texten), och en naiv split på ENDAST komma/semikolon/
      // "samt" bröt "Namn, Roll"-par mitt itu över radbrytningen och gav
      // FÖRSKJUTNA roller (Peter fick Annas roll, Maria fick Peters).
      const segments = splitIntoNameRoleSegments(
        'Anna Andersson, Ordförande\n\nPeter Karlsson, Ledamot\n\nMaria Svensson, Suppleant',
      );
      expect(segments).toEqual([
        'Anna Andersson, Ordförande',
        'Peter Karlsson, Ledamot',
        'Maria Svensson, Suppleant',
      ]);
    });

    it('delar en sammanhängande "Roll Namn Roll Namn"-rad vid varje ny rollords början', () => {
      const segments = splitIntoNameRoleSegments(
        'Ordförande Anna Andersson Ledamot Peter Karlsson',
      );
      expect(segments).toEqual([
        'Ordförande Anna Andersson',
        'Ledamot Peter Karlsson',
      ]);
    });
  });

  describe('extractAnnualReportBoardMembers', () => {
    it('extraherar namn+roll+sida+evidenstext för ett tydligt formaterat avsnitt', () => {
      const pages = [
        {
          pageNumber: 4,
          text: 'Förvaltningsberättelse. Styrelsen har under året bestått av Anna Andersson (ordförande), Peter Karlsson (ledamot) samt Maria Svensson (suppleant). Väsentliga händelser under året.',
        },
      ];
      const { section, members } = extractAnnualReportBoardMembers(pages);
      expect(section?.pageNumber).toBe(4);
      expect(members).toHaveLength(3);

      const andersson = members.find((m) => m.name === 'Anna Andersson');
      expect(andersson?.role).toBe('ORDFORANDE');
      expect(andersson?.pageNumber).toBe(4);
      expect(andersson?.evidenceText).toContain('Anna Andersson');

      const karlsson = members.find((m) => m.name === 'Peter Karlsson');
      expect(karlsson?.role).toBe('LEDAMOT');

      const svensson = members.find((m) => m.name === 'Maria Svensson');
      expect(svensson?.role).toBe('SUPPLEANT');
    });

    it('gissar aldrig en roll som inte framgår av texten', () => {
      const pages = [
        {
          pageNumber: 1,
          text: 'Styrelsen: Anna Andersson, Peter Karlsson, Maria Svensson.',
        },
      ];
      const { members } = extractAnnualReportBoardMembers(pages);
      // Inget av segmenten innehåller ett rollord - inget fynd, ingen gissning.
      expect(members).toEqual([]);
    });

    it('returnerar inga fynd när ingen sektion hittas', () => {
      const pages = [
        { pageNumber: 1, text: 'Ett dokument utan relevant innehåll.' },
      ];
      const { section, members } = extractAnnualReportBoardMembers(pages);
      expect(section).toBeNull();
      expect(members).toEqual([]);
    });
  });

  // -----------------------------------------------------------------
  // BRF-021B3 DEL 16: golden fixtures - minst 10 stycken, samtliga
  // formulerade som GENERELL svensk årsredovisningsprosa, ingen
  // Väderkvarnen-specialkodning (utom fixtur 5/7 som medvetet
  // återanvänder Väderkvarnens FAKTISKA, redan OCR-lästa text för att
  // bevisa att den verkliga produktionstexten hanteras korrekt).
  // -----------------------------------------------------------------
  describe('BRF-021B3 golden fixtures', () => {
    function membersFrom(text: string, pageNumber = 1) {
      return extractAnnualReportBoardMembers([{ pageNumber, text }]).members;
    }

    it('1) "Anna Andersson, ordförande" - explicit individuell roll', () => {
      const members = membersFrom(
        'Styrelsen har bestått av Anna Andersson, ordförande.',
      );
      expect(members).toEqual([
        expect.objectContaining({ name: 'Anna Andersson', role: 'ORDFORANDE' }),
      ]);
    });

    it('2) "Ordförande: Anna Andersson" - roll-etikett följt av namn', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nOrdförande: Anna Andersson',
      );
      expect(members).toEqual([
        expect.objectContaining({ name: 'Anna Andersson', role: 'ORDFORANDE' }),
      ]);
    });

    it('3) "Anna Andersson och Peter Karlsson som ledamöter" - explicit GRUPPROLL (Nivå 2)', () => {
      const members = membersFrom(
        'Styrelsens sammansättning: Anna Andersson och Peter Karlsson som ledamöter.',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Anna Andersson', role: 'LEDAMOT' }),
          expect.objectContaining({ name: 'Peter Karlsson', role: 'LEDAMOT' }),
        ]),
      );
      expect(members).toHaveLength(2);
    });

    it('4) "Maria Nilsson och Lars Persson som suppleanter" - explicit GRUPPROLL utan "med"', () => {
      const members = membersFrom(
        'Styrelsens sammansättning: Maria Nilsson och Lars Persson som suppleanter.',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Maria Nilsson', role: 'SUPPLEANT' }),
          expect.objectContaining({ name: 'Lars Persson', role: 'SUPPLEANT' }),
        ]),
      );
      expect(members).toHaveLength(2);
    });

    it('5) blandad styrelse + suppleanter (Väderkvarnens FAKTISKA formulering) - endast de explicit taggade suppleanterna extraheras, INTE de otaggade namnen', () => {
      const members = membersFrom(
        'Styrelsen har under året haft följande sammansättning: Inga-Lill Shaker, May Gustafsson, Alf Ahlnäs ' +
          'med Britt-Marie Petersén och Ove Rosén som suppleanter. Revisorer har varit Göran Didriksson och Ingegerd Wolff.',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Britt-Marie Petersén',
            role: 'SUPPLEANT',
          }),
          expect.objectContaining({ name: 'Ove Rosén', role: 'SUPPLEANT' }),
        ]),
      );
      expect(members).toHaveLength(2);
      const names = members.map((m) => m.name);
      expect(names).not.toContain('Inga-Lill Shaker');
      expect(names).not.toContain('May Gustafsson');
      expect(names).not.toContain('Alf Ahlnäs');
    });

    it('6) revisor ska ignoreras - "Revisorer har varit X och Y" skapar ingen BoardMember', () => {
      const members = membersFrom(
        'Styrelsens sammansättning: Anna Andersson som ordförande. Revisorer har varit Göran Didriksson och Ingegerd Wolff.',
      );
      expect(members).toEqual([
        expect.objectContaining({ name: 'Anna Andersson', role: 'ORDFORANDE' }),
      ]);
      expect(members.some((m) => m.role === 'REVISOR')).toBe(false);
    });

    it('6b) revisor ska ignoreras även vid explicit grupproll ("Revisorer: X, Y")', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nRevisorer: Göran Didriksson, Ingegerd Wolff',
      );
      expect(members).toEqual([]);
    });

    it('7) signatursida utan tydlig roll ska INTE skapa en ordförande (Väderkvarnens FAKTISKA, OCR-brusiga signatursida)', () => {
      // Ordagrant den verkliga OCR-texten från Väderkvarnens sida 9 (BRF-021B2-piloten).
      const members = membersFrom(
        'Askersund den 11 mars 2021\n' +
          'FY ; = Nye\n' +
          'Up den Sheer HM\n' +
          'Inga-Lill Shaker Alf Ahlnäs\n' +
          '— Ordförande -\n' +
          'L ( Ifa\n' +
          'Ach (Zl fsl0n PosO\n' +
          'May (Gas [0 OS i\n' +
          'Vår revisionsberättelse har lämnats 22-047 -L/\n' +
          'Aspa lå sr\n' +
          'Ingegerd Wolff Göran Didfikssoon\n' +
          '— Revisor Revisor,',
        9,
      );
      // "styrelsen"/"förvaltningsberättelse" finns inte ens i denna text, så
      // ingen sektion alls borde hittas - men om en framtida markörutökning
      // ändå skulle träffa sidan, MÅSTE resultatet fortfarande vara noll
      // ordförande-fynd (namnen står inte explicit kopplade till "Ordförande"
      // via något av de tillåtna mönstren - bara närliggande, brusig text).
      expect(members.filter((m) => m.role === 'ORDFORANDE')).toEqual([]);
    });

    it('8) otydlig styrelselista utan rollord ska inte tilldelas specifik roll (Nivå 3/4 - ingen inferens)', () => {
      const members = membersFrom(
        'Styrelsen består av Anna Andersson, Peter Karlsson och Eva Svensson.',
      );
      expect(members).toEqual([]);
    });

    it('9) radbruten OCR-text med explicit grupproll ("med ... som suppleanter" utspritt över flera rader)', () => {
      const members = membersFrom(
        'Styrelsens sammansättning: Anna Andersson, Peter Karlsson\n\n' +
          'med Maria Nilsson\noch Lars Persson\nsom suppleanter.',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Maria Nilsson', role: 'SUPPLEANT' }),
          expect.objectContaining({ name: 'Lars Persson', role: 'SUPPLEANT' }),
        ]),
      );
      expect(members).toHaveLength(2);
    });

    it('10) Å/Ä/Ö- och bindestrecksnamn extraheras korrekt', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nOrdförande: Bengt-Åke Öhman\nKassör: Görel Åström',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Bengt-Åke Öhman',
            role: 'ORDFORANDE',
          }),
          expect.objectContaining({ name: 'Görel Åström', role: 'KASSOR' }),
        ]),
      );
    });

    it('varje grupprollsfynd har ett evidensutdrag som innehåller BÅDE namnet och rollordet (DEL 12)', () => {
      const members = membersFrom(
        'Styrelsens sammansättning: Anna Andersson med Maria Nilsson och Lars Persson som suppleanter.',
      );
      for (const m of members.filter((x) => x.role === 'SUPPLEANT')) {
        expect(m.evidenceText.toLowerCase()).toContain(m.name.toLowerCase());
        expect(m.evidenceText.toLowerCase()).toContain('suppleant');
      }
    });

    it('deduplicerar samma (namn, roll) över flera sektioner och behåller den TIDIGASTE sidan (DEL 10/11)', () => {
      const pages = [
        {
          pageNumber: 2,
          text: 'Styrelsens sammansättning: Anna Andersson med Maria Nilsson som suppleant.',
        },
        {
          pageNumber: 5,
          text: 'Föreningens styrelse\nAnna Andersson med Maria Nilsson som suppleant.',
        },
      ];
      const { members } = extractAnnualReportBoardMembers(pages);
      const maria = members.filter((m) => m.name === 'Maria Nilsson');
      expect(maria).toHaveLength(1);
      expect(maria[0].pageNumber).toBe(2);
    });
  });

  // -----------------------------------------------------------------
  // BRF-044 DEL 3-5/16: separatorlösa "Namn Roll"-satser (t.ex. "Klas
  // Pettersson Ordförande"). Ett tredje, verkligt observerat mönster
  // utöver "Namn, Roll" och grupp-rollsatserna - dry-run-verifierat mot
  // hela 62-dokumentskorpusen (352 rena träffar) innan aktivering. Se
  // filkommentaren i annual-report-board-extractor.ts för de tre
  // konkreta farorna som hittades och åtgärdades under den processen.
  // -----------------------------------------------------------------
  describe('BRF-044: separatorlöst "Namn Roll"-mönster', () => {
    function membersFrom(text: string, pageNumber = 1) {
      return extractAnnualReportBoardMembers([{ pageNumber, text }]).members;
    }

    it('namn + explicit roll utan skiljetecken', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nKlas Pettersson Ordförande',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Klas Pettersson',
            role: 'ORDFORANDE',
          }),
        ]),
      );
    });

    it('vice ordförande utan skiljetecken', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nEva Holm Vice ordförande',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Eva Holm',
            role: 'VICE_ORDFORANDE',
          }),
        ]),
      );
    });

    it('ledamot och suppleant utan skiljetecken, flera personer i samma stycke', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nSusanne Lundberg Ordförande Ann Fagerlund Sekreterare Björn Ek Ledamot Karin Ahl Suppleant',
      );
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Susanne Lundberg',
            role: 'ORDFORANDE',
          }),
          expect.objectContaining({
            name: 'Ann Fagerlund',
            role: 'SEKRETERARE',
          }),
          expect.objectContaining({ name: 'Björn Ek', role: 'LEDAMOT' }),
          expect.objectContaining({ name: 'Karin Ahl', role: 'SUPPLEANT' }),
        ]),
      );
    });

    it('tabellformat med flera rader ("Namn Roll" per rad)', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nNamn Roll\nAnders Berg Ordförande\nLena Sten Kassör',
      );
      const names = members.map((m) => m.name);
      expect(names).not.toContain('Namn'); // tabellrubriken ska inte tolkas som namn
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Anders Berg', role: 'ORDFORANDE' }),
          expect.objectContaining({ name: 'Lena Sten', role: 'KASSOR' }),
        ]),
      );
    });

    it('avvisar tvåkolumns namnblock-sedan-rollblock-tabell (positionsmatchning stöds medvetet inte)', () => {
      // Motsvarar den verkliga, bekräftade felmatchningen i Brf Blåvalens
      // dokument: en flackad tabell där ALLA namn står före ALLA roller,
      // och den sista personen (Sanja Simic) hamnar textmässigt intill
      // "Ordförande" trots att det inte är den personens roll.
      const members = membersFrom(
        'Styrelsens sammansättning\nEvalotta Stolt Bo Thorsell Sanja Simic Ordförande Ledamot Ledamot',
      );
      // Ingen träff får uppstå för "Sanja Simic Ordförande" - den
      // strukturella spärren (rollord direkt följt av ännu ett rollord)
      // ska avvisa hela raden.
      expect(members.some((m) => m.name === 'Sanja Simic')).toBe(false);
    });

    it('förvaltarnamn (HSB) intill ett namn ska inte svälja in i namnfångsten', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nHSB Mattias Berg Ledamot',
      );
      const mattias = members.find((m) => m.name.includes('Mattias Berg'));
      expect(mattias?.name).toBe('Mattias Berg');
      expect(mattias?.name).not.toContain('HSB');
    });

    it('ortnamn (Göteborg) intill ett namn ska inte svälja in i namnfångsten', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nStyrelsen i Göteborg Petra Lind Ledamot',
      );
      const petra = members.find((m) => m.name.includes('Petra Lind'));
      expect(petra?.name).toBe('Petra Lind');
      expect(petra?.name).not.toContain('Göteborg');
    });

    it('revisor via detta mönster ska fortfarande filtreras bort som styrelsemedlem', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nGöran Didriksson Revisor',
      );
      expect(members.some((m) => m.role === 'REVISOR')).toBe(false);
    });

    it('flera årsredovisningar för samma BRF: samma person med olika roll olika år ger separata observationer per sida (år hanteras av anropande tjänst via reportingYear)', () => {
      const pages = [
        { pageNumber: 3, text: 'Styrelsens sammansättning\nAnna Berg Ledamot' },
        {
          pageNumber: 3,
          text: 'Styrelsens sammansättning\nAnna Berg Ordförande',
        },
      ];
      const first = extractAnnualReportBoardMembers([pages[0]]).members;
      const second = extractAnnualReportBoardMembers([pages[1]]).members;
      expect(first.find((m) => m.name === 'Anna Berg')?.role).toBe('LEDAMOT');
      expect(second.find((m) => m.name === 'Anna Berg')?.role).toBe(
        'ORDFORANDE',
      );
    });

    it('evidenstext innehåller både namn och rollord', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nKlas Pettersson Ordförande',
      );
      const klas = members.find((m) => m.name === 'Klas Pettersson');
      expect(klas?.evidenceText.toLowerCase()).toContain('klas pettersson');
      expect(klas?.evidenceText.toLowerCase()).toContain('ordförande');
    });
  });

  // -----------------------------------------------------------------
  // BRF-120C: BRF Dalen nr 26, arsredovisning 2025 - en importerad, riktig
  // arsredovisning gav NOLL styrelseobservationer trots att sidan har en
  // fullt lasbar, tabellformad styrelselista. Root cause bestod av TVA
  // separata, generella defekter:
  //  1) Ingen SPECIFIC_BOARD_SECTION_MARKERS-fras matchade dokumentets
  //     rubrikformulering - fallback till GENERIC_BOARD_SECTION_MARKERS
  //     traffade en rubrik ~2400 tecken FORE den faktiska listan, langt
  //     utanfor SECTION_WINDOW_CHARS (900). Fixat genom att lagga till
  //     tabellhuvudet "Namn Funktion" som en ny, generell specifik markor.
  //  2) SECTION_END_MARKERS matchade "noter" som en RA delstrang, vilket
  //     traffade INUTI tabellkolumnrubriken "Notering" och trunkerade
  //     avsnittet till nastan ingenting. Fixat med ordgransmatchning.
  // Tva namn-monster-buggar i SAMMA dokument atgardades ocksa: "Notering"
  // svaldes in som forsta ordet i nasta persons namn, och efternamnet
  // "Straetkvern" (bokstaven ae) matchades inte alls av namnteckenklassen.
  // -----------------------------------------------------------------
  describe('BRF-120C: BRF Dalen nr 26 (riktig arsredovisning 2025, tabellformad styrelselista)', () => {
    const page2 = `ÅRSREDOVISNING 2025 | BRF DALEN NR 26 (Sid 2 av 11) Org.nr 769621-1437 • Växthusgatan 20 A-B, Mölndal Förvaltningsberättelse Styrelsen för Bostadsrättsföreningen Dalen nr 26 med säte i Mölndal, org.nr: 769621-1437, avger härmed årsredovisning för räkenskapsåret 2025-01-01 - 2025-12-31. Verksamheten Föreningen är en äkta bostadsrättsförening med säte i Mölndals kommun. Föreningen äger och förvaltar fastigheten på Växthusgatan 20 A-B. Fastigheten består av två bostadshus med sammanlagt fyra lägenheter, samtliga upplåtna med bostadsrätt. Lägenhetsfördelning - Föreningen består av fyra bostadsrättslägenheter med följande adresser och bostadsareor. Lägenhet Adress Bostadsarea 1001 Växthusgatan 20A 101 m² 1002 Växthusgatan 20B 92 m² 1101 Växthusgatan 20B 132 m² 1102 Växthusgatan 20B 110 m² Summa 435 m² Föreningens ändamål är att främja medlemmarnas ekonomiska intressen genom att i föreningens hus upplåta bostäder med nyttjanderätt utan tidsbegränsning. Förvaltningen bedrivs med inriktning på långsiktigt bevarande av fastigheten och en stabil ekonomi. Föreningens stadgar registrerades senast 2018-12-13 Fastighetsförvaltning och försäkring Styrelsen ansvarar för föreningens ekonomiska och tekniska förvaltning. Förvaltningen omfattar bland annat löpande bokföring och bokslut, budget- och likviditetsplanering, uppföljning av lån och räntor, planering och uppföljning av underhåll enligt föreningens underhållsplan, kontakt med myndigheter, banker, försäkringsbolag och leverantörer samt medlemsadministration. Styrelsen arbetar långsiktigt med målsättningen att säkerställa en god ekonomi, bevara fastighetens värde och skapa en trygg och välskött boendemiljö för föreningens medlemmar. Föreningens fastighet är fullvärdesförsäkrad genom Bostadsrätterna Fastighetsförsäkring , med Söderberg & Partners som försäkringsförmedlare. Försäkringen omfattar även ett gemensamt bostadsrättstillägg för samtliga bostadsrätter, vilket innebär ett utökat skydd för föreningens medlemmar. Varje bostadsrättshavare ansvarar dock själv för att teckna och bekosta en hemförsäkring, eftersom endast bostadsrättstillägget ingår i föreningens försäkring. Som stöd för ett långsiktigt och hållbart underhåll finns en underhållsplan som används vid planering och prioritering av framtida underhålls och investeringsåtgärder. Styrelse, revisor och stämma Styrelsen har under året hållit två protokollförda styrelsemöten. Därutöver har löpande frågor hanterats genom fortlöpande kontakt mellan ledamöterna. Namn Funktion Från Till Notering Sebastian Mangelsen Ordförande 2024-05-27 2026-01-12 avgått p.g.a. avflyttning Johnny Eskilsson Ledamot 2012-05-30 Johan Axelsson Ledamot 2022-09-15 Joel Wästgårds Ledamot 2026-01-12 Steven Teng Ledamot 2025-12-12 Helena Koorp Ledamot 2024-05-27 2025-12-12 avgått p.g.a. avflyttning Alexander Marques Suppleant 2014-05-01 2025-12-12 avgått p.g.a. avflyttning Lidia Casserby Suppleant 2011-05-30 Victoria Magnusson Suppleant 2026-01-12 Susan Moein Teng Suppleant 2025-12-12 Maria Strætkvern Krogtoft Suppleant 2022-09-15 Elke Mangelsen Suppleant 2017-10-16 2026-01-12 avgått p.g.a. avflyttning Daniel Krans Lekmannarevisor 2024-05-27 Av föreningen vald lekmannarevisor
`;
    const page3 = `ÅRSREDOVISNING 2025 | BRF DALEN NR 26 (Sid 3 av 11) Org.nr 769621-1437 • Växthusgatan 20 A-B, Mölndal Väsentliga händelser under året Under året har styrelsen fortsatt arbetet med att säkerställa en långsiktigt hållbar ekonomi och ett planerat underhåll av föreningens fastighet. Den mest betydelsefulla händelsen under året var omläggningen av föreningens lån hos Nordea i samband med att det tidigare lånet förföll och ersattes med ett nytt låneavtal. Vid omläggningen sänktes räntan från 4,95 % till 3,70 % . Under december sänktes räntan ytterligare till 3,45 % , vilket medförde lägre räntekostnader för föreningen. Löpande underhåll har genomförts enligt underhållsplanen. Under året renoverades och målades trappräcket på byggnad B för att bevara fastighetens tekniska standard och utseende. Två bostadsrätter överläts under året. Samtliga medlemsansökningar har behandlats och godkänts av styrelsen i enlighet med bostadsrättslagen och föreningens stadgar. Föreningen amorterade 18 225 kr på banklånet under året, vilket bidrog till en fortsatt minskning av föreningens skuldsättning. Genomförda större underhålls- och förbättringsåtgärder 2021–2025 År Genomförda åtgärder 2021 Isolering av värmerör i källaren, målning av gemensamt smidesräcke. 2022 Renovering av balkonger genom utbyte av skadade balkongräcken och trall. 2023 Renovering av källardörr, förstärkning av fasadvägg inför nytt entrétak på B-sidan. 2024 Nytt entréskärmtak, ledstång i trapphus, fasadtvätt samt förberedande målning av trappräcke. Mölndal Energi bytt elmätare i fastigheten. Montering av cykelramp i källartrappan. 2025 Färdigställande av målning av trappräcke på B-sidan, byte av utvändig vattenkran samt omläggning av föreningens lån till lägre ränta. Föreningens ekonomi Föreningens ekonomi har utvecklats stabilt under de senaste åren med en god likviditet och låg belåningsgrad. Under året uppgick nettoomsättningen till 225 287 kr , vilket främst beror på att årsavgifterna höjdes med 10 % från och med den 1 januari 2025. Höjningen genomfördes för att anpassa årsavgifterna till ökade kostnader och säkerställa en långsiktigt hållbar ekonomi. Rörelseresultatet före avskrivningar uppgick till 99 139 kr . Efter planenliga avskrivningar om 97 022 kr och ett finansnetto om −65 321 kr redovisades ett resultat efter finansiella poster på −63 204 kr . Det redovisade underskottet förklaras huvudsakligen av planenliga avskrivningar, vilka utgör en bokföringsmässig kostnad utan motsvarande utbetalning. Kassaflödet från den löpande verksamheten var fortsatt positivt och uppgick till 19 177 kr . Efter årets amortering på 18 225 kr ökade föreningens likvida medel med 953 kr . Vid årets utgång uppgick föreningens låneskuld till 1 418 460 kr , vilket motsvarar 3 261 kr per m² bostadsarea . Belåningsgraden är fortsatt låg i förhållande till många jämförbara bostadsrättsföreningar. Likvida medel uppgick till 199 952 kr , vilket ger föreningen en god beredskap för den löpande driften samt mindre planerade underhållsåtgärder. Framtida utveckling Styrelsen kommer även fortsättningsvis att arbeta för en långsiktigt hållbar ekonomi genom att följa underhållsplanen, amortera på föreningens lån och säkerställa en god likviditet. Föreningen har goda förutsättningar att finansiera framtida underhåll samtidigt som årsavgifterna kan hållas på en stabil nivå. Avskrivningar och redovisningsprincip Årsredovisningen för 2025 har upprättats enligt K2. Under året har föreningen gjort en ny bedömning av nyttjandeperioderna för befintliga anläggningstillgångar. Detta har medfört högre planenliga avskrivningar. Någon komponentredovisning enligt K3 tillämpas inte i 2025 års årsredovisning.
`;

    it('lokaliserar styrelseavsnittet via tabellhuvudet "Namn Funktion" och fangar samtliga 12 styrelsemedlemmar med korrekt roll', () => {
      const { members } = extractAnnualReportBoardMembers([
        { pageNumber: 2, text: page2 },
        { pageNumber: 3, text: page3 },
      ]);
      const byName = new Map(members.map((m) => [m.name, m.role]));
      expect(byName.get('Sebastian Mangelsen')).toBe('ORDFORANDE');
      expect(byName.get('Johnny Eskilsson')).toBe('LEDAMOT');
      expect(byName.get('Johan Axelsson')).toBe('LEDAMOT');
      expect(byName.get('Joel Wästgårds')).toBe('LEDAMOT');
      expect(byName.get('Steven Teng')).toBe('LEDAMOT');
      expect(byName.get('Helena Koorp')).toBe('LEDAMOT');
      expect(byName.get('Alexander Marques')).toBe('SUPPLEANT');
      expect(byName.get('Lidia Casserby')).toBe('SUPPLEANT');
      expect(byName.get('Victoria Magnusson')).toBe('SUPPLEANT');
      expect(byName.get('Susan Moein Teng')).toBe('SUPPLEANT');
      expect(byName.get('Maria Strætkvern Krogtoft')).toBe('SUPPLEANT');
      expect(byName.get('Elke Mangelsen')).toBe('SUPPLEANT');
      expect(members).toHaveLength(12);
    });

    it('BRF-120D: samtliga 12 styrelsemedlemmar får korrekt startDate/endDate/periodNote enligt facit - ingen kolumnrubrik krävdes, endast POSITIONEN direkt efter rollordet', () => {
      const { members } = extractAnnualReportBoardMembers([
        { pageNumber: 2, text: page2 },
      ]);
      const byName = new Map(members.map((m) => [m.name, m]));

      expect(byName.get('Sebastian Mangelsen')).toMatchObject({
        startDate: '2024-05-27',
        endDate: '2026-01-12',
        periodNote: 'avgått p.g.a. avflyttning',
      });
      expect(byName.get('Johnny Eskilsson')).toMatchObject({
        startDate: '2012-05-30',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Johan Axelsson')).toMatchObject({
        startDate: '2022-09-15',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Joel Wästgårds')).toMatchObject({
        startDate: '2026-01-12',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Steven Teng')).toMatchObject({
        startDate: '2025-12-12',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Helena Koorp')).toMatchObject({
        startDate: '2024-05-27',
        endDate: '2025-12-12',
        periodNote: 'avgått p.g.a. avflyttning',
      });
      expect(byName.get('Alexander Marques')).toMatchObject({
        startDate: '2014-05-01',
        endDate: '2025-12-12',
        periodNote: 'avgått p.g.a. avflyttning',
      });
      expect(byName.get('Lidia Casserby')).toMatchObject({
        startDate: '2011-05-30',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Victoria Magnusson')).toMatchObject({
        startDate: '2026-01-12',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Susan Moein Teng')).toMatchObject({
        startDate: '2025-12-12',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Maria Strætkvern Krogtoft')).toMatchObject({
        startDate: '2022-09-15',
        endDate: null,
        periodNote: null,
      });
      expect(byName.get('Elke Mangelsen')).toMatchObject({
        startDate: '2017-10-16',
        endDate: '2026-01-12',
        periodNote: 'avgått p.g.a. avflyttning',
      });
    });

    it('BRF-120D STEG 9: Daniel Krans (Lekmannarevisor, exkluderad) får ändå sin period/notering läst diagnostiskt - påverkar aldrig klassificeringen', () => {
      const { collected } = collectAnnualReportBoardMatches([
        { pageNumber: 2, text: page2 },
      ]);
      const daniel = collected.find((m) => m.name === 'Daniel Krans');
      expect(daniel?.role).toBe('REVISOR');
      expect(daniel?.startDate).toBe('2024-05-27');
      expect(daniel?.endDate).toBeNull();
      expect(daniel?.periodNote).toBe('Av föreningen vald lekmannarevisor');
    });

    it('inget namn fororenas av kolumnrubriken "Notering" (regression: "Notering Sebastian Mangelsen" fick tidigare bli namnet i stallet for "Sebastian Mangelsen")', () => {
      const { members } = extractAnnualReportBoardMembers([
        { pageNumber: 2, text: page2 },
      ]);
      expect(members.some((m) => m.name.startsWith('Notering'))).toBe(false);
      expect(members.find((m) => m.role === 'ORDFORANDE')?.name).toBe(
        'Sebastian Mangelsen',
      );
    });

    it('Daniel Krans (Lekmannarevisor) blir ALDRIG en styrelsemedlem', () => {
      const { members } = extractAnnualReportBoardMembers([
        { pageNumber: 2, text: page2 },
      ]);
      expect(members.some((m) => m.name === 'Daniel Krans')).toBe(false);
    });

    it('regression: "noter" som SECTION_END_MARKER matchar aldrig inuti "Notering" - avsnittet trunkeras inte langre till nagra enstaka tecken', () => {
      const { sections } = collectAnnualReportBoardMatches([
        { pageNumber: 2, text: page2 },
      ]);
      const section = sections.find((s) => s.pageNumber === 2);
      expect(section).toBeDefined();
      expect(section!.text.length).toBeGreaterThan(500);
      expect(section!.text).toContain('Sebastian Mangelsen');
    });
  });

  describe('BRF-120C: "Lekmannarevisor" (sammansatt rollord) exkluderas korrekt som revisor, inte som styrelse', () => {
    function membersFrom(text: string, pageNumber = 1) {
      return extractAnnualReportBoardMembers([{ pageNumber, text }]).members;
    }
    it('"Namn Lekmannarevisor" ger ALDRIG en styrelseobservation', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nDaniel Krans Lekmannarevisor',
      );
      expect(members.some((m) => m.name === 'Daniel Krans')).toBe(false);
    });

    it('den rena collectAnnualReportBoardMatches() klassar "Lekmannarevisor" som REVISOR (sa board-observation-extractor kan exkludera med orsak AUDITOR)', () => {
      const { collected } = collectAnnualReportBoardMatches([
        {
          pageNumber: 1,
          text: 'Styrelsens sammansättning\nDaniel Krans Lekmannarevisor',
        },
      ]);
      const daniel = collected.find((m) => m.name === 'Daniel Krans');
      expect(daniel?.role).toBe('REVISOR');
    });
  });

  describe('BRF-120C: namnteckenklassen tacker æ (skandinaviska efternamn)', () => {
    function membersFrom(text: string, pageNumber = 1) {
      return extractAnnualReportBoardMembers([{ pageNumber, text }]).members;
    }
    it('ett efternamn med æ ("Strætkvern") fangas i sin helhet, inte avkapat vid tecknet', () => {
      const members = membersFrom(
        'Styrelsens sammansättning\nMaria Strætkvern Krogtoft Suppleant',
      );
      const maria = members.find((m) => m.name.includes('Strætkvern'));
      expect(maria?.name).toBe('Maria Strætkvern Krogtoft');
      expect(maria?.role).toBe('SUPPLEANT');
    });
  });
});
