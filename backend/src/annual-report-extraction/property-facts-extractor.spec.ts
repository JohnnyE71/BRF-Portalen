import {
  extractPropertyDesignations,
  extractPropertyFacts,
  hasAnyPropertyFact,
} from './property-facts-extractor';

/**
 * BRF-034: tester mot RIKTIGA meningar (Brf Grimberget 2024, BRF-030:s
 * benchmark-population) - inte påhittad text.
 */
describe('extractPropertyFacts', () => {
  it('extraherar fastighetsbeteckning, lägenhetsantal och ytor från en riktig mening', () => {
    const text =
      'Fastighetsbeteckning Förvärv Kommun Annedal 6:15 2005 Göteborg Marken innehas med äganderätt. ' +
      'Byggnadsår och ytor Värdeåret är 1975. Föreningen har 1 hyreslägenhet och 149 bostadsrätter om totalt 8 769 kvm och 5 lokaler om 66 kvm. Byggnadernas totalyta är 9566 kvm.';
    const result = extractPropertyFacts(text);
    expect(result.propertyDesignation).toBe('Annedal 6:15');
    expect(result.apartmentCountRental).toBe(1);
    expect(result.apartmentCountResidential).toBe(149);
    expect(result.residentialAreaSqm).toBe(8769);
    expect(result.premisesCount).toBe(5);
    expect(result.commercialAreaSqm).toBe(66);
    expect(result.totalAreaSqm).toBe(9566);
  });

  it('ger ett tomt resultat (NOT_FOUND) för text utan dessa mönster - gissar inte', () => {
    const result = extractPropertyFacts(
      'Styrelsen har haft 12 protokollförda sammanträden.',
    );
    expect(hasAnyPropertyFact(result)).toBe(false);
  });

  it('extraherar fastighetsbeteckning även utan att apartments/areas-meningen finns', () => {
    const result = extractPropertyFacts(
      'Fastighetsbeteckning Förvärv Kommun Staden 5:6 2010 Mölndal.',
    );
    expect(result.propertyDesignation).toBe('Staden 5:6');
    expect(result.apartmentCountResidential).toBeUndefined();
  });

  // BRF-035 DEL 4: nya mönster, byggda mot RIKTIG text från BRF-030:s
  // benchmark-korpus (fyra ytterligare mallar utöver Grimbergets
  // femtals-mening) - inte gissade i förväg.
  describe('BRF-035 DEL 4: breddade fastighets-/lägenhetsmönster', () => {
    it('Brf Fältspaten: "äger fastigheten X" + "N byggnader med M lägenheter" (odifferentierat totalantal)', () => {
      const result = extractPropertyFacts(
        'Fastighetsuppgifter Föreningen äger fastigheten Brämaregården 13:2 i Göteborg kommun. ' +
          'På fastigheten finns 4 byggnader med 133 lägenheter, 76 garageplatser, 2 MC-platser samt 42 parkeringsplatser.',
      );
      expect(result.propertyDesignation).toBe('Brämaregården 13:2');
      expect(result.apartmentCountTotal).toBe(133);
      expect(result.apartmentCountResidential).toBeUndefined();
    });

    it('Riksbyggen Göteborgshus 38: "innehar tomträtten till fastigheten X (...) ... med N lägenheter" + "Total bostadsarea/lokalarea X m²"', () => {
      const result = extractPropertyFacts(
        'Fastighetsuppgifter Föreningen innehar tomträtten till fastigheten Kärra 43:10 (Prilyckegatan 103-123), ' +
          'Kärra 43:11 och Kärra 43:12 (Prilyckegatan 87-101) i Göteborgs kommun med 431 lägenheter. ' +
          'Total tomtarea 62 044 m² Total bostadsarea 30 200 m² Total lokalarea 492 m²',
      );
      expect(result.propertyDesignation).toBe('Kärra 43:10');
      expect(result.apartmentCountTotal).toBe(431);
      expect(result.residentialAreaSqm).toBe(30200);
      expect(result.commercialAreaSqm).toBe(492);
    });

    it('HSB Kortedala: "N lägenheter (upplåtna med bostadsrätt) AREA" ger både antal och yta i en träff', () => {
      const result = extractPropertyFacts(
        'Antal Benämning Total yta m2 349 lägenheter (upplåtna med bostadsrätt) 19 240 82 garageplatser 888 137 p-platser 0 Totalt 568 objekt 20 128',
      );
      expect(result.apartmentCountResidential).toBe(349);
      expect(result.residentialAreaSqm).toBe(19240);
    });

    it('HSB Betel: "N lokaler (hyresrätt) AREA" ger premisesCount separat från bostadsrätts-lägenheterna', () => {
      const result = extractPropertyFacts(
        '6 lokaler (hyresrätt) 324 208 lägenheter (upplåtna med bostadsrätt) 8 828 11 p-platser 132 1 förråd 20 Totalt 227 objekt 9 512',
      );
      expect(result.premisesCount).toBe(6);
      expect(result.apartmentCountResidential).toBe(208);
      expect(result.residentialAreaSqm).toBe(8828);
    });

    it('Riksbyggen Göteborgshus 14: "Antal lokaler N" + "Total bostadsarea/lokalarea X m²" utan att gissa apartmentCount', () => {
      const result = extractPropertyFacts(
        'Dessutom tillkommer Användning Antal Antal lokaler 16 Antal garage 14 Antal p-platser 108 ' +
          'Total tomtarea 25 343 m² Total bostadsarea 15 558 m² Total lokalarea 2 059 m²',
      );
      expect(result.premisesCount).toBe(16);
      expect(result.residentialAreaSqm).toBe(15558);
      expect(result.commercialAreaSqm).toBe(2059);
      expect(result.apartmentCountResidential).toBeUndefined();
      expect(result.apartmentCountTotal).toBeUndefined();
    });

    // BRF-035 REGRESSIONSTEST: bekräftad bugg - de nya mönstren la till en
    // 'i'-flagga (skiftlägesokänslig) på regex som innehåller DESIGNATION,
    // vilket gjorde versalkravet i DESIGNATION verkningslöst och lät ett
    // föregående GEMENT ord glida in i fångsten (riktigt fall: "...
    // Nybyggnadsår byggnad Biskopsgården 53:10 ..." gav felaktigt "byggnad
    // Biskopsgården 53:10" istället för bara "Biskopsgården 53:10").
    it('en föregående gemen etikett ("byggnad") glider INTE in i fastighetsbeteckningen', () => {
      const result = extractPropertyFacts(
        'Fastighet Upplåts av Avgäldsperiod Nästa förnyelse Nybyggnadsår byggnad Biskopsgården 53:10 Göteborgs Kommun 10 år 2029-12-22 1961',
      );
      expect(result.propertyDesignation).toBe('Biskopsgården 53:10');
    });
  });

  // BRF-127 STEG 20-21: fyra genuina, verifierade extraktionsluckor hittade
  // vid manuell granskning av 25 BRF:er med importerad årsredovisning men
  // utan PROPERTY_FACTS_MENTION - varje mening nedan är RIKTIG text hämtad
  // ur redan importerade dokument i den delade utvecklingsdatabasen (inte
  // påhittad), citerad kort/faktabärande (inga hela textstycken).
  describe('BRF-127: fyra nya, verifierade mallmönster (extraktionsgap-analys)', () => {
    it('gemen "fastighetsbeteckning" mitt i en mening (inte bara versalt "Fastighetsbeteckning" i en tabellrubrik)', () => {
      const result = extractPropertyFacts(
        'Fastighetens värdeår är 1981 och fastighetsbeteckning Olivedal 14:14. Adressen är Linnégatan 41.',
      );
      expect(result.propertyDesignation).toBe('Olivedal 14:14');
    });

    it('"äger OCH FÖRVALTAR fastigheten X" (extra verb mellan "äger" och "fastigheten")', () => {
      const result = extractPropertyFacts(
        'Föreningen är en äkta bostadsrätteförening, äger och förvaltar fastigheten Stampen 13:36. Fastigheten har 109 lägenheter.',
      );
      expect(result.propertyDesignation).toBe('Stampen 13:36');
    });

    it('"Föreningens fastighet har beteckningen X" (helt eget mallmönster, inte "äger"/"Fastighetsbeteckning")', () => {
      const result = extractPropertyFacts(
        'Föreningens fastighet har beteckningen Vasastaden 12:21. Det finns i denna fastighet sammanlagt 15 lokaler.',
      );
      expect(result.propertyDesignation).toBe('Vasastaden 12:21');
    });

    it('"Föreningen förvärvade fastigheterna X" (historiskt förvärvsomnämnande, inte nuvarande "äger")', () => {
      const result = extractPropertyFacts(
        'Föreningen förvärvade 1935 fastigheterna Stigberget 1:28 (Hjorthagsgatan 8), 1:30 (Hjorthagsgatan 10).',
      );
      expect(result.propertyDesignation).toBe('Stigberget 1:28');
    });

    it('regressionsskydd: den nya "[Ff]astighetsbeteckning"-varianten låter fortfarande INTE en föregående gemen etikett glida in', () => {
      const result = extractPropertyFacts(
        'Fastighet Upplåts av Avgäldsperiod Nästa förnyelse Nybyggnadsår byggnad Biskopsgården 53:10 Göteborgs Kommun 10 år 2029-12-22 1961',
      );
      expect(result.propertyDesignation).toBe('Biskopsgården 53:10');
    });

    it('PDF-extraktionsartefakt: ett mellanslag mellan kolon och enhetstal ("Heden 39: 15") normaliseras bort till "Heden 39:15"', () => {
      const result = extractPropertyFacts(
        'Fastighet Föreningen äger fastigheten Heden 39: 15 med adresserna Bohusgatan 6-26 samt Sten Sturegatan 20.',
      );
      expect(result.propertyDesignation).toBe('Heden 39:15');
    });
  });

  // BRF-128 STEG 3-5/11: "Inom X" - ett tvåordigt, versalt traktnamn
  // (verklig svensk fastighetstrakt-namnkonvention, t.ex. "Inom Vallgraven"
  // i centrala Göteborg) - RIKTIG text hämtad ur ett redan importerat
  // dokument. Utan detta prefix trunkerades traktnamnet till bara
  // "Vallgraven", vilket ALDRIG matchar Lantmäteriets riktiga trakt ("INOM
  // VALLGRAVEN") - bekräftad, live NO_MATCH-orsak för 3 beteckningar hos
  // en riktig BRF innan denna fix.
  describe('BRF-128: "Inom X"-traktnamn (tvåordigt versalt prefix)', () => {
    it('extraherar hela traktnamnet "Inom Vallgraven" - inte bara "Vallgraven"', () => {
      const result = extractPropertyFacts(
        'Fastighetsbeteckning Förvärv Kommun Inom Vallgraven 37:11 1991 Göteborg',
      );
      expect(result.propertyDesignation).toBe('Inom Vallgraven 37:11');
    });

    it('extraherar samtliga tre "Inom Vallgraven"-beteckningar i en flattenad tabellrad (verklig text, Brf Höjdena)', () => {
      const text =
        'fastighet har förvärvats enligt nedan: Fastighetsbeteckning Förvärv Kommun ' +
        'Inom Vallgraven 37:11 1991 Göteborg Inom Vallgraven 37:12 1991 Göteborg ' +
        'Inom Vallgraven 41:7 1991 Göteborg Fullvärdesförsäkring finns via Länsförsäkringar.';
      const result = extractPropertyDesignations(text);
      expect(result).toEqual([
        'Inom Vallgraven 37:11',
        'Inom Vallgraven 37:12',
        'Inom Vallgraven 41:7',
      ]);
    });

    it('negativ kontroll: ett vanligt enordigt traktnamn påverkas inte av det nya, valfria "Inom"-prefixet', () => {
      const result = extractPropertyFacts(
        'Fastighetsbeteckning Förvärv Kommun Annedal 6:15 2005 Göteborg',
      );
      expect(result.propertyDesignation).toBe('Annedal 6:15');
    });

    it('negativ kontroll: ordet "inom" i en HELT ANNAN, orelaterad mening slinker inte in i en beteckning', () => {
      const result = extractPropertyFacts(
        'Styrelsen har inom ramen för sitt uppdrag haft 12 protokollförda sammanträden.',
      );
      expect(hasAnyPropertyFact(result)).toBe(false);
    });
  });

  // BRF-038 DEL B/D: HSB:s "Antal | Benämning | Total yta"-tomträttstabell
  // - bekräftad i 11 av BRF-037:s 32 benchmarkdokument. BRF-037 bevisade
  // att de äldre mönstren (RESIDENTIAL_APARTMENTS_WITH_AREA_RE m.fl.) gav
  // systematiskt fel yta på denna mall genom en kombination av
  // kolumnsammanslagning OCH saknad tusentalsavgränsare. Löst med en
  // dedikerad, kontrollsummeverifierande tabellparser (se
  // extractHsbTomtrattTable) - varje testfall nedan är RIKTIG text från
  // BRF-037:s benchmark, inte påhittad.
  describe('BRF-038 DEL D: HSB-tomträttstabellen', () => {
    // Det ursprungliga, bekräftade buggfallet (Brf Kaverös) - "1 lokaler
    // (hyresrätt) 50 364 lägenheter (upplåtna med bostadsrätt) 20039" gav
    // FÖRE denna fix commercialAreaSqm=50364 (girigt hopslaget "50"+"364"
    // från nästa rads antal) och residentialAreaSqm=200 (avkortat från
    // 20039 pga saknat mellanslag). Kontrollsumma: Totalt 365 objekt 20089
    // (1+364=365, 50+20039=20089).
    it('Kaverös: skiljer en rads yta från nästa rads antal, och läser en yta UTAN tusentalsavgränsare korrekt', () => {
      const text =
        'Föreningen äger och förvaltar Byggnader på fastigheter som upplåts med tomträtt i Göteborg kommun: ' +
        'Fastighet Upplåts av Avgäldsperiod Nästa förnyelse Nybyggnadsår byggnad Järnbrott 98:1 Göteborgs Kommun 10 år 2033-10-27 1954 ' +
        'Totalt 2 objekt Fastigheterna är fullvärdesförsäkrade i Trygg-Hansa. ' +
        'Antal Benämning Total yta m 2 1 lokaler (hyresrätt) 50 364 lägenheter (upplåtna med bostadsrätt) 20039 Totalt 365 objekt 20089 ' +
        'Föreningens lägenheter fördelas på: 60 st 1 rok, 234 st 2 rok, 60 st 3 rok, 10 st 4 rok.';
      const result = extractPropertyFacts(text);
      expect(result.premisesCount).toBe(1);
      expect(result.commercialAreaSqm).toBe(50);
      expect(result.apartmentCountResidential).toBe(364);
      expect(result.residentialAreaSqm).toBe(20039);
    });

    // Brf Lödöse: samma tabell, men med BÅDA "lägenheter (upplåtna med
    // bostadsrätt)" OCH "lägenheter (hyresrätt)" som SKILDA rader - de ska
    // hållas isär i antal (apartmentCountRental skilt från
    // apartmentCountResidential) men areorna adderas till samma
    // residentialAreaSqm (båda är bostadsyta, bara olika upplåtelseform).
    it('Lödöse: håller isär bostadsrätt-lägenheter och hyresrätt-lägenheter, men adderar deras yta', () => {
      const text =
        'Antal Benämning Total yta m 2 138 lägenheter (upplåtna med bostadsrätt) 7206 2 lokaler (hyresrätt) 83 ' +
        '4 lägenheter (hyresrätt) 132 10 garageplatser 0 54 p-platser 0 Totalt 208 objekt 7421 ' +
        'Föreningens lägenheter fördelas på: 4 st 1 rok, 126 st 2 rok, 12 st 3 rok.';
      const result = extractPropertyFacts(text);
      expect(result.apartmentCountResidential).toBe(138);
      expect(result.apartmentCountRental).toBe(4);
      expect(result.premisesCount).toBe(2);
      expect(result.residentialAreaSqm).toBe(7206 + 132);
      expect(result.commercialAreaSqm).toBe(83);
    });

    // Garageplatser/p-platser/MC-platser konsumeras för radgränsning men
    // skapar INGET eget fält - det finns inget sådant fält, och att
    // uppfinna ett vore att lägga till information utöver källan.
    it('garageplatser/p-platser/MC-platser bidrar inte med något eget fält', () => {
      const text =
        'Antal Benämning Total yta m 2 11 lokaler (hyresrätt) 1226 202 lägenheter (upplåtna med bostadsrätt) 15536 ' +
        '101 garageplatser 0 10 MC-platser 0 Totalt 324 objekt 16762';
      const result = extractPropertyFacts(text);
      expect(result.premisesCount).toBe(11);
      expect(result.apartmentCountResidential).toBe(202);
      expect(Object.keys(result).sort()).toEqual(
        [
          'apartmentCountResidential',
          'commercialAreaSqm',
          'premisesCount',
          'residentialAreaSqm',
        ].sort(),
      );
    });

    // BRF-038 DEL D/F: den aktiva kontrollsumman är den avgörande
    // säkerhetsspärren - kasserar HELA tabelltolkningen (ingen partiell
    // gissning) om summan av lästa antal/ytor INTE stämmer mot tabellens
    // egen "Totalt N objekt Y"-slutrad. Detta syntetiska exempel har en
    // medvetet FELAKTIG totalsumma (skulle vara 175/9536, inte 999/9999).
    it('kasserar HELA tabelltolkningen (ingen partiell utdata) om kontrollsumman inte stämmer', () => {
      const text =
        'Antal Benämning Total yta m 2 2 lokaler (hyresrätt) 105 173 lägenheter (upplåtna med bostadsrätt) 9 431 Totalt 999 objekt 9999';
      const result = extractPropertyFacts(text);
      expect(result.apartmentCountResidential).toBeUndefined();
      expect(result.premisesCount).toBeUndefined();
      expect(result.residentialAreaSqm).toBeUndefined();
      expect(result.commercialAreaSqm).toBeUndefined();
    });

    // Ett dokument UTAN denna tabell ska vara helt opåverkat - de äldre
    // mönstren fortsätter fungera som tidigare.
    it('påverkar inte dokument utan HSB-tomträttstabellen (äldre mönster fortsätter fungera)', () => {
      const text =
        'Föreningen har 1 hyreslägenhet och 149 bostadsrätter om totalt 8 769 kvm och 5 lokaler om 66 kvm.';
      const result = extractPropertyFacts(text);
      expect(result.apartmentCountResidential).toBe(149);
      expect(result.residentialAreaSqm).toBe(8769);
    });
  });

  // BRF-038 DEL C: flerfastighetsföreningar - bekräftat i 27/61 redan
  // importerade dokument (18 unika BRF:er). Tester mot RIKTIG text.
  describe('BRF-038 DEL C: extractPropertyDesignations (flera fastigheter)', () => {
    it('returnerar samtliga 8 fastighetsbeteckningar för HSB:s Brf Blåsut, utspridda i en tomträttslista', () => {
      const text =
        'Föreningen äger och förvaltar Byggnader på fastigheter som upplåts med tomträtt i Göteborg kommun: ' +
        'Fastighet Upplåts av Avgäldsperiod Nästa förnyelse Nybyggnadsår byggnad ' +
        'Majorna 122:10 Göteborgs Kommun 10 år 2028-05-13 1970 ' +
        'Majorna 123:18 Göteborgs Kommun 10 år 2025-01-15 1970 ' +
        'Majorna 138:21 Göteborgs Kommun 20 år 2025-10-08 1970 ' +
        'Majorna 138:22 Göteborgs Kommun 20 år 2025-10-08 1970 ' +
        'Majorna 138:23 Göteborgs Kommun 20 år 2026-11-15 1970 ' +
        'Majorna 138:25 Göteborgs Kommun 20 år 2026-11-15 1970 ' +
        'Majorna 141:13 Göteborgs Kommun 10 år 2029-02-01 1970 ' +
        'Majorna 149:9 Göteborgs Kommun 20 år 2025-10-08 1970 Totalt 8 objekt';
      const result = extractPropertyDesignations(text);
      expect(result).toEqual([
        'Majorna 122:10',
        'Majorna 123:18',
        'Majorna 138:21',
        'Majorna 138:22',
        'Majorna 138:23',
        'Majorna 138:25',
        'Majorna 141:13',
        'Majorna 149:9',
      ]);
    });

    // Brf Masthugget: en RIKARE tabellstil (adress/yta interfoliat mellan
    // varje beteckning) - bekräftar att metoden inte kräver att
    // beteckningarna står tätt intill varandra.
    it('returnerar samtliga fastighetsbeteckningar för Brf Masthugget trots adress-/ytutfyllnad mellan varje post', () => {
      const text =
        'Fastighetsbeteckning Adresser Bostadsyta, kvm Lokalyta, kvm Totalt Antal bostäder ' +
        'Stigberget 34:11 Mattssonsliden 2—28, 15 620 9 253 24 873 209 Andra Långgatan 44—48 ' +
        'Stigberget 34:14 Klamparegatan 3—17 8 606 1 871 10 477 102 ' +
        'Stigberget 34:15 Rangströmsliden 1—7 4 373 370 4 743 49';
      const result = extractPropertyDesignations(text);
      expect(result).toEqual([
        'Stigberget 34:11',
        'Stigberget 34:14',
        'Stigberget 34:15',
      ]);
    });

    it('returnerar en lista med endast 1 post för ett vanligt enfastighetsdokument (Grimberget)', () => {
      const text =
        'Fastighetsbeteckning Förvärv Kommun Annedal 6:15 2005 Göteborg Marken innehas med äganderätt.';
      const result = extractPropertyDesignations(text);
      expect(result).toEqual(['Annedal 6:15']);
    });

    it('returnerar en tom lista när ingen fastighetsbeteckning alls hittas', () => {
      expect(
        extractPropertyDesignations('Styrelsen har haft 12 sammanträden.'),
      ).toEqual([]);
    });

    it('BRF-127: PDF-extraktionsartefakt (mellanslag efter kolon) normaliseras bort även vid flera beteckningar', () => {
      const text =
        'Fastighet Upplåts av Nybyggnadsår Heden 39: 15 Göteborgs Kommun 1961 Heden 40: 2 Göteborgs Kommun 1962';
      const result = extractPropertyDesignations(text);
      expect(result).toEqual(['Heden 39:15', 'Heden 40:2']);
    });
  });
});
