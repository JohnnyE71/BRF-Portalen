import {
  LantmaterietAddressLookup,
  LantmaterietLookupOutcome,
  NoopLantmaterietAddressLookup,
} from './lantmateriet-address-lookup';
import {
  AddressInput,
  resolvePhysicalAddress,
} from './physical-address-resolver';

const now = () => new Date('2026-09-08T10:00:00.000Z');
const noop = new NoopLantmaterietAddressLookup();
const local = (
  street: string | null,
  careOf: string | null = null,
  postalCode: string | null = '431 60',
  postalCity: string | null = 'MÖLNDAL',
): AddressInput => ({
  source: 'BRF_RECORD',
  sourceReference: 'Brf.correspondence* (uppdaterad 2026-09-06)',
  address: { careOf, street, postalCode, postalCity },
});
const snapshot = (
  street: string | null,
  careOf: string | null = null,
  postalCode: string | null = '43160',
  postalCity: string | null = 'Mölndal',
): AddressInput => ({
  source: 'BOLAGSVERKET',
  sourceReference: 'BolagsverketOrganisation snap-1 (hämtad 2026-09-06)',
  address: { careOf, street, postalCode, postalCity },
});
function fakeLookup(
  outcome: LantmaterietLookupOutcome,
): LantmaterietAddressLookup & { calls: number } {
  const l = {
    enabled: true,
    calls: 0,
    lookup() {
      l.calls++;
      return Promise.resolve(outcome);
    },
  };
  return l;
}

describe('BRF-117A PhysicalPropertyResolver', () => {
  it('Dalen-formen: lokalt fält tomt, snapshot fysisk ⇒ CANDIDATE från BOLAGSVERKET, aldrig VERIFIED, ingen skrivning', async () => {
    const r = await resolvePhysicalAddress(
      'brf-1',
      [local(null, null, null, null), snapshot('Växthusgatan 20 B')],
      noop,
      now,
    );
    expect(r.status).toBe('CANDIDATE');
    expect(r.primary?.source).toBe('BOLAGSVERKET');
    expect(r.primary?.normalized?.display).toBe(
      'Växthusgatan 20 B, 431 60 Mölndal',
    );
    expect(r.resolutionMethod).toBe('VALUE_SHAPE_ONLY');
    expect(r.confidence).toBe('LOW');
    expect(r.lantmateriet.attempted).toBe(false);
    expect(r.lantmateriet.requests).toBe(0);
    expect(r.applied).toBe(false);
    expect(r.notes.join(' ')).toMatch(
      /Endast Bolagsverket-snapshot bär en fysisk adressform/,
    );
  });
  it('Kerstins-formen: båda källorna samma fysiska adress ⇒ CANDIDATE med MEDIUM confidence - fortfarande inte VERIFIED', async () => {
    const r = await resolvePhysicalAddress(
      'brf-2',
      [
        local('HELGAS VÄG 15', null, '433 51', 'ÖJERSJÖ'),
        snapshot('Helgas väg 15', null, '43351', 'Öjersjö'),
      ],
      noop,
      now,
    );
    expect(r.status).toBe('CANDIDATE');
    expect(r.confidence).toBe('MEDIUM');
    expect(r.distinctPhysicalAddresses).toEqual([
      'Helgas Väg 15, 433 51 Öjersjö',
    ]);
    expect(r.status).not.toBe('VERIFIED');
  });
  it('Doktor Lindh-/Guldmyntet-formerna: box och c/o ⇒ UNRESOLVED utan Lantmäteriet-anrop', async () => {
    const lookup = fakeLookup({ kind: 'NO_MATCH', requests: 1 });
    const lindh = await resolvePhysicalAddress(
      'brf-3',
      [
        local('NABO 18056, Box 843', null, '85123', 'SUNDSVALL'),
        snapshot('NABO 18056, Box 843', null, '85123', 'SUNDSVALL'),
      ],
      lookup,
      now,
    );
    const guld = await resolvePhysicalAddress(
      'brf-4',
      [
        local('Box 31060', 'c/o Riksbyggen', '40032', 'GÖTEBORG'),
        snapshot('Box 31060', 'c/o Riksbyggen', '40032', 'GÖTEBORG'),
      ],
      lookup,
      now,
    );
    expect(lindh.status).toBe('UNRESOLVED');
    expect(guld.status).toBe('UNRESOLVED');
    expect(lookup.calls).toBe(0);
    expect(lindh.candidates.every((c) => !c.eligible)).toBe(true);
    expect(lindh.notes.join(' ')).toMatch(/boxadress/);
  });
  it('förvaltaradress avvisas som kandidat även när orten är en riktig stad', async () => {
    const r = await resolvePhysicalAddress(
      'brf-5',
      [local('KUNDNR 453785 FE 231', null, '831 88', 'ÖSTERSUND')],
      noop,
      now,
    );
    expect(r.status).toBe('UNRESOLVED');
    expect(r.candidates[0].shape).toBe('MANAGER_ADDRESS');
  });
  it('helt tomt underlag ⇒ NOT_APPLICABLE', async () => {
    const r = await resolvePhysicalAddress(
      'brf-6',
      [local(null, null, null, null)],
      noop,
      now,
    );
    expect(r.status).toBe('NOT_APPLICABLE');
  });
  it('två olika fysiska adresser (Grankotten-formen: 11 vs 13) ⇒ CONFLICT, ingen primary, ingen vinnare', async () => {
    const lookup = fakeLookup({ kind: 'NO_MATCH', requests: 1 });
    const r = await resolvePhysicalAddress(
      'brf-7',
      [
        local('Toppsegelsgatan 11', null, '41766', 'GÖTEBORG'),
        snapshot('Toppsegelsgatan 13', null, '41766', 'Göteborg'),
      ],
      lookup,
      now,
    );
    expect(r.status).toBe('CONFLICT');
    expect(r.primary).toBeNull();
    expect(r.conflicts).toHaveLength(2);
    expect(lookup.calls).toBe(0);
  });
  it('"20" och "20 B" är olika adresser ⇒ CONFLICT, aldrig samma byggnad utan stöd', async () => {
    const r = await resolvePhysicalAddress(
      'brf-8',
      [local('Växthusgatan 20'), snapshot('Växthusgatan 20 B')],
      noop,
      now,
    );
    expect(r.status).toBe('CONFLICT');
  });
  it('Lantmäteriet exakt träff ⇒ VERIFIED med objektidentitet och HIGH confidence', async () => {
    const lookup = fakeLookup({
      kind: 'MATCHES',
      requests: 1,
      references: [
        {
          objektidentitet: '10000008-cafe-cafe-cafe-100000000002',
          adress: 'Växthusgatan 20B',
          adressComponents: null,
        },
      ],
    });
    const r = await resolvePhysicalAddress(
      'brf-9',
      [snapshot('Växthusgatan 20 B')],
      lookup,
      now,
    );
    expect(r.status).toBe('VERIFIED');
    expect(r.resolutionMethod).toBe('LANTMATERIET_FRITEXT');
    expect(r.confidence).toBe('HIGH');
    expect(r.lantmateriet.matches[0]).toEqual({
      objektidentitet: '10000008-cafe-cafe-cafe-100000000002',
      adress: 'Växthusgatan 20B',
      exactHouseNumber: true,
    });
    expect(r.lantmateriet.requests).toBe(1);
    expect(lookup.calls).toBe(1);
  });
  it('BRF-117B: Lantmäteriets riktiga etikettformat ("Kommun Trakt Gata Nummer Postnummer Postort") ger ändå VERIFIED - upptäckt via en riktig Dalen nr 26-pilot mot Lantmäteriet, inte bara antaget', async () => {
    const lookup = fakeLookup({
      kind: 'MATCHES',
      requests: 1,
      references: [
        {
          objektidentitet: '5eab6b06-7610-4c59-9fc7-b9a3c4f203f0',
          adress: 'Mölndal Fässberg Växthusgatan 20B 43160 Mölndal',
          adressComponents: null,
        },
      ],
    });
    const r = await resolvePhysicalAddress(
      'brf-dalen-26',
      [snapshot('Växthusgatan 20 B')],
      lookup,
      now,
    );
    expect(r.status).toBe('VERIFIED');
    expect(r.lantmateriet.matches[0]).toEqual({
      objektidentitet: '5eab6b06-7610-4c59-9fc7-b9a3c4f203f0',
      adress: 'Mölndal Fässberg Växthusgatan 20B 43160 Mölndal',
      exactHouseNumber: true,
    });
  });
  it('BRF-117B: kommun-prefixat etikettformat men FEL husnummer i etiketten ⇒ fortfarande ingen exakt träff (prefixfixen "räddar" aldrig ett genuint annat husnummer)', async () => {
    const lookup = fakeLookup({
      kind: 'MATCHES',
      requests: 1,
      references: [
        {
          objektidentitet: 'x',
          adress: 'Mölndal Fässberg Växthusgatan 22 43160 Mölndal',
          adressComponents: null,
        },
      ],
    });
    const r = await resolvePhysicalAddress(
      'brf-dalen-26b',
      [snapshot('Växthusgatan 20 B')],
      lookup,
      now,
    );
    expect(r.status).toBe('CONFLICT');
  });
  it('Lantmäteriet träff med annat husnummer ⇒ CONFLICT (inget tyst val)', async () => {
    const lookup = fakeLookup({
      kind: 'MATCHES',
      requests: 1,
      references: [
        {
          objektidentitet: 'a',
          adress: 'Växthusgatan 20',
          adressComponents: null,
        },
        {
          objektidentitet: 'b',
          adress: 'Växthusgatan 22',
          adressComponents: null,
        },
      ],
    });
    const r = await resolvePhysicalAddress(
      'brf-10',
      [snapshot('Växthusgatan 20 B')],
      lookup,
      now,
    );
    expect(r.status).toBe('CONFLICT');
    expect(r.conflicts[0]).toMatch(/ingen med exakt husnummer/);
  });
  it('Lantmäteriet NO_MATCH eller UNAVAILABLE (403/timeout) ⇒ kandidaten kvarstår som CANDIDATE, aldrig VERIFIED', async () => {
    const noMatch = await resolvePhysicalAddress(
      'brf-11',
      [snapshot('Växthusgatan 20 B')],
      fakeLookup({ kind: 'NO_MATCH', requests: 1 }),
      now,
    );
    expect(noMatch.status).toBe('CANDIDATE');
    expect(noMatch.lantmateriet.outcome).toBe('NO_MATCH');
    const forbidden = await resolvePhysicalAddress(
      'brf-12',
      [snapshot('Växthusgatan 20 B')],
      fakeLookup({
        kind: 'UNAVAILABLE',
        reason: 'FORBIDDEN',
        httpStatus: 403,
        note: 'Scope validation failed',
        requests: 1,
      }),
      now,
    );
    expect(forbidden.status).toBe('CANDIDATE');
    expect(forbidden.notes.join(' ')).toMatch(/FORBIDDEN, HTTP 403/);
    const timeout = await resolvePhysicalAddress(
      'brf-13',
      [snapshot('Växthusgatan 20 B')],
      fakeLookup({
        kind: 'UNAVAILABLE',
        reason: 'TIMEOUT',
        httpStatus: null,
        note: 'timeout',
        requests: 1,
      }),
      now,
    );
    expect(timeout.status).toBe('CANDIDATE');
  });
  it('resultatformen är multi-building-säker: listor för kandidater, byggnader och fastigheter, primary bara en pekare', async () => {
    const r = await resolvePhysicalAddress(
      'brf-14',
      [snapshot('Växthusgatan 20 B')],
      noop,
      now,
    );
    expect(Array.isArray(r.candidates)).toBe(true);
    expect(Array.isArray(r.buildings)).toBe(true);
    expect(Array.isArray(r.properties)).toBe(true);
    expect(Array.isArray(r.distinctPhysicalAddresses)).toBe(true);
    expect(r.resolvedAt).toBe('2026-09-08T10:00:00.000Z');
  });

  describe('BRF-117C: verkliga BRF-formar upptäckta i valideringspiloten (regressionsfixturer)', () => {
    it('Björnskidan-formen: lokalt fält är en ren gatuadress, Bolagsverket-snapshot har SAMMA gata men med en personlig c/o ⇒ endast lokalt fält är kandidat', async () => {
      const r = await resolvePhysicalAddress(
        'brf-björnskidan',
        [
          local('Fredsgatan 15'),
          snapshot('Fredsgatan 15', 'C/o Lennart Håman'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CANDIDATE');
      expect(r.primary?.source).toBe('BRF_RECORD');
      expect(
        r.candidates.find((c) => c.source === 'BOLAGSVERKET')?.eligible,
      ).toBe(false);
    });
    it('Furan 12-formen: lokalt fält har en personlig c/o, Bolagsverket-snapshot har SAMMA gata utan c/o ⇒ endast snapshoten är kandidat', async () => {
      const r = await resolvePhysicalAddress(
        'brf-furan-12',
        [
          local('Föreningsgatan 16 A', 'c/o Lena Nyström'),
          snapshot('Föreningsgatan 16 A'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CANDIDATE');
      expect(r.primary?.source).toBe('BOLAGSVERKET');
      expect(
        r.candidates.find((c) => c.source === 'BRF_RECORD')?.eligible,
      ).toBe(false);
    });
    it('Grankotten nr 2-formen: exakt det verkliga fallet (Toppsegelsgatan 11 vs 13) ⇒ CONFLICT, ingen Lantmäteriet-kandidat väljs automatiskt', async () => {
      const lookup = fakeLookup({
        kind: 'MATCHES',
        requests: 1,
        references: [],
      });
      const r = await resolvePhysicalAddress(
        'brf-grankotten-2',
        [local('Toppsegelsgatan 11'), snapshot('Toppsegelsgatan 13')],
        lookup,
        now,
      );
      expect(r.status).toBe('CONFLICT');
      expect(r.primary).toBeNull();
      expect(lookup.calls).toBe(0); // CONFLICT avgörs lokalt - Lantmäteriet behöver aldrig kontaktas.
    });
    it('Flintgodset-formen: box + c/o i BÅDA källorna ⇒ UNRESOLVED, noll Lantmäteriet-anrop', async () => {
      const lookup = fakeLookup({
        kind: 'MATCHES',
        requests: 1,
        references: [],
      });
      const r = await resolvePhysicalAddress(
        'brf-flintgodset',
        [
          local('Box 31060', 'c/o Riksbyggen'),
          snapshot('Box 31060', 'c/o Riksbyggen'),
        ],
        lookup,
        now,
      );
      expect(r.status).toBe('UNRESOLVED');
      expect(lookup.calls).toBe(0);
    });
  });

  describe('BRF-122A STEG 8 — pre-resolution shared-address collision guard', () => {
    function fakeRiskLookup(
      level: 'NONE' | 'HIGH',
      reason: string | null = 'testrisk',
    ) {
      const l = {
        calls: 0,
        assess() {
          l.calls++;
          return Promise.resolve({
            level,
            sharedByCount: level === 'HIGH' ? 3 : 0,
            reason: level === 'HIGH' ? reason : null,
          });
        },
      };
      return l;
    }

    it('HIGH risk ⇒ CANDIDATE, Lantmäteriet-uppslaget hoppas HELT över (sparar ett externt anrop)', async () => {
      const lookup = fakeLookup({
        kind: 'MATCHES',
        requests: 1,
        references: [
          {
            objektidentitet: 'x',
            adress: 'Gösta Berlings gata 32',
            adressComponents: null,
          },
        ],
      });
      const risk = fakeRiskLookup(
        'HIGH',
        'Adressen delas av en förvaltares andra klienter.',
      );
      const r = await resolvePhysicalAddress(
        'brf-manager-address',
        [local('Gösta Berlings gata 32', null, '424 48', 'HISINGS BACKA')],
        lookup,
        now,
        risk,
      );
      expect(r.status).toBe('CANDIDATE');
      expect(lookup.calls).toBe(0);
      expect(risk.calls).toBe(1);
      expect(r.notes.join(' ')).toMatch(/hoppades över/);
      expect(r.notes.join(' ')).toMatch(/förvaltares andra klienter/);
    });

    it('NONE risk ⇒ Lantmäteriet-uppslaget körs normalt, VERIFIED om det matchar (oförändrat beteende)', async () => {
      const lookup = fakeLookup({
        kind: 'MATCHES',
        requests: 1,
        references: [
          {
            objektidentitet: 'obj-1',
            adress: 'Växthusgatan 20B',
            adressComponents: null,
          },
        ],
      });
      const risk = fakeRiskLookup('NONE');
      const r = await resolvePhysicalAddress(
        'brf-normal',
        [local('Växthusgatan 20 B')],
        lookup,
        now,
        risk,
      );
      expect(r.status).toBe('VERIFIED');
      expect(lookup.calls).toBe(1);
      expect(risk.calls).toBe(1);
    });

    it('ingen risklookup angiven (befintliga anropare/tester) ⇒ Noop-standard, exakt samma beteende som innan BRF-122A', async () => {
      const lookup = fakeLookup({
        kind: 'MATCHES',
        requests: 1,
        references: [
          {
            objektidentitet: 'obj-1',
            adress: 'Växthusgatan 20B',
            adressComponents: null,
          },
        ],
      });
      const r = await resolvePhysicalAddress(
        'brf-legacy',
        [local('Växthusgatan 20 B')],
        lookup,
        now,
      );
      expect(r.status).toBe('VERIFIED');
      expect(lookup.calls).toBe(1);
    });
  });

  describe('BRF-145: postal-tolerant fysisk gatuadressidentitet', () => {
    it('PASS — samma gata/husnummer/suffix, olika postnummer ⇒ INTE CONFLICT (klassificeringen i sig kräver inget Lantmäteriet-anrop - att status sedan tillåts gå vidare dit är en SEPARAT, redan befintlig fråga)', async () => {
      const lookup = fakeLookup({ kind: 'NO_MATCH', requests: 1 });
      const r = await resolvePhysicalAddress(
        'brf-postal-1',
        [
          local('Kristinelundsgatan 5', null, '41135', 'GÖTEBORG'),
          snapshot('Kristinelundsgatan 5', null, '41137', 'Göteborg'),
        ],
        lookup,
        now,
      );
      expect(r.status).not.toBe('CONFLICT');
      expect(r.distinctPhysicalAddresses).toHaveLength(1);
      expect(r.notes.join(' ')).toMatch(
        /samma fysiska gata\/husnummer.*olika postnummer\/ort/,
      );
    });

    it('PASS — samma gata/husnummer/suffix, olika postnummer, ingen risk för delad adress ⇒ tillåts fortsätta till (en fejkad) Lantmäteriet-kontroll - CONFLICT-spärren är den ENDA saken som togs bort, inget annat', async () => {
      const lookup = fakeLookup({ kind: 'NO_MATCH', requests: 1 });
      await resolvePhysicalAddress(
        'brf-postal-1b',
        [
          local('Kristinelundsgatan 5', null, '41135', 'GÖTEBORG'),
          snapshot('Kristinelundsgatan 5', null, '41137', 'Göteborg'),
        ],
        lookup,
        now,
      );
      expect(lookup.calls).toBe(1);
    });

    it('PASS — samma gata/husnummer, olika postort (locality) med i övrigt identisk fysisk identitet ⇒ INTE CONFLICT', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-2',
        [
          local(
            'Charlotte Löwenskölds Gränd 4',
            null,
            '42262',
            'HISINGS BACKA',
          ),
          snapshot(
            'Charlotte Löwenskölds Gränd 4',
            null,
            '42248',
            'Hisings Backa',
          ),
        ],
        noop,
        now,
      );
      expect(r.status).not.toBe('CONFLICT');
      expect(r.distinctPhysicalAddresses).toHaveLength(1);
    });

    it('FAIL — 10 vs 10A förblir CONFLICT (suffix ignoreras aldrig, även vid identisk postort)', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-3',
        [
          local('Riddaregatan 19', null, '41138', 'GÖTEBORG'),
          snapshot('Riddaregatan 19 A', null, '41138', 'Göteborg'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CONFLICT');
    });

    it('FAIL — 10A vs 10B förblir CONFLICT (suffix approximeras aldrig)', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-4',
        [
          local('Sveagatan 2 B', null, '41314', 'GÖTEBORG'),
          snapshot('Sveagatan 2 A', null, '41314', 'Göteborg'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CONFLICT');
    });

    it('FAIL — 10 vs 12 förblir CONFLICT (bashusnummer approximeras aldrig, inte ens vid identisk postort)', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-5',
        [
          local('Åbybergsgatan 47', null, '43131', 'MÖLNDAL'),
          snapshot('Åbybergsgatan 49', null, '43131', 'Mölndal'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CONFLICT');
    });

    it('FAIL — olika gatunamn förblir CONFLICT även när postnummer/ort är identiska', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-6',
        [
          local('Stampgatan 46', null, '41101', 'GÖTEBORG'),
          snapshot('Godhemsgatan 13', null, '41101', 'Göteborg'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CONFLICT');
    });

    it('FAIL — en stavningsvariant av gatunamnet (Levenshtein-lik) auto-resolvas ALDRIG - ingen fuzzy street-matchning', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-7',
        [
          local('Glsötorpsvägen 22', null, '41743', 'GÖTEBORG'),
          snapshot('Glöstorpsvägen 22', null, '41743', 'Göteborg'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CONFLICT');
    });

    it('c/o vs fysisk adress påverkas inte av postal-toleransen - oförändrat beteende (CANDIDATE från den fysiska källan)', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-8',
        [
          local(null, 'c/o Riksbyggen', '41135', 'GÖTEBORG'),
          snapshot('Kristinelundsgatan 5', null, '41135', 'Göteborg'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CANDIDATE');
      expect(r.primary?.source).toBe('BOLAGSVERKET');
    });

    it('box vs fysisk adress påverkas inte av postal-toleransen - oförändrat beteende (CANDIDATE från den fysiska källan)', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-9',
        [
          local('Box 843', null, '85123', 'SUNDSVALL'),
          snapshot('Kristinelundsgatan 5', null, '41135', 'Göteborg'),
        ],
        noop,
        now,
      );
      expect(r.status).toBe('CANDIDATE');
      expect(r.primary?.source).toBe('BOLAGSVERKET');
    });

    it('representanten följer den redan existerande käll-ORDNINGEN (input-array), inte ett hårdkodat "BRF vinner"/"Bolagsverket vinner" - omvänd ordning ger omvänd representant', async () => {
      const brfFirst = await resolvePhysicalAddress(
        'brf-postal-10a',
        [
          local('Kristinelundsgatan 5', null, '41135', 'GÖTEBORG'),
          snapshot('Kristinelundsgatan 5', null, '41137', 'Göteborg'),
        ],
        noop,
        now,
      );
      const bolagsverketFirst = await resolvePhysicalAddress(
        'brf-postal-10b',
        [
          snapshot('Kristinelundsgatan 5', null, '41137', 'Göteborg'),
          local('Kristinelundsgatan 5', null, '41135', 'GÖTEBORG'),
        ],
        noop,
        now,
      );
      expect(brfFirst.distinctPhysicalAddresses[0]).toBe(
        'Kristinelundsgatan 5, 411 35 Göteborg',
      );
      expect(bolagsverketFirst.distinctPhysicalAddresses[0]).toBe(
        'Kristinelundsgatan 5, 411 37 Göteborg',
      );
    });

    it('exakt samma adress (byte-identisk, inklusive postnummer) i båda källorna ⇒ oförändrat beteende, ingen ny "flera källor tolereras"-notering', async () => {
      const r = await resolvePhysicalAddress(
        'brf-postal-11',
        [
          local('Kristinelundsgatan 5', null, '41135', 'GÖTEBORG'),
          snapshot('Kristinelundsgatan 5', null, '41135', 'Göteborg'),
        ],
        noop,
        now,
      );
      expect(r.status).not.toBe('CONFLICT');
      expect(r.notes.join(' ')).not.toMatch(/postnummer\/ort/);
      expect(r.notes.join(' ')).toMatch(/Samma adress i/);
    });
  });
});
