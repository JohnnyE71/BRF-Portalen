import {
  classifyRawSearchResults,
  classifySearchResult,
  dedupeSearchResults,
  isKnownDirectoryHost,
  normalizeSearchResultUrl,
} from './result-classification';
import { SearchResultItem } from './search-provider.interface';

function item(overrides: Partial<SearchResultItem> = {}): SearchResultItem {
  return {
    title: 'Brf Exempelgatan',
    url: 'https://example-024d.invalid/',
    snippet: 'En bostadsrättsförening i Göteborg.',
    rank: 1,
    ...overrides,
  };
}

describe('normalizeSearchResultUrl (BRF-024D DEL 12)', () => {
  it('återanvänder normalizeUrlForCrawl - trailing slash/fragment/tracking-param normaliseras bort', () => {
    expect(normalizeSearchResultUrl('https://Example.invalid/sida/')).toBe(
      normalizeSearchResultUrl('https://example.invalid/sida'),
    );
    expect(normalizeSearchResultUrl('https://example.invalid/sida#info')).toBe(
      'https://example.invalid/sida',
    );
    expect(
      normalizeSearchResultUrl('https://example.invalid/sida?utm_source=x'),
    ).toBe('https://example.invalid/sida');
  });

  it('returnerar null för en osäker/otillåten URL istället för att kasta', () => {
    expect(normalizeSearchResultUrl('http://127.0.0.1/admin')).toBeNull();
    expect(normalizeSearchResultUrl('ftp://example.invalid/fil')).toBeNull();
    expect(normalizeSearchResultUrl('inte-en-url')).toBeNull();
  });
});

describe('classifySearchResult (BRF-024D DEL 14)', () => {
  it('UNSAFE_URL för en förbjuden/lokal adress, oavsett intent', () => {
    expect(
      classifySearchResult(
        item({ url: 'http://127.0.0.1/dok.pdf' }),
        'ANNUAL_REPORT',
      ),
    ).toBe('UNSAFE_URL');
    expect(
      classifySearchResult(
        item({ url: 'http://169.254.169.254/' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('UNSAFE_URL');
  });

  it('POTENTIAL_ANNUAL_REPORT för ANNUAL_REPORT-intent med pdf-filändelse/mimeType/nyckelord', () => {
    expect(
      classifySearchResult(
        item({ url: 'https://example.invalid/ar-2025.pdf' }),
        'ANNUAL_REPORT',
      ),
    ).toBe('POTENTIAL_ANNUAL_REPORT');
    expect(
      classifySearchResult(
        item({
          mimeType: 'application/pdf',
          url: 'https://example.invalid/fil',
        }),
        'ANNUAL_REPORT',
      ),
    ).toBe('POTENTIAL_ANNUAL_REPORT');
    expect(
      classifySearchResult(
        item({
          title: 'Årsredovisning 2025',
          url: 'https://example.invalid/ar',
        }),
        'ANNUAL_REPORT',
      ),
    ).toBe('POTENTIAL_ANNUAL_REPORT');
  });

  it('IRRELEVANT för ANNUAL_REPORT-intent utan några dokumentsignaler', () => {
    expect(
      classifySearchResult(
        item({ url: 'https://example.invalid/kontakt' }),
        'ANNUAL_REPORT',
      ),
    ).toBe('IRRELEVANT');
  });

  it('POTENTIAL_WEBSITE för OFFICIAL_WEBSITE-intent utan dokumentsignaler', () => {
    expect(
      classifySearchResult(
        item({ url: 'https://example.invalid/' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('POTENTIAL_WEBSITE');
  });

  it('DIRECTORY för kända katalog-/förvaltarsidor - ALDRIG en webbplatskandidat (BRF-024E DEL 14/15)', () => {
    expect(
      classifySearchResult(
        item({ url: 'https://www.allabolag.se/5560001234/brf-exempelgatan' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('DIRECTORY');
    expect(
      classifySearchResult(
        item({ url: 'https://www.svenskbrf.se/forening/partille/1' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('DIRECTORY');
    expect(
      classifySearchResult(
        item({ url: 'https://www.hitta.se/company/123' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('DIRECTORY');
  });

  it('en subdomän till en känd katalogsida klassificeras också som DIRECTORY', () => {
    expect(
      classifySearchResult(
        item({ url: 'https://www.allabolag.se/subsida' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('DIRECTORY');
  });

  it('DIRECTORY vinner över IRRELEVANT/POTENTIAL_WEBSITE - en katalogsida blir aldrig felaktigt en vanlig webbplatskandidat', () => {
    const classification = classifySearchResult(
      item({
        url: 'https://allabolag.se/foretag/brf-exempelgatan',
        title: 'Brf Exempelgatan - Allabolag',
      }),
      'OFFICIAL_WEBSITE',
    );
    expect(classification).not.toBe('POTENTIAL_WEBSITE');
    expect(classification).toBe('DIRECTORY');
  });

  it('IRRELEVANT för OFFICIAL_WEBSITE-intent när träffen ser ut som en PDF', () => {
    expect(
      classifySearchResult(
        item({ url: 'https://example.invalid/ar-2025.pdf' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('IRRELEVANT');
  });

  it('en titel/snippet med ordet "BRF" gör INTE resultatet mer trovärdigt - klassificeringen bryr sig bara om typ, inte identitet', () => {
    const withBrfWord = classifySearchResult(
      item({ title: 'BRF BRF BRF', snippet: 'BRF BRF BRF' }),
      'OFFICIAL_WEBSITE',
    );
    const without = classifySearchResult(
      item({ title: 'Något annat', snippet: 'Något annat' }),
      'OFFICIAL_WEBSITE',
    );
    expect(withBrfWord).toBe(without);
  });
});

describe('KNOWN_DIRECTORY_HOSTNAMES - allabrf.se/bolagsfakta.se (BRF-024E1, empiriskt verifierat via livepilot)', () => {
  it('1. allabrf.se + OFFICIAL_WEBSITE-intent klassificeras ALDRIG som POTENTIAL_WEBSITE, oavsett identitetsträff', () => {
    const classification = classifySearchResult(
      item({
        url: 'https://www.allabrf.se/brf-exempelgatan-partille',
        title: 'Brf Exempelgatan',
      }),
      'OFFICIAL_WEBSITE',
    );
    expect(classification).toBe('DIRECTORY');
    expect(classification).not.toBe('POTENTIAL_WEBSITE');
  });

  it('2. bolagsfakta.se + OFFICIAL_WEBSITE-intent klassificeras ALDRIG som POTENTIAL_WEBSITE, oavsett identitetsträff', () => {
    const classification = classifySearchResult(
      item({
        url: 'https://www.bolagsfakta.se/7164441516-Brf_Exempelgatan',
        title: 'Brf Exempelgatan',
      }),
      'OFFICIAL_WEBSITE',
    );
    expect(classification).toBe('DIRECTORY');
    expect(classification).not.toBe('POTENTIAL_WEBSITE');
  });

  it('3. en riktig, icke-katalog BRF-domän förblir en möjlig webbplatskandidat (klassificeringen blockerar bara KÄNDA kataloger)', () => {
    const classification = classifySearchResult(
      item({ url: 'https://www.brf-exempelgatan-partille.se/' }),
      'OFFICIAL_WEBSITE',
    );
    expect(classification).toBe('POTENTIAL_WEBSITE');
  });

  it('4. en PDF på allabrf.se klassificeras fortsatt som POTENTIAL_ANNUAL_REPORT för ANNUAL_REPORT-intent - katalogspärren gäller ENDAST OFFICIAL_WEBSITE', () => {
    const classification = classifySearchResult(
      item({ url: 'https://www.allabrf.se/rails/active_storage/ar-2025.pdf' }),
      'ANNUAL_REPORT',
    );
    expect(classification).toBe('POTENTIAL_ANNUAL_REPORT');
  });

  it('5. katalog-hostname påverkar INTE ANNUAL_REPORT-klassificeringen alls - samma resultat som en icke-katalogdomän utan dokumentsignal', () => {
    const directoryHost = classifySearchResult(
      item({ url: 'https://www.bolagsfakta.se/kontakt' }),
      'ANNUAL_REPORT',
    );
    const nonDirectoryHost = classifySearchResult(
      item({ url: 'https://www.example-brf.invalid/kontakt' }),
      'ANNUAL_REPORT',
    );
    expect(directoryHost).toBe('IRRELEVANT');
    expect(directoryHost).toBe(nonDirectoryHost);
  });
});

describe('classifyRawSearchResults (DUPLICATE, DEL 14)', () => {
  it('markerar andra/senare förekomster av samma normaliserade URL som DUPLICATE', () => {
    const raw = classifyRawSearchResults([
      {
        item: item({ url: 'https://example.invalid/a', rank: 1 }),
        query: 'q1',
        intent: 'OFFICIAL_WEBSITE',
      },
      {
        item: item({ url: 'https://example.invalid/a/', rank: 3 }),
        query: 'q2',
        intent: 'OFFICIAL_WEBSITE',
      },
    ]);
    expect(raw[0].classification).toBe('POTENTIAL_WEBSITE');
    expect(raw[1].classification).toBe('DUPLICATE');
  });
});

describe('dedupeSearchResults (BRF-024D DEL 13)', () => {
  it('samma URL funnen av flera queries blir EN observation, men provenance för samtliga queries bevaras', () => {
    const deduped = dedupeSearchResults([
      {
        item: item({ url: 'https://example.invalid/', rank: 3 }),
        query: '"Brf X"',
        intent: 'OFFICIAL_WEBSITE',
      },
      {
        item: item({ url: 'https://example.invalid/', rank: 1 }),
        query: '"Brf X" Göteborg',
        intent: 'OFFICIAL_WEBSITE',
      },
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].bestRank).toBe(1); // bästa (lägsta) rank vinner
    expect(deduped[0].foundByQueries).toHaveLength(2);
  });

  it('två olika URL:er blir två separata observationer', () => {
    const deduped = dedupeSearchResults([
      {
        item: item({ url: 'https://example.invalid/a' }),
        query: 'q1',
        intent: 'OFFICIAL_WEBSITE',
      },
      {
        item: item({ url: 'https://example.invalid/b' }),
        query: 'q1',
        intent: 'OFFICIAL_WEBSITE',
      },
    ]);
    expect(deduped).toHaveLength(2);
  });
});

describe('classifySearchResult - MANAGER_PAGE/BROKER_SITE (BRF-026B)', () => {
  it('klassificerar en hsb.se-träff som POTENTIAL_MANAGER_PAGE trots att hsb.se är en KNOWN_DIRECTORY_HOSTNAME för OFFICIAL_WEBSITE', () => {
    const classification = classifySearchResult(
      item({ url: 'https://www.hsb.se/goteborg/brf-exempel/' }),
      'MANAGER_PAGE',
    );
    expect(classification).toBe('POTENTIAL_MANAGER_PAGE');
  });

  it('klassificerar en riksbyggen.se-träff som POTENTIAL_MANAGER_PAGE', () => {
    const classification = classifySearchResult(
      item({ url: 'https://www.riksbyggen.se/brf/exempel/' }),
      'MANAGER_PAGE',
    );
    expect(classification).toBe('POTENTIAL_MANAGER_PAGE');
  });

  it('klassificerar en hemnet.se-träff som POTENTIAL_BROKER_PAGE', () => {
    const classification = classifySearchResult(
      item({ url: 'https://www.hemnet.se/bostad/123' }),
      'BROKER_SITE',
    );
    expect(classification).toBe('POTENTIAL_BROKER_PAGE');
  });

  it('UNSAFE_URL vinner fortfarande över MANAGER_PAGE/BROKER_SITE-klassificering', () => {
    expect(
      classifySearchResult(
        item({ url: 'http://127.0.0.1/admin' }),
        'MANAGER_PAGE',
      ),
    ).toBe('UNSAFE_URL');
    expect(
      classifySearchResult(
        item({ url: 'http://127.0.0.1/admin' }),
        'BROKER_SITE',
      ),
    ).toBe('UNSAFE_URL');
  });
});

describe('KNOWN_DIRECTORY_HOSTNAMES - BRF-050 DEL 3, empiriskt verifierat via en riktig skarp körning', () => {
  it('krafman.se + OFFICIAL_WEBSITE-intent klassificeras ALDRIG som POTENTIAL_WEBSITE - verkligt fynd (Brf Lorensberg 1976/Segelsömmaren fick VERY_HIGH-identitet men 0 styrelsedata)', () => {
    const classification = classifySearchResult(
      item({
        url: 'https://krafman.se/bostadsrattsforeningen-lorensberg-1976/7696089510/sammanfattning',
      }),
      'OFFICIAL_WEBSITE',
    );
    expect(classification).toBe('DIRECTORY');
  });

  it('syna.se (och subdomänen upplysningar.syna.se) klassificeras ALDRIG som POTENTIAL_WEBSITE - verkligt fynd: gav aggregatorns EGEN kontaktuppgift ("support@syna.se") felaktigt lagrad som BRF-kontakt', () => {
    expect(
      classifySearchResult(
        item({
          url: 'https://upplysningar.syna.se/foretag/7696089684/bostadsrattsforeningen-sybagen-i-lunden',
        }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('DIRECTORY');
    expect(
      classifySearchResult(
        item({ url: 'https://www.syna.se/kontakt' }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('DIRECTORY');
  });

  it('cylex.se (och subdomäner som savedalen.cylex.se) klassificeras ALDRIG som POTENTIAL_WEBSITE - verkligt fynd (BRF-063): en Cylex-katalogsida för "HSB Brf Bockemossen i Partille" fick VERY_HIGH identitetskonfidens och skapades som en BRF_WEBSITE-kandidat innan denna domän lades till denylistan', () => {
    expect(
      classifySearchResult(
        item({
          url: 'https://savedalen.cylex.se/company/hsb+brf+bockemossen+i+partille-10989605.html',
        }),
        'OFFICIAL_WEBSITE',
      ),
    ).toBe('DIRECTORY');
  });

  it('BRF-068 DEL 4: kreditrapporten.se/northdata.com (BRF-058:s kreditupplysnings-/företagsdatasajter) klassificeras ALDRIG som POTENTIAL_WEBSITE', () => {
    for (const url of [
      'https://www.kreditrapporten.se/foretag/brf-exempel-769608-9684',
      'https://www.northdata.com/Brf%20Exempel,%20Göteborg/769608-9684',
    ]) {
      expect(classifySearchResult(item({ url }), 'OFFICIAL_WEBSITE')).toBe(
        'DIRECTORY',
      );
    }
  });

  it('BRF-070 DEL 2: öppettider.nu (Punycode OCH bokstavlig Unicode-indata) klassificeras ALDRIG som POTENTIAL_WEBSITE', () => {
    for (const url of [
      // Det verkliga, redan Punycode-kodade fallet (HSB Brf Betel i Göteborg).
      'https://xn--ppettider-z7a.nu/hsb-brf-betel-i-goteborg-goteborg/1UU0ImCE',
      // Bokstavlig Unicode-indata - `new URL()` normaliserar denna till EXAKT
      // samma Punycode-hostnamn ovan innan klassificeringen någonsin körs
      // (verifierat direkt, se result-classification.ts:s kommentar).
      'https://öppettider.nu/hsb-brf-betel-i-goteborg-goteborg/1UU0ImCE',
    ]) {
      expect(classifySearchResult(item({ url }), 'OFFICIAL_WEBSITE')).toBe(
        'DIRECTORY',
      );
      expect(isKnownDirectoryHost(new URL(url).hostname)).toBe(true);
    }
  });

  it('BRF-068 DEL 10/12: generiska molnlagrings-/CDN-domäner (storage.googleapis.com, en delivery.rocketcdn.me-nod) klassificeras ALDRIG som POTENTIAL_WEBSITE', () => {
    for (const url of [
      'https://storage.googleapis.com/some-bucket/arsredovisning.pdf',
      'https://70f48202.delivery.rocketcdn.me/wp-content/uploads/arsredovisning.pdf',
    ]) {
      expect(classifySearchResult(item({ url }), 'OFFICIAL_WEBSITE')).toBe(
        'DIRECTORY',
      );
    }
  });

  it('BRF-069: northdata.de/jensnylander.com/lundin.se klassificeras ALDRIG som POTENTIAL_WEBSITE - verkliga fynd från live-verifiering av website-review-sidan', () => {
    for (const url of [
      // Samma Northdata-tjänst som northdata.com, bara tysk landsdomän.
      'https://www.northdata.de/Bostadsr%C3%A4ttsf%C3%B6reningen%20Hag%C3%A5ker%20Park,%20M%C3%B6lndal/ON%207696152219',
      // Ett AI-baserat verktyg för kommunala fakturor - "leverantörer" = mottagare av kommunala betalningar, inte föreningens egen sida.
      'https://kommun.jensnylander.com/leverantorer/bostadsrattsforeningen-holme-hill-64820',
      // Lundin Fastighetsbyrå - en riktig mäklarfirma, samma mönster som hemnet.se/svenskfast.se.
      'https://www.lundin.se/beskrivning/cmbolgh50vq91enkb4hnamm',
      // Uttrycklig BRF-sökkatalog ("Sök BRF — org.nr, adress och kontakt").
      'https://www.brfinfo.se/brf/bostadsrattsforening-gokegards-tun-7696405237',
      // Generell företagsuppslagstjänst (URL:en avslöjar "MainOrganizationPage").
      'https://www.slussen.biz/Home/MainOrganizationPage?orgId=21232',
      // Generell företagsuppslagstjänst (URL:en avslöjar "detail/overview/<org.nr>").
      'https://www.rating.se/detail/overview/7520000543',
    ]) {
      expect(classifySearchResult(item({ url }), 'OFFICIAL_WEBSITE')).toBe(
        'DIRECTORY',
      );
    }
  });

  it('BRF-140 (efter BRF-139): Fastighetsbyrån (.se/.com samt dokumentfilvärden media.fastighetsbyran.se) klassificeras ALDRIG som POTENTIAL_WEBSITE', () => {
    for (const url of [
      'https://www.fastighetsbyran.se/objekt/123',
      'https://www.fastighetsbyran.com/sv/sverige/objekt/?objektID=123',
      'https://media.fastighetsbyran.se/Fil/16393349',
    ]) {
      expect(classifySearchResult(item({ url }), 'OFFICIAL_WEBSITE')).toBe(
        'DIRECTORY',
      );
      expect(isKnownDirectoryHost(new URL(url).hostname)).toBe(true);
    }
  });

  it('boolag.se klassificeras ALDRIG som POTENTIAL_WEBSITE - verkligt fynd: samma kontaminationsmönster som syna.se (Brf Norra Liden 5-23)', () => {
    const classification = classifySearchResult(
      item({
        url: 'https://boolag.se/bolag/Brf%20Norra%20Liden%205-23/7164439395/abc',
      }),
      'OFFICIAL_WEBSITE',
    );
    expect(classification).toBe('DIRECTORY');
  });

  it('hittabrf.se/anbudskollen.se/brfdata.se (BRF-048:s ursprungliga tre, nu kodifierade) klassificeras ALDRIG som POTENTIAL_WEBSITE', () => {
    for (const url of [
      'https://www.hittabrf.se/brf.asp?Organisationsnr=769608-9684',
      'https://anbudskollen.se/brf-sybagen-i-lunden-goteborg/info_bilder',
      'https://www.brfdata.se/forening/1234',
    ]) {
      expect(classifySearchResult(item({ url }), 'OFFICIAL_WEBSITE')).toBe(
        'DIRECTORY',
      );
    }
  });

  it('booli.se/hemnet.se/lansfast.se/boappa.se/nyvymaklare.se/svenskfast.se (mäklar-/bostadsannonssidor) klassificeras ALDRIG som POTENTIAL_WEBSITE för OFFICIAL_WEBSITE-avsikt', () => {
    for (const url of [
      'https://www.booli.se/bostadsrattsforening/44184',
      'https://www.hemnet.se/bostadsrattsforening/brf-topasgarden-6585',
      'https://www.lansfast.se/hitta/bostadsratt/vastra-gotaland/goteborg',
      'https://boappa.se/brf-topasgarden-vastra-frolunda',
      'https://www.nyvymaklare.se/till-salu/beskrivning/OBJ22172',
      // BRF-068 DEL 4: verkligt fynd (global domäninventering) - två riktiga
      // kandidater (Häradsgatan 26-30, Kvarnbyfallet) fick VERY_HIGH
      // identitetskonfidens på denna mäklarsajt.
      'https://www.svenskfast.se/bostadsratt/vastra-gotaland/molndal/molndal/haradsgatan-28b/394654',
    ]) {
      expect(classifySearchResult(item({ url }), 'OFFICIAL_WEBSITE')).toBe(
        'DIRECTORY',
      );
    }
  });

  it('hemnet.se förblir OFÖRÄNDRAT POTENTIAL_BROKER_PAGE för BROKER_SITE-avsikt - katalogspärren gäller UTESLUTANDE OFFICIAL_WEBSITE (ingen regression av den redan existerande mäklarsidesökningen)', () => {
    expect(
      classifySearchResult(
        item({ url: 'https://www.hemnet.se/bostad/123' }),
        'BROKER_SITE',
      ),
    ).toBe('POTENTIAL_BROKER_PAGE');
  });
});
